// Third-party services arrive through MCP. This bridge knows nothing about what a server offers: it exposes each tool
// a server lists as a Pi Durable tool named `mcp__<server>__<tool>`, the way pi itself does. A built-in connector's
// server is listed at every start (`openMcpServer`), so a provider adding, renaming or re-scheming a tool is picked up
// then, and the app never drifts from a hand-written client. A catalog connector's is built from the tools the owner
// reviewed (`storedMcpServer`), and connects only at its first call: what the owner saw is what is offered. Its tools
// are deferred (`McpListing.deferred`): a conversation's requests hold them only once a search found them
// (`tool-search.ts`), so a large server does not fill every request.

import { createHash } from "node:crypto";
import {
	type ConversationId,
	defineExtension,
	defineTool,
	type Extension,
	type JsonObject,
	section,
	type ToolRegistration,
} from "@earendil-works/pi-durable";
import {
	type AuthProvider,
	type CallToolResult,
	type ClientCapabilities,
	McpAuthRequiredError,
	McpClient,
	McpConnectionClosedError,
	McpError,
	type McpFetch,
	McpHttpError,
	McpSessionExpiredError,
	McpTimeoutError,
	type ReadResourceResult,
	StreamableHttpTransport,
	type Tool,
	toLlmContent,
} from "@earendil-works/pi-mcp";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import { unsafe } from "@earendil-works/pi-schema";
import { mcpExtensionName } from "./connectors.ts";

const CLIENT = { name: "mamilou", version: "1.0.0" };
export const CONNECT_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 60_000;
/** Provider tool names stay within this many characters of `[A-Za-z0-9_]`. */
const MAX_TOOL_NAME = 64;

/** What the bridge needs from a client, so a test can stand in for the network. */
export type McpConnection = {
	listTools(): Promise<Tool[]>;
	callTool(name: string, args?: Record<string, unknown>, options?: { timeoutMs?: number }): Promise<CallToolResult>;
	/** One of the server's resources, such as the `ui://` page that draws its screens. */
	readResource?(uri: string, options?: { timeoutMs?: number }): Promise<ReadResourceResult>;
	close(): Promise<void>;
	/** The server's own guidance, handed to the model when it sends any. */
	readonly instructions?: string;
};

/** The bearer a server's requests carry: a token, and what to do when the server refuses it with a 401. */
export type Bearer = { token(): Promise<string>; refused(token: string | undefined): Promise<void> };

/** `bearer` as the HTTP transport takes it: it asks for the token before each request, and hands a 401 over once. */
export function bearerAuth(bearer: Bearer): AuthProvider {
	return { token: () => bearer.token(), onUnauthorized: ({ token }) => bearer.refused(token) };
}

/**
 * A connection that `open` opens with the headers given, such as the faux Cliquet's (`dev-apps.ts`), carrying
 * `bearer`'s token as the HTTP transport would: a 401, as it opens or at a request, which the server refused unrun, is
 * handed to `bearer` once, and the connection opened again with the token it gives then, and the request asked again.
 */
export function bearerConnection(
	bearer: Bearer,
	open: (headers: Record<string, string>) => Promise<McpConnection>,
): () => Promise<McpConnection> {
	return async () => {
		let token: string | undefined;
		let current: McpConnection | undefined;
		const connect = async (): Promise<McpConnection> => {
			token = await bearer.token();
			current = await open({ Authorization: `Bearer ${token}` });
			return current;
		};
		const once = async <T>(ask: (connection: McpConnection) => Promise<T>): Promise<T> => {
			try {
				return await ask(current ?? (await connect()));
			} catch (error) {
				if (!(error instanceof McpAuthRequiredError)) {
					throw error;
				}
				await bearer.refused(token);
				await current?.close().catch(() => undefined);
				current = undefined;
				return ask(await connect());
			}
		};
		const first = await once(async (connection) => connection);
		return {
			get instructions() {
				return (current ?? first).instructions;
			},
			listTools: () => once((connection) => connection.listTools()),
			callTool: (name, args, options) => once((connection) => connection.callTool(name, args, options)),
			readResource: (uri, options) =>
				once(async (connection) => {
					if (connection.readResource === undefined) {
						throw new Error("this connection reads no resource");
					}
					return connection.readResource(uri, options);
				}),
			close: async () => {
				await current?.close();
			},
		};
	};
}

/**
 * A person's own key that is gone, since they disconnected, or that the server refused with a 401 or a 403: the call
 * was not made, or not run, and the model reads why (`KEY_MISSING`, `KEY_REFUSED`).
 */
export class PersonalKeyError extends Error {
	override name = "PersonalKeyError";
	constructor(readonly refused: boolean) {
		super(refused ? "the server refused the person's key" : "the person's key is gone");
	}
}

