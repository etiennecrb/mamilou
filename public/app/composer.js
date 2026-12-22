// The composer: what is typed and kept as a draft, the files a message takes and the Documents page's drop,
// the question cards' answers, the composer's switches and its place on the page and above a phone's keyboard.

import { requestFailed } from "./connection.js";
import { enter, followFrom, questions, scroller } from "./transcript.js";

export const newRequestId = () =>
	crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

// --- Composer -------------------------------------------------------------------------------------------------
// Enter sends on a keyboard, Shift+Enter adds a line; on phones the button sends. Each message carries a request
// ID, so a send retried after a network hiccup lands only once; editing the text makes it a new message.
export function composer() {
	return document.getElementById("composer");
}
/** Whether `element` is one of the composer's fields: never on a page without one. */
const inComposer = (element) => {
	const form = composer();
	return form !== null && element?.form === form;
};
const composerBlock = () => document.getElementById("composer-block");

export function freshRequestId() {
	const form = composer();
	if (form) {
		form.elements.requestId.value = newRequestId();
	}
}

// An unsent message belongs to the page it was typed on, not to the page's HTML: keep it in localStorage under the
// page's path, so opening a thread and coming back — or closing the tab — leaves it in the composer. Sending clears
// it. A browser that denies storage keeps its drafts only for as long as the page lives, as before.
const DRAFT_PREFIX = "draft:";
/** A draft nobody came back to in this long is dropped, so threads left with one do not pile up in storage. */
const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const draftKey = () => `${DRAFT_PREFIX}${location.pathname}`;

/** A stored draft as `{ text, at }`. A bare string is a draft saved before drafts carried their date. */
function readDraft(raw) {
	try {
		const draft = JSON.parse(raw);
		if (typeof draft?.text === "string" && typeof draft.at === "number") {
			return draft;
		}
	} catch {
		// Not JSON: an older, undated draft.
	}
	return { text: raw, at: undefined };
}

// A message on its way stays in the draft, before what is typed meanwhile, until the server has it: a page closed or
// reloaded in between still has it.
function saveDraft() {
	const form = composer();
	if (!form) {
		return;
	}
	const text = withSent(form.elements.text.value);
	try {
		if (text.trim() === "") {
			localStorage.removeItem(draftKey());
		} else {
			localStorage.setItem(draftKey(), JSON.stringify({ text, at: Date.now() }));
		}
	} catch {
		// Private mode or a full store: the draft is not persisted.
	}
}

export function restoreDraft() {
	const form = composer();
	// A page restored from the back/forward cache still has its textarea: never overwrite what is newer.
	if (form?.elements.text.value !== "") {
		return;
	}
	try {
		const raw = localStorage.getItem(draftKey());
		if (raw !== null) {
			form.elements.text.value = readDraft(raw).text;
		}
	} catch {
		// See saveDraft.
	}
}

/** Drops the drafts of every page that nobody came back to in DRAFT_MAX_AGE_MS; dates the undated ones from now. */
export function pruneDrafts() {
	try {
		const keys = [];
		for (let index = 0; index < localStorage.length; index++) {
			const key = localStorage.key(index);
			if (key?.startsWith(DRAFT_PREFIX)) {
				keys.push(key);
			}
		}
		for (const key of keys) {
			const raw = localStorage.getItem(key);
			if (raw === null) {
				continue;
			}
			const draft = readDraft(raw);
			if (draft.at === undefined) {
				localStorage.setItem(key, JSON.stringify({ text: draft.text, at: Date.now() }));
			} else if (Date.now() - draft.at > DRAFT_MAX_AGE_MS) {
				localStorage.removeItem(key);
			}
		}
	} catch {
		// See saveDraft.
	}
}

