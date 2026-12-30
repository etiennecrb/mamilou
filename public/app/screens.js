// Screens: a box of the page (`data-screen-src`) holds one, drawn by its server's page in a frame of its own, as MCP
// Apps says (app/mcp-apps.js). Nothing here knows any one server: the app's routes give the box what any server with
// screens needs.
//
// - The box's `data-screen-src` answers JSON: the address of the page that draws the screen, which the app serves under
//   a policy of its own, the arguments it was shown with and the result to hand it; or a line of text that says why it
//   is not drawn.
// - The frame runs the page's scripts without the app's origin (`sandbox="allow-scripts allow-forms"`): it reaches
//   neither the app's pages nor its cookies, and its page reaches no network.
// - The module tells the frame light or dark, the language and the width, hands it the screen, and takes its height. A
//   button's call goes to the box's `data-screen-call`, a route of the app's, as JSON; a link opens in a new tab when
//   it is a web, mail or phone address; the module refuses anything else the frame asks.
// - A screen laid out again reaches its frame only when its data changed, and never while the person is in the frame:
//   then once they are back on the page. A screen keeps what the person is doing in its own state, which a new result
//   starts over, and after its own button's call it reads its app again itself, so that change is no news to it.
// - A screen may lay itself out again with other arguments, or open another view, by the call the screen's JSON names
//   as its `layout`: a filter, a page, a link to a view. That is a call of its `tool` whose arguments hold `match`, the
//   view's name under the key `view` names, its arguments as `arguments`, and the role it is shown as under the key
//   `role` names, which is how the person changes role inside the screen. The module keeps its latest such call's
//   view, arguments and role, and reads the screen there (the route's `layout` query) rather than as the chip showed
//   it, so that the person stays where they went, as who they chose.

import { answered, fetchFailed, requestFailed, whyFailed } from "./connection.js";
import { SCREEN_MAX_HEIGHT, screenHost } from "./mcp-apps.js";
import { reasonIn, request } from "./requests.js";

const root = document.documentElement;
/** What the frame is told the host is. */
const HOST = { name: "Mamilou", version: "1" };
/** The sandbox of a screen's frame: scripts and forms, no origin, nothing else. */
const SANDBOX = "allow-scripts allow-forms";

/**
 * The boxes drawn now, each with its frame, its host and what it was mounted for, and whether it waits to be laid out
 * again until the person leaves its frame.
 */
const mounted = new Map();

/**
 * Where each box's screen laid itself out last, `{ src, view, arguments, role }`: the box reads its screen there,
 * rather than as its chip showed it, for as long as it shows that chip, a new frame included.
 */
const layouts = new WeakMap();

const theme = () => (root.classList.contains("dark") ? "dark" : "light");

/** Whether a call of tool `name` with `args` is the screen's `layout`: its tool, with every argument `match` names. */
function isLayout(layout, name, args) {
	if (typeof layout !== "object" || layout === null || name !== layout.tool || typeof args !== "object" || !args) {
		return false;
	}
	return Object.entries(layout.match ?? {}).every(([key, value]) => args[key] === value);
}

/** Whether the person is in the frame, typing say, where a screen laid out again would start over under them. */
const inFrame = (drawn) => document.activeElement === drawn.frame;

/** An app's page on a phone, where the screen is as tall as the phone's screen and scrolls inside its frame. */
const phonePage = matchMedia("(width < 48rem)");
const fills = (box) => phonePage.matches && box.closest(".app-page") !== null;

/**
 * The page's look, as a screen is told it: light or dark, the language, the box's size, the kind of device. A box
 * that fills an app's page on a phone gives the screen its height, which then scrolls inside; any other, the most it
 * may grow to.
 */
function contextOf(box) {
	const touch = matchMedia("(pointer: coarse)").matches;
	const width = Math.round(box.clientWidth);
	return {
		theme: theme(),
		locale: root.lang || "en",
		displayMode: "inline",
		availableDisplayModes: ["inline"],
		containerDimensions: fills(box)
			? { width, height: Math.round(box.clientHeight) }
			: { width, maxHeight: SCREEN_MAX_HEIGHT },
		platform: touch ? "mobile" : "web",
		deviceCapabilities: { touch, hover: matchMedia("(hover: hover)").matches },
		userAgent: HOST.name,
	};
}

