// A faux apps service, a stand-in for Cliquet, for local development and tests, beside the faux MCP server
// (`dev-mcp.ts`): with the faux model, the catalog's address `https://faux.invalid/apps/me/mcp` reaches this instead of
// the network. It lists the tools of Cliquet's person's endpoint, `/me/mcp`, as Cliquet names and marks them, the
// builder's after them as for an account that may build, keeps the family's apps in memory, runs a program's calls of
// an app's functions as Cliquet's `execute` would (`app.add_item(item="milk")`, one call a line), and draws its
// screens with a stand-in renderer: a page of inline script that speaks MCP Apps as Cliquet's renderer does, small
// enough to read; its file panel, for `ask_for_app_file`, sends a file in parts to `upload_app_file`, then says so. As Cliquet's, every call of a screen goes through `screen_call`, with the app and the role it was
// shown as: its button calls an action, then lays the screen out again as a call of kind `view`, with the view's
// arguments, which a filter changes; its link asks the host to open it. It never runs with a real model.
//
// The family's account is `family`. It has a shopping list and a draft it never published; Marie shared her recipes,
// which wait to be accepted. `build_app` publishes an app of the same shape under any name, when its program calls
// `builder.publish(…)`. A tool it no longer lists, after a test's `upgrade`, answers `Unknown tool`, as Cliquet's
// does. `fauxApps.calls` keeps every call, for a test to read.

import type { CallToolResult, ReadResourceResult, Tool } from "@earendil-works/pi-mcp";
import { APPS_SERVICE } from "../i18n.ts";
import { namePart, objectOf, ownerPart } from "./apps-model.ts";
import { APP_PAGE_TYPE, type McpConnection } from "./mcp.ts";

/** The address the faux Cliquet answers at: its person's endpoint. */
export const DEV_APPS_ENDPOINT = "https://faux.invalid/apps/me/mcp";

/** The faux account's login, which owns the apps `build_app` publishes. */
const LOGIN = "family";
/** The stand-in renderer's address: Cliquet names its renderer by a hash of its content. */
const DEV_RENDERER_URI = "ui://faux/screen-0000faux.html";
/** Where the stand-in screen's link goes. */
export const DEV_SCREEN_LINK = "https://faux.invalid/help";
/** The stand-in file panel's address, named by its content as Cliquet's is, and where its link goes. */
export const DEV_PANEL_URI = "ui://faux/file-0000faux.html";
const DEV_UPLOAD_LINK = "https://faux.invalid/upload";

/** One faux app: its description, its roles, its lines, and what each role may call. */
type FauxApp = { description: string; roles: string[]; items: { item: string; done: boolean }[]; readOnly?: boolean };

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };
const WRITES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const DESTROYS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
const APP = { type: "string", description: "The app, as list_apps names it, such as sam/budget." };
const ROLE = {
	anyOf: [{ type: "string" }, { type: "null" }],
	description: "The role to act as, one the person holds. Leave it out when they hold one.",
};
const ARGUMENTS = { anyOf: [{ type: "object" }, { type: "null" }], description: "Its arguments, as an object." };