// --- Attachments ---------------------------------------------------------------------------------------------
// Each file picked, dropped or pasted is uploaded on its own, as the request body, while the message is written. The
// server answers with its chip, whose hidden input sends the file with the message, or with a chip that says why it
// was refused. A file still uploading holds the send back, and its chip says how much has gone up: XMLHttpRequest
// rather than fetch, which cannot tell.
const UPLOAD_PATH = "/files";
const fileList = () => document.getElementById("composer-files");
const uploadPercent = new Intl.NumberFormat(document.documentElement.lang || undefined, { style: "percent" });

/** The files the message being written carries, and whether one is still uploading. */
function attachments() {
	const list = fileList();
	return {
		ready: list?.querySelectorAll("[data-upload]").length ?? 0,
		uploading: list?.querySelector("[data-uploading]") != null,
	};
}

// A different set of files is a different message: it gets a new request ID, as edited text does.
function attachmentsChanged() {
	freshRequestId();
	syncSend();
}

function uploadFailed(chip) {
	delete chip.dataset.uploading;
	const status = chip.querySelector("[data-status]");
	if (status) {
		status.textContent = status.dataset.failedLabel ?? "";
		status.classList.add("text-destructive");
	}
}

/**
 * Sends `file` alone in the body to `POST /files`, which stores it as it arrives and answers with its chip: `ended` gets
 * the request once it is over, however it ended, `progress` the share sent so far, and `headers` go with it.
 */
function sendFile(file, ended, progress, headers = {}) {
	const request = new XMLHttpRequest();
	if (progress) {
		request.upload.addEventListener("progress", (event) => {
			if (event.lengthComputable) {
				progress(event.loaded / event.total);
			}
		});
	}
	request.addEventListener("loadend", () => ended(request));
	request.open("POST", UPLOAD_PATH);
	request.setRequestHeader("HX-Request", "true");
	request.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
	for (const [name, value] of Object.entries(headers)) {
		request.setRequestHeader(name, value);
	}
	request.send(file);
	return request;
}

/**
 * The chip the server answered an upload with, its own `UploadChip` or `RefusedChip`, or `undefined` when the answer is
 * anything else: a proxy's error page, or none at all.
 */
function chipOf(request) {
	if (!(request.getResponseHeader("content-type") ?? "").startsWith("text/html")) {
		return undefined;
	}
	const chip = new DOMParser().parseFromString(request.responseText, "text/html").body.firstElementChild;
	return chip?.matches("li.file-chip[data-upload], li.file-chip[data-refused]") ? chip : undefined;
}

/**
 * What the server checks a message's file against, the model the message would go out on: the page it is written on,
 * whose conversation's entry the server reads, and on a draft the entry picked, once the person picked one.
 */
function uploadHeaders() {
	const picked = composer()?.elements.model;
	return {
		"HX-Current-URL": location.href,
		...(picked && !picked.disabled ? { "X-Model": encodeURIComponent(picked.value) } : {}),
	};
}

function uploadFiles(files) {
	const list = fileList();
	const template = document.getElementById("upload-chip");
	if (!list || !template) {
		return;
	}
	for (const file of files) {
		const chip = template.content.firstElementChild.cloneNode(true);
		chip.querySelector("[data-name]").textContent = file.name;
		const remove = chip.querySelector("[data-remove-file]");
		for (const attribute of ["aria-label", "data-tooltip"]) {
			remove?.setAttribute(
				attribute,
				(remove.getAttribute(attribute) ?? "").replace("{name}", () => file.name),
			);
		}
		const status = chip.querySelector("[data-status]");
		list.appendChild(chip);
		// Taking the chip off stops its upload (`uploadRequest`).
		chip.uploadRequest = sendFile(
			file,
			// After the answer, a lost connection or the chip taken off.
			(request) => {
				if (chip.isConnected) {
					// A refusal is a chip too; anything else (a proxy's error page, no answer at all) is a failed upload.
					const answered = chipOf(request);
					if (answered) {
						chip.replaceWith(answered);
					} else {
						console.error("upload failed", request.status);
						uploadFailed(chip);
						requestFailed(request.status);
					}
				}
				attachmentsChanged();
			},
			// Rounded down, so 100 % means every byte is up and only the server's answer is left.
			(sent) => {
				if (status?.dataset.progressLabel) {
					const share = Math.floor(sent * 100) / 100;
					status.textContent = status.dataset.progressLabel.replace("{percent}", () => uploadPercent.format(share));
				}
			},
			uploadHeaders(),
		);
	}
	attachmentsChanged();
}

