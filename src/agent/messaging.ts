// What a person's messages and decisions become: the input the model reads, framed with when it was sent and the notes
// changed meanwhile; the first message's title; a card's answer, and a queued message moved up; then the watch on each
// answer, which explains one that never came, recaps the turn and tells its writer.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type Api, contentText, type Model, type Models } from "@earendil-works/pi-ai";
import {
	type Conversation,
	type ConversationId,
	type EntryId,
	type EntryRecord,
	type Harness,
	InboxDoc,
	type InboxItem,
	type InputEntry,
	LiveDoc,
	type SettledSubmissionRecord,
	type Submission,
	type SubmissionId,
	type SubmissionRecord,
	type Tx,
	type UserInput,
} from "@earendil-works/pi-durable";
import { type Language, type MessageKey, t } from "../i18n.ts";
import { SCREEN_MESSAGE, type ScreenMessageData } from "./apps-model.ts";
import {
	ANSWER,
	type AnswerData,
	APPROVAL,
	APPROVAL_LINES,
	type ApprovalData,
	ASK_TOOL,
	Asking,
	answerLine,
	answersOf,
	answerText,
	GRANT,
	type GrantData,
	questionsOf,
	type Reply,
} from "./ask.ts";
import { CALENDAR_ANSWER, CALENDAR_PROPOSAL_TOOLS, type CalendarAnswerData } from "./calendar.ts";
import { isLimit, LimitReached, limitAfter, limitNotice, payerOf, withdrawLeftovers, withholdIn } from "./caps.ts";
import { Allowed, toolLabelKey } from "./connectors.ts";
import {
	ATTACHMENTS_DIR,
	addUploads,
	BadFile,
	type FileStore,
	Files,
	formatSize,
	isText,
	type StoredFile,
	type Upload,
} from "./files.ts";
import { LIBRARY_REQUEST_TOOL } from "./library.ts";
import { collectIntoProject } from "./library-tools.ts";
import { isMessageEntry, MESSAGE, type MessageData, type ModelSwitch, type NoteChangeShown } from "./message-model.ts";
import { changeSince, changeText, type NoteChange, type Seen } from "./note-changes.ts";
import { NOTE_EDIT_TOOL, NOTE_OPEN_TOOL, type Note, type NoteDetails } from "./note-model.ts";
import { NotesSeen, notesFor, readNotes, readVersions } from "./notes.ts";
import { nameOf, People } from "./people.ts";
import { type notifier, Push } from "./push.ts";
import { generateRecap, RECAP, type RecapData, type StepSummary } from "./recap.ts";
import { entriesOf, entryOf, firstEntry } from "./scan.ts";
import {
	SCHEDULE_PROPOSAL_TOOLS,
	SCHEDULED,
	SCHEDULING,
	type ScheduledData,
	type SchedulingData,
} from "./schedules.ts";
import {
	callStates,
	firstMessage,
	GROUP_MIN,
	groupId,
	isCard,
	isScreen,
	isShown,
	isStep,
	NOTICE,
	type NoticeData,
	noticeKey,
	retriedErrors,
	runsOf,
	stepId,
} from "./steps.ts";
import { oneLine, PREVIEW_MAX, withContext, withoutContext } from "./text.ts";
import {
	audienceOf,
	chatSource,
	readable,
	storedTitle,
	Thread,
	type ThreadState,
	Title,
	threadOwner,
	versionsOf,
} from "./threads.ts";
import { generateTitle, titleFrom } from "./title.ts";
import { sentLine } from "./tools.ts";
import { byOf, lastMessageAt, openCall, openProposals, sentBefore, turnEnd, turnEntries } from "./transcript.ts";
import type { Charger, Limit } from "./usage.ts";

const context = BACKGROUND_CONTEXT;

const UNANSWERED: Partial<Record<string, MessageKey>> = {
	no_model: "noticeNoModel",
	model_error: "noticeModelError",
};

/** How long a title request may take before the conversation keeps its first-message title. */
export const TITLE_TIMEOUT_MS = 20_000;
/** How long a recap request may take before its group keeps naming its latest step. */
export const RECAP_TIMEOUT_MS = 20_000;
/** The tools whose result is a note the conversation saw. */
const NOTE_TOOLS: ReadonlySet<string> = new Set([NOTE_OPEN_TOOL, NOTE_EDIT_TOOL]);
/** The tools whose calls show as a card the person approves or not: changes to the calendar, and schedules. */
const PROPOSAL_TOOLS: ReadonlySet<string> = new Set([...CALENDAR_PROPOSAL_TOOLS, ...SCHEDULE_PROPOSAL_TOOLS]);

/** A note's change as the transcript says it, in counts, above the message that told the model (`MessageData`). */
function shownChange(change: NoteChange): NoteChangeShown {
	return {
		id: change.id,
		title: change.title,
		ticked: change.ticked.length,
		unticked: change.unticked.length,
		lines: change.known ? change.added.length + change.removed.length : -1,
	};
}

/** A message from the composer: its text, and its files, by hash and the name each was picked under. */
export type OutgoingMessage = { text: string; files: readonly { sha: string; name: string }[] };

/**
 * What the model reads beside a version of a message it already answered: the earlier answers are gone from what it
 * reads, but what their steps changed stays changed. `steps` are the app's labels, never a call's arguments.
 */
function replacesLine(steps: readonly string[]): string {
	return [
		"This message replaces an earlier version of it, which was answered. Those answers are no longer in this",
		`conversation, but their steps already ran: ${steps.join("; ")}. What they changed stays changed: check before doing`,
		"it again, and do not repeat a change unless the person asks.",
	].join(" ");
}

