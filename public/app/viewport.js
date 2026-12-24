// The page while a phone's keyboard shows: it follows what is left of the screen, and a finger drawn down the
// transcript puts the keyboard away.
import { composer } from "./composer.js";
import { scroller } from "./transcript.js";
import { view } from "./view.js";

// Safari on iOS lays the keyboard over the page instead of resizing it, and pans the page to the focused field. The
// page follows the visual viewport instead, the part of the screen left visible: its height and where it starts, so
// the composer sits right above the keyboard and the header stays on top. Elsewhere those numbers are the window's
// own, as the stylesheet has them. Zoomed in, the page keeps its size, or pinch-zoom would only lay it out again
// smaller.
// Each of these on <html> has the browser style the whole page again, and reading a size after a write has it lay the
// page out at once: so what is read is read first, and what is written only when it differs.
const visible = window.visualViewport;
const root = document.documentElement;

/** What <html> was last told, by variable. */
const told = new Map();

/** Sets the variable `name` on <html>, or takes it off when `value` is `undefined`, if it is not so already. */
function tell(name, value) {
	if (told.get(name) === value) {
		return;
	}
	told.set(name, value);
	if (value === undefined) {
		root.style.removeProperty(name);
	} else {
		root.style.setProperty(name, value);
	}
}

function fitViewport() {
	const { scale, height, offsetTop } = visible;
	const whole = root.clientHeight;
	const covered = Math.abs(scale - 1) <= 0.01 && (Math.abs(height - whole) >= 1 || offsetTop > 0);
	tell("--viewport-height", covered ? `${height}px` : undefined);
	tell("--viewport-top", covered ? `${offsetTop}px` : undefined);
	// A keyboard takes a good part of the page; a browser toolbar showing or hiding never does. The home page's
	// composer then moves down above it (data-keyboard).
	root.toggleAttribute("data-keyboard", covered && height < whole * 0.8);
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

document.addEventListener(
	"touchstart",
	(event) => {
		const touch = event.touches.length === 1 && scroller()?.contains(event.target) ? event.touches[0] : undefined;
		dragStart = touch && { x: touch.clientX, y: touch.clientY };
	},
	{ passive: true },
);
document.addEventListener(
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
		if (text && document.activeElement === text && view().dataset.empty !== "true") {
			text.blur();
		}
	},
	{ passive: true },
);