/**
 * The server refused a call's token though the person's sign-in still holds: a renewal that failed for now, a sign-in
 * made meanwhile, or a token short of the scope this call needs. Unlike the McpOAuthAuthorizationRequiredError it
 * refines, nothing ended, so the model reads that it may try again (`SIGN_IN_HELD`), not to connect again.
 */
export class SignInHeldError extends McpOAuthAuthorizationRequiredError {
	override name = "SignInHeldError";
}

/**
 * `send` with a person's own key added to each request, in header `header`: `value` gives it, read again for each
 * request, so a key changed or forgotten takes effect at the next one, the session's close included. Throws a
 * PersonalKeyError, before anything is sent when there is no key, and when the server refuses it.
 */
export function keyedFetch(send: McpFetch, header: string, value: () => Promise<string | undefined>): McpFetch {
	return async (input, init) => {
		const key = await value();
		if (key === undefined) {
			throw new PersonalKeyError(false);
		}
		const headers = new Headers(init?.headers);
		headers.set(header, key);
		const response = await send(input, { ...init, headers });
		if (response.status === 401 || response.status === 403) {
			await response.body?.cancel().catch(() => undefined);
			throw new PersonalKeyError(true);
		}
		return response;
	};
}

/**
 * The MCP Apps extension (`io.modelcontextprotocol/ui`): a client that declares it draws the screens a tool's
 * `_meta.ui.resourceUri` names, so the server sends a screen's data with the call's result rather than a line of text.
 */
const APPS_EXTENSION = "io.modelcontextprotocol/ui";
/** The type of a `ui://` page that draws a server's screens. */
export const APP_PAGE_TYPE = "text/html;profile=mcp-app";

/**
 * What the client says it can do when it connects: nothing beyond the protocol, or, for a server whose screens the app
 * draws, the MCP Apps extension. pi-mcp sends the capabilities as given; its type predates the extensions field.
 */
function capabilitiesOf(screens: boolean): ClientCapabilities {
	return screens ? ({ extensions: { [APPS_EXTENSION]: { mimeTypes: [APP_PAGE_TYPE] } } } as ClientCapabilities) : {};
}

export type McpServerOptions = {
	/** Namespace of the tool names and of the extension: `exa` becomes `mcp__exa__…` and `mcp-exa`. */
	name: string;
	url: string;
	headers?: Record<string, string>;
	/** Injected by a test instead of connecting to `url`; called again on every reconnect. */
	connect?: () => Promise<McpConnection>;
	/**
	 * How requests leave: a catalog connector's go through `publicFetch` (`address.ts`), to a public host only. A
	 * redirect is refused either way.
	 */
	fetch?: McpFetch;
	/**
	 * A person's sign-in, for a server that takes one: the transport adds their token and refreshes it on a 401. A
	 * person's own key comes in through `fetch` instead (`keyedFetch`).
	 */
	authProvider?: AuthProvider;
	connectTimeoutMs?: number;
	callTimeoutMs?: number;
	/** The app draws this server's screens: the client declares MCP Apps when it connects. */
	screens?: boolean;
};

/**
 * What the app adds around the model's calls of a server's tools, without the model choosing it: `prepare` gives the
 * arguments a call of `tool` in conversation `id` goes with, and `settled` hears how a call went, outside any commit.
 */
export type McpHooks = {
	prepare?(tool: string, args: Record<string, unknown>, id: ConversationId): Promise<Record<string, unknown>>;
	settled?(tool: string, args: Record<string, unknown>, result: CallToolResult, id: ConversationId): Promise<void>;
	/**
	 * Whether the screen a call of `tool` showed is kept with the call, its page and its result, to draw as it was: a
	 * panel such as an upload's, which no later call lays out again. Otherwise the page draws it again when opened.
	 */
	keepsScreen?(tool: string): boolean;
	/**
	 * What the model reads instead of a call of `tool` that failed, or `undefined` to keep the failure as it is: an
	 * error result the server answered replaces its content, and an error thrown before or instead of an answer is
	 * thrown again with that text, its cause kept. The call's answer waits for it, so it may do something first.
	 */
	failed?(tool: string, failure: McpFailure): Promise<string | undefined> | string | undefined;
};

/**
 * A call that failed, as `McpHooks.failed` hears it: the text the server answered with, as an error result, a JSON-RPC
 * error (with its `code`) or an HTTP error (with its status in the text), or the error thrown when it gave no answer: a
 * lost connection, a timeout or the network's failure.
 */
export type McpFailure = { answered: true; text: string; code?: number } | { answered: false; text: string };

/** A deadline the bridge itself set (`within`) passed: the server gave no answer in time. */
class TimedOutError extends Error {
	override name = "TimedOutError";
}

