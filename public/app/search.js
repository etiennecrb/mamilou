// The global search: Ctrl K or ⌘K opens it from anywhere, as the sidebar's Search does (and "/", app/sidebar.js). The
// input asks the server for results as it changes (htmx, `/search`) and keeps the focus: the arrows mark a result, Enter
// opens it, a click too, and Escape closes the dialog. It remembers nothing: each opening starts empty, on the latest
// conversations and the actions.

import { plainClick } from "./browser.js";
import { closeDialog, openDialog } from "./dialogs.js";

const dialog = document.getElementById("search-dialog");
const input = document.getElementById("search-input");
const list = document.getElementById("search-results");

// The key the sidebar's Search names: the platform's own.
const isApple = /mac|iphone|ipad|ipod/i.test(navigator.userAgentData?.platform ?? navigator.platform ?? "");
for (const hint of document.querySelectorAll("[data-search-shortcut]")) {
	hint.textContent = isApple ? "⌘ K" : "Ctrl K";
}

const options = () => [...(list?.querySelectorAll('[role="option"]') ?? [])];
const marked = () => list?.querySelector('[role="option"][aria-selected="true"]') ?? null;

/** Marks `option`, or none, as the one Enter opens, and keeps it in view. */
function mark(option) {
	for (const each of options()) {
		each.setAttribute("aria-selected", each === option ? "true" : "false");
	}
	if (option) {
		input.setAttribute("aria-activedescendant", option.id);
		option.scrollIntoView({ block: "nearest" });
	} else {
		input.removeAttribute("aria-activedescendant");
	}
}

/** What the server keeps of a query (`QUERY_MAX` in src/agent/search.ts). */
const QUERY_MAX = 100;

/** Whether the list shows what the input holds now, rather than what it held before the last keystroke. */
function current() {
	const shown = list?.querySelector("[data-query]")?.dataset.query;
	return shown !== undefined && shown === input.value.trim().slice(0, QUERY_MAX);
}

/** Opens a result: its page, or what it does here. */
function run(option) {
	const action = option.dataset.searchAction;
	closeDialog(dialog);
	if (action === undefined) {
		location.assign(option.getAttribute("href"));
	} else if (action === "settings") {
		const settings = document.getElementById("settings-dialog");
		if (settings) {
			openDialog(settings);
		}
	} else if (action === "theme-light" || action === "theme-dark") {
		// As if picked in Settings (app/settings.js), which keeps it.
		document.querySelector(`#settings-dialog [data-theme-set="${action.slice("theme-".length)}"]`)?.click();
	}
}

export function openSearch() {
	if (!dialog || !input || dialog.open) {
		input?.select();
		return;
	}
	input.value = "";
	list.replaceChildren();
	mark(null);
	openDialog(dialog);
	input.focus();
	htmx.trigger(input, "search-open");
}

// Enter before the results for what was typed arrive opens the first of them once they do.
let openWhenShown = false;

document.addEventListener("click", (event) => {
	if (event.target.closest?.("[data-search-open]")) {
		event.preventDefault();
		openSearch();
		return;
	}
	const option = event.target.closest?.('#search-results [role="option"]');
	if (option && (plainClick(event) || !option.hasAttribute("href"))) {
		event.preventDefault();
		run(option);
	}
});

list?.addEventListener("pointermove", (event) => {
	const option = event.target.closest?.('[role="option"]');
	if (option && option !== marked()) {
		mark(option);
	}
});

input?.addEventListener("input", () => {
	openWhenShown = false;
});

input?.addEventListener("keydown", (event) => {
	if (event.isComposing) {
		return;
	}
	const all = options();
	const at = all.indexOf(marked());
	if (event.key === "ArrowDown" || event.key === "ArrowUp") {
		event.preventDefault();
		if (all.length > 0) {
			const step = event.key === "ArrowDown" ? 1 : -1;
			mark(all[(at + step + all.length) % all.length]);
		}
	} else if (event.key === "Enter") {
		event.preventDefault();
		if (current()) {
			const option = marked() ?? all[0];
			if (option) {
				run(option);
			}
		} else {
			openWhenShown = true;
		}
	}
});

// New results mark their first; Enter pressed while they were on their way opens it.
document.addEventListener("htmx:afterSwap", (event) => {
	if (event.detail.target !== list) {
		return;
	}
	const first = options()[0];
	mark(first ?? null);
	if (openWhenShown && current() && first) {
		openWhenShown = false;
		run(first);
	}
});

dialog?.addEventListener("close", () => {
	openWhenShown = false;
});

// Ctrl K, or ⌘K, from anywhere, the composer included; again while it is open, it selects what is typed.
document.addEventListener("keydown", (event) => {
	if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") {
		return;
	}
	if (document.querySelector("dialog[open]") && !dialog?.open) {
		return;
	}
	event.preventDefault();
	openSearch();
});
