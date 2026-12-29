// The sidebar: its conversations and projects, their menus and actions, New chat and its shortcut, and the header's
// title. Its Search opens the global search (app/search.js).

import { APPLE_KEYS, motion, plainClick, recall, remember } from "./browser.js";
import { focusComposer } from "./composer.js";
import { closeDialog, openDialog, openMenus, openOnLongPress } from "./dialogs.js";
import { refused, succeeded } from "./forms.js";
import { pageSearch } from "./notes.js";
import {
	closePanel,
	leaveViewer,
	openOverview,
	openPanel,
	panel,
	panelBeside,
	panelCovers,
	paneOpen,
} from "./panel.js";
import { openSearch } from "./search.js";
import { stopAnswer } from "./transcript.js";
import { view } from "./view.js";

// --- New chat -----------------------------------------------------------------------------------------------
// The home page is a new chat. Asking for another one from there keeps what is typed, and puts the caret back in the
// composer.
function newChat() {
	if (location.pathname === "/") {
		focusComposer();
	} else {
		location.assign("/");
	}
}

document.addEventListener("click", (event) => {
	if (event.target.closest?.("[data-new-chat]") && plainClick(event)) {
		event.preventDefault();
		newChat();
	}
});

// --- Keyboard shortcuts -------------------------------------------------------------------------------------
// Cmd/Ctrl+N is the keyboard's New chat, whichever page is open. Some browsers reserve it for a new window; when the
// key event reaches the page, this wins, and it always works in the installed app.
for (const hint of document.querySelectorAll("[data-shortcut]")) {
	hint.textContent = APPLE_KEYS ? "⌘N" : "Ctrl+N";
}

document.addEventListener("keydown", (event) => {
	if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) {
		return;
	}
	if (event.key.toLowerCase() !== "n") {
		return;
	}
	event.preventDefault();
	newChat();
});

// --- Title ---------------------------------------------------------------------------------------------------
// The header and the browser tab name the open conversation. A title stored while the page is open reaches the
// header as an SSE snapshot; the tab follows the same text.
export function syncTitle() {
	const title = document.querySelector("#thread-title [data-document-title]")?.dataset.documentTitle;
	if (title) {
		document.title = title;
	}
}

// --- Show more ----------------------------------------------------------------------------------------------
// Every row is on the page, but the conversations by day show only their first ones (`data-shown` on the Show more
// button), after those waiting for an answer and the starred ones, which always show. Each press of Show more shows
// MORE_STEP more, and the length asked for stays for the tab, so the list keeps it from one page to the next. The
// open conversation always shows, and an archived one never: the search finds it.
const MORE_KEY = "more";
const MORE_STEP = 10;

/** How many rows the reader asked for, by list. */
const moreAsked = { ...recall(MORE_KEY) };

/** The rows Show more counts: the conversations by day, not the projects' rows. */
const moreRows = () => [...document.querySelectorAll("#threads li[data-thread]")];

/** How many rows the list shows: its first ones, or as many as the reader asked for. */
const moreLimit = (button) => Math.max(Number(button.dataset.shown) || 0, Number(moreAsked[button.dataset.more]) || 0);

/** Shows the list's first rows, and its Show more while some are left. */
function applyMore() {
	for (const button of document.querySelectorAll("#threads [data-more]")) {
		const row = button.closest("[data-more-row]");
		const limit = moreLimit(button);
		let counted = 0;
		let left = false;
		for (const item of moreRows()) {
			if (item.hasAttribute("data-archived")) {
				item.hidden = true;
			} else if (item.hasAttribute("data-starred") || item.hasAttribute("data-waiting")) {
				item.hidden = false;
			} else {
				counted += 1;
				item.hidden = counted > limit && item.querySelector('[aria-current="page"]') === null;
				left ||= item.hidden;
			}
		}
		row.hidden = !left;
	}
}

document.addEventListener("click", (event) => {
	const button = event.target.closest?.("#threads [data-more]");
	if (!button) {
		return;
	}
	const list = button.dataset.more;
	const before = new Set(moreRows().filter((item) => !item.hidden));
	moreAsked[list] = moreLimit(button) + MORE_STEP;
	remember(MORE_KEY, moreAsked);
	syncThreadList();
	// The focus goes to the first row it showed, where the reader goes on, rather than staying on a button that may hide.
	moreRows()
		.find((item) => !item.hidden && !before.has(item))
		?.querySelector("a")
		?.focus();
});