/** The network's own errors, as Node names them, on fetch's error or its causes. */
const NETWORK_CODE = /^(?:ECONN\w+|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|EPIPE|ENETUNREACH|EHOSTUNREACH|UND_ERR_\w+)$/;

/** Whether `error` says the server gave no answer: a lost connection, a timeout, or a request the network failed. */
function unanswered(error: unknown): boolean {
	if (error instanceof McpConnectionClosedError || error instanceof McpTimeoutError || error instanceof TimedOutError) {
		return true;
	}
	for (let cause: unknown = error, depth = 0; cause instanceof Error && depth < 5; cause = cause.cause, depth++) {
		const code = (cause as { code?: unknown }).code;
		if (typeof code === "string" && NETWORK_CODE.test(code)) {
			return true;
		}
	}
	// fetch's own failure, whatever its cause.
	return error instanceof TypeError && error.message === "fetch failed";
}

/**
 * The failure `error`, thrown by a call: the server's JSON-RPC or HTTP error, or no answer at all; `undefined` for
 * anything else, such as a bug, which goes on as it is.
 */
function failureOf(error: unknown): McpFailure | undefined {
	if (error instanceof McpError) {
		return { answered: true, text: error.message, code: error.code };
	}
	if (error instanceof McpHttpError) {
		return { answered: true, text: `HTTP ${error.status}: ${error.message}` };
	}
	return unanswered(error) ? { answered: false, text: (error as Error).message } : undefined;
}

/**
 * The longest result of a screen kept with its call, as JSON: a panel's few fields, with the draft's list of data files
 * the upload panel shows, never an app's data.
 */
const KEPT_SCREEN_MAX = 128 * 1024;

/** A screen kept with its call: the `ui://` page that draws it, and the structured result it was handed. */
export type KeptScreen = { page: string; result: JsonObject };

/** The screen a call's `details` kept (`keptScreen`), when they kept one whole; `undefined` otherwise. */
export function keptScreenOf(details: unknown): KeptScreen | undefined {
	const panel = (details as { panel?: unknown } | undefined)?.panel as Partial<KeptScreen> | undefined;
	const result = panel?.result;
	return typeof panel?.page === "string" &&
		panel.page.startsWith("ui://") &&
		typeof result === "object" &&
		result !== null &&
		!Array.isArray(result)
		? { page: panel.page, result: result as JsonObject }
		: undefined;
}

/** The screen `tool`'s call showed, to keep with it, when it is short enough; `undefined` otherwise. */
function keptScreen(tool: Pick<Tool, "_meta">, result: CallToolResult): KeptScreen | undefined {
	const page = screenPageOf(tool);
	const structured = result.structuredContent;
	if (page === undefined || typeof structured !== "object" || structured === null || Array.isArray(structured)) {
		return undefined;
	}
	// Parsed again from its JSON: the transcript keeps JSON only.
	const json = JSON.stringify(structured);
	return json.length > KEPT_SCREEN_MAX ? undefined : { page, result: JSON.parse(json) as JsonObject };
}

/**
 * A server the app itself calls, outside any conversation: a page's list or a person's click. Each goes through the
 * server's own connection, or the one of caller `as` (`Callers`), and is never retried after a lost connection unless
 * the tool may run twice.
 */
export type McpDirect = {
	call(name: string, args: Record<string, unknown>, as?: string): Promise<CallToolResult>;
	read(uri: string, as?: string): Promise<ReadResourceResult>;
	/** The tools the server lists now, which may differ from those the owner reviewed. */
	list(as?: string): Promise<Tool[]>;
};

export type McpServer = {
	/** The extension to install, carrying the server's tools and its instructions. */
	extension: Extension;
	/** The model-facing names with the descriptions the server gives them, for naming a tool the interface has no copy for. */
	tools: readonly { name: string; description: string }[];
	/** For the startup log. */
	label: string;
	/** The server as the app calls it itself, for one whose connection is the family's rather than a person's. */
	direct?: McpDirect;
	/** Every extension of the server: `extension`, then the one of the tools set apart (`McpPart`), when some were. */
	extensions: readonly Extension[];
	close(): Promise<void>;
	/**
	 * Close once the requests under way have settled, for a server built again while calls may still be on it: they
	 * finish on the old connection rather than fail. Only a server with one connection has it.
	 */
	retire?(): Promise<void>;
	/**
	 * Close one connection of a server that keeps several: person `of`'s, for a server whose calls carry each person's
	 * own sign-in or key, once theirs changed; or caller `of`'s, by its key (`Callers`), once that account is gone. A
	 * call under way on it fails, and their next call opens a new one, never going on with the old one's session.
	 */
	drop?(of: string): Promise<void>;
};

