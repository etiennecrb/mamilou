// The transcript: following new content, holding the end while a run goes on, the steps a reader opens, copying, why
// a limit refused a button, the busy state and the live region that says an answer finished.
import { focusComposer, newRequestId, wasPending } from "./composer.js";
import { openOnLongPress } from "./dialogs.js";

// --- Live region --------------------------------------------------------------------------------------------
// One polite region for the whole page. The live part changes ten times a second while an answer streams, so it is
// not a live region itself: the region says once that the answer finished, with its text, and what a click copied.
export function announce(text) {
	const region = document.getElementById("announcer");
	if (!region) {
		return;
	}
	// Emptying it first makes the same words, said twice in a row, be read twice.
	region.textContent = "";
	setTimeout(() => {
		region.textContent = text;
	}, 50);
}

/**
 * What the last turn in the transcript wrote, the questions it asked, and any alert it ended on: what a screen reader
 * hears when the run ends. The steps, folded or not, are left out.
 */
function lastAnswer() {
	const turns = document.querySelectorAll("#entries .turn");
	const last = turns[turns.length - 1];
	if (!last) {
		return "";
	}
	return Array.from(last.querySelectorAll(":scope > .md, :scope > .alert, :scope > .ask .ask-title"), (part) =>
		part.textContent.trim(),
	)
		.filter((text) => text !== "")
		.join("\n");
}

// --- Busy state ---------------------------------------------------------------------------------------------
// The live part says whether a run is going (data-busy); the Stop button in the composer follows it. The moment it
// stops being busy is when the answer is complete, and the only moment it is announced.
let wasBusy;
export function syncBusy() {
	const live = document.querySelector("#live > [data-busy]");
	if (!live) {
		return;
	}
	const busy = live.dataset.busy === "true";
	document.body.dataset.busy = live.dataset.busy;
	if (wasBusy && !busy) {
		const answer = lastAnswer();
		if (answer !== "") {
			announce(answer);
		}
	}
	wasBusy = busy;
}

// --- Entrances ----------------------------------------------------------------------------------------------
// What is new to the reader rises into place once: their message, an answer starting, a card, a queued message. Only
// a snapshot brings something new, so the page opens still. A turn the run streamed in the live part is drawn anew in
// the transcript when it ends, and a queued message moves there when it is taken: neither is new, and the morphs that
// follow keep the mark (`keepEntering`) until its animation ends. Without motion nothing is marked.
const motion = matchMedia("(prefers-reduced-motion: no-preference)");
const blocks = (region) => region?.firstElementChild?.children ?? [];
// What the reader has seen: the transcript's blocks, and the cards and queued messages by id.
const seenBlocks = new WeakSet();
const seenIds = new Set();
const markedIds = (region) => region?.querySelectorAll(".ask[id], [id^='queued-']") ?? [];

/** Marks `node` to rise into place, once. */
export function enter(node) {
	if (motion.matches) {
		node.dataset.enter = "";
	}
}

document.addEventListener("animationend", (event) => {
	if (event.target.dataset?.enter !== undefined && event.animationName.startsWith("enter")) {
		delete event.target.dataset.enter;
	}
});

/** What the page shows as it opens, all of it seen. */
function seeTranscript() {
	for (const block of blocks(document.getElementById("entries"))) {
		seenBlocks.add(block);
	}
	for (const region of [document.getElementById("entries"), document.getElementById("live")]) {
		for (const node of markedIds(region)) {
			seenIds.add(node.id);
		}
	}
}
seeTranscript();

/**
 * After a snapshot of `region`, before the page reads the live part's new state: marks what it brought that the reader
 * has not seen. A transcript block is new only at the end, past every block seen, and only while no run is going: the
 * run's own steps and text, which reach the transcript as it goes and when it ends, were in the live part already. A
 * reader's message is new unless it waited there as a queued one, or showed as pending.
 */