const ENDPOINT_TOOLS: Tool[] = [
	{
		name: "list_apps",
		description: "List the apps the person may use, and the shares waiting for them.",
		inputSchema: { type: "object", properties: {} },
		annotations: READ_ONLY,
	},
	{
		name: "describe_app",
		description: "Describe one app: its instructions, and for one of the person's roles its functions and views.",
		inputSchema: { type: "object", properties: { app: APP, role: ROLE }, required: ["app"] },
		annotations: READ_ONLY,
	},
	{
		name: "execute",
		description: "Run a short Python program over one app's functions, as describe_app gives them.",
		inputSchema: {
			type: "object",
			properties: {
				app: APP,
				code: { type: "string", description: "The program." },
				role: ROLE,
				read_only: { type: "boolean", default: false },
				request_id: { anyOf: [{ type: "string" }, { type: "null" }] },
				remark: { anyOf: [{ type: "string", maxLength: 200 }, { type: "null" }] },
			},
			required: ["app", "code"],
		},
		annotations: DESTROYS,
	},
	{
		name: "show_app",
		description: "Show the person one of an app's views, as describe_app lists them: its first when none is named.",
		inputSchema: {
			type: "object",
			properties: {
				app: APP,
				view: { anyOf: [{ type: "string" }, { type: "null" }] },
				role: ROLE,
				arguments: ARGUMENTS,
			},
			required: ["app"],
		},
		annotations: READ_ONLY,
		_meta: { ui: { resourceUri: DEV_RENDERER_URI } },
	},
	{
		name: "screen_call",
		description: "Used by the screens show_app shows. Don't call it yourself.",
		inputSchema: {
			type: "object",
			properties: {
				app: { type: "string" },
				kind: { enum: ["action", "query", "view"], type: "string" },
				name: { type: "string" },
				arguments: ARGUMENTS,
				role: ROLE,
			},
			required: ["app", "kind", "name"],
		},
		annotations: WRITES,
		_meta: { ui: { visibility: ["app"] } },
	},
	{
		name: "ask_for_app_file",
		description: "Let the person upload a file an app's action takes, so you never copy it: it answers a reference.",
		inputSchema: {
			type: "object",
			properties: { app: APP, action: { type: "string", description: "The action." }, role: ROLE },
			required: ["app", "action"],
		},
		annotations: READ_ONLY,
		_meta: { ui: { resourceUri: DEV_PANEL_URI } },
	},
	{
		name: "upload_app_file",
		description: "Used by the panel ask_for_app_file shows. Don't call it yourself.",
		inputSchema: {
			type: "object",
			properties: {
				reference: { type: "string" },
				name: { type: "string" },
				size: { type: "integer" },
				offset: { type: "integer" },
				data: { type: "string" },
				upload: { anyOf: [{ type: "string" }, { type: "null" }] },
			},
			required: ["reference", "name", "size", "offset", "data"],
		},
		annotations: WRITES,
		_meta: { ui: { visibility: ["app"] } },
	},
	{
		name: "accept_share",
		description: "Accept an app someone shared with the person, as list_apps shows it waiting. Only when asked.",
		inputSchema: { type: "object", properties: { app: APP }, required: ["app"] },
		annotations: { ...WRITES, idempotentHint: true },
	},
	{
		name: "decline_share",
		description: "Decline an app someone shared with the person. Only when asked.",
		inputSchema: { type: "object", properties: { app: APP }, required: ["app"] },
		annotations: { ...DESTROYS, idempotentHint: true },
	},
	{
		name: "docs",
		description: "The builder's guides and examples.",
		inputSchema: { type: "object", properties: { topic: { anyOf: [{ type: "string" }, { type: "null" }] } } },
		annotations: READ_ONLY,
	},
	{
		name: "build_app",
		description: "Write a draft's files, then run a program over the builder's functions, such as builder.check().",
		inputSchema: {
			type: "object",
			properties: {
				app: APP,
				code: { anyOf: [{ type: "string" }, { type: "null" }] },
				files: { anyOf: [{ type: "object" }, { type: "null" }] },
			},
			required: ["app"],
		},
		annotations: DESTROYS,
	},
	{
		name: "delete_app",
		description: "Delete an app for good, with its data. Only when the person asks.",
		inputSchema: {
			type: "object",
			properties: { app: APP, confirm: { type: "string", description: "The app's name again." } },
			required: ["app", "confirm"],
		},
		annotations: { ...DESTROYS, idempotentHint: true },
	},
	{
		name: "create_token",
		description: "Make an API token for an agent. Only when the person asks.",
		inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
		annotations: WRITES,
	},
];

const INSTRUCTIONS = `${APPS_SERVICE} keeps the person's apps, and those others share with them: data in files, rules that always hold, and views. (The faux ${APPS_SERVICE}.)

The person may also build apps here, with build_app. Nothing is live until builder.publish(remark). (The faux builder.)`;

/** A result with a line of text and, when given, structured content. */
function answer(text: string, structured?: unknown, isError = false): CallToolResult {
	return {
		content: [{ type: "text", text }],
		...(structured === undefined ? {} : { structuredContent: structured }),
		...(isError ? { isError: true } : {}),
	};
}

const refused = (text: string) => answer(text, undefined, true);

