// Whose an MCP server's requests are: a bearer's token, renewed when the server refuses it, or a person's own key,
// which no refusal the model or the log reads repeats.

import { type AuthProvider, McpAuthRequiredError, type McpFetch } from "@earendil-works/pi-mcp";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import type { McpConnection } from "./mcp-connection.ts";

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
 * A person's own key a call did not go with, or that the server refused, so the call was not made, or not run; the
 * model reads why:
 * - `gone`, since they disconnected or it no longer opens, and nothing was sent (`KEY_MISSING`);
 * - `refused`, and not kept: one typed, with a 401 or a 403; or the one they kept, with a 401, then with a 401 again on
 *   a connection of its own, and which is forgotten (`KEY_REFUSED`);
 * - `held`, refused though their connection stays: with a 403, which may concern this call only; at a session's close,
 *   or a stream taken up again, which nothing checks; with a 401 the server does not repeat on a connection of its own,
 *   or not in time; once a key or a sign-in was made meanwhile; or when it could not be forgotten (`KEY_HELD`).
 *
 * `status` is the refusal's, 401 or 403: after a 401, the person's next call begins a new session
 * (`personalMcpServer`), since the server may have lost theirs.
 */
export class PersonalKeyError extends Error {
	override name = "PersonalKeyError";
	constructor(
		readonly outcome: "gone" | "refused" | "held",
		readonly status?: number,
	) {
		super(outcome === "gone" ? "the person's key is gone" : `the server refused the person's key (${outcome})`);
	}
}

/**
 * A person's own key at a request, as `keyedFetch` sends it, and for the one they keep, `forget`: once the server
 * refused it, it checks it on a connection of its own, forgets it if the server refuses it there too while it is still
 * their connection, and returns whether they are still connected.
 */
export type RequestKey = { value: string; forget?(): Promise<boolean> };

/**
 * The server refused a call's token though the person's sign-in still holds: a renewal that failed for now, a sign-in
 * made meanwhile, or a token short of the scope this call needs. Unlike the McpOAuthAuthorizationRequiredError it
 * refines, nothing ended, so the model reads that it may try again (`SIGN_IN_HELD`), not to connect again.
 */
export class SignInHeldError extends McpOAuthAuthorizationRequiredError {
	override name = "SignInHeldError";
}

/** How much of a refusal is read, in characters: pi-mcp quotes less of one. */
const REFUSAL_MAX = 8 * 1024;

/**
 * `response` to a request that carried `keys`, the values of its headers: when it is a refusal, its words without them.
 * Servers repeat a key they refuse (`Incorrect API key provided: …`), and the model and the log read a refusal.
 */
export async function withoutKeys(response: Response, keys: readonly string[]): Promise<Response> {
	if (response.ok || response.body === null) {
		return response;
	}
	const decoder = new TextDecoder();
	let said = "";
	try {
		for await (const chunk of response.body) {
			said += decoder.decode(chunk, { stream: true });
			if (said.length >= REFUSAL_MAX) {
				break;
			}
		}
	} catch {
		// Cut off: what came of it says enough.
	}
	// Whole, and without the word before it, such as `Bearer`.
	for (const secret of keys.flatMap((key) => [key, key.replace(/^\S+ /, "")])) {
		said = secret === "" ? said : said.replaceAll(secret, "[key]");
	}
	// Without its reason, which a Response takes in Latin-1 alone and nothing reads, nor a status past the last it takes.
	return new Response(said, { status: Math.min(response.status, 599), headers: response.headers });
}

/**
 * `send` with a person's own key added to each request, in header `header`: `key` gives it, read again for each
 * request, so a key changed or forgotten takes effect at the next one, the requests of a session already open included.
 * Throws a PersonalKeyError, before anything is sent when there is no key, and when the server refuses it: the key they
 * keep ends only on a 401 that a check of the key itself, on a connection of its own, finds refused too (`forget`).
 */
export function keyedFetch(send: McpFetch, header: string, key: () => Promise<RequestKey | undefined>): McpFetch {
	return async (input, init) => {
		const sent = await key();
		if (sent === undefined) {
			throw new PersonalKeyError("gone");
		}
		const headers = new Headers(init?.headers);
		headers.set(header, sent.value);
		const response = await send(input, { ...init, headers });
		const { status } = response;
		if (status !== 401 && status !== 403) {
			return withoutKeys(response, [sent.value]);
		}
		await response.body?.cancel().catch(() => undefined);
		if (sent.forget === undefined) {
			throw new PersonalKeyError("refused", status);
		}
		// A 403 may concern this call only. A 401 may too, or the session, which the server may have lost, or a request no
		// call made: `forget` checks the key itself first. Not after a session's close (DELETE) or a stream taken up again
		// (GET), only to spare checks: no call of theirs waits on either, and their next call checks it if refused too.
		const held = status === 403 || init?.method === "DELETE" || init?.method === "GET" || (await sent.forget());
		throw new PersonalKeyError(held ? "held" : "refused", status);
	};
}
