// The little client-side glue the server-rendered page needs. Everything else is htmx and HTML.
//
// The page loads this module, from a folder whose path carries the build's version, so every relative import
// carries it too. Each module holds one area and runs its own setup as it loads, after those it imports; this one
// starts the page once it is parsed.
import "./focus.js";
import "./morph.js";
import "./dialogs.js";
import "./composer.js";
import "./composer-menus.js";
import "./viewport.js";
import "./dictation.js";
import "./transcript.js";
import "./messages.js";
import "./cards.js";
import "./panel.js";
import "./viewer.js";
import "./screens.js";
import "./apps.js";
import "./notes.js";
import "./library.js";
import "./sidebar.js";
import "./connection.js";
import "./toast.js";
import "./navigate.js";
import "./settings.js";
import "./notifications.js";
import "./search.js";
import "./usage.js";
import "./speech.js";
import { mouse } from "./browser.js";
import { composer, focusComposer, openComposer, pruneDrafts, syncEmpty } from "./composer.js";
import { syncOnline } from "./connection.js";
import { say, syncStreams } from "./live.js";
import { applyPageFilter } from "./notes.js";
import { syncReading } from "./notifications.js";
import { syncTheme } from "./settings.js";
import { restoreSidebarScroll, showOpenRow, sidebarCovers, syncAround, syncThreads, syncTitle } from "./sidebar.js";
import { announce, openPlace, reopenDetails } from "./transcript.js";
import { watchClips } from "./usage.js";
import { view } from "./view.js";

/**
 * Puts the focus where the reader goes on, in the view that opens after the one it comes `from`. The caret is in the
 * composer on every page that has one, a new chat or a thread reopened to continue it; but on a phone, whose keyboard
 * would come up over what the reader came to read, only in a new chat, or if it was there already. Elsewhere the page's
 * title has it, which tells a screen reader where it is. Under the sidebar left open over it, nothing in the view does.
 */
function focusView(from) {
	if (sidebarCovers()) {
		return;
	}
	const shown = view();
	const text = composer()?.elements.text;
	const writes = shown.dataset.empty === "true" || document.activeElement === text;
	if (text && (from === undefined || mouse.matches || writes)) {
		focusComposer();
		if (from !== undefined) {
			announce(document.title);
		}
	} else if (from !== undefined && document.querySelector("dialog[open]") === null) {
		const title = shown.querySelector(".page-title") ?? document.getElementById("thread-title");
		title.tabIndex = -1;
		title.focus({ preventScroll: true });
	}
}

// A view as it opens, the one the page loaded with or another's (app/navigate.js): the composer's draft and caret, what
// the stream keeps up to date, the sidebar and the panel as they were, and the transcript at its place.
document.addEventListener("view:open", ({ detail: { from } }) => {
	syncTitle();
	syncThreads();
	openComposer(from);
	syncEmpty();
	reopenDetails();
	applyPageFilter();
	syncAround();
	// From here on, where things are is asked: after all that changes them, so that the browser lays the page out once.
	openPlace();
	showOpenRow();
	focusView(from);
	watchClips();
	syncReading();
	syncStreams();
});

document.addEventListener("DOMContentLoaded", () => {
	syncTheme();
	pruneDrafts();
	syncOnline();
	restoreSidebarScroll();
	say("view:open", view(), { detail: {} });
});
