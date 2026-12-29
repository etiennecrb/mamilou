// The page while a phone's keyboard shows: it follows what is left of the screen, and a finger drawn down the
// transcript puts the keyboard away.
import { standalone } from "./browser.js";
import { composer } from "./composer.js";
import { say } from "./live.js";
import { isTyping } from "./sidebar.js";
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

/** Whether WebKit had the page out of its place, when it was last fitted. */
let misplaced = false;
/** Whether the page was whole, when it was last fitted: in the app on a phone, with no keyboard, and no zoom. */
let atRest = false;
/** Whether the field in use was tapped, which brings a keyboard up: the caret a page has as it opens does not. */
let tapped = false;

/** Fits the page to what shows of it, then says so, as `viewport:fitted`, for what is placed from there. */
function fitViewport() {
	const { scale, height, offsetTop, pageTop } = visible;
	const whole = root.clientHeight;
	// A keyboard takes a good part of the page; a browser toolbar showing or hiding never does. In the app on an iPhone's
	// home screen, once a keyboard was used and the phone turned, WebKit goes on telling a height that short with none
	// there (https://bugs.webkit.org/show_bug.cgi?id=259902). It is wrong with no field in use, nor a screen's frame,
	// which may have one: there a keyboard comes for nothing else, where Safari has one of its own to find in the page.
	const short = height < whole * 0.8;
	const field = document.activeElement;
	const idle = standalone && !isTyping(field) && !(field instanceof HTMLIFrameElement);
	const zoomed = Math.abs(scale - 1) > 0.01;
	// A keyboard may be up with nothing told of it, too (https://bugs.webkit.org/show_bug.cgi?id=336381).
	atRest = standalone && !zoomed && (idle || !(short || tapped));
	// Nor does what is visible ever start elsewhere than the page does: it does once WebKit misplaced the page, above it
	// (`layOutAgain`) or below (`scrollBack`). Moving the page after it takes its header off the screen, so it stays where
	// it is, and only ends where the screen does.
	misplaced = atRest && Math.min(offsetTop, pageTop) <= -1;
	const wrong = (idle && short) || (atRest && offsetTop >= 1);
	const top = Math.max(offsetTop, 0);
	const left = height + Math.min(offsetTop, 0);
	const covered = !(wrong || zoomed) && (Math.abs(left - whole) >= 1 || top > 0);
	tell("--viewport-height", covered ? `${left}px` : undefined);
	tell("--viewport-top", covered ? `${top}px` : undefined);
	// The home page's composer moves down above the keyboard.
	root.toggleAttribute("data-keyboard", covered && short);
	say("viewport:fitted", document);
}

// A phone that is turned tells its new sizes in no set order: at the last event an iPhone sends, the visible part may
// still have the size or the place it had before, and the page would keep them. A keyboard on its way out may send its
// last event before the field lets go of the focus, too, and one that comes up to the height already told sends none.
// So the page looks again once any of these has surely ended.
const SETTLED_MS = [400, 1000, 2000];
let looks = [];

function lookAgain() {
	for (const look of looks) {
		clearTimeout(look);
	}
	looks = SETTLED_MS.map((delay) =>
		setTimeout(() => {
			fitViewport();
			layOutAgain();
			scrollBack();
		}, delay),
	);
}

// The document never scrolls by itself: the page is as tall as the screen, and its parts scroll inside. In the app on an
// iPhone's home screen, a phone that is turned can leave it scrolled by the height of the status bar all the same: the
// page may look right, but each tap lands that much lower than the finger, until a keyboard comes up. What WebKit tells
// may be right by then, so the page goes by none of it. Nor may WebKit do anything of a scroll to where it takes the
// document to be already: so the document is made taller for a moment, and scrolled there first. The page itself, which
// is fixed, doesn't move. Only on an iPhone or an iPad, which alone have `navigator.standalone`: a computer's app would
// show a scrollbar for that moment.
const NUDGED_MS = 50;
/** How long after a turn of the phone, or a return to the app, its document may still need it. */
const TURNED_MS = 3000;
let turnedAt = Number.NEGATIVE_INFINITY;

function scrollBack() {
	if (!navigator.standalone || !atRest || misplaced || performance.now() - turnedAt > TURNED_MS) {
		return;
	}
	root.style.minHeight = "calc(100% + 1px)";
	scrollTo(0, 1);
	setTimeout(() => {
		scrollTo(0, 0);
		root.style.minHeight = "";
		fitViewport();
	}, NUDGED_MS);
}

// In the app on an iPhone's home screen, a phone that is turned, or an app come back to, can leave the whole page lower
// than its place by the height of the status bar: a blank band above, the composer off the screen, and taps that land
// beside what they aim at (https://bugs.webkit.org/show_bug.cgi?id=322083). It lasts until WebKit lays the page out
// anew, which writing its viewport again has it do: another `viewport-fit`, then its own. A few times at most for each
// turn or return, since that may change the window's size too, which has the page look again.
const viewportTag = document.querySelector('meta[name="viewport"]');
const viewportSaid = viewportTag?.content;
const REWRITTEN_MS = 50;
const MOST_TRIES = 3;
let tries = 0;

function layOutAgain() {
	if (misplaced && viewportTag && tries < MOST_TRIES) {
		tries += 1;
		viewportTag.content = viewportSaid.replace("viewport-fit=cover", "viewport-fit=auto");
		setTimeout(() => {
			viewportTag.content = viewportSaid;
			// Laid out anew, the document may be left scrolled: it is put back once that has surely ended.
			setTimeout(() => {
				fitViewport();
				scrollBack();
			}, SETTLED_MS[0]);
		}, REWRITTEN_MS);
	}
}

/** Looks again after a turn of the phone, or a return to the app, with its tries at laying the page out all left. */
function startOver() {
	tries = 0;
	turnedAt = performance.now();
	lookAgain();
}

if (visible) {
	visible.addEventListener("resize", fitViewport);
	visible.addEventListener("scroll", fitViewport);
	addEventListener("resize", () => {
		fitViewport();
		lookAgain();
	});
	document.addEventListener("focusin", lookAgain);
	document.addEventListener("focusout", () => {
		tapped = false;
		lookAgain();
	});
	document.addEventListener("click", (event) => {
		tapped ||= event.target === document.activeElement && isTyping(event.target);
	});
	addEventListener("orientationchange", startOver);
	document.addEventListener("visibilitychange", startOver);
	fitViewport();
	lookAgain();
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
