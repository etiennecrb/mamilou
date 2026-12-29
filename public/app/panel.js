// The panel beside a page: its overview, its viewer of text files and PDFs, the note pane, the screen pane, and links
// in the app installed on a phone.
import { plainClick, recall, remember, standalone } from "./browser.js";
import { answered, fetchFailed } from "./connection.js";
import { syncStreams } from "./live.js";
import { showPdf, stopPdf } from "./pdf.js";
import { request } from "./requests.js";
import { mountScreen, relayoutScreen, showLine, unmountScreen } from "./screens.js";
import { enter } from "./transcript.js";
import { view } from "./view.js";
import { offerFile, openImageViewer } from "./viewer.js";

// --- Panel ---------------------------------------------------------------------------------------------------
// Closed, or its overview, its viewer, its note pane or its screen pane, as the view says (`data-panel`), which the CSS
// reads. On a wide screen it sits beside the transcript and stays open from one page to the next in this tab (theme.js
// reopens it before the first paint); on a narrower one it is a sheet over the page, which keeps the rest out of reach
// (`inert`) while it is open, and starts closed on a page that loads.
export const panel = () => document.getElementById("panel");
/** What the panel shows: the pane that is open, or `undefined` when it is closed. */
export const paneOpen = () => view().dataset.panel;
/** What the tab remembers it open under. */
const PANEL_KEY = "panel";
const besideQuery = matchMedia("(min-width: 64rem)");
export const panelBeside = () => besideQuery.matches;
// Whether the panel is a sheet over the page, open.
export const panelCovers = () => paneOpen() !== undefined && panel() !== null && !panelBeside();
// Whether the viewer or the note pane was opened from anywhere but the overview (`data-panel-alone` on the view): it
// then has no Back, and leaving it closes the panel rather than showing the overview.
const isAlone = () => view().hasAttribute("data-panel-alone");
const setAlone = (alone) => view().toggleAttribute("data-panel-alone", alone);
// What had the focus before the panel took it, to give it back.
let panelOpener;
// Whether the panel has an overview to go back to: a conversation's does; the Notes, Documents and a project's page's
// panel has only the viewer and the note pane, even when the page opens with one of them, as /notes/<id> does.
const hasOverview = () => panel()?.querySelector("[data-panel-overview]") != null;
/** What leaving the viewer or the note pane shows: the overview, or nothing (`undefined`) when they opened alone. */
const paneBehind = () => (isAlone() || !hasOverview() ? undefined : "overview");

/** The panel as its view opens: a conversation's, beside it, is open or closed as the tab remembers. */
export function openPanel() {
	if (hasOverview() && panelBeside()) {
		const open = recall(PANEL_KEY) === "open";
		if (open && paneOpen() === undefined) {
			view().dataset.panel = "overview";
		} else if (!open && paneOpen() === "overview") {
			delete view().dataset.panel;
		}
	}
	markOpenNote();
	syncPanel();
}

function syncPanel() {
	const state = paneOpen();
	for (const button of document.querySelectorAll("[data-panel-toggle]")) {
		button.setAttribute("aria-expanded", state === undefined ? "false" : "true");
	}
	for (const back of document.querySelectorAll("[data-panel-back]")) {
		back.hidden = paneBehind() === undefined;
	}
	const sheet = panelCovers();
	for (const region of [document.getElementById("sidebar"), panel()?.previousElementSibling]) {
		if (region) {
			// A closed sidebar stays out of reach whatever the panel does.
			region.inert = sheet || region.getAttribute("aria-hidden") === "true";
		}
	}
}

/** What each of the panel's panes lets go of as it is left. */
const LEAVING = { viewer: closeFile, note: closeNote, screen: closeScreen };

/** Shows the panel's overview, its viewer, its note pane or its screen pane, or closes it (`undefined`). */
function showPane(state) {
	if (paneOpen() !== state) {
		LEAVING[paneOpen()]?.();
	}
	if (state === undefined) {
		delete view().dataset.panel;
		setAlone(false);
	} else {
		// Opening, it slides into place; a page that opens with it open, or a pane that takes another's place, does not.
		if (paneOpen() === undefined && panel()) {
			enter(panel());
		}
		view().dataset.panel = state;
	}
	syncPanel();
}

/**
 * Shows `state` as the reader asked, which the tab remembers: only a conversation's panel, which has an overview, since
 * the viewer alone on a note's or a project's page leaves the conversations' as it was.
 */
