import type { EntryId, SubmissionId } from "@earendil-works/pi-durable";
import type { Hono } from "hono";
import { isConnectorId } from "../../extensions/connectors/catalog-model.ts";
import { BadFile } from "../../extensions/conversations/files.ts";
import type { OutgoingMessage } from "../../extensions/conversations/messaging.ts";
import type { NewChat } from "../../extensions/conversations/new-chats.ts";
import { t } from "../../i18n.ts";
import type { Language } from "../../shared/language.ts";
import {
	type Context,
	type Env,
	field,
	goTo,
	languageOf,
	MAX_MESSAGE,
	me,
	onConversation,
	pageId,
	parseId,
	readFileField,
	sayWhy,
	wholeNumber,
} from "../http.ts";

/** Most files one message carries. */
const MAX_FILES = 20;

/** A form's `file` fields: none, one, or several (`parseBody` with `all`). */
const filesIn = (form: Record<string, unknown>) => (form.file === undefined ? [] : [form.file].flat());

/** Why a message is more than one may be, which its writer is told: too long, or with too many files. */
function tooMuch(form: Record<string, unknown>, language: Language): string | undefined {
	const { length } = field(form, "text").trim();
	const figure = (value: number) => new Intl.NumberFormat(language).format(value);
	if (length > MAX_MESSAGE) {
		return t(language, "messageTooLong", { max: figure(MAX_MESSAGE), count: figure(length) });
	}
	return filesIn(form).length > MAX_FILES ? t(language, "messageTooManyFiles", { max: figure(MAX_FILES) }) : undefined;
}

/**
 * The message a composer POST carries, or `undefined` when it has neither text nor files, names a file badly, or has no
 * usable request ID. Too long or with too many files, it was refused already (`tooMuch`).
 */
function readMessage(
	form: Record<string, unknown>,
): (OutgoingMessage & { requestId: string; chat: NewChat }) | undefined {
	const text = field(form, "text").trim();
	const requestId = pageId(form.requestId);
	const files = filesIn(form).map(readFileField);
	if (files.some((file) => file === undefined)) {
		return undefined;
	}
	if ((text === "" && files.length === 0) || requestId === undefined) {
		return undefined;
	}
	// What a new chat starts in, from the draft: its project, whether it reads the library (the composer menu's
	// switch, on unless the person turned it off), its connectors' switches, and the entry of MODELS picked in its model
	// menu, none unless the person picked one, which follows `default` (one that is no entry is refused, as a 400).
	const project = wholeNumber(field(form, "project"));
	const library = form.library !== "off";
	const connectors = readConnectors(form);
	const model = field(form, "model") || undefined;
	return {
		text,
		files: files.filter((file) => file !== undefined),
		requestId,
		chat: { project, library, connectors, model },
	};
}

/**
 * The connector switches a form carries, `connector-<id>` as `on` or `off`, by id; any other field is left out, and a
 * connector that is not set up is ignored when the conversation starts (`connectors.ts`).
 */
function readConnectors(form: Record<string, unknown>): Record<string, boolean> {
	const switched: Record<string, boolean> = {};
	for (const name of Object.keys(form)) {
		const id = name.startsWith("connector-") ? name.slice("connector-".length) : undefined;
		const value = field(form, name);
		if (id !== undefined && isConnectorId(id) && (value === "on" || value === "off")) {
			switched[id] = value === "on";
		}
	}
	return switched;
}

/** Send a message, and answer with what `sent` makes of it; one naming a file no longer stored says so instead. */
async function sending<T>(c: Context, message: Promise<T>, sent: (value: T) => Response): Promise<Response> {
	try {
		return sent(await message);
	} catch (error) {
		if (error instanceof BadFile) {
			return sayWhy(c, t(languageOf(c), "messageFileGone"), 409);
		}
		throw error;
	}
}

/**
 * What the person says: a new conversation's first message, the next ones, a version of the thread from an earlier one,
 * the last one asked again, a branch from an answer, and a queued message the running answer reads now.
 */
