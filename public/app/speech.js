// Read aloud: an answer's text, spoken by a voice of the device in the language the server found it written in (its
// button's data-lang). Only a voice that runs on the device (localService) reads: Chrome's "Google" voices and Edge's
// "Online" ones send the text to their maker, and where the family's data goes is the owner's choice, not the
// browser's. The languages the device has such a voice for are listed on <html> (data-voices), which the stylesheet
// reads to show each item or not. Where the owner set a cloud voice (data-cloud-voice on the view) and the browser has
// Web Audio (data-web-audio, set here), it reads instead, through Mamilou's server, and the device's voice takes over
// from the first piece that fails. The answer being read is named on <body> (data-reading), which shows Stop reading
// at the bottom of whichever page is open. The answer's button names it (data-speak), and stops it too; a phone's menu
// presses that button (app/messages.js). One answer is read at a time, the page's (speechSynthesis is), until it ends,
// is stopped, or the app goes away: the reader goes from page to page as they listen.
import { fetchFailed, sayFailed, whyFailed } from "./connection.js";
import { reasonIn, request, SIGN_IN_ENDED } from "./requests.js";
import { announce } from "./transcript.js";
import { addressOf, view } from "./view.js";

const synth = window.speechSynthesis;
/** The most characters one utterance says: Chrome cuts one off after about 15 seconds. */
const CHUNK_MAX = 200;
/**
 * The most characters one request to the cloud voice reads, after the first, which is one utterance's at most so the
 * audio starts soon: each costs a wait, and a request the server counts.
 */
const CLOUD_MAX = 1000;
/** Where an answer's text pauses: each of these starts and ends a block, read as its own utterances. */
const BLOCK = /^(P|LI|UL|OL|H[1-6]|BLOCKQUOTE|TABLE|TR|TD|TH|DL|DT|DD|DIV|HR|BR)$/;

/** The device's own voices. */
let voices = [];
/**
 * The answer being read: its button's name for it (data-speak), its page's address, its utterances, held so Chrome
 * does not collect one before it ends, and with the cloud voice what stops its requests and its audio.
 */
let reading;
/** The page's one AudioContext, made or woken within a click, as iOS asks. */
let audio;
/** Counts each start and stop: an utterance's events from before the latest one are about a reading that is over. */
let session = 0;

const tagOf = (voice) => voice.lang.toLowerCase().replace("_", "-");
const speaks = (voice, language) => tagOf(voice) === language || tagOf(voice).startsWith(`${language}-`);

function syncVoices() {
	voices = synth.getVoices().filter((voice) => voice.localService);
	const languages = ["en", "fr"].filter((language) => voices.some((voice) => speaks(voice, language)));
	if (languages.length > 0) {
		document.documentElement.dataset.voices = languages.join(" ");
	} else {
		delete document.documentElement.dataset.voices;
	}
}

/** The device's voice for `language`: its default one if it is, else one of the reader's own region, else the first. */
function voiceFor(language) {
	const fit = voices.filter((voice) => speaks(voice, language));
	const preferred = navigator.languages.map((tag) => tag.toLowerCase());
	return fit.find((voice) => voice.default) ?? fit.find((voice) => preferred.includes(tagOf(voice))) ?? fit[0];
}

/**
 * The answer's text as blocks to read, from the Markdown its turn shows (the parts Copy answer copies): a code block
 * is the brief phrase `item` carries in the answer's language, a source's number is left out.
 */