function setPanel(state) {
	showPane(state);
	if (hasOverview() && state !== undefined && !isAlone() && panelBeside()) {
		remember(PANEL_KEY, "open");
	} else if (hasOverview() && state === undefined) {
		remember(PANEL_KEY, undefined);
	}
}

/** The pane of the panel each of its states shows. */
const PANES = {
	overview: "[data-panel-overview]",
	viewer: "[data-panel-viewer]",
	note: "[data-panel-note]",
	screen: "[data-panel-screen]",
};

/**
 * Moves the focus onto the first button that takes it in the panel's pane: Back is hidden with nothing to go back to,
 * and Share is off until its file is read (app/viewer.js).
 */
function focusPane(options) {
	const pane = panel()?.querySelector(PANES[paneOpen()]);
	pane?.querySelector("button:not([hidden], :disabled)")?.focus(options);
}

/** Moves the focus into the panel when it covers the page. */
function focusPanel() {
	if (panelBeside()) {
		return;
	}
	panelOpener = document.activeElement;
	focusPane();
}

export function closePanel() {
	const inside = panel()?.contains(document.activeElement);
	setPanel(undefined);
	if (inside) {
		const opener = panelOpener?.isConnected ? panelOpener : document.querySelector("[data-panel-toggle]");
		opener?.focus({ preventScroll: true });
	}
	panelOpener = undefined;
}

export function openOverview() {
	setPanel("overview");
	focusPanel();
}

/**
 * Whether what `opener` opens in the viewer or the note pane is opened alone (`isAlone`): yes from the page, no from the
 * overview, and as before from the viewer or the note pane, or when the viewer draws its history again.
 */
function openedAlone(opener) {
	const box = panel();
	if (box?.querySelector("[data-panel-overview]")?.contains(opener)) {
		return false;
	}
	return box?.contains(opener) || !opener?.isConnected ? isAlone() : true;
}

/** Goes back to the overview, the focus on its first button: the button that had it hides with the pane left. */
function backToOverview() {
	setPanel("overview");
	focusPane({ preventScroll: true });
}

/** Leaves the viewer or the note pane: back to the overview, or closed when it opened on a closed panel. */
export function leaveViewer() {
	if (paneBehind() === undefined) {
		closePanel();
	} else if (panel().contains(document.activeElement)) {
		backToOverview();
	} else {
		setPanel("overview");
	}
}

document.addEventListener("click", (event) => {
	const button = event.target.closest?.("[data-panel-toggle], [data-panel-close], [data-panel-back]");
	if (!button) {
		return;
	}
	if (button.hasAttribute("data-panel-back")) {
		backToOverview();
	} else if (button.hasAttribute("data-panel-close") || paneOpen() !== undefined) {
		closePanel();
	} else {
		openOverview();
	}
});

besideQuery.addEventListener("change", syncPanel);

// A view the reader goes from keeps its panel as it is, but for a file or a screen, which would load again: its overview
// takes their place, or nothing.
document.addEventListener("view:leave", () => {
	if (paneOpen() === "viewer" || paneOpen() === "screen") {
		showPane(paneBehind());
	}
	panelOpener = undefined;
});

/** What the server draws at `path`, for a pane to take in. */
const markupAt = (path) =>
	request(path)
		.then(answered)
		.then((response) => response.text());

// --- Files in the panel ----------------------------------------------------------------------------------------
// A text file or a PDF opens in the panel's viewer: a text file with its contents (rendered by the server at
// `data-preview`), a PDF with its pages (`data-pdf`, app/pdf.js). An image, and in the pinned app any other file, opens
// in the image viewer (app/viewer.js). The links live in snapshots the stream replaces, so one listener on the document
// serves them all. A modified click still opens the file the browser's way.
/** The preview being loaded, so a late answer for the previous file changes nothing. */
let previewing;

function closeFile() {
	stopPdf();
	previewing = undefined;
	panel()?.querySelector("[data-viewer-text]")?.replaceChildren();
}

// The history the viewer shows, if it shows one: drawn again once one of its versions is put back. A copy of its link,
// since the page's content that held the link comes back with that answer.
let historyLink;
document.addEventListener("htmx:afterRequest", (event) => {
	if (event.detail.successful && event.detail.elt?.hasAttribute?.("data-history-restore") && historyLink) {
		openPanelViewer(historyLink);
	}
});

