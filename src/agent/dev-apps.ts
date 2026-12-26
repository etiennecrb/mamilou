// A faux apps service, a stand-in for Cliquet in embed mode, for local development and tests, beside the faux MCP
// server (`dev-mcp.ts`). It keeps accounts, groups, tokens and apps in memory, and answers two ways, as Cliquet does:
// its embed API (`fetch`), where the embedding app makes each person's account, the family's group and their tokens,
// and the person's endpoint, `/me/mcp`, as one token (`connectionAs`): a token for everywhere acts as its person, one
// limited to a group reaches only the group's apps, builds only the apps it started for the group, and lists only the
// tools Cliquet opens to it. Every change goes in the app's history with its login, its token's name and its remark.
//
// Its tools are those of Cliquet's person's endpoint, as Cliquet names and marks them, the builder's after them for an
// account that may build. It runs a program's calls of an app's functions as Cliquet's `execute` would
// (`app.add_item(item="milk")`, one call a line), and draws its screens with a stand-in renderer: a page of inline
// script that speaks MCP Apps as Cliquet's renderer does, small enough to read; its file panel, for
// `ask_for_app_file`, sends a file in parts to `upload_app_file`, then says so. As Cliquet's, every call of a screen
// goes through `screen_call`, with the app and the role it was shown as: its button calls an action, then lays the
// screen out again as a call of kind `view`, with the view's arguments, which a filter changes; its link asks the host
// to open it. It never runs with a real model.
//
// `fauxApps`, the process's own, is seeded: the family's account is `family`, with a shopping list and a draft it never
// published. A dev instance with no CLIQUET_URL has it as the deployment's own Cliquet (`devCliquet`). Its family's own
// connection, with no token, at `DEV_APPS_ENDPOINT`, is how the catalog's address `https://faux.invalid/apps/me/mcp`
// reached it before embed mode. `build_app` publishes an app of the same shape under any name, when its program calls
// `builder.publish(…)`. A tool it no longer lists, after a test's `upgrade`, answers `Unknown tool`, as Cliquet's does.
// `calls` keeps every call, and `callers` who made it, for a test to read.

import { randomBytes } from "node:crypto";
import {
	type CallToolResult,
	McpAuthRequiredError,
	McpHttpError,
	type ReadResourceResult,
	type Tool,
} from "@earendil-works/pi-mcp";
import { namePart, objectOf, ownerPart } from "../extensions/cliquet-apps/apps-model.ts";
import type { CliquetSetup } from "../extensions/cliquet-apps/cliquet.ts";
import { APPS_SERVICE } from "../i18n.ts";
import { APP_PAGE_TYPE, type McpConnection } from "../shared/mcp-connection.ts";

/** The address the faux Cliquet answers at: its person's endpoint. */
export const DEV_APPS_ENDPOINT = "https://faux.invalid/apps/me/mcp";

/** The seeded family account's login, which the family's own connection acts as. */
const LOGIN = "family";
/** The stand-in renderer's address: Cliquet names its renderer by a hash of its content. */
const DEV_RENDERER_URI = "ui://faux/screen-0000faux.html";
/** Where the stand-in screen's link goes. */
const DEV_SCREEN_LINK = "https://faux.invalid/help";
/** The stand-in file panel's address, named by its content as Cliquet's is, and where its link goes. */
const DEV_PANEL_URI = "ui://faux/file-0000faux.html";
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

/** Who made a call, by its index in `calls`: the login, and its token's name, `null` on the family's own connection. */
type FauxCaller = { tool: string; login: string; token: string | null };

/**
 * One change in an app's history, as `cliquet.history()` lists it: who made it, as which role, what it called, the
 * remark it was sent with, and `agent`, the name of the token it came with (`embed: <name>`), `null` without one.
 */
export type FauxChange = {
	commit: string;
	login: string;
	role: string | null;
	action: string;
	remark: string | null;
	agent: string | null;
};

/**
 * An app as the faux Cliquet keeps it: its owner, who holds every role it declares, whether it is a draft never
 * published, the group a token limited to it started it for, and its history, oldest first.
 */
type Kept = FauxApp & { owner: string; draft?: boolean; forGroup?: string; history: FauxChange[] };

/**
 * An account: its login; its email, `null` for one imported with none, which the embed API's first `PUT` gives it,
 * and for a deleted one; whether it may build, whether the embed API made it, and whether it was deleted, its login
 * kept.
 */
type Person = { login: string; email: string | null; builds: boolean; embedded: boolean; deleted: boolean };

/** A token the embed API minted: for everywhere, or limited to a group or to apps. */
type Token = {
	id: string;
	secret: string;
	login: string;
	name: string;
	group: string | null;
	apps: { app: string; role: string | null }[] | null;
	createdAt: string;
	expiresAt: string | null;
	lastUsedAt: string | null;
	revoked: boolean;
};

/** A group the embed API made: its members, each with when they joined, and its apps, each under a role. */
type Group = { name: string; members: Map<string, string>; shares: { app: string; role: string | null }[] };

/** Whom a connection acts as: a login, and the token it was opened with; none on the family's own connection. */
type Caller = { login: string; token?: Token };

/**
 * An app as one caller reaches it: the roles they hold in it, those it no longer declares included, the groups it comes
 * through, whether it is theirs to use, and whether they hold it under no role, all an app that declares none opens
 * with.
 */
type Reached = { app: Kept; roles: string[]; groups: string[]; usable: boolean; noRole: boolean };

/** Cliquet's own names, which no login or group may have, and the logins' rules (`identity.py`). */
const RESERVED = new Set(
	"about account admin api app apps auth build builder callback console embed help healthz home login logout manage mcp me new root settings shares sharing static cliquet support system tokens welcome well-known".split(
		" ",
	),
);
const LOGIN_SHAPE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/** What an app's name can be (`APP_NAME` in `db.py`), 45 characters at most today (`MAX_APP_NAME` in `tools.py`). */
const APP_NAME = /^[a-z][a-z0-9_-]{0,44}$/;

/** Why a login, or a group's name, can't be one, as Cliquet's `login_problem` says, or `undefined`. */
function loginProblem(login: string, what = "login"): string | undefined {
	if (RESERVED.has(login) || login.startsWith("app-")) {
		return `'${login}' is kept for Cliquet's own pages. Choose another ${what}.`;
	}
	if (login.length < 3 || login.length > 39) {
		return `A ${what} is 3 to 39 characters long, and '${login}' has ${login.length}. Write one of that length.`;
	}
	if (!LOGIN_SHAPE.test(login)) {
		return `'${login}' has characters a ${what} can't hold. Use lower-case letters, digits and single hyphens, with no hyphen at either end, such as quiet-otter-4k2.`;
	}
	return undefined;
}

/**
 * The tools only a person who may build gets, and those a token limited to a group may call (`me.py`'s `GROUP_TOOLS`).
 */
const BUILDER_TOOLS = new Set(["docs", "build_app", "delete_app", "share_app", "revoke_share", "create_token"]);
const GROUP_TOOLS = new Set([
	"list_apps",
	"describe_app",
	"execute",
	"show_app",
	"screen_call",
	"ask_for_app_file",
	"upload_app_file",
	"build_app",
	"docs",
	"share_app",
	"revoke_share",
]);