/** `mcp__<server>__<tool>`, sanitized like pi's own MCP bridge, with a hash suffix when the name is too long. */
export function mcpToolName(server: string, tool: string): string {
	const name = `mcp__${server}__${tool}`.replace(/[^A-Za-z0-9_]/g, "_");
	if (name.length <= MAX_TOOL_NAME) {
		return name;
	}
	const hash = createHash("sha256").update(`${server}\0${tool}`).digest("hex").slice(0, 8);
	return `${name.slice(0, MAX_TOOL_NAME - hash.length - 1)}_${hash}`;
}

/** The `ui://` page a tool names to draw its screens (MCP Apps' `_meta.ui.resourceUri`), when it names one. */
export function screenPageOf(tool: Pick<Tool, "_meta">): string | undefined {
	const ui = tool._meta?.ui;
	const uri = typeof ui === "object" && ui !== null ? (ui as { resourceUri?: unknown }).resourceUri : undefined;
	return typeof uri === "string" && uri.startsWith("ui://") ? uri : undefined;
}

/** Whether the server says tool `tool` only reads and is idempotent, so that a call to it may run twice. */
function mayRunTwice(tool: Pick<Tool, "annotations"> | undefined): boolean {
	return tool?.annotations?.readOnlyHint === true && tool.annotations.idempotentHint === true;
}

/** A reference to one of the schema's own definitions: `#/$defs/<name>` or `#/definitions/<name>`. */
const LOCAL_REF = /^#\/(?:\$defs|definitions)\/([^/]+)$/;

function recordOf(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * `node` with each reference to a definition replaced by the definition itself. pi-ai sends a tool's `properties` and
 * `required` without the `$defs` beside them, so a reference left in points nowhere and the provider refuses the whole
 * request, as Google's Maps tools showed. A reference the definitions cannot answer, or one inside its own definition,
 * keeps only its own keywords rather than expanding forever.
 */
function inlineRefs(node: unknown, definitions: Readonly<Record<string, unknown>>, open: readonly string[]): unknown {
	if (Array.isArray(node)) {
		return node.map((item) => inlineRefs(item, definitions, open));
	}
	if (typeof node !== "object" || node === null) {
		return node;
	}
	const { $ref, ...rest } = node as Record<string, unknown>;
	const siblings = Object.fromEntries(
		Object.entries(rest).map(([key, value]) => [key, inlineRefs(value, definitions, open)]),
	);
	const name = typeof $ref === "string" ? LOCAL_REF.exec($ref)?.[1] : undefined;
	if (name === undefined) {
		// Not a local reference: a remote one, or a property that happens to be named `$ref`.
		return $ref === undefined ? siblings : { $ref: inlineRefs($ref, definitions, open), ...siblings };
	}
	const definition = definitions[name];
	if (definition === undefined || open.includes(name)) {
		return siblings;
	}
	// The reference's own keywords, such as its description, are more specific than the shared definition's.
	return { ...recordOf(inlineRefs(definition, definitions, [...open, name])), ...siblings };
}

/**
 * The tool's schema as one self-contained object: definitions inlined, and the `type` and `properties` that argument
 * validation expects on an object schema, which MCP servers may omit.
 */
function parametersOf(tool: Tool) {
	const { $defs, definitions, ...schema } = tool.inputSchema ?? {};
	const inlined = recordOf(inlineRefs(schema, { ...recordOf(definitions), ...recordOf($defs) }, []));
	return unsafe<Record<string, unknown>>({
		...inlined,
		type: inlined.type ?? "object",
		...(inlined.properties === undefined ? { properties: {} } : {}),
	});
}

/** The text of `result`'s content. */
function textOf(result: CallToolResult): string {
	return result.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n");
}

/** Resolves like `promise`, or rejects once `ms` pass, so a silent server cannot hold up startup. */
async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	const deadline = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => reject(new TimedOutError(`${what} timed out after ${Math.round(ms / 1000)} s`)), ms);
	});
	try {
		return await Promise.race([promise, deadline]);
	} finally {
		clearTimeout(timer);
	}
}

/** One connection to a server at a time, opened when first needed and again after it was lost. */
type Keeper = {
	/** The open connection, or a new one. */
	current(): Promise<McpConnection>;
	/** Call tool `name`, asked again on a lost connection when `safe`. */
	call(name: string, args: Record<string, unknown>, safe: boolean): Promise<CallToolResult>;
	/** Read resource `uri`, which only reads: asked again on a lost connection. */
	read(uri: string): Promise<ReadResourceResult>;
	/** The tools the server lists now, which only reads: asked again on a lost connection. */
	list(): Promise<Tool[]>;
	close(): Promise<void>;
	/** Close once no request is under way. */
	retire(): Promise<void>;
};

