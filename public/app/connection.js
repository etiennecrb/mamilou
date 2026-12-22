// The connection to Mamilou: the stream's updates, phones that sleep, and what the page says when she cannot be
// reached or the device is offline.
import { syncAsk } from "./cards.js";
import { composer, composing, settlePending, syncEmpty, syncSend } from "./composer.js";
import { unsaved } from "./forms.js";
import { applyPageFilter, editingNotes } from "./notes.js";
import { markOpenNote } from "./panel.js";
import { syncThreadList, syncTitle } from "./sidebar.js";
import { enterNew, followSoon, holdEnd, reopenDetails, syncBusy } from "./transcript.js";

// --- SSE updates --------------------------------------------------------------------------------------------
document.addEventListener("htmx:sseMessage", (event) => {
	reopenDetails();
	enterNew(event.target);
	settlePending(event.target);
	syncAsk();
	syncBusy();
	holdEnd(event.target);
	syncEmpty();
	syncTitle();
	syncThreadList();
	applyPageFilter();
	markOpenNote();
	followSoon();
});

// A thread action answers with the list itself, outside the stream: the draft page has none. On a thread's page the
// stream sends the same list too, before or after the answer; swapping it in again would only close a menu opened in
// the meantime, so whichever arrives second is skipped when it is the list the page already shows.
let shownThreads;
document.addEventListener("htmx:beforeSwap", (event) => {
	if (event.detail.target?.id !== "threads" || !event.detail.shouldSwap) {
		return;
	}
	if (event.detail.serverResponse === shownThreads) {
		event.detail.shouldSwap = false;
	} else {
		shownThreads = event.detail.serverResponse;
	}
});
document.addEventListener("htmx:sseBeforeMessage", (event) => {
	if (event.target.id !== "threads") {
		return;
	}
	if (event.detail.data === shownThreads) {
		event.preventDefault();
	} else {
		shownThreads = event.detail.data;
	}
});
document.addEventListener("htmx:afterSwap", (event) => {
	if (event.detail.target?.id !== "threads") {
		return;
	}
	reopenDetails();
	syncThreadList();
});

// --- Sleeping phones ----------------------------------------------------------------------------------------
// Phones suspend background tabs, and the stream's reconnect backoff can grow long meanwhile. Coming back after
// a while, reload if the stream is down, so the reader never looks at a stale conversation. The SSE extension's
// own events say so: an error that left the connection closed, until a connection opens again. The draft page has
// no stream, so it is never down.
// The page's own stream, on its body; the note pane's has its own, which says nothing of the page's.
export const pageStream = (event) => event.target === document.body;

/** Whether the page shows a conversation, at `/c/<id>`. */
export function onConversationPage() {
	return /^\/c\/\d+$/.test(location.pathname);
}
let streamDown = false;
document.addEventListener("htmx:sseOpen", (event) => {
	if (pageStream(event)) {
		streamDown = false;
	}
});
document.addEventListener("htmx:sseError", (event) => {
	if (pageStream(event)) {
		streamDown = event.detail.source?.readyState === EventSource.CLOSED;
	}
});

/**
 * Whether reloading would lose what the reader is writing: in the composer, a message's editor, a question's or an
 * approval's card, the page's content or the note in the panel, or a dialog.
 */
const wouldLose = () =>
	composing() ||
	editingNotes() ||
	[...document.querySelectorAll("form[data-edit], form[data-ask], dialog[open] form")].some(unsaved);

let hiddenAt = 0;
document.addEventListener("visibilitychange", () => {
	if (document.visibilityState === "hidden") {
		hiddenAt = Date.now();
		return;
	}
	if (hiddenAt && Date.now() - hiddenAt > 30_000 && streamDown && !wouldLose()) {
		location.reload();
	}
});

// --- Unreachable ---------------------------------------------------------------------------------------------
// When Mamilou cannot be reached, a toast says so and stays until she answers again: the device went offline, the
// page's stream stayed down a few seconds, or a request got no answer, or a proxy's in her place (a gateway error,
// Cloudflare's included). A server error of her own gets a toast that goes by itself. 4xx answers are the app's own
// refusals, which the page shows where they belong; the composer says itself that a message could not be sent.
const toaster = () => document.getElementById("toaster");
const UNANSWERED = new Set([0, 502, 503, 504, 520, 521, 522, 523, 524, 530]);
const STREAM_GRACE_MS = 3000;
// Coming back to the foreground, a phone wakes its network while the stream reconnects: what fails meanwhile is the
// wake, not Mamilou. For a while after the page shows again or the device comes back online, nothing says she cannot
// be reached; then the toast shows only if the device is still offline, the stream still down, or a gateway answered
// in her place meanwhile and nothing has answered since. Eight seconds cover the SSE extension's first four tries of a
// closed stream (0.5, 1, 2 and 4 s apart) and a browser's own reconnect, and an offline composer says so meanwhile.
const RESUME_GRACE_MS = 8000;
let unreachableToast;
let streamTimer;
let resumeTimer;
// The page's stream errored and has not opened since: down, or trying again.
let streamFailing = false;
// A gateway answered in Mamilou's place during the resume's wait, and nothing has answered since: unlike a request
// that got no answer while the network woke, that one says she cannot be reached.
let gatewayFailed = false;

/** A toast in the toaster's words for `kind`: offline, unreachable, or failed. */
function showToast(kind) {
	const box = toaster();
	return box?.toast?.({
		category: kind === "failed" ? "error" : "warning",
		title: box.dataset[`${kind}Title`],
		description: box.dataset[`${kind}Detail`],
		duration: kind === "failed" ? undefined : -1,
	});
}