function openPanelViewer(link) {
	const box = panel();
	const viewer = box.querySelector("[data-panel-viewer]");
	const name = link.dataset.viewFile ?? "";
	const preview = link.dataset.preview;
	const pdf = link.dataset.pdf !== undefined;
	// A document's history is the server's own markup with buttons that post, which htmx takes in; it has no file.
	const history = link.dataset.history !== undefined;
	setAlone(openedAlone(link));
	historyLink = history ? link.cloneNode(true) : undefined;
	viewer.querySelector("[data-viewer-title]").textContent = name;
	const text = viewer.querySelector("[data-viewer-text]");
	closeFile();
	text.scrollTop = 0;
	const file = offerFile(viewer, link.href, name, !history);
	previewing = preview;
	if (preview) {
		markupAt(preview).then(
			(html) => {
				// The server's own rendering, like a snapshot htmx swaps in.
				if (previewing === preview && history) {
					htmx.swap(text, html, { swapStyle: "innerHTML" });
				} else if (previewing === preview) {
					text.innerHTML = html;
				}
			},
			(error) => {
				console.error("could not load the preview", error);
				if (previewing === preview) {
					text.textContent = text.dataset.failed ?? "";
					fetchFailed(error);
				}
			},
		);
	}
	// A link in the overview hides with it: the focus goes to the viewer's first button rather than to nowhere.
	const fromPanel = box.contains(link);
	setPanel("viewer");
	if (pdf) {
		showPdf(box, text, link.href, file);
	}
	if (fromPanel) {
		focusPane({ preventScroll: true });
	} else {
		focusPanel();
	}
}

document.addEventListener("click", (event) => {
	const link = event.target.closest?.("a[data-view-image], a[data-view-file]");
	if (!link || !plainClick(event)) {
		return;
	}
	const image = link.hasAttribute("data-view-image");
	if (!image && panel() && (link.dataset.preview || link.dataset.pdf !== undefined)) {
		event.preventDefault();
		openPanelViewer(link);
	} else if (openImageViewer(link, image)) {
		event.preventDefault();
	}
});

// --- Notes in the panel --------------------------------------------------------------------------------------
// A link to a note (`/notes/<id>`, as Mamilou writes them in answers and in notes, the panel lists them and the Notes
// page and a project's page show them) opens it in the panel's note pane instead of leaving the page: whichever page
// it is on, with or without the host's name. The pane swaps in the note's region from the server, which follows the
// note over its own stream and answers its own forms. On the Notes page the address follows the open note, so a
// reload, or the address copied, opens it again.
const NOTE_PATH = /^\/notes\/(\d{1,15})$/;
const noteRegion = () => document.getElementById("note-panel");
const notesPage = () => document.getElementById("notes-main")?.dataset.refresh === "/notes/main";

/** The id of the note a link goes to, or `undefined` when it goes anywhere else. */
function noteLinked(link) {
	const url = new URL(link.href, location.href);
	return url.origin === location.origin ? NOTE_PATH.exec(url.pathname)?.[1] : undefined;
}

/**
 * Marks the open note's row on the Notes page, or its card on its project's page, which folds then: their streams send
 * them again unmarked.
 */
export function markOpenNote() {
	const open = paneOpen() === "note" ? noteRegion()?.dataset.noteId : undefined;
	for (const row of document.querySelectorAll("#notes-main [data-note-row]")) {
		row.toggleAttribute("data-open", row.dataset.noteRow === open);
	}
}

/** The Notes page's address follows the note open in the panel, without adding a step to the history. */
function noteAddress(id) {
	if (notesPage()) {
		view().dataset.path = id === undefined ? "/notes" : `/notes/${id}`;
		history.replaceState(history.state, "", view().dataset.path);
	}
}

/** Puts `html` in the place of a note's `region`, whose stream goes with it, and the new one's comes. */
function swapNote(region, html) {
	htmx.swap(region, html, { swapStyle: "outerHTML" });
	syncStreams();
}

/** Has an empty region in the place of the note's: its stream goes with it, and what was on its way for it. */
const clearNote = () => swapNote(noteRegion(), '<div id="note-panel"></div>');

function closeNote() {
	clearNote();
	noteAddress(undefined);
	markOpenNote();
}