// The server draws the list the same for every page, and the page stays as its view changes: which row is of what it
// shows is the page's to say. The open conversation's, an open project's, or that of the page the open one belongs to
// (the Notes of a note), is lit; the project of the open conversation, or of the one being started, has its name marked
// only.
const DRAFT_IN = /^(\/projects\/\d+)\/new$/;

function markOpenRow() {
	const path = location.pathname;
	const row = document.querySelector(`#threads li[data-thread] > a[href="${path}"]`)?.parentElement;
	const project = row?.dataset.project ? `/projects/${row.dataset.project}` : DRAFT_IN.exec(path)?.[1];
	for (const link of document.querySelectorAll("#threads a[href]")) {
		const href = link.getAttribute("href");
		if (href === path) {
			link.setAttribute("aria-current", "page");
		} else if (href === project) {
			link.setAttribute("aria-current", "true");
		} else {
			link.removeAttribute("aria-current");
		}
	}
	for (const link of document.querySelectorAll(".sidebar-pages a[href]")) {
		const href = link.getAttribute("href");
		if (path === href || path.startsWith(`${href}/`)) {
			link.setAttribute("aria-current", "page");
		} else {
			link.removeAttribute("aria-current");
		}
	}
	const fold = document.querySelector("#projects-fold > summary");
	if (path === "/projects") {
		fold?.setAttribute("data-active", "true");
	} else {
		fold?.removeAttribute("data-active");
	}
}

/** After the server drew the list: marks the open row, then shows as many rows as the reader asked for. */
export function syncThreads() {
	markOpenRow();
	syncThreadList();
}

/** Shows the list's first rows (`applyMore`), and hides a day's group left with nothing to show. */
function syncThreadList() {
	applyMore();
	for (const group of document.querySelectorAll("#threads .thread-group")) {
		group.hidden = group.querySelector("li[data-thread]:not([hidden])") === null;
	}
}

// --- Thread actions -----------------------------------------------------------------------------------------
// Each thread has a Basecoat dropdown. A row's menu near the bottom of the list opens upwards, so the list does not
// have to scroll to show it. Star and archive are htmx buttons; rename and delete open their dialog first, which
// posts like them and puts the list it gets back into #threads.
document.addEventListener("basecoat:popover", (event) => {
	const menu = event.detail?.source;
	if (!menu?.classList?.contains("thread-menu")) {
		return;
	}
	const popover = menu.querySelector(":scope > [data-popover]");
	const list = menu.closest("section");
	if (!popover || !list) {
		return;
	}
	const room = list.getBoundingClientRect().bottom - menu.getBoundingClientRect().bottom;
	popover.dataset.side = room < popover.offsetHeight + 16 ? "top" : "bottom";
});

// A touch screen shows no menu button on the rows: pressing and holding a row opens its menu (app/dialogs.js), a
// thread's, or a project's, by its name. With a mouse, a right click on a row opens its menu too, in place of the
// browser's.
openOnLongPress(
	"#threads [data-hold]",
	(link) => {
		const menu = link.closest("li")?.querySelector(":scope > .thread-menu");
		if (menu?.open) {
			menu.open();
			return menu;
		}
		return undefined;
	},
	{ rightClick: true },
);

const renameDialog = document.getElementById("rename-dialog");
const renameForm = document.getElementById("rename-form");
const deleteDialog = document.getElementById("delete-dialog");

document.addEventListener("click", (event) => {
	const rename = event.target.closest?.("[data-rename]");
	if (rename && renameDialog && renameForm) {
		renameForm.dataset.action = rename.dataset.rename;
		const { title } = renameForm.elements;
		title.value = rename.dataset.title ?? "";
		// As the server would have sent it: opening the dialog is not writing in it (`changed`, app/forms.js).
		title.defaultValue = title.value;
		openDialog(renameDialog);
		title.select();
		return;
	}
	const remove = event.target.closest?.("[data-delete]");
	if (remove && deleteDialog) {
		deleteDialog.dataset.action = remove.dataset.delete;
		const name = deleteDialog.querySelector("[data-delete-name]");
		if (name) {
			name.textContent = remove.dataset.title ?? "";
		}
		// The notes the thread changed stay as they are: the dialog names them when there are any.
		const keeps = deleteDialog.querySelector("[data-delete-keeps]");
		if (keeps) {
			keeps.textContent = remove.dataset.keeps ?? "";
			keeps.hidden = !remove.dataset.keeps;
		}
		openDialog(deleteDialog);
	}
});