document.addEventListener("click", (event) => {
	const remove = event.target.closest?.("[data-remove-file]");
	if (remove) {
		const chip = remove.closest(".file-chip");
		// Off the page first: an aborted request ends at once, and a chip still there would show as failed.
		chip?.remove();
		chip?.uploadRequest?.abort();
		attachmentsChanged();
		focusComposer();
		return;
	}
	if (event.target.closest?.("[data-attach]")) {
		document.getElementById("composer-file-input")?.click();
	}
});

document.addEventListener("change", (event) => {
	if (event.target.id !== "composer-file-input") {
		return;
	}
	uploadFiles([...event.target.files]);
	// The same file picked again is a change again.
	event.target.value = "";
	focusComposer();
});

// Pasting a file, or an image copied from a page, attaches it. Some apps put a picture of copied text beside the text:
// that stays a text paste.
document.addEventListener("paste", (event) => {
	if (!inComposer(event.target)) {
		return;
	}
	const files = [...(event.clipboardData?.files ?? [])];
	const text = event.clipboardData?.getData("text/plain").trim() ?? "";
	if (files.length === 0 || (text !== "" && !files.some((file) => file.name === text))) {
		return;
	}
	event.preventDefault();
	uploadFiles(files);
});

// A file dropped anywhere on a page with a composer is attached; the browser would otherwise open it in place of the app.
const draggingFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes("Files");
document.addEventListener("dragover", (event) => {
	if (!draggingFiles(event) || !composer()) {
		return;
	}
	event.preventDefault();
	document.body.dataset.dragging = "true";
});
document.addEventListener("dragleave", (event) => {
	// Leaving the window, not one element for another.
	if (event.relatedTarget === null) {
		delete document.body.dataset.dragging;
	}
});
document.addEventListener("drop", (event) => {
	delete document.body.dataset.dragging;
	if (!draggingFiles(event) || !composer()) {
		return;
	}
	event.preventDefault();
	uploadFiles([...event.dataTransfer.files]);
	focusComposer();
});

/**
 * Whether there is a message to send: text or files, no file still on its way up, no message on its way already (htmx's
 * request class), and a network to send it on.
 */
function readyToSend() {
	const form = composer();
	if (!form || !navigator.onLine || form.classList.contains("htmx-request")) {
		return false;
	}
	const { ready, uploading } = attachments();
	return !uploading && (form.elements.text.value.trim() !== "" || ready > 0);
}

// The arrow stays muted until there is something to send.
export function syncSend() {
	const send = composer()?.querySelector("[data-send]");
	if (send) {
		send.disabled = !readyToSend();
	}
}

// Put the caret in the composer after a send and on a new chat, on a phone too. iOS refuses to raise the
// keyboard without a user gesture — even in an installed PWA — so the first tap may still be needed there; the
// textarea's `autofocus` is the best effort on launch. preventScroll keeps the transcript where it was.
export function focusComposer() {
	composer()?.elements.text.focus({ preventScroll: true });
}

