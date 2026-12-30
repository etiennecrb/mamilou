// The connection to Mamilou: the stream's updates, phones that sleep, and what the page says when she cannot be
// reached or the device is offline.
import { syncAsk } from "./cards.js";
import { composer, composing, settlePending, syncEmpty, syncSend } from "./composer.js";
import { succeeded, unsaved } from "./forms.js";
import { reconnect } from "./live.js";
import { forgetOthers, unfinished } from "./navigate.js";
import { applyPageFilter, editingNotes } from "./notes.js";
import { markOpenNote } from "./panel.js";
import { SIGN_IN_ENDED } from "./requests.js";
import { syncThreads, syncTitle } from "./sidebar.js";
import { enterNew, followNew, holdEnd, reopenDetails, syncBusy } from "./transcript.js";
import { view } from "./view.js";

// --- What the stream brings -----------------------------------------------------------------------------------
// The server draws a part of the page knowing nothing of what the reader did with it: once drawn (app/live.js), the page
// puts that back, and follows what the part says.
const FOLLOWS = {
	entries() {
		syncAsk();
		syncEmpty();
	},
	live() {
		syncAsk();
		syncBusy();
		holdEnd();
	},
	"thread-title": syncTitle,
	threads: syncThreads,
	"notes-main"() {
		applyPageFilter();
		markOpenNote();
	},
};
document.addEventListener("live:drawn", ({ target: part }) => {
	reopenDetails();
	enterNew(part);
	settlePending(part);
	FOLLOWS[part.id]?.();
});
document.addEventListener("live:frame", followNew);

// A thread action answers with the list itself, which the stream sends too, before or after: each is morphed in, so a
// menu opened in the meantime stays open.
document.addEventListener("htmx:beforeSwap", (event) => {
	if (event.detail.target?.id === "threads") {
		event.detail.swapOverride = "morph:innerHTML";
	}
});

// --- Sleeping phones ----------------------------------------------------------------------------------------
// Phones suspend background tabs, and what kept the page current may be gone without a word. Coming back after a while,
// or at once when the stream is down, the page connects again, saying what it shows: the reader is up to date a moment
// later, with all they had left there.
const AWAY_MS = 30_000;
let hiddenAt = 0;
let shownAt = 0;
document.addEventListener("visibilitychange", () => {
	if (document.visibilityState === "hidden") {
		hiddenAt = Date.now();
		return;
	}
	shownAt = Date.now();
	reconnect({ down: shownAt - hiddenAt < AWAY_MS });
});

// The page's own stream, on its view; the note pane's has its own, which says nothing of the page's.
export const pageStream = (event) => event.target === view();

/**
 * Whether reloading would lose something: what is on its way or half filled in on the page or one the reader went from,
 * or what they are writing in the composer, a note or a dialog.
 */
const wouldLose = () =>
	unfinished() || composing() || editingNotes() || [...document.querySelectorAll("dialog[open] form")].some(unsaved);

// A page loads again by itself only as the reader comes back to it, and never while they are writing something: when
// Mamilou was updated since it opened, and draws for a newer page than it is, or when the sign-in ended meanwhile,
// which asks for a new one and comes back here.
/** How long after the page shows again a reload is still part of coming back. */
const BACK_MS = 5000;
/** Loads the page again if the reader just came back to it and has nothing to lose: says whether it does. */
function reloadOnReturn() {
	const returning = hiddenAt > 0 && Date.now() - shownAt < BACK_MS && !wouldLose();
	if (returning) {
		location.reload();
	}
	return returning;
}
document.addEventListener("live:outdated", (event) => {
	if (pageStream(event)) {
		reloadOnReturn();
	}
});

// --- Unreachable ---------------------------------------------------------------------------------------------
// When Mamilou cannot be reached, a toast says so and stays until she answers again: the device went offline, the
// page's stream stayed down a few seconds, or a request got no answer, or a proxy's in her place (a gateway error,
// Cloudflare's included). Once the sign-in ended, the toast that stays says that instead. A server error of her own gets
// a toast that goes by itself. Other 4xx answers are the app's own refusals, which the page shows where they belong; the
// composer says itself that a message could not be sent.
const toaster = () => document.getElementById("toaster");
// Those a proxy answers with in the app's place, which the service worker knows too (public/sw.js).
const UNANSWERED = new Set([0, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530]);
/** Whether a request answered with `status` got no answer of Mamilou's: 0 when nothing came back. */
export const unanswered = (status) => UNANSWERED.has(status);
const STREAM_GRACE_MS = 3000;
// Coming back to the foreground, a phone wakes its network while the stream reconnects: what fails meanwhile is the
// wake, not Mamilou. For a while after the page shows again or the device comes back online, nothing says she cannot
// be reached; then the toast shows only if the device is still offline, the stream still down, or a gateway answered
// in her place meanwhile and nothing has answered since. Eight seconds cover the first four tries of a stream that is
// down (0.5, 1, 2 and 4 s apart, app/live.js), and an offline composer says so meanwhile.
const RESUME_GRACE_MS = 8000;
let unreachableToast;
let streamTimer;
let resumeTimer;
// The page's stream errored and has not opened since: down, or trying again.
let streamFailing = false;
// The sign-in ended, and the toast that stays said so, whether it is still there or the reader put it away.
let signedOut = false;
// A gateway answered in Mamilou's place during the resume's wait, and nothing has answered since: unlike a request
// that got no answer while the network woke, that one says she cannot be reached.
let gatewayFailed = false;

