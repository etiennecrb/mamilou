// The little client-side glue the server-rendered page needs. Everything else is htmx and HTML.
//
// The page loads this module, from a folder whose path carries the build's version, so every relative import
// carries it too. Each module holds one area and runs its own setup as it loads, after those it imports; this one
// starts the page once it is parsed.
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
import "./settings.js";
import "./notifications.js";
import "./search.js";
import "./usage.js";
import "./speech.js";
import { focusComposer, freshRequestId, pruneDrafts, restoreDraft, syncEmpty } from "./composer.js";
import { syncOnline } from "./connection.js";
import { syncStreams } from "./live.js";
import { applyPageFilter } from "./notes.js";
import { markOpenNote, syncPanel } from "./panel.js";
import { applyTheme } from "./settings.js";
import { restoreSidebarScroll, syncSidebarToggles, syncThreads } from "./sidebar.js";
import { openAtEnd, reopenDetails, syncBusy } from "./transcript.js";

// The page as it opens: its theme, the composer's draft and caret, what the stream keeps up to date, the sidebar
// and the panel as they were, and the transcript at its end.
document.addEventListener("DOMContentLoaded", () => {
	applyTheme(document.documentElement.dataset.theme ?? "system");
	freshRequestId();
	pruneDrafts();
	restoreDraft();
	// Put the caret in the composer on every page: a new chat, or a thread reopened to continue it. preventScroll
	// keeps the transcript where the reader left it.
	focusComposer();
	syncBusy();
	syncOnline();
	syncEmpty();
	reopenDetails();
	syncThreads();
	applyPageFilter();
	markOpenNote();
	restoreSidebarScroll();
	syncSidebarToggles();
	syncPanel();
	openAtEnd();
	syncStreams();
});