export function enterNew(region) {
	const live = document.getElementById("live");
	if (region.id !== "entries" && region !== live) {
		return;
	}
	if (region.id === "entries") {
		const all = [...blocks(region)];
		const after = all.findLastIndex((block) => seenBlocks.has(block)) + 1;
		const running = document.body.dataset.busy === "true";
		for (const [index, block] of all.entries()) {
			if (!seenBlocks.has(block) && index >= after && (!running || block.matches(".own-message"))) {
				// A queued message taken by the run is drawn in the transcript before the live part lets it go, and one that
				// left the composer showed as pending.
				const queued = block.matches(".own-message") && live?.querySelector("[id^='queued-'] .own-message");
				if (!queued && !wasPending(block)) {
					enter(block);
				}
			}
			seenBlocks.add(block);
		}
	} else {
		const now = live.querySelector(":scope > [data-busy]");
		if (now?.dataset.busy === "true" && !wasBusy) {
			enter(now);
		}
	}
	for (const node of markedIds(region)) {
		if (!seenIds.has(node.id)) {
			seenIds.add(node.id);
			if (!node.parentElement?.closest("[data-enter]") && !wasPending(node)) {
				enter(node);
			}
		}
	}
}

export function stopAnswer() {
	document.querySelector(".stop-button")?.click();
	focusComposer();
}

// --- Auto-scroll --------------------------------------------------------------------------------------------
// Follow new content only while the reader is at the end, and stop as soon as they scroll up, so reading is never
// fought. A new question is followed only until it reaches the top: its answer is then read from the start, at the
// reader's pace, while the rest arrives below — on a phone, following the end would carry the answer away line by
// line. "Jump to latest" shows once the end is half a screen away, and follows it again; a send does too.
export const scroller = () => document.getElementById("scroller");
// A question is the whole message, with the files above its text, or files alone.
export const questions = () => document.querySelectorAll("#entries .own-message");
/** The space left above a question that following brought to the top. */
const QUESTION_MARGIN = 16;
let follow = true;
// The question whose answer is followed, by its rank on the page (1 is the first): following stops when it reaches
// the top. Dropped when the reader scrolls or jumps to the end.
let anchor;
let questionCount = 0;
// Where the page itself last put the transcript: a scroll event anywhere else is the reader's. And how tall the
// transcript was then.
let lastTop = 0;
let lastHeight = 0;
// A finger on the transcript: following waits for it to lift, so a drag is never pulled back to where the page wants it.
let touching = false;

function scrollTranscript(el, top) {
	// Writing the position cuts a glide short, even the position it already has, and the glide ends here.
	const cut = gliding !== undefined;
	stopGlide();
	// Otherwise, writing the position it already has would still cut short a scroll the reader has just started.
	if (cut || Math.abs(el.scrollTop - top) >= 1) {
		el.scrollTop = top;
	}
	lastTop = el.scrollTop;
	lastHeight = el.scrollHeight;
}

const endOf = (el) => el.scrollHeight - el.clientHeight;

// A jump the reader asks for, back to an answer's start or to the latest, glides there rather than cuts, so they see
// which way they went and where they landed: from a screen short of a far place, so that it is as short however far,
// and at once when the reader asks for less motion. Until it arrives, or its scroll events stop coming, they are the
// page's own and following waits; then following catches up with what came meanwhile. Its arrival is watched for, not
// `scrollend`, which not every browser in use sends and none sends when nothing moved. The reader taking over ends the
// glide where it is: a wheel or a finger, or any scroll back the other way (the scrollbar, a key, a screen reader, the
// browser's find), which a glide never makes, unless the content's height changed: the browser keeping what is in view
// as content changes moves the position too.
/** Without a scroll event for this long, a glide has stopped short, cut by the browser or the reader. */
const GLIDE_QUIET_MS = 200;
/**
 * The glide going on: where it goes, where it last was and how tall the content was then, and the wait for its next
 * scroll event.
 */
let gliding;

function glide(el, top) {
	stopGlide();
	const target = Math.max(0, Math.min(endOf(el), top));
	const far = target - el.scrollTop;
	if (!motion.matches || Math.abs(far) < 1) {
		scrollTranscript(el, target);
		return;
	}
	if (Math.abs(far) > el.clientHeight) {
		scrollTranscript(el, target - Math.sign(far) * el.clientHeight);
	}
	gliding = { target, last: el.scrollTop, height: el.scrollHeight, quiet: 0 };
	el.scrollTo({ top: target, behavior: "smooth" });
	glideOn();
}

/** The glide's scroll event, or its start: it ends unless another comes soon. */
function glideOn() {
	clearTimeout(gliding.quiet);
	gliding.quiet = setTimeout(endGlide, GLIDE_QUIET_MS);
}

/** Forgets the glide, without anything else. */
function stopGlide() {
	if (gliding) {
		clearTimeout(gliding.quiet);
		gliding = undefined;
	}
}