/** What a message says, for its title and notices: its text, or the names of its files when it has only files. */
function summaryOf(message: { text: string; files: readonly { name: string }[] }): string {
	return message.text === "" ? message.files.map((file) => file.name).join(", ") : message.text;
}

/**
 * What a person's entry says: a message's text, or its files' names; a scheduled run's title; else what the model reads
 * of it, but for the context the app put before.
 */
export function textOfUserEntry(entry: EntryRecord): string {
	if (entry.kind === MESSAGE) {
		return summaryOf(entry.data as MessageData);
	}
	if (entry.kind === SCHEDULED || entry.kind === SCHEDULING) {
		return (entry.data as ScheduledData | SchedulingData).title;
	}
	if (entry.kind === SCREEN_MESSAGE) {
		return (entry.data as ScreenMessageData).text;
	}
	const message = firstMessage(entry, "user");
	return message === undefined ? "" : withoutContext(contentText(message.content, " "));
}

/**
 * The title an entry gives its conversation until the model has named it: the first line of what the person wrote.
 * `undefined` when the entry is no message, or one with no words.
 */
export function openingTitle(entry: EntryRecord): string | undefined {
	return isMessageEntry(entry) ? titleFrom(textOfUserEntry(entry)) || undefined : undefined;
}

/** Inside the commit that places an input, records that its conversation has been told the notes' changes it tells. */
type Saw = (tx: Tx) => Promise<void>;

/** What the model reads of an input, once framed (`framed`), and what its commit records of what it tells. */
type Framing = { content: string; saw: Saw };

/** An input to the model: the entry it is placed as, or will be, and what the model reads. */
type Input = { entry?: InputEntry; content: UserInput };

/** A queued item, not a write, as the input it is. */
const inputOf = ({ entry, content }: Extract<InboxItem, { content: unknown }>): Input => ({
	entry,
	content: content as UserInput,
});

/**
 * What the person said with an input, for a notice that quotes it, in their words or the page's: a message's text, the
 * options picked on a card, the files or the events it was about, a schedule's title.
 */
function quoteOf({ entry, content }: Input, language: Language): string {
	switch (entry?.kind) {
		case MESSAGE:
			return summaryOf(entry.data as MessageData);
		case ANSWER:
			return (entry.data as AnswerData).answers.map(answerLine).join(" · ");
		case APPROVAL: {
			const { answer, tool } = entry.data as ApprovalData;
			const label = toolLabelKey(tool);
			return t(language, APPROVAL_LINES[answer], { tool: label === undefined ? tool : t(language, label) });
		}
		case GRANT: {
			const { allowed, refused } = entry.data as GrantData;
			return [...allowed, ...refused].join(", ");
		}
		case CALENDAR_ANSWER:
			return (entry.data as CalendarAnswerData).events.map((event) => event.title).join(", ");
		case SCHEDULED:
		case SCHEDULING:
			return (entry.data as ScheduledData | SchedulingData).title;
		case SCREEN_MESSAGE:
			return (entry.data as ScreenMessageData).text;
		default:
			return withoutContext(contentText(content, " "));
	}
}

/** The request ID of the steer a queued follow-up is sent again as: one per follow-up, so a retried POST finds it. */
const steerRequest = (id: SubmissionId) => `steer:${id}`;

/** What the messenger works with: the open Harness and stored files, the model, and what the agent knows of a chat. */
type MessengerDeps = {
	harness: Harness;
	store: FileStore;
	/** The Harness clock. */
	now(): number;
	timeZone: string;
	/** Whether a sandbox runs the coding tools: a message's files then go in its workspace, and its project's library. */
	computer: boolean;
	/** The model titles and recaps are asked of, and the ledger's charge, which bills them to their conversation. */
	models: Models;
	model: Model<Api>;
	charge: Charger;
	/**
	 * The family's limits (`usage.ts`): inside a commit, what keeps a person's next input to a conversation (the
	 * family's without one) from the model, and what settles once every response stored so far is counted, to await
	 * before.
	 */
	limits: {
		refusalIn(tx: Tx, id: ConversationId, person: string | undefined): Promise<Limit | undefined>;
		recorded(): Promise<void>;
	};
	/** The owner's address: a limit's notice to them points to the usage page. */
	owner: string;
	/** Aborted when the app closes, so a title or recap request in flight does not outlive it. */
	closing: AbortSignal;
	notifications: Pick<Awaited<ReturnType<typeof notifier>>, "readers" | "notify">;
	conversations: {
		threadOf(id: ConversationId): Promise<ThreadState>;
		/** What conversation `id` is called in the lists, in no language: `undefined` before its first message. */
		titleOf(id: ConversationId): Promise<string | undefined>;
		/** A stored file named for a message; BadFile when it is not stored. */
		describeUpload(named: { sha: string; name: string }): Promise<Upload>;
		/** Why the model conversation `id`'s next message goes out on could not read `file`, when it could not. */
		refusalOf(file: Upload, id: ConversationId): Promise<string | undefined>;
		/**
		 * Set conversation `id`'s agent to what its connectors' switches and its person's choices give now, before a
		 * message of theirs goes (`connectors.ts`).
		 */
		beforeMessage(id: ConversationId): Promise<void>;
		/**
		 * Inside the commit that admits a message to conversation `id`, before the admission, set its agent to the entry of
		 * MODELS it goes out on, and say which when it is another than the last message's (`model-choice.ts`). `earlier`:
		 * whether the conversation already has messages.
		 */
		switchModel(tx: Tx, id: ConversationId, earlier: boolean): Promise<ModelSwitch | undefined>;
	};
};

