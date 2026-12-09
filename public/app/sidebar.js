// The sidebar: its conversations and projects, their menus and actions, New chat and its shortcut, and the header's
// title. Its Search opens the global search (app/search.js).

import { focusComposer } from "./composer.js";
import { closeDialog, openDialog } from "./dialogs.js";
import { pageSearch } from "./notes.js";
import { closePanel, leaveViewer, openOverview, panel, panelBeside, panelCovers, root } from "./panel.js";
import { openSearch } from "./search.js";
import { stopAnswer } from "./transcript.js";

// --- New chat -----------------------------------------------------------------------------------------------
// The home page is a new chat. Asking for another one from there would reload the draft away, losing whatever is
// typed: keep it and put the caret back in the composer instead.
function newChat(event) {
	if (location.pathname !== "/") {
		location.assign("/");
		return;
	}
	event?.preventDefault();
	focusComposer();
}

for (const link of document.querySelectorAll("[data-new-chat]")) {
	link.addEventListener("click", newChat);
}

// --- Keyboard shortcuts -------------------------------------------------------------------------------------
// Cmd/Ctrl+N is the keyboard's New chat, whichever tab the sidebar shows: Mamilou starts the notes. Some browsers
// reserve it for a new window; when the key event reaches the page, this wins, and it always works in the installed app.
const isMac = /mac|iphone|ipad|ipod/i.test(navigator.userAgentData?.platform ?? navigator.platform ?? "");
for (const hint of document.querySelectorAll("[data-shortcut]")) {
	hint.textContent = isMac ? "⌘N" : "Ctrl+N";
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
// Every row is on the page, but each list shows only its first ones (`data-shown` on its Show more button): the
// conversations by day, after those waiting for an answer and the starred ones, which always show, and each project's fold. Each press of Show more
// shows MORE_STEP more, and the length asked for stays for the tab, so the list keeps it from one page to the next. The
// open conversation always shows, and an archived one never: the search finds it.
const MORE_KEY = "more";
const MORE_STEP = 10;

function readMore() {
	try {
		const asked = JSON.parse(sessionStorage.getItem(MORE_KEY) ?? "{}");
		return asked !== null && typeof asked === "object" ? asked : {};
	} catch {
		// See readOpen: the lengths then last as long as the page.
		return {};
	}
}

const moreAsked = readMore();

/** The rows a list's Show more counts: the conversations by day (`threads`), or one project's (`project-<id>`). */
function moreRows(list) {
	if (list === "threads") {
		return [...document.querySelectorAll("#threads li[data-thread]:not([data-project])")];
	}
	const fold = document.getElementById(`project-fold-${list.slice("project-".length)}`);
	return fold ? [...fold.querySelectorAll("li[data-project-chat]")] : [];
}

/** How many rows a list shows: its first ones, or as many as the reader asked for. */
const moreLimit = (button) => Math.max(Number(button.dataset.shown) || 0, Number(moreAsked[button.dataset.more]) || 0);

/** Shows each list's first rows, and its Show more while some are left. */
function applyMore() {
	for (const button of document.querySelectorAll("#threads [data-more]")) {
		const list = button.dataset.more;
		const row = button.closest("[data-more-row]");
		const limit = moreLimit(button);
		let counted = 0;
		let left = false;
		for (const item of moreRows(list)) {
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
	const before = new Set(moreRows(list).filter((item) => !item.hidden));
	moreAsked[list] = moreLimit(button) + MORE_STEP;
	try {
		sessionStorage.setItem(MORE_KEY, JSON.stringify(moreAsked));
	} catch {
		// See readMore.
	}
	syncThreadList();
	// The focus goes to the first row it showed, where the reader goes on, rather than staying on a button that may hide.
	moreRows(list)
		.find((item) => !item.hidden && !before.has(item))
		?.querySelector("a")
		?.focus();
});

/**
 * Shows each list's first rows (`applyMore`), and hides a day's group left with nothing to show: the projects' stays,
 * offering New project while there is none.
 */
export function syncThreadList() {
	applyMore();
	for (const group of document.querySelectorAll("#threads .thread-group")) {
		const empty = group.querySelector("li[data-thread]:not([hidden])") === null;
		group.hidden = empty && !group.classList.contains("project-group");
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

// A touch screen shows no menu button on the rows: pressing and holding a row opens its menu, as in a native app: a
// thread's, or a project's, by its name. Moving the finger, to scroll the list, cancels the press. Android raises its
// own link menu for a long press, as a contextmenu event, which opens ours instead; iOS raises none (the CSS turns its
// callout off), so a timer does. The release then neither follows the link nor closes the menu. With a mouse, a right
// click on a row opens its menu too, in place of the browser's.
const LONG_PRESS_MS = 500;
const rowMenu = (link) => link.closest("li")?.querySelector(":scope > .thread-menu");
/** The sidebar's link a press is on, when its row has a menu: a project's conversations and New have none. */
function rowLink(target) {
	const link = target.closest?.("#threads a");
	return link && rowMenu(link) ? link : null;
}
let press;
let pressed = false;

function cancelPress() {
	clearTimeout(press?.timer);
	press = undefined;
}

function openRowMenu(link) {
	cancelPress();
	pressed = true;
	navigator.vibrate?.(10);
	rowMenu(link)?.open?.();
}

document.addEventListener("pointerdown", (event) => {
	pressed = false;
	const link = rowLink(event.target);
	if (link && matchMedia("(hover: none)").matches) {
		press = { x: event.clientX, y: event.clientY, timer: setTimeout(() => openRowMenu(link), LONG_PRESS_MS) };
	}
});
document.addEventListener("pointermove", (event) => {
	if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) {
		cancelPress();
	}
});
document.addEventListener("pointerup", cancelPress);
document.addEventListener("pointercancel", cancelPress);
document.addEventListener("contextmenu", (event) => {
	const link = rowLink(event.target);
	if (link) {
		event.preventDefault();
		if (!pressed) {
			openRowMenu(link);
		}
	}
});
document.addEventListener(
	"click",
	(event) => {
		// On a phone the menu is a sheet over the row, and the release lands on it, or on the row they share.
		if (pressed && event.target.closest?.("#threads li")) {
			event.preventDefault();
			event.stopPropagation();
		}
		pressed = false;
	},
	true,
);

const renameDialog = document.getElementById("rename-dialog");
const renameForm = document.getElementById("rename-form");
const deleteDialog = document.getElementById("delete-dialog");

document.addEventListener("click", (event) => {
	const rename = event.target.closest?.("[data-rename]");
	if (rename && renameDialog && renameForm) {
		renameForm.dataset.action = rename.dataset.rename;
		renameForm.elements.title.value = rename.dataset.title ?? "";
		openDialog(renameDialog);
		renameForm.elements.title.select();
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

// A project's Delete, from its page's menu or its row's: the dialog asks whether its note stays, and posts the answer.
// From its own page the answer is to go home; elsewhere it is the sidebar's list.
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
// is in already cannot be picked. New project, from there or from the sidebar's Projects group, posts the project's
// name and summary, and the conversation whose menu opened it, which goes into the new project. The server answers
// with the page to go to; a name another note has is refused, and the dialog says why.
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
// The dialog closes once its request succeeds: a new project answers with HX-Redirect, which htmx leaves without
// `successful`, so its status says. A refusal (409: a project gone since the page loaded, a name taken) says why in
// the dialog; no answer, or a server error, gets the toast every request gets.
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
	if (event.detail.successful ?? (status >= 200 && status < 300)) {
		closeDialog(projectDialog);
	} else if (error && status >= 400 && status < 500) {
		error.dataset.firstText ??= error.textContent;
		error.textContent = event.detail.xhr?.responseText ?? "";
		error.hidden = false;
	}
});

// --- Sidebar ------------------------------------------------------------------------------------------------
// Basecoat owns the sidebar: its JS exposes open(), close() and toggle() on the .sidebar element.
const sidebar = document.getElementById("sidebar");
const sidebarToggles = document.querySelectorAll("[data-sidebar-toggle]");
export const syncSidebarToggles = () => {
	const expanded = sidebar?.getAttribute("aria-hidden") === "false";
	for (const button of sidebarToggles) {
		button.setAttribute("aria-expanded", expanded ? "true" : "false");
	}
};

// Opening a thread loads a new page, whose list would start back at its top: keep it where the reader left it for
// the tab's session, and bring the open thread into view only when it is out of sight.
const SIDEBAR_SCROLL_KEY = "sidebar-scroll";
const threadPane = () => sidebar?.querySelector(":scope > nav > section");

addEventListener("pagehide", () => {
	try {
		sessionStorage.setItem(SIDEBAR_SCROLL_KEY, String(threadPane()?.scrollTop ?? 0));
	} catch {
		// See readOpen.
	}
});

export function restoreSidebarScroll() {
	const pane = threadPane();
	if (!pane) {
		return;
	}
	try {
		pane.scrollTop = Number(sessionStorage.getItem(SIDEBAR_SCROLL_KEY)) || 0;
	} catch {
		// See readOpen.
	}
	document.querySelector('#threads [aria-current="page"]')?.scrollIntoView({ block: "nearest" });
}

for (const button of sidebarToggles) {
	button.addEventListener("click", () => {
		sidebar?.toggle?.();
		syncSidebarToggles();
	});
}

const isWide = () => matchMedia("(min-width: 48rem)").matches;
export const isTyping = (el) =>
	el instanceof HTMLElement && (el.isContentEditable || /^(?:INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

// Escape closes what is in front first: a dialog or a menu (each handles it itself), then the panel's viewer, back to
// where the reader was, the panel when it covers the page, and the sidebar over the page on a phone. Then it stops a
// running answer, and only then closes the panel beside the transcript, then collapses the sidebar. It listens in the
// capture phase, to see a menu still open before Basecoat closes it.
document.addEventListener(
	"keydown",
	(event) => {
		if (event.key !== "Escape" || event.isComposing) {
			return;
		}
		if (document.querySelector("dialog[open], .dropdown-menu > [aria-expanded='true']")) {
			return;
		}
		// Escape in a search box with text clears it, natively; in a note being edited it leaves what is typed alone.
		if (event.target === pageSearch() && event.target.value !== "") {
			return;
		}
		if (isTyping(event.target) && event.target.closest("#panel")) {
			return;
		}
		const shown = panel() ? root.dataset.panel : undefined;
		if (shown === "viewer" || shown === "note" || (shown !== undefined && !panelBeside())) {
			event.preventDefault();
			if (shown === "viewer" || shown === "note") {
				leaveViewer();
			} else {
				closePanel();
			}
			return;
		}
		const open = sidebar?.getAttribute("aria-hidden") === "false";
		if (open && !isWide()) {
			sidebar.close?.();
			syncSidebarToggles();
		} else if (document.body.dataset.busy === "true") {
			event.preventDefault();
			stopAnswer();
		} else if (shown !== undefined) {
			closePanel();
		} else if (open) {
			sidebar.close?.();
			syncSidebarToggles();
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

if (sidebar) {
	new MutationObserver(syncSidebarToggles).observe(sidebar, { attributes: true, attributeFilter: ["aria-hidden"] });
}

// On a phone, where the sidebar slides over the page, a swipe to the right opens it and one to the left closes it, as
// in a native app; where the panel is a sheet over the page, a swipe to the left opens it and one to the right leaves
// it, as Escape does: a file or a note goes back to the overview when the reader came from it, and the panel closes
// otherwise. A page with a parent (`data-back` on the root: an app's page, the Apps page's) goes back to it instead of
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
	if (panelCovers()) {
		if (direction === "right" && root.dataset.panel === "overview") {
			closePanel();
		} else if (direction === "right") {
			leaveViewer();
		}
		return;
	}
	const open = sidebar?.getAttribute("aria-hidden") === "false";
	const back = root.dataset.back;
	if (direction === "right" && back && (isWide() || !open)) {
		goBack(back);
		return;
	}
	if (isWide()) {
		// The sidebar stays beside the page; only the panel can still come over it.
	} else if (direction === "right" && !open) {
		sidebar?.open?.();
		return;
	} else if (open) {
		if (direction === "left") {
			sidebar?.close?.();
		}
		return;
	}
	if (direction === "left" && root.dataset.panel === undefined && panel()?.querySelector("[data-panel-overview]")) {
		openOverview();
	}
}

// Going back, the page slides a little to the right as it fades (`data-leaving`, the CSS), then the parent loads; without
// motion it loads at once. A page the browser keeps and shows again on its own back comes back as it was.
const LEAVE_MS = 150;
const motion = matchMedia("(prefers-reduced-motion: no-preference)");

function goBack(path) {
	if (root.dataset.leaving !== undefined) {
		return;
	}
	if (!motion.matches) {
		location.assign(path);
		return;
	}
	root.dataset.leaving = "";
	setTimeout(() => location.assign(path), LEAVE_MS);
}

window.addEventListener("pageshow", () => {
	delete root.dataset.leaving;
});
