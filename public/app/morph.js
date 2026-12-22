// What a morph leaves as it is. The server draws a part of the page again knowing nothing of what the reader opened,
// picked or typed in it: Idiomorph asks these rules before it changes an attribute (`false` leaves it alone) or a node.

// A <details> the reader opened stays open: the server's HTML does not say which are.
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

// A line that says why a limit refused a button keeps what it says while it shows (app/transcript.js): the server's
// HTML draws it hidden and empty, a snapshot of the transcript, a recap landing, morphs the turn it is in, and the live
// part, where a queued message's Send now is, is morphed ten times a second while an answer streams.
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
