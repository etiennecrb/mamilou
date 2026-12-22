// What a morph leaves as it is. The server draws a part of the page again knowing nothing of what the reader opened,
// picked or typed in it: Idiomorph asks these rules before it changes an attribute or a node, and each keeps one thing.
import { unsaved } from "./forms.js";

// A <details> the reader opened stays open: the server's HTML does not say which are.
const keepsOpen = (name, node, mutation) => name === "open" && mutation === "remove" && node.tagName === "DETAILS";

// An open question card keeps what the reader ticked, picked and typed: the server's card, drawn again with every
// transcript update (a recap landing, say), has nothing of it.
const ANSWERED_BY = new Set(["checked", "selected", "value"]);
const keepsAnswer = (name, node) => ANSWERED_BY.has(name) && node.closest?.("form[data-ask]");

// A box whose change is on its way stays as the reader left it, and so does the class htmx marks it with meanwhile: a
// snapshot sent before the server had the change, as they tick a list's boxes one after the other, would untick it for
// a moment. What the snapshot draws is noted all the same (`noteDrawn`), for a change the server refuses in the end.
const isOnItsWay = (node) => node.type === "checkbox" && node.classList.contains("htmx-request");
const keepsTicked = (name, node) => (name === "checked" || name === "class") && isOnItsWay(node);

// A Basecoat component the page set up (a row's menu) keeps the marks that say so: the server's HTML has none, and a
// component that lost them is set up again once a later morph moves it, its trigger then toggling twice per click.
const keepsSetUp = (name, _node, mutation) =>
	mutation === "remove" && (name === "data-basecoat-component" || /^data-[a-z-]+-initialized$/.test(name));

// An open menu stays open: the server's HTML draws every menu closed, and a snapshot landing as the reader opens one (a
// note's, once a box ticked in it is saved) would shut it under their pointer. On a phone, it stays a sheet
// (app/dialogs.js).
const keepsMenu = (name, node) =>
	(name === "aria-expanded" || name === "aria-hidden" || name === "popover") &&
	node.parentElement?.matches?.("[data-dropdown-menu-initialized]");

// What the page itself marks keeps its mark, of which the server's HTML has none: what rises into place until it is there
// (`data-enter`), as the live part's snapshots land ten times a second, and a fold the page's search opened, which it
// closes in the end (`data-search-opened`).
const MARKS = new Set(["data-enter", "data-search-opened"]);
const keepsMark = (name, _node, mutation) => mutation === "remove" && MARKS.has(name);

// A message's editor stays open, with what was typed and the request it sends, through every update: the server's
// HTML draws it closed, and a recap lands seconds after an answer, just when its message gets corrected. While an answer
// runs, to someone else's message say, that HTML has no editor at all: the open one is not taken away.
const keepsEditor = (name, node) =>
	(name === "data-editing" && node.classList?.contains("own-message")) ||
	(name === "value" && node.closest?.("form[data-edit]"));
const isOpenEditor = (node) =>
	node.matches?.("form[data-edit]") && node.parentElement?.matches(".own-message[data-editing]");

// The answer being read aloud keeps its controls' mark, which makes them say Stop reading (app/speech.js): the
// server's HTML has none, and the next answer's snapshots morph the turn it is in. Only those controls: <body> names
// their answer.
const keepsReading = (name, node, mutation) =>
	name === "data-reading" &&
	mutation === "remove" &&
	node.dataset?.speak !== undefined &&
	node.dataset.speak === document.body.dataset.reading;

const KEEPS = [keepsOpen, keepsAnswer, keepsTicked, keepsSetUp, keepsMenu, keepsMark, keepsEditor, keepsReading];

// A line the page writes in keeps what it says while it shows, since the server's HTML draws it hidden and empty: why a
// limit refused a button (app/transcript.js), as a snapshot of the transcript, a recap landing, morphs the turn it is in
// and the live part, where a queued message's Send now is, ten times a second while an answer streams; and how adding
// documents goes (app/library.js), as each one added draws the page again.
const showsWords = (node) => node.matches?.(".limit-refusal, [data-library-status]") && !node.hidden;

// A form being filled in stays as it is, whatever is drawn around it, until its own answer takes its place: one open in
// place of what it edits (`data-note-form`), with what holds it, and one always there (`data-live-form`) that the
// person changed. Another change of theirs takes the place of an open one they typed nothing in: an earlier version of
// the note put back shows, not the text it replaced.
let answered;
let refreshing = false;
document.addEventListener("htmx:beforeSwap", (event) => {
	const { elt, verb } = event.detail.requestConfig ?? {};
	answered = elt?.closest?.("[data-note-form], [data-live-form]");
	refreshing = verb === "get";
});
function holdsForm(node) {
	const open = node.firstElementChild?.matches("[data-note-form]") ? node.firstElementChild : undefined;
	const form = open ?? (node.matches?.("[data-live-form]") ? node : undefined);
	return form !== undefined && form !== answered && ((refreshing && open !== undefined) || unsaved(form));
}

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

/**
 * Note on `node`, a box whose change is on its way, whether the server draws it ticked, as `next`: its attribute says it
 * from then on, which no longer changes how the box shows once the reader ticked or unticked it.
 */
function noteDrawn(node, next) {
	if (isOnItsWay(node)) {
		node.defaultChecked = next.defaultChecked;
	}
}

if (window.Idiomorph) {
	const { callbacks } = window.Idiomorph.defaults;
	callbacks.beforeAttributeUpdated = (name, node, mutation) => !KEEPS.some((keeps) => keeps(name, node, mutation));
	callbacks.beforeNodeRemoved = (node) => !isOpenEditor(node);
	callbacks.beforeNodeMorphed = (node, next) => {
		if (showsWords(node) || holdsForm(node)) {
			return false;
		}
		dropRequest(node, next);
		noteDrawn(node, next);
		return true;
	};
}