/** The glide has arrived, or stopped: following catches up with what came while it went. */
function endGlide() {
	stopGlide();
	const el = scroller();
	if (el) {
		lastTop = el.scrollTop;
		lastHeight = el.scrollHeight;
	}
	followNew();
}

/** The reader takes over during a glide: it ends where it is, and following holds only at the end. */
function takeOver() {
	const el = scroller();
	if (!gliding || !el) {
		return;
	}
	stopGlide();
	follow = endOf(el) - el.scrollTop < 80;
	anchor = undefined;
	lastTop = el.scrollTop;
	lastHeight = el.scrollHeight;
	syncJump();
}

// The position that shows `node` at the top, or, when `tall` and it is taller than half the screen, with its end
// halfway down, so what follows it shows.
function topOf(el, node, tall) {
	const box = node.getBoundingClientRect();
	// The header floats over the transcript's top, which its padding keeps clear: the node stops below it.
	const header = Number.parseFloat(getComputedStyle(el).paddingTop) || 0;
	const top = box.top - el.getBoundingClientRect().top + el.scrollTop - header - QUESTION_MARGIN;
	return tall ? Math.max(top, top + box.height - el.clientHeight / 2) : top;
}

// Where following stops: with the question at the top, its answer below.
function stopOf(el) {
	const question = anchor === undefined ? undefined : questions()[anchor - 1];
	return question ? topOf(el, question, true) : Number.POSITIVE_INFINITY;
}

// After content changed: a question that appeared while the reader follows becomes the one its answer stops at. A jump
// the reader asked for glides there.
function followNew(smooth = false) {
	const el = scroller();
	if (!el) {
		return;
	}
	const count = questions().length;
	if (count > questionCount && follow) {
		anchor = count;
	}
	questionCount = count;
	if (follow && !touching && !gliding) {
		const stop = stopOf(el);
		if (stop < el.scrollTop - 1) {
			// Already past it, as on a page opened at the end of a long answer: follow the end.
			anchor = undefined;
		}
		(smooth ? glide : scrollTranscript)(el, anchor === undefined ? endOf(el) : Math.min(endOf(el), stop));
	}
	syncJump();
}

/**
 * Follow again from the question of rank `rank`, the latest when there is none: the reader is back at the end, at once
 * or, when `smooth`, by a glide. Either way a glide going on ends, as the reader has left it.
 */
export function followFrom(rank, smooth = false) {
	stopGlide();
	follow = true;
	anchor = rank;
	followNew(smooth);
}

/**
 * Open the transcript at its end. A question still in view there, as on a new chat's first answer, is one to stop at.
 */
export function openAtEnd() {
	const transcript = scroller();
	if (transcript) {
		scrollTranscript(transcript, endOf(transcript));
	}
	questionCount = questions().length;
	anchor = questionCount;
	followNew();
}

function syncJump() {
	const jump = document.getElementById("jump-latest");
	const el = scroller();
	if (jump && el) {
		const far = endOf(el) - el.scrollTop > el.clientHeight / 2;
		jump.hidden = !far || document.body.dataset.empty === "true";
	}
}

document.addEventListener(
	"scroll",
	(event) => {
		const el = scroller();
		if (event.target !== el) {
			return;
		}
		if (gliding) {
			const { target, last, height } = gliding;
			if ((el.scrollTop - last) * (target - last) < 0 && el.scrollHeight === height) {
				takeOver();
			} else if (Math.abs(el.scrollTop - target) < 1) {
				endGlide();
			} else {
				gliding.last = el.scrollTop;
				gliding.height = el.scrollHeight;
				glideOn();
				syncJump();
			}
			return;
		}
		const top = el.scrollTop;
		if (Math.abs(top - lastTop) >= 1) {
			const distance = endOf(el) - top;
			// Content that got shorter pulls the position up, to its new end or to where the browser keeps what was in
			// view (an answered question card folding into its record, say): the browser's doing, not the reader's, so
			// it neither stops following nor drops the question it stops at.
			const pulled = top < lastTop && (distance < 1 || el.scrollHeight < lastHeight);
			if (!pulled) {
				// The reader's own scroll: up and away from the end stops following, back at the end resumes it.
				follow = distance < 80 && !(top < lastTop && distance > 1);
				anchor = undefined;
			}
			lastTop = top;
		}
		lastHeight = el.scrollHeight;
		syncJump();
	},
	true,
);

