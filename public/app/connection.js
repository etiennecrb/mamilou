// The connection to Mamilou: the stream's updates, phones that sleep, and what the page says when a request fails, when
// she cannot be reached or when the device is offline.
import { syncAsk } from "./cards.js";
import { composing, settlePending, syncEmpty, syncSend } from "./composer.js";
import { succeeded, unsaved } from "./forms.js";
import { reconnect } from "./live.js";
import { forgetOthers, unfinished } from "./navigate.js";
import { applyPageFilter, editingNotes } from "./notes.js";
import { markOpenNote } from "./panel.js";
import { reasonOf, SIGN_IN_ENDED } from "./requests.js";
import { syncThreads, syncTitle } from "./sidebar.js";
import { announce, enterNew, followNew, holdEnd, reopenDetails, syncBusy } from "./transcript.js";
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
// Cloudflare's included). Once the sign-in ended, or while it is only the stream that fails, the toast that stays says
// that instead. A server error of her own gets a toast that goes by itself. Any other 4xx answer is a refusal, which is
// said where the request was made (below).
const toaster = () => document.getElementById("toaster");
// Those a proxy answers with in the app's place, which the service worker knows too (public/sw.js).
const UNANSWERED = new Set([0, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530]);
/** Whether a request answered with `status` got no answer of Mamilou's: 0 when nothing came back. */
export const unanswered = (status) => UNANSWERED.has(status);
const STREAM_GRACE_MS = 3000;
/** How long a toast that a request failed stays: enough to read the longest of the server's sentences. */
const FAILED_MS = 8000;
// Coming back to the foreground, a phone wakes its network while the stream reconnects: what fails meanwhile is the
// wake, not Mamilou. For a while after the page shows again or the device comes back online, nothing says she cannot
// be reached; then the toast shows only if the device is still offline, the stream still down, or a gateway answered
// in her place meanwhile and nothing has answered since. Eight seconds cover the first four tries of a stream that is
// down (0.5, 1, 2 and 4 s apart, app/live.js), and an offline composer says so meanwhile.
const RESUME_GRACE_MS = 8000;
let unreachableToast;
/**
 * What that toast says is wrong, by the name of its words, whether it is still there or the reader put it away:
 * Mamilou is unreachable, the device offline, the page stale, for only its stream fails, or the sign-in ended.
 */
let toastCause;
let streamTimer;
let resumeTimer;
// The page's stream errored and has not opened since, down or trying again: "unreachable" when nothing answered it, or
// "stale" when Mamilou or a proxy did, with an error.
let streamFailing;
// A gateway answered in Mamilou's place during the resume's wait, and nothing has answered since: unlike a request
// that got no answer while the network woke, that one says she cannot be reached.
let gatewayFailed = false;

/**
 * What a request answered with `status`, 0 when nothing came back, says is wrong, by the name of the toaster's words for
 * it: Mamilou is unreachable, or the device offline, the sign-in ended (signedOut), or she failed, or refused.
 */
function causeOf(status) {
	// Once the sign-in ended, a proxy that sends the request elsewhere all the same has it fail with no status.
	if (status === SIGN_IN_ENDED || (toastCause === "signedOut" && status === 0)) {
		return "signedOut";
	}
	if (unanswered(status)) {
		return navigator.onLine ? "unreachable" : "offline";
	}
	// Mamilou answered: a browser that takes the device for offline all the same, behind a VPN say, is wrong.
	return status >= 500 ? "failed" : "refused";
}

/** Why a request failed, a sentence for where it was made: the server's `words`, or what its `status` says. */
export const whyFailed = (status, words) => words || (toaster()?.dataset[`${causeOf(status)}Reason`] ?? "");

/** A toast in the toaster's words for `kind`, which stays until what it says is over. */
function showToast(kind) {
	const box = toaster();
	const action = box?.dataset[`${kind}Action`];
	return box?.toast?.({
		category: "warning",
		title: box.dataset[`${kind}Title`],
		description: box.dataset[`${kind}Detail`],
		duration: -1,
		action: action && { label: action, href: location.href },
	});
}

