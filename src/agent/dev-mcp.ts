// A faux MCP server for local development and tests, beside the faux model: while it runs, the catalog's addresses
// `https://faux.invalid/mcp`, `https://faux.invalid/signin`, which takes each person's sign-in through a faux
// authorization server, and `https://faux.invalid/key`, which takes each person's own key in a header it checks, reach
// this instead of the network (`.invalid` never resolves anywhere). It lists a tool that only reads, one that changes
// something and one that would send a message, so a review proposes each mode, and answers each call with a line of
// text. It never runs with a real model.

import type { CallToolResult, McpFetch, Tool } from "@earendil-works/pi-mcp";
import type { McpConnection } from "../shared/mcp-connection.ts";

/** The address the faux server answers at. */
export const DEV_MCP_ADDRESS = "https://faux.invalid/mcp";

const TOOLS: Tool[] = [
	{
		name: "lookup_word",
		title: "Look up a word",
		description: "Looks up a word in the faux dictionary and returns its meaning.",
		inputSchema: { type: "object", properties: { word: { type: "string" } }, required: ["word"] },
		annotations: { readOnlyHint: true, idempotentHint: true },
	},
	{
		name: "save_word",
		title: "Save a word",
		description: "Saves a word to the faux word list.",
		inputSchema: { type: "object", properties: { word: { type: "string" } }, required: ["word"] },
	},
	{
		name: "send_postcard",
		title: "Send a postcard",
		description: "Sends a postcard with a message to an address.",
		inputSchema: {
			type: "object",
			properties: { to: { type: "string" }, message: { type: "string" } },
			required: ["to", "message"],
		},
		annotations: { destructiveHint: true },
	},
];

/** A connection to the faux server. */
export function devMcpConnection(): McpConnection {
	return {
		instructions: "The faux dictionary: use lookup_word for what a word means.",
		listTools: async () => structuredClone(TOOLS),
		callTool: async (name, args): Promise<CallToolResult> => ({
			content: [{ type: "text", text: `Faux ${name}: ${JSON.stringify(args ?? {})}` }],
		}),
		close: async () => undefined,
	};
}

/** The address of the faux server that takes each person's sign-in, through the faux authorization server below. */
export const DEV_SIGN_IN_ADDRESS = "https://faux.invalid/signin";

/**
 * `fetch` for the faux authorization server, with no network: its metadata, a registration and a token exchange that
 * always succeed. Its sign-in page is the app's own callback, with a code already in its address, so the sign-in can be
 * tried in a browser with the faux model alone.
 */
export function devSignInFetch(appUrl: string): McpFetch {
	const json = (body: unknown) =>
		new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
	return async (input) => {
		const url = new URL(String(input));
		if (url.origin !== "https://faux.invalid") {
			return new Response("not the faux server", { status: 404 });
		}
		if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
			return json({ resource: DEV_SIGN_IN_ADDRESS, authorization_servers: ["https://faux.invalid"] });
		}
		if (url.pathname.startsWith("/.well-known/oauth-authorization-server")) {
			return json({
				issuer: "https://faux.invalid",
				// Straight back with a code: pi-mcp adds the state and the rest to this address's query.
				authorization_endpoint: `${appUrl}/settings/connectors/callback?code=faux-code`,
				token_endpoint: "https://faux.invalid/token",
				registration_endpoint: "https://faux.invalid/register",
				response_types_supported: ["code"],
				code_challenge_methods_supported: ["S256"],
			});
		}
		if (url.pathname === "/register") {
			return json({ client_id: "faux-client", redirect_uris: [`${appUrl}/settings/connectors/callback`] });
		}
		if (url.pathname === "/token") {
			return json({
				access_token: "faux-token",
				token_type: "Bearer",
				expires_in: 3600,
				refresh_token: "faux-refresh",
			});
		}
		return new Response("not found", { status: 404 });
	};
}

/**
 * The address of the faux server that takes each person's own key: the faux dictionary again, behind
 * `Authorization: Bearer <key>` (`DEV_KEY_HEADER`).
 */
export const DEV_KEY_ADDRESS = "https://faux.invalid/key";

/** The header the faux server reads a key from, and the word before it. */
export const DEV_KEY_HEADER = { header: "Authorization", prefix: "Bearer" };

/** The key the faux server refuses; it takes any other. */
export const DEV_KEY_REFUSED = "refused-key";

/**
 * A request to the faux key server, as it heard it: the key it carried, when it carried one, and its JSON-RPC method.
 */
export type DevKeyRequest = { key: string | undefined; method: string | undefined };

/**
 * `fetch` for the faux server that takes each person's own key, with no network: it speaks MCP over plain JSON, and
 * answers a request with no key, or with DEV_KEY_REFUSED, with a 401. It answers at DEV_SIGN_IN_ADDRESS too, where the
 * key is the token of a sign-in through the faux authorization server, so a connector there takes a sign-in or a key,
 * and a sign-in's token really goes with its calls. Each request it hears goes to `heard`, so a test sees which key
 * reached it; the key itself never goes in an answer.
 */
export function devKeyFetch(heard?: (request: DevKeyRequest) => void): McpFetch {
	return async (input, init) => {
		const url = new URL(String(input));
		if (![DEV_KEY_ADDRESS, DEV_SIGN_IN_ADDRESS].includes(url.origin + url.pathname)) {
			return new Response("not the faux server", { status: 404 });
		}
		const authorization = new Headers(init?.headers).get(DEV_KEY_HEADER.header);
		const prefix = `${DEV_KEY_HEADER.prefix} `;
		const key = authorization?.startsWith(prefix) === true ? authorization.slice(prefix.length) : undefined;
		const message =
			typeof init?.body === "string"
				? (JSON.parse(init.body) as { id?: number | string; method?: string; params?: Record<string, unknown> })
				: {};
		heard?.({ key, method: message.method });
		if (key === undefined || key === "" || key === DEV_KEY_REFUSED) {
			return new Response("a key is needed", { status: 401 });
		}
		// A notification, or the session's close: nothing to answer.
		if (message.id === undefined) {
			return new Response(null, { status: 202 });
		}
		const answer = (result: unknown) => Response.json({ jsonrpc: "2.0", id: message.id, result });
		const connection = devMcpConnection();
		switch (message.method) {
			case "initialize":
				return answer({
					protocolVersion: "2025-06-18",
					capabilities: { tools: {} },
					serverInfo: { name: "faux-key", version: "1" },
					instructions: connection.instructions,
				});
			case "tools/list":
				return answer({ tools: await connection.listTools() });
			case "tools/call": {
				const { name, arguments: args } = (message.params ?? {}) as {
					name?: string;
					arguments?: Record<string, unknown>;
				};
				return answer(await connection.callTool(name ?? "", args));
			}
			default:
				return Response.json({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
		}
	};
}
