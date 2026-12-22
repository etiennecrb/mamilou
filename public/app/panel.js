// The panel beside a page: its overview, the viewer of images, text files and PDFs, the carousels, the note pane,
// and links in the app installed on a phone.

import { answered, fetchFailed, requestFailed } from "./connection.js";
import { closeDialog, openDialog } from "./dialogs.js";
import { mountScreen, relayoutScreen, showLine, unmountScreen } from "./screens.js";
import { enter } from "./transcript.js";

// --- Image viewer and panel --------------------------------------------------------------------------------
// An image in the transcript or the panel opens in the image viewer, over the whole screen. A text file, a PDF or a
// note opens in the panel's viewer instead, beside the conversation on a wide screen and as a sheet over it on a narrow
// one: a text file or a note with its contents (rendered by the server at `data-preview`), a PDF with its pages
// (`data-pdf`, drawn below). In the app pinned to an iPhone's home screen any other file opens in the image viewer by
// its name: there the page has no back button, and iOS keeps the page's own links, downloads included, inside it.
// Pinned, a file goes to the share sheet instead, which iOS opens only right after a tap: the file is fetched as the
// viewer opens, and its button turns on once it is ready. The links live in snapshots the stream replaces, so one
// listener on the document serves them all. A modified click still opens the file the browser's way.
export const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const canShareFiles = (() => {
	try {
		return navigator.canShare?.({ files: [new File([""], "a.txt", { type: "text/plain" })] }) === true;
	} catch {
		return false;
	}
})();
const shareFiles = standalone && canShareFiles;
const imageViewer = () => document.getElementById("image-viewer");
export const panel = () => document.getElementById("panel");
// The preview being loaded, so a late answer for the previous file changes nothing.
let previewing;

// A PDF's pages are drawn by PDF.js, loaded the first time a PDF opens, from the addresses the viewer carries. Each
// page is a canvas as wide as the viewer, shaped like the first page until it is drawn; only the pages in or near
// sight hold their pixels, so a long file never runs a phone out of canvas memory. A page is a picture: its text
// cannot be selected and its links do not open, and the download gives the file itself.
const PDF_MAX_PIXELS = 5_000_000;
let pdfjs;
// The PDF in the viewer: its loading task, document, pages and the observer that draws them.
let pdfShown;

function loadPdfjs(viewer) {
	if (!pdfjs) {
		pdfjs = import(viewer.dataset.pdfjs).then((library) => {
			library.GlobalWorkerOptions.workerSrc = viewer.dataset.pdfjsWorker;
			return library;
		});
		// Tried again the next time, after a lost connection say.
		pdfjs.catch(() => {
			pdfjs = undefined;
		});
	}
	return pdfjs;
}

/** A page not drawn, or no longer: a canvas of a few pixels in the page's shape, which the CSS stretches. */
function blankPage(page) {
	page.canvas.width = 100;
	page.canvas.height = Math.round(100 * page.ratio);
	page.drawn = false;
}

function drawPage(shown, page) {
	page.near = true;
	if (page.drawn || page.drawing || page.failed) {
		return;
	}
	page.drawing = shown.doc
		.getPage(page.number)
		.then((pdfPage) => {
			if (pdfShown !== shown || !page.near) {
				return;
			}
			const base = pdfPage.getViewport({ scale: 1 });
			page.ratio = base.height / base.width;
			const wanted = (page.canvas.clientWidth * window.devicePixelRatio) / base.width;
			const scale = Math.min(wanted, Math.sqrt(PDF_MAX_PIXELS / (base.width * base.height)));
			const viewport = pdfPage.getViewport({ scale });
			page.canvas.width = Math.floor(viewport.width);
			page.canvas.height = Math.floor(viewport.height);
			page.render = pdfPage.render({ canvas: page.canvas, viewport });
			return page.render.promise.then(() => {
				page.drawn = true;
			});
		})
		.catch((error) => {
			// Only a drawing cancelled by scrolling away is tried again: a damaged page would fail every time.
			if (error?.name !== "RenderingCancelledException") {
				page.failed = true;
				if (pdfShown === shown) {
					console.error("could not draw a PDF page", error);
				}
			}
		})
		.finally(() => {
			page.drawing = undefined;
			page.render = undefined;
			// Scrolled away and back while the page was being cancelled.
			if (pdfShown === shown && page.near && !page.drawn && !page.failed) {
				drawPage(shown, page);
			}
		});
}

function releasePage(page) {
	page.near = false;
	page.render?.cancel();
	if (page.drawn || page.render) {
		blankPage(page);
	}
}