/** The connection keeper of server `options`. Nothing connects until a call or `current()` asks. */
function keeper(options: McpServerOptions): Keeper {
	const connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
	const callTimeoutMs = options.callTimeoutMs ?? CALL_TIMEOUT_MS;
	const server = options.name;
	// The headers carry the server's API key: a redirect, to whatever host, must not take it along.
	const send: McpFetch = options.fetch ?? ((input, init) => fetch(input, { ...init, redirect: "error" }));

	const connect = async (): Promise<McpConnection> => {
		if (options.connect !== undefined) {
			return options.connect();
		}
		const client = new McpClient({
			...CLIENT,
			capabilities: capabilitiesOf(options.screens === true),
			requestTimeoutMs: callTimeoutMs,
		});
		try {
			await within(
				client.connect(
					new StreamableHttpTransport({
						url: options.url,
						headers: options.headers,
						openGetStream: false,
						fetch: send,
						...(options.authProvider === undefined ? {} : { authProvider: options.authProvider }),
					}),
				),
				connectTimeoutMs,
				`connecting to the ${server} MCP server`,
			);
			return client;
		} catch (error) {
			await client.close().catch(() => undefined);
			throw error;
		}
	};
	// One connection at a time. A call that finds none opens it, and calls arriving meanwhile wait for that same
	// attempt; an attempt that fails is tried again by the next call, so a network blip does not leave the server
	// gone until a restart.
	let connection: McpConnection | undefined;
	let connecting: Promise<McpConnection> | undefined;
	let closed = false;

	const current = (): Promise<McpConnection> => {
		if (closed) {
			return Promise.reject(new Error(`The ${server} MCP server is closed.`));
		}
		if (connection !== undefined) {
			return Promise.resolve(connection);
		}
		connecting ??= connect()
			.then(async (opened) => {
				// The app closed while this was connecting: the new session must not outlive it.
				if (closed) {
					await opened.close().catch(() => undefined);
					throw new Error(`The ${server} MCP server is closed.`);
				}
				connection = opened;
				return opened;
			})
			.finally(() => {
				connecting = undefined;
			});
		return connecting;
	};

	/** Drops a connection whose session was lost, unless a call that lost it at the same time already did. */
	const retire = async (lost: McpConnection): Promise<void> => {
		if (connection !== lost) {
			return;
		}
		connection = undefined;
		await lost.close().catch(() => undefined);
	};

	const close = async (): Promise<void> => {
		closed = true;
		const open = connection;
		connection = undefined;
		await open?.close().catch(() => undefined);
	};

	/**
	 * Asks `ask` of the open connection. A session the server no longer knows is not a failed question: it refused the
	 * request unrun, so the bridge reconnects once and asks again. A connection that closed may have dropped a call the
	 * server is running, so that request is asked again only when `safe`, which a tool that starts a billed run never
	 * is; otherwise it fails, and the next request opens a new connection.
	 */
	const requestOnce = async <T>(ask: (connection: McpConnection) => Promise<T>, safe: boolean): Promise<T> => {
		const used = await current();
		try {
			return await ask(used);
		} catch (error) {
			const expired = error instanceof McpSessionExpiredError;
			if (!expired && !(error instanceof McpConnectionClosedError)) {
				throw error;
			}
			await retire(used);
			if (!expired && !safe) {
				throw error;
			}
			return await ask(await current());
		}
	};

	/** The requests under way, and what waits for none to be: a server built again closes its old one once idle. */
	let busy = 0;
	let idle: (() => void) | undefined;
	const request = async <T>(ask: (connection: McpConnection) => Promise<T>, safe: boolean): Promise<T> => {
		busy += 1;
		try {
			return await requestOnce(ask, safe);
		} finally {
			busy -= 1;
			const waiting = busy === 0 ? idle : undefined;
			if (waiting !== undefined) {
				idle = undefined;
				waiting();
			}
		}
	};
	const closeWhenIdle = async (): Promise<void> => {
		if (busy > 0) {
			await new Promise<void>((resolve) => {
				const before = idle;
				idle = () => {
					before?.();
					resolve();
				};
			});
		}
		await close();
	};

	const call = (name: string, args: Record<string, unknown>, safe: boolean): Promise<CallToolResult> =>
		request((connection) => connection.callTool(name, args, { timeoutMs: callTimeoutMs }), safe);

	const read = (uri: string): Promise<ReadResourceResult> =>
		request(async (connection) => {
			if (connection.readResource === undefined) {
				throw new Error(`The ${server} MCP server's connection reads no resource.`);
			}
			return connection.readResource(uri, { timeoutMs: callTimeoutMs });
		}, true);

	const list = (): Promise<Tool[]> =>
		request(
			(connection) => within(connection.listTools(), callTimeoutMs, `listing the ${server} MCP server's tools`),
			true,
		);

	return { current, call, read, list, close, retire: closeWhenIdle };
}

