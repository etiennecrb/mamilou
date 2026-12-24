// The transcript: following new content, holding the end while a run goes on, the steps a reader opens, the busy state
// and the live region that says an answer finished. What a message and an answer offer is app/messages.js.
import { motion, recall, remember } from "./browser.js";
import { focusComposer, wasPending } from "./composer.js";
import { say } from "./live.js";
import { view } from "./view.js";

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
// The live part says whether a run is going (data-busy); the Stop button in the composer follows it, and so does the
// Send of an editor left open, since a version is made only of a thread at rest. The moment it stops being busy is when
// the answer is complete, and the only moment it is announced; what else waits for it hears `run:ended`.
let wasBusy;
export function syncBusy() {
	const live = document.querySelector("#live > [data-busy]");
	if (!live) {
		return;
	}
	const busy = live.dataset.busy === "true";
	view().dataset.busy = live.dataset.busy;
	const send = document.querySelector("#entries [data-editing] > form[data-edit] button[type=submit]");
	if (send) {
		send.disabled = busy;
	}
	if (wasBusy && !busy) {
		const answer = lastAnswer();
		if (answer !== "") {
			announce(answer);
		}
		say("run:ended", live);
	}
	wasBusy = busy;
}

// --- Entrances ----------------------------------------------------------------------------------------------
// What is new to the reader rises into place once: their message, an answer starting, a card, a queued message. Only
// a snapshot brings something new, so the page opens still. A turn the run streamed in the live part is drawn anew in
// the transcript when it ends, and a queued message moves there when it is taken: neither is new, and the morphs that
// follow keep the mark (app/morph.js) until its animation ends. Without motion nothing is marked.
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

/** What a view shows as it opens, all of it seen. */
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

/**
 * Marks the blocks of the transcript the reader has not seen: new only at the end, past every block seen, and only
 * while no run is going, since the run's own steps and text, which reach the transcript as it goes and when it ends,
 * were in the live part already. A reader's message is new unless it waited there as a queued one, or showed as
 * pending.
 */
function enterBlocks(entries) {
	const all = [...blocks(entries)];
	const after = all.findLastIndex((block) => seenBlocks.has(block)) + 1;
	const running = view().dataset.busy === "true";
	for (const [index, block] of all.entries()) {
		if (!seenBlocks.has(block) && index >= after && (!running || block.matches(".own-message"))) {
			// A queued message taken by the run is drawn in the transcript before the live part lets it go, and one that
			// left the composer showed as pending.
			const queued = block.matches(".own-message") && document.querySelector("#live [id^='queued-'] .own-message");
			if (!queued && !wasPending(block)) {
				enter(block);
			}
		}
		seenBlocks.add(block);
	}
}

/**
 * After a snapshot of `region`, before the page reads the live part's new state: marks what it brought that the reader
 * has not seen, in the transcript or in the live part, which is new as a whole when a run starts.
 */
