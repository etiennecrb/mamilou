// Read aloud: an answer's text, spoken by a voice of the device in the language the server found it written in (its
// item's data-lang). Only a voice that runs on the device (localService) reads: Chrome's "Google" voices and Edge's
// "Online" ones send the text to their maker, and where the family's data goes is the owner's choice, not the
// browser's. The languages the device has such a voice for are listed on <html> (data-voices), which the stylesheet
// reads to show each item or not, and the answer being read is named on <body> (data-reading), which shows Stop
// reading over the composer: the transcript's snapshots morph #entries whole, and would drop anything set inside it.
// One answer is read at a time, the page's (speechSynthesis is), until it ends, is stopped, or the page goes away.
import { announce } from "./transcript.js";

const synth = window.speechSynthesis;
/** The most characters one utterance says: Chrome cuts one off after about 15 seconds. */
const CHUNK_MAX = 200;
/** Where an answer's text pauses: each of these starts and ends a block, read as its own utterances. */
const BLOCK = /^(P|LI|UL|OL|H[1-6]|BLOCKQUOTE|TABLE|TR|TD|TH|DL|DT|DD|DIV|HR|BR)$/;

/** The device's own voices. */
let voices = [];
/** The answer being read: its item's id, and its utterances, held so Chrome does not collect one before it ends. */
let reading;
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
// are joined back up to the limit.
const BREAKS = [/(?<=[.!?…])\s+/, /(?<=[,;:])\s+/, /\s+/];

/** `text` in utterances of at most CHUNK_MAX characters, a single longer word aside. */
function chunksOf(text, level = 0) {
	const chunks = [];
	let chunk = "";
	for (const part of text.split(BREAKS[level])) {
		const pieces = part.length > CHUNK_MAX && level < BREAKS.length - 1 ? chunksOf(part, level + 1) : [part];
		for (const piece of pieces) {
			if (chunk !== "" && chunk.length + 1 + piece.length > CHUNK_MAX) {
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

const stopControl = () => document.getElementById("stop-reading");

/** Reads `item`'s answer aloud, after stopping any other. */
function start(item) {
	stop();
	const language = item.dataset.lang ?? "";
	const chunks = blocksOf(item).flatMap((block) => chunksOf(block));
	if (chunks.length === 0 || voiceFor(language) === undefined) {
		return;
	}
	reading = { id: item.id, utterances: speakOnDevice(chunks, language, () => stop()) };
	item.dataset.reading = "";
	document.body.dataset.reading = item.id;
	announce(stopControl()?.dataset.startedLabel ?? "");
}

/** Ends the reading, if one goes on; `said`, when the reader stopped it, says so. */
function stop(said = false) {
	session++;
	if (reading === undefined) {
		return;
	}
	const { id } = reading;
	reading = undefined;
	synth.cancel();
	delete document.getElementById(id)?.dataset.reading;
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

if (synth) {
	syncVoices();
	// Voices arrive late: Chrome and Safari list none at first.
	synth.addEventListener?.("voiceschanged", syncVoices);

	document.addEventListener("click", (event) => {
		if (event.target.closest?.("#stop-reading")) {
			stop(true);
			return;
		}
		const item = event.target.closest?.("[data-speak]");
		if (item && item.id === reading?.id) {
			stop(true);
		} else if (item) {
			start(item);
		}
	});

	// A snapshot that drew the answer's turn anew, rather than morphing it, brings its item without the mark.
	document.addEventListener("htmx:afterSettle", () => {
		const item = reading === undefined ? undefined : document.getElementById(reading.id);
		if (item && item.dataset.reading === undefined) {
			item.dataset.reading = "";
		}
	});

	// Leaving the page, or hiding it, stops the reading: the browser would read on over another page or app.
	addEventListener("pagehide", () => stop());
	document.addEventListener("visibilitychange", () => {
		if (document.hidden) {
			stop();
		}
	});
}
