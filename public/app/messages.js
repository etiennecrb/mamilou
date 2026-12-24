// What the transcript's messages and answers offer: an answer's sources and its menu, why a limit refused a button,
// copying, correcting one of the reader's messages, and the menu a touch screen opens on one.
import { mouse } from "./browser.js";
import { newRequestId } from "./composer.js";
import { openOnLongPress } from "./dialogs.js";
import { announce, followAtEnd, reveal, scroller, stopFollowing, viewTop } from "./transcript.js";
import { view } from "./view.js";

// --- Sources ------------------------------------------------------------------------------------------------
// A mark in an answer's text lights its page's chip under the answer while a pointer is on it or it has focus.
for (const [type, lit] of [
	["pointerover", true],
	["pointerout", false],
	["focusin", true],
	["focusout", false],
]) {
	document.addEventListener(type, (event) => {
		const mark = event.target.closest?.(".md a.source-mark");
		const number = mark?.textContent.trim();
		if (number && /^\d+$/.test(number)) {
			mark.closest(".turn")?.querySelector(`.source-chip[data-mark="${number}"]`)?.toggleAttribute("data-lit", lit);
		}
	});
}

// Opening "+N more" hides it: focus moves on to the first page it showed, rather than falling back to the page.
document.addEventListener("click", (event) => {
	const fold = event.target.closest?.(".answer-sources-fold > details");
	if (fold && !fold.open) {
		fold.addEventListener("toggle", () => fold.closest(".answer-sources")?.querySelector("[data-folded] a")?.focus(), {
			once: true,
		});
	}
});

// --- A limit's refusal ----------------------------------------------------------------------------------------
// Ask again is refused while a limit would keep its message from the model again, and a queued message's Send now while
// one keeps its writer's: a conflict that names the limit in Limit-Reached, whose words are the line to show. The line
// the button names (`data-refusal`) shows them, and the region says them once; pressed again, the line goes until the
// answer. The route's other conflicts are not for the page.
// A line below what the transcript shows, under a button at its end, is brought into view.
const refusalOf = (button) => {
	const id = button?.dataset?.refusal;
	return id ? document.getElementById(id) : null;
};
document.addEventListener("htmx:beforeRequest", (event) => {
	const line = refusalOf(event.detail.elt);
	if (line) {
		line.hidden = true;
	}
});
document.addEventListener("htmx:afterRequest", (event) => {
	const line = refusalOf(event.detail.elt);
	const xhr = event.detail.xhr;
	if (!line || xhr?.status !== 409 || !xhr.getResponseHeader("Limit-Reached")) {
		return;
	}
	line.textContent = xhr.responseText;
	line.hidden = false;
	line.scrollIntoView({ block: "nearest" });
	announce(xhr.responseText);
});

// --- Copy ---------------------------------------------------------------------------------------------------
// An answer's button, or a message's menu item, carries its text in data-copy; a code block's copies the code beside it.
const COPIED_MS = 1500;

/**
 * Marks `button` copied for a moment: its tooltip, if it has one, says so (the CSS), and so does the live region. A
 * menu's item goes with its menu, and a phone does not show the button its answer menu presses: a toast says it there.
 */
function showCopied(button) {
	const { copiedLabel } = button.dataset;
	if (copiedLabel && (button.matches('[role="menuitem"]') || button.getClientRects().length === 0)) {
		document.getElementById("toaster")?.toast?.({ category: "success", title: copiedLabel, duration: COPIED_MS });
		return;
	}
	button.dataset.copied = "true";
	if (copiedLabel) {
		announce(copiedLabel);
	}
	clearTimeout(button.copiedTimer);
	button.copiedTimer = setTimeout(() => delete button.dataset.copied, COPIED_MS);
}

/** What `button` copies: the code beside it, or its own text. */
function copiedBy(button) {
	return button.hasAttribute("data-copy-code")
		? (button.parentElement?.querySelector("pre")?.textContent ?? "").replace(/\n$/, "")
		: (button.dataset.copy ?? "");
}

document.addEventListener("click", (event) => {
	const button = event.target.closest?.("[data-copy], [data-copy-code]");
	if (!button) {
		return;
	}
	const text = copiedBy(button);
	navigator.clipboard?.writeText(text).then(
		() => showCopied(button),
		(error) => console.error("copy failed", error),
	);
});

// --- Editing a message --------------------------------------------------------------------------------------------
// The pencil under one of the reader's messages, or Edit in the menu a touch screen opens by holding it, puts an editor
// in the bubble's place; Cancel or Escape takes it away. Sending makes a version of the thread from that message, which
// the page then opens. Each opening is a new request, and so are other words: a send retried after a network hiccup
// makes one version, and an edit sent again makes another.
// The page stays where it is: the message being corrected is what the reader is reading, so following stops, or the
// next update (a recap landing, a title) would carry it up to the end. Only an editor that ends past the transcript's
// bottom moves it, by what it grew. Closed, following goes on only at the end, as after the reader's own scroll.
function closeEditor(message) {
	message.querySelector(":scope > form[data-edit]")?.remove();
	delete message.dataset.editing;
}