/**
 * The tools a token's connection lists, as an embedded Cliquet's: the family's own connection's, and those it lacks.
 */
const EMBED_TOOLS: Tool[] = [
	...ENDPOINT_TOOLS,
	{
		name: "leave_group",
		description: "Leave one of the person's groups: its apps no longer reach them through it. Only when asked.",
		inputSchema: { type: "object", properties: { group: { type: "string" } }, required: ["group"] },
		annotations: { ...DESTROYS, idempotentHint: true },
	},
	{
		name: "share_app",
		description:
			"Share a published app, as one of its roles, with an email or one of the person's groups. Only when asked.",
		inputSchema: {
			type: "object",
			properties: {
				app: APP,
				role: ROLE,
				email: { anyOf: [{ type: "string" }, { type: "null" }] },
				group: { anyOf: [{ type: "string" }, { type: "null" }] },
			},
			required: ["app"],
		},
		annotations: WRITES,
	},
	{
		name: "revoke_share",
		description: "Take an app back from a group, every role or one. Only when asked.",
		inputSchema: {
			type: "object",
			properties: { app: APP, role: ROLE, group: { anyOf: [{ type: "string" }, { type: "null" }] } },
			required: ["app"],
		},
		annotations: { ...DESTROYS, idempotentHint: true },
	},
];

/** The embed API's token for development: Cliquet's `CLIQUET_EMBED_TOKEN`, 32 characters at least. */
export const DEV_EMBED_TOKEN = "faux-embed-token-for-development-only";

/** What the embed API answers a request without its secret, or with another (`embed.py`). */
const NO_SECRET =
	"Send the embedding app's secret, the server's CLIQUET_EMBED_TOKEN, as Authorization: Bearer <secret>.";
const WRONG_SECRET = "That isn't the server's CLIQUET_EMBED_TOKEN: send the secret the server was started with.";
/** What `/me/mcp` answers a token it doesn't know, or one revoked, on an embedded server (`app_auth.py`). */
const NEEDS_TOKEN = "This address takes a Cliquet API token: ask the app this server is embedded in for one.";

/** A token's lifetimes in days, its name's longest after `embed: `, and how many one person may have. */
const LIFETIMES = [7, 30, 90, 365];
const MAX_TOKEN_NAME = 53;
const MAX_TOKENS = 50;
const MAX_MEMBERS = 100;
const MAX_GROUPS = 20;

/** A refusal of the embed API: its status and the sentence that says why. */
class Refused extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

/** An answer of the embed API, as JSON. */
function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", ...headers },
	});
}

/** The bearer token in some headers, if there is one. */
function bearerOf(headers: Headers | Record<string, string> | undefined): string | undefined {
	const value = new Headers(headers).get("authorization") ?? "";
	const token = /^bearer /i.test(value) ? value.slice(7).trim() : "";
	return token === "" ? undefined : token;
}

/** A request's JSON body, an object with only `fields`, those in `required` among them, or `Refused` with 400. */
async function bodyOf(request: Request, fields: string[], required: string[] = []): Promise<Record<string, unknown>> {
	let body: unknown;
	try {
		body = JSON.parse(await request.text());
	} catch {
		throw new Refused(400, "The body is wrong: Invalid JSON.");
	}
	const object = objectOf(body);
	if (object === undefined) {
		throw new Refused(400, "The body is wrong: Input should be an object.");
	}
	const extra = Object.keys(object).find((key) => !fields.includes(key));
	if (extra !== undefined) {
		throw new Refused(400, `The body is wrong: ${extra}: Extra inputs are not permitted.`);
	}
	const missing = required.find((key) => !(key in object));
	if (missing !== undefined) {
		throw new Refused(400, `The body is wrong: ${missing}: Field required.`);
	}
	return object;
}

/** A field of a body that is a string or left out (`null` too), or `Refused` with 400. */
function optionalString(body: Record<string, unknown>, field: string): string | undefined {
	const value = body[field];
	if (value === undefined || value === null) {
		return undefined;
	}
	if (typeof value !== "string") {
		throw new Refused(400, `The body is wrong: ${field}: Input should be a valid string.`);
	}
	return value;
}

/** A string argument of a tool's call, trimmed, or `undefined` when it is left out or empty. */
const given = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

/** The faux Cliquet's state as it starts: empty, or seeded with the family's account and its apps. */
function startingState(seeded: boolean) {
	const state = {
		people: new Map<string, Person>(),
		apps: new Map<string, Kept>(),
		/** The roles each login accepted in another's app, by app. */
		grants: new Map<string, Map<string, string[]>>(),
		/** The shares waiting for each login, or for `email:<address>` with no account yet: the role, by app. */
		waiting: new Map<string, Map<string, string>>(),
		groups: new Map<string, Group>(),
		tokens: [] as Token[],
	};
	if (seeded) {
		// As an owner `cliquet-server import` made with no email: the embed API's first `PUT` of it gives it one.
		state.people.set(LOGIN, { login: LOGIN, email: null, builds: true, embedded: false, deleted: false });
		state.apps.set(`${LOGIN}/shopping`, {
			owner: LOGIN,
			description: "The shopping list: what to buy, ticked once bought.",
			roles: ["member"],
			items: [{ item: "bread", done: false }],
			history: [],
		});
		state.apps.set(`${LOGIN}/chores`, {
			owner: LOGIN,
			description: "A draft of chores.",
			roles: [],
			items: [],
			draft: true,
			history: [],
		});
	}
	return state;
}

/** A program's calls of the app's functions, one a line: `app.<name>("…")` or `app.<name>(item="…")`. */
const CALL = /\bapp\.(\w+)\(\s*(?:item\s*=\s*)?(?:"([^"]*)"|'([^']*)')?\s*\)/g;
/** A program's call of the app's history, and a builder's publish, with its remark. */
const HISTORY = /\bcliquet\.history\(\s*\)/;
const PUBLISH = /\bpublish\s*\(\s*(?:remark\s*=\s*)?(?:"([^"]*)"|'([^']*)')?/;

/** Where Cliquet's first version kept its builder, which Cliquet no longer serves. */
const FIRST_BUILDER = "https://faux.invalid/apps/builder/mcp";

/**
 * The tools Cliquet's first version listed, which a catalog read then still holds: its endpoint's, then its builder's.
 */
const firstTools = (names: string[]): Tool[] =>
	names.map((name) => ({ name, description: `The first version's ${name}.`, inputSchema: { type: "object" } }));
const FIRST_ENDPOINT_TOOLS = firstTools(["list_my_apps", "open_app", "read", "write", "show", "accept_share"]);
const FIRST_BUILDER_TOOLS = firstTools(["read_guide", "create_app", "check_app", "publish"]);

/**
 * A new version of the faux Cliquet, for a test: its tools as `tools` changes them, its guidance, and how long it takes
 * to list them, as a slow network would.
 */
type Version = { tools?: (tools: Tool[]) => Tool[]; instructions?: string; listsAfterMs?: number };

/** How a faux Cliquet starts: the embed API's secret, `DEV_EMBED_TOKEN` when not given, and whether it is seeded. */
type FauxCliquetOptions = { embedToken?: string; seeded?: boolean };