/** Closes the PDF in the viewer, if any: its pages give their memory back at once, and its worker stops. */
function stopPdf() {
	const shown = pdfShown;
	if (!shown) {
		return;
	}
	pdfShown = undefined;
	shown.observer?.disconnect();
	for (const page of shown.pages) {
		page.render?.cancel();
		page.canvas.width = 0;
		page.canvas.height = 0;
	}
	shown.task?.destroy();
}

/**
 * Draws the PDF at `url` into `box`, from the bytes the share sheet already fetched when there are any (`file`, a
 * promise of a File), so the pinned app does not download it twice. A file with a password, or one PDF.js cannot read,
 * gets a line saying so instead.
 */
async function showPdf(viewer, box, url, file) {
	const shown = { pages: [] };
	pdfShown = shown;
	try {
		const library = await loadPdfjs(viewer);
		// Should the share sheet's fetch fail, PDF.js fetches the file itself.
		const source = file
			? await file.then(
					async (fetched) => ({ data: new Uint8Array(await fetched.arrayBuffer()) }),
					() => ({ url }),
				)
			: { url };
		if (pdfShown !== shown) {
			return;
		}
		const files = viewer.dataset.pdfjsFiles;
		shown.task = library.getDocument({
			...source,
			wasmUrl: `${files}wasm/`,
			iccUrl: `${files}iccs/`,
			standardFontDataUrl: `${files}standard_fonts/`,
			cMapUrl: `${files}cmaps/`,
		});
		shown.doc = await shown.task.promise;
		const first = await shown.doc.getPage(1);
		if (pdfShown !== shown) {
			return;
		}
		const { width, height } = first.getViewport({ scale: 1 });
		const count = shown.doc.numPages;
		const label = box.dataset.page ?? "";
		const sheets = document.createElement("div");
		sheets.className = "file-preview-pdf";
		const pages = new Map();
		for (let number = 1; number <= count; number++) {
			const canvas = document.createElement("canvas");
			canvas.setAttribute("role", "img");
			canvas.setAttribute("aria-label", label.replace("{page}", String(number)).replace("{count}", String(count)));
			const page = { number, canvas, ratio: height / width };
			blankPage(page);
			shown.pages.push(page);
			pages.set(canvas, page);
			sheets.append(canvas);
		}
		box.replaceChildren(sheets);
		// A screen above and below the one in sight, so a page is drawn before it scrolls in.
		shown.observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					const page = pages.get(entry.target);
					if (entry.isIntersecting) {
						drawPage(shown, page);
					} else {
						releasePage(page);
					}
				}
			},
			{ root: box, rootMargin: "100% 0px" },
		);
		for (const page of shown.pages) {
			shown.observer.observe(page.canvas);
		}
	} catch (error) {
		if (pdfShown !== shown) {
			return;
		}
		const locked = error?.name === "PasswordException";
		if (!locked) {
			console.error("could not show the PDF", error);
			// PDF.js says the status of an answer that was not the file; a PDF it cannot read has none.
			if (error?.status !== undefined) {
				requestFailed(error.status);
			}
		}
		stopPdf();
		box.textContent = (locked ? box.dataset.locked : box.dataset.failed) ?? "";
	}
}

/**
 * Points a viewer's download button at the file, or, in the pinned app, its share button, which turns on once the
 * file is fetched; `file` on the share button is that fetch, a promise of a File, which is also returned. Something
 * that is not a file to download (`downloadable` false) hides both.
 */
function offerFile(box, url, name, downloadable = true) {
	const download = box.querySelector("[data-viewer-download]");
	const share = box.querySelector("[data-viewer-share]");
	download.href = url;
	download.download = name;
	download.setAttribute(
		"aria-label",
		(download.dataset.label ?? "").replace("{name}", () => name),
	);
	download.hidden = !downloadable || shareFiles;
	share.hidden = !downloadable || !shareFiles;
	share.disabled = true;
	share.file = undefined;
	if (!downloadable || !shareFiles) {
		return undefined;
	}
	const current = fetch(url)
		.then(answered)
		.then((response) => response.blob())
		.then((blob) => new File([blob], name, { type: blob.type }));
	share.file = current;
	current.then(
		() => {
			if (share.file === current) {
				share.disabled = false;
			}
		},
		(error) => {
			console.error("could not fetch the file to share", error);
			fetchFailed(error);
		},
	);
	return current;
}

// The pictures of the gallery the viewer was opened from, and which of them it shows: a picture on its own has none.
let viewerGallery = [];
let viewerIndex = 0;

