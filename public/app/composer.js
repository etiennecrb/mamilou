// The composer: what is typed and kept as a draft, the files a message takes, a message on its way until the transcript
// has it, and the composer's place on the page. Its menus are app/composer-menus.js.
//
// A file or a message on its way goes on when the reader leaves its page (app/navigate.js): what comes of it is done in
// the composer it was for, `form`, in its own view, and only what shows is done in the one shown.
import { mouse } from "./browser.js";
import { requestFailed, whyFailed } from "./connection.js";
import { isAnswerForm, succeeded } from "./forms.js";
import { reasonOf, SIGN_IN_ENDED } from "./requests.js";
import { enter, followFrom, questions } from "./transcript.js";
import { chipOf, draggingFiles, sendFile } from "./uploads.js";
import { addressOf, view, viewOf } from "./view.js";

export const newRequestId = () =>
	crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

// --- Composer -------------------------------------------------------------------------------------------------
// Enter sends on a keyboard, Shift+Enter adds a line; on phones the button sends. Each message carries a request
// ID, so a send retried after a network hiccup lands only once; editing the text makes it a new message.
export function composer() {
	return document.getElementById("composer");
}
const isComposer = (element) => element?.id === "composer";
/** Whether `element` is one of the composer's fields: never on a page without one. */
const inComposer = (element) => isComposer(element?.form);

function freshRequestId(form) {
	form.elements.requestId.value = newRequestId();
}

// An unsent message belongs to the page it was typed on, not to the page's HTML: keep it in localStorage under the
// page's path, so opening a thread and coming back — or closing the tab — leaves it in the composer. Sending clears
// it. A browser that denies storage keeps its drafts only for as long as the page lives, as before.
const DRAFT_PREFIX = "draft:";
/** A draft nobody came back to in this long is dropped, so threads left with one do not pile up in storage. */
const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const draftKey = (form) => `${DRAFT_PREFIX}${viewOf(form).dataset.path}`;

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
function saveDraft(form) {
	const text = withSent(form);
	try {
		if (text.trim() === "") {
			localStorage.removeItem(draftKey(form));
		} else {
			localStorage.setItem(draftKey(form), JSON.stringify({ text, at: Date.now() }));
		}
	} catch {
		// Private mode or a full store: the draft is not persisted.
	}
}

