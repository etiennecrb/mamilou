// Dictation: the composer's mic records what the person says, Mamilou's server has it transcribed by the provider the
// admin set (TRANSCRIPTION), and the text lands in the composer at the caret, for the person to check and send. Nothing
// leaves on its own. A recording stops by itself at 5 minutes; its bin, or leaving the page, discards it.
import { composer, focusComposer } from "./composer.js";
import { answered, fetchFailed, requestFailed } from "./connection.js";
import { announce } from "./transcript.js";

const TRANSCRIBE_PATH = "/transcribe";
/** The longest recording, which the server prices at most (`RECORDING_MAX_SECONDS`). */
const MAX_MS = 5 * 60 * 1000;
/** The formats the server takes, the browser's first it can record: WebM/Opus on Chrome and Firefox, MP4/AAC on Safari. */
const TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
/** Plenty for a voice, and 5 minutes of it stay far below the 10 MB the server takes, whatever the browser's default. */
const BITS_PER_SECOND = 64_000;

// The server draws the mic whenever TRANSCRIPTION is set; app.css shows it only where the browser can record, marked
// once on <html>, which no update of the page replaces.
if (isSecureContext && navigator.mediaDevices?.getUserMedia && typeof MediaRecorder === "function") {
	document.documentElement.dataset.dictation = "";
}

const mic = () => composer()?.querySelector("[data-dictate]");
const statusLine = () => document.querySelector(".dictate-status");
/** The copy of one of the status line's messages, rendered in its data attributes. */
const copy = (name) => statusLine()?.dataset[name] ?? "";

// --- The status line ---------------------------------------------------------------------------------------------
// One line under the composer says what went wrong or what to know, and the page's live region says it once. It goes on
// the next recording, or as the person types.
function say(text, tone = "error") {
	const line = statusLine();
	if (!line || text === "") {
		return;
	}
	line.textContent = text;
	line.dataset.tone = tone;
	line.hidden = false;
	announce(text);
}

function clearStatus() {
	const line = statusLine();
	if (line && !line.hidden) {
		line.hidden = true;
		line.textContent = "";
	}
}

document.addEventListener("input", (event) => {
	// Not the input event this module sends as the text lands, which would take away what it says about it.
	if (event.isTrusted && event.target.form === composer()) {
		clearStatus();
	}
});

// --- Recording -----------------------------------------------------------------------------------------------------
// The recording under way, from the press that asks for the microphone until its text lands or it is discarded: one at
// a time. Its state is on the composer (`data-dictating`): starting while the browser asks for the microphone,
// recording, transcribing; app.css draws the mic, its bin and its check from it.
let session;

/**
 * Puts `state` on the composer, and the label of the mic and of its check for it; none for the mic at rest. The check
 * takes a press only while it records, and the empty text says what happens to what is said: listening, then
 * transcribing.
 */
function show(state) {
	const form = composer();
	const button = mic();
	if (!form || !button) {
		return;
	}
	button.dataset.idleLabel ??= button.getAttribute("aria-label") ?? "";
	let label = button.dataset.stopLabel;
	if (state === undefined) {
		label = button.dataset.idleLabel;
	} else if (state === "transcribing") {
		label = button.dataset.transcribingLabel;
	}
	// The check shows only while it records or transcribes, where its label is the mic's.
	const done = form.querySelector("[data-dictate-done]");
	for (const control of [button, done]) {
		control.setAttribute("aria-label", label);
		control.setAttribute("data-tooltip", label);
	}
	button.disabled = state === "transcribing";
	done.disabled = state !== "recording";
	const box = form.elements.text;
	box.dataset.idlePlaceholder ??= box.placeholder;
	box.placeholder =
		{ recording: button.dataset.listeningLabel, transcribing: button.dataset.transcribingLabel }[state] ??
		box.dataset.idlePlaceholder;
	if (state === undefined) {
		delete form.dataset.dictating;
	} else {
		form.dataset.dictating = state;
	}
}

/** How long `recording` has listened, as m:ss. */
function tick(recording) {
	const seconds = Math.floor((performance.now() - recording.startedAt) / 1000);
	const time = mic()?.querySelector("[data-dictate-time]");
	if (time) {
		time.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
	}
}

/** The status line's message for a microphone the browser could not give. */
function microphoneError(error) {
	switch (error?.name) {
		case "NotAllowedError":
		case "SecurityError":
			return copy("denied");
		case "NotFoundError":
		case "OverconstrainedError":
			return copy("noMicrophone");
		default:
			return copy("microphoneFailed");
	}
}

/** Lets go of the microphone, so the browser's indicator goes away, and of the timers. */
function release(recording) {
	clearInterval(recording.ticker);
	clearTimeout(recording.limit);
	for (const track of recording.stream?.getTracks() ?? []) {
		track.stop();
	}
}

