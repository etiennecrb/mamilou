// What the transcript's messages and answers offer: an answer's sources and its menu, why a limit refused a button,
// copying, correcting one of the reader's messages, and the menu a touch screen opens on one.
import { newRequestId } from "./composer.js";
import { openOnLongPress } from "./dialogs.js";
import { announce, followAtEnd, reveal, scroller, stopFollowing, viewTop } from "./transcript.js";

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
// Pressed in the last answer's menu, the menu closes, a phone's sheet with it, to show the line beside it: Basecoat
// leaves it open, since htmx disables the item before the menu hears the click. A line below what the transcript shows,
// under a button at its end, is brought into view.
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
	event.detail.elt.closest(".dropdown-menu")?.close?.();
	line.textContent = xhr.responseText;
	line.hidden = false;
	line.scrollIntoView({ block: "nearest" });
	announce(xhr.responseText);
});

// --- An answer's menu ----------------------------------------------------------------------------------------------
// An answer's menu opens above its button, so that the last answer's does not run past the transcript's end; below
// it when the transcript shows too little above it, under the header.
document.addEventListener("basecoat:popover", (event) => {
	const menu = event.detail?.source;
	const popover = menu?.closest?.(".answer-toolbar") && menu.querySelector(":scope > [data-popover]");
	const el = scroller();
	if (!popover || !el) {
		return;
	}
	const room = menu.getBoundingClientRect().top - viewTop(el);
	popover.dataset.side = room < popover.offsetHeight + 8 ? "bottom" : "top";
});

// --- Copy ---------------------------------------------------------------------------------------------------
// An answer's or a message's menu item carries its text in data-copy; a code block's button copies the code beside it.
const COPIED_MS = 1500;

/** Marks `button` copied for a moment: its tooltip, if it has one, says so (the CSS), and so does the live region. */
function showCopied(button) {
	button.dataset.copied = "true";
	if (button.dataset.copiedLabel) {
		announce(button.dataset.copiedLabel);
	}
	clearTimeout(button.copiedTimer);
	button.copiedTimer = setTimeout(() => delete button.dataset.copied, COPIED_MS);
}

/** What `button` copies: the code beside it, the text of its answer's menu item, or its own. */
function copiedBy(button) {
	if (button.hasAttribute("data-copy-code")) {
		return (button.parentElement?.querySelector("pre")?.textContent ?? "").replace(/\n$/, "");
	}
	if (button.hasAttribute("data-copy-answer")) {
		return button.closest(".answer-toolbar")?.querySelector("[data-copy]")?.dataset.copy ?? "";
	}
	return button.dataset.copy ?? "";
}

document.addEventListener("click", (event) => {
	const button = event.target.closest?.("[data-copy], [data-copy-code], [data-copy-answer]");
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
// The pencil under one of the reader's messages, or Edit in the menu a touch screen opens by holding it, opens its
// editor in the bubble's place; Cancel or Escape closes it as it was. Sending makes a version of the thread from that
// message, which the page then opens. Each opening is a new request, and so are other words: a send retried after a
// network hiccup makes one version, and an edit sent again makes another.
// The page stays where it is: the message being corrected is what the reader is reading, so following stops, or the
// next update (a recap landing, a title) would carry it up to the end. Only an editor that ends past the transcript's
// bottom moves it, by what it grew. Closed, following goes on only at the end, as after the reader's own scroll.
function closeEditor(message) {
	const form = message.querySelector(":scope > form[data-edit]");
	if (form) {
		form.elements.text.value = form.elements.text.defaultValue;
	}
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

/** Opens `message`'s editor `form`, the only one open, at the end of its words. */
function openEditor(message, form) {
	for (const other of document.querySelectorAll("#entries .own-message[data-editing]")) {
		closeEditor(other);
	}
	form.elements.requestId.value = newRequestId();
	stopFollowing();
	message.dataset.editing = "";
	const box = form.elements.text;
	box.focus({ preventScroll: true });
	box.setSelectionRange(box.value.length, box.value.length);
	reveal(form);
}

document.addEventListener("click", (event) => {
	const button = event.target.closest?.("[data-edit-open], [data-edit-cancel]");
	const message = button?.closest(".own-message");
	const form = message?.querySelector(":scope > form[data-edit]");
	if (!form) {
		return;
	}
	if (button.hasAttribute("data-edit-cancel")) {
		cancelEditor(message);
	} else {
		openEditor(message, form);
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
	if (event.key !== "Enter" || event.shiftKey || event.isComposing || !matchMedia("(pointer: fine)").matches) {
		return;
	}
	event.preventDefault();
	// As a click on Send would, which does nothing while the button waits.
	if (box.value.trim() !== "" && !form.querySelector("button[type=submit]").disabled) {
		form.requestSubmit();
	}
});

// --- A message's menu ---------------------------------------------------------------------------------------------
// On a touch screen a message has no pencil: holding one of the reader's messages (app/dialogs.js), or the button a
// screen reader reaches under it, opens the page's one message menu, filled for that message, to copy it or edit it.
// The message is found again by its id when an item is chosen, since a snapshot may have replaced it meanwhile.
const messageMenu = document.querySelector(".dropdown-menu.message-menu");
const messagePopover = messageMenu?.querySelector(":scope > [data-popover]");
let menuFor;
let fromButton = false;
const openerOf = (id) =>
	document.getElementById(id)?.querySelector(":scope > .message-toolbar > [data-message-actions]");

/** Opens the message menu for `message`; with `button`, from the message's button, which gets the focus back after. */
function openMessageMenu(message, button = false) {
	const bubble = message?.querySelector(":scope > .bubble-own");
	if (!messageMenu?.open || !bubble) {
		return undefined;
	}
	messageMenu.querySelector("[data-copy]").dataset.copy = bubble.dataset.text ?? "";
	// Edit, for a message with no pencil, is disabled as well as hidden, so that the menu's keys skip it.
	const edit = messageMenu.querySelector("[data-message-edit]");
	edit.hidden = edit.disabled = !message.querySelector(":scope > .message-toolbar > [data-edit-open]");
	// Where it opens on a screen wide enough for a popover: under the message, or over it where only there it fits; a
	// message too tall for either has it at the screen's bottom.
	const box = bubble.getBoundingClientRect();
	const room = messagePopover.offsetHeight + 8;
	const under = box.bottom + room <= innerHeight || box.top < room;
	const y = under ? Math.min(box.bottom, innerHeight - room) : box.top;
	messageMenu.style.setProperty("--held-y", `${Math.round(y)}px`);
	messageMenu.style.setProperty("--held-end", `${Math.round(document.documentElement.clientWidth - box.right)}px`);
	messagePopover.dataset.side = under ? "bottom" : "top";
	menuFor = message.id;
	fromButton = button;
	openerOf(menuFor)?.setAttribute("aria-expanded", "true");
	messageMenu.open();
	return messageMenu;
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

// The menu's own button never shows, so Basecoat cannot put the focus back on it, nor say on the message's button that
// the menu closed: closed, the message's button says so, and has the focus back if the menu opened from it, unless the
// focus went on somewhere, as into the editor.
if (messagePopover) {
	new MutationObserver(() => {
		if (messagePopover.getAttribute("aria-hidden") !== "true") {
			return;
		}
		const opener = openerOf(menuFor);
		opener?.setAttribute("aria-expanded", "false");
		const focus = document.activeElement;
		if (fromButton && (focus === document.body || messageMenu.contains(focus))) {
			opener?.focus({ preventScroll: true });
		}
		fromButton = false;
	}).observe(messagePopover, { attributes: true, attributeFilter: ["aria-hidden"] });
}