/** The box's line of text, in place of a screen: why it is not drawn. */
export function showLine(box, text) {
	const line = document.createElement("p");
	line.className = "screen-line";
	line.textContent = text;
	box.replaceChildren(line);
}

/**
 * Sends `body` to one of the box's routes as JSON, with htmx's header every write needs, and gives its answer. A
 * failure says why, for the screen to show: in the route's words for the person when it has some, or by its status. The
 * page's toast says it too while Mamilou cannot be reached, or once the sign-in ended.
 */
async function send(route, body) {
	const response = await request(route, {
		method: "POST",
		headers: { "content-type": "application/json", "hx-request": "true" },
		body: JSON.stringify(body),
	}).catch(({ status }) => ({ status }));
	if (!response.ok) {
		const words = response.headers && (await reasonIn(response));
		requestFailed(response.status, true);
		throw new Error(whyFailed(response.status, words));
	}
	return response;
}

/** A button's call, sent to the box's route; the result comes back. */
const callFor = async (box, name, args) => (await send(box.dataset.screenCall, { name, arguments: args })).json();

/** A screen's message for the person, sent to the box's route, which adds it to the conversation as the app's. */
const messageFor = (box, text) => send(box.dataset.screenMessage, { text, sent: crypto.randomUUID() });

/** Where the screen of `box` laid itself out last (`layouts`), when that is the chip it shows now. */
function layoutOf(box) {
	const layout = layouts.get(box);
	return layout?.src === box.dataset.screenSrc ? layout : undefined;
}

/**
 * The screen at `src`, a box's `data-screen-src`, as JSON: its page, its arguments and its result, or a line of text;
 * laid out at `layout` when there is one (`layoutOf`), else as its chip showed it.
 */
async function screenOf(src, layout) {
	const url = new URL(src, location.href);
	if (layout) {
		url.searchParams.set(
			"layout",
			JSON.stringify({ view: layout.view, arguments: layout.arguments, ...(layout.role ? { role: layout.role } : {}) }),
		);
	}
	const response = await request(url, { headers: { accept: "application/json" } }).then(answered);
	return response.json();
}

/** A frame of the page at `renderer`, which draws the screen of `box`. */
function frameOf(box, renderer) {
	const frame = document.createElement("iframe");
	frame.setAttribute("sandbox", SANDBOX);
	frame.setAttribute("referrerpolicy", "no-referrer");
	frame.className = "screen-frame";
	frame.title = box.dataset.screenTitle ?? "";
	// The screens' page loads once; a frame that loads again went somewhere else, and is no screen any more: it gets
	// nothing more of the screen, and the box says it failed.
	let loads = 0;
	frame.addEventListener("load", () => {
		loads += 1;
		if (loads > 1 && mounted.get(box)?.frame === frame) {
			unmountScreen(box);
			showLine(box, box.dataset.failed ?? "");
		}
	});
	frame.src = renderer;
	return frame;
}

/**
 * A call of the screen in `frame`, sent on. What its answer says the frame shows from now on is kept, so the next read
 * of the same screen is no news to it. `src` is the chip the frame draws, and `layout` its screen's: one it lays out
 * once the box shows another chip is that other chip's no more.
 */
async function relay({ box, frame, src, layout }, name, args) {
	const answer = await callFor(box, name, args);
	const drawn = mounted.get(box);
	if (drawn?.frame !== frame) {
		return answer;
	}
	// Each answer outdates what a read begun before it would say the frame shows.
	drawn.calls += 1;
	if (isLayout(layout, name, args) && isScreenResult(answer)) {
		// The screen laid itself out, or opened another view, as the role it names when the person changed role inside it.
		const named = (key) => (typeof args[key] === "string" ? args[key] : undefined);
		const view = named(layout.view);
		if (view !== undefined && box.dataset.screenSrc === src) {
			layouts.set(box, { src, view, arguments: args.arguments ?? {}, role: named(layout.role) });
		}
		// In the shape the screen's route answers.
		drawn.host.known(answer);
	} else if (layout) {
		settle(box, frame, drawn.calls);
	}
	return answer;
}