/**
 * A server's tools and guidance, as a keeper's connection lists them. With `deferred`, its tools are not offered to the
 * model until a search finds them (`tool-search.ts`): a catalog connector's, never a built-in one's.
 */
export type McpListing = { tools: Tool[]; instructions?: string; deferred?: true };

/**
 * The connection a call of tool `tool` (the server's name) with `args` in conversation `id` goes through, or the
 * sentence the model reads when there is none.
 */
type KeeperOf = (id: ConversationId, tool: string, args: unknown) => Promise<Keeper | string>;

/**
 * What the model reads when a person's sign-in ends during a call, its token refused: it cannot be renewed without them,
 * so the call failed and they connect again in Settings. One that had ended already is refused before (`personOf`).
 */
const SIGN_IN_ENDED =
	"This connector's sign-in has ended, so the call was not made. Tell the person to connect it again in Settings, Connectors, then try again.";

/**
 * What the model reads when the server refused a call though the person's sign-in still holds (`SignInHeldError`):
 * Settings shows them connected, so connecting again is not the way; a later call may well go.
 */
const SIGN_IN_HELD =
	"The server refused this call though the person's sign-in still holds, so the call was not made. Try again in a moment; if it keeps failing, tell them to disconnect the connector in Settings, Connectors, and connect it again.";

/**
 * What the model reads when the person's own key is gone at a request: they disconnected it meanwhile, or it no longer
 * opens. A person not connected is refused before (`personOf`).
 */
const KEY_MISSING =
	"This connector is not connected for the person any more, so the call was not made. Tell them to connect it again in Settings, Connectors, then try again.";

/** What the model reads when the server refused the person's own key. */
const KEY_REFUSED =
	"The server refused the person's key, so the call was not made. Tell them to type their key again in Settings, Connectors, then try again.";

/**
 * Some of a server's tools set apart in an extension of their own, `name`, over the same connection, so that a
 * conversation can have them or not apart from the rest: the tools `tools` picks, with the part of the server's
 * guidance about them, `instructions`. Their names the model calls are the server's all the same.
 */
export type McpPart = { name: string; tools: (name: string) => boolean; instructions?: string };

/** The startup log's name for `server` with `count` tools. */
function toolsLabel(server: string, count: number): string {
	return `${server} (${count} tool${count === 1 ? "" : "s"})`;
}

/**
 * Extension `mcp-<server>` of `tools`, or `extensionName` when given, each called through the connection `keeperOf`
 * gives for its conversation; its section is `opening`, then the server's `instructions`, when there is either.
 */
function mcpExtension(
	server: string,
	listing: McpListing,
	keeperOf: KeeperOf,
	{
		opening,
		hooks,
		screens = false,
		extensionName = mcpExtensionName(server),
	}: { opening?: string; hooks?: McpHooks; screens?: boolean; extensionName?: string } = {},
) {
	const registrations: ToolRegistration[] = listing.tools.map((tool) => {
		const safe = mayRunTwice(tool);
		return defineTool({
			name: mcpToolName(server, tool.name),
			description:
				tool.description?.trim() || tool.title?.trim() || `The ${tool.name} tool of the ${server} MCP server.`,
			parameters: parametersOf(tool),
			// Rerun a crashed call only when the server says it only reads and is idempotent: Exa's research agent
			// is read-only but starts a new billed run, so it stays unsafe.
			...(safe ? { replay: "safe" as const } : {}),
			...(listing.deferred === true ? { deferred: true as const } : {}),
			execute: async (args, api) => {
				const keep = await keeperOf(api.conversationId, tool.name, args);
				if (typeof keep === "string") {
					return { output: [{ type: "text" as const, text: keep }], isError: true };
				}
				const sent = hooks?.prepare === undefined ? args : await hooks.prepare(tool.name, args, api.conversationId);
				let result: CallToolResult;
				try {
					result = await keep.call(tool.name, sent, safe);
				} catch (error) {
					if (error instanceof McpOAuthAuthorizationRequiredError) {
						const text = error instanceof SignInHeldError ? SIGN_IN_HELD : SIGN_IN_ENDED;
						return { output: [{ type: "text" as const, text }], isError: true };
					}
					if (error instanceof PersonalKeyError) {
						const text = error.refused ? KEY_REFUSED : KEY_MISSING;
						return { output: [{ type: "text" as const, text }], isError: true };
					}
					const failure = failureOf(error);
					const instead = failure === undefined ? undefined : await hooks?.failed?.(tool.name, failure);
					throw instead === undefined ? error : new Error(instead, { cause: error });
				}
				await hooks?.settled?.(tool.name, sent, result, api.conversationId);
				const instead =
					result.isError === true
						? await hooks?.failed?.(tool.name, { answered: true, text: textOf(result) })
						: undefined;
				// A screen the server drew for this call, for a connection that said the app draws them: the page draws it
				// again from the call's arguments when the person opens it, and the transcript keeps that there is one,
				// never what it showed; but a panel the hooks keep is kept, its page and its few fields, to draw as it was.
				const screen =
					screens &&
					screenPageOf(tool) !== undefined &&
					result.isError !== true &&
					result.structuredContent !== undefined;
				const panel = screen && hooks?.keepsScreen?.(tool.name) === true ? keptScreen(tool, result) : undefined;
				const content = instead === undefined ? toLlmContent(result) : [{ type: "text" as const, text: instead }];
				return {
					output:
						content.length > 0
							? content
							: [
									{
										type: "text" as const,
										text:
											result.isError === true
												? `${server}/${tool.name} reported an error.`
												: `${server}/${tool.name} returned nothing.`,
									},
								],
					...(result.isError === true ? { isError: true } : {}),
					details: {
						server,
						tool: tool.name,
						...(screen ? { screen: true } : {}),
						...(panel === undefined ? {} : { panel }),
					},
				};
			},
		});
	});

	const said = [opening?.trim(), listing.instructions?.trim()].filter((text) => text !== undefined && text !== "");
	const extension = defineExtension({
		name: extensionName,
		sections: said.length === 0 ? [] : [section(extensionName, () => said.join("\n\n"))],
		tools: registrations,
	});
	return {
		extension,
		extensions: [extension],
		tools: registrations.map((tool) => ({ name: tool.name, description: tool.description })),
		label: toolsLabel(server, registrations.length),
	};
}