// The composer opens into its two rows on a phone (app.css) once its text is focused, and folds back into its pill, when
// empty, only once the focus goes nowhere: a tap on the transcript, a swipe down it, another app. Focus that moves on
// to a button, the +, or a message's editor keeps it open, so the transcript's end never moves for a moment. Safari on
// iOS focuses no button on a tap, so the blur a press inside the composer causes, as on the +, keeps it open too, until
// a press elsewhere finds the focus nowhere. The press counts until its click, or the blur it caused.
let pressedInside = false;
document.addEventListener(
	"click",
	() => {
		pressedInside = false;
	},
	true,
);
document.addEventListener(
	"pointerdown",
	(event) => {
		const form = composer();
		pressedInside = form?.contains(event.target) === true;
		const focused = document.activeElement;
		if (form && !pressedInside && (focused === null || focused === document.body)) {
			delete form.dataset.open;
		}
	},
	true,
);
function syncOpen(event) {
	const form = composer();
	if (form && event.type === "focusin" && event.target === form.elements.text) {
		form.dataset.open = "";
	} else if (form && event.type === "focusout" && event.relatedTarget === null) {
		if (!pressedInside) {
			delete form.dataset.open;
		}
		pressedInside = false;
	}
}
document.addEventListener("focusin", syncOpen);
document.addEventListener("focusout", syncOpen);
if (document.activeElement === composer()?.elements.text) {
	composer().dataset.open = "";
}

document.addEventListener("input", (event) => {
	if (!inComposer(event.target)) {
		return;
	}
	saveDraft();
	freshRequestId();
	syncSend();
});

document.addEventListener("keydown", (event) => {
	const box = event.target;
	if (event.key !== "Enter" || !inComposer(box) || box.tagName !== "TEXTAREA") {
		return;
	}
	if (event.shiftKey || event.isComposing || !matchMedia("(pointer: fine)").matches) {
		return;
	}
	event.preventDefault();
	if (readyToSend()) {
		box.form.requestSubmit();
	}
});

// The questions on the page when a message leaves: the one sent comes next, before or after the response. An answer to
// a question card is a message too.
let questionsAtSend = 0;
// What the composer's message carried, its text, its files' chips and its request ID. It leaves the composer as it is
// sent, for a pending copy at the end of the transcript, so what the reader types or attaches meanwhile is a new message.
let sentMessage;
/** `typed` after the text of the message on its way, if there is one: what the composer held before it was sent. */
const withSent = (typed) => [sentMessage?.text ?? "", typed].filter((text) => text.trim() !== "").join("\n");
const isAnswerForm = (elt) => elt.matches?.("form[data-ask]") === true;
document.addEventListener("htmx:beforeRequest", (event) => {
	const form = composer();
	if (event.detail.elt === form || isAnswerForm(event.detail.elt)) {
		questionsAtSend = questions().length;
	}
	if (event.detail.elt !== form) {
		return;
	}
	// htmx has read the form by now: emptying it changes nothing of what is sent.
	sentMessage = {
		text: form.elements.text.value,
		chips: [...(fileList()?.children ?? [])],
		requestId: form.elements.requestId.value,
	};
	showPending(sentMessage);
	form.elements.text.value = "";
	for (const chip of sentMessage.chips) {
		chip.remove();
	}
	saveDraft();
	followFrom(questionsAtSend + 1);
});

// While a message is on its way, Send is a spinner (app.css) that takes no second tap: htmx would queue it, and send
// the emptied form once the first one is answered.
document.addEventListener("htmx:beforeSend", (event) => {
	if (event.detail.elt === composer()) {
		syncSend();
	}
});