/**
 * Tells `host` each new size of its box: its width, and its height when it fills the page; otherwise the box grows with
 * the frame's own height, which is no news to the screen.
 */
function watchSize(box, host) {
	let told = JSON.stringify(contextOf(box).containerDimensions);
	const watch = new ResizeObserver(() => {
		const { containerDimensions } = contextOf(box);
		const now = JSON.stringify(containerDimensions);
		if (now !== told) {
			told = now;
			host.changed({ containerDimensions });
		}
	});
	watch.observe(box);
	return watch;
}

/** Draws the screen `screen` said in `box`: a frame of its page, or its line of text. */
function draw(box, screen) {
	unmountScreen(box, false);
	if (!screen.renderer) {
		showLine(box, screen.fallback?.text ?? box.dataset.failed ?? "");
		return;
	}
	const frame = frameOf(box, screen.renderer);
	const drawing = { box, frame, src: box.dataset.screenSrc, layout: screen.layout };
	const host = screenHost({
		post: (message) => frame.contentWindow?.postMessage(message, "*"),
		context: () => contextOf(box),
		input: screen.input,
		result: screen.result,
		call: (name, args) => relay(drawing, name, args),
		// A box that fills the page keeps its height (app.css), whatever the screen's own.
		resize: (height) => {
			frame.style.height = `${height}px`;
		},
		// With no opener, `open` answers nothing either way: a blocked tab is the browser's to say.
		open: (url) => window.open(url, "_blank", "noopener,noreferrer"),
		// A panel's chip takes its messages to its conversation; no other screen sends any.
		...(box.dataset.screenMessage ? { message: (text) => messageFor(box, text) } : {}),
		host: HOST,
	});
	const watch = watchSize(box, host);
	mounted.set(box, { frame, host, watch, renderer: screen.renderer, calls: 0, waiting: false });
	box.replaceChildren(frame);
}

/** Whether a call's answer is a screen to draw: no error, and the screen's data. */
function isScreenResult(answer) {
	return typeof answer === "object" && answer !== null && answer.isError !== true && answer.structuredContent != null;
}

/** The screen `box` shows, at `asked`, read as the person left it: where they went in it, if anywhere. */
async function screenIn(box, asked) {
	const layout = layoutOf(box);
	const screen = await screenOf(asked, layout);
	if (screen.renderer || !layout) {
		return screen;
	}
	// Where the screen went is gone, its view renamed say: it is read as its chip showed it, and stays there. When it
	// cannot be drawn there either, the service away say, the next read goes back to where the person went.
	const first = await screenOf(asked);
	if (first.renderer && layouts.get(box) === layout) {
		layouts.delete(box);
	}
	return first;
}

/** Shows `screen` in `box`: in the frame that is there when it draws the same page, else in a new one. */
function show(box, screen) {
	const drawn = mounted.get(box);
	if (!drawn || !box.contains(drawn.frame)) {
		draw(box, screen);
		return;
	}
	if (!screen.layout && screen.renderer) {
		// A panel draws what its call kept, which never changes: the frame stays, an upload under way in it too, even when
		// the service names a newer page meanwhile.
		return;
	}
	if (screen.renderer !== drawn.renderer) {
		draw(box, screen);
	} else if (inFrame(drawn)) {
		// They may have gone into the frame while it was read.
		drawn.waiting = true;
	} else {
		drawn.host.update(screen.result);
	}
}

/** The pages that draw screens, by their address, which answered since this one loaded. */
const renderers = new Set();
/**
 * Rejects unless the page at `renderer`, which draws a screen, answers: the frame that loads it would show whatever a
 * proxy answers in its place, and say nothing of it.
 */
