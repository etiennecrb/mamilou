// Dialogs: opening and closing the page's <dialog>s, the app's own confirmation in place of the browser's, and a
// phone's menus as sheets.

// --- Dialogs -------------------------------------------------------------------------------------------------
// Native <dialog> handles focus trapping, Escape and the top layer. `data-dialog-open="<id>"` opens one;
// `data-dialog-close` inside it closes it; clicking the backdrop closes it too. The attribute fallback keeps the
// button useful in a browser that predates <dialog>.
export function openDialog(dialog) {
	if (typeof dialog.showModal === "function") {
		dialog.showModal();
	} else {
		dialog.setAttribute("open", "");
	}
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
}

// One listener for every trigger, those a snapshot or a swap brings in later too.
document.addEventListener("click", (event) => {
	const id = event.target.closest?.("[data-dialog-open]")?.dataset.dialogOpen;
	const dialog = id ? document.getElementById(id) : null;
	if (dialog) {
		openDialog(dialog);
	}
});

for (const closer of document.querySelectorAll("[data-dialog-close]")) {
	closer.addEventListener("click", () => closeDialog(closer.closest("dialog")));
}

for (const dialog of document.querySelectorAll("dialog.dialog")) {
	dialog.addEventListener("click", (event) => {
		if (event.target === dialog) {
			closeDialog(dialog);
		}
	});
}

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
const visibleHeight = () => window.visualViewport?.height ?? innerHeight;
const visibleBottom = () => (window.visualViewport?.offsetTop ?? 0) + visibleHeight();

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
	root.setProperty("--sheet-max", `${Math.round(visibleHeight() * 0.8)}px`);
	const off = sheet.getBoundingClientRect().bottom - visibleBottom();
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

// The keyboard or the browser's toolbars moving while a sheet is open.
for (const event of ["resize", "scroll"]) {
	window.visualViewport?.addEventListener(event, () => {
		for (const sheet of document.querySelectorAll(".dropdown-menu > [data-popover]:popover-open")) {
			if (sheet.getAttribute("aria-hidden") === "false") {
				fitSheet(sheet);
			}
		}
	});
}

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
