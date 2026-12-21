// The usage page (ui/usage.tsx): its year of days, and the dialog that removes a person, at the end.
//
// The usage page's year of days: hovering a day with a mouse or a pen shows its date and amount, the
// words its square already gives a screen reader, in a tooltip. Basecoat's CSS tooltip would be cut off by the grid's
// clip, which drops the oldest weeks on a narrow screen, so this is one element on top of the page, fixed to the
// screen and placed from here: above the day and centred on it, below it when there is no room above, and never past
// the screen's edges. Touch shows nothing, as the app's other tooltips; a mouse or a pen does on a touch screen too,
// since each hover says which pointer it is.
//
// That clip also cuts a month's name: the name tops the week the month starts in and runs on past it, so a week just
// left of the clip would show the name's end, such as "l" for "Jul". CSS cannot tell which weeks the clip cuts, so this
// marks their names, which the stylesheet hides, whenever the clip's width changes (the screen's, or the sidebar
// opening) and as soon as a live update has morphed the grid, which drops the marks, before anything is painted.

import { closeDialog, openDialog } from "./dialogs.js";
import { changed } from "./forms.js";

/** The grid's days: not the legend's squares, which share their class. */
const DAY = ".usage-weeks .usage-day";
/** Between a day and its tooltip, and the least between the tooltip and the screen's edges, in pixels. */
const GAP = 6;
const MARGIN = 8;

let tip;
/** The day the tooltip shows, while it shows. */
let shown;

/** The page's tooltip, made at the first hover, or again once something took it out of the page. */
function tooltip() {
	if (!tip?.isConnected) {
		tip = document.createElement("div");
		tip.className = "usage-tip";
		// Each day's square has its own label, which a screen reader gets: this one would only say it again.
		tip.setAttribute("aria-hidden", "true");
		document.body.append(tip);
	}
	return tip;
}

/** Shows `day`'s date and amount next to it. */
function show(day) {
	shown = day;
	const element = tooltip();
	element.textContent = day.getAttribute("aria-label");
	element.hidden = false;
	const box = day.getBoundingClientRect();
	const { offsetWidth: width, offsetHeight: height } = element;
	const above = box.top - GAP - height;
	const centred = box.left + box.width / 2 - width / 2;
	element.style.left = `${Math.max(MARGIN, Math.min(centred, document.documentElement.clientWidth - MARGIN - width))}px`;
	element.style.top = `${above >= MARGIN ? above : box.bottom + GAP}px`;
}

/** Hides the tooltip, which shows: the callers check. */
function hide() {
	shown = undefined;
	tip.hidden = true;
}

document.addEventListener("pointerover", (event) => {
	const day = event.target.closest(DAY);
	if (day && (event.pointerType === "mouse" || event.pointerType === "pen")) {
		show(day);
	}
});
document.addEventListener("pointerout", (event) => {
	if (shown && !event.relatedTarget?.closest(DAY)) {
		hide();
	}
});
// Scrolling moves the day away from its tooltip: anything that scrolls, the page's content included.
document.addEventListener("scroll", () => shown && hide(), { capture: true, passive: true });
// A live update morphs the page's content: a day taken out, or no longer under the pointer, loses its tooltip; one
// kept there may have a new amount, and may have moved.
document.addEventListener("htmx:afterSettle", () => {
	if (!shown) {
		return;
	}
	if (shown.isConnected && shown.matches(":hover")) {
		show(shown);
	} else {
		hide();
	}
});

/**
 * The grid's clips: `markCut` whenever one's width changes, and once as it starts to watch one, each time after the
 * page's layout and before it is painted.
 */
const clips = new ResizeObserver(markCut);

/**
 * Marks the month names whose week starts left of their grid's clip: on a wide screen the clip is exactly as wide as
 * the weeks, so the half pixel spares the first week from a rounding.
 */
function markCut() {
	for (const clip of document.querySelectorAll(".usage-weeks-clip")) {
		const edge = clip.getBoundingClientRect().left - 0.5;
		for (const name of clip.querySelectorAll(".usage-month:not(:empty)")) {
			name.toggleAttribute("data-cut", name.getBoundingClientRect().left < edge);
		}
	}
}

/**
 * Watches the page's grids, and only them, which marks their names: a live update can bring a new grid in place of the
 * one watched, and drops the marks of one it keeps.
 */
function watchClips() {
	clips.disconnect();
	for (const clip of document.querySelectorAll(".usage-weeks-clip")) {
		clips.observe(clip);
	}
}

watchClips();
// The stream's updates and the limits form's answer swap into the page's content. A stream's swap carries no
// `detail.target`: its event's target is the swapped element.
document.addEventListener("htmx:afterSwap", (event) => {
	if (event.target.id === "notes-main") {
		watchClips();
	}
});

// --- Removing a person ---------------------------------------------------------------------------------------
// A person's Remove… fetches what the dialog says of them, and the dialog opens once it holds it, so it never shows
// someone else's. A removal answers with the page's content: the dialog closes, and what is typed in the limits form
// and not saved yet is put back in the new content, whose fields hold the saved limits.
const removal = () => document.getElementById("usage-removal");
/** While a removal's answer is swapped in: what each changed field of the limits form held, by the field's id. */
let typed;

document.addEventListener("usage-removed", () => {
	closeDialog(removal());
	typed = [...document.querySelectorAll("#notes-main [data-live-form] input[id]")]
		.filter(changed)
		.map(({ id, type, value, checked }) => [id, type === "checkbox" ? { checked } : { value }]);
});
document.addEventListener("htmx:afterSwap", (event) => {
	const dialog = removal();
	if (dialog && event.target === dialog && !dialog.open) {
		openDialog(dialog);
	}
	if (event.target.id === "notes-main" && typed) {
		for (const [id, state] of typed) {
			Object.assign(document.getElementById(id) ?? {}, state);
		}
		typed = undefined;
		// The focus went back to the person's button as the dialog closed, and that button is gone.
		if (document.activeElement === document.body) {
			document.getElementById("usage-remove")?.focus({ preventScroll: true });
		}
	}
});