/**
 * The stand-in file panel: MCP Apps' view side as Cliquet's file panel speaks it, small enough to read. It shows the
 * action its call asked a file for, sends the file the person chose to `upload_app_file` in parts, then sends the
 * person's message that it is in.
 */
export const DEV_PANEL_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Faux file panel</title></head>
<body>
<p id="lead">Waiting for the assistant…</p>
<input id="file" type="file"><button id="send" type="button">Upload</button>
<p id="said"></p>
<script>
(() => {
	let next = 0;
	let asked = null;
	const waiting = new Map();
	const send = (message) => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
	const request = (method, params) =>
		new Promise((resolve, reject) => {
			next += 1;
			waiting.set(next, { resolve, reject });
			send({ id: next, method, params });
		});
	window.addEventListener("message", (event) => {
		const message = event.data;
		if (message && message.id !== undefined && waiting.has(message.id)) {
			const { resolve, reject } = waiting.get(message.id);
			waiting.delete(message.id);
			message.error ? reject(new Error(message.error.message)) : resolve(message.result);
		} else if (message && message.method === "ui/notifications/tool-result") {
			asked = message.params.structuredContent;
			document.getElementById("lead").textContent = "A file for " + asked.action;
		}
	});
	const said = (text) => (document.getElementById("said").textContent = text);
	document.getElementById("send").addEventListener("click", async () => {
		const file = document.getElementById("file").files[0];
		if (!file || !asked) return;
		const part = 1024 * 1024;
		let offset = 0;
		let upload = null;
		try {
			for (;;) {
				const bytes = new Uint8Array(await file.slice(offset, offset + part).arrayBuffer());
				const data = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
				const call = { reference: asked.reference, name: file.name, size: file.size, offset, data };
				if (upload) call.upload = upload;
				const result = await request("tools/call", { name: "upload_app_file", arguments: call });
				if (result.isError) throw new Error(result.content[0].text);
				if (result.structuredContent.done) break;
				upload = result.structuredContent.upload;
				offset = result.structuredContent.received;
			}
			said("Uploaded.");
			await request("ui/message", {
				role: "user",
				content: [{ type: "text", text: "I uploaded " + file.name + " for " + asked.action + "." }],
			});
		} catch (error) {
			said("Refused: " + error.message);
		}
	});
	request("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "Faux file panel", version: "1" } }).then(
		() => send({ method: "ui/notifications/initialized" }),
	);
})();
</script>
</body>
</html>
`;

/**
 * The stand-in renderer: MCP Apps' view side, drawing a faux screen's rows, each with a button that calls an action
 * through `screen_call`, a filter that lays the screen out again through it as a call of kind `view`, and a link the
 * host opens. Every call names what the screen's `relay.fixed` gives: the app, and the role it was shown as.
 */
export const DEV_RENDERER_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Faux screens</title>
<style>
body { font: 14px system-ui, sans-serif; margin: 0; padding: 12px; background: #fff; color: #111; }
body.dark { background: #18181b; color: #f4f4f5; }
ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
li { display: flex; gap: 8px; align-items: center; justify-content: space-between; }
.done { text-decoration: line-through; opacity: 0.6; }
button { font: inherit; }
</style>
</head>
<body>
<div id="root">Loading…</div>
<script>
(() => {
	let next = 0;
	let shown = null;
	const waiting = new Map();
	const send = (message) => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
	const request = (method, params) =>
		new Promise((resolve, reject) => {
			next += 1;
			waiting.set(next, { resolve, reject });
			send({ id: next, method, params });
		});
	const notify = (method, params) => send({ method, params });
	const root = document.getElementById("root");
	const sized = () => notify("ui/notifications/size-changed", { height: Math.ceil(document.documentElement.getBoundingClientRect().height) });
	const theme = (context) => {
		if (context && context.theme) document.body.classList.toggle("dark", context.theme === "dark");
		if (context && context.locale) document.documentElement.lang = context.locale;
	};
	const say = (text) => {
		const said = document.createElement("p");
		said.className = "said";
		said.textContent = text;
		root.append(said);
		sized();
	};
	/** A call of the screen's app through screen_call: an action, a query or a view, by name. */
	const call = (kind, name, args) =>
		request("tools/call", { name: "screen_call", arguments: { ...shown.relay.fixed, kind, name, arguments: args } });
	/** The screen laid out again as a call of kind view, with these arguments; what it says kept on the page. */
	const layOut = async (args) => {
		const result = await call("view", shown.view, args);
		if (result.isError) throw new Error((result.content && result.content[0] && result.content[0].text) || "refused");
		const kept = [...root.querySelectorAll(".said")];
		draw(result.structuredContent);
		root.append(...kept);
		sized();
	};
	const draw = (screen) => {
		shown = screen;
		root.textContent = "";
		const title = document.createElement("h1");
		title.textContent = screen.title;
		title.style.fontSize = "16px";
		const filter = document.createElement("button");
		filter.type = "button";
		filter.className = "filter";
		filter.textContent = screen.arguments.show === "open" ? "Show all" : "Show open only";
		filter.addEventListener("click", () =>
			layOut({ show: screen.arguments.show === "open" ? "all" : "open" }).catch((error) => say("Refused: " + error.message)),
		);
		const link = document.createElement("a");
		link.href = screen.link;
		link.className = "help";
		link.textContent = "Help";
		link.addEventListener("click", (event) => {
			event.preventDefault();
			request("ui/open-link", { url: screen.link }).then(() => say("Opened."), (error) => say("Refused: " + error.message));
		});
		const list = document.createElement("ul");
		for (const row of screen.rows) {
			const line = document.createElement("li");
			const label = document.createElement("span");
			label.textContent = row.label;
			if (row.done) label.className = "done";
			line.append(label);
			if (row.call) {
				const button = document.createElement("button");
				button.type = "button";
				button.className = "tap";
				button.textContent = row.action;
				button.addEventListener("click", async () => {
					button.disabled = true;
					try {
						const result = await call("action", row.call.name, row.call.arguments);
						say((result.content && result.content[0] && result.content[0].text) || "");
						await layOut(shown.arguments);
					} catch (error) {
						say("Refused: " + error.message);
					}
					button.disabled = false;
				});
				line.append(button);
			}
			list.append(line);
		}
		root.append(title, filter, link, list);
		sized();
	};
	window.addEventListener("message", (event) => {
		if (event.source !== window.parent) return;
		const message = event.data;
		if (!message || message.jsonrpc !== "2.0") return;
		if (message.method === undefined && waiting.has(message.id)) {
			const { resolve, reject } = waiting.get(message.id);
			waiting.delete(message.id);
			if (message.error) reject(new Error(message.error.message));
			else resolve(message.result);
		} else if (message.method === "ui/notifications/tool-result") {
			draw(message.params.structuredContent);
		} else if (message.method === "ui/notifications/host-context-changed") {
			theme(message.params);
		}
	});
	request("ui/initialize", { appInfo: { name: "faux", version: "1" }, appCapabilities: {}, protocolVersion: "2026-01-26" }).then((result) => {
		theme(result.hostContext);
		notify("ui/notifications/initialized", {});
	});
})();
</script>
</body>
</html>
`;

