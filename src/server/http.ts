// What every route reads from a request, and the limits it holds requests to.
import type { Conversation, ConversationId, EntryId, SubmissionId } from "@earendil-works/pi-durable";
import type { Hono, Context as HonoContext } from "hono";
import { getCookie } from "hono/cookie";
import type { JSX } from "hono/jsx/jsx-runtime";
import type { ClientErrorStatusCode, ContentfulStatusCode } from "hono/utils/http-status";
import type { Agent } from "../agent/agent.ts";
import { isSha } from "../shared/file-store.ts";
import { isLanguage, type Language, preferredLanguage } from "../shared/language.ts";
import { isTheme, type Theme } from "../ui/theme.ts";

/**
 * What every request carries, set before any route runs (`app.tsx`): the agent, and the person it is from, by address,
 * as SIGN_IN says (`identity.ts`).
 */
export type Env = { Variables: { agent: Agent; person: string } };
export type Context = HonoContext<Env>;

/** What one person sees and does (`agent.as`). */
export type Me = ReturnType<Agent["as"]>;

/** The agent of the person a request is from. */
export const me = (c: Context): Me => c.get("agent").as(c.get("person"));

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

/**
 * Where the composer uploads a file: its body, past MAX_BODY too, is written to disk as it comes, never held in memory
 * (`routes/files.tsx`).
 */
export const UPLOAD_PATH = "/files";

/**
 * A conversation's chip's calls, where a panel sends a part of a file, which the service takes up to 2 MB at a time in
 * base64: read in memory past MAX_BODY, up to SCREEN_CALL_BODY (`routes/apps.tsx` refuses a screen's longer than a
 * button's).
 */
export const SCREEN_CALL_PATH = /^\/c\/[^/]+\/screens\/[^/]+\/call$/;
export const SCREEN_CALL_BODY = 3 * 1024 * 1024;

/**
 * Where dictation sends a recording, as the request's whole body: read in memory up to TRANSCRIBE_BODY, which a
 * recording the page stops at 5 minutes stays well under.
 */
export const TRANSCRIBE_PATH = "/transcribe";
export const TRANSCRIBE_BODY = 10 * 1024 * 1024;

/** A form field as text: empty when absent, a file, or a list (`parseBody` with `all`, for one sent twice). */
export function field(form: Record<string, unknown>, name: string): string {
	const value = form[name];
	return typeof value === "string" ? value : "";
}

/** A conversation's, an entry's or a submission's id as a URL or a form names it, or `undefined` when it is not one. */
export function parseId<T extends ConversationId | EntryId | SubmissionId>(value: string): T | undefined {
	if (!/^\d+$/.test(value)) {
		return undefined;
	}
	const id = Number(value);
	return Number.isSafeInteger(id) && id > 0 ? (id as T) : undefined;
}

/**
 * The conversation open on the page a request comes from, read from htmx's `HX-Current-URL`: the row of a thread with
 * several versions is the one open there, and deleting it moves the page elsewhere.
 */
export function openOn(c: Context): ConversationId | undefined {
	const match = /^\/c\/(\d+)$/.exec(pathOn(c) ?? "");
	return match?.[1] === undefined ? undefined : parseId<ConversationId>(match[1]);
}

/**
 * An id the page made for what it asks, so that asking again is the same request, or for itself; `undefined` when
 * `value` is none.
 */
export function pageId(value: unknown): string | undefined {
	return typeof value === "string" && /^[\w-]{8,64}$/.test(value) ? value : undefined;
}

/**
 * The conversation a `/c/:id` route names, or `undefined` when the id is malformed or unknown, or names one the
 * person does not read: the route 404s, as for one that does not exist.
 */
async function conversationOf(c: Context): Promise<Conversation | undefined> {
	const id = parseId<ConversationId>(c.req.param("id") ?? "");
	return id === undefined ? undefined : me(c).get(id);
}

/** A route on the conversation its `/c/:id` names: one the person does not read is a 404, as one that is not there. */
export function onConversation(handler: (c: Context, conversation: Conversation) => Response | Promise<Response>) {
	return async (c: Context) => {
		const conversation = await conversationOf(c);
		return conversation === undefined ? c.notFound() : handler(c, conversation);
	};
}

/** Every route `path` fits, `/x/*` with `/x` itself, is not found unless `open`. */
export function gate(app: Hono<Env>, path: string, open: (c: Context) => boolean): void {
	app.use(path, async (c, next) => (open(c) ? next() : c.notFound()));
}

/** Tells htmx to open `path`: it cannot follow a normal redirect from a fetch. */
export function goTo(c: Context, path: string) {
	c.header("HX-Redirect", path);
	return c.body(null, 204);
}

/**
 * A refusal, or the failure of a service behind Mamilou, with why in `words`, which are for the person and in their
 * language: `App-Reason` says so, and the page shows them where the request was made, or in a toast (app/connection.js).
 * Any other failed answer's words, a route's own short ones or a proxy's page, are never shown: the page says what it
 * knows of the cause instead.
 */
export function sayWhy(c: Context, words: string, status: ClientErrorStatusCode) {
	c.header("App-Reason", "1");
	return c.text(words, status);
}

/** A whole `page`: never cached, since pages are live snapshots. */
export async function pageResponse(c: Context, page: JSX.Element, status: ContentfulStatusCode = 200) {
	c.header("Cache-Control", "no-store");
	return c.html(`<!doctype html>${await page.toString()}`, status);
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

/**
 * Where the content of the page a request comes from is fetched again: a project's, the Scheduled, the Documents or the
 * Notes page.
 */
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
