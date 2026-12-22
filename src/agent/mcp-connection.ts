// The connection to an MCP server: one at a time, opened when first needed and again after it was lost, with a deadline
// on all it asks, so a silent server holds nothing up.

import {
	type AuthProvider,
	type CallToolResult,
	type ClientCapabilities,
	McpClient,
	McpConnectionClosedError,
	type McpFetch,
	McpSessionExpiredError,
	type ReadResourceResult,
	StreamableHttpTransport,
	type Tool,
} from "@earendil-works/pi-mcp";
import { withoutKeys } from "./mcp-auth.ts";

const CLIENT = { name: "mamilou", version: "1.0.0" };
export const CONNECT_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 60_000;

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

/** A deadline the bridge itself set (`within`) passed: the server gave no answer in time. */
export class TimedOutError extends Error {
	override name = "TimedOutError";
}

/** Resolves like `promise`, or rejects once `ms` pass, so a silent server cannot hold up startup, or a call. */
export async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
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
export type Keeper = {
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
export function keeper(options: McpServerOptions): Keeper {
	const connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
	const callTimeoutMs = options.callTimeoutMs ?? CALL_TIMEOUT_MS;
	const server = options.name;
	// The headers carry the server's API key: a redirect, to whatever host, must not take it along.
	const ask: McpFetch = options.fetch ?? ((input, init) => fetch(input, { ...init, redirect: "error" }));
	const send: McpFetch = async (input, init) => {
		const signedIn = new Headers(init?.headers).get("authorization") ?? "";
		return withoutKeys(await ask(input, init), [...Object.values(options.headers ?? {}), signedIn]);
	};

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
