// Going from one page to another. The page stays, its sidebar, its dialogs, the voice reading an answer aloud: only its
// view gives way to the other page's (src/ui/shell.tsx).
//
// A link stays a link, and the server answers each page whole, as to a browser that loads it. The Navigation API hands
// over every way to one of the app's pages, a link, Back, an answer that sends the reader there: this asks the server
// for the page and puts its view in the place of the one shown. What it cannot do is the browser's, which loads the
// page: without that API, for an answer that is no page, or one whose shell is not this one's, another person's say, or
// a newer Mamilou's.
//
// The views left last are kept as they were, with a message half written and the reader's place, and those of the first
// conversations of the list are asked for ahead: they show at once, and their stream then brings what they missed. All
// in memory, and only there.
//
// It says what it does as events on the view, which bubble: `view:leave` before one goes, with the one it gives way `to`
// in its detail, and `view:open` once one is there, with the one it comes `from`. A page that loads says its view opens
// too (app/main.js).
import { startedFrom } from "./composer.js";
import { pageStream, requestFailed, unanswered } from "./connection.js";
import { unsaved } from "./forms.js";
import { say, syncStreams } from "./live.js";
import { FROM_SCRIPT, request } from "./requests.js";
import { syncTheme } from "./settings.js";
import { syncAround, syncThreads } from "./sidebar.js";
import { enter } from "./transcript.js";
import { addressOf, view, viewOf } from "./view.js";

/** How long the view shown waits for the next one, before one that says it is coming takes its place. */
const WAIT_MS = 100;
/** How long after Mamilou could not be reached a page is asked for again. */
const AGAIN_MS = 3000;
/**
 * How many views are kept, and for how long: the few a reader goes back and forth between. Each is as heavy as its page,
 * and the little no stream refreshes, such as the name of the project a new chat starts in, ages with it.
 */
const KEPT_MAX = 4;
const KEPT_MS = 10 * 60 * 1000;
/** How many of the list's conversations are asked for ahead, once their list and the view shown have been still a while. */
const AHEAD_MAX = 5;
const STILL_MS = 1500;

// --- The views kept -------------------------------------------------------------------------------------------
// In a shadow tree, out of sight and of the reach of what searches the document, yet connected: a message or a file on
// its way from one goes on, and its answer is heard. As on the body, htmx looks its extension up there.
const shelf = document.createElement("div");
shelf.hidden = true;
const kept = shelf.attachShadow({ mode: "closed" }).appendChild(document.createElement("div"));
kept.setAttribute("hx-ext", "morph");
document.body.append(shelf);

/** Whether a view that came, or was left, at `time` is too old to show: none is while the device is offline. */
const isOld = (time) => navigator.onLine && Date.now() - time > KEPT_MS;

/** What forgetting a view, or loading the page again, would lose of it: the words in its composer stay in its draft. */
const ON_ITS_WAY = ".htmx-request, .composer .file-chip, [data-dictating], [data-library-status]:not([hidden])";
const FORMS = "form[data-edit], form[data-ask], [data-note-form], [data-live-form]";
const holds = (left) =>
	left.querySelector(ON_ITS_WAY) !== null || [...left.querySelectorAll(FORMS)].some((form) => unsaved(form));

/** Whether the view shown, or one kept, has something not finished yet, which loading the page again would lose. */
export const unfinished = () => [view(), ...kept.children].some(holds);

/** Takes the view the reader leaves away, and keeps it, unless its page is over, or it only said that one was coming. */
function keep(left) {
	left.remove();
	if (!left.matches("[data-coming], [data-over]")) {
		left.leftAt = Date.now();
		// Once Basecoat has seen it go, and let go of its menus: it sees nothing of a shadow tree, and would hold the view of
		// one moved there, long forgotten.
		queueMicrotask(() => {
			kept.append(left);
			forget();
		});
	}
}

/** Forgets the views whose page is over, and those left too long ago or before too many others. */
function forget() {
	const views = [...kept.children];
	for (const [index, left] of views.entries()) {
		const goes = views.length - index > KEPT_MAX || isOld(left.leftAt);
		if (left.dataset.over !== undefined || (goes && !holds(left))) {
			left.remove();
		}
	}
}

/**
 * Once the sign-in ended, whoever goes on signs in again first: every view not shown is forgotten, and the one on its
 * way, but for what would be lost with it.
 */
export function forgetOthers() {
	kept.replaceChildren(...[...kept.children].filter(holds));
	ahead.clear();
	looking?.abort();
}

/** The view kept of the page at `path`, if one is. */
function keptAt(path) {
	forget();
	return [...kept.children].findLast(({ dataset }) => dataset.path === path);
}

