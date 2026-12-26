import type { EntryId, SubmissionId } from "@earendil-works/pi-durable";
import type { Hono } from "hono";
import { isConnectorId } from "../../extensions/connectors/catalog-model.ts";
import { BadFile } from "../../extensions/conversations/files.ts";
import type { OutgoingMessage } from "../../extensions/conversations/messaging.ts";
import type { NewChat } from "../../extensions/conversations/new-chats.ts";
import {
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
	wholeNumber,
} from "../http.ts";

/** Most files one message carries. */
const MAX_FILES = 20;

/**
 * The message a composer POST carries, or `undefined` when it has neither text nor files, is too long, names a file
 * badly, or has no usable request ID.
 */
function readMessage(
	form: Record<string, unknown>,
): (OutgoingMessage & { requestId: string; chat: NewChat }) | undefined {
	const text = field(form, "text").trim();
	const requestId = pageId(form.requestId);
	const fields = form.file === undefined ? [] : [form.file].flat();
	const files = fields.map(readFileField);
	if (files.length > MAX_FILES || files.some((file) => file === undefined)) {
		return undefined;
	}
	if ((text === "" && files.length === 0) || text.length > MAX_MESSAGE || requestId === undefined) {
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

/** Send a message; one naming a file it cannot carry is a bad request, like any other malformed message. */
async function badFile<T>(sending: Promise<T>): Promise<T | undefined> {
	try {
		return await sending;
	} catch (error) {
		if (error instanceof BadFile) {
			return undefined;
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
		const message = readMessage(await c.req.parseBody({ all: true }));
		if (message === undefined) {
			return c.text("Bad message", 400);
		}
		const { chat, ...outgoing } = message;
		const id = await badFile(me(c).start(outgoing, message.requestId, languageOf(c), chat));
		if (id === undefined) {
			return c.text("Bad message", 400);
		}
		return goTo(c, `/c/${id}`);
	});

	app.post(
		"/c/:id/messages",
		onConversation(async (c, conversation) => {
			const message = readMessage(await c.req.parseBody({ all: true }));
			if (message === undefined) {
				return c.text("Bad message", 400);
			}
			const { chat: _, ...outgoing } = message;
			const sent = await badFile(
				me(c)
					.send(conversation, outgoing, message.requestId, languageOf(c))
					.then(() => true),
			);
			if (sent === undefined) {
				return c.text("Bad message", 400);
			}
			return c.body(null, 204);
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
			const text = field(form, "text").trim();
			const requestId = pageId(form.requestId);
			if (entry === undefined || text.length > MAX_MESSAGE || requestId === undefined) {
				return c.text("Bad message", 400);
			}
			const version = await badFile(me(c).edit(conversation, entry, text, requestId, languageOf(c)));
			return version === undefined ? c.text("Bad message", 400) : goTo(c, `/c/${version}`);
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
			const version = await badFile(me(c).retry(conversation, entry, languageOf(c)));
			return version === undefined ? c.text("Bad message", 400) : goTo(c, `/c/${version}`);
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
	// answer is another person's: the message then goes first after it. One no longer queued (taken up or withdrawn
	// meanwhile) is a conflict; the stream shows where it went. One a limit keeps from the model stays queued, for the
	// run's end to refuse it with its notice, and the page says why (`LimitReached`).
	app.post(
		"/c/:id/queue/:submission/steer",
		onConversation(async (c, conversation) => {
			const submission = parseId<SubmissionId>(c.req.param("submission") ?? "");
			if (submission === undefined) {
				return c.notFound();
			}
			if ((await me(c).steer(conversation, submission, languageOf(c))) === "gone") {
				return c.text("Not queued", 409);
			}
			return c.body(null, 204);
		}),
	);
}
