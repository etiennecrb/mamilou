// Dialogs: opening and closing the page's <dialog>s, with the page's notices in the one on top, the app's own
// confirmation in place of the browser's, and a phone's menus as sheets.
import { sayFailure } from "./connection.js";

// --- Dialogs -------------------------------------------------------------------------------------------------
// Native <dialog> handles focus trapping, Escape and the top layer. `data-dialog-open="<id>"` opens one;
// `data-dialog-close` inside it closes it; clicking the backdrop closes it too. The attribute fallback keeps the
// button useful in a browser that predates <dialog>.
/** Where the reader was as each dialog opened. */
const openedAt = new WeakMap();
const here = () => window.navigation?.currentEntry.id;

export function openDialog(dialog) {
	openedAt.set(dialog, here());
	if (typeof dialog.showModal === "function") {
		dialog.showModal();
	} else {
		dialog.setAttribute("open", "");
	}
	opened.push(dialog);
	placeNotices();
}

export function closeDialog(dialog) {
	if (!dialog) {
		return;
	}
	if (typeof dialog.close === "function") {
		dialog.close();
	} else {
		dialog.removeAttribute("open");
	}
	// At once: the view it is in may go next, and the notices with it.
	placeNotices();
}

// One listener for every trigger, those a snapshot or a swap brings in later too.
document.addEventListener("click", (event) => {
	closeDialog(event.target.closest?.("[data-dialog-close]")?.closest("dialog"));
	const id = event.target.closest?.("[data-dialog-open]")?.dataset.dialogOpen;
	const dialog = id ? document.getElementById(id) : null;
	if (dialog) {
		openDialog(dialog);
	}
});

// A click on a dialog itself is one on its backdrop, if the press started there too: one that selects a field's words
// and ends past the dialog's edge is a click on the backdrop to the browser, and would take the words with the dialog.
let pressed;
document.addEventListener("pointerdown", (event) => {
	pressed = event.target;
});
document.addEventListener("click", (event) => {
	if (event.target === pressed && event.target.matches?.("dialog.dialog")) {
		closeDialog(event.target);
	}
});

// --- Notices over a dialog -------------------------------------------------------------------------------------
// An open dialog has all the rest of the page behind its backdrop and out of reach, and what fails in it says so in a
// notice (app/connection.js): the page's notices go in the dialog opened last, in the box that holds them, and back to
// the page once none is open.
const notices = document.querySelector("[data-notices]");
const page = notices?.parentElement;
/** The dialogs opened, the last one on top; those closed since leave as the notices are placed. */
let opened = [];

function placeNotices() {
	opened = opened.filter((dialog) => dialog.open && dialog.isConnected);
	const over = opened.at(-1) ?? page;
	if (notices && notices.parentElement !== over) {
		over.append(notices);
	}
}

// One closed by Escape. The event does not bubble.
document.addEventListener("close", placeNotices, true);

// A dialog whose content htmx draws again, as the usage page's that removes a person, would lose them with it: they are
// out of it meanwhile.
document.addEventListener("htmx:beforeSwap", ({ detail: { shouldSwap, target } }) => {
	if (shouldSwap && target?.contains(notices)) {
		page.append(notices);
	}
});
document.addEventListener("htmx:afterSwap", placeNotices);

/** The menus open in `within`, each of which closes itself (`close`). */
export const openMenus = (within = document) =>
	[...within.querySelectorAll('.dropdown-menu > [data-popover][aria-hidden="false"]')].map(
		(popover) => popover.parentElement,
	);

// Nothing stays open over a page the reader goes from: its own dialogs and menus go with it, and the ones every page has
// close, but for one opened since, while the next page was on its way, and where an answer sends the reader on, who may
// be in one meanwhile.
document.addEventListener("view:leave", ({ target: left }) => {
	for (const dialog of document.querySelectorAll("dialog[open]")) {
		const stays = left.dataset.over !== undefined || (here() !== undefined && openedAt.get(dialog) === here());
		if (left.contains(dialog) || !stays) {
			closeDialog(dialog);
		}
	}
	for (const menu of openMenus(left)) {
		menu.close(false);
	}
});

