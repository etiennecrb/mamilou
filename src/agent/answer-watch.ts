// The watch on each answer a person waits for: it explains one that never came, has the turn recapped (`recap.ts`), and
// tells the message's writer how it ended, or the question the conversation waits on.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	AgentDoc,
	type Conversation,
	type ConversationId,
	type EntryId,
	type EntryRecord,
	type Harness,
	InboxDoc,
	LiveDoc,
	type SettledSubmissionRecord,
	type Submission,
	type SubmissionId,
	type SubmissionRecord,
} from "@earendil-works/pi-durable";
import type { AskedMark } from "../extensions/approvals/cards.ts";
import { type Input, inputOf } from "../extensions/conversations/message-kinds.ts";
import { cardAnswerOf, isMessageEntry, withheldAt } from "../extensions/conversations/message-model.ts";
import { steerRequest } from "../extensions/conversations/messaging.ts";
import type { recaps } from "../extensions/conversations/recap.ts";
import { firstMessage, type Limit, noticeKey, writeNotice } from "../extensions/conversations/steps.ts";
import { readable, type ThreadState, threadOwner } from "../extensions/conversations/threads.ts";
import { byOf, turnEnd } from "../extensions/conversations/transcript.ts";
import { isLimit, limitAfter } from "../extensions/conversations/withholding.ts";
import { deviceLanguage, type notifier } from "../extensions/notifications/push.ts";
import { offersRunTools, RUN_REQUEST } from "../extensions/routines/routines.ts";
import { type MessageKey, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { entriesOf, entryOf } from "../shared/scan.ts";
import { oneLine, PREVIEW_MAX } from "../shared/text.ts";
import { messages } from "./messages.ts";
import type { OpenCards } from "./open-cards.ts";

const context = BACKGROUND_CONTEXT;

const UNANSWERED: Partial<Record<string, MessageKey>> = {
	no_model: "noticeNoModel",
	model_error: "noticeModelError",
	interrupted: "noticeCutOff",
	restart_limit: "noticeCutOff",
};

/**
 * What the notice of a message that got no answer says, by the `reason` its run ended for (Pi Durable's
 * `RunFailureReason`): one without words of its own is the app's failure, whose name says nothing to a person.
 */
export function noAnswerText(language: Language, reason: string): string {
	return t(language, "noticeNoAnswer", { reason: t(language, UNANSWERED[reason] ?? "noticeFailed") });
}

/** What a watch works with: the open Harness, the notifications, and what the agent knows of a conversation. */
type AnswerWatchDeps = {
	harness: Harness;
	/** The owner's address: a limit's notice to them points to the usage page. */
	owner: string;
	notifications: Pick<Awaited<ReturnType<typeof notifier>>, "readers" | "notify">;
	threadOf(id: ConversationId): Promise<ThreadState>;
	/** What conversation `id` is called in the lists, in no language: `undefined` before its first message. */
	titleOf(id: ConversationId): Promise<string | undefined>;
	recapTurn: ReturnType<typeof recaps>["recapTurn"];
	/** Hears when a conversation's turn comes to rest on its cards. */
	cards: Pick<OpenCards, "onRest">;
	/** The first question conversation `id`'s turn waits on, when it asked one: a card to allow a call has none. */
	questionWaiting(id: ConversationId): Promise<string | undefined>;
	/** Logs what failed, but for what closing the app cut short. */
	logFailure(what: string, error: unknown): void;
};

/**
 * Whether a run that failed says so itself: its last answer in `entries`, those from its message on, is one that
 * failed. Not one tried again since, which the page doesn't show, as after a compaction. A run started after it begins
 * with a message.
 */
export async function endsOnError(
	entries: AsyncIterable<Pick<EntryRecord, "kind" | "model">> | Iterable<Pick<EntryRecord, "kind" | "model">>,
): Promise<boolean> {
	let failed = false;
	for await (const entry of entries) {
		if (failed && isMessageEntry(entry)) {
			return true;
		}
		for (const message of entry.model ?? []) {
			failed = message.role === "assistant" && message.stopReason === "error";
		}
	}
	return failed;
}

export function answerWatch(deps: AnswerWatchDeps) {
	const { harness, owner, threadOf, titleOf, recapTurn, logFailure, cards } = deps;
	const { readers, notify } = deps.notifications;
	// Submissions whose outcome is being watched, so a retried POST does not watch (and report, and recap) twice, with
	// the language it was sent in, when it was sent from a page.
	const watched = new Map<SubmissionId, Language | undefined>();
	// Those whose outcome someone who answered a card hears too, by submission and person.
	const heard = new Set<string>();
	// What each watch still has to say, by its submission.
	const telling = new Map<SubmissionId, Set<Promise<void>>>();
	cards.onRest((id) => void notifyRest(id));

	/** Once submission `submission` ends, have `tell` say so; `over` runs last, whether it did or failed. */
	function onEnd(
		submission: Submission,
		tell: (settled: SettledSubmissionRecord) => Promise<void>,
		over: () => void,
	): void {
		const { id } = submission;
		const others = telling.get(id) ?? new Set();
		telling.set(id, others);
		const told = submission
			.wait(context)
			.then(tell)
			.catch((error) => logFailure("waiting for an answer failed", error))
			.finally(() => {
				over();
				others.delete(told);
				if (others.size === 0) {
					telling.delete(id);
				}
			});
		others.add(told);
	}

	/** Settles once all there is to say of how submissions `ids` ended was said. */
	async function reported(ids: readonly SubmissionId[]): Promise<void> {
		await Promise.all(ids.flatMap((id) => [...(telling.get(id) ?? [])]));
	}

	/** The language `person` waits for submission `id` in: that of the page they sent it from, else of their device. */
	const languageFor = async (id: SubmissionId, person: string): Promise<Language> =>
		watched.get(id) ?? (await languageOf(person));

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
		watched.set(submission.id, language);
		onEnd(
			submission,
			(settled) => report(conversation, settled, text, language, person),
			() => watched.delete(submission.id),
		);
	}

	/** Say how message `text` of `person` ended, as `settled`, and recap its turn (`watchAnswer`). */
	async function report(
		conversation: Conversation,
		settled: SettledSubmissionRecord,
		text: string,
		language: Language,
		person: string,
	): Promise<void> {
		await explainUnanswered(conversation, settled, text, language);
		// A run stopped at its conversation's ceiling says so: the recap, another request there, waits for it raised.
		const done = settled.type === "input" && settled.status === "done" ? settled : undefined;
		const stopped = done === undefined ? undefined : await limitAfter(conversation, done.answer, context);
		await notifyTurn(conversation, settled, person, stopped);
		if (done !== undefined && stopped === undefined) {
			await recapTurn(conversation, done.entry, done.answer, language);
		}
	}

	/**
	 * After a restart, watch again the answers the last process was waiting for, which `harness.resume()` carries on, so
	 * their writers still hear how each ended and the turns still get their notices and recaps. A routine's first
	 * message is its task's to report (`runRoutine` in `routine-runs.ts`). The language a message was sent in is not
	 * kept: its writer's device's stands in, English without one.
	 */
	async function watchResumed(): Promise<void> {
		const { submissions } = await harness.inspect(context);
		const going = new Set<ConversationId>();
		for (const record of submissions) {
			if (record.type !== "input") {
				continue;
			}
			going.add(record.conversationId);
			if (record.requestId?.startsWith(RUN_REQUEST) === true) {
				continue;
			}
			const conversation = await harness.conversation(record.conversationId, context);
			const submission = await harness.submission(record.id, context);
			if (conversation === undefined || submission === undefined) {
				continue;
			}
			const input = await resumedInput(conversation, record);
			const person = byOf(input.entry) ?? threadOwner(await threadOf(conversation.id));
			const language = await languageOf(person);
			watchAnswer(conversation, submission, messages.quoteOf(input), language, person);
		}
		for (const id of going) {
			const conversation = await harness.conversation(id, context);
			if (conversation !== undefined) {
				for (const person of (await turnPeople(conversation))?.answered ?? []) {
					await watchAnswered(conversation, person);
				}
			}
		}
	}

	/** The language `person` reads on their device, English without one: for what they wait for with no page asking. */
	async function languageOf(person: string): Promise<Language> {
		return (await deviceLanguage(harness, person, context)) ?? "en";
	}

	/**
	 * Who the turn under way in `conversation` is for: those who wrote what it answers, and those who `answered` its
	 * cards. `undefined` with no turn under way.
	 */
	async function turnPeople(conversation: Conversation) {
		const first = (await harness.snapshot(LiveDoc, conversation.id, context))?.run?.first;
		if (first === undefined) {
			return undefined;
		}
		const wrote = new Set<string>();
		const answered = new Set<string>();
		for await (const entry of entriesOf(conversation, { order: "ascending", minEntryId: first }, context)) {
			if (isMessageEntry(entry) && withheldAt(entry) === undefined) {
				wrote.add(byOf(entry) ?? threadOwner(await threadOf(conversation.id)));
			}
			const answer = cardAnswerOf(entry);
			if (answer !== undefined) {
				answered.add(answer.by);
			}
		}
		return { wrote, answered };
	}

	/**
	 * Once the turn that `person` answered a card of in `conversation` ends, tell them, as the one who wrote is told:
	 * they wait for it too. A routine's run says so itself, to them too (`notifyRun` in `routine-runs.ts`), until it
	 * comes to rest on its cards: its end is told then, so what follows is reported here, once, its recap included.
	 */
	async function watchAnswered(conversation: Conversation, person: string): Promise<void> {
		const run = (await harness.snapshot(LiveDoc, conversation.id, context))?.run;
		const [id] = run?.inputs ?? [];
		const submission = id === undefined ? undefined : await harness.submission(id, context);
		const record = await submission?.status(context);
		if (submission === undefined || record === undefined) {
			return;
		}
		const isRun = record.requestId?.startsWith(RUN_REQUEST) === true;
		const key = `${submission.id} ${person}`;
		// Whoever wrote what the turn answers is watched for as its writer; nobody is, for a routine's own message.
		const told = !isRun && (await turnPeople(conversation))?.wrote.has(person) !== false;
		if (told || heard.has(key)) {
			return;
		}
		heard.add(key);
		// The first to answer a card of a run has it recapped, as a message's writer has theirs.
		const reports = isRun && !watched.has(submission.id);
		if (reports) {
			watched.set(submission.id, undefined);
		}
		onEnd(
			submission,
			async (settled) => {
				if (isRun && offersRunTools(await harness.snapshot(AgentDoc, conversation.id, context))) {
					return;
				}
				if (reports) {
					await report(conversation, settled, "", await languageOf(person), person);
					return;
				}
				const answer = settled.type === "input" && settled.status === "done" ? settled.answer : undefined;
				const stopped = answer === undefined ? undefined : await limitAfter(conversation, answer, context);
				await notifyTurn(conversation, settled, person, stopped);
			},
			() => {
				heard.delete(key);
				if (reports) {
					watched.delete(submission.id);
				}
			},
		);
	}

	/**
	 * Tell those a turn is for that it is at rest on its cards, as its end would have: but for a routine's run still
	 * under way, which ends there and tells so itself (`notifyRun` in `routine-runs.ts`).
	 */
	async function notifyRest(id: ConversationId): Promise<void> {
		try {
			const thread = await threadOf(id);
			if (thread.routine !== undefined && offersRunTools(await harness.snapshot(AgentDoc, id, context))) {
				return;
			}
			const conversation = await harness.conversation(id, context);
			const people = conversation === undefined ? undefined : await turnPeople(conversation);
			if (conversation === undefined || people === undefined) {
				return;
			}
			const named = await titleOf(id);
			const question = await deps.questionWaiting(conversation.id);
			for (const person of new Set([...people.wrote, ...people.answered])) {
				if (!readers.reads(person, id) && readable(thread, person)) {
					await notify(person, id, (language) => ({
						title: named ?? t(language, "newConversation"),
						body: question ?? t(language, "threadWaiting"),
						urgency: "high",
					}));
				}
			}
		} catch (error) {
			logFailure(`notifying about conversation ${id} failed`, error);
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

	/** Why a message got no answer, in the person's language; `undefined` when the conversation shows it already. */
	async function noticeOf(
		conversation: Conversation,
		settled: Extract<SettledSubmissionRecord, { status: "unanswered" }>,
		text: string,
		language: Language,
	): Promise<string | undefined> {
		if (settled.reason === "aborted") {
			// The stopped run itself shows "Stopped". Messages still queued behind it were withdrawn: say so.
			if (settled.entry !== undefined) {
				return undefined;
			}
			// A follow-up sent again as a steer was withdrawn on purpose: its message is still on its way.
			const steered = await harness.commit(
				(tx) => tx.submissionByRequest(conversation.id, steerRequest(settled.id)),
				context,
			);
			return steered === undefined ? t(language, "noticeAborted", { preview: oneLine(text, PREVIEW_MAX) }) : undefined;
		}
		if (settled.reason === "model_error" && settled.entry !== undefined) {
			// Usually the failed answer is already in the transcript with its error; don't repeat it.
			const after = { order: "ascending", minEntryId: settled.entry } as const;
			if (await endsOnError(entriesOf(conversation, after, context))) {
				return undefined;
			}
		}
		console.error(`message ${settled.id} unanswered: ${settled.reason}`, settled.detail ?? "");
		return noAnswerText(language, settled.reason);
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
		// A limit's notice is written with the input it kept from the model (`withholding.ts`).
		if (settled.status !== "unanswered" || isLimit(settled.reason)) {
			return;
		}
		const notice = await noticeOf(conversation, settled, text, language);
		if (notice === undefined) {
			return;
		}
		await writeNotice(conversation, `notice:${settled.id}`, notice, context);
	}

	/**
	 * Tell the person whose message this was how it ended, unless they stopped it: the first line of the answer, that
	 * there was none, or the limit that `stopped` the run. Never about a turn that ended on its cards, another person
	 * having written instead: they were told of it at rest. Nor about a conversation they no longer read, or one of their
	 * pages shows now. A failure is only logged: the answer is in the transcript either way.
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
			if (settled.status === "done" && stopped === undefined && (await endedOnCards(conversation, settled.answer))) {
				return;
			}
			const end = settled.status === "done" ? await turnEnd(conversation, settled.entry, settled.answer) : undefined;
			// A later message of theirs, moved up into the turn, ends as this one does and tells them of it.
			if (end?.joined.includes(person) ?? (await joinedFailed(conversation, settled.id, person))) {
				return;
			}
			const named = await titleOf(conversation.id);
			const line = (language: Language) => {
				if (stopped !== undefined) {
					return t(language, noticeKey(stopped, person === owner, true));
				}
				if (end === undefined || end.failed) {
					return t(language, "pushNoAnswer");
				}
				return end.line ?? t(language, "pushAnswered");
			};
			await notify(person, conversation.id, (language) => ({
				// iOS already says it is from Mamilou, on a line of its own under the title.
				title: named ?? t(language, "newConversation"),
				body: line(language),
				urgency: "normal",
			}));
		} catch (error) {
			logFailure(`notifying about conversation ${conversation.id} failed`, error);
		}
	}

	/**
	 * Whether a turn that ended with `answer`, no limit having stopped it, ended on its cards: `answer` made calls, and
	 * the result of one says that nobody answered it.
	 */
	async function endedOnCards(conversation: Conversation, answer: EntryId): Promise<boolean> {
		for await (const entry of entriesOf(conversation, { order: "ascending", minEntryId: answer }, context)) {
			if (isMessageEntry(entry)) {
				return false;
			}
			const details = firstMessage(entry, "toolResult")?.details as Partial<AskedMark> | undefined;
			if (details?.asked !== undefined && details.asked.by === undefined) {
				return true;
			}
		}
		return false;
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

	return { watchAnswer, watchAnswered, watchResumed, explainUnanswered, reported, languageFor };
}
