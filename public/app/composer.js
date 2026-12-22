// The composer: what is typed and kept as a draft, the files a message takes, a message on its way until the transcript
// has it, and the composer's place on the page. Its menus are app/composer-menus.js.
import { requestFailed } from "./connection.js";
import { isAnswerForm, succeeded } from "./forms.js";
import { enter, followFrom, questions } from "./transcript.js";
import { chipOf, draggingFiles, sendFile } from "./uploads.js";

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

// A file dropped anywhere on a page with a composer is attached; the browser would otherwise open it in place of the
// app.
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

// The composer opens into its two rows on a phone (app.css) once its text is focused, and folds back into its pill,
// when empty, only once the focus goes nowhere: a tap on the transcript, a swipe down it, another app. Focus that moves
// on to a button, the +, or a message's editor keeps it open, so the transcript's end never moves for a moment. Safari
// on iOS focuses no button on a tap, so the blur a press inside the composer causes, as on the +, keeps it open too,
// until a press elsewhere finds the focus nowhere. The press counts until its click, or the blur it caused.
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
// sent, for a pending copy at the end of the transcript, so what the reader types or attaches meanwhile is a new
// message.
let sentMessage;
/** `typed` after the text of the message on its way, if there is one: what the composer held before it was sent. */
const withSent = (typed) => [sentMessage?.text ?? "", typed].filter((text) => text.trim() !== "").join("\n");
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
	const successful = succeeded(event);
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
// make it flicker; a failed send takes it away. On the draft page, which has no stream, it stays until the thread
// opens.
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