renameForm?.addEventListener("submit", (event) => {
	event.preventDefault();
	const title = renameForm.elements.title.value.trim();
	const action = renameForm.dataset.action;
	if (title === "" || !action) {
		return;
	}
	htmx.ajax("POST", action, { target: "#threads", swap: "innerHTML", values: { title } });
	closeDialog(renameDialog);
});

// A project's Delete, from its page's menu, its row's or its tile's on the Projects page: the dialog asks whether its
// note stays, and posts the answer. From its own page the answer is to go home; elsewhere it is the sidebar's list,
// and the Projects page's stream sends its content again.
const projectDeleteDialog = document.getElementById("project-delete-dialog");
const projectDeleteForm = document.getElementById("project-delete-form");
document.addEventListener("click", (event) => {
	const remove = event.target.closest?.("[data-project-delete]");
	if (!remove || !projectDeleteDialog || !projectDeleteForm) {
		return;
	}
	projectDeleteForm.dataset.project = remove.dataset.projectDelete;
	projectDeleteForm.reset();
	projectDeleteDialog.querySelector("[data-project-delete-name]").textContent = remove.dataset.title ?? "";
	openDialog(projectDeleteDialog);
});
projectDeleteForm?.addEventListener("submit", (event) => {
	event.preventDefault();
	const project = projectDeleteForm.dataset.project;
	if (project) {
		htmx.ajax("POST", `/projects/${project}/delete`, {
			target: "#threads",
			swap: "innerHTML",
			values: { note: projectDeleteForm.elements.note.value },
		});
	}
	closeDialog(projectDeleteDialog);
});

deleteDialog?.querySelector("[data-delete-confirm]")?.addEventListener("click", () => {
	const action = deleteDialog.dataset.action;
	// Deleting the open thread answers with HX-Redirect, which htmx follows to the next thread or a new chat.
	if (action) {
		htmx.ajax("POST", action, { target: "#threads", swap: "innerHTML" });
	}
	closeDialog(deleteDialog);
});

// --- Projects -----------------------------------------------------------------------------------------------
// The project dialog has two modes. Add to a project, from a thread's menu, picks one in its combobox (Basecoat's) and
// posts it like the menu's other actions, putting the list it gets back into #threads; the project the conversation
// is in already cannot be picked. New project, from there or the Projects page, posts the project's name and summary,
// and the conversation whose menu opened it, which goes into the new project. The server answers with the page to go
// to; a name another note has is refused, and the dialog says why.
const projectDialog = document.getElementById("project-dialog");
const projectPick = () => document.getElementById("project-pick");

function showProjectMode(mode) {
	for (const part of projectDialog.querySelectorAll("[data-project-mode]")) {
		part.hidden = part.dataset.projectMode !== mode;
	}
	for (const error of projectDialog.querySelectorAll("[data-project-error]")) {
		error.hidden = true;
	}
	const field = mode === "pick" ? "#project-pick-input" : "#project-title-field";
	requestAnimationFrame(() => projectDialog.querySelector(field)?.focus());
}

function openProjectDialog(conversation, current) {
	const create = projectDialog.querySelector("#project-form");
	const pick = projectDialog.querySelector("#project-pick-form");
	create.reset();
	pick.elements.conversation.value = conversation;
	create.elements.conversation.value = conversation;
	projectPick()?.clear?.();
	const options = [...projectDialog.querySelectorAll("#project-pick-listbox [role=option]")];
	for (const option of options) {
		option.setAttribute("aria-disabled", option.dataset.value === current ? "true" : "false");
	}
	// With nothing to pick, the dialog starts on New project.
	const choices = options.filter((option) => option.dataset.value !== current);
	showProjectMode(conversation !== "" && choices.length > 0 ? "pick" : "create");
	openDialog(projectDialog);
}