/** Shows `link`'s picture, or file, in the viewer: its caption or name, its credit, and its place in its gallery. */
function showInViewer(link, image) {
	const viewer = imageViewer();
	const name = (image ? link.dataset.viewImage : link.dataset.viewFile) ?? "";
	const title = (image && link.dataset.caption) || name;
	const picture = viewer.querySelector("[data-viewer-image]");
	picture.hidden = !image;
	picture.src = image ? link.href : "";
	picture.alt = title;
	viewer.querySelector("[data-viewer-name]").textContent = image ? title : "";
	viewer.querySelector("[data-viewer-file]").hidden = image;
	viewer.querySelector("[data-viewer-file-name]").textContent = name;
	const credit = viewer.querySelector("[data-viewer-credit]");
	credit.textContent = (image && link.dataset.credit) || "";
	credit.hidden = credit.textContent === "";
	const count = viewer.querySelector("[data-viewer-count]");
	const browsing = viewerGallery.length > 1;
	count.hidden = !browsing;
	count.textContent = browsing
		? (count.dataset.label ?? "")
				.replace("{index}", String(viewerIndex + 1))
				.replace("{count}", String(viewerGallery.length))
		: "";
	for (const button of viewer.querySelectorAll("[data-viewer-step]")) {
		const target = viewerIndex + Number(button.dataset.viewerStep);
		button.hidden = !browsing || target < 0 || target >= viewerGallery.length;
	}
	offerFile(viewer, link.href, name);
	viewer.setAttribute("aria-label", title);
}

function openImageViewer(link, image) {
	// A picture of a gallery opens with the others in reach, those its grid sums up as "+N" included.
	const gallery = image ? link.closest(".gallery") : null;
	viewerGallery = gallery ? [...gallery.querySelectorAll("a[data-view-image]")] : [];
	viewerIndex = Math.max(0, viewerGallery.indexOf(link));
	showInViewer(link, image);
	openDialog(imageViewer());
}

/** Goes `by` pictures further in the viewer's gallery, and nowhere past its first or last. */
function stepViewer(by) {
	const next = viewerGallery[viewerIndex + by];
	if (next) {
		viewerIndex += by;
		showInViewer(next, true);
	}
}

// A tap anywhere but on the picture, the bar or the arrows closes the image viewer, as the system's own viewers do.
imageViewer()?.addEventListener("click", (event) => {
	const step = event.target.closest?.("[data-viewer-step]");
	if (step) {
		stepViewer(Number(step.dataset.viewerStep));
	} else if (!event.target.closest?.(".image-viewer-bar, [data-viewer-image], [data-viewer-file]")) {
		closeDialog(imageViewer());
	}
});
imageViewer()?.addEventListener("keydown", (event) => {
	if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
		event.preventDefault();
		stepViewer(event.key === "ArrowRight" ? 1 : -1);
	}
});
// A swipe across goes to the next or the previous picture; one finger only, so a pinch still zooms.
let viewerTouch;
imageViewer()?.addEventListener(
	"touchstart",
	(event) => {
		viewerTouch = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : undefined;
	},
	{ passive: true },
);
imageViewer()?.addEventListener("touchend", (event) => {
	const end = event.changedTouches[0];
	if (!viewerTouch || !end || event.touches.length > 0) {
		return;
	}
	const across = end.clientX - viewerTouch.x;
	const down = end.clientY - viewerTouch.y;
	viewerTouch = undefined;
	if (Math.abs(across) > 50 && Math.abs(across) > Math.abs(down)) {
		stepViewer(across < 0 ? 1 : -1);
	}
});
// A closed viewer stops loading its image, and forgets its gallery.
imageViewer()?.addEventListener("close", () => {
	imageViewer().querySelector("[data-viewer-image]").src = "";
	viewerGallery = [];
});

// --- Carousels -------------------------------------------------------------------------------------------------
// Where the conversation is narrow, a gallery is a carousel the reader swipes (styles/app.css): its dots follow the
// picture in view. Scroll events do not bubble, so one listener catches them on the way down, for every gallery a
// snapshot brings in later too.
document.addEventListener(
	"scroll",
	(event) => {
		const gallery = event.target instanceof Element ? event.target : null;
		if (!gallery?.classList.contains("gallery")) {
			return;
		}
		const shown = Math.round(gallery.scrollLeft / Math.max(1, gallery.clientWidth));
		const dots = gallery.parentElement?.querySelector(".gallery-dots")?.children ?? [];
		for (const [index, dot] of [...dots].entries()) {
			dot.toggleAttribute("data-active", index === shown);
		}
	},
	{ capture: true, passive: true },
);

