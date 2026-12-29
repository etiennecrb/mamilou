// Dictation: the composer's mic records what the person says, Mamilou's server has it transcribed by the provider the
// admin set (TRANSCRIPTION), and the text lands in the composer at the caret, for the person to check and send. Nothing
// leaves on its own. A recording stops by itself at 5 minutes, or as the person goes to another page: what they said
// then waits in the composer they said it in. Its bin, or closing the app, discards it.
import { composer, focusComposer, startedFrom, written } from "./composer.js";
import { answered, fetchFailed, requestFailed } from "./connection.js";
import { request, SIGN_IN_ENDED } from "./requests.js";
import { announce } from "./transcript.js";
import { addressOf, viewOf } from "./view.js";

const TRANSCRIBE_PATH = "/transcribe";
/** The longest recording, which the server prices at most (`RECORDING_MAX_SECONDS`). */
const MAX_MS = 5 * 60 * 1000;
/**
 * The formats the server takes, the browser's first it can record: WebM/Opus on Chrome and Firefox, MP4/AAC on Safari.
 */
const TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
/**
 * Plenty for a voice, and 5 minutes of it stay far below the 10 MB the server takes, whatever the browser's default.
 */
const BITS_PER_SECOND = 64_000;

// The server draws the mic whenever TRANSCRIPTION is set; app.css shows it only where the browser can record, marked
// once on <html>, which no update of the page replaces.
if (isSecureContext && navigator.mediaDevices?.getUserMedia && typeof MediaRecorder === "function") {
	document.documentElement.dataset.dictation = "";
}

/** The status line of the composer `form`, and the copy of one of its messages, rendered in its data attributes. */
const statusLine = (form) => form.closest("#composer-block").querySelector(".dictate-status");
const copy = (form, name) => statusLine(form)?.dataset[name] ?? "";

// --- The status line ---------------------------------------------------------------------------------------------
// One line under the composer says what went wrong or what to know, and the page's live region says it once. It goes on
// the next recording, or as the person types.
function say(form, text, tone = "error") {
	const line = statusLine(form);
	if (!line || text === "") {
		return;
	}
	line.textContent = text;
	line.dataset.tone = tone;
	line.hidden = false;
	announce(text);
}

function clearStatus(form) {
	const line = statusLine(form);
	if (line && !line.hidden) {
		line.hidden = true;
		line.textContent = "";
	}
}

document.addEventListener("input", (event) => {
	const { form } = event.target;
	if (form?.id === "composer") {
		clearStatus(form);
	}
});

// --- Recording -----------------------------------------------------------------------------------------------------
// The recording under way, from the press that asks for the microphone until its text lands or it is discarded: one at
// a time, for the composer it was started in (`form`). Its state is on that composer (`data-dictating`): starting while
// the browser asks for the microphone, recording, transcribing; app.css draws the mic, its bin and its check from it.
let session;

/**
 * Puts `state` on the composer `form`, and the label of the mic and of its check for it; none for the mic at rest. The
 * check takes a press only while it records, and the empty text says what happens to what is said: listening, then
 * transcribing.
 */