function blocksOf(item) {
	const blocks = [];
	let line = "";
	const flush = () => {
		const text = line.replace(/\s+/g, " ").trim();
		if (text !== "") {
			blocks.push(text);
		}
		line = "";
	};
	const walk = (node) => {
		if (node.nodeType === Node.TEXT_NODE) {
			line += node.textContent;
			return;
		}
		if (node.nodeType !== Node.ELEMENT_NODE || node.matches("a.source-mark, button, input, svg")) {
			return;
		}
		// A fenced block, or an indented one, which markdown-it draws as a bare <pre>.
		if (node.matches(".code-block, pre")) {
			flush();
			blocks.push(item.dataset.codeLabel ?? "");
			return;
		}
		const block = BLOCK.test(node.tagName);
		if (block) {
			flush();
		}
		for (const child of node.childNodes) {
			walk(child);
		}
		if (block) {
			flush();
		}
	};
	for (const part of item.closest(".turn")?.querySelectorAll(":scope > .md") ?? []) {
		walk(part);
	}
	flush();
	return blocks;
}

// A block too long for one utterance breaks between sentences, else after a comma, else between words, and the pieces
// are joined back up to the limit. A word longer than that, such as a long address or code, is cut by its length: a
// piece of the cloud voice past the server's limit would be refused every time.
const BREAKS = [/(?<=[.!?…])\s+/, /(?<=[,;:])\s+/, /\s+/];

/** `word` cut into pieces of `max` characters. */
const cut = (word, max) =>
	Array.from({ length: Math.ceil(word.length / max) }, (_, at) => word.slice(at * max, (at + 1) * max));

/** `text` in pieces of at most `max` characters. */
function chunksOf(text, max = CHUNK_MAX, level = 0) {
	const chunks = [];
	let chunk = "";
	for (const part of text.split(BREAKS[level])) {
		let pieces = [part];
		if (part.length > max) {
			pieces = level < BREAKS.length - 1 ? chunksOf(part, max, level + 1) : cut(part, max);
		}
		for (const piece of pieces) {
			if (chunk !== "" && chunk.length + 1 + piece.length > max) {
				chunks.push(chunk);
				chunk = piece;
			} else {
				chunk = chunk === "" ? piece : `${chunk} ${piece}`;
			}
		}
	}
	if (chunk !== "") {
		chunks.push(chunk);
	}
	return chunks;
}

/**
 * `blocks` as the cloud voice's requests, each a list of lines, one per block: the first is the first piece alone, so
 * the audio starts soon, and the rest are filled up to CLOUD_MAX characters, at the end of a sentence or a block.
 */
function cloudChunks(blocks) {
	const pieces = blocks.flatMap((block) => chunksOf(block).map((text, at) => ({ text, newBlock: at === 0 })));
	const chunks = [];
	let lines = [];
	let length = 0;
	for (const [index, { text, newBlock }] of pieces.entries()) {
		if (lines.length > 0 && (index === 1 || length + 1 + text.length > CLOUD_MAX)) {
			chunks.push(lines);
			lines = [];
			length = 0;
		}
		if (newBlock || lines.length === 0) {
			lines.push(text);
		} else {
			lines[lines.length - 1] += ` ${text}`;
		}
		length += text.length + 1;
	}
	if (lines.length > 0) {
		chunks.push(lines);
	}
	return chunks;
}

/**
 * Queues `chunks` with the device's voice for `language`, the first spoken at once (iOS speaks only from within the
 * tap), and ends the reading once the last ends, or one fails, which a toast says; gives back the utterances.
 */
function speakOnDevice(chunks, language) {
	const voice = voiceFor(language);
	const own = session;
	const utterances = chunks.map((text) => {
		const utterance = new SpeechSynthesisUtterance(text);
		utterance.voice = voice;
		utterance.lang = voice.lang;
		utterance.addEventListener("error", (event) => {
			// A cancel fails what was queued: "interrupted" or "canceled", already handled by whoever cancelled.
			if (own === session && event.error !== "interrupted" && event.error !== "canceled") {
				console.warn("read aloud: the device's voice failed:", event.error);
				stop();
				sayFailed(failedLabel());
			}
		});
		return utterance;
	});
	utterances.at(-1)?.addEventListener("end", () => own === session && stop());
	for (const utterance of utterances) {
		synth.speak(utterance);
	}
	return utterances;
}