/**
 * Connects to one MCP server and turns the tools it lists into an extension. Throws when the server cannot
 * be reached or listed: the caller decides whether to start without web access.
 */
/** What the server open on `keep` lists and says, within the connect timeout, so a silent server holds nothing up. */
async function listingOf(keep: Keeper, options: McpServerOptions): Promise<McpListing> {
	const first = await keep.current();
	const tools = await within(
		first.listTools(),
		options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS,
		`listing the ${options.name} MCP server's tools`,
	);
	const instructions = first.instructions?.trim();
	return { tools, ...(instructions === undefined || instructions === "" ? {} : { instructions }) };
}

export async function openMcpServer(options: McpServerOptions): Promise<McpServer> {
	const keep = keeper(options);
	// A server that cannot list its tools is not a half-working web access: close it and let the caller start
	// without one, rather than keep a session nothing can call.
	try {
		const listing = await listingOf(keep, options);
		return { ...mcpExtension(options.name, listing, async () => keep), close: () => keep.close() };
	} catch (error) {
		await keep.close();
		throw error;
	}
}

/** Connects to one MCP server once, for the owner's review: what it lists and says, then the connection closes. */
export async function readMcpServer(options: McpServerOptions): Promise<McpListing> {
	const keep = keeper(options);
	try {
		return await listingOf(keep, options);
	} finally {
		await keep.close();
	}
}

/** How long a person's connection stays open after its last call. */
const IDLE_MS = 10 * 60_000;

/**
 * Whom a server's calls act as, for a server each of whose callers has a connection of their own: the key of the one a
 * call of tool `tool` (the server's name) with `args` in conversation `id` acts as, or the sentence the model reads
 * when nobody may make it; and the server's options as caller `key`.
 */
export type Callers = {
	of(id: ConversationId, tool: string, args: unknown): Promise<string | { refused: string }>;
	optionsFor(key: string): McpServerOptions;
};

/**
 * An MCP server built from the tools and guidance the catalog stored, which it never lists again; it connects at its
 * first call. Its section opens with `opening`, what the connector is for. `hooks` add to the model's calls what the app
 * gives them; the app's own calls (`direct`) go as the app sends them. The tools `part` picks are in an extension of
 * their own, `part`, over the same connections. With `callers`, each call goes through its caller's connection, opened
 * at their first call and closed when idle (IDLE_MS), or when that caller is gone (`drop`); the app's own calls too
 * when they name one, else `options`'.
 */
