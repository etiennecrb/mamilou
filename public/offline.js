// The offline page's one job: load the page the reader asked for again once the app answers. The device coming back
// online says so, but a server that was down sends no event, so the page also asks every few seconds while in view.
(() => {
	const RETRY_MS = 5000;

	async function retry() {
		try {
			// Any answer will do, a redirect to Cloudflare Access's sign-in included: the app is reachable again.
			await fetch("/healthz", { cache: "no-store", redirect: "manual" });
		} catch {
			return;
		}
		location.reload();
	}

	addEventListener("online", retry);
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible") {
			retry();
		}
	});
	setInterval(() => {
		if (document.visibilityState === "visible") {
			retry();
		}
	}, RETRY_MS);
	// Asked for by hand, the reload goes ahead even if the app still does not answer: this page comes back.
	document.querySelector("[data-retry]")?.addEventListener("click", () => location.reload());
})();