let failedToast;
/**
 * A toast that something the person asked for failed or was refused, which goes by itself, or as the next one comes. One
 * said while the page is hidden waits for its reader, who puts it away. A limit that refused it (`limited`) is no error.
 */
export function sayFailed(title, description, limited = false) {
	failedToast?.close?.();
	const category = limited ? "warning" : "error";
	const duration = document.visibilityState === "hidden" ? -1 : FAILED_MS;
	failedToast = toaster()?.toast?.({ category, title, description, duration });
}

/** The same toast in the toaster's words for `kind`: what a person asked for that `failed`, was `refused`, and such. */
export function sayFailure(kind) {
	const { [`${kind}Title`]: title, [`${kind}Detail`]: detail } = toaster()?.dataset ?? {};
	sayFailed(title, detail);
}

const sayGone = () => sayFailure("gone");

// A toast's action signs in again: loading the page asks for it, then comes back here.
document.addEventListener("click", (event) => {
	if (event.target.closest?.("#toaster a")) {
		event.preventDefault();
		location.reload();
	}
});

/** Whether the toast that stays is there: the reader may have put it away. */
const isToastUp = () => unreachableToast?.isConnected && unreachableToast.getAttribute("aria-hidden") !== "true";

/** Whether nothing says yet that Mamilou cannot be reached: the page is hidden, or shows again since a moment. */
const isWaking = () => document.visibilityState === "hidden" || resumeTimer !== undefined;

function showUnreachable(cause = "unreachable") {
	// That nothing answers is worse than a page that no longer updates itself.
	const said = isToastUp() && (toastCause !== "stale" || cause === "stale");
	if (isWaking() || said) {
		return;
	}
	sayLasting(navigator.onLine ? cause : "offline");
}

/**
 * Says that the sign-in ended, unless the page loads again for a new one: once, or again to a reader who put that away
 * and then `asked` for something.
 */
function showSignedOut(asked) {
	if (reloadOnReturn() || (toastCause === "signedOut" && (!asked || isToastUp()))) {
		return;
	}
	sayLasting("signedOut");
}

function sayLasting(cause) {
	hideUnreachable();
	toastCause = cause;
	unreachableToast = showToast(cause);
}

function hideUnreachable() {
	clearTimeout(streamTimer);
	unreachableToast?.close?.();
	unreachableToast = undefined;
	toastCause = undefined;
}