/** A call the faux Cliquet received: the tool, and its arguments as they arrived. */
type FauxCall = { tool: string; args: Record<string, unknown> };

/** An app as the faux Cliquet keeps it, and whether it is a draft never published. */
type Kept = FauxApp & { draft?: boolean };

/**
 * The faux Cliquet's apps as they start: the family's shopping list and a draft never published, and Marie's recipes
 * waiting.
 */
function startingApps(): { apps: Map<string, Kept>; waiting: Map<string, FauxApp & { role: string }> } {
	return {
		apps: new Map<string, Kept>([
			[
				`${LOGIN}/shopping`,
				{
					description: "The shopping list: what to buy, ticked once bought.",
					roles: ["member"],
					items: [{ item: "bread", done: false }],
				},
			],
			[`${LOGIN}/chores`, { description: "A draft of chores.", roles: [], items: [], draft: true }],
		]),
		waiting: new Map([
			[
				"marie/recipes",
				{
					description: "Marie's recipes.",
					roles: ["reader"],
					role: "reader",
					readOnly: true,
					items: [{ item: "Ratatouille", done: false }],
				},
			],
		]),
	};
}

/** A program's calls of the app's functions, one a line: `app.<name>("…")` or `app.<name>(item="…")`. */
const CALL = /\bapp\.(\w+)\(\s*(?:item\s*=\s*)?(?:"([^"]*)"|'([^']*)')?\s*\)/g;