document.addEventListener("htmx:afterRequest", (event) => {
	const form = composer();
	const answered = isAnswerForm(event.detail.elt);
	if (event.detail.elt !== form && !answered) {
		return;
	}
	// A response with HX-Redirect (the draft page's first message) has no `successful` in htmx's response info:
	// read the status instead, so that send clears its draft and its error message like any other.
	const status = event.detail.xhr?.status ?? 0;
	const successful = event.detail.successful ?? (status >= 200 && status < 300);
	document.body.dataset.sendError = successful ? "false" : "true";
	if (!answered) {
		// A message the stream already brought was sent, whatever the answer says: its pending copy is gone, and it does
		// not come back to the composer. One that failed does, before what the reader typed or attached meanwhile, as the
		// composer held it; with something added, it is a new message.
		if (!successful && dropPending(sentMessage?.requestId)) {
			const added = isWriting();
			form.elements.text.value = withSent(form.elements.text.value);
			fileList()?.prepend(...sentMessage.chips);
			form.elements.requestId.value = added ? newRequestId() : sentMessage.requestId;
		} else if (successful) {
			freshRequestId();
			// A message sent again that had landed already brings no snapshot: the transcript holds it.
			settlePending();
			// Accepted, it shows in the next transcript snapshot, or the notice of a Stop that withdrew it does.
			if (sentMessage !== undefined) {
				pendingOf(sentMessage.requestId)?.setAttribute("data-sent", "");
			}
		}
		sentMessage = undefined;
		saveDraft();
	}
	if (successful) {
		followFrom(questionsAtSend + 1);
		if (!answered) {
			focusComposer();
		}
	}
	// Sent or not, Send is the arrow again; after the draft page's first message it spins on until the thread opens.
	if (!answered) {
		syncSend();
	}
});

// --- Pending messages -----------------------------------------------------------------------------------------
// A message shows at the end of the transcript as it leaves, faded like a queued one, from the server's template. It
// stays through every snapshot until one holds a message with its request ID, so an answer streaming meanwhile does not
// make it flicker; a failed send takes it away. On the draft page, which has no stream, it stays until the thread opens.
const pendingList = () => document.getElementById("pending-messages");

function showPending({ text, chips, requestId }) {
	const list = pendingList();
	const template = document.getElementById("pending-message");
	if (!list || !template) {
		return;
	}
	const message = template.content.firstElementChild.cloneNode(true);
	message.dataset.requestId = requestId;
	const said = message.querySelector("[data-pending-text]");
	if (text.trim() === "") {
		said.closest(".bubble-own").remove();
	} else {
		said.textContent = text.trim();
	}
	// The files it takes, as their chips without the button that takes them off.
	const files = message.querySelector("[data-pending-files]");
	for (const chip of chips.filter((candidate) => candidate.matches("[data-upload]"))) {
		const copy = chip.cloneNode(true);
		copy.querySelector("[data-remove-file]")?.remove();
		files.append(copy);
	}
	if (files.children.length === 0) {
		files.remove();
	}
	list.append(message);
	enter(message);
	syncEmpty();
}

/** The pending copy of the message sent with `requestId`, if it still shows. */
const pendingOf = (requestId) =>
	[...(pendingList()?.children ?? [])].find((message) => message.dataset.requestId === requestId);

/** Takes away the pending copy of the message sent with `requestId`; whether it still showed. */
function dropPending(requestId) {
	const message = pendingOf(requestId);
	message?.remove();
	syncEmpty();
	return message !== undefined;
}

/** Whether the reader is writing something: text or files in the composer. */
function isWriting() {
	// A page with no composer has nothing being written.
	const text = composer()?.elements.text.value.trim() ?? "";
	return text !== "" || (fileList()?.children.length ?? 0) > 0;
}

/**
 * Whether the composer holds what a reload would lose: text or files, a recording until its text lands, or a message on
 * its way, which a failed send puts back. One the server has shows again after a reload.
 */
export const composing = () => isWriting() || composer()?.dataset.dictating !== undefined || sentMessage !== undefined;

/** Whether `node`, a message a snapshot drew or what holds it, was showing as pending: it is not new to the reader. */
export function wasPending(node) {
	const message = node.matches("[data-request-id]") ? node : node.querySelector("[data-request-id]");
	return message !== null && pendingOf(message.dataset.requestId) !== undefined;
}

/**
 * After a snapshot of `region`: the pending messages it brought go, the transcript's own taking their place. A
 * transcript snapshot also takes away those the server accepted that it does not show: withdrawn by a Stop, say.
 */
export function settlePending(region) {
	for (const message of [...(pendingList()?.children ?? [])]) {
		const id = CSS.escape(message.dataset.requestId);
		const shown = document.querySelector(`#entries [data-request-id="${id}"], #live [data-request-id="${id}"]`);
		if (shown || (region?.id === "entries" && message.dataset.sent !== undefined)) {
			message.remove();
		}
	}
}