/**
 * Closes `message`'s editor as the reader asked, the focus back where it opened from: its pencil, or on a touch screen
 * the button that opens its menu.
 */
function cancelEditor(message) {
	closeEditor(message);
	const opener = [
		...message.querySelectorAll(":scope > .message-toolbar > :is([data-edit-open], [data-message-actions])"),
	].find((button) => button.getClientRects().length > 0);
	opener?.focus({ preventScroll: true });
	followAtEnd();
}

/** Opens an editor for `message`, the only one open, at the end of its words, which `pencil` says where to send. */
function openEditor(message, pencil) {
	for (const other of document.querySelectorAll("#entries .own-message[data-editing]")) {
		closeEditor(other);
	}
	const form = document.getElementById("message-editor").content.firstElementChild.cloneNode(true);
	form.setAttribute("hx-post", pencil.dataset.editOpen);
	form.elements.requestId.value = newRequestId();
	const box = form.elements.text;
	box.defaultValue = message.querySelector(":scope > .bubble-own")?.dataset.text ?? "";
	// Its files go with its version, which may then say nothing, as the composer's message may.
	box.required = message.querySelector(":scope > .message-files") === null;
	stopFollowing();
	message.dataset.editing = "";
	pencil.closest(".message-toolbar").before(form);
	window.htmx.process(form);
	box.focus({ preventScroll: true });
	box.setSelectionRange(box.value.length, box.value.length);
	reveal(form);
}

document.addEventListener("click", (event) => {
	const button = event.target.closest?.("[data-edit-open], [data-edit-cancel]");
	if (button?.hasAttribute("data-edit-cancel")) {
		cancelEditor(button.closest(".own-message"));
	} else if (button) {
		openEditor(button.closest(".own-message"), button);
	}
});

document.addEventListener("input", (event) => {
	const form = event.target.form;
	if (form?.matches("form[data-edit]")) {
		form.elements.requestId.value = newRequestId();
	}
});

document.addEventListener("keydown", (event) => {
	const box = event.target;
	const form = box.form;
	if (box.tagName !== "TEXTAREA" || !form?.matches("form[data-edit]")) {
		return;
	}
	if (event.key === "Escape") {
		event.preventDefault();
		cancelEditor(form.closest(".own-message"));
		return;
	}
	if (event.key !== "Enter" || event.shiftKey || event.isComposing || !mouse.matches) {
		return;
	}
	event.preventDefault();
	// As a click on Send would, which does nothing while the button waits.
	if (box.value.trim() !== "" && !form.querySelector("button[type=submit]").disabled) {
		form.requestSubmit();
	}
});

// --- A message's menu, and an answer's ------------------------------------------------------------------------------
// The page has one menu for the reader's messages and one for the answers, filled for what they open on, so no message
// or answer is drawn with its own. A phone's opens as a sheet (app/dialogs.js); on a wider screen it opens where it was
// asked for. What opened one is found again by its id when it closes, or when an item is chosen, since a snapshot may
// have drawn it anew meanwhile.
/** What each menu was last opened from: how to find its button, and whether the focus goes back to it. */
const openers = new WeakMap();

/**
 * Opens `menu` at the page's height `y`, on its `side`, for the button `find` gives: it says so, and has the focus back
 * after when `refocus`.
 */
function openHeld(menu, { y, side, find, refocus }) {
	const popover = menu.querySelector(":scope > [data-popover]");
	menu.style.setProperty("--held-y", `${Math.round(y)}px`);
	popover.dataset.side = side;
	if (!openers.has(menu)) {
		watchHeld(menu, popover);
	}
	openers.set(menu, { find, refocus });
	find()?.setAttribute("aria-expanded", "true");
	menu.open();
}

// The menu's own button never shows, so Basecoat cannot put the focus back on it, nor say on the button it opened from
// that it closed: closed, that button says so, and has the focus back if the menu opened from it, unless the focus went
// on somewhere, as into the editor.
function watchHeld(menu, popover) {
	new MutationObserver(() => {
		if (popover.getAttribute("aria-hidden") !== "true") {
			return;
		}
		const { find, refocus } = openers.get(menu);
		const button = find();
		button?.setAttribute("aria-expanded", "false");
		const focus = document.activeElement;
		if (refocus && (focus === document.body || menu.contains(focus))) {
			button?.focus({ preventScroll: true });
		}
	}).observe(popover, { attributes: true, attributeFilter: ["aria-hidden"] });
}

