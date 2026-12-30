// The text a model's failed answer leaves: each provider's client writes the HTTP status, its own name and what came
// back in its own way, down to a proxy's whole HTML page or a JSON body.

import { cut, visibleLine } from "./text.ts";

/** What a failed answer says: the HTTP status it came with, and words a person can read, each when there is one. */
export type ModelError = { status?: number; words?: string };

/** What a client writes first: an error of its own name with the status, or the status alone, not a count. */
const HEAD =
	/^(?:[\w .-]{1,40} error \((\d{3})\)|([45]\d{2})(?=[\s:]|$)(?!\s+(?:tokens|characters|requests|messages|images|files|credits|seconds|minutes)\b)):?\s*/i;
/** Where a body starts in the text: a JSON object, or a page. */
const BODY = /\{\s*"|<(?:!doctype|html|head|body)\b/i;
/** The message of a JSON body that was cut before its end. */
const CUT_MESSAGE = /"message"\s*:\s*"((?:[^"\\]|\\.)+)/;
/** The most words kept: two or three sentences. */
const WORDS_MAX = 300;
/** How many bodies one inside the other are opened: a gateway's error quotes its provider's, as text. */
const DEPTH_MAX = 4;

/** `text`, a failed answer's, read for what it says: never markup, and of a JSON body only its message. */
export function modelErrorOf(text: string, depth = 0): ModelError {
	let rest = text.trim();
	let status: number | undefined;
	for (let head = HEAD.exec(rest); head !== null; head = HEAD.exec(rest)) {
		status ??= Number(head[1] ?? head[2]);
		rest = rest.slice(head[0].length);
	}
	const at = rest.search(BODY);
	const inside = at === -1 || depth === DEPTH_MAX ? {} : ofBody(rest.slice(at), depth);
	const before = visibleLine(at === -1 ? rest : rest.slice(0, at).replace(/[\s:]+$/, ""));
	// What the clients write themselves for an answer with nothing in it.
	const own = before === "status code (no body)" ? "" : cut(before, WORDS_MAX, true);
	const words = inside.words ?? (own === "" ? undefined : own);
	status ??= inside.status;
	return { ...(status === undefined ? {} : { status }), ...(words === undefined ? {} : { words }) };
}

/** What `body` says, a JSON object or a page, which says nothing. */
function ofBody(body: string, depth: number): ModelError {
	if (!body.startsWith("{")) {
		return {};
	}
	let said: unknown;
	let status: unknown;
	try {
		const parsed = JSON.parse(body) as Record<string, unknown>;
		const error = typeof parsed.error === "object" && parsed.error !== null ? { ...parsed.error } : {};
		const { message, code } = error as Record<string, unknown>;
		said = [message, parsed.error, parsed.message, parsed.detail].find(
			(text) => typeof text === "string" && text !== "",
		);
		status = [code, parsed.code, parsed.status].find((number) => Number.isInteger(number));
	} catch {
		said = CUT_MESSAGE.exec(body)?.[1]
			?.replace(/\\(?:n|t)/g, " ")
			.replace(/\\(.)/g, "$1");
	}
	const inside = typeof said === "string" ? modelErrorOf(said, depth + 1) : {};
	return typeof status === "number" && status >= 400 && status < 600 ? { ...inside, status } : inside;
}

/** A failed answer's `text` in short, which reads back as the same error: its status, then its words. */
export function shortModelError(text: string): string {
	const { status, words } = modelErrorOf(text);
	return [status, words].filter((part) => part !== undefined).join(" ");
}