function restoreDraft(form) {
	// A view kept, or a page restored from the back/forward cache, still has its textarea: never overwrite what is newer,
	// nor put back what is on its way.
	if (form.elements.text.value !== "" || sent.has(form)) {
		return;
	}
	try {
		const raw = localStorage.getItem(draftKey(form));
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
const fileList = (form) => form.querySelector("#composer-files");
const uploadPercent = new Intl.NumberFormat(document.documentElement.lang || undefined, { style: "percent" });

/** The files the message being written carries, and whether one is still uploading. */
function attachments(form) {
	const list = fileList(form);
	return {
		ready: list.querySelectorAll("[data-upload]").length,
		uploading: list.querySelector("[data-uploading]") !== null,
	};
}

// A message changed, its text or its files, is a new one.
function changed(form) {
	freshRequestId(form);
	syncSend(form);
}

function uploadFailed(chip, unread) {
	delete chip.dataset.uploading;
	chip.dataset.refused = "";
	const status = chip.querySelector("[data-status]");
	if (status) {
		status.textContent = (unread ? status.dataset.unreadLabel : status.dataset.failedLabel) ?? "";
	}
}

/**
 * What the server checks a message's file against, the model the message would go out on: the page it is written on,
 * whose conversation's entry the server reads, and on a draft the entry picked, once the person picked one.
 */
function uploadHeaders(form) {
	const picked = form.elements.model;
	return {
		"HX-Current-URL": addressOf(viewOf(form)),
		...(picked && !picked.disabled ? { "X-Model": encodeURIComponent(picked.value) } : {}),
	};
}

function uploadFiles(files) {
	const form = composer();
	const template = document.getElementById("upload-chip");
	if (!form || !template) {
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
		fileList(form).append(chip);
		// Taking the chip off stops its upload (`uploadRequest`).
		chip.uploadRequest = sendFile(
			file,
			// After the answer, a lost connection, a file that cannot be read or the chip taken off.
			(request, unread) => {
				// The composer it is in by now, if it was not taken off: a new chat's hands it to its conversation's
				// (`openComposer`).
				const taker = chip.closest("#composer");
				if (!taker) {
					return;
				}
				// A refusal is a chip too; anything else (a proxy's error page, no answer at all) is a failed upload.
				const answered = chipOf(request);
				if (answered) {
					chip.replaceWith(answered);
				} else {
					console.error("upload failed", unread ? "its file cannot be read" : request.status);
					uploadFailed(chip, unread);
					if (!unread) {
						requestFailed(request.status);
					}
				}
				changed(taker);
			},
			// Rounded down, so 100 % means every byte is up and only the server's answer is left.
			(sent) => {
				if (status?.dataset.progressLabel) {
					const share = Math.floor(sent * 100) / 100;
					status.textContent = status.dataset.progressLabel.replace("{percent}", () => uploadPercent.format(share));
				}
			},
			uploadHeaders(form),
		);
	}
	changed(form);
}

document.addEventListener("click", (event) => {
	const remove = event.target.closest?.("[data-remove-file]");
	if (remove) {
		const chip = remove.closest(".file-chip");
		const form = chip.closest("#composer");
		// Off the page first: an aborted request ends at once, and a chip still there would show as failed.
		chip.remove();
		chip.uploadRequest?.abort();
		changed(form);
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
function readyToSend(form) {
	if (!navigator.onLine || form.classList.contains("htmx-request")) {
		return false;
	}
	const { ready, uploading } = attachments(form);
	return !uploading && (form.elements.text.value.trim() !== "" || ready > 0);
}

// The arrow stays muted until there is something to send.
export function syncSend(form = composer()) {
	if (form) {
		form.querySelector("[data-send]").disabled = !readyToSend(form);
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
// Folding moves the end of the transcript, and a tap whose button moved from under it clicks nothing: so it waits for
// the click, which follows the blur at once on a touch screen, and a press on a control folds only as it clicks, or as
// it turns out to be a scroll.
const CONTROL = "a, button, input, label, select, summary, textarea";
let pressedInside = false;
let folding;
function foldAfterClick(form) {
	clearTimeout(folding);
	folding = setTimeout(() => {
		delete form.dataset.open;
	});
}
/** The composer, when `event` is outside it and the focus is nowhere. */
function leftBy(event) {
	const form = composer();
	const focused = document.activeElement;
	return form && !form.contains(event.target) && (focused === null || focused === document.body) ? form : undefined;
}
for (const type of ["click", "pointercancel"]) {
	document.addEventListener(
		type,
		(event) => {
			pressedInside = false;
			const form = leftBy(event);
			if (form) {
				foldAfterClick(form);
			}
		},
		true,
	);
}
document.addEventListener(
	"pointerdown",
	(event) => {
		pressedInside = composer()?.contains(event.target) === true;
		const form = leftBy(event);
		if (form && !event.target.closest?.(CONTROL)) {
			delete form.dataset.open;
		}
	},
	true,
);
document.addEventListener("focusin", (event) => {
	clearTimeout(folding);
	const form = composer();
	if (form && event.target === form.elements.text) {
		form.dataset.open = "";
	}
});
document.addEventListener("focusout", (event) => {
	const form = composer();
	if (!form || event.relatedTarget !== null) {
		return;
	}
	if (!pressedInside) {
		foldAfterClick(form);
	}
	pressedInside = false;
});
document.addEventListener("view:leave", () => {
	delete composer()?.dataset.open;
});
if (document.activeElement === composer()?.elements.text) {
	composer().dataset.open = "";
}

/** After the composer's words changed, typed or dictated: they are its draft, and the message is a new one. */
export function written(form) {
	saveDraft(form);
	changed(form);
}
document.addEventListener("input", (event) => {
	if (inComposer(event.target)) {
		written(event.target.form);
	}
});

document.addEventListener("keydown", (event) => {
	const box = event.target;
	if (event.key !== "Enter" || !inComposer(box) || box.tagName !== "TEXTAREA") {
		return;
	}
	if (event.shiftKey || event.isComposing || !mouse.matches) {
		return;
	}
	event.preventDefault();
	if (readyToSend(box.form)) {
		box.form.requestSubmit();
	}
});

// The questions on the page when a message leaves, by the form it leaves from: the one sent comes next, before or after
// the response. An answer to a question card is a message too.
const questionsAtSend = new WeakMap();
// What each composer's message on its way carried, its text, its files' chips and its request ID. It leaves the
// composer as it is sent, for a pending copy at the end of the transcript, so what the reader types or attaches
// meanwhile is a new message.
const sent = new WeakMap();
/** The composer's text, after that of the message on its way if there is one: what it held before that was sent. */
const withSent = (form) =>
	[sent.get(form)?.text ?? "", form.elements.text.value].filter((text) => text.trim() !== "").join("\n");
document.addEventListener("htmx:beforeRequest", ({ detail: { elt: form } }) => {
	if (!isComposer(form) && !isAnswerForm(form)) {
		return;
	}
	questionsAtSend.set(form, questions().length);
	if (isAnswerForm(form)) {
		return;
	}
	// htmx has read the form by now: emptying it changes nothing of what is sent.
	const message = {
		text: form.elements.text.value,
		chips: [...fileList(form).children],
		requestId: form.elements.requestId.value,
	};
	sent.set(form, message);
	showPending(message);
	form.elements.text.value = "";
	for (const chip of message.chips) {
		chip.remove();
	}
	saveDraft(form);
	followFrom(questionsAtSend.get(form) + 1);
});

// While a message is on its way, Send is a spinner (app.css) that takes no second tap: htmx would queue it, and send
// the emptied form once the first one is answered.
document.addEventListener("htmx:beforeSend", ({ detail: { elt } }) => {
	if (isComposer(elt)) {
		syncSend(elt);
	}
});

document.addEventListener("htmx:afterRequest", (event) => {
	const { elt: form, xhr } = event.detail;
	if (!isComposer(form) && !isAnswerForm(form)) {
		return;
	}
	const successful = succeeded(event);
	const status = xhr?.status ?? 0;
	const page = viewOf(form);
	// The line under the composer says that it could not be sent, and why: once the sign-in ended, the page says that
	// itself (app/connection.js).
	page.dataset.sendError = successful || status === SIGN_IN_ENDED ? "false" : "true";
	if (!successful) {
		page.querySelector("[data-send-reason]").textContent = whyFailed(status, reasonOf(xhr));
	}
	if (isComposer(form)) {
		messageAnswered(form, successful);
	}
	if (successful && viewOf(form) === view()) {
		followFrom(questionsAtSend.get(form) + 1);
		if (isComposer(form)) {
			focusComposer();
		}
	}
	// Sent or not, Send is the arrow again; after the draft page's first message it spins on until the thread opens.
	if (isComposer(form)) {
		syncSend(form);
	}
});

/** The composer `form` once its message is answered: it is empty of it, or holds it again when it failed. */
function messageAnswered(form, successful) {
	const message = sent.get(form);
	const pending = pendingOf(form, message.requestId);
	// A message the stream already brought was sent, whatever the answer says: its pending copy is gone, and it does
	// not come back to the composer. One that failed does, before what the reader typed or attached meanwhile, as the
	// composer held it; with something added, it is a new message.
	if (!successful && pending) {
		pending.remove();
		const added = isWriting(form);
		form.elements.text.value = withSent(form);
		fileList(form).prepend(...message.chips);
		form.elements.requestId.value = added ? newRequestId() : message.requestId;
	} else if (successful) {
		freshRequestId(form);
		// Accepted, it shows in the next transcript snapshot, or the notice of a Stop that withdrew it does.
		pending?.setAttribute("data-sent", "");
	}
	sent.delete(form);
	saveDraft(form);
	if (viewOf(form) === view()) {
		// A message sent again that had landed already brings no snapshot: the transcript holds it.
		settlePending();
		syncEmpty();
	}
}

// --- From one page to the next --------------------------------------------------------------------------------
// The first message of a new chat ends its page, and the conversation it made opens a moment later: what the reader
// types, attaches or says meanwhile goes on there.
/** Whether the view `left` was a new chat whose message made the conversation that `opened` shows. */
export const startedFrom = (left, opened) =>
	left?.dataset.over !== undefined &&
	left.dataset.over === opened.dataset.path &&
	left.querySelector("#composer")?.classList.contains("htmx-request") === true;

/** Has the composer of the view that opens hold what was being written for it: in the new chat `left`, or its draft. */
export function openComposer(left) {
	const form = composer();
	if (!form) {
		return;
	}
	if (startedFrom(left, view())) {
		const before = left.querySelector("#composer");
		const { value, selectionStart, selectionEnd } = before.elements.text;
		form.elements.text.value = value;
		form.elements.text.setSelectionRange(selectionStart, selectionEnd);
		fileList(form).append(...fileList(before).children);
		before.elements.text.value = "";
		saveDraft(before);
		saveDraft(form);
	}
	restoreDraft(form);
	if (form.elements.requestId.value === "") {
		freshRequestId(form);
	}
}

// --- Pending messages -----------------------------------------------------------------------------------------
// A message shows at the end of the transcript as it leaves, faded like a queued one, from the server's template. It
// stays through every snapshot until one holds a message with its request ID, so an answer streaming meanwhile does not
// make it flicker; a failed send takes it away. On the draft page, whose stream has no transcript, it stays until the
// thread opens.
const pendingIn = (shown) => [...(shown.querySelector("#pending-messages")?.children ?? [])];

function showPending({ text, chips, requestId }) {
	const template = document.getElementById("pending-message");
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
	document.getElementById("pending-messages").append(message);
	enter(message);
	syncEmpty();
}

/** The pending copy of the message `form` sent with `requestId`, if it still shows. */
const pendingOf = (form, requestId) =>
	pendingIn(viewOf(form)).find((message) => message.dataset.requestId === requestId);

/** Whether something is written in the composer `form`: text or files. */
const isWriting = (form) => form.elements.text.value.trim() !== "" || fileList(form).children.length > 0;

/**
 * Whether the composer holds what a reload would lose: text or files, a recording until its text lands, or a message on
 * its way, which a failed send puts back. One the server has shows again after a reload. A page with no composer has
 * nothing being written.
 */
export function composing() {
	const form = composer();
	return form !== null && (isWriting(form) || form.dataset.dictating !== undefined || sent.has(form));
}

/** Whether `node`, a message a snapshot drew or what holds it, was showing as pending: it is not new to the reader. */
export function wasPending(node) {
	const message = node.matches("[data-request-id]") ? node : node.querySelector("[data-request-id]");
	return pendingIn(view()).some(({ dataset }) => dataset.requestId === message?.dataset.requestId);
}

/**
 * After a snapshot of `region`: the pending messages it brought go, the transcript's own taking their place. A
 * transcript snapshot also takes away those the server accepted that it does not show: withdrawn by a Stop, say.
 */
export function settlePending(region) {
	for (const message of pendingIn(view())) {
		const id = CSS.escape(message.dataset.requestId);
		const shown = document.querySelector(`#entries [data-request-id="${id}"], #live [data-request-id="${id}"]`);
		if (shown || (region?.id === "entries" && message.dataset.sent !== undefined)) {
			message.remove();
		}
	}
}

// --- Empty state and composer placement ---------------------------------------------------------------------
// An empty conversation shows the centered hero with the composer; the first message moves it to the footer.
export function syncEmpty() {
	const welcome = document.getElementById("welcome");
	const welcomeComposer = document.getElementById("welcome-composer");
	const footerComposer = document.getElementById("footer-composer");
	// The new chat's draft page has no transcript at all, so it is empty by definition, until a message leaves it.
	const entries = document.getElementById("entries");
	const empty =
		(entries === null || entries.querySelector("[data-empty]")?.dataset.empty === "true") &&
		pendingIn(view()).length === 0;
	view().dataset.empty = empty ? "true" : "false";
	if (welcome) {
		welcome.classList.toggle("hidden", !empty);
	}
	const block = document.getElementById("composer-block");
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