// --- Confirmations -------------------------------------------------------------------------------------------
// A button with hx-confirm asks in the app's own dialog rather than the browser's prompt, which would block the page:
// htmx holds the request until the reader confirms, and drops it if they cancel.
const confirmDialog = document.getElementById("confirm-dialog");
let confirming;
document.addEventListener("htmx:confirm", (event) => {
	if (!event.detail.question || !confirmDialog) {
		return;
	}
	event.preventDefault();
	confirming = event.detail;
	confirmDialog.querySelector("[data-confirm-question]").textContent = event.detail.question;
	const detail = confirmDialog.querySelector("[data-confirm-detail]");
	detail.textContent = event.detail.elt.dataset.confirmDetail ?? "";
	detail.hidden = !event.detail.elt.dataset.confirmDetail;
	const yes = confirmDialog.querySelector("[data-confirm-yes]");
	yes.textContent = event.detail.elt.dataset.confirmLabel ?? yes.dataset.defaultLabel ?? "";
	// Red for what destroys; sharing with the family, which asks too, is not that.
	yes.dataset.variant = event.detail.elt.dataset.confirmVariant ?? "destructive";
	openDialog(confirmDialog);
});
confirmDialog?.querySelector("[data-confirm-yes]")?.addEventListener("click", () => {
	const confirmed = confirming;
	confirming = undefined;
	closeDialog(confirmDialog);
	if (confirmed === undefined) {
		return;
	}
	if (confirmed.elt.isConnected) {
		confirmed.issueRequest(true);
		return;
	}
	// A snapshot swapped the button out while the dialog was open, and htmx sends nothing for a button no longer in the
	// page: the request goes from where its answer goes, found again by its id, with the button's own values. One whose
	// answer has nowhere to go is not sent at all.
	const swap = confirmed.elt.getAttribute("hx-swap") ?? undefined;
	let target = confirmed.target?.isConnected ? confirmed.target : undefined;
	if (swap === "none") {
		target = document.body;
	} else if (!target && confirmed.target?.id) {
		target = document.getElementById(confirmed.target.id);
	}
	if (!target) {
		console.error("the confirmed request has nowhere to go", confirmed.path);
		sayFailure("refused");
		return;
	}
	let values = {};
	try {
		values = JSON.parse(confirmed.elt.getAttribute("hx-vals") ?? "{}");
	} catch {
		values = {};
	}
	htmx.ajax(confirmed.verb, confirmed.path, { source: target, target, swap, values });
});

// --- Menus on a phone ----------------------------------------------------------------------------------------
// On a touch screen too narrow for a popover beside its button, a menu opens as a sheet from the bottom edge (the
// CSS): shown in the top layer as a popover, where no frosted header or sliding sidebar holds it in, over a dimmed
// page. Basecoat still opens and closes it, which says so in its popover's aria-hidden; it leaves the top layer once it
// has sunk out of sight. A tap on the dimmed page closes it, and reaches nothing under it.
const sheetQuery = matchMedia("(pointer: coarse) and (max-width: 47.99rem)");
/** How long a closing sheet takes to sink: the CSS's transition. */
const SHEET_MS = 200;
const isMenuPopover = (node) => node instanceof HTMLElement && node.matches(".dropdown-menu > [data-popover]");

// Where the browser puts the sheet's bottom edge is not always where the visible part ends: WebKit on an iPhone
// places the top layer in a layout viewport taller than what shows. So the sheet is measured once laid out and moved
// by what it is off (`--sheet-lift`, on the root, which no snapshot touches), and kept within the visible height.
/** The visible part: the page, which is fitted to it (app/viewport.js), or, zoomed in, what the browser says. */
function visiblePart() {
	const { scale = 1, height, offsetTop } = window.visualViewport ?? {};
	return scale > 1.01 ? { height, bottom: offsetTop + height } : document.body.getBoundingClientRect();
}

/** Moves the sheet to end where the visible part does; `opening`, before its rise starts. */
function fitSheet(sheet, opening = false) {
	// Measured where it rests: its rise, or the slide Basecoat starts it on, would move it meanwhile. Opening, those are
	// held off for the measure and set back at once, so the rise then plays from its start; once open, a sheet still
	// rising is left to end where it was put.
	const held = ["animation", "transition", "translate"];
	if (opening) {
		for (const property of held) {
			sheet.style.setProperty(property, "none");
		}
	} else if (sheet.getAnimations().length > 0) {
		// Measured once it is still: the keyboard going down as the sheet rises moves where the visible part ends.
		Promise.allSettled(sheet.getAnimations().map((animation) => animation.finished)).then(() => {
			if (sheet.matches(":popover-open") && sheet.getAttribute("aria-hidden") === "false") {
				fitSheet(sheet);
			}
		});
		return;
	}
	const root = document.documentElement.style;
	const { height, bottom } = visiblePart();
	root.setProperty("--sheet-max", `${Math.round(height * 0.8)}px`);
	const off = sheet.getBoundingClientRect().bottom - bottom;
	if (Math.abs(off) >= 0.5) {
		const lift = Number.parseFloat(root.getPropertyValue("--sheet-lift")) || 0;
		root.setProperty("--sheet-lift", `${lift + off}px`);
	}
	if (opening) {
		for (const property of held) {
			sheet.style.removeProperty(property);
		}
	}
}