export function enterNew(region) {
	if (region.id === "entries") {
		enterBlocks(region);
	} else if (region.id === "live") {
		const now = region.querySelector(":scope > [data-busy]");
		if (now?.dataset.busy === "true" && !wasBusy) {
			enter(now);
		}
	} else {
		return;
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
/** How close to its end the transcript counts as at its end. */
const NEAR_END = 80;
let follow = true;
// The question whose answer is followed, by its rank on the page (1 is the first): following stops when it reaches
// the top. Dropped when the reader scrolls or jumps to the end.
let anchor;
let questionCount = 0;
// Where the page itself last put the transcript: a scroll event anywhere else is the reader's. And how tall the
// transcript was then.
let lastTop = 0;
let lastHeight = 0;
// A finger on the transcript: following waits for it to lift, so a drag is never pulled back to where the page wants
// it.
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

/** Where the transcript shows from: under the header, which floats over its top and which its padding keeps clear. */
export const viewTop = (el) =>
	el.getBoundingClientRect().top + (Number.parseFloat(getComputedStyle(el).paddingTop) || 0);

/** Stops following: what the reader opened, or went to, is what they are reading. */
export function stopFollowing() {
	follow = false;
	anchor = undefined;
}

/** Has following go on only at the end, as after the reader's own scroll. */
export function followAtEnd() {
	const el = scroller();
	if (el) {
		follow = endOf(el) - el.scrollTop < NEAR_END;
		anchor = undefined;
		syncJump();
	}
}

/** Shows the whole of `node`, moving the transcript only as far as its end needs and its start allows. */
export function reveal(node) {
	const el = scroller();
	if (!el) {
		return;
	}
	const box = node.getBoundingClientRect();
	const below = box.bottom + QUESTION_MARGIN - el.getBoundingClientRect().bottom;
	const room = box.top - viewTop(el) - QUESTION_MARGIN;
	if (below > 0 && room > 0) {
		scrollTranscript(el, el.scrollTop + Math.min(below, room));
	}
	syncJump();
}

// A jump the reader asks for, back to an answer's start or to the latest, glides there rather than cuts, so they see
// which way they went and where they landed: from a screen short of a far place, so that it is as short however far,
// and at once when the reader asks for less motion. Until it arrives, or its scroll events stop coming, they are the
// page's own and following waits; then following catches up with what came meanwhile. Its arrival is watched for, not
// `scrollend`, which not every browser in use sends and none sends when nothing moved. The turns on its way take their
// own heights as they are drawn, in the place of the guessed ones (the CSS), which moves the place it goes to: it is
// asked where that is as it goes, and as it arrives. The reader taking over ends the glide where it is: a wheel or a
// finger, or any scroll back the other way (the scrollbar, a key, a screen reader, the browser's find), which a glide
// never makes, unless the content's height changed: the browser keeping what is in view as content changes moves the
// position too.
/** Without a scroll event for this long, a glide has stopped short, cut by the browser or the reader. */
const GLIDE_QUIET_MS = 200;
/**
 * The glide going on: what says where it goes (`where`) and where that was, where it last was and how tall the content
 * was then, and the wait for its next scroll event.
 */
let gliding;

/** Where `where` says, as far as the transcript goes. */
const within = (el, where) => Math.max(0, Math.min(endOf(el), where(el)));

function glide(el, where) {
	stopGlide();
	const target = within(el, where);
	const far = target - el.scrollTop;
	if (!motion.matches || Math.abs(far) < 1) {
		arrive(where);
		return;
	}
	if (Math.abs(far) > el.clientHeight) {
		scrollTranscript(el, target - Math.sign(far) * el.clientHeight);
	}
	gliding = { where, target, last: el.scrollTop, height: el.scrollHeight, quiet: 0 };
	el.scrollTo({ top: target, behavior: "smooth" });
	glideOn();
}

/** The glide's scroll event, or its start: it ends unless another comes soon. */
function glideOn() {
	clearTimeout(gliding.quiet);
	gliding.quiet = setTimeout(endGlide, GLIDE_QUIET_MS);
}

/** A glide's scroll event: it goes on, it has arrived, or the reader took over. */
function onGlide(el) {
	const { where, target, last, height } = gliding;
	if ((el.scrollTop - last) * (target - last) < 0 && el.scrollHeight === height) {
		takeOver();
		return;
	}
	const now = within(el, where);
	if (Math.abs(el.scrollTop - now) < 1) {
		endGlide();
		return;
	}
	if (Math.abs(now - target) >= 1) {
		el.scrollTo({ top: now, behavior: "smooth" });
	}
	Object.assign(gliding, { target: now, last: el.scrollTop, height: el.scrollHeight });
	glideOn();
	syncJump();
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
	const { where } = gliding;
	stopGlide();
	arrive(where);
	followNew();
}

/** Puts the transcript where `where` says, and holds it there. */
function arrive(where) {
	const el = scroller();
	if (el) {
		const put = () => scrollTranscript(el, within(el, where));
		put();
		hold(put);
	}
}

/** The reader takes over during a glide: it ends where it is, and following holds only at the end. */
function takeOver() {
	const el = scroller();
	if (!gliding || !el) {
		return;
	}
	stopGlide();
	lastTop = el.scrollTop;
	lastHeight = el.scrollHeight;
	followAtEnd();
}

// Where the page puts the transcript moves for a moment: the turns near take their own heights as they are drawn, and
// so do their pictures. As it opens, at its end, and where a glide arrives, it stays there meanwhile, until the reader
// touches anything or scrolls.
const TAKING_OVER = ["pointerdown", "touchstart", "wheel", "keydown", "click"];
let putBack;
const resized = new ResizeObserver(() => putBack());

/** Has `put` put the transcript in its place each time what it holds changes height, until the reader moves. */
function hold(put) {
	putBack = put;
	resized.disconnect();
	for (const id of ["entries", "live"]) {
		const part = document.getElementById(id);
		if (part) {
			resized.observe(part);
		}
	}
}
for (const type of TAKING_OVER) {
	addEventListener(type, () => resized.disconnect(), { capture: true, passive: true });
}

// The position that shows `node` at the top, or, when `tall` and it is taller than half the screen, with its end
// halfway down, so what follows it shows.
function topOf(el, node, tall) {
	const box = node.getBoundingClientRect();
	const top = box.top - viewTop(el) + el.scrollTop - QUESTION_MARGIN;
	return tall ? Math.max(top, top + box.height - el.clientHeight / 2) : top;
}

// Where following stops: with the question at the top, its answer below.
function stopOf(el) {
	const question = anchor === undefined ? undefined : questions()[anchor - 1];
	return question ? topOf(el, question, true) : Number.POSITIVE_INFINITY;
}

/** Where following has the transcript: at its end, or where it stops. */
const followed = (el) => Math.min(endOf(el), stopOf(el));

/**
 * After content changed: a question that appeared while the reader follows becomes the one its answer stops at. A jump
 * the reader asked for glides there, `smooth`.
 */
export function followNew(smooth) {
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
		if (stopOf(el) < el.scrollTop - 1) {
			// Already past it, as on a page opened at the end of a long answer: follow the end.
			anchor = undefined;
		}
		if (smooth === true) {
			glide(el, followed);
		} else {
			scrollTranscript(el, followed(el));
		}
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

// Where the reader left each page they went from: how far down it was, or in a transcript, short of its end, the block
// at the top of what it showed and how far under the header that was, since turns drawn anew take their own heights.
const places = new WeakMap();

/** The place of the reader in `el`, or `undefined` at its end, where it opens anyway. */
function placeIn(el) {
	if (endOf(el) - el.scrollTop < NEAR_END) {
		return undefined;
	}
	const top = viewTop(el);
	const parts = ["entries", "live"].flatMap((id) => [...blocks(document.getElementById(id))]);
	const block = parts.find((part) => part.getBoundingClientRect().bottom > top);
	return block && { block, under: block.getBoundingClientRect().top - top };
}

/** Where `el` scrolls to for its reader to be at `place`, as `placeIn` gave it. */
const placeOf = (el, { block, under }) => block.getBoundingClientRect().top - viewTop(el) + el.scrollTop - under;

// The turns a long conversation's page opens without come above what its reader sees, taller or shorter than the places
// they had. The browser keeps that in view, even as they scroll, but for Safari (the condition is the CSS's): it does not
// before 27, nor since, for turns so much shorter that the transcript now ends above where its reader was. There the
// page does.
if (!CSS.supports("(overflow-anchor: auto) and (not (hanging-punctuation: first))")) {
	let place;
	document.addEventListener("live:before", ({ target }) => {
		place = target.id === "entries" && !gliding ? placeIn(scroller()) : undefined;
	});
	document.addEventListener("live:drawn", ({ target }) => {
		if (target.id === "entries" && place?.block.isConnected) {
			scrollTranscript(scroller(), placeOf(scroller(), place));
		}
		place = undefined;
	});
}

document.addEventListener("view:leave", ({ target: left }) => {
	stopGlide();
	resized.disconnect();
	const el = scroller();
	places.set(left, el ? placeIn(el) : { top: left.querySelector("main").scrollTop });
});

/** The page's content as its view opens, at the place the reader left it: a transcript, all it shows seen, else its end. */
export function openPlace() {
	wasBusy = undefined;
	heldEnd = undefined;
	touching = false;
	syncBusy();
	seeTranscript();
	const el = scroller();
	const place = places.get(view());
	if (el && place && el.contains(place.block)) {
		stopFollowing();
		questionCount = questions().length;
		arrive(() => placeOf(el, place));
		syncJump();
		return;
	}
	openAtEnd(el);
	if (place && !el) {
		view().querySelector("main").scrollTop = place.top;
	}
}

/** Opens the transcript at its end. A question still in view there, as on a new chat's first answer, is one to stop at. */
function openAtEnd(el) {
	if (el) {
		scrollTranscript(el, endOf(el));
	}
	follow = true;
	questionCount = questions().length;
	anchor = questionCount;
	followNew();
	hold(followNew);
}

function syncJump() {
	const jump = document.getElementById("jump-latest");
	const el = scroller();
	if (jump && el) {
		const far = endOf(el) - el.scrollTop > el.clientHeight / 2;
		jump.hidden = !far || view().dataset.empty === "true";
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
			onGlide(el);
			return;
		}
		const top = el.scrollTop;
		if (Math.abs(top - lastTop) >= 1) {
			const distance = endOf(el) - top;
			// Content that got shorter pulls the position up, to its new end or to where the browser keeps what was in
			// view (an answered question card folding into its record, a turn drawn shorter than guessed): the browser's
			// doing, not the reader's, so it neither stops following nor drops the question it stops at. It never moves
			// further than the content shrank: a reader who jumps back to turns drawn for the first time, which shrink as
			// they come into view, does. With a finger on the transcript, any move is the reader's.
			const shrank = lastHeight - el.scrollHeight;
			const pulled = !touching && top < lastTop && (distance < 1 || lastTop - top <= shrank + 1);
			if (Math.abs(top - lastTop) - Math.abs(shrank) >= 1) {
				// Further than any change of height moves it, up or down: the reader leaves where the page holds it.
				resized.disconnect();
			}
			if (!pulled) {
				// The reader's own scroll: up and away from the end stops following, back at the end resumes it.
				follow = distance < NEAR_END && !(top < lastTop && distance > 1);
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
document.addEventListener(
	"wheel",
	(event) => {
		const el = scroller();
		if (!el?.contains(event.target)) {
			return;
		}
		takeOver();
		if (event.deltaY < 0 && el.scrollTop > 0) {
			stopFollowing();
		}
	},
	{ passive: true },
);
// The end of a touch goes to the element it started on. An update may take that element out of the page before the
// finger lifts, and the end then never reaches the transcript, which would stop following for good: so it is listened
// for on the element itself, which still gets it.
document.addEventListener(
	"touchstart",
	(event) => {
		if (!scroller()?.contains(event.target)) {
			return;
		}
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

// --- Holding the end ----------------------------------------------------------------------------------------
// While a run goes on, the transcript's end never moves up: the pending line giving way to a block of steps, or a step
// that a finished turn hands from the live part to the transcript, would shorten the page for a moment, and the
// browser would pull the view down with it. The live part keeps the room the page had until the run ends.
let heldEnd;

/**
 * After the live part is drawn: the transcript, which hands it steps and takes some back, is drawn before it, and the
 * page in between is not one to hold.
 */
export function holdEnd() {
	const live = document.getElementById("live");
	const entries = document.getElementById("entries");
	if (!live || !entries) {
		return;
	}
	if (view().dataset.busy !== "true") {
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

document.addEventListener("click", (event) => {
	if (event.target.closest?.("#jump-latest")) {
		followFrom(undefined, true);
	}
});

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
	stopFollowing();
	const question = questionBefore(turn);
	glide(el, () => (question ? topOf(el, question, true) : topOf(el, turn, false)));
	syncJump();
});

// --- Open steps ---------------------------------------------------------------------------------------------
// A turn's blocks of steps and their rows are <details>, closed by default. A morph never closes one the reader
// opened (app/morph.js); remember them anyway, for a block drawn anew (moving from the live part to the transcript)
// and for the tab's session, so a reload or a trip to another thread finds them as they were.
// theme.js reads the key too, to open the sidebar's folds before the first paint.
const OPEN_KEY = "open";
/** How many opened blocks are remembered; the oldest are forgotten first. */
const OPEN_MAX = 200;

const remembered = recall(OPEN_KEY);
const openDetails = new Set(Array.isArray(remembered) ? remembered : []);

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
		remember(OPEN_KEY, [...openDetails].slice(-OPEN_MAX));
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
		stopFollowing();
	}
	const live = document.getElementById("live");
	if (live?.contains(details)) {
		heldEnd = undefined;
		live.style.minHeight = "";
		holdEnd();
	}
	syncJump();
}