// A page the browser kept (Back to the draft after it opened its thread) shows no message on its way any more.
addEventListener("pageshow", (event) => {
	if (event.persisted) {
		pendingList()?.replaceChildren();
		syncEmpty();
	}
});

// --- Question cards -----------------------------------------------------------------------------------------
// A card's Send waits for an answer: an option picked or words typed. The server draws it disabled, and every
// transcript update draws it again, so it is set after each one too.
export function syncAsk() {
	for (const form of document.querySelectorAll("form[data-ask]")) {
		const send = form.querySelector("[data-ask-send]");
		if (!send) {
			continue;
		}
		send.disabled = !Array.from(form.elements).some((field) =>
			field.type === "radio" || field.type === "checkbox"
				? field.checked
				: field.type === "text" && field.value.trim() !== "",
		);
	}
}

document.addEventListener("input", (event) => {
	if (event.target.form && isAnswerForm(event.target.form)) {
		syncAsk();
	}
});

// --- Empty state and composer placement ---------------------------------------------------------------------
// An empty conversation shows the centered hero with the composer; the first message moves it to the footer.
const welcome = document.getElementById("welcome");
const welcomeComposer = document.getElementById("welcome-composer");
const footerComposer = document.getElementById("footer-composer");

export function syncEmpty() {
	// The new chat's draft page has no transcript at all, so it is empty by definition, until a message leaves it.
	const entries = document.getElementById("entries");
	const empty =
		(entries === null || entries.querySelector("[data-empty]")?.dataset.empty === "true") &&
		!pendingList()?.firstElementChild;
	document.body.dataset.empty = empty ? "true" : "false";
	if (welcome) {
		welcome.classList.toggle("hidden", !empty);
	}
	const block = composerBlock();
	if (block) {
		// Moving the block between the hero and the footer re-inserts it, which drops focus: keep the caret in
		// the textarea across the first send.
		const typing = block.contains(document.activeElement);
		const parent = block.parentElement;
		if (empty && welcomeComposer && !welcomeComposer.contains(block)) {
			welcomeComposer.appendChild(block);
		} else if (!empty && footerComposer && !footerComposer.contains(block)) {
			footerComposer.appendChild(block);
		}
		if (typing && block.parentElement !== parent) {
			composer()?.elements.text.focus({ preventScroll: true });
		}
	}
	syncSend();
}

// --- The composer's switches ----------------------------------------------------------------------------------
// The "+" menu's switches, such as the library's: a draft's sets the hidden field its first message carries, sent only
// once flipped so an untouched one follows Settings, and a conversation's (`data-post`) posts at once. A switch is a menu
// item, so the menu's keys reach it. Basecoat's dropdown closes the menu on any item's click or Enter: a switch flips
// here instead, before the dropdown hears of it, so several can be flipped in one opening and focus stays where it is.
// Attach files, Escape and a tap outside still close the menu.
function flip(item) {
	const name = item.dataset.composerSwitch;
	const on = item.getAttribute("aria-checked") !== "true";
	item.setAttribute("aria-checked", on ? "true" : "false");
	const field = composer()?.elements[name];
	if (field) {
		field.value = on ? "on" : "off";
		field.disabled = false;
	}
	if (item.dataset.post) {
		// From the switch itself: htmx keeps one waiting request per element, and switches flipped quickly from one
		// element would drop all but the first and the last.
		htmx.ajax("POST", item.dataset.post, { source: item, values: { [name]: on ? "on" : "off" }, swap: "none" });
	}
}