function openNote(id, opener) {
	const box = panel();
	const pane = box?.querySelector("[data-panel-note]");
	if (!pane || !noteRegion()) {
		return false;
	}
	setAlone(openedAlone(opener));
	const fromPanel = box.contains(opener);
	if (noteRegion().dataset.noteId !== id) {
		// The note open until now leaves with its stream and its id, as closing it does, so no snapshot of it comes in
		// while the next one loads, and a failed load does not pass for it.
		clearNote();
		// The note comes in the place made for it, in a page the reader left meanwhile too: gone once another was opened.
		const region = noteRegion();
		markupAt(`/notes/${id}/panel`).then(
			(html) => {
				if (region.isConnected) {
					swapNote(region, html);
					markOpenNote();
				}
			},
			(error) => {
				console.error("could not open the note", error);
				if (region.isConnected) {
					const failed = document.createElement("p");
					failed.className = "panel-empty";
					failed.textContent = pane.querySelector("[data-note-scroll]").dataset.failed ?? "";
					region.replaceChildren(failed);
					fetchFailed(error);
				}
			},
		);
	}
	setPanel("note");
	pane.querySelector("[data-note-scroll]").scrollTop = 0;
	noteAddress(id);
	markOpenNote();
	if (fromPanel) {
		focusPane({ preventScroll: true });
	} else {
		focusPanel();
	}
	return true;
}

document.addEventListener("click", (event) => {
	const link = event.target.closest?.("a[href]");
	if (!link || !plainClick(event)) {
		return;
	}
	const id = link.hasAttribute("download") ? undefined : noteLinked(link);
	if (id !== undefined && openNote(id, link)) {
		event.preventDefault();
	}
});

// A note deleted for good from its own pane closes it, but not that of a page the reader went to meanwhile.
document.addEventListener("note-gone", ({ target }) => {
	if (paneOpen() === "note" && panel().contains(target)) {
		closePanel();
	}
});

// --- Links in the installed app ------------------------------------------------------------------------------
// A link in an answer, a note, the person's own message or the panel's sources opens another site in a new tab, so the
// conversation stays.
// Installed on a phone's home screen, a new tab would leave the app for the browser: there the link opens in place
// instead, and iOS shows the other site in a sheet over the app, with Done to come back. Mamilou's own pages always
// open in place (`ui/markdown.ts`).
if (standalone) {
	document.addEventListener(
		"click",
		(event) => {
			const link = event.target.closest?.(
				'.md a[target="_blank"], .bubble-own a[target="_blank"], .side-panel a[target="_blank"]',
			);
			if (link) {
				link.removeAttribute("target");
			}
		},
		true,
	);
}

// --- Screens in the panel ------------------------------------------------------------------------------------
// A screen's chip in an answer opens the screen in the panel's screen pane, laid out afresh (app/screens.js), and read
// again once each turn of the conversation ends, which may have changed its data: a write Mamilou made, say. It reaches
// the frame only when it changed, once the person is out of it. Leaving the pane takes the frame down. A click with a
// modifier follows the chip's link, the app's page.
const screenBox = () => panel()?.querySelector("[data-screen-pane]");

function closeScreen() {
	const box = screenBox();
	if (box) {
		unmountScreen(box);
		delete box.dataset.screenSrc;
		delete box.dataset.screenCall;
		delete box.dataset.screenMessage;
	}
}

function openScreen(chip) {
	const box = screenBox();
	if (!box) {
		return;
	}
	setAlone(openedAlone(chip));
	const title = panel().querySelector("[data-screen-pane-title]");
	if (title) {
		title.textContent = chip.dataset.screenTitle ?? "";
	}
	if (box.dataset.screenSrc === chip.dataset.screenSrc) {
		relayoutScreen(box);
	} else {
		closeScreen();
		box.dataset.screenSrc = chip.dataset.screenSrc;
		box.dataset.screenCall = chip.dataset.screenCall;
		if (chip.dataset.screenMessage) {
			box.dataset.screenMessage = chip.dataset.screenMessage;
		}
		box.dataset.screenTitle = chip.dataset.screenTitle ?? "";
		showLine(box, box.dataset.loading ?? "");
		// Until the screen is drawn, or says it could not be, the line pulses.
		box.firstElementChild?.setAttribute("data-waiting", "");
		mountScreen(box);
	}
	setPanel("screen");
	focusPanel();
}

document.addEventListener("click", (event) => {
	const chip = event.target.closest?.("a[data-screen-open]");
	if (!chip || !panel() || !plainClick(event)) {
		return;
	}
	event.preventDefault();
	openScreen(chip);
});

// An open screen is read again once a turn has ended (app/transcript.js), rather than at each of its steps.
document.addEventListener("run:ended", () => {
	if (paneOpen() === "screen") {
		relayoutScreen(screenBox());
	}
});
