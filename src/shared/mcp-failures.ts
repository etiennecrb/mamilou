// What a call of an MCP server's tool that failed was: the server's own answer, or none at all, or a person's own
// connection that could not make it.

import {
	McpConnectionClosedError,
	McpError,
	McpHttpError,
	McpInitializeRejectedError,
	McpTimeoutError,
} from "@earendil-works/pi-mcp";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import { PersonalKeyError, SignInHeldError } from "./mcp-auth.ts";
import { TimedOutError } from "./mcp-connection.ts";

/**
 * A call that failed, as `McpHooks.failed` hears it: the text the server answered with, as an error result, a JSON-RPC
 * error (with its `code`) or an HTTP error (with its status in the text), or the error thrown when it gave no answer: a
 * lost connection, a timeout or the network's failure.
 */
export type McpFailure = { answered: true; text: string; code?: number } | { answered: false; text: string };

/** The network's own errors, as Node names them, on fetch's error or its causes. */
const NETWORK_CODE = /^(?:ECONN\w+|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|EPIPE|ENETUNREACH|EHOSTUNREACH|UND_ERR_\w+)$/;

/** Whether `error` says the server gave no answer: a lost connection, a timeout, or a request the network failed. */
function unanswered(error: unknown): boolean {
	if (error instanceof McpConnectionClosedError || error instanceof McpTimeoutError || error instanceof TimedOutError) {
		return true;
	}
	for (let cause: unknown = error, depth = 0; cause instanceof Error && depth < 5; cause = cause.cause, depth++) {
		const code = (cause as { code?: unknown }).code;
		// `fetch` ended by a signal's own deadline names its error, whose code is a number.
		if ((typeof code === "string" && NETWORK_CODE.test(code)) || cause.name === "TimeoutError") {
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
export function failureOf(error: unknown): McpFailure | undefined {
	if (error instanceof McpError) {
		return { answered: true, text: error.message, code: error.code };
	}
	if (error instanceof McpHttpError) {
		return { answered: true, text: `HTTP ${error.status}: ${error.message}` };
	}
	return unanswered(error) ? { answered: false, text: (error as Error).message } : undefined;
}

/** What a Google server says, with a 400, of a key it does not know: its reason, and its words. */
const GOOGLE_REFUSAL = /API_KEY_INVALID|API key not valid/;

/** What `error` says a server refused: the key it was asked with, by its own words, or whoever asked; else nothing. */
export function refusalIn(error: unknown): "key" | "access" | undefined {
	// pi-mcp asks once more, another way, after a 400 to its first request: that first answer is the one that says why.
	const answer = error instanceof McpInitializeRejectedError ? error.rejection : error;
	if (!(answer instanceof McpHttpError)) {
		return undefined;
	}
	if (answer.status === 401 || answer.status === 403) {
		return "access";
	}
	return answer.status === 400 && GOOGLE_REFUSAL.test(answer.body) ? "key" : undefined;
}

/**
 * What the model reads when a person's sign-in ends during a call, its token refused: it cannot be renewed without
 * them, so the call failed and they connect again in Settings. One that had ended already is refused before
 * (`personOf`).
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

/** What the model reads when the server refused the person's own key, which is forgotten: Settings offers it again. */
const KEY_REFUSED =
	"The server refused the person's key, so the call was not made. Tell them to type their key again in Settings, Connectors, then try again.";

/**
 * What the model reads when the server refused a call with the person's own key, which is kept (`held`): Settings shows
 * them connected, so typing it again is not the way; a later call may well go.
 */
const KEY_HELD =
	"The server refused this call with the person's key, which is still kept, so the call was not made. Try again in a moment; if it keeps failing, tell them to disconnect the connector in Settings, Connectors, and connect it again with a key that allows it.";

/** Why a person's own connection could not make a call, as the model reads it; `undefined` for any other error. */
export function connectionLost(error: unknown): string | undefined {
	if (error instanceof McpOAuthAuthorizationRequiredError) {
		return error instanceof SignInHeldError ? SIGN_IN_HELD : SIGN_IN_ENDED;
	}
	if (error instanceof PersonalKeyError) {
		return { gone: KEY_MISSING, refused: KEY_REFUSED, held: KEY_HELD }[error.outcome];
	}
	return undefined;
}