function resumed() {
	clearTimeout(resumeTimer);
	resumeTimer = setTimeout(() => {
		resumeTimer = undefined;
		if (!navigator.onLine || streamFailing || gatewayFailed) {
			showUnreachable(gatewayFailed ? undefined : streamFailing);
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

/**
 * A request that failed with `status`, 0 when nothing came back: a toast says so, but of a refusal, which whoever made
 * the request says where they did, as they say of any failure when it is `theirs` to.
 */
export function requestFailed(status, theirs = false) {
	const cause = causeOf(status);
	if (cause === "signedOut") {
		forgetOthers();
		showSignedOut(true);
	} else if (cause === "offline" || cause === "unreachable") {
		gatewayFailed ||= resumeTimer !== undefined && status !== 0;
		showUnreachable();
		// The sign-in may have ended, behind a proxy that says so to no script: the stream opened before goes on, and a new
		// one says why.
		if (cause === "unreachable" && status === 0) {
			setTimeout(reconnect, STREAM_GRACE_MS);
		}
	} else if (cause === "failed" && !theirs) {
		sayFailure("failed");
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

/** Says why a fetch failed, by the status its error has: one with none is no request's, but the page's own. */
export function fetchFailed(error, theirs) {
	if (error?.status !== undefined) {
		requestFailed(error.status, theirs);
	}
}

// A request of htmx's is heard to its end itself: htmx says what it came to on the element that made it, which a live
// update may have taken off the page by then, and nobody would hear why it was refused, or that nothing answered.
document.addEventListener("htmx:beforeSend", ({ detail: { elt, xhr } }) => {
	xhr.addEventListener("error", () => sayOutcome(elt, xhr));
	xhr.addEventListener("load", () => {
		if (xhr.status >= 400) {
			sayOutcome(elt, xhr);
			return;
		}
		gatewayFailed = false;
		// What answers a request says nothing of the stream.
		if (toastCause !== "stale") {
			hideUnreachable();
		}
	});
});

// --- Refusals ------------------------------------------------------------------------------------------------
// A request refused says why where it was made: on the line named by what sent it (`data-refusal`), hidden again as it
// asks once more. One that names none has a module that says it: the composer, for a message or a card's answer
// (app/composer.js), and a library, for its files (app/library.js); or that keeps quiet, for nobody asked for it: what
// the page reads again by itself (app/notes.js). Any other gets a toast, so that nothing a person asks for fails without
// a word. What there is nothing to say of, the server does not refuse.
/**
 * What says why a request of `elt` was refused: a line, null when its module does, or undefined for a toast, which says
 * it too for a page the reader went from meanwhile, or a dialog they closed.
 */
function placeOf(elt) {
	const id = elt.dataset?.refusal;
	if (id === "" && document.contains(elt)) {
		return null;
	}
	const line = id ? document.getElementById(id) : null;
	return line === null || line.closest("dialog:not([open])") ? undefined : line;
}
document.addEventListener("htmx:beforeRequest", ({ detail: { elt } }) => {
	const line = placeOf(elt);
	if (line) {
		line.hidden = true;
	}
});
/** Says why a request of `elt` failed, by the answer `xhr` got, or for want of one: in its place, or in a toast. */
function sayOutcome(elt, xhr) {
	const { status } = xhr;
	const place = placeOf(elt);
	const cause = causeOf(status);
	requestFailed(status, place === null);
	if (place === null) {
		return;
	}
	// While the network wakes, nothing says that Mamilou cannot be reached: what was asked for is lost all the same.
	if (isWaking() && (cause === "unreachable" || cause === "offline")) {
		sayFailure("lost");
		return;
	}
	if (cause !== "refused") {
		return;
	}
	const words = reasonOf(xhr);
	if (place === undefined && words) {
		sayFailed(words, undefined, xhr.getResponseHeader("Limit-Reached") !== null);
		return;
	}
	if (place === undefined) {
		sayFailure("refused");
		return;
	}
	place.textContent = whyFailed(status, words);
	place.hidden = false;
	// Below what the transcript shows, under a button at its end, it is brought into view.
	place.scrollIntoView({ block: "nearest" });
	// An alert says itself.
	if (!place.matches('[role="alert"]')) {
		announce(place.textContent);
	}
}
// A form that comes back with why it was refused says so at its top: whoever pressed its Save, further down, is taken
// there.
document.addEventListener("htmx:afterSettle", ({ detail: { requestConfig } }) => {
	if (requestConfig?.verb === "post") {
		const why = document.querySelector(`form[hx-post="${requestConfig.path}"] [role="alert"]`);
		why?.scrollIntoView({ block: "nearest" });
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
		// What the page shows is gone for this reader: deleted, or a conversation its owner made private. It says so, unless
		// an answer sends them on already, as when they deleted it.
		if (view().dataset.over === undefined) {
			sayGone();
		}
		view().dataset.over = "";
		location.assign("/");
	} else if (signInEnded) {
		streamFailing = undefined;
		showSignedOut(false);
	} else {
		streamFailing = unanswered(status ?? 0) ? "unreachable" : "stale";
		clearTimeout(streamTimer);
		streamTimer = setTimeout(() => showUnreachable(streamFailing), STREAM_GRACE_MS);
	}
});
// So it is of a project deleted meanwhile, whose page a change made there sends the reader away from.
document.addEventListener("page-gone", sayGone);
document.addEventListener("live:open", (event) => {
	if (pageStream(event)) {
		streamFailing = undefined;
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