/**
 * One request's audio from the cloud voice, decoded; a refusal keeps the server's words when they are for the person.
 */
async function cloudAudio(lines, { address, controller: { signal } }) {
	const response = await request("/speech", {
		method: "POST",
		headers: { "HX-Request": "true", "Content-Type": "application/json", "HX-Current-URL": address },
		body: JSON.stringify({ text: lines.join("\n") }),
		signal,
	});
	if (!response.ok) {
		const { headers, status } = response;
		const words = await reasonIn(response);
		throw Object.assign(new Error(`HTTP ${status}`), { status, words, limited: headers.has("Limit-Reached") });
	}
	return audio.decodeAudioData(await response.arrayBuffer());
}

/** How long the page waits for the audio to wake before the device's voice reads instead, in milliseconds. */
const WAKE_MS = 1000;

/**
 * Plays `buffer` until it ends, or the reading stops it; fails when the audio stops running meanwhile, as iOS's does
 * when a call or another app takes it, and never says it ended.
 */
function play(buffer) {
	return new Promise((resolve, reject) => {
		const source = audio.createBufferSource();
		const halted = () => {
			if (audio.state !== "running") {
				audio.removeEventListener("statechange", halted);
				reject(new Error(`audio ${audio.state}`));
			}
		};
		source.buffer = buffer;
		source.connect(audio.destination);
		source.addEventListener("ended", () => {
			audio.removeEventListener("statechange", halted);
			resolve();
		});
		audio.addEventListener("statechange", halted);
		reading.source = source;
		source.start();
	});
}

/**
 * Reads `chunks` with the cloud voice, each fetched while the one before plays and never further ahead, since each is
 * paid for. From the first that fails, the device's voice for `language` reads the rest; with none, the reading stops
 * and says why.
 */
async function speakInCloud(chunks, language, waking) {
	const own = session;
	const about = reading;
	// Audio that does not run would never end a piece, while each is paid for: nothing is asked for until it does.
	await Promise.race([waking, new Promise((resolve) => setTimeout(resolve, WAKE_MS))]);
	if (own !== session) {
		return;
	}
	if (audio.state !== "running") {
		fallBack(chunks, language, `the audio is ${audio.state} ${WAKE_MS} ms after the press`);
		return;
	}
	const fetchAt = (index) => {
		const fetched = cloudAudio(chunks[index], about);
		// Dropped unawaited when the reading stops first.
		fetched.catch(() => {});
		return fetched;
	};
	let next = fetchAt(0);
	for (let index = 0; index < chunks.length; index++) {
		try {
			const buffer = await next;
			if (own !== session) {
				return;
			}
			const playing = play(buffer);
			next = index + 1 < chunks.length ? fetchAt(index + 1) : undefined;
			await playing;
		} catch (error) {
			if (own === session) {
				fallBack(chunks.slice(index), language, error);
			}
			return;
		}
		if (own !== session) {
			return;
		}
	}
	stop();
}

/**
 * The device's voice reads what the cloud voice could not, or the reading stops and says why: in the server's words
 * when the refusal (`reason`) carries them, or by its status. Why the cloud voice gave up (an HTTP status, audio that
 * would not decode, audio the system stopped) goes to the console, for whoever wonders why the voice changed: never what
 * was read. A sign-in that ended is the page's to say, whichever voice reads on.
 */
function fallBack(chunks, language, reason) {
	// A piece fetched ahead is not needed any more, nor one halted, which would play over the device's voice once the
	// audio runs again.
	reading.controller.abort();
	reading.source?.stop();
	const onDevice = voiceFor(language) !== undefined;
	console.warn(
		`read aloud: the cloud voice failed, ${onDevice ? "the device's voice reads on" : "the reading stops"}:`,
		reason,
	);
	const { status, words, limited } = reason ?? {};
	const signedOut = status === SIGN_IN_ENDED;
	if (signedOut) {
		fetchFailed(reason);
	}
	if (onDevice) {
		const pieces = chunks.flatMap((lines) => lines.flatMap((line) => chunksOf(line)));
		reading.utterances = speakOnDevice(pieces, language);
		return;
	}
	stop();
	if (signedOut) {
		return;
	}
	sayFailed(words || failedLabel(), words || status === undefined ? undefined : whyFailed(status), limited);
}

