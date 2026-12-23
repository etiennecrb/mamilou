// The host's side of MCP Apps (`io.modelcontextprotocol/ui`), for one screen: what any MCP server's screens need, and
// nothing of a server in particular. The screen's page, in its frame, speaks JSON-RPC 2.0 over postMessage. It
// initializes, and is told the look of the page (light or dark, the language, the width); then it gets the call's
// arguments and its result, which holds the screen to draw; it says how tall it is; its buttons call tools, which the
// host sends on; and its links ask the host to open them. What it tells the model of itself is taken and dropped: the
// model learns of a screen from the call that showed it; but where the page gives `message`, a message the screen sends
// for the person, a panel's "the file is in" say, goes to the conversation as the app's. Anything else it asks is
// refused. No DOM: app/screens.js gives it the frame and the page.
//
// From the result on, the screen keeps what it shows in its own state, what the person is typing included, and reads
// its app again itself after a button's call. A result handed to it again starts that state over, so the host hands one
// only when the screen's data changed elsewhere, as when the assistant wrote to its app.

/** `value` as a web, mail or phone address a link may open, or `undefined`. */
function openable(value) {
	if (typeof value !== "string") {
		return undefined;
	}
	try {
		const url = new URL(value);
		return OPENABLE.has(url.protocol) ? url.href : undefined;
	} catch {
		return undefined;
	}
}

/** The text of a screen's `ui/message`: the person's role, its text parts joined; `undefined` for anything else. */
function messageText(params) {
	if (params?.role !== "user" || !Array.isArray(params.content)) {
		return undefined;
	}
	const parts = params.content.filter((part) => part?.type === "text" && typeof part.text === "string");
	const text = parts
		.map((part) => part.text)
		.join("\n")
		.trim();
	return parts.length === params.content.length && text !== "" ? text : undefined;
}

/** The protocol versions of MCP Apps this host speaks, its own first. */
const VERSIONS = ["2026-01-26", "2025-11-21"];

/** The addresses a screen's link may open: on the web, a mail, or a phone number, as Cliquet lets an app link them. */
const OPENABLE = new Set(["https:", "http:", "mailto:", "tel:"]);

/** JSON-RPC's codes: a method this host does not offer, and a call the server or the app refused. */
const NOT_OFFERED = -32601;
const REFUSED = -32000;

const reasonOf = (error) => error?.message ?? String(error);

/** The tallest a screen grows, in pixels: past it, its page scrolls inside its frame. */
export const SCREEN_MAX_HEIGHT = 8000;

/**
 * The host of one screen. `post` sends a message to its frame; `context()` is the page's look now; `input` the
 * arguments it was shown with and `result` the call's result; `call(name, args)` sends one of its buttons' calls on and
 * resolves with the result; `resize(height)` gives it the height it asks for; `open(url)` opens a web, mail or phone
 * address it links to; `message(text)`, when given, sends the screen's message to the conversation, and resolves once
 * it went. What it gives back takes the frame's messages (`receive`), a screen laid out again (`update`), what the
 * screen read itself (`known`) and a change of the page's look (`changed`).
 */
export function screenHost({ post, context, input, result, call, resize, open, host, message: tell }) {
	let ready = false;
	/** The result the screen shows, as JSON: handed to it, or read again by the screen itself. */
	let shown = JSON.stringify(result ?? null);
	let handed = result;
	const refuse = (id, code, message) => post({ jsonrpc: "2.0", id, error: { code, message } });
	const notify = (method, params) => post({ jsonrpc: "2.0", method, params });
	const deliver = () => {
		notify("ui/notifications/tool-input", { arguments: input ?? {} });
		notify("ui/notifications/tool-result", handed);
	};

	/** What the frame says in passing, which gets no answer. */
	const notifications = {
		"ui/notifications/initialized": () => {
			ready = true;
			deliver();
		},
		"ui/notifications/size-changed": (params) => {
			const height = Number(params?.height);
			if (Number.isFinite(height) && height >= 0) {
				resize(Math.min(Math.ceil(height), SCREEN_MAX_HEIGHT));
			}
		},
	};

	/** What the frame may ask: each gives the answer, at once or later, or fails with why it is refused. */
	const requests = {
		"ui/initialize": (params) => ({
			protocolVersion: VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS[0],
			hostInfo: host,
			hostCapabilities: { serverTools: {}, ...(tell ? { message: { text: {} } } : {}) },
			hostContext: context(),
		}),
		ping: () => ({}),
		"ui/update-model-context": () => ({}),
		"ui/open-link": (params) => {
			const url = openable(params?.url);
			if (url === undefined) {
				throw new Error("Only a web, mail or phone address opens.");
			}
			open(url);
			return {};
		},
		"tools/call": (params) => {
			if (typeof params?.name !== "string") {
				throw new Error("A tool call names its tool.");
			}
			return call(params.name, params.arguments ?? {});
		},
	};
	if (tell) {
		requests["ui/message"] = async (params) => {
			const text = messageText(params);
			if (text === undefined) {
				throw new Error("A message is the person's, in text.");
			}
			try {
				await tell(text);
				return {};
			} catch (error) {
				// One that could not go is an answer, which the screen shows.
				return { isError: true, content: [{ type: "text", text: reasonOf(error) }] };
			}
		};
	}

	/** Answers the frame's request `id`. */
	async function answer(id, method, params) {
		if (!Object.hasOwn(requests, method)) {
			refuse(id, NOT_OFFERED, `${method} is not offered here.`);
			return;
		}
		try {
			post({ jsonrpc: "2.0", id, result: await requests[method](params) });
		} catch (error) {
			refuse(id, REFUSED, reasonOf(error));
		}
	}

	return {
		/** One message from the frame: a request, which is answered, or a notification. */
		receive(message) {
			// One with no method answers a request of the host's: it sends none it waits on.
			if (message?.jsonrpc !== "2.0" || typeof message.method !== "string") {
				return;
			}
			const { id, method, params } = message;
			if (Object.hasOwn(notifications, method)) {
				notifications[method](params);
			} else if (typeof id === "string" || typeof id === "number") {
				answer(id, method, params);
			}
		},
		/**
		 * The screen laid out again from `next`, its result read again: handed to it, at once when it initialized, only
		 * when it differs from what it shows. Says whether it differed.
		 */
		update(next) {
			const json = JSON.stringify(next ?? null);
			if (json === shown) {
				return false;
			}
			shown = json;
			handed = next;
			if (ready) {
				deliver();
			}
			return true;
		},
		/** `next` is what the screen shows already, as once a button's call went and it read its app again itself. */
		known(next) {
			shown = JSON.stringify(next ?? null);
			handed = next;
		},
		/** The page's look changed: only what changed. */
		changed(changes) {
			if (ready) {
				notify("ui/notifications/host-context-changed", changes);
			}
		},
		/** The frame is about to go: the screen may tidy up, and nothing it says after counts. */
		teardown() {
			if (ready) {
				post({ jsonrpc: "2.0", id: "teardown", method: "ui/resource-teardown", params: {} });
			}
			ready = false;
		},
	};
}
