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