// A request of htmx's says that a script makes it (app/requests.js), and which page it comes from: its view's, which the
// reader may have left with documents still on their way.
document.addEventListener("htmx:configRequest", ({ detail: { elt, headers } }) => {
	Object.assign(headers, FROM_SCRIPT);
	const from = viewOf(elt);
	if (from !== null) {
		headers["HX-Current-URL"] = addressOf(from);
	}
});

// An answer that sends the reader on, a new chat's first message to the conversation it made say, ends the view it was
// asked from (`data-over`, where it goes): it is not one to come back to. The answer to deleting what
// the view shows says that too (`data-deleted`). Once they left that view, it sends them nowhere.
const askedFrom = new WeakMap();
document.addEventListener("htmx:beforeSend", ({ detail: { elt, xhr } }) => {
	askedFrom.set(xhr, viewOf(elt) ?? view());
});
document.addEventListener("htmx:beforeOnLoad", (event) => {
	const { xhr, pathInfo } = event.detail;
	const from = askedFrom.get(xhr);
	const to = xhr.getResponseHeader("HX-Redirect");
	if (from === undefined || to === null) {
		return;
	}
	from.dataset.over = to;
	if (pathInfo.requestPath === `${from.dataset.path}/delete`) {
		from.dataset.deleted = "";
	}
	if (from !== view() || from.dataset.path !== location.pathname) {
		event.preventDefault();
	}
});

// --- Going ----------------------------------------------------------------------------------------------------
/** Puts `next` in the place of the view shown, which is kept, unless it is over, or was only to say `next` came. */
function show(next) {
	const last = view();
	const stage = last.parentElement;
	const writing = startedFrom(last, next) && last.querySelector("#composer").contains(document.activeElement);
	say("view:leave", last, { detail: { to: next } });
	if (writing) {
		// Its first message sent, the reader may go on typing: the next composer takes the caret before this one goes, or a
		// phone puts its keyboard away.
		stage.append(next);
		next.querySelector("#composer")?.elements.text.focus({ preventScroll: true });
		last.remove();
	} else {
		keep(last);
		stage.append(next);
	}
	if (next.dataset.coming !== undefined) {
		syncAround();
		syncStreams();
		return;
	}
	if (next.leftAt === undefined) {
		window.htmx.process(next);
	}
	if (last.dataset.coming !== undefined) {
		enter(next.querySelector("main"));
	}
	say("view:open", next, { detail: { from: last } });
}

/** A view that says the page at `path` is on its way, by the title its row in the sidebar has. */
function comingTo(path) {
	const coming = document.getElementById("view-coming").content.firstElementChild.cloneNode(true);
	const row = document.querySelector(`#threads a[href="${path}"], .sidebar-pages a[href="${path}"]`);
	coming.querySelector("[data-coming-title]").textContent = row?.title || row?.textContent.trim() || "";
	return coming;
}

/** Draws again the shell's parts that differ in `page`, but for one in use: the dialog around it, or in it, is open. */
function drawShell(page) {
	for (const next of page.querySelectorAll("[data-shell-part]")) {
		const part = document.querySelector(`[data-shell-part="${next.dataset.shellPart}"]`);
		const inUse = part.closest("dialog[open]") ?? part.querySelector("dialog[open]");
		if (part.dataset.etag !== next.dataset.etag && inUse === null) {
			part.dataset.etag = next.dataset.etag;
			part.replaceChildren(...next.childNodes);
			window.htmx.process(part);
			say("live:drawn", part);
		}
	}
	syncTheme();
}

/**
 * Whether the view of `page` goes in the shell shown. One of a newer Mamilou has the page load whole, for her styles and
 * her modules, but not while that would lose something: her parts are drawn in this shell already, by its streams.
 */
function fits(page) {
	const { shell, build } = document.body.dataset;
	return page.body.dataset.shell === shell && (page.body.dataset.build === build || unfinished());
}

/**
 * Asks the server for the page at `path`: gives its view (`next`), or the `status` of no answer, Mamilou being out of
 * reach. It gives neither for what the browser had better load itself: a sign-in that ended, an answer that is no page,
 * or one that does not go in this shell.
 */
async function ask(path, { signal, priority }) {
	let response;
	let html;
	try {
		response = await request(path, {
			headers: { Accept: "text/html", "App-Shell": "kept" },
			redirect: "manual",
			signal,
			priority,
		});
		html = await response.text();
	} catch {
		// No answer, or one cut short.
		signal.throwIfAborted();
		return { status: 0 };
	}
	const { ok, status, type } = response;
	if (type !== "opaqueredirect" && unanswered(status)) {
		return { status };
	}
	const page = new DOMParser().parseFromString(html, "text/html");
	if (!ok || !fits(page)) {
		return {};
	}
	drawShell(page);
	const next = page.getElementById("view");
	next.dataset.path = path;
	return { next };
}