export function storedMcpServer(
	options: McpServerOptions,
	listing: McpListing,
	opening: string,
	hooks?: McpHooks,
	part?: McpPart,
	callers?: Callers,
): McpServer {
	const keep = keeper(options);
	/** Each caller's connection, opened at their first call, and when it closes once idle. */
	const kept = new Map<string, { keep: Keeper; idle?: NodeJS.Timeout }>();
	/** The connection of caller `as`, or the server's own without one. */
	const keeperAs = (as: string | undefined): Keeper => {
		if (as === undefined || callers === undefined) {
			return keep;
		}
		const held = kept.get(as) ?? { keep: keeper(callers.optionsFor(as)) };
		kept.set(as, held);
		clearTimeout(held.idle);
		held.idle = setTimeout(() => {
			kept.delete(as);
			void held.keep.retire();
		}, IDLE_MS);
		held.idle.unref();
		return held.keep;
	};
	const keeperOf: KeeperOf = async (id, tool, args) => {
		if (callers === undefined) {
			return keep;
		}
		const as = await callers.of(id, tool, args);
		return typeof as === "string" ? keeperAs(as) : as.refused;
	};
	/** Every connection, the server's own first, each given up as `end` says. */
	const all = async (end: (keeping: Keeper) => Promise<void>) => {
		const keepers = [keep, ...[...kept.values()].map((held) => held.keep)];
		for (const held of kept.values()) {
			clearTimeout(held.idle);
		}
		kept.clear();
		await Promise.all(keepers.map(end));
	};
	// The app's own call of a tool may run again after a lost connection when the server says it only reads.
	const safeOf = (name: string) => mayRunTwice(listing.tools.find((tool) => tool.name === name));
	const screens = options.screens === true;
	const apart = part === undefined ? [] : listing.tools.filter((tool) => part.tools(tool.name));
	const main =
		part === undefined ? listing : { ...listing, tools: listing.tools.filter((tool) => !apart.includes(tool)) };
	const made = mcpExtension(options.name, main, keeperOf, { opening, hooks, screens });
	const extra =
		part === undefined
			? undefined
			: mcpExtension(
					options.name,
					{ tools: apart, ...(part.instructions === undefined ? {} : { instructions: part.instructions }) },
					keeperOf,
					{ hooks, screens, extensionName: part.name },
				);
	const tools = extra === undefined ? made.tools : [...made.tools, ...extra.tools];
	return {
		extension: made.extension,
		extensions: extra === undefined ? made.extensions : [made.extension, extra.extension],
		tools,
		label: toolsLabel(options.name, tools.length),
		direct: {
			call: (name, args, as) => keeperAs(as).call(name, args, safeOf(name)),
			read: (uri, as) => keeperAs(as).read(uri),
			list: (as) => keeperAs(as).list(),
		},
		async drop(as) {
			const held = kept.get(as);
			kept.delete(as);
			clearTimeout(held?.idle);
			await held?.keep.close();
		},
		close: () => all((keeping) => keeping.close()),
		retire: () => all((keeping) => keeping.retire()),
	};
}

/** Whose a server's calls are: the person a conversation's calls act as, and how to reach the server as them. */
export type Personal = {
	/**
	 * The person conversation `id` acts as, or the sentence the model reads where nobody's sign-in or key may go, or its
	 * person is not connected now: their call then sends nothing.
	 */
	personOf(id: ConversationId): Promise<string | { refused: string }>;
	/** The server's options as `person`: their sign-in, or their own key. */
	optionsFor(person: string): Promise<McpServerOptions>;
};

/**
 * An MCP server built from the reviewed tools, whose calls carry each person's own sign-in or key: one connection per
 * person, opened at their first call and closed when idle (IDLE_MS), or when theirs changes (`drop`).
 */
export function personalMcpServer(name: string, listing: McpListing, opening: string, personal: Personal): McpServer {
	// A person's keeper is in the map before its options are awaited: two calls at once share one connection.
	const open = new Map<string, { keep: Promise<Keeper>; idle: NodeJS.Timeout | undefined }>();
	let closed = false;
	const drop = async (person: string) => {
		const held = open.get(person);
		open.delete(person);
		clearTimeout(held?.idle);
		await (await held?.keep.catch(() => undefined))?.close();
	};
	const keeperOf: KeeperOf = async (id) => {
		const person = await personal.personOf(id);
		if (typeof person !== "string") {
			return person.refused;
		}
		if (closed) {
			return `The ${name} MCP server is closed.`;
		}
		let held = open.get(person);
		if (held === undefined) {
			const opening = personal.optionsFor(person).then(keeper);
			held = { keep: opening, idle: undefined };
			open.set(person, held);
			// One that could not be made is not kept: the next call tries again.
			opening.catch(() => {
				if (open.get(person)?.keep === opening) {
					open.delete(person);
				}
			});
		}
		clearTimeout(held.idle);
		held.idle = setTimeout(() => void drop(person), IDLE_MS);
		held.idle.unref();
		return held.keep;
	};
	return {
		...mcpExtension(name, listing, keeperOf, { opening }),
		drop,
		async close() {
			closed = true;
			await Promise.all([...open.keys()].map(drop));
		},
	};
}