document.addEventListener("click", (event) => {
	if (!projectDialog) {
		return;
	}
	const pick = event.target.closest?.("[data-project-pick]");
	const create = event.target.closest?.("[data-new-project]");
	if (pick) {
		openProjectDialog(pick.dataset.projectPick, pick.dataset.projectCurrent);
	} else if (create) {
		openProjectDialog(create.dataset.newProject ?? "", undefined);
	} else if (event.target.closest?.("[data-project-create]")) {
		showProjectMode("create");
	}
});
document.getElementById("project-pick-form")?.addEventListener("submit", (event) => {
	event.preventDefault();
	const form = event.target;
	const project = form.elements.project.value;
	if (project === "") {
		form.querySelector("[data-project-error]").hidden = false;
		return;
	}
	pickingProject = `/c/${form.elements.conversation.value}/project`;
	htmx.ajax("POST", pickingProject, { target: "#threads", swap: "innerHTML", values: { project } });
});
projectPick()?.addEventListener("change", () => {
	const error = projectDialog.querySelector("#project-pick-form [data-project-error]");
	error.hidden = true;
	// It says again to pick a project, should the next submit have none.
	error.textContent = error.dataset.firstText ?? error.textContent;
});
// The dialog closes once its request succeeds. A refusal (409: a project gone since the page loaded, a name taken) says
// why in the dialog; no answer, a sign-in that ended or a server error gets the toast every request gets.
let pickingProject;
document.addEventListener("htmx:afterRequest", (event) => {
	const creating = event.detail.elt?.id === "project-form";
	const picking = pickingProject !== undefined && event.detail.pathInfo?.requestPath === pickingProject;
	if (!creating && !picking) {
		return;
	}
	pickingProject = undefined;
	const status = event.detail.xhr?.status ?? 0;
	const error = projectDialog?.querySelector(
		`#${creating ? "project-form" : "project-pick-form"} [data-project-error]`,
	);
	if (succeeded(event)) {
		closeDialog(projectDialog);
	} else if (error && refused(status)) {
		error.dataset.firstText ??= error.textContent;
		error.textContent = event.detail.xhr?.responseText ?? "";
		error.hidden = false;
	}
});

// --- Sidebar ------------------------------------------------------------------------------------------------
// Basecoat owns the sidebar: its JS exposes open(), close() and toggle() on the .sidebar element.
const sidebar = document.getElementById("sidebar");
const syncSidebarToggles = () => {
	const expanded = sidebar.getAttribute("aria-hidden") === "false";
	for (const button of document.querySelectorAll("[data-sidebar-toggle]")) {
		button.setAttribute("aria-expanded", expanded ? "true" : "false");
	}
};

// A page that loads again would have its list back at its top: keep it where the reader left it for the tab's session,
// and bring the open thread into view only when it is out of sight.
const SIDEBAR_SCROLL_KEY = "sidebar-scroll";
const threadPane = () => sidebar.querySelector(":scope > nav > section");

// Noted as it scrolls: asked for as the page goes away, it would have the browser lay the whole page out once more
// before the next one may start.
let sidebarScroll = recall(SIDEBAR_SCROLL_KEY) ?? 0;
threadPane().addEventListener(
	"scroll",
	(event) => {
		sidebarScroll = event.currentTarget.scrollTop;
	},
	{ passive: true },
);
addEventListener("pagehide", () => remember(SIDEBAR_SCROLL_KEY, sidebarScroll));

export function restoreSidebarScroll() {
	threadPane().scrollTop = sidebarScroll;
}

/** Brings the row of what the page shows into view in the list. */
export function showOpenRow() {
	document.querySelector('#threads [aria-current="page"]')?.scrollIntoView({ block: "nearest" });
}

document.addEventListener("click", (event) => {
	if (event.target.closest?.("[data-sidebar-toggle]")) {
		sidebar.toggle?.();
		syncSidebarToggles();
	}
});