// The keyboard or the browser's toolbars moving while a sheet is open, once the page has followed them.
document.addEventListener("viewport:fitted", () => {
	for (const sheet of document.querySelectorAll(".dropdown-menu > [data-popover]:popover-open")) {
		if (sheet.getAttribute("aria-hidden") === "false") {
			fitSheet(sheet);
		}
	}
});

new MutationObserver((records) => {
	for (const { target } of records) {
		if (!isMenuPopover(target)) {
			continue;
		}
		clearTimeout(target.sheetTimer);
		if (target.getAttribute("aria-hidden") === "false") {
			if (sheetQuery.matches && typeof target.showPopover === "function" && !target.matches(":popover-open")) {
				target.setAttribute("popover", "manual");
				target.showPopover();
				fitSheet(target, true);
			}
		} else if (target.hasAttribute("popover")) {
			target.sheetTimer = setTimeout(() => {
				if (target.matches(":popover-open")) {
					target.hidePopover();
				}
				target.removeAttribute("popover");
			}, SHEET_MS);
		}
	}
}).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["aria-hidden"] });

document.addEventListener("click", (event) => {
	const sheet = event.target;
	if (isMenuPopover(sheet) && sheet.matches(":popover-open") && event.clientY < sheet.getBoundingClientRect().top) {
		sheet.parentElement.close?.(false);
	}
});

// --- Pressing and holding ------------------------------------------------------------------------------------
// A touch screen shows no menu button on what a press and hold opens instead, as in a native app: a sidebar row's
// menu, the reader's own message's. What opens one is marked `data-hold`, which the CSS keeps from selecting text or
// raising the system's menu; a link inside it keeps its own. Moving the finger, to scroll, cancels the press, and so
// does a second one, to zoom. Android raises its own menu for a long press, as a contextmenu event, which opens ours
// instead; iOS raises none, so a timer does. The release then does nothing: on a phone it lands on the sheet just
// opened, or on what was held.
const LONG_PRESS_MS = 500;
const touchQuery = matchMedia("(hover: none)");

/**
 * Opens a menu on a long press of a `data-hold` element that `selector` matches: `open` opens the menu of the element
 * held, and gives its root, or nothing. With `rightClick`, a pointer's right click opens it too, in place of the
 * browser's menu.
 */
export function openOnLongPress(selector, open, { rightClick = false } = {}) {
	let press;
	let pressed;

	const heldAt = (target) => {
		const near = target.closest?.("a, [data-hold]");
		return near?.matches(selector) ? near : undefined;
	};
	const cancel = () => {
		clearTimeout(press?.timer);
		press = undefined;
	};
	const hold = (held) => {
		cancel();
		const menu = open(held);
		if (menu) {
			pressed = { held, menu };
			navigator.vibrate?.(10);
		}
		return menu;
	};

	document.addEventListener("pointerdown", (event) => {
		pressed = undefined;
		cancel();
		const held = touchQuery.matches && event.isPrimary ? heldAt(event.target) : undefined;
		if (held) {
			press = { x: event.clientX, y: event.clientY, timer: setTimeout(() => hold(held), LONG_PRESS_MS) };
		}
	});
	document.addEventListener("pointermove", (event) => {
		if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) {
			cancel();
		}
	});
	document.addEventListener("pointerup", cancel);
	document.addEventListener("pointercancel", cancel);
	// A right click has no release to hold back: the next click may be the menu's own, of the item the keys reached.
	document.addEventListener(
		"keydown",
		() => {
			pressed = undefined;
		},
		true,
	);
	// The system's menu gives way only to ours: one already opened by this press, or that opens now.
	document.addEventListener("contextmenu", (event) => {
		const held = rightClick || touchQuery.matches ? heldAt(event.target) : undefined;
		if (held && (pressed || hold(held))) {
			event.preventDefault();
		}
	});
	document.addEventListener(
		"click",
		(event) => {
			if (pressed?.held.contains(event.target) || pressed?.menu.contains(event.target)) {
				event.preventDefault();
				event.stopPropagation();
			}
			pressed = undefined;
		},
		true,
	);
}
