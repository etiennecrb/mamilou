// The service worker. It does two things. When a page cannot be loaded at all, because the device is offline or the
// app does not answer, or a proxy does in its place, it shows the offline page instead of the browser's error or the
// proxy's. And it shows the notifications the app sends (src/agent/push.ts), and opens their conversation on a tap.
// Everything else goes to the network as if it were not there. Pages are live snapshots of the conversations, so a
// cached copy would be stale; the stream, sends, uploads and downloads are never intercepted.
//
// The page registers it as /sw.js?v=<asset version>, so every build installs a new worker, which caches the offline
// page again with the files it loads. Those are versioned URLs, whose content never changes, so the worker answers
// them from its cache first: the offline page needs them when there is no network.

const VERSION = new URL(location.href).searchParams.get("v") ?? "";
const CACHE = `offline-${VERSION}`;
const OFFLINE_PAGE = "/offline";
// What a proxy answers when the app does not: the page's own list (public/app/connection.js), but for no answer at all.
const UNANSWERED = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530]);

/** Caches the offline page as the preference cookies render it now, with every file it loads. */
async function cacheOfflinePage() {
	// A redirect is Cloudflare Access asking for a sign-in: fail, and keep the page cached before, if any.
	const response = await fetch(OFFLINE_PAGE, { cache: "no-store", redirect: "error" });
	if (!response.ok) {
		throw new Error(`the offline page answered ${response.status}`);
	}
	const html = await response.clone().text();
	// Once each: `addAll` refuses a list with the same request twice, and the icon is both the favicon and the mark.
	const files = new Set(Array.from(html.matchAll(/(?:href|src)="(\/[^"]+)"/g), (match) => match[1]));
	const cache = await caches.open(CACHE);
	await cache.addAll([...files]);
	await cache.put(OFFLINE_PAGE, response);
}

/** Caches the offline page again when a page shows another language or theme than the cached copy. */
async function followPreferences(preferences) {
	const cached = await caches.match(OFFLINE_PAGE, { cacheName: CACHE });
	if (cached?.headers.get("App-Preferences") !== preferences) {
		await cacheOfflinePage();
	}
}

/**
 * A page from the network, or the offline page when the app gives none: the network fails, or a proxy says so. Any other
 * response goes through, an error of the app's own, a proxy's refusal or a sign-in it asks for.
 */
async function navigate(event) {
	const response = await Promise.resolve(event.preloadResponse)
		.then((preloaded) => preloaded ?? fetch(event.request))
		.catch(() => Response.error());
	if (response.type !== "error" && !UNANSWERED.has(response.status)) {
		return response;
	}
	return (await caches.match(OFFLINE_PAGE, { cacheName: CACHE })) ?? response;
}

self.addEventListener("install", (event) => {
	// It only adds a fallback, so the new worker can take over the open pages at once.
	event.waitUntil(cacheOfflinePage().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
	event.waitUntil(
		(async () => {
			// The page's request starts while the worker boots, so it adds no delay to loading a page.
			await self.registration.navigationPreload?.enable();
			for (const name of await caches.keys()) {
				if (name.startsWith("offline-") && name !== CACHE) {
					await caches.delete(name);
				}
			}
			await self.clients.claim();
		})(),
	);
});

self.addEventListener("message", (event) => {
	if (event.data?.type === "preferences" && typeof event.data.preferences === "string") {
		event.waitUntil(followPreferences(event.data.preferences));
	}
});

self.addEventListener("fetch", (event) => {
	const { request } = event;
	if (request.mode === "navigate") {
		event.respondWith(navigate(event));
		return;
	}
	const url = new URL(request.url);
	if (request.method === "GET" && url.origin === location.origin && url.searchParams.has("v")) {
		event.respondWith(caches.match(request, { cacheName: CACHE }).then((cached) => cached ?? fetch(request)));
	}
});

// A notification comes in the declarative format, which Safari shows by itself, with no push event or one that offers
// it (`event.notification`) for this worker to leave be. Chrome hands it here, and this shows the same notification.
// What does not read as one still shows, under the app's address: a push that shows nothing would count against the app.
self.addEventListener("push", (event) => {
	if (event.notification) {
		return;
	}
	let message;
	try {
		message = event.data?.json();
	} catch {
		message = undefined;
	}
	const shown = message?.notification ?? {};
	event.waitUntil(
		self.registration.showNotification(shown.title || self.location.hostname, {
			body: shown.body ?? "",
			tag: shown.tag,
			lang: shown.lang,
			dir: shown.dir,
			icon: `/icon-192.png?v=${VERSION}`,
			// Android's status bar draws this one as a mask, in its own colour.
			badge: `/icon-badge.png?v=${VERSION}`,
			data: { navigate: shown.navigate },
		}),
	);
});

/** How long an open page has to say that it goes where it is sent. */
const ANSWER_MS = 1000;

/**
 * Has the page open in `client` go to `url` by itself, as by a link of its own (app/connection.js): it stays, with what
 * its reader was writing or listening to. Whether it says that it does: one that another build served may not.
 */
const goes = (client, url) =>
	new Promise((resolve) => {
		const { port1, port2 } = new MessageChannel();
		port1.onmessage = () => resolve(true);
		setTimeout(resolve, ANSWER_MS, false);
		client.postMessage({ type: "go", url }, [port2]);
	});

/**
 * Brings the app to `url`: the window its reader was in last, which goes there, or a new one. Where a window is, only its
 * page can say: `client.url` is where it was loaded, and a page stays as its reader goes from one to another.
 */
async function openPage(url) {
	const [open] = await self.clients.matchAll({ type: "window" });
	if (open === undefined) {
		return self.clients.openWindow(url);
	}
	const focused = await open.focus();
	return (await goes(focused, url)) || focused.navigate(url).catch(() => self.clients.openWindow(url));
}

// A tap opens the notification's conversation, only ever a page of the app's own, and the app when it names none.
self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const wanted = event.notification.navigate ?? event.notification.data?.navigate ?? "/";
	const url = URL.canParse(wanted, location.origin) ? new URL(wanted, location.origin) : undefined;
	event.waitUntil(openPage(url?.origin === location.origin ? url.href : `${location.origin}/`));
});