/** What the agent does with a conversation's messages, for the modules that send or watch them too. */
export type Messenger = ReturnType<typeof messenger>;

export function messenger(deps: MessengerDeps) {
	const { harness, store, now, timeZone, computer, models, model, closing, charge, limits, owner } = deps;
	const { readers, notify } = deps.notifications;
	const { threadOf, titleOf, describeUpload, refusalOf, beforeMessage, switchModel } = deps.conversations;
	// Submissions whose outcome is being watched, so a retried POST does not watch (and report) twice.
	const watched = new Set<SubmissionId>();

	// Conversations whose title request is running, so two quick messages do not ask the model twice.
	const naming = new Set<ConversationId>();

	/** Log what failed, but for what closing the app cut short: that is not a failure worth a line in the log. */
	function logFailure(what: string, error: unknown) {
		if (!closing.aborted) {
			console.error(what, error);
		}
	}

	/**
	 * Ask the model for a title. The message is already on its way, and the sidebar and header keep the first line of it
	 * until the title is committed: the model's answer arrives as `sidebar` and `title` snapshots. A failure is only
	 * logged, and a conversation whose title request failed keeps its first-message title rather than being retried
	 * forever.
	 */
	async function nameConversation(conversation: Conversation, text: string): Promise<void> {
		if (naming.has(conversation.id)) {
			return;
		}
		naming.add(conversation.id);
		try {
			// A retried POST starts a second request: whichever title lands first stands.
			if ((await storedTitle(harness, conversation.id, context)) !== undefined) {
				return;
			}
			const signal = AbortSignal.any([closing, AbortSignal.timeout(TITLE_TIMEOUT_MS)]);
			const title = await generateTitle(
				models,
				model,
				text,
				signal,
				charge("title", { conversation: conversation.id }),
			);
			if (title === undefined) {
				return;
			}
			await harness.commit(async (tx) => {
				for (const version of await versionsOf(tx, conversation.id)) {
					const doc = await tx.doc(Title, version);
					if (doc.title === "") {
						doc.title = title;
					}
				}
			}, context);
		} catch (error) {
			logFailure(`naming conversation ${conversation.id} failed`, error);
		} finally {
			naming.delete(conversation.id);
		}
	}

	/** Whether conversation `id` is kept as waiting on a question: read before `place`'s commit, as a snapshot is. */
	async function isAsking(id: ConversationId): Promise<boolean> {
		return ((await harness.snapshot(Asking, id, context))?.call ?? "") !== "";
	}

	/**
	 * What the model gets for a message: its text alone, or with a line for each file (its path in the workspace when
	 * there is one) and, without a computer, the text of text files. An image is never in the message: the app would
	 * have to decode it, and a phone photo takes more memory than the app has. The model reads it in the workspace.
	 */
	async function contentOf(text: string, files: readonly StoredFile[]): Promise<string> {
		if (files.length === 0) {
			return text;
		}
		const lines = [computer ? "Attached to this message, in your workspace:" : "Attached to this message:"];
		const texts: string[] = [];
		for (const file of files) {
			const path = computer ? `${ATTACHMENTS_DIR}/${file.name}` : file.name;
			lines.push(`- ${path} (${file.type}, ${formatSize(file.size)})`);
			if (!computer && isText(file.type)) {
				texts.push(`<file name="${file.name}">\n${(await store.read(file.sha)).toString("utf8")}\n</file>`);
			}
		}
		return [text, lines.join("\n"), ...texts].filter((part) => part !== "").join("\n\n");
	}

	/**
	 * What `conversation` last saw of each note it read or changed (`NotesSeen`), and whether that is kept. One from
	 * before it was kept counts from its note tools' results: when each was, the revision then not known.
	 */
	async function notesSeen(conversation: Conversation): Promise<{ notes: Record<string, Seen>; kept: boolean }> {
		const kept = await harness.snapshot(NotesSeen, conversation.id, context);
		if (kept !== undefined) {
			return { notes: kept.notes, kept: true };
		}
		const notes: Record<string, Seen> = {};
		for await (const entry of entriesOf(conversation, { order: "ascending" }, context)) {
			for (const message of entry.model ?? []) {
				if (message.role !== "toolResult" || message.isError || !NOTE_TOOLS.has(message.toolName)) {
					continue;
				}
				const id = (message.details as Partial<NoteDetails> | undefined)?.note?.id;
				if (typeof id === "number") {
					notes[String(id)] = { revision: -1, at: message.timestamp };
				}
			}
		}
		return { notes, kept: false };
	}

	/**
	 * The notes `conversation` read or changed that someone else changed since it last saw them (`changeSince`), Family
	 * aside, which its prompt holds whole; and `saw`, which records that it has been told, in the commit that places the
	 * input that tells it.
	 */
	async function notesChanged(conversation: Conversation): Promise<{ changes: NoteChange[]; saw: Saw }> {
		const { notes: seen, kept } = await notesSeen(conversation);
		const visible = notesFor(await readNotes(harness, context), audienceOf(await threadOf(conversation.id)));
		const changes: NoteChange[] = [];
		const told: Note[] = [];
		for (const [key, last] of Object.entries(seen)) {
			const note = visible.notes.find((candidate) => String(candidate.id) === key);
			if (note === undefined || note.special !== undefined) {
				continue;
			}
			const change = changeSince(note, await readVersions(harness, note.id, context), last, conversation.id);
			if (change !== undefined) {
				changes.push(change);
				told.push(note);
			}
		}
		const saw: Saw = async (tx) => {
			if (kept && told.length === 0) {
				return;
			}
			const at = now();
			const doc = await tx.doc(NotesSeen, conversation.id);
			// What the transcript said, kept from now on; a note tool may have written meanwhile, which stays.
			for (const [key, last] of Object.entries(kept ? {} : seen)) {
				doc.notes[key] ??= last;
			}
			for (const note of told) {
				doc.notes[String(note.id)] = { revision: note.revision, at };
			}
		};
		return { changes, saw };
	}

	/**
	 * What the model reads of `person`'s input `content` in `conversation`: a <context> block first, which says when it
	 * was sent (`sentLine`), the conversation's page and the notes changed meanwhile, then, in a shared conversation,
	 * their name, as its `people` section says. With the changes it tells, for the transcript, and `saw`, for the commit
	 * that places the input (`place`).
	 */
	async function framed(
		conversation: Conversation,
		person: string,
		content: string,
		replaces?: readonly string[],
		named = true,
	): Promise<Framing & { changes: NoteChange[] }> {
		// Its page from the first message, so a note that records a decision links it in the edit that records it.
		const lines = [
			sentLine(now(), await lastMessageAt(conversation), timeZone),
			`This conversation: /c/${conversation.id}`,
		];
		const { changes, saw } = await notesChanged(conversation);
		const people = await harness.snapshot(People, context);
		if (changes.length > 0) {
			lines.push(
				"Notes changed since you last read them; open one again before relying on what you read of it then:",
				...changes.map((change) => changeText(change, people)),
			);
		}
		if (replaces !== undefined && replaces.length > 0) {
			lines.push(replacesLine(replaces));
		}
		const shared = (await threadOf(conversation.id)).shared === true;
		// A message of a screen's is the app's, never put in the person's mouth.
		const name = shared && named ? `${nameOf(people, person)}: ` : "";
		return { content: withContext(lines, `${name}${content}`), changes, saw };
	}

	/**
	 * Inside a commit, before its first table write, place input `requestId` in conversation `conversation`: what the
	 * model reads (`framing`), and the entry the transcript shows. With it, the changes it tells are recorded as told,
	 * and the question the conversation waited on is closed: one its own turn asks comes after. A conversation that is
	 * not `asking` is not written to, since a commit that opens a document stores it.
	 */
	async function place(
		tx: Tx,
		conversation: Conversation,
		{ content, saw }: Framing,
		{ asking, ...input }: { requestId: string; entry: InputEntry; asking: boolean },
	): Promise<SubmissionId> {
		await saw(tx);
		if (asking) {
			(await tx.doc(Asking, conversation.id)).call = "";
		}
		return conversation.admit(tx, { type: "input", content, ...input });
	}

	/** Submission `id` of conversation `conversation`, which a commit has just admitted. */
	async function submissionOf(conversation: Conversation, id: SubmissionId): Promise<Submission> {
		const submission = await harness.submission(id, context);
		if (submission === undefined) {
			throw new Error(`message ${id} of conversation ${conversation.id} is gone`);
		}
		return submission;
	}

	/**
	 * Submit `person`'s message, naming the conversation when it is the first one, on the entry of MODELS picked for
	 * the conversation. A version of an earlier message says, for the model alone, what the answers it replaces did
	 * (`replaces`, the labels of their steps). A message sent before with this request ID, by a POST a flaky network
	 * then repeats, changes nothing: the first request did all of it, and watches for the answer.
	 */
	async function sendMessage(
		conversation: Conversation,
		message: OutgoingMessage,
		requestId: string,
		language: Language,
		person: string,
		replaces?: readonly string[],
	) {
		const uploads = await Promise.all(message.files.map(describeUpload));
		// The page drops a refused upload's chip; a file named anyway would go in every later turn, too long or unread.
		for (const upload of uploads) {
			const reason = await refusalOf(upload, conversation.id);
			if (reason !== undefined) {
				throw new BadFile(`${upload.sha} was refused (${reason})`);
			}
		}
		// Listed before the message is placed, so they are in the workspace by the answer's first tool call. Listing is
		// idempotent: a retried POST adds nothing.
		const files =
			uploads.length === 0
				? []
				: await harness.commit(async (tx) => {
						const doc = await tx.doc(Files, conversation.id);
						const list = doc.files.map((file) => ({ ...file }));
						const added = addUploads(list, uploads);
						doc.files = list;
						// In a project, its library keeps them for the project's other conversations.
						if (computer) {
							// Without the conversation once it was deleted, as when this commits just after the deletion.
							const by = await chatSource(tx, conversation.id, { at: now(), person });
							await collectIntoProject(tx, conversation.id, added, by, language);
						}
						return added;
					}, context);
		const text = summaryOf({ text: message.text, files });
		// The first message names the conversation, and the model writes that name once the message is admitted.
		const first = (await titleOf(conversation.id)) === undefined;
		await beforeMessage(conversation.id);
		const earlier = (await lastMessageAt(conversation)) !== undefined;
		const framing = await framed(conversation, person, await contentOf(message.text, files), replaces);
		// Every message says who wrote it, for the transcript, shared now or later, and the notes changed meanwhile.
		const since = framing.changes.map(shownChange);
		const data: MessageData = { text: message.text, files, by: person, ...(since.length === 0 ? {} : { since }) };
		// The limits count every response stored so far.
		await limits.recorded();
		await judgeLeftovers(conversation);
		const asking = await isAsking(conversation.id);
		// All of it in one commit, so that the message, the model it goes out on, what it says of both and what the
		// conversation keeps of it agree, or nothing is stored. A message a limit keeps from the model is stored in that
		// commit too, with its notice, and goes no further. Sent while a run goes on, it is queued, and judged when that
		// run ends (`caps.ts`): its entry and its notice written now would land between the run's steps.
		const admitted = await harness.commit(async (tx) => {
			if ((await tx.submissionByRequest(conversation.id, requestId)) !== undefined) {
				return undefined;
			}
			// A run's conversation is in the lists once someone writes in it, however its run went or will end.
			const thread = await tx.doc(Thread, conversation.id);
			if (thread.schedule !== undefined && thread.quiet !== false) {
				for (const version of await versionsOf(tx, conversation.id)) {
					(await tx.doc(Thread, version)).quiet = false;
				}
			}
			const idle = (await tx.doc(LiveDoc, conversation.id)).run === undefined;
			const limit = idle ? await limits.refusalIn(tx, conversation.id, person) : undefined;
			if (limit !== undefined) {
				await withholdIn(
					tx,
					conversation,
					{ requestId, entry: { kind: MESSAGE, data } },
					limit,
					person === owner,
					now(),
				);
				return undefined;
			}
			const model = await switchModel(tx, conversation.id, earlier);
			const entry = { kind: MESSAGE, data: { ...data, ...(model === undefined ? {} : { model }) } };
			return place(tx, conversation, framing, { requestId, entry, asking });
		}, context);
		if (admitted === undefined) {
			return;
		}
		if (first) {
			// The title is a background call: the answer must not wait for it.
			void nameConversation(conversation, text);
		}
		watchAnswer(conversation, await submissionOf(conversation, admitted), text, language, person);
	}

	/**
	 * Send the person's decision on a card as their next message: `text` for the model, framed with what changed in the
	 * notes meanwhile; `entry`, what the transcript shows; `requestId`, what finds it again on a retry; `fromApp`, for
	 * a screen's message, which is never named as the person's in a shared conversation. Its answer is watched.
	 */
	async function sendDecision(
		conversation: Conversation,
		person: string,
		language: Language,
		decision: { requestId: string; text: string; entry: InputEntry; fromApp?: boolean },
	): Promise<"sent"> {
		await beforeMessage(conversation.id);
		await judgeLeftovers(conversation);
		const framing = await framed(conversation, person, decision.text, undefined, decision.fromApp !== true);
		const { requestId, text, entry } = decision;
		const input = { requestId, entry, asking: await isAsking(conversation.id) };
		const admitted = await harness.commit((tx) => place(tx, conversation, framing, input), context);
		const submission = await submissionOf(conversation, admitted);
		watchAnswer(conversation, submission, quoteOf({ entry, content: text }, language), language, person);
		return "sent";
	}

	/**
	 * Before an input goes to conversation `conversation`: the inputs a failed run left queued there, which its run would
	 * place first, are judged as a run's end judges them (`withdrawLeftovers`), so a capped person's never reaches the
	 * model. Nothing to do, and no commit, for a conversation with nothing queued.
	 */
	async function judgeLeftovers(conversation: Conversation): Promise<void> {
		const items = (await harness.snapshot(InboxDoc, conversation.id, context))?.items ?? [];
		if (!items.some((item) => item.mode !== "write")) {
			return;
		}
		await limits.recorded();
		await harness.commit(async (tx) => {
			const refusal = (payer: string | undefined) => limits.refusalIn(tx, conversation.id, payer);
			await withdrawLeftovers(tx, conversation.id, refusal, owner, now());
		}, context);
	}

	/**
	 * What keeps the next input to conversation `conversation` from the model now, as the commit that would admit it
	 * judges it, every response stored so far counted. Its payer is whom `payer` names from the thread as that commit
	 * reads it (`undefined` for the family). `undefined` when it may go.
	 */
	async function limitOn(
		conversation: Conversation,
		payer: (thread: ThreadState) => string | undefined,
	): Promise<Limit | undefined> {
		await limits.recorded();
		return harness.commit(
			async (tx) => limits.refusalIn(tx, conversation.id, payer(await tx.doc(Thread, conversation.id))),
			context,
		);
	}

	/**
	 * Before a card's decision does anything, whether a limit keeps `person`'s decision `requestId` from conversation
	 * `conversation`'s model: then the card stays open, for once the limit is raised, and a notice under it, written
	 * once, says why. False for a decision already sent.
	 */
	async function withheld(conversation: Conversation, person: string, requestId: string): Promise<boolean> {
		await limits.recorded();
		return harness.commit(async (tx) => {
			if ((await tx.submissionByRequest(conversation.id, requestId)) !== undefined) {
				return false;
			}
			const limit = await limits.refusalIn(tx, conversation.id, person);
			if (limit === undefined) {
				return false;
			}
			const notice = { kind: NOTICE, data: limitNotice(limit, person === owner) };
			await conversation.admit(tx, { type: "write", requestId: `withheld:${requestId}`, entry: notice });
			return true;
		}, context);
	}

	/**
	 * Keep a run's first input from the model when a limit says so, with `payer` the run's (the family's without one): it
	 * is written with its request ID and the notice under it (`withholdIn`). The limit that kept it, now or by an earlier
	 * attempt; `undefined` when it may go, or went already.
	 */
	async function keptFromModel(
		conversation: Conversation,
		payer: string | undefined,
		input: { requestId: string; entry: InputEntry },
	): Promise<Limit | undefined> {
		await limits.recorded();
		await judgeLeftovers(conversation);
		const kept = await harness.commit(async (tx) => {
			const sent = await tx.submissionByRequest(conversation.id, input.requestId);
			if (sent !== undefined) {
				return sent.type === "write" && sent.status === "done" ? { written: sent.entry } : undefined;
			}
			const limit = await limits.refusalIn(tx, conversation.id, payer);
			if (limit !== undefined) {
				await withholdIn(tx, conversation, input, limit, payer === owner, now());
			}
			return limit;
		}, context);
		return typeof kept === "object" ? await limitAfter(conversation, kept.written, context) : kept;
	}

	/**
	 * Whether a conversation waits on the person's answer: the question it records (`app.asking`) is still open in the
	 * transcript. That check catches a message that was queued while the question was being asked, and so cleared the
	 * record before it was written. A conversation that records none is not read.
	 */
	async function waitsOnAnswer(id: ConversationId): Promise<boolean> {
		const call = (await harness.snapshot(Asking, id, context))?.call ?? "";
		if (call === "") {
			return false;
		}
		const conversation = await harness.conversation(id, context);
		if (conversation === undefined) {
			return false;
		}
		// A call held for approval: its tool is the one the app recorded when it held it (`modes.ts`).
		const held = (await harness.snapshot(Allowed, id, context))?.held?.[call]?.tool;
		return (
			((await openCall(conversation, call, ASK_TOOL)) ??
				(await openCall(conversation, call, LIBRARY_REQUEST_TOOL)) ??
				(held === undefined ? undefined : await openCall(conversation, call, held))) !== undefined ||
			(await openProposals(conversation, PROPOSAL_TOOLS)).some((proposal) => proposal.call === call)
		);
	}

	/**
	 * Once a message is answered, tell `person`, who sent it, and recap the turn; if it gets no answer, say why, and tell
	 * them too. Not awaited: the message is on its way. `text` is what the message says, for a notice that quotes it.
	 */
	function watchAnswer(
		conversation: Conversation,
		submission: Submission,
		text: string,
		language: Language,
		person: string,
	) {
		if (watched.has(submission.id)) {
			return;
		}
		watched.add(submission.id);
		void submission
			.wait(context)
			.then(async (settled) => {
				await explainUnanswered(conversation, settled, text, language);
				// A run stopped at its conversation's ceiling says so: the recap, another request there, waits for it raised.
				const done = settled.type === "input" && settled.status === "done" ? settled : undefined;
				const stopped = done === undefined ? undefined : await limitAfter(conversation, done.answer, context);
				await notifyTurn(conversation, settled, person, stopped);
				if (done !== undefined && stopped === undefined) {
					await recapTurn(conversation, done.entry, done.answer, language);
				}
			})
			.catch((error) => logFailure("waiting for an answer failed", error))
			.finally(() => watched.delete(submission.id));
	}

	/**
	 * After a restart, watch again the answers the last process was waiting for, which `harness.resume()` carries on, so
	 * their writers still hear how each ended and the turns still get their notices and recaps. A scheduled run's first
	 * message is its task's to report (`runScheduled` in `scheduling.ts`). The language a message was sent in is not
	 * kept: its writer's device's stands in, English without one.
	 */
	async function watchResumed(): Promise<void> {
		const { submissions } = await harness.inspect(context);
		const devices = (await harness.snapshot(Push, context))?.devices ?? [];
		for (const record of submissions) {
			if (record.type !== "input" || record.requestId?.startsWith("schedule:") === true) {
				continue;
			}
			const conversation = await harness.conversation(record.conversationId, context);
			const submission = await harness.submission(record.id, context);
			if (conversation === undefined || submission === undefined) {
				continue;
			}
			const input = await resumedInput(conversation, record);
			const person = byOf(input.entry) ?? threadOwner(await threadOf(conversation.id));
			const language = devices.find((device) => device.person === person)?.language ?? "en";
			watchAnswer(conversation, submission, quoteOf(input, language), language, person);
		}
	}

	/** An input a restart left unanswered: from its entry once placed, from the queue before. */
	async function resumedInput(
		conversation: Conversation,
		record: Extract<SubmissionRecord, { type: "input" }>,
	): Promise<Input> {
		if (record.status === "placed") {
			// Read by its id: a compaction of a long run may have taken it out of the model's view.
			const entry = await entryOf(conversation, record.entry, context);
			return { entry, content: (entry && firstMessage(entry, "user"))?.content ?? "" };
		}
		const item = (await harness.snapshot(InboxDoc, conversation.id, context))?.items.find(
			(queued) => queued.id === record.id,
		);
		return item === undefined || item.mode === "write" ? { content: "" } : inputOf(item);
	}

	/**
	 * Answer a question card: what the person picked and typed becomes their next message, which the model reads as
	 * text (`answerText`). Only an open question takes an answer (`openCall`). The request ID is the call's, so a
	 * question is answered once, and a retried POST finds that answer rather than a question now closed.
	 */
	async function answer(
		conversation: Conversation,
		call: string,
		reply: Reply,
		language: Language,
		person: string,
	): Promise<"sent" | "closed" | "empty"> {
		const requestId = `answer:${call}`;
		if (await sentBefore(harness, conversation.id, requestId)) {
			return "sent";
		}
		const asked = await openCall(conversation, call, ASK_TOOL);
		if (asked === undefined) {
			return "closed";
		}
		const answers = answersOf(questionsOf(asked.arguments), reply);
		if (answers === undefined) {
			return "empty";
		}
		if (await withheld(conversation, person, requestId)) {
			return "sent";
		}
		const data: AnswerData = { call, answers, by: person };
		return sendDecision(conversation, person, language, {
			requestId,
			text: answerText(answers),
			entry: { kind: ANSWER, data },
		});
	}

	/**
	 * Have the running answer read a queued message at its next step rather than after it: in one commit, the follow-up
	 * leaves the queue and goes in again as a steer, which Pi Durable places after the current tool round. With no tool
	 * round left, the steer waits for the answer and starts the next one, as the follow-up would have; where a failed run
	 * left it queued, it starts one at once. The withdrawn follow-up gets no notice (`explainUnanswered`). "gone" when the
	 * message is no longer a queued follow-up: taken up or withdrawn meanwhile. Refused (LimitReached, addressed to
	 * `person`, who pressed) while a limit keeps its writer's from the model: it stays queued, for the run's end to judge
	 * (`caps.ts`).
	 */
	async function steer(
		conversation: Conversation,
		id: SubmissionId,
		language: Language,
		person: string,
	): Promise<"steered" | "gone"> {
		const requestId = steerRequest(id);
		// A follow-up no longer in the queue: an earlier tap moved it up, or it is gone.
		const outcome = async () => ((await sentBefore(harness, conversation.id, requestId)) ? "steered" : "gone");
		const item = (await harness.snapshot(InboxDoc, conversation.id, context))?.items.find((queued) => queued.id === id);
		if (item?.mode !== "followUp") {
			return outcome();
		}
		const { entry, content } = inputOf(item);
		const capped = await limitOn(conversation, (thread) => payerOf(entry, thread));
		if (capped !== undefined) {
			throw new LimitReached(capped, person === owner, "steer");
		}
		await judgeLeftovers(conversation);
		const admitted = await harness.commit(async (tx) => {
			const { items } = await tx.doc(InboxDoc, conversation.id);
			const index = items.findIndex((queued) => queued.id === id);
			if (index === -1) {
				return undefined;
			}
			// Out of the queue before the steer goes in: with no run under way, the queue is what the steer's run takes up.
			items.splice(index, 1);
			const again = { type: "input", content, requestId, ...(entry === undefined ? {} : { entry }) } as const;
			const steer = await conversation.admit(tx, { ...again, whenBusy: "steer" });
			tx.settleSubmission(id, { status: "unanswered", reason: "aborted" });
			return steer;
		}, context);
		if (admitted === undefined) {
			return outcome();
		}
		const submission = await submissionOf(conversation, admitted);
		// The message's author hears of its answer, whoever moved it up.
		watchAnswer(conversation, submission, quoteOf({ entry, content }, language), language, byOf(entry) ?? person);
		return "steered";
	}

	/**
	 * Name each group of steps in a turn that has just been answered, from its message (`from`) to its answer (`to`):
	 * one recap request per group of at least GROUP_MIN steps, its phrase written as an `app.recap` entry, which the
	 * transcript snapshot then carries to the page. The groups are the ones the transcript draws (`steps.ts`): text, a
	 * question, a map, a file, a screen's chip, a response that stopped or failed, and a notice end a group. A failed request is only
	 * logged, and the group keeps naming its latest step; the entry's request ID makes it land once.
	 */
	async function recapTurn(conversation: Conversation, from: EntryId, to: EntryId, language: Language) {
		const read = await turnEntries(conversation, from, to);
		// A message steered into the run starts a turn of its own on the page, which its own submission recaps.
		const next = read.findIndex((entry) => entry.id !== from && isMessageEntry(entry));
		const entries = next === -1 ? read : read.slice(0, next);
		const hidden = retriedErrors(entries);
		const calls = callStates(entries);
		const results = new Map<string, string>();
		for (const entry of entries) {
			const result = firstMessage(entry, "toolResult");
			if (result !== undefined) {
				results.set(result.toolCallId, contentText(result.content, "\n"));
			}
		}
		// The turn as runs of steps; `undefined` stands for whatever ends a run.
		const items: ({ id: string; step: StepSummary } | undefined)[] = [];
		for (const entry of entries) {
			const message = hidden.has(entry) ? undefined : firstMessage(entry, "assistant");
			if (entry.kind === NOTICE) {
				items.push(undefined);
			}
			if (message === undefined) {
				continue;
			}
			for (const [index, part] of message.content.entries()) {
				if (isStep(part, calls)) {
					const step: StepSummary =
						part.type === "thinking"
							? { kind: "thinking" }
							: { kind: "tool", name: part.name, args: JSON.stringify(part.arguments), result: results.get(part.id) };
					items.push({ id: stepId(message, index), step });
				} else if (
					(part.type === "text" && part.text.trim() !== "") ||
					isCard(part, calls) ||
					isShown(part, calls.failed) ||
					isScreen(part, calls)
				) {
					items.push(undefined);
				}
			}
			if (message.stopReason === "error" || message.stopReason === "aborted") {
				items.push(undefined);
			}
		}
		for (const run of runsOf(items, (item) => item !== undefined)) {
			const first = run[0];
			if (first === undefined || run.length < GROUP_MIN) {
				continue;
			}
			const group = groupId(first.id);
			const signal = AbortSignal.any([closing, AbortSignal.timeout(RECAP_TIMEOUT_MS)]);
			try {
				const steps = run.flatMap((item) => (item === undefined ? [] : [item.step]));
				// The turn's writer pays for its recap, whoever writes in the conversation since.
				const charged = charge("recap", { conversation: conversation.id, entry: from });
				const text = await generateRecap(models, model, steps, language, signal, charged);
				if (text === undefined) {
					continue;
				}
				await conversation.submit(
					{
						type: "write",
						requestId: `recap:${group}`,
						entry: { kind: RECAP, data: { group, text } satisfies RecapData },
					},
					context,
				);
			} catch (error) {
				logFailure(`recapping ${group} in conversation ${conversation.id} failed`, error);
			}
		}
	}

	/**
	 * A message that got no answer leaves nothing in the transcript by itself: say why, so nobody waits for nothing.
	 * The notice is a write with its own request ID, so it is added once even if this runs twice.
	 */
	async function explainUnanswered(
		conversation: Conversation,
		settled: SettledSubmissionRecord,
		text: string,
		language: Language,
	): Promise<void> {
		// A limit's notice is written with the input it kept from the model (`caps.ts`).
		if (settled.status !== "unanswered" || isLimit(settled.reason)) {
			return;
		}
		let notice: string;
		if (settled.reason === "aborted") {
			// The stopped run itself shows "Stopped". Messages still queued behind it were withdrawn: say so.
			if (settled.entry !== undefined) {
				return;
			}
			// A follow-up sent again as a steer was withdrawn on purpose: its message is still on its way.
			const steered = await harness.commit(
				(tx) => tx.submissionByRequest(conversation.id, steerRequest(settled.id)),
				context,
			);
			if (steered !== undefined) {
				return;
			}
			notice = t(language, "noticeAborted", { preview: oneLine(text, PREVIEW_MAX) });
		} else {
			if (settled.reason === "model_error") {
				// Usually the failed answer is already in the transcript with its error; don't repeat it.
				const last = await firstEntry(conversation, {}, context);
				const answer = last?.kind === "pi.assistant" ? last.model?.find((m) => m.role === "assistant") : undefined;
				if (answer?.role === "assistant" && answer.stopReason === "error") {
					return;
				}
			}
			const reason = UNANSWERED[settled.reason];
			notice = t(language, "noticeNoAnswer", {
				reason: reason === undefined ? settled.reason : t(language, reason),
			});
			console.error(`message ${settled.id} unanswered: ${settled.reason}`, settled.detail ?? "");
		}
		await conversation.submit(
			{
				type: "write",
				requestId: `notice:${settled.id}`,
				entry: { kind: NOTICE, data: { text: notice } satisfies NoticeData },
			},
			context,
		);
	}

	/**
	 * Tell the person whose message this was how it ended, unless they stopped it: the first line of the answer, the
	 * question it waits on, that there was none, or the limit that `stopped` the run. Never about a conversation they no
	 * longer read, or one of their pages shows now. A failure is only logged: the answer is in the transcript either way.
	 */
	async function notifyTurn(
		conversation: Conversation,
		settled: SettledSubmissionRecord,
		person: string,
		stopped?: Limit,
	) {
		if (
			settled.type !== "input" ||
			(settled.status === "unanswered" && (settled.reason === "aborted" || isLimit(settled.reason)))
		) {
			return;
		}
		try {
			if (readers.reads(person, conversation.id) || !readable(await threadOf(conversation.id), person)) {
				return;
			}
			const end = settled.status === "done" ? await turnEnd(conversation, settled.entry, settled.answer) : undefined;
			// A later message of theirs, moved up into the turn, ends as this one does and tells them of it.
			if (end?.joined.includes(person) ?? (await joinedFailed(conversation, settled.id, person))) {
				return;
			}
			const named = await titleOf(conversation.id);
			const asked = stopped === undefined && end?.failed === false && (await waitsOnAnswer(conversation.id));
			const question = asked ? await questionWaiting(conversation) : undefined;
			const line = (language: Language) => {
				if (stopped !== undefined) {
					return t(language, noticeKey(stopped, person === owner, true));
				}
				if (end === undefined || end.failed) {
					return t(language, "pushNoAnswer");
				}
				return asked ? (question ?? t(language, "threadWaiting")) : (end.line ?? t(language, "pushAnswered"));
			};
			await notify(person, conversation.id, (language) => ({
				// iOS already says it is from Mamilou, on a line of its own under the title.
				title: named ?? t(language, "newConversation"),
				body: line(language),
				urgency: asked ? "high" : "normal",
			}));
		} catch (error) {
			logFailure(`notifying about conversation ${conversation.id} failed`, error);
		}
	}

	/**
	 * Whether a message of `person` was moved up after message `id` into the run that failed with both. Not known once
	 * another run started: that clears what the conversation keeps of the failed one.
	 */
	async function joinedFailed(conversation: Conversation, id: SubmissionId, person: string): Promise<boolean> {
		const inputs = (await harness.snapshot(LiveDoc, conversation.id, context))?.runFailure?.inputs ?? [];
		for (const later of inputs.includes(id) ? inputs.slice(inputs.indexOf(id) + 1) : []) {
			const record = await (await harness.submission(later, context))?.status(context);
			const entry = record?.entry === undefined ? undefined : await entryOf(conversation, record.entry, context);
			if (byOf(entry) === person) {
				return true;
			}
		}
		return false;
	}

	/** The first question a conversation waits on, when it asked one: a documents request or a calendar card has none. */
	async function questionWaiting(conversation: Conversation): Promise<string | undefined> {
		const call = (await harness.snapshot(Asking, conversation.id, context))?.call ?? "";
		const asked = call === "" ? undefined : await openCall(conversation, call, ASK_TOOL);
		return asked === undefined ? undefined : questionsOf(asked.arguments)[0]?.question;
	}

	return {
		sendMessage,
		sendDecision,
		withheld,
		keptFromModel,
		limitOn,
		answer,
		steer,
		waitsOnAnswer,
		questionWaiting,
		watchResumed,
		explainUnanswered,
		recapTurn,
	};
}
