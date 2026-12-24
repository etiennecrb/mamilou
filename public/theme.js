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

// What the reader left open in this tab opens as the parser reaches it, before the first paint, where the page's modules
// would do it a moment later and move what is around it. The panel beside a conversation (app/panel.js keeps the key), on
// a screen wide enough to show it beside the transcript: a narrower one shows it as a sheet over the page, which always
// starts closed, and so do the pages whose panel is only a viewer (a note's, a project's). And the sidebar's Projects
// fold (app/transcript.js's OPEN_KEY), which the server draws open only on a project's page and its conversations.
(() => {
	const recall = (key) => {
		try {
			return JSON.parse(sessionStorage.getItem(key) ?? "null");
		} catch {
			// Storage can be off, or hold garbage: all then starts as the server draws it.
			return null;
		}
	};
	const ids = recall("open");
	const folded = !(Array.isArray(ids) && ids.includes("projects-fold"));
	const beside = location.pathname.startsWith("/c/") && matchMedia("(min-width: 64rem)").matches;
	const closed = !(beside && recall("panel") === "open");
	if (folded && closed) {
		return;
	}
	const observer = new MutationObserver(() => {
		const fold = document.getElementById("projects-fold");
		if (!folded && fold instanceof HTMLDetailsElement) {
			fold.open = true;
		}
		// The view comes after the sidebar, and its transcript, long as it may be, is parsed unobserved.
		const view = document.getElementById("view");
		if (view) {
			if (!closed) {
				view.dataset.panel = "overview";
			}
			observer.disconnect();
		}
	});
	observer.observe(document.documentElement, { childList: true, subtree: true });
	addEventListener("DOMContentLoaded", () => observer.disconnect());
})();