/** Where Cliquet's first version kept its builder, which Cliquet no longer serves. */
const FIRST_BUILDER = "https://faux.invalid/apps/builder/mcp";

/** The tools Cliquet's first version listed, which a catalog read then still holds: its endpoint's, then its builder's. */
const firstTools = (names: string[]): Tool[] =>
	names.map((name) => ({ name, description: `The first version's ${name}.`, inputSchema: { type: "object" } }));
const FIRST_ENDPOINT_TOOLS = firstTools(["list_my_apps", "open_app", "read", "write", "show", "accept_share"]);
const FIRST_BUILDER_TOOLS = firstTools(["read_guide", "create_app", "check_app", "publish"]);

/**
 * A new version of the faux Cliquet, for a test: its tools as `tools` changes them, its guidance, and how long it takes
 * to list them, as a slow network would.
 */
type Version = { tools?: (tools: Tool[]) => Tool[]; instructions?: string; listsAfterMs?: number };

/** The faux Cliquet: one family's apps in memory, reached by the person's endpoint. */
function fauxAppsService() {
	let { apps, waiting } = startingApps();
	const calls: FauxCall[] = [];
	/** Whether it answers as Cliquet's first version did, for a test of a catalog read then. */
	let first = false;
	/** A new version of the service, for a test (`Version`). */
	let version: Version = {};
	/** A tool whose calls wait, for a test, until it lets them go. */
	let held: { tool: string; until: Promise<void> } | undefined;

	/** The published app a call names, owner/name or a name alone, among the account's. */
	const find = (given: unknown): [string, Kept] | undefined => {
		const name = typeof given === "string" ? given.trim() : "";
		const id = name.includes("/") ? name : [...apps.keys()].find((key) => key.endsWith(`/${name}`));
		const app = id === undefined ? undefined : apps.get(id);
		return id === undefined || app === undefined || app.draft === true ? undefined : [id, app];
	};
	const missing = (given: unknown) =>
		refused(`There is no app ${String(given)} for you. Call list_apps to see the apps you may use.`);
	const own = (id: string) => id.startsWith(`${LOGIN}/`);

	/**
	 * A faux screen, laid out with `args`: its rows, all or the open ones only, each with the action its button calls,
	 * and the relay every call of it goes through.
	 */
	const screenOf = (id: string, app: FauxApp, role: string | undefined, args: { show: "all" | "open" }) => ({
		screen: 1,
		app: namePart(id),
		view: "list",
		title: id,
		arguments: args,
		relay: { routes: {}, fixed: { app: id, ...(role === undefined ? {} : { role }) } },
		link: DEV_SCREEN_LINK,
		rows: app.items
			.filter((row) => args.show === "all" || !row.done)
			.map((row) => ({
				label: row.item,
				done: row.done,
				...(app.readOnly
					? {}
					: { action: row.done ? "Untick" : "Tick", call: { name: "tick_item", arguments: { item: row.item } } }),
			})),
	});

	/** View `list` of app `id` laid out with `inner`, or why not. */
	function shown(id: string, app: FauxApp, role: string | undefined, inner: Record<string, unknown>): CallToolResult {
		const show = inner.show ?? "all";
		if ((show !== "all" && show !== "open") || Object.keys(inner).some((key) => key !== "show")) {
			return refused(`list takes show, "all" or "open", and nothing else.`);
		}
		const result = answer(
			`The person now sees the screen 'list': The ${id} screen.\n\nDon't repeat what it shows. To answer a question about the data, call the app's queries in a program.`,
			screenOf(id, app, role, { show }),
		);
		return { ...result, _meta: { "cliquet/bar": { host: "assistant", title: id } } };
	}

	/** Action `name` of app `app` on `item`: the line it adds or the tick it toggles, or why it is refused. */
	function act(app: FauxApp, name: string, item: string): string | undefined {
		if (item === "") {
			return "an item needs a name.";
		}
		if (name === "add_item") {
			if (app.items.some((row) => row.item === item)) {
				return `${item} is already on the list.`;
			}
			app.items.push({ item, done: false });
			return undefined;
		}
		const row = app.items.find((one) => one.item === item);
		if (row === undefined) {
			return `${item} is not on the list.`;
		}
		// A tick toggles, so a screen always has a button to tap.
		row.done = !row.done;
		return undefined;
	}

	/** A program run over app `app`: each of its calls in order, all kept as one change or none. */
	function run(id: string, app: Kept, code: string, readOnly: boolean): CallToolResult {
		const before = structuredClone(app.items);
		const printed: string[] = [];
		let changed = false;
		for (const [, name = "", double, single] of code.matchAll(CALL)) {
			const item = (double ?? single ?? "").trim();
			if (name === "items") {
				printed.push(JSON.stringify(app.items));
				continue;
			}
			if (name !== "add_item" && name !== "tick_item") {
				app.items = before;
				return refused(
					`AttributeError: ${id} has no function ${name}. Call describe_app again: the app may have changed.`,
				);
			}
			if (readOnly || app.readOnly) {
				app.items = before;
				return refused(`Refused: ${name} changes data, and this program may only read.`);
			}
			const why = act(app, name, item);
			if (why !== undefined) {
				app.items = before;
				return refused(`Refused: ${why} Nothing was kept.`);
			}
			changed = true;
		}
		const commit = changed ? `faux${calls.length}` : null;
		const data = { result: null, data_version: `v${calls.length}`, commit };
		const said = changed ? `Committed ${commit}, changing items.json.` : "Read the data: nothing was kept.";
		return answer(
			[JSON.stringify(data), said, ...(printed.length > 0 ? ["Printed:", ...printed] : [])].join("\n"),
			data,
		);
	}

	/** One call of the person's endpoint. */
	function endpoint(name: string, args: Record<string, unknown>): CallToolResult {
		if (name === "ask_for_app_file") {
			const reference = `faux-file-${calls.length}`;
			const asked = {
				app: String(args.app ?? ""),
				action: String(args.action ?? ""),
				argument: "file",
				reference,
				link: `${DEV_UPLOAD_LINK}?reference=${reference}`,
				limit: 5_000_000,
			};
			return answer(JSON.stringify(asked), asked);
		}
		if (name === "upload_app_file") {
			const size = Number(args.size);
			const received = Number(args.offset) + atob(String(args.data ?? "")).length;
			return received >= size
				? answer("Uploaded.", { done: true, name: String(args.name ?? ""), reference: args.reference })
				: answer("Part taken.", { done: false, upload: "faux-upload", received });
		}
		if (name === "list_apps") {
			const data = {
				apps: [...apps].map(([id, app]) => ({
					app: id,
					owner: id.slice(0, id.indexOf("/")),
					description: app.description,
					roles: app.draft === true ? null : app.roles,
					...(app.draft === true ? {} : { page: `https://faux.invalid/apps/apps/${id}` }),
					...(own(id) ? { published: app.draft !== true, changed: false } : {}),
				})),
				waiting: [...waiting].map(([id, share]) => ({
					app: id,
					owner: id.slice(0, id.indexOf("/")),
					role: share.role,
				})),
				console: "https://faux.invalid/apps/",
			};
			return answer(`Call describe_app on an app before you use it.\n\n${JSON.stringify(data)}`, data);
		}
		if (name === "accept_share" || name === "decline_share") {
			const id = String(args.app ?? "");
			const share = waiting.get(id);
			if (share === undefined) {
				return refused(`Nothing of ${id} waits for you. Call list_apps to see what does.`);
			}
			waiting.delete(id);
			if (name === "decline_share") {
				return answer(`You declined ${id}. It gives the person nothing.`, { app: id });
			}
			apps.set(id, share);
			return answer(`You accepted ${id}, as ${share.role}. Call describe_app to see how to use it.`, {
				app: id,
				roles: [share.role],
			});
		}
		if (name === "docs") {
			return answer(
				"The faux guide: write app.py with build_app, check it with builder.check(), then builder.publish(remark).",
			);
		}
		if (name === "build_app") {
			return built(args);
		}
		if (name === "delete_app") {
			return deleted(args);
		}
		if (name === "create_token") {
			return answer("A token, made.", { name: args.name });
		}
		const found = find(args.app);
		if (found === undefined) {
			return missing(args.app);
		}
		const [id, app] = found;
		// As Cliquet's: the role named, or the only one held; one who holds several names one.
		const given = typeof args.role === "string" && args.role !== "" ? args.role : undefined;
		if (given === undefined && app.roles.length > 1) {
			return refused(`Name your role in ${id}: you hold ${app.roles.join(" and ")}.`);
		}
		if (given !== undefined && !app.roles.includes(given)) {
			return refused(`You don't hold the role ${given} in ${id}. You hold ${app.roles.join(" and ") || "none"}.`);
		}
		const role = given ?? app.roles[0];
		if (name === "describe_app") {
			const functions = app.readOnly
				? "app.items() -> list: The items, ticked or not."
				: "app.add_item(item: str): Add an item.\napp.tick_item(item: str): Tick an item once done.\napp.items() -> list: The items, ticked or not.";
			const data = {
				app: id,
				role: role ?? null,
				roles: app.roles,
				description: app.description,
				instructions: `Keep ${id} tidy.`,
				call: { app: id, ...(role === undefined ? {} : { role }) },
				functions,
				views: [{ name: "list", title: "The list", description: `The ${id} screen.`, inputSchema: { type: "object" } }],
			};
			return answer(`${id}.\n\nKeep ${id} tidy.\n\n${functions}`, data);
		}
		if (name === "execute") {
			return run(id, app, String(args.code ?? ""), args.read_only === true);
		}
		const inner = objectOf(args.arguments) ?? {};
		if (name === "show_app") {
			const view = typeof args.view === "string" && args.view !== "" ? args.view : "list";
			return view === "list"
				? shown(id, app, role, inner)
				: refused(
						`${id} has no view '${view}'. Its views are list. The app may have changed: call describe_app again.`,
					);
		}
		if (name === "screen_call") {
			const called = String(args.name ?? "");
			if (args.kind === "view") {
				return called === "list" ? shown(id, app, role, inner) : refused(`${id} has no view '${called}'.`);
			}
			if (args.kind === "query") {
				return called === "items"
					? answer(JSON.stringify(app.items), { result: app.items })
					: refused(`${id} has no query '${called}'.`);
			}
			if (app.readOnly || (called !== "add_item" && called !== "tick_item")) {
				return refused(`${id} has no action '${called}' for you.`);
			}
			const why = act(app, called, typeof inner.item === "string" ? inner.item.trim() : "");
			return why === undefined
				? answer(`Done. Committed faux${calls.length}, changing items.json.`, {
						commit: `faux${calls.length}`,
						result: null,
					})
				: refused(`Refused: ${why}`);
		}
		return refused(`There is no tool ${name}.`);
	}

	/** The account's own app a builder's call names, owner/name or a name alone, or why not. */
	function ownName(given: unknown): string | CallToolResult {
		const app = typeof given === "string" ? given.trim() : "";
		const owner = ownerPart(app) ?? LOGIN;
		const name = namePart(app);
		if (name === "") {
			return refused("Name the app.");
		}
		return owner === LOGIN ? name : refused(`Only ${owner} builds ${app}.`);
	}

	/** A `build_app`: its draft written, and published when its program calls `builder.publish(…)`. */
	function built(args: Record<string, unknown>): CallToolResult {
		const name = ownName(args.app);
		if (typeof name !== "string") {
			return name;
		}
		const id = `${LOGIN}/${name}`;
		const code = typeof args.code === "string" ? args.code : "";
		if (!/\bpublish\s*\(/.test(code)) {
			if (!apps.has(id)) {
				apps.set(id, { description: `The ${name} list.`, roles: [], items: [], draft: true });
			}
			return answer(`The draft of ${name} is written and checked.`);
		}
		const before = apps.get(id);
		apps.set(id, { ...(before ?? { items: [] }), description: `The ${name} list.`, roles: ["member"], draft: false });
		return answer(`Published ${name}.`);
	}

	/** A `delete_app` of one of the account's own apps, confirmed with its name. */
	function deleted(args: Record<string, unknown>): CallToolResult {
		const name = ownName(args.app);
		if (typeof name !== "string") {
			return name;
		}
		if (args.confirm !== name) {
			return refused(`To delete ${name}, pass confirm=${JSON.stringify(name)}.`);
		}
		if (!apps.delete(`${LOGIN}/${name}`)) {
			return refused(`There is no app ${name}.`);
		}
		return answer(`Deleted ${name} and its data.`, { app: name, deleted: true });
	}

	/** The tools the endpoint lists now. */
	function listed(): Tool[] {
		const tools = structuredClone(first ? FIRST_ENDPOINT_TOOLS : ENDPOINT_TOOLS);
		return version.tools?.(tools) ?? tools;
	}

	/** A connection to the person's endpoint. */
	function connection(): McpConnection {
		// A call on a connection closed while it ran gets no answer, as over the network.
		let closed = false;
		return {
			instructions: version.instructions ?? INSTRUCTIONS,
			listTools: async () => {
				if (version.listsAfterMs !== undefined) {
					await new Promise((resolve) => setTimeout(resolve, version.listsAfterMs));
				}
				return listed();
			},
			callTool: async (name, args = {}) => {
				calls.push({ tool: name, args: structuredClone(args) });
				// As Cliquet's MCP server answers a tool it does not list, one a new version renamed or dropped.
				if (!first && !listed().some((tool) => tool.name === name)) {
					return refused(`Unknown tool: '${name}'`);
				}
				if (held?.tool === name) {
					await held.until;
				}
				if (closed) {
					throw new Error("the connection closed while the call ran");
				}
				return endpoint(name, args);
			},
			readResource: async (uri): Promise<ReadResourceResult> => {
				if (uri === DEV_PANEL_URI) {
					return { contents: [{ uri, mimeType: APP_PAGE_TYPE, text: DEV_PANEL_HTML }] };
				}
				if (uri !== DEV_RENDERER_URI) {
					throw new Error(`there is no resource ${uri}`);
				}
				return { contents: [{ uri, mimeType: APP_PAGE_TYPE, text: DEV_RENDERER_HTML }] };
			},
			close: async () => {
				closed = true;
			},
		};
	}

	/** The first version's builder, while it answers as that version; now, it is gone. */
	function builderConnection(): McpConnection {
		const gone = async (): Promise<never> => {
			throw new Error("410 Gone: the builder is on the person's endpoint now");
		};
		return {
			listTools: async () => (first ? structuredClone(FIRST_BUILDER_TOOLS) : gone()),
			callTool: async () => (first ? answer("Done.") : gone()),
			readResource: gone,
			close: async () => undefined,
		};
	}

	return {
		calls,
		connection,
		/** The connection for a catalog address, when it is the faux Cliquet's, or its first version's builder. */
		connectionFor(address: string): (() => Promise<McpConnection>) | undefined {
			const url = new URL(address);
			const at = `${url.origin}${url.pathname}`;
			if (at === FIRST_BUILDER) {
				return async () => builderConnection();
			}
			return at === DEV_APPS_ENDPOINT ? async () => connection() : undefined;
		},
		/**
		 * List the tools as `tools` changes them, and say `instructions`, as a new version of the service would, for the
		 * connections opened after it.
		 */
		upgrade(next: Version) {
			version = next;
		},
		/** Hold the calls of tool `tool` until the function returned is called. */
		hold(tool: string): () => void {
			let release: () => void = () => undefined;
			held = {
				tool,
				until: new Promise<void>((resolve) => {
					release = resolve;
				}),
			};
			return () => {
				held = undefined;
				release();
			};
		},
		/** Answer as Cliquet's first version did, with its tools' names and its builder, or as Cliquet now. */
		asFirstVersion(on: boolean) {
			first = on;
		},
		/** App `id` added to the account's, as when it was shared and accepted. */
		add(id: string, app: FauxApp) {
			apps.set(id, app);
		},
		/** Start again from the starting apps, with no call kept. */
		reset() {
			({ apps, waiting } = startingApps());
			calls.length = 0;
			first = false;
			version = {};
			held = undefined;
		},
	};
}

/** The one faux Cliquet of the process, which the app reaches with the faux model and a test reads. */
export const fauxApps = fauxAppsService();