// The panel: closed, its overview, the viewer or the note pane, as the page's root says (`data-panel`), which the CSS
// reads. On a wide screen it sits beside the transcript and stays open from one page to the next in this tab
// (theme.js reopens it before the first paint); on a narrower one it is a sheet over the page, which keeps the rest
// out of reach (`inert`) while it is open, and always starts closed.
const PANEL_KEY = "panel";
export const root = document.documentElement;
const besideQuery = matchMedia("(min-width: 64rem)");
export const panelBeside = () => besideQuery.matches;
// Whether the panel is a sheet over the page, open.
export const panelCovers = () => root.dataset.panel !== undefined && panel() !== null && !panelBeside();
// Whether the viewer or the note pane was opened from anywhere but the overview: it then has no Back, and leaving it
// closes the panel rather than showing the overview.
let viewerOnly = false;
// What had the focus before the panel took it, to give it back.
let panelOpener;
// Whether the panel has an overview to go back to: a conversation's does; the Notes, Documents and a project's page's
// panel has only the viewer and the note pane, even when the page opens with one of them, as /notes/<id> does.
const hasOverview = () => panel()?.querySelector("[data-panel-overview]") != null;

export function syncPanel() {
	const state = root.dataset.panel;
	for (const button of document.querySelectorAll("[data-panel-toggle]")) {
		button.setAttribute("aria-expanded", state === undefined ? "false" : "true");
	}
	for (const back of document.querySelectorAll("[data-panel-back]")) {
		back.hidden = viewerOnly || !hasOverview();
	}
	const sheet = panelCovers();
	for (const region of [document.getElementById("sidebar"), panel()?.previousElementSibling]) {
		if (region) {
			// A closed sidebar stays out of reach whatever the panel does.
			region.inert = sheet || region.getAttribute("aria-hidden") === "true";
		}
	}
}