/** A toast in the toaster's words for `kind`: offline, unreachable, signedOut or failed. */
function showToast(kind) {
	const box = toaster();
	const action = box?.dataset[`${kind}Action`];
	return box?.toast?.({
		category: kind === "failed" ? "error" : "warning",
		title: box.dataset[`${kind}Title`],
		description: box.dataset[`${kind}Detail`],
		duration: kind === "failed" ? undefined : -1,
		action: action && { label: action, href: location.href },
	});
}

// A toast's action signs in again: loading the page asks for it, then comes back here.
document.addEventListener("click", (event) => {
	if (event.target.closest?.("#toaster a")) {
		event.preventDefault();
		location.reload();
	}
});

/** Whether the toast that stays is there: the reader may have put it away. */
const isToastUp = () => unreachableToast?.isConnected && unreachableToast.getAttribute("aria-hidden") !== "true";

function showUnreachable() {
	if (document.visibilityState === "hidden" || resumeTimer !== undefined || isToastUp()) {
		return;
	}
	signedOut = false;
	unreachableToast = showToast(navigator.onLine ? "unreachable" : "offline");
}

/**
 * Says that the sign-in ended, unless the page loads again for a new one: once, or again to a reader who put that away
 * and then `asked` for something.
 */
function showSignedOut(asked) {
	if (reloadOnReturn() || (signedOut && (!asked || isToastUp()))) {
		return;
	}
	hideUnreachable();
	unreachableToast = showToast("signedOut");
	signedOut = true;
}

function hideUnreachable() {
	clearTimeout(streamTimer);
	unreachableToast?.close?.();
	unreachableToast = undefined;
	signedOut = false;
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
document.addEventListener("view:open", () => {
	sentElsewhere = false;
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
	// Once the sign-in ended, a proxy that sends the request elsewhere all the same has it fail with no status.
	if (status === SIGN_IN_ENDED || (signedOut && status === 0)) {
		forgetOthers();
		showSignedOut(true);
	} else if (!navigator.onLine || unanswered(status)) {
		gatewayFailed ||= resumeTimer !== undefined && status !== 0;
		showUnreachable();
		// The sign-in may have ended, behind a proxy that says so to no script: the stream opened before goes on, and a new
		// one says why.
		if (navigator.onLine && status === 0) {
			setTimeout(reconnect, STREAM_GRACE_MS);
		}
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
// A control that saves as it changes, a switch, a connector's mode or a box of a note's list, shows what holds: a change
// refused, the line moved or ticked by someone else meanwhile, or lost on the way, puts it back as the server drew it
// last, which its attributes say (app/morph.js). Where no stream draws it again, in Settings, they say what was saved.
document.addEventListener("htmx:afterRequest", (event) => {
	const { elt, requestConfig } = event.detail;
	if (!elt.matches?.('[hx-trigger="change"]')) {
		return;
	}
	const box = elt.type === "checkbox";
	if (!succeeded(event)) {
		if (box) {
			elt.checked = elt.defaultChecked;
		}
		for (const option of elt.options ?? []) {
			option.selected = option.defaultSelected;
		}
	} else if (box && elt.closest("[data-live]") === null) {
		elt.defaultChecked = requestConfig.formData.has(elt.name);
	}
});
// A stream that reconnects at once, as after a restart or a phone's sleep, says nothing. One that is refused says why.
document.addEventListener("live:down", (event) => {
	const { status } = event.detail ?? {};
	const signInEnded = status === SIGN_IN_ENDED || status === 403;
	if (signInEnded) {
		forgetOthers();
	}
	if (!pageStream(event)) {
		return;
	}
	if (status === 404) {
		// What the page shows is gone for this reader: deleted, or a conversation its owner made private.
		view().dataset.over = "";
		location.assign("/");
	} else if (signInEnded) {
		streamFailing = false;
		showSignedOut(false);
	} else {
		streamFailing = true;
		clearTimeout(streamTimer);
		streamTimer = setTimeout(showUnreachable, STREAM_GRACE_MS);
	}
});
document.addEventListener("live:open", (event) => {
	if (pageStream(event)) {
		streamFailing = false;
		gatewayFailed = false;
		clearTimeout(resumeTimer);
		resumeTimer = undefined;
		hideUnreachable();
	}
});
// --- Offline -------------------------------------------------------------------------------------------------
// Offline, the composer says so and Send waits: what is typed stays, in the draft too. Back online, the page connects
// again at once: a stream that is down may wait half a minute for its next try, and one that is not known to be may be
// all the same, or know nothing of a change the reader made meanwhile, which was lost.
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
	reconnect();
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

// A tap on a notification opens its conversation here, when the app is open (public/sw.js): the page goes there as by a
// link, and says that it does.
navigator.serviceWorker?.addEventListener("message", ({ data, ports: [answer] }) => {
	if (data?.type === "go") {
		answer.postMessage(true);
		if (location.href !== data.url) {
			location.assign(data.url);
		}
	}
});

export const serviceWorker = document.body.dataset.serviceWorker;
if (serviceWorker && "serviceWorker" in navigator) {
	addEventListener("load", () => {
		navigator.serviceWorker.register(serviceWorker).then(tellServiceWorker, (error) => {
			console.error("service worker registration failed", error);
		});
	});
}