const isWide = () => matchMedia("(min-width: 48rem)").matches;
export const isTyping = (el) =>
	el instanceof HTMLElement && (el.isContentEditable || /^(?:INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

function closeSidebar() {
	sidebar.close?.();
	syncSidebarToggles();
}

/**
 * Whether Escape is another's: an open dialog or menu, which closes itself; the page's search with words in it, which
 * the browser empties; a note being edited, whose words it leaves alone; a message's editor, which closes itself
 * (app/messages.js).
 */
const escapeTaken = (target) =>
	document.querySelector("dialog[open]") !== null ||
	openMenus().length > 0 ||
	(target === pageSearch() && target.value !== "") ||
	(isTyping(target) && target.closest("#panel, form[data-edit]") !== null);

// Escape closes what is in front first: the panel's viewer, back to where the reader was, the panel when it covers the
// page, and the sidebar over the page on a phone. Then it stops a running answer, and only then closes the panel beside
// the transcript, then collapses the sidebar. It listens in the capture phase, to see a menu still open before Basecoat
// closes it.
document.addEventListener(
	"keydown",
	(event) => {
		if (event.key !== "Escape" || event.isComposing || escapeTaken(event.target)) {
			return;
		}
		const shown = panel() ? paneOpen() : undefined;
		const open = sidebar.getAttribute("aria-hidden") === "false";
		if (shown === "viewer" || shown === "note") {
			event.preventDefault();
			leaveViewer();
		} else if (shown !== undefined && !panelBeside()) {
			event.preventDefault();
			closePanel();
		} else if (open && !isWide()) {
			closeSidebar();
		} else if (view().dataset.busy === "true") {
			event.preventDefault();
			stopAnswer();
		} else if (shown !== undefined) {
			closePanel();
		} else if (open) {
			closeSidebar();
		}
	},
	true,
);

// "/" goes to the page's search from anywhere but a text field: the Notes or Documents page's own, which filters what
// it lists, and the global search elsewhere.
document.addEventListener("keydown", (event) => {
	if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) {
		return;
	}
	if (isTyping(event.target) || document.querySelector("dialog[open]") || panelCovers()) {
		return;
	}
	event.preventDefault();
	const search = pageSearch();
	if (search) {
		search.focus();
		search.select();
	} else {
		openSearch();
	}
});

new MutationObserver(syncSidebarToggles).observe(sidebar, { attributes: true, attributeFilter: ["aria-hidden"] });

// On a phone, where the sidebar slides over the page, a swipe to the right opens it and one to the left closes it, as
// in a native app; where the panel is a sheet over the page, a swipe to the left opens it and one to the right leaves
// it, as Escape does: a file or a note goes back to the overview when the reader came from it, and the panel closes
// otherwise. A page with a parent (`data-back` on its view: an app's page, the Apps page's) goes back to it instead of
// opening the sidebar, as iOS's own back gesture would: the app installed on a phone has no back button. The swipe must
// be mostly sideways, and not start in a text field, where a sideways drag moves the caret, in something that scrolls
// sideways itself, such as a code block or a table, or on a page zoomed in, which a drag pans. A screen's frame keeps
// its touches: the swipe starts beside it, or on an app's page on a phone, on the strip over its left edge.
const SWIPE = 40;
let swipeStart;

function scrollsSideways(el) {
	for (let node = el; node instanceof HTMLElement && node !== document.body; node = node.parentElement) {
		if (node.scrollWidth > node.clientWidth + 1 && /^(?:auto|scroll)$/.test(getComputedStyle(node).overflowX)) {
			return true;
		}
	}
	return false;
}

document.addEventListener(
	"touchstart",
	(event) => {
		const touch = event.touches.length === 1 ? event.touches[0] : undefined;
		const target = event.target;
		const ignored =
			panelBeside() ||
			(window.visualViewport?.scale ?? 1) > 1.01 ||
			isTyping(target) ||
			document.querySelector("dialog[open]") ||
			scrollsSideways(target);
		swipeStart = touch && !ignored ? { x: touch.clientX, y: touch.clientY } : undefined;
	},
	{ passive: true },
);
document.addEventListener(
	"touchmove",
	(event) => {
		const touch = event.touches[0];
		if (!(swipeStart && touch) || event.touches.length > 1) {
			return;
		}
		const dx = touch.clientX - swipeStart.x;
		const dy = touch.clientY - swipeStart.y;
		if (Math.abs(dy) > Math.abs(dx)) {
			// A scroll, once it is clearly one, stays one.
			if (Math.abs(dy) > 10) {
				swipeStart = undefined;
			}
			return;
		}
		if (Math.abs(dx) < SWIPE) {
			return;
		}
		swipeStart = undefined;
		swiped(dx > 0 ? "right" : "left");
	},
	{ passive: true },
);

function swiped(direction) {
	if (direction === "right") {
		swipedRight();
	} else {
		swipedLeft();
	}
}

/** Whether the sidebar is over the page, as it opens on a narrow screen: on a wide one it stays beside it. */
export const sidebarCovers = () => !isWide() && sidebar.getAttribute("aria-hidden") === "false";

/** Goes from the panel's file or note back to the overview it was opened from, else closes the panel. */
function leavePane() {
	if (paneOpen() === "overview") {
		closePanel();
	} else {
		leaveViewer();
	}
}

/** Leaves what is over the page, else goes back to the parent page, else opens the sidebar. */
function swipedRight() {
	const { back } = view().dataset;
	if (panelCovers()) {
		leavePane();
	} else if (sidebarCovers()) {
		// It came from this side.
	} else if (back) {
		goBack(back);
	} else if (!isWide()) {
		sidebar.open?.();
	}
}

/** Closes the sidebar over the page, else opens the panel's overview, which comes from that side. */
function swipedLeft() {
	if (panelCovers()) {
		return;
	}
	if (sidebarCovers()) {
		sidebar.close?.();
	} else if (paneOpen() === undefined && panel()?.querySelector("[data-panel-overview]")) {
		openOverview();
	}
}

// Android's Back, its button or a swipe from the screen's edge, closes what is in front before it leaves the page, as in
// any app. The browser sees to that for a dialog; for a menu, the panel as a sheet and the sidebar over the page, the
// page says that something is there (`CloseWatcher`).
let watcher;

function watchBack() {
	if (openMenus().length === 0 && !panelCovers() && !sidebarCovers()) {
		watcher?.destroy();
		watcher = undefined;
	} else if (watcher === undefined && window.CloseWatcher) {
		watcher = new window.CloseWatcher();
		watcher.onclose = () => {
			watcher = undefined;
			const [menu] = openMenus();
			if (menu) {
				menu.close(false);
			} else if (panelCovers()) {
				leavePane();
			} else {
				closeSidebar();
			}
			// Something may still be there: the sidebar under its menu, the overview after its file.
			watchBack();
		};
	}
}
new MutationObserver(watchBack).observe(document.body, {
	subtree: true,
	attributes: true,
	attributeFilter: ["aria-hidden", "data-panel"],
});
// The browser takes Escape for Back, but that key has its own order (above).
document.addEventListener(
	"keydown",
	({ key }) => {
		if (key === "Escape") {
			watcher?.destroy();
			watcher = undefined;
			setTimeout(watchBack);
		}
	},
	true,
);

/**
 * Has what is around the view follow the one that took the place: the sidebar's buttons, the panel, which covers the
 * page or no longer does, and what Back closes.
 */
export function syncAround() {
	syncSidebarToggles();
	openPanel();
	watchBack();
}

// Going back, the page slides a little to the right as it fades (`data-leaving`, the CSS), then gives way to its parent;
// without motion it does at once. Kept, by this page or by the browser, it comes back as it was.
const LEAVE_MS = 150;

function goBack(path) {
	const { dataset } = view();
	if (dataset.leaving !== undefined) {
		return;
	}
	if (!motion.matches) {
		location.assign(path);
		return;
	}
	dataset.leaving = "";
	setTimeout(() => location.assign(path), LEAVE_MS);
}

window.addEventListener("pageshow", () => {
	delete view().dataset.leaving;
});

// The sidebar over the page closes as the reader goes to another, however they do: a link in it closes it by itself. It
// stays when they go nowhere themselves: they deleted from it what the page showed, whose answer opens another.
document.addEventListener("view:leave", ({ target: left }) => {
	delete left.dataset.leaving;
	if (sidebarCovers() && left.dataset.deleted === undefined) {
		closeSidebar();
	}
});
