// The Notes page, a project's and the note pane: their live updates while the reader edits, the page search, and
// checklists.
import { unsaved } from "./forms.js";
import { markOpenNote } from "./panel.js";
import { isTyping } from "./sidebar.js";

// --- Checklists ----------------------------------------------------------------------------------------------
// A box in a note's view, or in an excerpt the assistant showed, ticks its line at once (`data-note-line`, htmx posts
// the change). The note's stream then draws it everywhere; a change refused, the line moved or ticked by someone else
// meanwhile, or lost on the way, puts the box back as the server drew it last, which its attribute says (app/morph.js).
document.addEventListener("htmx:afterRequest", (event) => {
	const box = event.detail.elt;
	if (box.matches?.("input[data-note-line]") && !event.detail.successful) {
		box.checked = box.defaultChecked;
	}
});

// --- Notes ---------------------------------------------------------------------------------------------------
// The Notes page's content, a project's, and the note in the panel are morphed in from their streams, as a transcript
// is. While the reader edits something in one (a form the server sent in place of what it edits, a form always there
// that they changed or that shows a refusal, or words typed in an empty field) a snapshot would take it away: it
// waits, and once they are done that part is fetched again. Such a read landing once they edit something again, or what
// another change of theirs answers with, a document added or the note's title saved, goes around the forms instead, by
// the rules of app/morph.js.
const LIVE_NOTES = ["notes-main", "note-panel"];
const staleNotes = new Set();

/** Where a part of the page is fetched again: the page's content, or the open note's. */
function refreshOf(region) {
	if (region.id === "note-panel") {
		return region.dataset.noteId === undefined ? undefined : `/notes/${region.dataset.noteId}/main`;
	}
	return region.dataset.refresh;
}

function editingIn(region) {
	const active = document.activeElement;
	// A box keeps the focus once ticked, and has nothing left to lose: its change is on its way.
	const typing = isTyping(active) && active.type !== "checkbox" && region.contains(active) && active.value !== "";
	return (
		typing ||
		region.querySelector("[data-note-form]") !== null ||
		[...region.querySelectorAll("[data-live-form]")].some(unsaved)
	);
}

/** Whether the reader is editing something in the page's content, or in the note in the panel. */
export const editingNotes = () =>
	LIVE_NOTES.some((id) => {
		const region = document.getElementById(id);
		return region !== null && editingIn(region);
	});

function refreshNotes() {
	for (const id of staleNotes) {
		const region = document.getElementById(id);
		if (region && editingIn(region)) {
			continue;
		}
		staleNotes.delete(id);
		const url = region ? refreshOf(region) : undefined;
		if (url !== undefined) {
			// From what holds the region, so that it waits for no change on its way, and only the last one waits.
			htmx.ajax("GET", url, { source: region.parentElement, target: region, swap: "morph:innerHTML" });
		}
	}
}

document.addEventListener("htmx:sseBeforeMessage", (event) => {
	if (LIVE_NOTES.includes(event.target.id) && editingIn(event.target)) {
		event.preventDefault();
		staleNotes.add(event.target.id);
	}
});
document.addEventListener("htmx:afterSettle", refreshNotes);
document.addEventListener("focusout", () => setTimeout(refreshNotes, 0));
// What a change on the Notes page answers with comes back unfiltered and unmarked, as its snapshots do.
document.addEventListener("htmx:afterSwap", (event) => {
	if (event.detail.target?.id === "notes-main") {
		applyPageFilter();
		markOpenNote();
	}
});

// --- Page search ----------------------------------------------------------------------------------------------
// The Notes page's search and the Documents page's filter what they list by what each row carries (`data-search`: a
// note's title, other names and summary, a document's name and description): a part left with no match hides, and a
// folded one with a match opens while the search lasts.
export const pageSearch = () => document.getElementById("page-search");

/** `text` as the search compares it: lowercase and without accents, so "meteo" finds "Météo" and "Méteo" finds both. */
function searchable(text) {
	return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function applyPageFilter() {
	const search = pageSearch();
	if (!search) {
		return;
	}
	const query = searchable(search.value.trim());
	let shown = 0;
	for (const row of document.querySelectorAll("#notes-main [data-search]")) {
		row.hidden = query !== "" && !searchable(row.dataset.search ?? "").includes(query);
		if (!row.hidden) {
			shown += 1;
		}
	}
	for (const part of document.querySelectorAll("#notes-main :is(.notes-section, .notes-fold, .library)")) {
		const matched = part.querySelector("[data-search]:not([hidden])") !== null;
		part.hidden = query !== "" && !matched;
		if (!(part instanceof HTMLDetailsElement)) {
			continue;
		}
		// A fold the search opened closes again with it, and is never remembered as one the reader opened.
		if (query !== "" && matched && !part.open) {
			part.dataset.searchOpened = "true";
			part.open = true;
		} else if (query === "" && part.dataset.searchOpened !== undefined) {
			delete part.dataset.searchOpened;
			part.open = false;
		}
	}
	const empty = document.getElementById("page-search-empty");
	if (empty) {
		empty.hidden = query === "" || shown > 0;
	}
}
pageSearch()?.addEventListener("input", applyPageFilter);