document.addEventListener(
	"click",
	(event) => {
		const item = event.target.closest?.("[data-composer-switch]");
		if (item) {
			event.stopPropagation();
			flip(item);
		}
	},
	true,
);
// Enter or Space on the item the arrows reached, or on the switch a click left the focus on: flipped once, the key's own
// click on the focused button held back too.
document.addEventListener(
	"keydown",
	(event) => {
		if (event.key !== "Enter" && event.key !== " ") {
			return;
		}
		const menu = event.target.closest?.(".composer-menu");
		if (menu?.querySelector("#composer-menu-trigger")?.getAttribute("aria-expanded") !== "true") {
			return;
		}
		const item = menu.querySelector('[role="menu"] > .active') ?? event.target.closest('[role="menu"] > *');
		if (item?.matches("[data-composer-switch]")) {
			event.preventDefault();
			event.stopPropagation();
			flip(item);
		}
	},
	true,
);

// --- The composer's model picker ------------------------------------------------------------------------------
// The menu right of the "+" lists the entries of MODELS. Basecoat ticks the one picked and closes the menu; here the
// button takes its name, then a draft's hidden field, sent only once the person picks so an untouched draft follows
// `default`, carries it with the first message, and a conversation's pick posts at once. Picking the entry the button
// already names changes nothing, unless it stands in for one no longer offered, whose note then goes.
document.addEventListener("click", (event) => {
	const item = event.target.closest?.("[data-model-option]");
	const picker = item?.closest(".composer-model");
	if (!picker) {
		return;
	}
	const name = item.dataset.modelOption;
	const shown = picker.querySelector("[data-model-name]");
	const missing = picker.querySelector(".composer-model-missing");
	if (name === shown.textContent && !missing) {
		return;
	}
	shown.textContent = name;
	picker.querySelector(":scope > button").setAttribute(
		"aria-label",
		picker.dataset.label.replace("{entry}", () => name),
	);
	if (missing) {
		missing.remove();
		picker.querySelector('[role="menu"]').removeAttribute("aria-describedby");
	}
	const field = composer()?.elements.model;
	if (field) {
		field.value = name;
		field.disabled = false;
	}
	if (picker.dataset.post) {
		// From the picker itself, so picks made quickly one after another reach the server in order, the last one last.
		htmx.ajax("POST", picker.dataset.post, { source: picker, values: { model: name }, swap: "none" });
	}
});

// --- Libraries ----------------------------------------------------------------------------------------------
// A library's section (the Documents page's, a project's) takes files picked or dropped on it: each is uploaded like an
// attachment (`POST /files`, which answers its chip), then added to the library by its hash and name; the page comes
// back with it, and again over the stream once Mamilou has described it.
function addToLibrary(input, files) {
	const action = input.dataset.libraryUpload;
	const status = input.closest(".library")?.querySelector("[data-library-status]");
	const say = (text, failed) => {
		if (status) {
			status.textContent = text;
			status.hidden = text === "";
			status.classList.toggle("text-destructive", failed);
		}
	};
	let queue = Promise.resolve();
	for (const file of files) {
		queue = queue.then(
			() =>
				new Promise((resolve) => {
					const failed = () =>
						say(
							(input.dataset.failed ?? "").replace("{name}", () => file.name),
							true,
						);
					say(
						(input.dataset.uploading ?? "").replace("{name}", () => file.name),
						false,
					);
					sendFile(file, (request) => {
						const chip = chipOf(request);
						const value = chip?.querySelector("input[name=file]")?.value;
						if (request.status !== 200 || !value) {
							// A file the upload refused says why, as its chip does in the composer.
							const reason = chip?.matches("[data-refused]")
								? chip.querySelector(".file-chip-meta")?.textContent?.trim()
								: undefined;
							if (reason) {
								say(`${file.name}: ${reason}`, true);
							} else {
								failed();
							}
							requestFailed(request.status);
							resolve();
							return;
						}
						// htmx.ajax settles whatever the answer: its own event says whether the library took the file, and the
						// app's refusal (a 409) says why.
						let outcome;
						const watch = (event) => {
							if (event.detail.requestConfig?.path === action) {
								outcome = event.detail;
							}
						};
						document.addEventListener("htmx:afterRequest", watch);
						htmx
							.ajax("POST", action, { target: "#notes-main", swap: "morph:innerHTML", values: { file: value } })
							.then(() => {
								if (outcome?.successful) {
									say("", false);
								} else if (outcome?.xhr?.status === 409 && outcome.xhr.responseText) {
									say(outcome.xhr.responseText, true);
								} else {
									failed();
								}
							}, failed)
							.finally(() => {
								document.removeEventListener("htmx:afterRequest", watch);
								resolve();
							});
					});
				}),
		);
	}
}