function showUnreachable() {
	if (document.visibilityState === "hidden" || resumeTimer !== undefined) {
		return;
	}
	if (unreachableToast?.isConnected && unreachableToast.getAttribute("aria-hidden") !== "true") {
		return;
	}
	unreachableToast = showToast(navigator.onLine ? "unreachable" : "offline");
}

function hideUnreachable() {
	clearTimeout(streamTimer);
	unreachableToast?.close?.();
	unreachableToast = undefined;
}

function resumed() {
	clearTimeout(resumeTimer);
	resumeTimer = setTimeout(() => {
		resumeTimer = undefined;
		if (!navigator.onLine || streamFailing || gatewayFailed) {
			showUnreachable();
		}
		gatewayFailed = false;
	}, RESUME_GRACE_MS);
}
document.addEventListener("visibilitychange", () => {
	if (document.visibilityState === "visible") {
		resumed();
	}
});
// A page the browser kept (Back) that an answer sent elsewhere still shows its request on its way, which htmx leaves so:
// the draft page's Send spins, the button that added a connector takes no press. It starts again. In the transcript,
// the stream draws those buttons again. A page left while its request is on its way goes on: the answer comes, and what
// was sent would be lost with the page, or sent twice.
const LEFT_WAITING = ".composer.htmx-request, [data-disabled-by-htmx]:not(#entries *)";
/** Whether an answer sent the page elsewhere since it last showed. */
let sentElsewhere = false;
document.addEventListener("htmx:afterRequest", (event) => {
	sentElsewhere ||= event.detail.keepIndicators === true;
});
addEventListener("pageshow", (event) => {
	if (!event.persisted) {
		return;
	}
	if (sentElsewhere && document.querySelector(LEFT_WAITING)) {
		location.reload();
		return;
	}
	sentElsewhere = false;
	resumed();
});

/** A request that failed with `status`, 0 when nothing came back. */
export function requestFailed(status, own = true) {
	if (!navigator.onLine || UNANSWERED.has(status)) {
		gatewayFailed ||= resumeTimer !== undefined && status !== 0;
		showUnreachable();
	} else if (status >= 500 && own) {
		showToast("failed");
	}
}

/** A fetch's answer, or a rejection that keeps its status, so a failure says whether Mamilou answered. */
export function answered(response) {
	if (response.ok) {
		gatewayFailed = false;
	}
	return response.ok
		? response
		: Promise.reject(Object.assign(new Error(`HTTP ${response.status}`), { status: response.status }));
}

/** Says why a fetch failed: one with no status got no answer. */
export const fetchFailed = (error) => requestFailed(error?.status ?? 0);

document.addEventListener("htmx:sendError", () => requestFailed(0));
document.addEventListener("htmx:responseError", (event) => {
	requestFailed(event.detail.xhr?.status ?? 0, event.detail.elt !== composer());
});
document.addEventListener("htmx:afterRequest", (event) => {
	if (event.detail.successful) {
		gatewayFailed = false;
		hideUnreachable();
	}
});
// A stream that reconnects at once, as after a restart or a phone's sleep, says nothing.
document.addEventListener("htmx:sseError", (event) => {
	if (pageStream(event)) {
		streamFailing = true;
		clearTimeout(streamTimer);
		streamTimer = setTimeout(showUnreachable, STREAM_GRACE_MS);
	}
});
document.addEventListener("htmx:sseOpen", (event) => {
	if (pageStream(event)) {
		streamFailing = false;
		gatewayFailed = false;
		clearTimeout(resumeTimer);
		resumeTimer = undefined;
		hideUnreachable();
	}
});
// A conversation that is gone for this reader ends its stream: deleted, or made private by its owner while it was open
// here. Its address then answers 404, and the page goes to a new chat rather than say Mamilou cannot be reached.
document.addEventListener("htmx:sseError", (event) => {
	if (!pageStream(event) || !onConversationPage()) {
		return;
	}
	fetch(location.pathname, { cache: "no-store" })
		.then((response) => {
			if (response.status === 404) {
				clearTimeout(streamTimer);
				location.assign("/");
			}
		})
		.catch(() => undefined);
});

// --- Offline -------------------------------------------------------------------------------------------------
// Offline, the composer says so and Send waits: what is typed stays, in the draft too. Back online, a stream that
// gave up meanwhile may wait a minute for its next try, so the page reloads at once, unless the reader is writing.
export function syncOnline() {
	document.body.dataset.offline = navigator.onLine ? "false" : "true";
	syncSend();
}

addEventListener("offline", () => {
	syncOnline();
	hideUnreachable();
	showUnreachable();
});
addEventListener("online", () => {
	syncOnline();
	resumed();
	hideUnreachable();
	if (streamDown && !wouldLose()) {
		location.reload();
	}
});

// public/sw.js shows an offline page when a page cannot load at all. Every page tells it the language and theme it
// shows, so that page follows the reader's preferences; a theme picked here tells it again.
export function tellServiceWorker() {
	const root = document.documentElement;
	const preferences = `${root.lang} ${root.dataset.theme ?? "system"}`;
	navigator.serviceWorker?.ready.then(
		(registration) => registration.active?.postMessage({ type: "preferences", preferences }),
		(error) => console.error("service worker not ready", error),
	);
}

export const serviceWorker = document.body.dataset.serviceWorker;
if (serviceWorker && "serviceWorker" in navigator) {
	addEventListener("load", () => {
		navigator.serviceWorker.register(serviceWorker).then(tellServiceWorker, (error) => {
			console.error("service worker registration failed", error);
		});
	});
}
