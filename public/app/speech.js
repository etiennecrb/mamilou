// Read aloud: an answer's text, spoken by a voice of the device in the language the server found it written in (its
// item's data-lang). Only a voice that runs on the device (localService) reads: Chrome's "Google" voices and Edge's
// "Online" ones send the text to their maker, and where the family's data goes is the owner's choice, not the
// browser's. The languages the device has such a voice for are listed on <html> (data-voices), which the stylesheet
// reads to show each item or not. Where the owner set a cloud voice (data-cloud-voice on <html>) and the browser has
// Web Audio (data-web-audio, set here), it reads instead, through Mamilou's server, and the device's voice takes over
// from the first piece that fails. The answer being read is named on <body> (data-reading), which shows Stop reading
// over the composer: the transcript's snapshots morph #entries whole, and would drop anything set inside it. An
// answer's controls, its menu's item and a wide screen's button, name it alike (data-speak), so either stops it.
// One answer is read at a time, the page's (speechSynthesis is), until it ends, is stopped, or the page goes away.
import { announce } from "./transcript.js";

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
 * The answer being read: its controls' name for it (data-speak), its utterances, held so Chrome does not collect one
 * before it ends, and with the cloud voice what stops its requests and its audio.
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
 * tap), and calls `done` once the last ends or one fails, unless the reading is over by then; gives back the
 * utterances.
 */
function speakOnDevice(chunks, language, done) {
	const voice = voiceFor(language);
	const own = session;
	const utterances = chunks.map((text) => {
		const utterance = new SpeechSynthesisUtterance(text);
		utterance.voice = voice;
		utterance.lang = voice.lang;
		utterance.addEventListener("error", (event) => {
			// A cancel fails what was queued: "interrupted" or "canceled", already handled by whoever cancelled.
			if (own === session && event.error !== "interrupted" && event.error !== "canceled") {
				done();
			}
		});
		return utterance;
	});
	utterances.at(-1)?.addEventListener("end", () => own === session && done());
	for (const utterance of utterances) {
		synth.speak(utterance);
	}
	return utterances;
}

/** One request's audio from the cloud voice, decoded; a refusal keeps the server's words when they are for the person. */
async function cloudAudio(lines, signal) {
	const response = await fetch("/speech", {
		method: "POST",
		headers: { "HX-Request": "true", "Content-Type": "application/json", "HX-Current-URL": location.href },
		body: JSON.stringify({ text: lines.join("\n") }),
		signal,
	});
	if (!response.ok) {
		// The server's words for a limit, a piece too long or the provider; its other answers are not for the person.
		const words = [409, 413, 424].includes(response.status) ? await response.text() : "";
		throw Object.assign(new Error(`HTTP ${response.status}`), { words });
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
	const { signal } = reading.controller;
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
		const fetched = cloudAudio(chunks[index], signal);
		// Dropped unawaited when the reading stops first.
		fetched.catch(() => {});
		return fetched;
	};
	let next = fetchAt(0);
	for (let index = 0; index < chunks.length; index++) {
		let buffer;
		try {
			buffer = await next;
		} catch (error) {
			if (own === session) {
				fallBack(chunks.slice(index), language, error);
			}
			return;
		}
		if (own !== session) {
			return;
		}
		const playing = play(buffer);
		next = index + 1 < chunks.length ? fetchAt(index + 1) : undefined;
		try {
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
 * when the refusal (`reason`) carries them. Why the cloud voice gave up (an HTTP status, audio that would not decode,
 * audio the system stopped) goes to the console, for whoever wonders why the voice changed: never what was read.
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
	if (onDevice) {
		const pieces = chunks.flatMap((lines) => lines.flatMap((line) => chunksOf(line)));
		reading.utterances = speakOnDevice(pieces, language, () => stop());
		return;
	}
	stop();
	const said = reason?.words || stopControl()?.dataset.failedLabel || "";
	announce(said);
	document.getElementById("toaster")?.toast?.({ category: "error", title: said });
}

const stopControl = () => document.getElementById("stop-reading");
/** Whether the owner set a cloud voice and this browser can play it, as the stylesheet reads it to show the item. */
const cloudVoice = () => {
	const { dataset } = document.documentElement;
	return dataset.cloudVoice !== undefined && dataset.webAudio !== undefined;
};

/** Reads `item`'s answer aloud, after stopping any other: with the cloud voice where there is one, else the device's. */
function start(item) {
	stop();
	const language = item.dataset.lang ?? "";
	const blocks = blocksOf(item);
	const cloud = cloudVoice();
	const device = voiceFor(language) !== undefined;
	if (blocks.length === 0 || !(cloud || device)) {
		return;
	}
	reading = { answer: item.dataset.speak };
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
			() => stop(),
		);
	}
	markControls();
	document.body.dataset.reading = reading.answer;
	announce(stopControl()?.dataset.startedLabel ?? "");
}

/** The controls that read `answer` aloud: its menu's item and, on a wide screen, its own button. */
const controlsOf = (answer) => document.querySelectorAll(`[data-speak="${CSS.escape(answer)}"]`);

/** Marks the controls of the answer being read, which then say Stop reading. */
function markControls() {
	for (const control of controlsOf(reading.answer)) {
		control.dataset.reading = "";
	}
}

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
	for (const control of controlsOf(answer)) {
		delete control.dataset.reading;
	}
	delete document.body.dataset.reading;
	if (said) {
		announce(stopControl()?.dataset.stoppedLabel ?? "");
	}
}

// Basecoat's menu moves its keys onto every item it does not find disabled, hidden or not: a menu about to open
// (which lists its items again) marks a hidden Read aloud so, whether or not the browser speaks at all.
document.addEventListener("basecoat:popover", (event) => {
	for (const item of event.detail?.source?.querySelectorAll?.("[data-speak]") ?? []) {
		if (getComputedStyle(item).display === "none") {
			item.setAttribute("aria-disabled", "true");
		} else {
			item.removeAttribute("aria-disabled");
		}
	}
});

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

// A snapshot that drew the answer's turn anew, rather than morphing it, brings its controls without the mark.
document.addEventListener("htmx:afterSettle", () => {
	if (reading !== undefined) {
		markControls();
	}
});

// Leaving the page, or hiding it, stops the reading: the browser would read on over another page or app.
addEventListener("pagehide", () => stop());
document.addEventListener("visibilitychange", () => {
	if (document.hidden) {
		stop();
	}
});