document.addEventListener("click", (event) => {
	const pick = event.target.closest?.("[data-library-pick]");
	pick?.closest(".library")?.querySelector("input[data-library-upload]")?.click();
});
document.addEventListener("change", (event) => {
	const input = event.target;
	if (!input.matches?.("input[data-library-upload]")) {
		return;
	}
	addToLibrary(input, [...input.files]);
	input.value = "";
});

document.addEventListener("dragover", (event) => {
	if (draggingFiles(event) && event.target.closest?.(".library")) {
		event.preventDefault();
	}
});
document.addEventListener("drop", (event) => {
	const input = event.target.closest?.(".library")?.querySelector("input[data-library-upload]");
	if (!draggingFiles(event) || !input) {
		return;
	}
	event.preventDefault();
	addToLibrary(input, [...event.dataTransfer.files]);
});

// --- The phone's keyboard -----------------------------------------------------------------------------------
// Safari on iOS lays the keyboard over the page instead of resizing it, and pans the page to the focused field. The
// page follows the visual viewport instead, the part of the screen left visible: its height and where it starts, so
// the composer sits right above the keyboard and the header stays on top. Elsewhere those numbers are the window's
// own. Zoomed in, the page keeps its size, or pinch-zoom would only lay it out again smaller.
const visible = window.visualViewport;

function fitViewport() {
	const html = document.documentElement;
	const root = html.style;
	if (Math.abs(visible.scale - 1) > 0.01) {
		root.removeProperty("--viewport-height");
		root.removeProperty("--viewport-top");
		delete html.dataset.keyboard;
		return;
	}
	root.setProperty("--viewport-height", `${visible.height}px`);
	root.setProperty("--viewport-top", `${visible.offsetTop}px`);
	// A keyboard takes a good part of the page; a browser toolbar showing or hiding never does. The home page's
	// composer then moves down above it (data-keyboard).
	if (visible.height < html.clientHeight * 0.8) {
		html.dataset.keyboard = "";
	} else {
		delete html.dataset.keyboard;
	}
}

if (visible) {
	visible.addEventListener("resize", fitViewport);
	visible.addEventListener("scroll", fitViewport);
	fitViewport();
}

// Scrolling back through the transcript while typing puts the keyboard away, as a messaging app does: a finger drawn
// down the transcript blurs the composer, which keeps its draft. The drag must be mostly vertical, so a code block or
// table swiped sideways keeps the keyboard, and the empty page, where the composer sits in the transcript, keeps it too.
const DISMISS_DRAG = 24;
let dragStart;

scroller()?.addEventListener(
	"touchstart",
	(event) => {
		const touch = event.touches.length === 1 ? event.touches[0] : undefined;
		dragStart = touch && { x: touch.clientX, y: touch.clientY };
	},
	{ passive: true },
);
scroller()?.addEventListener(
	"touchmove",
	(event) => {
		const touch = event.touches[0];
		if (!(dragStart && touch) || event.touches.length > 1) {
			return;
		}
		const down = touch.clientY - dragStart.y;
		if (down < DISMISS_DRAG || Math.abs(touch.clientX - dragStart.x) > down) {
			return;
		}
		dragStart = undefined;
		const text = composer()?.elements.text;
		if (text && document.activeElement === text && document.body.dataset.empty !== "true") {
			text.blur();
		}
	},
	{ passive: true },
);
