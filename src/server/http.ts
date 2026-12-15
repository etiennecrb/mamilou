// What every route reads from a request, and the limits it holds requests to.
import type { ConversationId, SubmissionId } from "@earendil-works/pi-durable";
import type { Context as HonoContext } from "hono";
import { getCookie } from "hono/cookie";
import type { Agent } from "../agent/agent.ts";
import { BadFile, isSha } from "../agent/files.ts";
import { isLanguage, type Language, preferredLanguage } from "../i18n.ts";
import { isTheme, type Theme } from "../ui/theme.ts";

/** The person a request is from, by address: set before any route runs, as SIGN_IN says (`identity.ts`). */
export type Env = { Variables: { person: string } };
export type Context = HonoContext<Env>;

/** What one person sees and does (`agent.as`). */
export type Me = ReturnType<Agent["as"]>;

export function languageOf(c: Context): Language {
	const stored = getCookie(c, "lang");
	return isLanguage(stored) ? stored : preferredLanguage(c.req.header("accept-language"));
}

export function themeOf(c: Context): Theme {
	const stored = getCookie(c, "theme");
	return isTheme(stored) ? stored : "system";
}

/** Longest message the composer may send, in UTF-16 code units (`text.length`). */
export const MAX_MESSAGE = 20_000;
/**
 * Largest request body read at all. A code unit is at most 3 UTF-8 bytes, so 9 bytes once form-encoded: a valid
 * message stays under 180 KB, and anything bigger is refused before it is read into memory.
 */
export const MAX_BODY = 256 * 1024;

/** Where the composer uploads a file: the only route whose body is past MAX_BODY, and it is never held in memory. */
export const UPLOAD_PATH = "/files";

/**
 * A conversation's chip's calls, where a panel sends a part of a file, which the service takes up to 2 MB at a time in
 * base64: the one route read in memory past MAX_BODY, up to SCREEN_CALL_BODY (`routes/apps.tsx` refuses a screen's
 * longer than a button's).
 */
export const SCREEN_CALL_PATH = /^\/c\/[^/]+\/screens\/[^/]+\/call$/;
export const SCREEN_CALL_BODY = 3 * 1024 * 1024;

/**
 * Where dictation sends a recording, as the request's whole body: read in memory up to TRANSCRIBE_BODY, which a
 * recording the page stops at 5 minutes stays well under.
 */
export const TRANSCRIBE_PATH = "/transcribe";
export const TRANSCRIBE_BODY = 10 * 1024 * 1024;

/**
 * `Content-Disposition` for a download under `name`: `filename*` carries it whole, and `filename` an ASCII stand-in for
 * the clients that only read that one.
 */
export function disposition(kind: "inline" | "attachment", stored: string): string {
	// A name stored before `cleanName` made it well formed could hold a lone surrogate, which encodeURIComponent throws on.
	const name = stored.toWellFormed();
	const encoded = encodeURIComponent(name).replace(
		/['()*]/g,
		(char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
	);
	const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
	return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** A form field as text: absent, or sent twice, is empty. */
export function field(form: Record<string, unknown>, name: string): string {
	const value = form[name];
	return typeof value === "string" ? value : "";
}

/** A conversation's or a submission's id as a URL names it, or `undefined` when it is not one. */
export function parseId<T extends ConversationId | SubmissionId>(value: string): T | undefined {
	if (!/^\d+$/.test(value)) {
		return undefined;
	}
	const id = Number(value);
	return Number.isSafeInteger(id) && id > 0 ? (id as T) : undefined;
}

/**
 * The conversation open on the page a request comes from, read from htmx's `HX-Current-URL`: the sidebar marks it,
 * and deleting it moves the page elsewhere.
 */
export function openOn(c: Context): ConversationId | undefined {
	const match = /^\/c\/(\d+)$/.exec(pathOn(c) ?? "");
	return match?.[1] === undefined ? undefined : parseId<ConversationId>(match[1]);
}

/** A whole page, rendered as `html`: never cached, since pages are live snapshots. */
export function pageResponse(c: Context, html: string | undefined) {
	c.header("Cache-Control", "no-store");
	return c.html(`<!doctype html>${html ?? ""}`);
}

/**
 * The longest file name a request may carry: a name as a device picked it, or as the app stored it, which `cleanName`
 * then shortens to what is kept. Either is far shorter.
 */
export const FILE_NAME_FIELD_MAX = 512;

/** A `file` field of the composer: a stored file's hash, a slash, and the name it was picked under. */
export function readFileField(value: unknown): { sha: string; name: string } | undefined {
	if (typeof value !== "string") {
		return undefined;
	}
	const slash = value.indexOf("/");
	const sha = value.slice(0, slash);
	const name = value.slice(slash + 1);
	return slash > 0 && isSha(sha) && name !== "" && name.length <= FILE_NAME_FIELD_MAX ? { sha, name } : undefined;
}

/** Send a message; one naming a file it cannot carry is a bad request, like any other malformed message. */
export async function badFile<T>(sending: Promise<T>): Promise<T | undefined> {
	try {
		return await sending;
	} catch (error) {
		if (error instanceof BadFile) {
			return undefined;
		}
		throw error;
	}
}

/** A whole number as a form or a route writes it, an id or a revision, or `undefined` when it is not one. */
export function wholeNumber(value: string): number | undefined {
	return /^\d{1,15}$/.test(value) ? Number(value) : undefined;
}

/** A number in a route: a note's id, or a version's place. */
export function numberParam(c: Context, name: string): number | undefined {
	return wholeNumber(c.req.param(name) ?? "");
}

/** The path of the page a request comes from, read from htmx's `HX-Current-URL`. */
export function pathOn(c: Context): string | undefined {
	const url = c.req.header("hx-current-url");
	return url === undefined || !URL.canParse(url) ? undefined : new URL(url).pathname;
}

/** Where the content of the page a request comes from is fetched again: a project's, the Documents or the Notes page. */
export function pageMain(c: Context): string {
	const project = projectOn(c);
	if (project !== undefined) {
		return `/projects/${project}/main`;
	}
	if (pathOn(c) === "/scheduled") {
		return "/scheduled/main";
	}
	return pathOn(c) === "/library" ? "/library/main" : "/notes/main";
}

/** The project open on the page a request comes from; none on another page. */
export function projectOn(c: Context): number | undefined {
	const match = /^\/projects\/(\d{1,15})$/.exec(pathOn(c) ?? "");
	return match?.[1] === undefined ? undefined : Number(match[1]);
}

/** The project whose draft page (`/projects/:id/new`) a request comes from, where a new conversation starts in it. */
export function draftProjectOn(c: Context): number | undefined {
	const match = /^\/projects\/(\d{1,15})\/new$/.exec(pathOn(c) ?? "");
	return match?.[1] === undefined ? undefined : Number(match[1]);
}