// A wheel turned up says the reader is leaving before the scroll it causes arrives: an update in between would take
// them back. Only when there is somewhere to go, or a short page would stop following for good.
scroller()?.addEventListener(
	"wheel",
	(event) => {
		takeOver();
		if (event.deltaY < 0 && event.currentTarget.scrollTop > 0) {
			follow = false;
			anchor = undefined;
		}
	},
	{ passive: true },
);
// The end of a touch goes to the element it started on. An update may take that element out of the page before the
// finger lifts, and the end then never reaches the transcript, which would stop following for good: so it is listened
// for on the element itself, which still gets it.
scroller()?.addEventListener(
	"touchstart",
	(event) => {
		takeOver();
		touching = true;
		const target = event.target;
		const lifted = () => {
			touching = false;
			target.removeEventListener("touchend", lifted);
			target.removeEventListener("touchcancel", lifted);
		};
		target.addEventListener("touchend", lifted, { passive: true });
		target.addEventListener("touchcancel", lifted, { passive: true });
	},
	{ passive: true },
);

// After an update, following waits for the next frame: a transcript snapshot and the live part's that comes with it
// are then measured together, never the page in between, with what moved between them shown twice.
let followFrame = 0;
export function followSoon() {
	if (followFrame === 0) {
		followFrame = requestAnimationFrame(() => {
			followFrame = 0;
			followNew();
		});
	}
}

// --- Holding the end ----------------------------------------------------------------------------------------
// While a run goes on, the transcript's end never moves up: the pending line giving way to a block of steps, or a step
// that a finished turn hands from the live part to the transcript, would shorten the page for a moment, and the
// browser would pull the view down with it. The live part keeps the room the page had until the run ends.
let heldEnd;

export function holdEnd(region) {
	// Only after the live part: a transcript snapshot comes first, and the live part's that follows takes back what
	// moved into it, so the page in between is not one to hold.
	const live = document.getElementById("live");
	const entries = document.getElementById("entries");
	if (region !== live || !entries) {
		return;
	}
	if (document.body.dataset.busy !== "true") {
		heldEnd = undefined;
		live.style.minHeight = "";
		return;
	}
	// The content's own height, read without dropping the room first, which would let the browser move the view.
	const natural = live.firstElementChild?.offsetHeight ?? 0;
	const room = heldEnd === undefined ? natural : Math.max(natural, heldEnd - entries.offsetHeight);
	live.style.minHeight = room > natural ? `${room}px` : "";
	heldEnd = entries.offsetHeight + room;
}

document.getElementById("jump-latest")?.addEventListener("click", () => followFrom(undefined, true));

// An answer's "Back to the start" shows it as following does: the question it answers at the top. A turn that follows
// no question of its own (after a divider) shows from its own top. The reader has left the end, so following stops,
// and "Jump to latest" takes them back.
function questionBefore(turn) {
	for (let node = turn.previousElementSibling; node; node = node.previousElementSibling) {
		if (node.matches(".own-message")) {
			return node;
		}
		if (node.matches(".turn")) {
			return undefined;
		}
	}
	return undefined;
}

document.addEventListener("click", (event) => {
	const turn = event.target.closest?.("[data-to-start]")?.closest(".turn");
	const el = scroller();
	if (!turn || !el) {
		return;
	}
	follow = false;
	anchor = undefined;
	const question = questionBefore(turn);
	glide(el, question ? topOf(el, question, true) : topOf(el, turn, false));
	syncJump();
});

// An answer's menu opens above its button, so that the last answer's does not run past the transcript's end; below
// it when the transcript shows too little above it, under the header.
document.addEventListener("basecoat:popover", (event) => {
	const menu = event.detail?.source;
	const popover = menu?.closest?.(".answer-toolbar") && menu.querySelector(":scope > [data-popover]");
	const el = scroller();
	if (!popover || !el) {
		return;
	}
	const header = Number.parseFloat(getComputedStyle(el).paddingTop) || 0;
	const room = menu.getBoundingClientRect().top - el.getBoundingClientRect().top - header;
	popover.dataset.side = room < popover.offsetHeight + 8 ? "bottom" : "top";
});

