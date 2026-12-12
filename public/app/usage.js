// The usage page's year of days (ui/usage.tsx): hovering a day with a mouse or a pen shows its date and amount, the
// words its square already gives a screen reader, in a tooltip. Basecoat's CSS tooltip would be cut off by the grid's
// clip, which drops the oldest weeks on a narrow screen, so this is one element on top of the page, fixed to the
// screen and placed from here: above the day and centred on it, below it when there is no room above, and never past
// the screen's edges. Touch shows nothing, as the app's other tooltips; a mouse or a pen does on a touch screen too,
// since each hover says which pointer it is.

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
