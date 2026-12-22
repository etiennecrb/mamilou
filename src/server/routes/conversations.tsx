import type { EntryId, SubmissionId } from "@earendil-works/pi-durable";
import type { Hono } from "hono";
import { type Agent, context } from "../../agent/agent.ts";
import { QUESTIONS_MAX, type Reply } from "../../agent/ask.ts";
import { CREATE_MAX } from "../../agent/calendar.ts";
import { isConnectorId } from "../../agent/catalog.ts";
import type { ChatSummary } from "../../agent/chat-list.ts";
import { NotYours } from "../../agent/conversations.ts";
import { FILE_MAX, isSha } from "../../agent/files.ts";
import type { AddMode } from "../../agent/library.ts";
import type { OutgoingMessage } from "../../agent/messaging.ts";
import { UnknownEntry } from "../../agent/model-choice.ts";
import type { NewChat } from "../../agent/new-chats.ts";
import { THREAD_CHANGES } from "../../agent/threads.ts";
import { viewState, wholeView } from "../../agent/transcript.ts";
import { SpendWarning } from "../../ui/composer.tsx";
import { RefusedChip, UploadChip } from "../../ui/files.tsx";
import {
	badFile,
	type Context,
	type Env,
	FILE_NAME_FIELD_MAX,
	field,
	languageOf,
	MAX_MESSAGE,
	type Me,
	numberParam,
	openOn,
	parseId,
	readFileField,
	UPLOAD_PATH,
	wholeNumber,
} from "../http.ts";
import { streamConversation } from "../stream.ts";
import type { Views } from "../views.tsx";

/** Most files one message carries. */
const MAX_FILES = 20;

/** HTTP statuses of a refused upload, whose body is still the chip that says why. */
const REFUSED_STATUS = { too_large: 413, needs_computer: 415, too_long: 422 } as const;

/** The call a card's form answers: a provider's own call ID, only ever compared with the ones stored. */
function callOf(form: Record<string, unknown>): string | undefined {
	const call = form.call;
	return typeof call === "string" && /^[\x21-\x7e]{1,512}$/.test(call) ? call : undefined;
}

/**
 * The message a composer POST carries, or `undefined` when it has neither text nor files, is too long, names a file
 * badly, or has no usable request ID.
 */