/** Shows the panel's overview, its viewer or its note pane, or closes it (`undefined`). */
function setPanel(state) {
	if (root.dataset.panel === "viewer" && state !== "viewer") {
		stopPdf();
		previewing = undefined;
		panel()?.querySelector("[data-viewer-text]")?.replaceChildren();
	}
	if (root.dataset.panel === "note" && state !== "note") {
		closeNote();
	}
	if (root.dataset.panel === "screen" && state !== "screen") {
		closeScreen();
	}
	if (state === undefined) {
		delete root.dataset.panel;
		viewerOnly = false;
	} else {
		// Opening, it slides into place; a page that opens with it open, or a pane that takes another's place, does not.
		if (root.dataset.panel === undefined && panel()) {
			enter(panel());
		}
		root.dataset.panel = state;
	}
	// Only a conversation's panel, which has an overview, is remembered: the viewer alone on a note's or a project's page
	// leaves the conversations' as it was.
	const remembered = panel()?.querySelector("[data-panel-overview]") !== null;
	try {
		if (remembered && state !== undefined && !viewerOnly && panelBeside()) {
			sessionStorage.setItem(PANEL_KEY, "open");
		} else if (remembered && state === undefined) {
			sessionStorage.removeItem(PANEL_KEY);
		}
	} catch {
		// See readOpen.
	}
	syncPanel();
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
	const pane = panel()?.querySelector(PANES[root.dataset.panel]);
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
 * Whether what `opener` opens in the viewer or the note pane is opened alone (`viewerOnly`): yes from the page, no from
 * the overview, and as before from the viewer or the note pane, or when the viewer draws its history again.
 */
function openedAlone(opener) {
	const box = panel();
	if (box?.querySelector("[data-panel-overview]")?.contains(opener)) {
		return false;
	}
	return box?.contains(opener) || !opener?.isConnected ? viewerOnly : true;
}

/** Goes back to the overview, the focus on its first button: the button that had it hides with the pane left. */
function backToOverview() {
	setPanel("overview");
	focusPane({ preventScroll: true });
}

/** Leaves the viewer or the note pane: back to the overview, or closed when it opened on a closed panel. */
export function leaveViewer() {
	if (viewerOnly || !hasOverview()) {
		closePanel();
	} else if (panel().contains(document.activeElement)) {
		backToOverview();
	} else {
		setPanel("overview");
	}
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
	viewerOnly = openedAlone(link);
	historyLink = history ? link.cloneNode(true) : undefined;
	viewer.querySelector("[data-viewer-title]").textContent = name;
	const text = viewer.querySelector("[data-viewer-text]");
	stopPdf();
	text.replaceChildren();
	text.scrollTop = 0;
	const file = offerFile(viewer, link.href, name, !history);
	previewing = preview;
	if (preview) {
		fetch(preview)
			.then(answered)
			.then((response) => response.text())
			.then(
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
	if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
		return;
	}
	const image = link.hasAttribute("data-view-image");
	if (!image && panel() && (link.dataset.preview || link.dataset.pdf !== undefined)) {
		event.preventDefault();
		openPanelViewer(link);
		return;
	}
	// Outside the pinned app, a file with no preview downloads the browser's way.
	if ((image || shareFiles) && imageViewer()) {
		event.preventDefault();
		openImageViewer(link, image);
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
// The note last asked for: a slower answer for an earlier one is not swapped in over it.
let noteWanted;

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
	const open = root.dataset.panel === "note" ? noteRegion()?.dataset.noteId : undefined;
	for (const row of document.querySelectorAll("#notes-main [data-note-row]")) {
		row.toggleAttribute("data-open", row.dataset.noteRow === open);
	}
}

/** The Notes page's address follows the note open in the panel, without adding a step to the history. */
function noteAddress(id) {
	if (notesPage()) {
		history.replaceState(history.state, "", id === undefined ? "/notes" : `/notes/${id}`);
	}
}

/** Closes the note's region, and its stream with it: htmx's swap cleans the old one up. */
function closeNote() {
	noteWanted = undefined;
	if (noteRegion()?.dataset.noteId !== undefined) {
		htmx.swap(noteRegion(), '<div id="note-panel"></div>', { swapStyle: "outerHTML" });
	}
	noteAddress(undefined);
	markOpenNote();
}

function openNote(id, opener) {
	const box = panel();
	const pane = box?.querySelector("[data-panel-note]");
	if (!pane || !noteRegion()) {
		return false;
	}
	viewerOnly = openedAlone(opener);
	const fromPanel = box.contains(opener);
	if (noteRegion().dataset.noteId !== id) {
		noteWanted = id;
		// The note open until now leaves with its stream and its id, as closing it does, so no snapshot of it comes in
		// while the next one loads, and a failed load does not pass for it.
		htmx.swap(noteRegion(), '<div id="note-panel"></div>', { swapStyle: "outerHTML" });
		fetch(`/notes/${id}/panel`)
			.then(answered)
			.then((response) => response.text())
			.then(
				(html) => {
					if (noteWanted === id) {
						htmx.swap(noteRegion(), html, { swapStyle: "outerHTML" });
						markOpenNote();
					}
				},
				(error) => {
					console.error("could not open the note", error);
					if (noteWanted === id) {
						const failed = document.createElement("p");
						failed.className = "panel-empty";
						failed.textContent = pane.querySelector("[data-note-scroll]").dataset.failed ?? "";
						noteRegion()?.replaceChildren(failed);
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
	if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
		return;
	}
	const id = link.hasAttribute("download") ? undefined : noteLinked(link);
	if (id !== undefined && openNote(id, link)) {
		event.preventDefault();
	}
});

// A note deleted for good from its own pane closes it.
document.addEventListener("note-gone", () => {
	if (root.dataset.panel === "note") {
		closePanel();
	}
});

document.addEventListener("click", (event) => {
	const button = event.target.closest?.("[data-panel-toggle], [data-panel-close], [data-panel-back]");
	if (!button) {
		return;
	}
	if (button.hasAttribute("data-panel-back")) {
		backToOverview();
	} else if (button.hasAttribute("data-panel-close") || root.dataset.panel !== undefined) {
		closePanel();
	} else {
		openOverview();
	}
});

document.addEventListener("click", async (event) => {
	const share = event.target.closest?.("[data-viewer-share]");
	if (!share) {
		return;
	}
	try {
		const file = await share.file;
		if (file) {
			await navigator.share({ files: [file] });
		}
	} catch (error) {
		// Closing the share sheet without picking anything is not an error.
		if (error?.name !== "AbortError") {
			console.error("share failed", error);
		}
	}
});

besideQuery.addEventListener("change", syncPanel);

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
	viewerOnly = openedAlone(chip);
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
	if (!chip || !panel() || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
		return;
	}
	event.preventDefault();
	openScreen(chip);
});

// A turn ended (the page's `data-busy`, which the live part sets, is no longer "true"): an open screen is read again,
// once per turn rather than at each of its steps.
let turnRunning = document.body.dataset.busy === "true";
new MutationObserver(() => {
	const running = document.body.dataset.busy === "true";
	const ended = turnRunning && !running;
	turnRunning = running;
	const box = screenBox();
	if (ended && box && root.dataset.panel === "screen") {
		relayoutScreen(box);
	}
}).observe(document.body, { attributes: true, attributeFilter: ["data-busy"] });