async function reach(renderer) {
	if (!renderers.has(renderer)) {
		await request(renderer, { method: "HEAD" }).then(answered);
		renderers.add(renderer);
	}
}

/** The screen of `box` read and drawn: once when it opens, again when it is laid out afresh. */
export async function mountScreen(box) {
	const asked = box.dataset.screenSrc;
	try {
		const screen = await screenIn(box, asked);
		if (screen.renderer) {
			await reach(screen.renderer);
		}
		// Another screen may have taken the box meanwhile, or the reader gone to another page: this one is read again as they
		// come back.
		if (box.dataset.screenSrc === asked && document.contains(box)) {
			show(box, screen);
		}
	} catch (error) {
		console.error("could not load the screen", error);
		if (box.dataset.screenSrc === asked && !mounted.has(box)) {
			showLine(box, box.dataset.failed ?? "");
		}
		fetchFailed(error);
	}
}

/**
 * After a button's call of the screen in `frame`, the `calls`-th answer it got, its screen read again and kept as what
 * the frame shows: the screen read the change itself, and a conversation's next snapshot does not hand it over again.
 * A read that another answer outdated, the screen's own layout after the call say, is dropped.
 */
async function settle(box, frame, calls) {
	try {
		const screen = await screenOf(box.dataset.screenSrc, layoutOf(box));
		const drawn = mounted.get(box);
		if (drawn?.frame === frame && drawn.calls === calls && screen.renderer === drawn.renderer) {
			drawn.host.known(screen.result);
		}
	} catch (error) {
		// The next layout reads it again.
		console.error("could not read the screen again after its call", error);
	}
}

/** The box's screen taken down: its frame told it goes, then removed; `empty` clears the box too. */
export function unmountScreen(box, empty = true) {
	const drawn = mounted.get(box);
	if (drawn) {
		drawn.host.teardown();
		drawn.watch.disconnect();
		drawn.frame.remove();
		mounted.delete(box);
	}
	if (empty) {
		box.replaceChildren();
	}
}

/**
 * The screen in `box` laid out again, as after a change its data may show: once the person leaves it, when they are in
 * it, and drawn now when it could not be before.
 */
export function relayoutScreen(box) {
	const drawn = mounted.get(box);
	// One that could not be drawn is tried again, as a drawn one is read again.
	if (drawn === undefined) {
		if (box.dataset.screenSrc) {
			mountScreen(box);
		}
		return;
	}
	if (inFrame(drawn)) {
		drawn.waiting = true;
	} else {
		mountScreen(box);
	}
}

/** The person is back on the page: a screen that waited for them to leave its frame is laid out again. */
function caughtUp() {
	for (const [box, drawn] of mounted) {
		if (drawn.waiting && !inFrame(drawn)) {
			drawn.waiting = false;
			mountScreen(box);
		}
	}
}
addEventListener("focus", caughtUp);
document.addEventListener("focusin", caughtUp);

// A frame's messages go to its own screen's host, and only those: any other window's are not a screen's, nor a frame
// that has an origin, which its sandboxed page never has.
addEventListener("message", (event) => {
	if (event.origin !== "null") {
		return;
	}
	for (const { frame, host } of mounted.values()) {
		if (event.source !== null && event.source === frame.contentWindow) {
			host.receive(event.data);
			return;
		}
	}
});

// Light or dark follows the page's own switch and the system's.
new MutationObserver(() => {
	for (const { host } of mounted.values()) {
		host.changed({ theme: theme() });
	}
}).observe(root, { attributes: true, attributeFilter: ["class"] });

// A page that opens on a screen, as an app's page does: drawn at once. Its frame goes with the page, since a browser
// loads a frame again once it moved; coming back, the screen is read where the person left it (`layouts`).
document.addEventListener("view:open", () => {
	for (const box of document.querySelectorAll(".screen[data-screen-src]")) {
		mountScreen(box);
	}
});
document.addEventListener("view:leave", () => {
	for (const box of mounted.keys()) {
		unmountScreen(box);
	}
});
