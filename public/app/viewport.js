// The page while a phone's keyboard shows: it follows what is left of the screen, and a finger drawn down the
// transcript puts the keyboard away.
import { composer } from "./composer.js";
import { scroller } from "./transcript.js";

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
// table swiped sideways keeps the keyboard; so does the empty page, where the composer sits in the transcript.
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