// --- Open steps ---------------------------------------------------------------------------------------------
// A turn's blocks of steps and their rows are <details>, closed by default. A morph never closes one the reader
// opened, since the server's HTML does not say which are open; remember them anyway, for a block drawn anew (moving
// from the live part to the transcript) and for the tab's session, so a reload or a trip to another thread finds them
// as they were.
const keepOpen = (name, node, mutation) => !(name === "open" && mutation === "remove" && node.tagName === "DETAILS");
// An open question card keeps what the reader ticked, picked and typed: the server's card, drawn again with every
// transcript update (a recap landing, say), has nothing of it.
const ANSWERED_BY = new Set(["checked", "selected", "value"]);
const keepAnswer = (name, node) => !(ANSWERED_BY.has(name) && node.closest?.("form[data-ask]"));
// A Basecoat component the page set up (a row's menu) keeps the marks that say so: the server's HTML has none, and a
// component that lost them is set up again once a later morph moves it, its trigger then toggling twice per click.
const keepSetUp = (name, mutation) =>
	!(mutation === "remove" && (name === "data-basecoat-component" || /^data-[a-z-]+-initialized$/.test(name)));
// An open menu stays open: the server's HTML draws every menu closed, and a snapshot landing as the reader opens one (a
// note's, whose region is fetched again when a ticked box loses the focus) would shut it under their pointer. On a
// phone, it stays a sheet (app/dialogs.js).
const keepMenu = (name, node) =>
	!(
		(name === "aria-expanded" || name === "aria-hidden" || name === "popover") &&
		node.parentElement?.matches?.("[data-dropdown-menu-initialized]")
	);
// What rises into place keeps its mark until it is there: the server's HTML has none, and the live part's snapshots
// land ten times a second.
const keepEntering = (name, mutation) => !(name === "data-enter" && mutation === "remove");
// A message's editor stays open, with what was typed and the request it sends, through every update: the server's
// HTML draws it closed, and a recap lands seconds after an answer, just when its message gets corrected.
const keepEditor = (name, node) =>
	!(name === "data-editing" && node.classList?.contains("own-message")) &&
	!(name === "value" && node.closest?.("form[data-edit]"));
// A line that says why a limit refused a button keeps what it says while it shows (below): the server's HTML draws it
// hidden and empty, a snapshot of the transcript, a recap landing, morphs the turn it is in, and the live part, where a
// queued message's Send now is, is morphed ten times a second while an answer streams.
const keepRefusal = (node) => !(node.classList?.contains("limit-refusal") && !node.hidden);
// A snapshot can morph one menu item into another: an answer's menu loses Ask again and Branch from here while a run
// goes on, and the ids Basecoat gave its items when it opened throw the matching off, so Copy answer can be drawn from
// what was Ask again. htmx bound that item's request to the node, and a click would send it: htmx looks at the node
// again, which drops a request its attributes no longer name.
const REQUEST = "[hx-get], [hx-post], [hx-put], [hx-patch], [hx-delete]";
function dropRequest(node, next) {
	if (node.matches?.(REQUEST) && !next.matches?.(REQUEST)) {
		queueMicrotask(() => window.htmx?.process(node));
	}
}
// The answer being read aloud keeps its controls' mark, which makes them say Stop reading (app/speech.js): the
// server's HTML has none, and the next answer's snapshots morph the turn it is in. Only those controls: <body> names
// their answer.
const keepReading = (name, node, mutation) =>
	!(
		name === "data-reading" &&
		mutation === "remove" &&
		node.dataset?.speak !== undefined &&
		node.dataset.speak === document.body.dataset.reading
	);
if (window.Idiomorph) {
	window.Idiomorph.defaults.callbacks.beforeAttributeUpdated = (name, node, mutation) =>
		keepOpen(name, node, mutation) &&
		keepAnswer(name, node) &&
		keepSetUp(name, mutation) &&
		keepMenu(name, node) &&
		keepEntering(name, mutation) &&
		keepEditor(name, node) &&
		keepReading(name, node, mutation);
	window.Idiomorph.defaults.callbacks.beforeNodeMorphed = (node, next) => {
		if (!keepRefusal(node)) {
			return false;
		}
		dropRequest(node, next);
		return true;
	};
}
// theme.js reads the key too, to open the sidebar's folds before the first paint.
const OPEN_KEY = "open";
/** How many opened blocks are remembered; the oldest are forgotten first. */
const OPEN_MAX = 200;