/** How much room `menu` takes, with the gap between it and what it opens from. */
const heightOf = (menu) => menu.querySelector(":scope > [data-popover]").offsetHeight + 8;

// On a touch screen a message has no pencil: holding one of the reader's messages (app/dialogs.js), or the button a
// screen reader reaches under it, opens the message menu, to copy it or edit it.
let menuFor;

/** Opens the message menu for `message`; with `button`, from the message's button, which gets the focus back after. */
function openMessageMenu(message, button = false) {
	const menu = document.querySelector(".message-menu");
	const bubble = message?.querySelector(":scope > .bubble-own");
	if (!menu?.open || !bubble) {
		return undefined;
	}
	menu.querySelector("[data-copy]").dataset.copy = bubble.dataset.text ?? "";
	// Edit, for a message with no pencil or while an answer is written, is disabled as well as hidden, so that the
	// menu's keys skip it.
	const edit = menu.querySelector("[data-message-edit]");
	const pencil = message.querySelector(":scope > .message-toolbar > [data-edit-open]");
	edit.hidden = edit.disabled = pencil === null || view().dataset.busy === "true";
	// Where it opens on a screen wide enough for a popover: under the message, or over it where only there it fits; a
	// message too tall for either has it at the screen's bottom.
	const box = bubble.getBoundingClientRect();
	const room = heightOf(menu);
	const under = box.bottom + room <= innerHeight || box.top < room;
	menu.style.setProperty("--held-end", `${Math.round(document.documentElement.clientWidth - box.right)}px`);
	menuFor = message.id;
	const { id } = message;
	openHeld(menu, {
		y: under ? Math.min(box.bottom, innerHeight - room) : box.top,
		side: under ? "bottom" : "top",
		find: () => document.getElementById(id)?.querySelector(":scope > .message-toolbar > [data-message-actions]"),
		refocus: button,
	});
	return menu;
}

openOnLongPress("#entries [data-hold]", (bubble) => openMessageMenu(bubble.closest(".own-message")));

document.addEventListener("click", (event) => {
	const message = event.target.closest?.("[data-message-actions]")?.closest(".own-message");
	if (message) {
		// Once this click is over: Basecoat's menu takes it for one outside it, which closes it.
		setTimeout(() => openMessageMenu(message, true));
	} else if (event.target.closest?.("[data-message-edit]")) {
		document.getElementById(menuFor)?.querySelector(":scope > .message-toolbar > [data-edit-open]")?.click();
	}
});

// A phone's answer shows one button for its actions, which opens the answer menu with an item for each of the buttons a
// wide screen shows: pressing the item presses the button, wherever that leads. A button that does not show there, as
// Read aloud with no voice for its language, has no item.
function answerItem(button) {
	const item = document.createElement("button");
	item.type = "button";
	item.setAttribute("role", "menuitem");
	const reading = button.dataset.reading !== undefined;
	const icon = button.querySelector(reading ? ".speak-stop svg" : "svg")?.cloneNode(true);
	item.append(icon ?? "", (reading ? button.dataset.readingTooltip : button.dataset.tooltip) ?? "");
	item.addEventListener("click", () => button.click());
	return item;
}

/** Opens the answer menu for the answer whose `button` was pressed. */
function openAnswerMenu(button) {
	const menu = document.querySelector(".answer-menu");
	const toolbar = button.closest(".answer-toolbar");
	const el = scroller();
	if (!menu?.open || !toolbar || !el) {
		return;
	}
	const actions = [...toolbar.querySelectorAll(":scope > .answer-actions > .btn")];
	menu
		.querySelector('[role="menu"]')
		.replaceChildren(...actions.filter((action) => getComputedStyle(action).display !== "none").map(answerItem));
	const note = menu.querySelector(".menu-note");
	note.textContent = (toolbar.querySelector(".answer-note")?.textContent ?? "").replace(" · ", "\n");
	note.hidden = note.textContent === "";
	// It opens above its button, so that the last answer's does not run past the transcript's end; below it when the
	// transcript shows too little above it, under the header.
	const box = button.getBoundingClientRect();
	const above = box.top - viewTop(el) >= heightOf(menu);
	menu.style.setProperty("--held-start", `${Math.round(box.left)}px`);
	const { id } = button;
	openHeld(menu, {
		y: above ? box.top : box.bottom,
		side: above ? "top" : "bottom",
		find: () => document.getElementById(id),
		refocus: true,
	});
}

document.addEventListener("click", (event) => {
	const button = event.target.closest?.("[data-answer-actions]");
	if (button) {
		setTimeout(() => openAnswerMenu(button));
	}
});