/**
 * The view of the page at `path`, or none when the browser is the one to load it: while Mamilou cannot be reached, which
 * the page says, it is asked again.
 */
async function viewAt(path, signal) {
	for (;;) {
		const { next, status } = await ask(path, { signal });
		if (next || status === undefined) {
			return next;
		}
		requestFailed(status);
		await new Promise((resolve) => setTimeout(resolve, AGAIN_MS));
		signal.throwIfAborted();
	}
}

// --- Ahead ----------------------------------------------------------------------------------------------------
// The conversations a reader most likely opens next are the first of the list. Once the page has all it needs, it asks
// for theirs, so that one shows at once, be the network slow or gone.
/** Not where no page can take the view's place, nor for a reader who asked their browser to spare the network. */
const LOOKS_AHEAD = window.navigation !== undefined && navigator.connection?.saveData !== true;
/** The views that came ahead, by path, each with when it came. */
const ahead = new Map();
let looking;

/** Where the first of the list go, but for one being answered: its page would show half of the answer. */
function likely() {
	const links = [...document.querySelectorAll('#threads li:not([hidden]) > a[href^="/c/"]')].slice(0, AHEAD_MAX);
	return links.filter((link) => !link.matches("[data-running] > *")).map((link) => link.getAttribute("href"));
}

/** The view that came ahead for the page at `path`, if one did. */
function aheadAt(path) {
	const came = ahead.get(path);
	return came && !isOld(came.at) ? came.next : undefined;
}

async function lookAhead(signal) {
	await new Promise((resolve) => setTimeout(resolve, STILL_MS));
	for (const path of likely()) {
		if (path !== view().dataset.path && !keptAt(path) && !aheadAt(path)) {
			const { next } = await ask(path, { signal, priority: "low" });
			if (next === undefined) {
				// Mamilou is out of reach, or newer: so she is for the others.
				return;
			}
			ahead.set(path, { next, at: Date.now() });
		}
	}
}

/** Looks ahead in a while, and forgets what came for a conversation no longer among the first, or being answered. */
function lookAheadSoon() {
	if (!LOOKS_AHEAD) {
		return;
	}
	const paths = likely();
	for (const path of ahead.keys()) {
		if (!paths.includes(path)) {
			ahead.delete(path);
		}
	}
	looking?.abort();
	looking = new AbortController();
	lookAhead(looking.signal).catch(() => {});
}
document.addEventListener("live:open", (event) => pageStream(event) && lookAheadSoon());
document.addEventListener("live:drawn", ({ target }) => target.id === "threads" && lookAheadSoon());

// --- Where the reader goes ------------------------------------------------------------------------------------
async function go(path, signal) {
	const { over } = view().dataset;
	const there = view().dataset.path === path && over === undefined;
	const ready = there ? undefined : (keptAt(path) ?? aheadAt(path));
	ahead.delete(path);
	// What is asked for ahead gives way to where the reader goes.
	looking?.abort();
	if (ready) {
		show(ready);
		return;
	}
	// Where the reader goes shows at once, by its row.
	syncThreads();
	if (there) {
		return;
	}
	// What an answer ended stays until the next view is there, with what is being written in it meanwhile.
	const wait = over === undefined ? setTimeout(() => signal.aborted || show(comingTo(path)), WAIT_MS) : undefined;
	let next;
	try {
		next = await viewAt(path, signal);
	} catch (error) {
		if (signal.aborted) {
			// The reader went on to another page.
			return;
		}
		console.error("the page could not be shown", error);
	} finally {
		clearTimeout(wait);
	}
	if (next) {
		show(next);
	} else {
		location.reload();
	}
}

const PAGES = new RegExp(document.body.dataset.pages);

/** Whether `event` goes to one of the app's pages: not when it loads one again, or only says its address anew. */
function isOurs({ canIntercept, destination, downloadRequest, formData, hashChange, navigationType }) {
	const { pathname, search } = new URL(destination.url);
	return (
		canIntercept &&
		!hashChange &&
		downloadRequest == null &&
		formData == null &&
		navigationType !== "reload" &&
		!(navigationType === "replace" && destination.sameDocument) &&
		search === "" &&
		(pathname === "/" || PAGES.test(pathname))
	);
}

window.navigation?.addEventListener("navigate", (event) => {
	if (isOurs(event)) {
		const { pathname } = new URL(event.destination.url);
		event.intercept({ focusReset: "manual", scroll: "manual", handler: () => go(pathname, event.signal) });
	}
});