function readMessage(
	form: Record<string, unknown>,
): (OutgoingMessage & { requestId: string; chat: NewChat }) | undefined {
	const text = typeof form.text === "string" ? form.text.trim() : "";
	const requestId = typeof form.requestId === "string" ? form.requestId : "";
	const fields = form.file === undefined ? [] : [form.file].flat();
	const files = fields.map(readFileField);
	if (files.length > MAX_FILES || files.some((file) => file === undefined)) {
		return undefined;
	}
	if ((text === "" && files.length === 0) || text.length > MAX_MESSAGE) {
		return undefined;
	}
	if (!/^[\w-]{8,64}$/.test(requestId)) {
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
 * The entry of MODELS the message an upload is for would go out on, whose model must read the file: on a conversation's
 * page (`HX-Current-URL`), the conversation's own, else the draft's pick (`X-Model`, URL-encoded), else none, which is
 * `default`. The agent takes a name that is no entry for `default` too, as it does a conversation the person does not
 * read here: the message checks its files again on the entry it goes out on.
 */
async function uploadEntry(c: Context, my: Me): Promise<string | undefined> {
	const open = openOn(c);
	if (open !== undefined) {
		try {
			return (await my.model.of(open)).current;
		} catch (error) {
			if (error instanceof NotYours) {
				return undefined;
			}
			throw error;
		}
	}
	try {
		return decodeURIComponent(c.req.header("x-model") ?? "") || undefined;
	} catch {
		return undefined;
	}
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

/**
 * What a question card's form posts: the call that asked, and for each question (`q0`, `t0`, … `q3`, `t3`) the
 * positions of the options picked and the words typed. `undefined` when a field is malformed or too long.
 */
function readAnswer(form: Record<string, unknown>): { call: string; reply: Reply } | undefined {
	const call = callOf(form);
	if (call === undefined) {
		return undefined;
	}
	const picked: number[][] = [];
	const texts: string[] = [];
	for (let index = 0; index < QUESTIONS_MAX; index++) {
		const values = [form[`q${index}`] ?? []].flat();
		if (!values.every((value) => typeof value === "string" && /^\d$/.test(value))) {
			return undefined;
		}
		picked.push(values.map(Number));
		const text = form[`t${index}`] ?? "";
		if (typeof text !== "string" || text.length > MAX_MESSAGE) {
			return undefined;
		}
		texts.push(text);
	}
	return { call, reply: { picked, texts } };
}

/** A conversation's page and stream, what its page sends, and its files: `/`, `/c/:id/…`, `/new/messages` and the uploads. */
export function conversationRoutes(app: Hono<Env>, views: Views, agent: Agent): void {
	const {
		authorsOf,
		onConversation,
		fileResponse,
		me,
		previewResponse,
		renderChrome,
		renderPage,
		threadsResponse,
		versionsOf,
	} = views;

	// The home page is a new chat: it exists as a page before it exists as a record, so an unused new chat leaves nothing
	// in the sidebar, and reopening the app starts another one.
	app.get("/", (c) => renderPage(c));

	app.get(
		"/c/:id",
		onConversation(async (c, conversation) => {
			const view = await viewState(conversation, context);
			try {
				const whole = await wholeView(conversation, view.value);
				const forks = await me(c).forkMarks(conversation.id);
				return await renderPage(c, { id: conversation.id, view: { ...whole, forks } });
			} finally {
				view.dispose();
			}
		}),
	);

	app.get(
		"/c/:id/stream",
		onConversation(async (c, conversation) => {
			const language = languageOf(c);
			const my = me(c);
			return streamConversation(c, conversation, language, agent.toolLabels, {
				render: () => renderChrome(my, conversation.id, language),
				notes: () => my.notes.read(),
				panel: () => my.library.context(conversation.id),
				authors: () => authorsOf(my, conversation.id),
				versions: (entries) => versionsOf(my, entries),
				forks: () => my.forkMarks(conversation.id),
				requests: () => my.requestIds(conversation.id),
				model: () => my.model.of(conversation.id),
				spend: async () => {
					await agent.usageRecorded();
					const cost = await my.conversationSpend(conversation.id);
					return (await SpendWarning({ cost, language })?.toString()) ?? "";
				},
				// Made private, or deleted, while the page was open: the stream ends, and its next connection 404s.
				allowed: async () => (await my.get(conversation.id)) !== undefined,
				subscribe: (listener) => {
					const threads = agent.subscribeThreads(listener);
					const files = agent.subscribeFiles(conversation.id, listener);
					return () => {
						threads();
						files();
					};
				},
			});
		}),
	);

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
		// htmx cannot follow a normal redirect from a fetch: tell it to navigate instead.
		c.header("HX-Redirect", `/c/${id}`);
		return c.body(null, 204);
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
			const entry = numberParam(c, "entry");
			const form = await c.req.parseBody();
			const text = typeof form.text === "string" ? form.text.trim() : "";
			const requestId = typeof form.requestId === "string" ? form.requestId : "";
			if (entry === undefined || entry === 0 || text.length > MAX_MESSAGE) {
				return c.text("Bad message", 400);
			}
			if (!/^[\w-]{8,64}$/.test(requestId)) {
				return c.text("Bad message", 400);
			}
			const version = await badFile(me(c).edit(conversation, entry as EntryId, text, requestId, languageOf(c)));
			if (version === undefined) {
				return c.text("Bad message", 400);
			}
			c.header("HX-Redirect", `/c/${version}`);
			return c.body(null, 204);
		}),
	);

	// The reader's last message asked again, in a version of the thread the page navigates to: refused once it is no
	// longer the last (a stale page) or when its answer changed something, and while a limit would keep it from the
	// model again, which the page says (`LimitReached`). Asked again, it is the same version.
	app.post(
		"/c/:id/retry",
		onConversation(async (c, conversation) => {
			const entry = wholeNumber(field(await c.req.parseBody(), "entry"));
			if (entry === undefined || entry === 0) {
				return c.text("Bad entry", 400);
			}
			const version = await badFile(me(c).retry(conversation, entry as EntryId, languageOf(c)));
			if (version === undefined) {
				return c.text("Bad message", 400);
			}
			c.header("HX-Redirect", `/c/${version}`);
			return c.body(null, 204);
		}),
	);

	// A branch from one of the conversation's answers, its owner's alone: a thread of its own, which the page navigates
	// to. Asked again for the same answer, it is the same branch.
	app.post(
		"/c/:id/branch",
		onConversation(async (c, conversation) => {
			const entry = Number((await c.req.parseBody()).entry);
			if (!Number.isSafeInteger(entry) || entry <= 0) {
				return c.text("Bad entry", 400);
			}
			const branch = await me(c).branch(conversation, entry as EntryId);
			c.header("HX-Redirect", `/c/${branch}`);
			return c.body(null, 204);
		}),
	);

	// An answer to a question card, which becomes the person's next message. A question no longer open (answered
	// elsewhere, or followed by another message) is a conflict; the card the stream sends meanwhile says it is closed.
	app.post(
		"/c/:id/answers",
		onConversation(async (c, conversation) => {
			const answer = readAnswer(await c.req.parseBody({ all: true }));
			if (answer === undefined) {
				return c.text("Bad answer", 400);
			}
			const result = await me(c).answer(conversation, answer.call, answer.reply, languageOf(c));
			if (result === "closed") {
				return c.text("Question closed", 409);
			}
			if (result === "empty") {
				return c.text("No answer", 400);
			}
			return c.body(null, 204);
		}),
	);

	// An answer to a request to read the library: the files ticked, allowed or not. The app lists those it allows for the
	// conversation before the answer goes, never the model. A request no longer open is a conflict, as for a question.
	app.post(
		"/c/:id/grants",
		onConversation(async (c, conversation) => {
			const form = await c.req.parseBody({ all: true });
			const call = callOf(form);
			const paths = [form.path ?? []].flat();
			const decision = form.decision;
			if (
				call === undefined ||
				(decision !== "allow" && decision !== "deny") ||
				paths.length > 20 ||
				!paths.every((path) => typeof path === "string" && path.length <= 512)
			) {
				return c.text("Bad answer", 400);
			}
			const result = await me(c).grant(conversation, call, paths as string[], decision === "allow", languageOf(c));
			return result === "closed" ? c.text("Request closed", 409) : c.body(null, 204);
		}),
	);

	// An answer on the card of a call held for approval, anyone's who writes in the conversation: this call once, the tool
	// for the rest of the conversation, or neither. The app records it before the answer goes, never the model. A card no
	// longer open is a conflict, as for a question.
	app.post(
		"/c/:id/approvals",
		onConversation(async (c, conversation) => {
			const form = await c.req.parseBody();
			const call = callOf(form);
			const tool = field(form, "tool");
			const answer = field(form, "answer");
			if (call === undefined || tool === "" || (answer !== "once" && answer !== "always" && answer !== "refuse")) {
				return c.text("Bad answer", 400);
			}
			const result = await me(c).approve(conversation, call, tool, answer, languageOf(c));
			return result === "closed" ? c.text("Card closed", 409) : c.body(null, 204);
		}),
	);

	// A tool allowed for the rest of the conversation, taken back from its panel: its next call asks again.
	app.post(
		"/c/:id/approvals/revoke",
		onConversation(async (c, conversation) => {
			await me(c).revoke(conversation.id, field(await c.req.parseBody(), "tool"));
			return c.body(null, 204);
		}),
	);

	// An answer's edit of a note undone from its chip under the answer, or done again: the note's version from before it,
	// or the one it made, put back. The chip names the revision it was drawn at, and a note changed since is a conflict;
	// the stream sends the transcript again, which shows the chip's new state.
	app.post(
		"/c/:id/notes/:note/undo",
		onConversation(async (c, conversation) => {
			const note = numberParam(c, "note");
			const form = await c.req.parseBody();
			const before = field(form, "before") === "" ? undefined : wholeNumber(field(form, "before"));
			const after = wholeNumber(field(form, "after"));
			const seen = wholeNumber(field(form, "seen"));
			const action = field(form, "action");
			if (
				note === undefined ||
				after === undefined ||
				seen === undefined ||
				(field(form, "before") !== "" && before === undefined) ||
				(action !== "undo" && action !== "redo")
			) {
				return c.text("Bad request", 400);
			}
			const edit = before === undefined ? { after } : { before, after };
			await me(c).undoEdit(conversation.id, note, edit, seen, action === "redo");
			return c.body(null, 204);
		}),
	);

	// A note an answer started given to the family from its chip, by its owner, who confirmed as on the Notes page. The
	// chip names the revision it was drawn at, and a note changed since, or no longer theirs to give, is a conflict; the
	// stream sends the transcript again, whose chip no longer offers it.
	app.post(
		"/c/:id/notes/:note/share",
		onConversation(async (c, conversation) => {
			const note = numberParam(c, "note");
			const seen = wholeNumber(field(await c.req.parseBody(), "seen"));
			if (note === undefined || seen === undefined) {
				return c.text("Bad request", 400);
			}
			await me(c).shareNote(conversation.id, note, seen);
			return c.body(null, 204);
		}),
	);

	// One of the conversation's own files deleted, from its panel's menu, which asked first: the stream shows it gone.
	app.post(
		"/c/:id/files/delete",
		onConversation(async (c, conversation) => {
			const form = await c.req.parseBody();
			const sha = field(form, "sha");
			const name = field(form, "name");
			if (!isSha(sha) || name === "") {
				return c.notFound();
			}
			return (await me(c).removeFile(conversation.id, sha, name)) ? c.body(null, 204) : c.notFound();
		}),
	);

	// A decision on a proposed change to the calendar: the events ticked, approved or not. The app writes the change
	// itself, as the card showed it, never the model. A card no longer open is a conflict, as for a question.
	app.post(
		"/c/:id/calendar",
		onConversation(async (c, conversation) => {
			const form = await c.req.parseBody({ all: true });
			const call = callOf(form);
			const picks = [form.pick ?? []].flat();
			const decision = form.decision;
			if (
				call === undefined ||
				(decision !== "approve" && decision !== "refuse") ||
				picks.length > CREATE_MAX ||
				!picks.every((pick) => typeof pick === "string" && /^\d{1,2}$/.test(pick))
			) {
				return c.text("Bad decision", 400);
			}
			const picked = decision === "approve" ? picks.map(Number) : [];
			const result = await me(c).decideCalendar(conversation, call, picked, languageOf(c));
			return result === "closed" ? c.text("Proposal closed", 409) : c.body(null, 204);
		}),
	);

	// A decision on a proposed schedule: approved, for the person or the family, on an entry of MODELS, or not. The app
	// writes the schedule itself, as the card showed it, never the model. A card no longer open is a conflict, as for a
	// question. The entry is the one the card showed or the person chose, empty to follow `default`; a card without one
	// takes the conversation's. A name that is no entry is a forged or stale request.
	app.post(
		"/c/:id/schedule",
		onConversation(async (c, conversation) => {
			const form = await c.req.parseBody();
			const call = callOf(form);
			const decision = form.decision;
			if (call === undefined || (decision !== "approve" && decision !== "refuse")) {
				return c.text("Bad decision", 400);
			}
			const family = form.family === undefined ? undefined : form.family === "1";
			const entry = form.entry === undefined ? undefined : field(form, "entry") || null;
			let result: "sent" | "closed";
			try {
				result = await me(c).decideSchedule(conversation, call, decision === "approve", family, languageOf(c), entry);
			} catch (error) {
				if (error instanceof UnknownEntry) {
					return c.text("No such model", 400);
				}
				throw error;
			}
			return result === "closed" ? c.text("Proposal closed", 409) : c.body(null, 204);
		}),
	);

	// One of a conversation's files added to the family library, from the panel: as a file of its own, or as a new
	// version of the library's file of that name. The stream sends the panel again.
	app.post(
		"/c/:id/library",
		onConversation(async (c, conversation) => {
			const family = await me(c).library.family();
			if (family === undefined || !agent.computer) {
				return c.notFound();
			}
			const form = await c.req.parseBody();
			const sha = field(form, "sha");
			const name = field(form, "name");
			const mode = field(form, "mode");
			if (
				!isSha(sha) ||
				name === "" ||
				name.length > FILE_NAME_FIELD_MAX ||
				(mode !== "version" && mode !== "separate")
			) {
				return c.text("Bad file", 400);
			}
			await me(c).library.add(family, conversation.id, sha, name, mode as AddMode, languageOf(c));
			return c.body(null, 204);
		}),
	);

	// The composer menu's switch: the conversation reads the library, or no longer does.
	app.post(
		"/c/:id/library/access",
		onConversation(async (c, conversation) => {
			if (!agent.computer) {
				return c.notFound();
			}
			const form = await c.req.parseBody();
			await me(c).library.setAccess(conversation, form.library === "on");
			return c.body(null, 204);
		}),
	);

	// The composer menu's connector switches (`connector-<id>`), anyone's who writes in the conversation: it has the
	// connector, or no longer does, from its next request, whatever its person chooses in Settings.
	app.post(
		"/c/:id/connectors/:connector",
		onConversation(async (c, conversation) => {
			const id = c.req.param("connector") ?? "";
			const on = field(await c.req.parseBody(), `connector-${id}`) === "on";
			return (await me(c).connectors.toggle(conversation.id, id, on)) ? c.body(null, 204) : c.notFound();
		}),
	);

	// The composer's model picker, anyone's who writes in the conversation: from its next message, which a line in the
	// transcript marks, it answers with the entry of MODELS named. A name that is no entry is a 400 (app.tsx).
	app.post(
		"/c/:id/model",
		onConversation(async (c, conversation) => {
			await me(c).model.choose(conversation.id, field(await c.req.parseBody(), "model"));
			return c.body(null, 204);
		}),
	);

	// The thread menu's Move to a project, or out of the one it is in (no `project`).
	app.post(
		"/c/:id/project",
		onConversation(async (c, conversation) => {
			const value = field(await c.req.parseBody(), "project");
			const project = wholeNumber(value);
			if (value !== "" && project === undefined) {
				return c.text("Bad project", 400);
			}
			await me(c).projects.move(conversation.id, project, languageOf(c));
			return threadsResponse(c);
		}),
	);

	// The thread menu's Share with the family, or Make private: only its owner's menu offers either.
	for (const change of ["share", "unshare"] as const) {
		app.post(
			`/c/:id/${change}`,
			onConversation(async (c, conversation) => {
				await me(c).share(conversation.id, change === "share");
				return threadsResponse(c);
			}),
		);
	}

	// "Send now" on a queued message: the running answer reads it at its next step rather than after it. A message no
	// longer queued (taken up or withdrawn meanwhile) is a conflict; the stream shows where it went. One a limit keeps
	// from the model stays queued, for the run's end to refuse it with its notice, and the page says why (`LimitReached`).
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

	// A file for the message being written, alone in the request body (app/composer.js), so it is hashed into the store as it
	// arrives rather than held in memory; its name comes URL-encoded in a header. The answer is the composer's chip for
	// it: the file, or why it was refused, by the model its message would go out on (`uploadEntry`). The draft page
	// uploads here too: a file belongs to no conversation until its message is sent.
	app.post(UPLOAD_PATH, async (c) => {
		const language = languageOf(c);
		let name: string;
		try {
			name = decodeURIComponent(c.req.header("x-file-name") ?? "");
		} catch {
			return c.text("Bad file name", 400);
		}
		const body = c.req.raw.body;
		if (name === "" || body === null) {
			return c.text("Bad upload", 400);
		}
		const refused = async (reason: keyof typeof REFUSED_STATUS) =>
			c.html(
				await (<RefusedChip name={name} reason={reason} language={language} />).toString(),
				REFUSED_STATUS[reason],
			);
		if (Number(c.req.header("content-length") ?? 0) > FILE_MAX) {
			return refused("too_large");
		}
		const result = await agent.upload(body, name, await uploadEntry(c, me(c)));
		if (!result.ok) {
			return refused(result.reason);
		}
		return c.html(await (<UploadChip file={result.file} language={language} />).toString());
	});

	// A file a conversation lists, uploaded or made by the assistant. The name in the URL is only what the browser saves
	// it as.
	app.get(
		"/c/:id/files/:sha/:name",
		onConversation(async (c, conversation) => {
			const file = await me(c).file(conversation.id, c.req.param("sha") ?? "");
			return file === undefined ? c.notFound() : fileResponse(c, file);
		}),
	);

	// A text file as the viewer shows it (Markdown, a table, JSON or plain text), rendered here as an answer is, from
	// at most PREVIEW_BYTES of it. Any other file has no preview.
	app.get(
		"/c/:id/previews/:sha",
		onConversation(async (c, conversation) => {
			const file = await me(c).file(conversation.id, c.req.param("sha") ?? "");
			return file === undefined ? c.notFound() : previewResponse(c, file);
		}),
	);

	app.post(
		"/c/:id/abort",
		onConversation(async (c, conversation) => {
			// abort() resolves once the conversation is idle; the page updates through the stream meanwhile.
			void conversation.abort(context).catch((error) => console.error("abort failed", error));
			return c.body(null, 204);
		}),
	);

	for (const change of THREAD_CHANGES) {
		app.post(
			`/c/:id/${change}`,
			onConversation(async (c, conversation) => {
				await me(c).changeThread(conversation.id, change);
				return threadsResponse(c);
			}),
		);
	}

	app.post(
		"/c/:id/rename",
		onConversation(async (c, conversation) => {
			const form = await c.req.parseBody();
			const title = typeof form.title === "string" ? form.title.trim() : "";
			if (title === "" || title.length > MAX_MESSAGE) {
				return c.text("Bad title", 400);
			}
			await me(c).rename(conversation.id, title);
			return threadsResponse(c);
		}),
	);

	app.post(
		"/c/:id/delete",
		onConversation(async (c, conversation) => {
			const my = me(c);
			const before = await my.list(languageOf(c), openOn(c));
			await my.remove(conversation);
			if (openOn(c) !== conversation.id) {
				return threadsResponse(c);
			}
			// The page showed the thread that is gone: open the next one down its part of the list, the one above when it
			// was the last, or a new chat.
			const index = before.findIndex((chat) => chat.id === conversation.id);
			const same = (chat: ChatSummary | undefined) => chat !== undefined && chat.archived === before[index]?.archived;
			const next = [before[index + 1], before[index - 1]].find(same);
			c.header("HX-Redirect", next === undefined ? "/" : `/c/${next.id}`);
			return c.body(null, 204);
		}),
	);

	// A conversation's page says it shows, or no longer shows, the conversation: while it does, its answers notify
	// nobody (app/settings.js says so when the page is shown or hidden, and every minute between).
	app.post(
		"/c/:id/reading",
		onConversation(async (c, conversation) => {
			const form = await c.req.parseBody();
			const page = field(form, "page");
			if (!/^[\w-]{8,64}$/.test(page)) {
				return c.text("Bad page", 400);
			}
			me(c).reading(conversation.id, page, field(form, "shown") === "true");
			return c.body(null, 204);
		}),
	);
}