function readOpen() {
	try {
		const ids = JSON.parse(sessionStorage.getItem(OPEN_KEY) ?? "[]");
		return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
	} catch {
		// No storage (or garbage in it): the blocks are remembered for as long as the page lives.
		return [];
	}
}

const openDetails = new Set(readOpen());

function saveOpen() {
	try {
		sessionStorage.setItem(OPEN_KEY, JSON.stringify([...openDetails].slice(-OPEN_MAX)));
	} catch {
		// See readOpen.
	}
}

export function reopenDetails() {
	for (const id of openDetails) {
		const el = document.getElementById(id);
		if (el instanceof HTMLDetailsElement && !el.open) {
			el.open = true;
		}
	}
}

document.addEventListener(
	"toggle",
	(event) => {
		// Dialogs fire "toggle" too; only <details> are remembered: the transcript's, the sidebar's folds, the notes'.
		if (!(event.target instanceof HTMLDetailsElement) || !event.target.id || event.target.dataset.searchOpened) {
			return;
		}
		const id = event.target.id;
		if (event.target.open === openDetails.has(id)) {
			return;
		}
		if (event.target.open) {
			openDetails.add(id);
		} else {
			openDetails.delete(id);
		}
		saveOpen();
		if (event.target.closest("#scroller")) {
			readerToggled(event.target);
		}
	},
	true,
);

// What the reader opens is what they are reading: following stops, or the next update would carry it up and away as
// the run goes on, or as the recap lands after it. A block in the live part keeps no room for what it held when the
// reader closes it, which would leave a gap under it until the run ends; the end is held from its new height instead.
function readerToggled(details) {
	if (details.open) {
		follow = false;
		anchor = undefined;
	}
	const live = document.getElementById("live");
	if (live?.contains(details)) {
		heldEnd = undefined;
		live.style.minHeight = "";
		holdEnd(live);
	}
	syncJump();
}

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
// Pressed in the last answer's menu, the menu closes, a phone's sheet with it, to show the line beside it: Basecoat leaves
// it open, since htmx disables the item before the menu hears the click. A line below what the transcript shows, under a
// button at its end, is brought into view.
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

// --- Copy ---------------------------------------------------------------------------------------------------
// An answer's or a message's menu item carries its text in data-copy; a code block's button copies the code beside it.
const COPIED_MS = 1500;

/** Marks `button` copied for a moment, which its tooltip, if it has one, says (the CSS), and says so to a screen reader. */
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
// editor in the bubble's place; Cancel or Escape closes it as it was. Sending makes a version of the thread from that message, which the page then opens. Each opening is a new
// request, so a send retried after a network hiccup makes one version, and an edit sent again makes another.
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
	const el = scroller();
	if (el) {
		follow = endOf(el) - el.scrollTop < 80;
		anchor = undefined;
		syncJump();
	}
}

/** Shows the whole of `form`, an editor just opened, moving the transcript only as far as its end needs. */
function revealEditor(form) {
	const el = scroller();
	if (!el) {
		return;
	}
	const box = form.getBoundingClientRect();
	const view = el.getBoundingClientRect();
	const header = Number.parseFloat(getComputedStyle(el).paddingTop) || 0;
	const below = box.bottom + QUESTION_MARGIN - view.bottom;
	const room = box.top - view.top - header - QUESTION_MARGIN;
	if (below > 0 && room > 0) {
		scrollTranscript(el, el.scrollTop + Math.min(below, room));
	}
}

document.addEventListener("click", (event) => {
	const open = event.target.closest?.("[data-edit-open]");
	const cancel = event.target.closest?.("[data-edit-cancel]");
	const message = (open ?? cancel)?.closest(".own-message");
	if (!message) {
		return;
	}
	if (cancel) {
		cancelEditor(message);
		return;
	}
	const form = message.querySelector(":scope > form[data-edit]");
	if (!form) {
		return;
	}
	for (const other of document.querySelectorAll("#entries .own-message[data-editing]")) {
		closeEditor(other);
	}
	form.elements.requestId.value = newRequestId();
	follow = false;
	anchor = undefined;
	message.dataset.editing = "";
	const box = form.elements.text;
	box.focus({ preventScroll: true });
	box.setSelectionRange(box.value.length, box.value.length);
	revealEditor(form);
	syncJump();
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
	if (box.value.trim() !== "") {
		form.requestSubmit();
	}
});