export function messageRoutes(app: Hono<Env>): void {
	// The draft's first message: the conversation is created now, and the page navigates to it.
	app.post("/new/messages", async (c) => {
		const form = await c.req.parseBody({ all: true });
		const why = tooMuch(form, languageOf(c));
		if (why !== undefined) {
			return sayWhy(c, why, 413);
		}
		const message = readMessage(form);
		if (message === undefined) {
			return c.text("Bad message", 400);
		}
		const { chat, ...outgoing } = message;
		const started = me(c).start(outgoing, message.requestId, languageOf(c), chat);
		return sending(c, started, (id) => goTo(c, `/c/${id}`));
	});

	app.post(
		"/c/:id/messages",
		onConversation(async (c, conversation) => {
			const form = await c.req.parseBody({ all: true });
			const why = tooMuch(form, languageOf(c));
			if (why !== undefined) {
				return sayWhy(c, why, 413);
			}
			const message = readMessage(form);
			if (message === undefined) {
				return c.text("Bad message", 400);
			}
			const { chat: _, ...outgoing } = message;
			const sent = me(c).send(conversation, outgoing, message.requestId, languageOf(c));
			return sending(c, sent, () => c.body(null, 204));
		}),
	);

	// A version of the thread in which one of the reader's messages says something else, which the page navigates to:
	// its files go with it, so it may say nothing when it has some, as a message from the composer may. Sent again with
	// the same request ID, it is the same version.
	app.post(
		"/c/:id/messages/:entry/edit",
		onConversation(async (c, conversation) => {
			const entry = parseId<EntryId>(c.req.param("entry") ?? "");
			const form = await c.req.parseBody();
			const why = tooMuch(form, languageOf(c));
			if (why !== undefined) {
				return sayWhy(c, why, 413);
			}
			const requestId = pageId(form.requestId);
			if (entry === undefined || requestId === undefined) {
				return c.text("Bad message", 400);
			}
			const edited = me(c).edit(conversation, entry, field(form, "text").trim(), requestId, languageOf(c));
			return sending(c, edited, (version) => goTo(c, `/c/${version}`));
		}),
	);

	// The reader's last message asked again, in a version of the thread the page navigates to: refused once it is no
	// longer the last (a stale page) or when its answer changed something, and while a limit would keep it from the
	// model again, which the page says (`LimitReached`). Asked again, it is the same version.
	app.post(
		"/c/:id/retry",
		onConversation(async (c, conversation) => {
			const entry = parseId<EntryId>(field(await c.req.parseBody(), "entry"));
			if (entry === undefined) {
				return c.text("Bad entry", 400);
			}
			return sending(c, me(c).retry(conversation, entry, languageOf(c)), (version) => goTo(c, `/c/${version}`));
		}),
	);

	// A branch from one of the conversation's answers, its owner's alone: a thread of its own, which the page navigates
	// to. Asked again for the same answer, it is the same branch.
	app.post(
		"/c/:id/branch",
		onConversation(async (c, conversation) => {
			const entry = parseId<EntryId>(field(await c.req.parseBody(), "entry"));
			if (entry === undefined) {
				return c.text("Bad entry", 400);
			}
			return goTo(c, `/c/${await me(c).branch(conversation, entry)}`);
		}),
	);

	// "Send now" on a queued message: the running answer reads it at its next step rather than after it, unless that
	// answer is another person's: the message then goes first after it. One no longer queued, taken up or withdrawn
	// meanwhile, waits for nothing: the stream shows where it went. One a limit keeps from the model stays queued, for
	// the run's end to refuse it with its notice, and the page says why (`LimitReached`).
	app.post(
		"/c/:id/queue/:submission/steer",
		onConversation(async (c, conversation) => {
			const submission = parseId<SubmissionId>(c.req.param("submission") ?? "");
			if (submission === undefined) {
				return c.notFound();
			}
			await me(c).steer(conversation, submission, languageOf(c));
			return c.body(null, 204);
		}),
	);
}