function show(form, state) {
	const button = form.querySelector("[data-dictate]");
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

/** Which of the status line's messages says why the browser could not give a microphone. */
function microphoneError(error) {
	switch (error?.name) {
		case "NotAllowedError":
		case "SecurityError":
			return "denied";
		case "NotFoundError":
		case "OverconstrainedError":
			return "noMicrophone";
		default:
			return "microphoneFailed";
	}
}

/** Lets go of the microphone, so the browser's indicator goes away, and of the timer. */
function release(recording) {
	clearTimeout(recording.limit);
	for (const track of recording.stream?.getTracks() ?? []) {
		track.stop();
	}
}

/** Gives up `recording`, which could not start: the message `why` says so under its composer. */
function giveUp({ form }, why) {
	session = undefined;
	show(form, undefined);
	say(form, copy(form, why));
}

async function start(form) {
	clearStatus(form);
	const recording = { form, chunks: [] };
	session = recording;
	show(form, "starting");
	try {
		recording.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
	} catch (error) {
		if (session === recording) {
			giveUp(recording, microphoneError(error));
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
		giveUp(recording, "microphoneFailed");
		return;
	}
	recording.startedAt = performance.now();
	// The composer it is for by now: a new chat's first message may have left while the browser asked (`view:open` below).
	show(recording.form, "recording");
	recording.limit = setTimeout(() => {
		stop(recording);
		say(recording.form, copy(recording.form, "atLimit"), "note");
	}, MAX_MS);
}

/** Ends `recording`: the recorder hands over what it has (`finished`), which goes to be transcribed. */
function stop(recording) {
	recording.seconds = (performance.now() - recording.startedAt) / 1000;
	show(recording.form, "transcribing");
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
	show(recording.form, undefined);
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
	const said = audio.size === 0 ? { text: "" } : await transcribe(audio, recording);
	const { form } = recording;
	if (session === recording) {
		session = undefined;
	}
	show(form, undefined);
	if (said.text === undefined) {
		say(form, said.message ?? copy(form, "unreachable"), said.tone);
	} else if (said.text === "") {
		say(form, copy(form, "nothingHeard"), "note");
	} else {
		insert(form, said.text);
	}
}

/**
 * What the server made of `audio`, a `recording`'s: `{ text }`, or `{ message, tone }` to show. The server's refusals
 * and the provider's failure come in its own words, as plain text; anything else, a proxy's page or no answer at all,
 * has none: Mamilou could not be reached. The message is empty once the sign-in ended, which the page says.
 */
async function transcribe(audio, { form, seconds }) {
	try {
		const response = await request(TRANSCRIBE_PATH, {
			method: "POST",
			body: audio,
			headers: {
				"Content-Type": audio.type,
				"HX-Request": "true",
				"HX-Current-URL": addressOf(viewOf(form)),
				"X-Recording-Seconds": seconds.toFixed(1),
			},
		});
		if (response.ok) {
			return { text: (await answered(response).text()).trim() };
		}
		if (response.status === SIGN_IN_ENDED) {
			requestFailed(response.status);
			return { message: "" };
		}
		if ((response.headers.get("content-type") ?? "").startsWith("text/plain")) {
			const tone = response.headers.has("Limit-Reached") ? "limit" : "error";
			return { message: await response.text(), tone };
		}
		requestFailed(response.status);
	} catch (error) {
		fetchFailed(error);
	}
	return { tone: "error" };
}

/**
 * Puts `text` in the composer `form` where its caret is, or over what is selected, a space between it and any word it
 * touches, as if it was typed there.
 */
function insert(form, text) {
	const box = form.elements.text;
	const start = box.selectionStart ?? box.value.length;
	const end = box.selectionEnd ?? start;
	const before = /\S$/.test(box.value.slice(0, start)) ? " " : "";
	const after = /^\S/.test(box.value.slice(end)) ? " " : "";
	box.setRangeText(`${before}${text}${after}`, start, end, "end");
	written(form);
	// Back to the text to check it, unless the person went on to something else meanwhile.
	const focused = document.activeElement;
	if (form === composer() && (focused === null || focused === document.body || form.contains(focused))) {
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
	// One for another page's composer listens no more: its text is on its way there.
	if (session === undefined || session.form !== composer()) {
		start(composer());
	} else if (session.recorder?.state === "recording") {
		stop(session);
	}
});

// The microphone listens only while the composer it is for shows. Going to another page ends the recording, as its
// check does, and what was said waits in that composer; but in a new chat whose first message made the conversation
// that opens, where it goes on. The app closed or left for another one, the audio is dropped.
document.addEventListener("view:leave", ({ target: left, detail: { to } }) => {
	if (session === undefined || startedFrom(left, to)) {
		return;
	}
	if (session.recorder?.state === "recording") {
		stop(session);
	} else {
		discard();
	}
});
document.addEventListener("view:open", ({ target: opened, detail: { from } }) => {
	if (session !== undefined && startedFrom(from, opened) && from.contains(session.form)) {
		const state = session.form.dataset.dictating;
		session.form = composer();
		show(session.form, state);
	}
});
addEventListener("pagehide", discard);