const stopControl = () => document.getElementById("stop-reading");
const failedLabel = () => stopControl()?.dataset.failedLabel ?? "";
/** Whether the owner set a cloud voice and this browser can play it, as the stylesheet reads it to show the item. */
const cloudVoice = () =>
	view().dataset.cloudVoice !== undefined && document.documentElement.dataset.webAudio !== undefined;

/**
 * Reads `item`'s answer aloud, after stopping any other: with the cloud voice where there is one, else the device's.
 */
function start(item) {
	stop();
	const language = item.dataset.lang ?? "";
	const blocks = blocksOf(item);
	const cloud = cloudVoice();
	const device = voiceFor(language) !== undefined;
	if (blocks.length === 0 || !(cloud || device)) {
		return;
	}
	reading = { answer: item.dataset.speak, address: addressOf(view()) };
	if (cloud) {
		// Within the click, as iOS asks: the audio, and the device's voice, which may have to take over.
		audio ??= new AudioContext();
		const waking = audio.resume().catch(() => {});
		if (device) {
			synth.speak(new SpeechSynthesisUtterance(""));
		}
		reading.controller = new AbortController();
		speakInCloud(cloudChunks(blocks), language, waking);
	} else {
		reading.utterances = speakOnDevice(
			blocks.flatMap((block) => chunksOf(block)),
			language,
		);
	}
	markButton(reading.answer, true);
	document.body.dataset.reading = reading.answer;
	announce(stopControl()?.dataset.startedLabel ?? "");
}

/** Has the button of `answer`, where the page shows it, say Stop reading while it `isRead`, and Read aloud after. */
const markButton = (answer, isRead) =>
	document.querySelector(`[data-speak="${CSS.escape(answer)}"]`)?.toggleAttribute("data-reading", isRead);

/** Ends the reading, if one goes on, at once; `said`, when the reader stopped it, says so. */
function stop(said = false) {
	session++;
	if (reading === undefined) {
		return;
	}
	const { answer, controller, source } = reading;
	reading = undefined;
	controller?.abort();
	source?.stop();
	synth?.cancel();
	markButton(answer, false);
	delete document.body.dataset.reading;
	if (said) {
		announce(stopControl()?.dataset.stoppedLabel ?? "");
	}
}

// The cloud voice plays through Web Audio: a browser without it shows Read aloud only for the device's voices.
if (window.AudioContext !== undefined) {
	document.documentElement.dataset.webAudio = "";
}

if (synth) {
	syncVoices();
	// Voices arrive late: Chrome and Safari list none at first.
	synth.addEventListener?.("voiceschanged", syncVoices);
}

document.addEventListener("click", (event) => {
	if (event.target.closest?.("#stop-reading")) {
		stop(true);
		return;
	}
	const item = event.target.closest?.("[data-speak]");
	if (item && item.dataset.speak === reading?.answer) {
		stop(true);
	} else if (item) {
		start(item);
	}
});

// The server's HTML knows nothing of the reading: the answer's turn as it is drawn again, and its page as the reader
// comes back to it, have the button say so at once. As they leave that page it says so no more, since the reading may
// end meanwhile.
for (const [said, isRead] of [
	["live:drawn", true],
	["view:open", true],
	["view:leave", false],
]) {
	document.addEventListener(said, () => {
		if (reading !== undefined) {
			markButton(reading.answer, isRead);
		}
	});
}

// Closing the app, or hiding it, stops the reading: the browser would read on over another site or app.
addEventListener("pagehide", () => stop());
document.addEventListener("visibilitychange", () => {
	if (document.hidden) {
		stop();
	}
});