async function start() {
	clearStatus();
	const recording = { chunks: [] };
	session = recording;
	show("starting");
	try {
		recording.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
	} catch (error) {
		if (session === recording) {
			session = undefined;
			show(undefined);
			say(microphoneError(error));
		}
		return;
	}
	// Cancelled, or the page left, while the browser asked.
	if (session !== recording) {
		release(recording);
		return;
	}
	try {
		const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported?.(type));
		const recorder = new MediaRecorder(recording.stream, {
			audioBitsPerSecond: BITS_PER_SECOND,
			...(mimeType ? { mimeType } : {}),
		});
		recorder.addEventListener("dataavailable", (event) => {
			if (event.data.size > 0) {
				recording.chunks.push(event.data);
			}
		});
		recorder.addEventListener("stop", () => finished(recording));
		recorder.start();
		recording.recorder = recorder;
	} catch (error) {
		console.error("dictation could not record", error);
		release(recording);
		session = undefined;
		show(undefined);
		say(copy("microphoneFailed"));
		return;
	}
	recording.startedAt = performance.now();
	tick(recording);
	show("recording");
	recording.ticker = setInterval(() => tick(recording), 250);
	recording.limit = setTimeout(() => {
		stop(recording);
		say(copy("atLimit"), "note");
	}, MAX_MS);
}

/** Ends `recording`: the recorder hands over what it has (`finished`), which goes to be transcribed. */
function stop(recording) {
	recording.seconds = (performance.now() - recording.startedAt) / 1000;
	show("transcribing");
	if (recording.recorder.state !== "inactive") {
		recording.recorder.stop();
	}
	release(recording);
}

/** Drops the recording under way, if one is, before it is transcribed. */
function discard() {
	if (session === undefined || session.seconds !== undefined) {
		return;
	}
	const recording = session;
	recording.discarded = true;
	session = undefined;
	if (recording.recorder?.state === "recording") {
		recording.recorder.stop();
	}
	release(recording);
	show(undefined);
}

async function finished(recording) {
	if (recording.discarded) {
		return;
	}
	// A recorder that ended by itself, its microphone gone (a call, a headset unplugged): what it heard is transcribed.
	if (recording.seconds === undefined) {
		stop(recording);
	}
	const type = recording.recorder.mimeType || recording.chunks[0]?.type || "";
	const audio = new Blob(recording.chunks, { type });
	const said = audio.size === 0 ? { text: "" } : await transcribe(audio, recording.seconds);
	if (session === recording) {
		session = undefined;
		show(undefined);
	}
	if (said.text === undefined) {
		say(said.message, said.tone);
	} else if (said.text === "") {
		say(copy("nothingHeard"), "note");
	} else {
		insert(said.text);
	}
}

/**
 * What the server made of `audio`: `{ text }`, or `{ message, tone }` to show. The server's refusals and the provider's
 * failure come in its own words, as plain text; anything else, a proxy's page or no answer at all, says Mamilou could
 * not be reached.
 */
async function transcribe(audio, seconds) {
	try {
		const response = await fetch(TRANSCRIBE_PATH, {
			method: "POST",
			body: audio,
			headers: {
				"Content-Type": audio.type,
				"HX-Request": "true",
				"HX-Current-URL": location.href,
				"X-Recording-Seconds": seconds.toFixed(1),
			},
		});
		if (response.ok) {
			return { text: (await answered(response).text()).trim() };
		}
		if ((response.headers.get("content-type") ?? "").startsWith("text/plain")) {
			const tone = response.headers.has("Limit-Reached") ? "limit" : "error";
			return { message: await response.text(), tone };
		}
		requestFailed(response.status);
	} catch (error) {
		fetchFailed(error);
	}
	return { message: copy("unreachable"), tone: "error" };
}

/**
 * Puts `text` in the composer where its caret is, or over what is selected, a space between it and any word it touches,
 * and tells the composer, as typing does: the draft is kept, the message is a new one, and Send can be pressed.
 */
function insert(text) {
	const box = composer()?.elements.text;
	if (!box) {
		return;
	}
	const start = box.selectionStart ?? box.value.length;
	const end = box.selectionEnd ?? start;
	const before = /\S$/.test(box.value.slice(0, start)) ? " " : "";
	const after = /^\S/.test(box.value.slice(end)) ? " " : "";
	box.setRangeText(`${before}${text}${after}`, start, end, "end");
	box.dispatchEvent(new Event("input", { bubbles: true }));
	// Back to the text to check it, unless the person went on to something else meanwhile.
	const focused = document.activeElement;
	if (focused === null || focused === document.body || composer()?.contains(focused)) {
		focusComposer();
	}
}

document.addEventListener("click", (event) => {
	if (event.target.closest?.("[data-dictate-cancel]")) {
		discard();
		return;
	}
	if (event.target.closest?.("[data-dictate-done]")) {
		if (session?.recorder?.state === "recording") {
			stop(session);
		}
		return;
	}
	if (!event.target.closest?.("[data-dictate]")) {
		return;
	}
	if (session === undefined) {
		start();
	} else if (session.recorder?.state === "recording") {
		stop(session);
	}
});

// A page left while it records takes nothing along: the microphone is let go and the audio dropped.
addEventListener("pagehide", discard);
