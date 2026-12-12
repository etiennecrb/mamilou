// Loaded before first paint: the server writes the stored preference to <html data-theme>, and "system"
// follows the OS. This is the one place that turns the preference into the `dark` class: app/settings.js sets data-theme
// when the reader picks another one, then calls `syncThemeClass()`.
(() => {
	const query = matchMedia("(prefers-color-scheme: dark)");
	const apply = () => {
		const mode = document.documentElement.dataset.theme ?? "system";
		document.documentElement.classList.toggle("dark", mode === "dark" || (mode === "system" && query.matches));
	};
	apply();
	query.addEventListener("change", apply);
	window.syncThemeClass = apply;
})();

// The panel beside a conversation stays open from one page to the next in this tab, on a screen wide enough to show it
// beside the transcript: app/panel.js keeps the key, and this opens it before the first paint, so the transcript does not
// jump. A narrower screen shows it as a sheet over the page, which always starts closed, and so do the pages whose
// panel is only a viewer (a note's, a project's).
(() => {
	try {
		const conversation = location.pathname.startsWith("/c/");
		if (conversation && sessionStorage.getItem("panel") === "open" && matchMedia("(min-width: 64rem)").matches) {
			document.documentElement.dataset.panel = "overview";
		}
	} catch {
		// Storage can be off; the panel then starts closed.
	}
})();

// The sidebar's folds the reader opened in this tab (app/transcript.js's OPEN_KEY) open as the parser reaches them,
// before the first paint. The server draws Projects and a project's fold open only on their own pages and
// conversations, and app/transcript.js reopens them only once the page has run its modules: opening a conversation
// would show the projects folded for a moment, then push the list down. The other details wait for app/transcript.js.
(() => {
	let pending;
	try {
		pending = new Set(
			JSON.parse(sessionStorage.getItem("open") ?? "[]").filter(
				(id) => typeof id === "string" && (id === "projects-fold" || id.startsWith("project-fold-")),
			),
		);
	} catch {
		// Storage can be off, or hold garbage: the folds then start as the server draws them.
		return;
	}
	if (pending.size === 0) {
		return;
	}
	const observer = new MutationObserver(() => {
		for (const id of pending) {
			const fold = document.getElementById(id);
			if (fold instanceof HTMLDetailsElement) {
				fold.open = true;
				pending.delete(id);
			}
		}
		// A fold no longer on the page (an archived project's) is not waited for past the sidebar, so a long transcript
		// is parsed unobserved; a page without a sidebar stops at the end of its parse.
		if (pending.size === 0 || document.getElementById("sidebar")?.nextElementSibling) {
			observer.disconnect();
		}
	});
	observer.observe(document.documentElement, { childList: true, subtree: true });
	addEventListener("DOMContentLoaded", () => observer.disconnect());
})();