/**
 * A faux Cliquet in embed mode, in memory: accounts, groups, tokens and apps, reached by the embed API (`fetch`) and by
 * each token's MCP connection (`connectionAs`), as Cliquet's `embed.py` and `/me/mcp` answer them. Seeded, it also has
 * the family's account, `family`, with its shopping list and a draft, which the family's own connection (`connection`,
 * at `DEV_APPS_ENDPOINT`) reaches with no token, as the app did before embed mode.
 */
export function fauxCliquet(options: FauxCliquetOptions = {}) {
	const seeded = options.seeded ?? false;
	const embedToken = options.embedToken ?? DEV_EMBED_TOKEN;
	let { people, apps, grants, waiting, groups, tokens } = startingState(seeded);
	const calls: FauxCall[] = [];
	const callers: FauxCaller[] = [];
	/** Counts the tokens it mints, for their ids. */
	let made = 0;
	/** Whether it answers as Cliquet's first version did, for a test of a catalog read then. */
	let first = false;
	/** A new version of the service, for a test (`Version`). */
	let version: Version = {};
	/** A tool whose calls wait, for a test, until it lets them go. */
	let held: { tool: string; until: Promise<void> } | undefined;

	const ownerOf = (id: string) => id.slice(0, id.indexOf("/"));
	const now = () => new Date().toISOString();

	/** Every app the caller reaches, in the order they were made: as a token limited to a group, only the group's. */
	function reach(caller: Caller): Map<string, Reached> {
		const only = caller.token?.group ?? null;
		const found = new Map<string, Reached>();
		for (const [id, app] of apps) {
			const own = app.owner === caller.login;
			const roles = new Set<string>();
			const through: string[] = [];
			let usable = false;
			let noRole = false;
			if (only === null) {
				// The person themselves: every role of their own apps, and those they accepted.
				const accepted = grants.get(caller.login)?.get(id);
				for (const role of own ? app.roles : (accepted ?? [])) {
					roles.add(role);
				}
				usable = own || accepted !== undefined;
				noRole = usable;
			}
			for (const group of groups.values()) {
				if (!group.members.has(caller.login) || (only !== null && group.name !== only)) {
					continue;
				}
				for (const share of group.shares.filter((one) => one.app === id)) {
					usable = true;
					if (share.role === null) {
						noRole = true;
					} else if (only !== null || !own) {
						// The owner holds every role it declares: a group gives them nothing more.
						roles.add(share.role);
					}
					if (!through.includes(group.name)) {
						through.push(group.name);
					}
				}
			}
			// A token limited to a group also sees the apps it started for it, published or not, shared or not.
			if (usable || (only !== null && own && app.forGroup === only)) {
				found.set(id, { app, roles: [...roles], groups: through, usable, noRole });
			}
		}
		return found;
	}

	/** The published app a call names, owner/name or a name alone, among those the caller may use. */
	const find = (caller: Caller, name: unknown): [string, Reached] | undefined => {
		const reached = reach(caller);
		const text = typeof name === "string" ? name.trim() : "";
		const id = text.includes("/") ? text : [...reached.keys()].find((key) => key.endsWith(`/${text}`));
		const found = id === undefined ? undefined : reached.get(id);
		return id === undefined || found === undefined || found.app.draft === true || !found.usable
			? undefined
			: [id, found];
	};
	const missing = (name: unknown) =>
		refused(`There is no app ${String(name)} for you. Call list_apps to see the apps you may use.`);

	/** A change kept in app `id`'s history, as the caller made it. */
	function record(caller: Caller, app: Kept, change: Omit<FauxChange, "login" | "agent">) {
		app.history.push({ ...change, login: caller.login, agent: caller.token?.name ?? null });
	}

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

	/** A program run over app `app` as `role`: each of its calls in order, all kept as one change or none. */
	function run(
		caller: Caller,
		[id, app]: [string, Kept],
		role: string | undefined,
		args: Record<string, unknown>,
	): CallToolResult {
		const code = String(args.code ?? "");
		const readOnly = args.read_only === true;
		const before = structuredClone(app.items);
		const printed: string[] = [];
		const actions: string[] = [];
		if (HISTORY.test(code)) {
			printed.push(JSON.stringify(app.history.toReversed()));
		}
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
			actions.push(name);
		}
		const commit = actions.length > 0 ? `faux${calls.length}` : null;
		if (commit !== null) {
			record(caller, app, {
				commit,
				role: role ?? null,
				action: actions.join(", "),
				remark: given(args.remark) ?? null,
			});
		}
		const data = { result: null, data_version: `v${calls.length}`, commit };
		const said = commit === null ? "Read the data: nothing was kept." : `Committed ${commit}, changing items.json.`;
		return answer(
			[JSON.stringify(data), said, ...(printed.length > 0 ? ["Printed:", ...printed] : [])].join("\n"),
			data,
		);
	}

	/**
	 * The apps the caller may use and the shares waiting for them, as `list_apps` answers: it names no group to an app's
	 * owner, but for a token limited to one, which is told of the draft of the apps it started alone.
	 */
	function listApps(caller: Caller): CallToolResult {
		const only = caller.token?.group ?? null;
		const data = {
			apps: [...reach(caller)].map(([id, { app, roles, groups: through, usable }]) => ({
				app: id,
				owner: app.owner,
				description: app.description,
				roles: app.draft === true ? null : roles,
				// An embedded Cliquet has no web pages: only the family's own connection gives their addresses.
				...(app.draft === true || caller.token !== undefined ? {} : { page: `https://faux.invalid/apps/apps/${id}` }),
				...(app.owner === caller.login && (only === null || app.forGroup === only)
					? { published: app.draft !== true, changed: false }
					: {}),
				...(through.length > 0 && (only !== null || app.owner !== caller.login) ? { groups: through } : {}),
				...(only !== null && app.draft !== true && !usable
					? { problem: `${id} is published, but the group ${only} doesn't have it yet: share it with the group.` }
					: {}),
			})),
			waiting:
				only === null
					? [...(waiting.get(caller.login) ?? [])].map(([id, role]) => ({ app: id, owner: ownerOf(id), role }))
					: [],
			...(caller.token === undefined ? { console: "https://faux.invalid/apps/" } : {}),
		};
		return answer(`Call describe_app on an app before you use it.\n\n${JSON.stringify(data)}`, data);
	}

	/** An `accept_share` or a `decline_share` of a share waiting for the caller. */
	function settleShare(caller: Caller, name: string, args: Record<string, unknown>): CallToolResult {
		const id = String(args.app ?? "");
		const role = waiting.get(caller.login)?.get(id);
		if (role === undefined) {
			return refused(`Nothing of ${id} waits for you. Call list_apps to see what does.`);
		}
		waiting.get(caller.login)?.delete(id);
		if (name === "decline_share") {
			return answer(`You declined ${id}. It gives the person nothing.`, { app: id });
		}
		const accepted = grants.get(caller.login) ?? new Map<string, string[]>();
		accepted.set(id, [...new Set([...(accepted.get(id) ?? []), role])]);
		grants.set(caller.login, accepted);
		return answer(`You accepted ${id}, as ${role}. Call describe_app to see how to use it.`, {
			app: id,
			roles: [role],
		});
	}

	/** One call of the person's endpoint, as the caller. */
	function endpoint(caller: Caller, name: string, args: Record<string, unknown>): CallToolResult {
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
			return listApps(caller);
		}
		if (name === "accept_share" || name === "decline_share") {
			return settleShare(caller, name, args);
		}
		if (name === "leave_group") {
			const group = groups.get(String(args.group ?? ""));
			if (group === undefined || !group.members.has(caller.login)) {
				return refused(`You aren't in a group named ${String(args.group)}: check its name.`);
			}
			leave(group, caller.login);
			return answer(
				`You left the group ${group.name}. Its apps no longer reach the person through it, their own apps are no longer shared with it, and their tokens limited to it are revoked.`,
				{ group: group.name },
			);
		}
		if (name === "docs") {
			return answer(
				"The faux guide: write app.py with build_app, check it with builder.check(), then builder.publish(remark).",
			);
		}
		if (name === "build_app") {
			return built(caller, args);
		}
		if (name === "delete_app") {
			return deleted(caller, args);
		}
		if (name === "share_app" || name === "revoke_share") {
			return shared(caller, name, args);
		}
		if (name === "create_token") {
			return answer("A token, made.", { name: args.name });
		}
		const found = find(caller, args.app);
		if (found === undefined) {
			return missing(args.app);
		}
		const [id, { app, roles: ever, noRole }] = found;
		// As Cliquet's: the role named, or the only one held; one who holds several names one. A role the app no longer
		// declares gives nothing, nor does a share naming none once it declares some.
		const named = given(args.role);
		const roles = app.roles.filter((role) => ever.includes(role));
		if (app.roles.length === 0 && named !== undefined) {
			return refused(`${id} has no roles: leave role out.`);
		}
		if (named === undefined && (app.roles.length === 0 ? !noRole : roles.length === 0)) {
			return refused(`You hold no role in ${id}: ask its owner to share it again.`);
		}
		if (named === undefined && roles.length > 1) {
			return refused(`Name your role in ${id}: you hold ${roles.join(" and ")}.`);
		}
		if (named !== undefined && !roles.includes(named)) {
			return refused(`You don't hold the role ${named} in ${id}. You hold ${roles.join(" and ") || "none"}.`);
		}
		const role = named ?? roles[0];
		if (name === "describe_app") {
			const functions = app.readOnly
				? "app.items() -> list: The items, ticked or not."
				: "app.add_item(item: str): Add an item.\napp.tick_item(item: str): Tick an item once done.\napp.items() -> list: The items, ticked or not.";
			const data = {
				app: id,
				role: role ?? null,
				roles,
				description: app.description,
				instructions: `Keep ${id} tidy.`,
				call: { app: id, ...(role === undefined ? {} : { role }) },
				functions,
				views: [{ name: "list", title: "The list", description: `The ${id} screen.`, inputSchema: { type: "object" } }],
			};
			return answer(`${id}.\n\nKeep ${id} tidy.\n\n${functions}`, data);
		}
		if (name === "execute") {
			return run(caller, [id, app], role, args);
		}
		const inner = objectOf(args.arguments) ?? {};
		if (name === "show_app") {
			const view = given(args.view) ?? "list";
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
			if (why !== undefined) {
				return refused(`Refused: ${why}`);
			}
			const commit = `faux${calls.length}`;
			record(caller, app, { commit, role: role ?? null, action: called, remark: null });
			return answer(`Done. Committed ${commit}, changing items.json.`, { commit, result: null });
		}
		return refused(`There is no tool ${name}.`);
	}

	/**
	 * The caller's own app a builder's call names, owner/name or a name alone, or why not. A token limited to a group
	 * builds only the apps it started for the group, or a new one: any other reads as missing.
	 */
	function ownName(caller: Caller, name: unknown): string | CallToolResult {
		const app = typeof name === "string" ? name.trim() : "";
		const owner = ownerPart(app) ?? caller.login;
		const short = namePart(app);
		if (short === "") {
			return refused("Name the app.");
		}
		if (owner !== caller.login) {
			return refused(`Only ${owner} builds ${app}.`);
		}
		const group = caller.token?.group ?? null;
		const kept = apps.get(`${owner}/${short}`);
		if (group !== null && kept !== undefined && kept.forGroup !== group) {
			return refused(
				`There is no app ${short} this token builds: it builds only the apps it started for the group ${group}. Change ${short} from a private conversation.`,
			);
		}
		return short;
	}

	/** A `build_app`: its draft written, and published when its program calls `builder.publish(…)`. */
	function built(caller: Caller, args: Record<string, unknown>): CallToolResult {
		const name = ownName(caller, args.app);
		if (typeof name !== "string") {
			return name;
		}
		const id = `${caller.login}/${name}`;
		const group = caller.token?.group ?? undefined;
		const code = typeof args.code === "string" ? args.code : "";
		const publish = PUBLISH.exec(code);
		const before = apps.get(id);
		if (publish === null) {
			if (before === undefined) {
				apps.set(id, {
					owner: caller.login,
					description: `The ${name} list.`,
					roles: [],
					items: [],
					draft: true,
					history: [],
					...(group === undefined ? {} : { forGroup: group }),
				});
			}
			return answer(`The draft of ${name} is written and checked.`);
		}
		const app: Kept = {
			...(before ?? {
				items: [],
				history: [],
				...(group === undefined ? {} : { forGroup: group }),
			}),
			owner: caller.login,
			description: `The ${name} list.`,
			roles: ["member"],
			draft: false,
		};
		apps.set(id, app);
		record(caller, app, {
			commit: `faux${calls.length}`,
			role: null,
			action: "publish",
			remark: publish[1] ?? publish[2] ?? null,
		});
		return answer(`Published ${name}.`);
	}

	/** A `delete_app` of one of the caller's own apps, confirmed with its name: its shares go with it. */
	function deleted(caller: Caller, args: Record<string, unknown>): CallToolResult {
		const name = ownName(caller, args.app);
		if (typeof name !== "string") {
			return name;
		}
		if (args.confirm !== name) {
			return refused(`To delete ${name}, pass confirm=${JSON.stringify(name)}.`);
		}
		if (!removeApp(`${caller.login}/${name}`)) {
			return refused(`There is no app ${name}.`);
		}
		return answer(`Deleted ${name} and its data.`, { app: name, deleted: true });
	}

	/** App `id` gone, with its shares: whether it was there. */
	function removeApp(id: string): boolean {
		for (const group of groups.values()) {
			group.shares = group.shares.filter((share) => share.app !== id);
		}
		for (const held of [...grants.values(), ...waiting.values()]) {
			held.delete(id);
		}
		return apps.delete(id);
	}

	/** The role an app is shared as: the one named, which it declares, or its only one; or why not, with a status. */
	function roleFor(id: string, app: Kept, named: string | undefined): string | null | Refused {
		if (named !== undefined) {
			return app.roles.includes(named)
				? named
				: new Refused(409, `${id} has no role ${named}: its roles are ${app.roles.join(" and ") || "none"}.`);
		}
		if (app.roles.length > 1) {
			return new Refused(400, `Name the role to share ${id} as: its roles are ${app.roles.join(" and ")}.`);
		}
		return app.roles[0] ?? null;
	}

	/** App `id` taken back from a group, as every role, or as `role` alone. */
	function unshare(group: Group, id: string, role: string | undefined) {
		group.shares = group.shares.filter((share) => share.app !== id || (role !== undefined && share.role !== role));
	}

	/** App `id` shared with group `group` as `role`, its owner a member: whether it is new, or why not. */
	function shareWithGroup(id: string, app: Kept, group: Group, role: string | null): boolean | Refused {
		if (!group.members.has(app.owner)) {
			return new Refused(409, `${app.owner} isn't a member of ${group.name}: add them to it first.`);
		}
		if (app.draft === true) {
			return new Refused(409, `${id} isn't published yet: publish it before you share it.`);
		}
		if (group.shares.some((share) => share.app === id && share.role === role)) {
			return false;
		}
		group.shares.push({ app: id, role });
		return true;
	}

	/**
	 * A `share_app` of one of the caller's own published apps, with an email or a group they are in, or a `revoke_share`
	 * from a group. A token limited to a group shares only the apps it started for it, and only with it.
	 */
	function shared(caller: Caller, name: string, args: Record<string, unknown>): CallToolResult {
		const short = ownName(caller, args.app);
		if (typeof short !== "string") {
			return short;
		}
		const id = `${caller.login}/${short}`;
		const app = apps.get(id);
		if (app === undefined) {
			return refused(`There is no app ${short}.`);
		}
		const only = caller.token?.group ?? null;
		const email = given(args.email)?.toLowerCase();
		const group = given(args.group) ?? (only !== null && email === undefined ? only : undefined);
		if (only !== null && (group !== only || email !== undefined)) {
			return refused(
				`This token is limited to the group ${only}: it shares the apps it started for the group with that group only.`,
			);
		}
		const role = given(args.role);
		if (name === "revoke_share") {
			// The faux Cliquet takes an app back from a group only: Mamilou shares with nothing else.
			const found = group === undefined ? undefined : groups.get(group);
			if (found === undefined) {
				return refused("Name a group the app is shared with, to take it back from.");
			}
			unshare(found, id, role);
			return answer(`Took ${id} back from the group ${found.name}.`, { app: id, group: found.name });
		}
		const chosen = roleFor(id, app, role);
		if (chosen instanceof Refused) {
			return refused(chosen.message);
		}
		if (group !== undefined) {
			const found = groups.get(group);
			if (found === undefined || !found.members.has(caller.login)) {
				return refused(`You aren't a member of a group named ${group}: only its members share with it.`);
			}
			const done = shareWithGroup(id, app, found, chosen);
			return done instanceof Refused
				? refused(done.message)
				: answer(`Shared ${id} with the group ${group}, as ${chosen ?? "its one role"}.`, {
						app: id,
						group,
						role: chosen,
					});
		}
		if (email === undefined) {
			return refused("Name an email or a group to share the app with.");
		}
		if (app.draft === true) {
			return refused(`${id} isn't published yet: publish it before you share it.`);
		}
		const holder = [...people.values()].find((person) => person.email === email && !person.deleted);
		const key = holder?.login ?? `email:${email}`;
		waiting.set(key, (waiting.get(key) ?? new Map()).set(id, chosen ?? "member"));
		return answer(`Shared ${id} with ${email}, as ${chosen ?? "its one role"}: it waits for them to accept it.`, {
			app: id,
			email,
			role: chosen,
		});
	}

	/** The tools a caller's connection lists now: the family's own, or, for a token, an embedded Cliquet's. */
	function listed(caller: Caller): Tool[] {
		let tools = first ? FIRST_ENDPOINT_TOOLS : ENDPOINT_TOOLS;
		const token = caller.token;
		if (token !== undefined && !first) {
			const builds = people.get(caller.login)?.builds === true;
			tools = EMBED_TOOLS.filter(
				(tool) => (builds || !BUILDER_TOOLS.has(tool.name)) && (token.group === null || GROUP_TOOLS.has(tool.name)),
			);
		}
		const copy = structuredClone(tools);
		return version.tools?.(copy) ?? copy;
	}

	/**
	 * The token with this secret, as `/me/mcp` takes it: one it doesn't know, revoked or expired, or whose person was
	 * deleted, throws as a 401 would, and one limited to apps as a 403, since it works at those apps' own addresses.
	 */
	function admitted(secret: string): Token {
		const token = tokens.find((one) => one.secret === secret && !one.revoked);
		const expired = (token?.expiresAt ?? null) !== null && String(token?.expiresAt) < now();
		if (token === undefined || expired || people.get(token.login)?.deleted !== false) {
			const said = expired ? "This token expired: ask the app this server is embedded in for another." : NEEDS_TOKEN;
			const challenge = `Bearer error="invalid_token", error_description="${said}"`;
			throw new McpAuthRequiredError(
				new Response(JSON.stringify({ error: said }), { status: 401, headers: { "www-authenticate": challenge } }),
				JSON.stringify({ error: said }),
			);
		}
		if (token.apps !== null) {
			const limited = token.apps.map((one) => one.app).join(", ");
			throw new McpHttpError(
				403,
				`This token is limited to ${limited}, each at its own address: ask the app this server is embedded in for a token for everywhere.`,
			);
		}
		token.lastUsedAt = now();
		return token;
	}

	/** A connection to the person's endpoint, as whom `who` says at each request, or as `who` throws. */
	function open(who: () => Caller): McpConnection {
		// A call on a connection closed while it ran gets no answer, as over the network.
		let closed = false;
		return {
			instructions: version.instructions ?? INSTRUCTIONS,
			listTools: async () => {
				const caller = who();
				if (version.listsAfterMs !== undefined) {
					await new Promise((resolve) => setTimeout(resolve, version.listsAfterMs));
				}
				return listed(caller);
			},
			callTool: async (name, args = {}) => {
				const caller = who();
				calls.push({ tool: name, args: structuredClone(args) });
				callers.push({ tool: name, login: caller.login, token: caller.token?.name ?? null });
				const group = caller.token?.group ?? null;
				// As Cliquet's `GroupTokens`: a token limited to a group calls only the tools open to it.
				if (group !== null && !GROUP_TOOLS.has(name)) {
					return refused(
						`This token is limited to the group ${group}: it uses the apps the group shares, builds apps for the group and shares them with it, nothing else. ${name} isn't open to it: the person calls it from an assistant with a token for everywhere.`,
					);
				}
				// As Cliquet's MCP server answers a tool it does not list, one a new version renamed or dropped.
				if (!first && !listed(caller).some((tool) => tool.name === name)) {
					return refused(`Unknown tool: '${name}'`);
				}
				if (held?.tool === name) {
					await held.until;
				}
				if (closed) {
					throw new Error("the connection closed while the call ran");
				}
				return endpoint(caller, name, args);
			},
			readResource: async (uri): Promise<ReadResourceResult> => {
				who();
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

	/** The family's own connection, as the app reached Cliquet before embed mode: no token, its builder's tools. */
	const connection = (): McpConnection => open(() => ({ login: LOGIN }));

	/** A connection as the token with this secret, which it checks as it connects, and again at each request. */
	async function connectionAs(secret: string): Promise<McpConnection> {
		admitted(secret);
		return open(() => {
			const token = admitted(secret);
			return { login: token.login, token };
		});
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

	/** Take a member out of a group: their own apps' shares with it go, and their tokens limited to it are revoked. */
	function leave(group: Group, login: string) {
		group.shares = group.shares.filter((share) => apps.get(share.app)?.owner !== login);
		for (const token of tokens.filter((one) => one.login === login && one.group === group.name)) {
			token.revoked = true;
		}
		group.members.delete(login);
	}

	/** The live account with this login, or `Refused` with 404. */
	function live(login: string): Person {
		const person = loginProblem(login) === undefined ? people.get(login) : undefined;
		if (person === undefined || person.deleted) {
			throw new Refused(404, `Nobody has the login '${login}' here: make the account first.`);
		}
		return person;
	}

	/** The group with this name, or `Refused` with `status`. */
	function known(name: string, status = 404): Group {
		const group = loginProblem(name) === undefined ? groups.get(name) : undefined;
		if (group === undefined) {
			throw new Refused(status, `There is no group '${name}' here: make it first.`);
		}
		return group;
	}

	/** Whether `login` may join one more group, or `Refused` with 409. */
	function roomIn(login: string) {
		if ([...groups.values()].filter((one) => one.members.has(login)).length >= MAX_GROUPS) {
			throw new Refused(
				409,
				`${login} is in ${MAX_GROUPS} groups, the most a person may be in: take them out of one first.`,
			);
		}
	}

	const personView = (person: Person) => ({
		login: person.login,
		email: person.email,
		rights: person.builds ? ["build"] : [],
	});
	const groupView = (group: Group) => ({
		name: group.name,
		members: [...group.members].map(([login, since]) => ({ login, since })),
		apps: group.shares.map((share) => ({ app: share.app, owner: ownerOf(share.app), role: share.role })),
	});
	const tokenView = (token: Token) => ({
		id: token.id,
		name: token.name,
		apps: token.group === null ? token.apps : null,
		group: token.group,
		created_at: token.createdAt,
		last_used_at: token.lastUsedAt,
		expires_at: token.expiresAt,
	});

	/** `PUT /embed/people/{login}`: the account made, or found again, with the rights given. */
	async function putPerson(request: Request, login: string): Promise<Response> {
		const problem = loginProblem(login);
		if (problem !== undefined) {
			throw new Refused(400, problem);
		}
		const body = await bodyOf(request, ["email", "rights"], ["email", "rights"]);
		const rights = body.rights;
		if (!Array.isArray(rights) || rights.some((right) => right !== "build")) {
			throw new Refused(400, "The body is wrong: rights: Input should be a list of 'build'.");
		}
		const sent = optionalString(body, "email") ?? "";
		const email = sent.trim().toLowerCase();
		if (!EMAIL.test(email)) {
			throw new Refused(400, `'${sent}' is not an email address: send the person's email address.`);
		}
		if (groups.has(login)) {
			throw new Refused(409, `A group is named '${login}', and no login may be: choose another one.`);
		}
		const holder = people.get(login);
		if (holder?.deleted) {
			throw new Refused(
				409,
				`The account ${login} was deleted, and its login is kept so that nobody takes it: use another login.`,
			);
		}
		if (holder !== undefined && holder.email !== email && !(holder.email === null && !holder.embedded)) {
			throw new Refused(
				409,
				`The account ${login} has another email, which can't change here: send its own email, or use another login.`,
			);
		}
		const other = [...people.values()].find((person) => person.login !== login && person.email === email);
		if (other !== undefined) {
			throw new Refused(409, `Another account already has the email '${email}': give each person their own.`);
		}
		const person = holder ?? { login, email, builds: false, embedded: true, deleted: false };
		Object.assign(person, { email, embedded: true, builds: rights.includes("build") });
		people.set(login, person);
		// The shares waiting for the email reach the person at once.
		const claimed = waiting.get(`email:${email}`);
		if (claimed !== undefined) {
			waiting.delete(`email:${email}`);
			waiting.set(login, new Map([...(waiting.get(login) ?? []), ...claimed]));
		}
		return json(holder === undefined ? 201 : 200, personView(person));
	}

	/**
	 * `DELETE /embed/people/{login}`: the account deleted, with everything it owns, its tokens and its places. Its login
	 * stays reserved, and nothing else of it: its address is free for a new account, and its rights go (`_close` in
	 * Cliquet's `db.py`).
	 */
	function deletePerson(login: string): Response {
		const person = live(login);
		for (const group of groups.values()) {
			if (group.members.has(login)) {
				leave(group, login);
			}
		}
		for (const token of tokens.filter((one) => one.login === login)) {
			token.revoked = true;
		}
		for (const [id, app] of apps) {
			if (app.owner === login) {
				removeApp(id);
			}
		}
		grants.delete(login);
		waiting.delete(login);
		Object.assign(person, { email: null, builds: false, deleted: true });
		return new Response(null, { status: 204 });
	}

	/** `POST /embed/people/{login}/tokens`: a token minted, replacing the person's token of the same name. */
	async function mintToken(request: Request, login: string): Promise<Response> {
		const person = live(login);
		const body = await bodyOf(request, ["name", "apps", "group", "days"], ["name"]);
		const sent = optionalString(body, "name") ?? "";
		const plain = sent.split(/\s+/).filter(Boolean).join(" ");
		if (plain === "" || plain.length > MAX_TOKEN_NAME || [...plain].some((one) => one < " " || one === "\u007f")) {
			throw new Refused(400, `A token's name is 1 to ${MAX_TOKEN_NAME} characters, on one line: choose another.`);
		}
		const days = body.days ?? null;
		if (days !== null && !LIFETIMES.includes(days as number)) {
			throw new Refused(400, "A token works for 7, 30, 90 or 365 days, or for good with days null: choose one.");
		}
		const group = optionalString(body, "group") ?? null;
		const limits = body.apps ?? null;
		if (limits !== null && group !== null) {
			throw new Refused(400, "A token is limited to apps or to a group, never both: send one of them.");
		}
		if (group !== null && !known(group, 409).members.has(login)) {
			throw new Refused(409, `${login} isn't a member of ${group}: add them to it first.`);
		}
		const reached = reach({ login });
		let limited: Token["apps"] = null;
		if (limits !== null) {
			if (!Array.isArray(limits) || limits.length === 0) {
				throw new Refused(400, "The body is wrong: apps: send a list of {app, role}.");
			}
			limited = limits.map((limit) => {
				const asked = objectOf(limit);
				const id = typeof asked?.app === "string" ? asked.app : "";
				const role = typeof asked?.role === "string" ? asked.role : undefined;
				const found = reached.get(id);
				if (found === undefined || found.app.draft === true || !found.usable) {
					throw new Refused(400, `For ${login}: there is no published app ${id} they may use.`);
				}
				if (role === undefined ? found.roles.length > 1 : !found.roles.includes(role)) {
					throw new Refused(400, `For ${login}: name a role they hold in ${id}: ${found.roles.join(" and ")}.`);
				}
				return { app: id, role: role ?? found.roles[0] ?? null };
			});
		}
		const name = `embed: ${plain}`;
		const theirs = tokens.filter((one) => one.login === person.login && !one.revoked);
		const old = theirs.find((one) => one.name === name);
		if (old === undefined && theirs.length >= MAX_TOKENS) {
			throw new Refused(400, `${login} has ${MAX_TOKENS} tokens, the most a person may have: revoke one first.`);
		}
		if (old !== undefined) {
			old.revoked = true;
		}
		made += 1;
		const createdAt = now();
		const token: Token = {
			id: `tok_${made.toString(16).padStart(16, "0")}`,
			// Random, as Cliquet's: a secret kept from before a restart never names a token minted since.
			secret: `cliquet_${randomBytes(24).toString("base64url")}`,
			login,
			name,
			group,
			apps: limited,
			createdAt,
			expiresAt: days === null ? null : new Date(Date.now() + (days as number) * 86_400_000).toISOString(),
			lastUsedAt: null,
			revoked: false,
		};
		tokens.push(token);
		const revoked = old === undefined ? [] : [{ id: old.id, name: old.name }];
		return json(201, { token: token.secret, ...tokenView(token), revoked });
	}

	/** `PUT /embed/groups/{name}`: the group made, or found again, with exactly these members. */
	async function putGroup(request: Request, name: string): Promise<Response> {
		const problem = loginProblem(name, "group name");
		if (problem !== undefined) {
			throw new Refused(400, problem);
		}
		const body = await bodyOf(request, ["members"], ["members"]);
		const members = body.members;
		if (!Array.isArray(members) || members.some((one) => typeof one !== "string")) {
			throw new Refused(400, "The body is wrong: members: Input should be a list of logins.");
		}
		if (people.has(name)) {
			throw new Refused(409, `The name '${name}' is taken: choose another one.`);
		}
		const wanted = [...new Set(members.map((one: string) => one.trim().toLowerCase()))].sort();
		const group = groups.get(name) ?? { name, members: new Map<string, string>(), shares: [] };
		// Checked before anything changes: a refused list changes nothing, and makes no group.
		for (const login of wanted) {
			if (people.get(login)?.deleted !== false) {
				throw new Refused(409, `Nobody has the login '${login}' here: make the account first.`);
			}
		}
		if (wanted.length > MAX_MEMBERS) {
			throw new Refused(409, `${name} would have ${wanted.length} members, more than ${MAX_MEMBERS}: send fewer.`);
		}
		for (const login of wanted.filter((one) => !group.members.has(one))) {
			roomIn(login);
		}
		const madeNow = !groups.has(name);
		groups.set(name, group);
		for (const login of [...group.members.keys()].filter((one) => !wanted.includes(one))) {
			leave(group, login);
		}
		for (const login of wanted.filter((one) => !group.members.has(one))) {
			group.members.set(login, now());
		}
		// A group the embed API made stays when it is emptied: only one made in a console goes then.
		return json(madeNow ? 201 : 200, groupView(group));
	}

	/** `DELETE /embed/groups/{name}`: the group gone, with its members and shares; its tokens are revoked. */
	function deleteGroup(name: string): Response {
		const group = known(name);
		for (const token of tokens.filter((one) => one.group === group.name)) {
			token.revoked = true;
		}
		groups.delete(group.name);
		return new Response(null, { status: 204 });
	}

	/** `PUT /embed/groups/{name}/members/{login}`: the person added, already accepted. */
	function addMember(name: string, login: string): Response {
		const group = known(name);
		live(login);
		const was = group.members.has(login);
		if (!was) {
			if (group.members.size >= MAX_MEMBERS) {
				throw new Refused(409, `${name} has ${MAX_MEMBERS} members, the most a group may have: remove one first.`);
			}
			roomIn(login);
			group.members.set(login, now());
		}
		return json(was ? 200 : 201, groupView(group));
	}

	/** `DELETE /embed/groups/{name}/members/{login}`: the person taken out, as leaving does; someone not in it alike. */
	function removeMember(name: string, login: string): Response {
		const group = known(name);
		live(login);
		if (group.members.has(login)) {
			leave(group, login);
		}
		return new Response(null, { status: 204 });
	}

	/** The owner's app the embed API names, or `Refused` with 404. */
	function appOf(owner: string, name: string): [string, Kept] {
		live(owner);
		const id = `${owner}/${name}`;
		const app = apps.get(id);
		if (app === undefined || app.owner !== owner) {
			throw new Refused(404, `${owner} has no app '${name}': check its name.`);
		}
		return [id, app];
	}

	/** `PUT /embed/groups/{name}/apps/{owner}/{app}`: the owner's published app shared with the group, as a role. */
	async function shareApp(request: Request, name: string, owner: string, short: string): Promise<Response> {
		const body = await bodyOf(request, ["role"]);
		const [id, app] = appOf(owner, short);
		const group = known(name);
		if (!group.members.has(owner)) {
			throw new Refused(409, `${owner} isn't a member of ${name}: add them to it first.`);
		}
		const role = roleFor(id, app, optionalString(body, "role"));
		if (role instanceof Refused) {
			throw new Refused(role.status, `For ${owner}: ${role.message}`);
		}
		const done = shareWithGroup(id, app, group, role);
		if (done instanceof Refused) {
			throw done;
		}
		return json(done ? 201 : 200, groupView(group));
	}

	/** `DELETE /embed/groups/{name}/apps/{owner}/{app}`: the app taken back from the group, as every role or `?role=`. */
	function unshareApp(url: URL, name: string, owner: string, short: string): Response {
		const group = known(name);
		const [id] = appOf(owner, short);
		unshare(group, id, url.searchParams.get("role") || undefined);
		return new Response(null, { status: 204 });
	}

	/**
	 * `POST /embed/apps/{owner}/{app}/move`: the published app made another account's, with its data and history. The
	 * roles others hold in it and the tokens limited to it follow, but the old owner's tokens and what the new owner held
	 * in it, as do its shares with the groups the new owner is in; it leaves the other groups.
	 */
	async function moveApp(request: Request, owner: string, short: string): Promise<Response> {
		const body = await bodyOf(request, ["owner", "name"], ["owner"]);
		const to = optionalString(body, "owner") ?? "";
		const name = optionalString(body, "name") ?? short;
		if (!APP_NAME.test(name)) {
			throw new Refused(
				400,
				`'${name}' isn't an app's name: give at most 45 lower case letters, digits, - or _, starting with a letter.`,
			);
		}
		const [id, app] = appOf(owner, short);
		const person = people.get(to);
		if (person === undefined || person.deleted) {
			throw new Refused(409, `Nobody has the login '${to}' here: make the account first.`);
		}
		if (to === owner) {
			throw new Refused(409, `${id} is ${to}'s already: name another owner.`);
		}
		if (app.draft === true) {
			throw new Refused(409, `${id} isn't published yet: publish it before you move it.`);
		}
		const moved = `${to}/${name}`;
		if (apps.has(moved)) {
			throw new Refused(409, `${to} already has an app named '${name}': give another name.`);
		}
		const { forGroup: _forGroup, ...rest } = app;
		apps.delete(id);
		apps.set(moved, { ...rest, owner: to });
		for (const group of groups.values()) {
			group.shares = group.shares
				.filter((share) => share.app !== id || group.members.has(to))
				.map((share) => (share.app === id ? { ...share, app: moved } : share));
		}
		for (const [login, held] of [...grants, ...waiting]) {
			const roles = held.get(id);
			held.delete(id);
			if (roles !== undefined && login !== to) {
				(held as Map<string, unknown>).set(moved, roles);
			}
		}
		for (const token of tokens) {
			token.apps =
				token.apps
					?.filter((limit) => limit.app !== id || token.login !== owner)
					.map((limit) => (limit.app === id ? { ...limit, app: moved } : limit)) ?? null;
		}
		return json(200, { app: moved, owner: to });
	}

	/** What each path under `/embed/` takes, by method, or `undefined` when nothing is there. */
	function routeOf(
		parts: string[],
		request: Request,
		url: URL,
	): Record<string, () => Response | Promise<Response>> | undefined {
		const [kind, name = "", sub, ...rest] = parts;
		if (kind === "people" && parts.length === 2) {
			return {
				GET: () => json(200, personView(live(name))),
				PUT: () => putPerson(request, name),
				DELETE: () => deletePerson(name),
			};
		}
		if (kind === "people" && sub === "tokens" && parts.length === 3) {
			return {
				GET: () => {
					live(name);
					const theirs = tokens.filter((one) => one.login === name && !one.revoked);
					return json(200, { tokens: theirs.toReversed().map(tokenView) });
				},
				POST: () => mintToken(request, name),
			};
		}
		if (kind === "people" && sub === "tokens" && parts.length === 4) {
			return {
				DELETE: () => {
					live(name);
					const token = tokens.find((one) => one.login === name && one.id === rest[0] && !one.revoked);
					if (token === undefined) {
						throw new Refused(404, `${name} has no token '${rest[0]}': list their tokens for the ids.`);
					}
					token.revoked = true;
					return new Response(null, { status: 204 });
				},
			};
		}
		if (kind === "groups" && parts.length === 2) {
			return {
				GET: () => json(200, groupView(known(name))),
				PUT: () => putGroup(request, name),
				DELETE: () => deleteGroup(name),
			};
		}
		const [login = "", app = ""] = rest;
		if (kind === "groups" && sub === "members" && parts.length === 4) {
			return { PUT: () => addMember(name, login), DELETE: () => removeMember(name, login) };
		}
		if (kind === "groups" && sub === "apps" && parts.length === 5) {
			return {
				PUT: () => shareApp(request, name, login, app),
				DELETE: () => unshareApp(url, name, login, app),
			};
		}
		if (kind === "apps" && rest[0] === "move" && parts.length === 4) {
			return { POST: () => moveApp(request, name, sub ?? "") };
		}
		return undefined;
	}

	/**
	 * The embed API, as `fetch` would reach it at any address: the secret checked first, then the request answered as
	 * Cliquet's `embed.py` answers it, every error as `{ "error": "…" }`. Any other path answers 404.
	 */
	async function embedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
		const request = new Request(input, init);
		const url = new URL(request.url);
		const at = url.pathname.indexOf("/embed/");
		if (at < 0) {
			return json(404, { error: `There is nothing at ${url.pathname}: the faux Cliquet answers only its embed API.` });
		}
		const secret = bearerOf(request.headers);
		if (secret !== embedToken) {
			const headers: Record<string, string> = {
				"www-authenticate":
					secret === undefined ? "Bearer" : `Bearer error="invalid_token", error_description="${WRONG_SECRET}"`,
			};
			return json(401, { error: secret === undefined ? NO_SECRET : WRONG_SECRET }, headers);
		}
		const parts = url.pathname
			.slice(at + "/embed/".length)
			.split("/")
			.map((part) => decodeURIComponent(part));
		const route = routeOf(parts, request, url);
		if (route === undefined || parts.includes("")) {
			return json(404, {
				error: `There is nothing at ${url.pathname}: the API is under /embed/people/<login>, /embed/groups/<name> and /embed/apps/<owner>/<app>.`,
			});
		}
		const handler = route[request.method];
		if (handler === undefined) {
			return json(
				405,
				{ error: `${request.method} isn't taken at ${url.pathname}.` },
				{ allow: Object.keys(route).join(", ") },
			);
		}
		try {
			return await handler();
		} catch (error) {
			if (error instanceof Refused) {
				return json(error.status, { error: error.message });
			}
			throw error;
		}
	}

	return {
		/** Every call of a tool, as it arrived, on any connection. */
		calls,
		/** Who made each of `calls`, at the same index. */
		callers,
		/** The embed API's secret, as Cliquet's `CLIQUET_EMBED_TOKEN`. */
		embedToken,
		/** The embed API: a `fetch` that answers `…/embed/…` at any address. */
		fetch: embedFetch,
		connection,
		connectionAs,
		/**
		 * The connection for an address and the headers it is sent with: with a bearer token, at any address that ends in
		 * `/me/mcp`, a connection as that token (`connectionAs`); without one, the family's own connection at
		 * `DEV_APPS_ENDPOINT`, or the first version's builder. `undefined` for any other address.
		 */
		connectionFor(address: string, headers?: Record<string, string>): (() => Promise<McpConnection>) | undefined {
			const url = new URL(address);
			const secret = bearerOf(headers);
			if (secret !== undefined) {
				return url.pathname.endsWith("/me/mcp") ? () => connectionAs(secret) : undefined;
			}
			const at = `${url.origin}${url.pathname}`;
			if (at === FIRST_BUILDER) {
				return async () => builderConnection();
			}
			return at === DEV_APPS_ENDPOINT ? async () => connection() : undefined;
		},
		/** App `id`'s history, newest first, as `cliquet.history()` lists it. */
		history(id: string): FauxChange[] {
			return apps.get(id)?.history.toReversed() ?? [];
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
		/** App `id` added: the family's own, or another's that the family accepted, holding `app.roles`. */
		add(id: string, app: FauxApp) {
			const owner = ownerOf(id);
			apps.set(id, { ...app, owner, history: [] });
			if (owner !== LOGIN) {
				grants.set(LOGIN, (grants.get(LOGIN) ?? new Map()).set(id, [...app.roles]));
			}
		},
		/** Start again as it started, with no call kept: its embed API's secret stays. */
		reset() {
			({ people, apps, grants, waiting, groups, tokens } = startingState(seeded));
			calls.length = 0;
			callers.length = 0;
			first = false;
			version = {};
			held = undefined;
		},
	};
}

/** A faux Cliquet, as `fauxCliquet` makes it. */
export type FauxCliquet = ReturnType<typeof fauxCliquet>;

/** The one faux Cliquet of the process, seeded, which a dev instance reaches as its own and a test reads. */
export const fauxApps = fauxCliquet({ seeded: true });

/** Where a dev instance's Cliquet is: nothing answers there but a faux Cliquet, through `devCliquet`. */
export const DEV_CLIQUET_URL = "https://faux.invalid/cliquet";

/**
 * Faux Cliquet `faux` as the deployment's own, as a dev instance with no CLIQUET_URL has it, and a test: at
 * DEV_CLIQUET_URL, reached through its embed API and its person's endpoint as the real one is, never the network.
 */
export function devCliquet(faux: FauxCliquet = fauxApps): CliquetSetup {
	return {
		url: DEV_CLIQUET_URL,
		embedToken: faux.embedToken,
		fetch: faux.fetch,
		connect: async (url, headers) => {
			const open = faux.connectionFor(url, headers);
			if (open === undefined) {
				throw new Error(`the faux Cliquet answers nothing at ${url}`);
			}
			return open();
		},
	};
}
