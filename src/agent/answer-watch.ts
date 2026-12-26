// The watch on each answer a person waits for: it explains one that never came, has the turn recapped (`recap.ts`), and
// tells the message's writer how it ended, or the question the conversation waits on.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	AgentDoc,
	type Conversation,
	type ConversationId,
	type Harness,
	InboxDoc,
	LiveDoc,
	type SettledSubmissionRecord,
	type Submission,
	type SubmissionId,
	type SubmissionRecord,
} from "@earendil-works/pi-durable";
import { CALENDAR_PROPOSAL_TOOLS } from "../extensions/calendar/calendar-model.ts";
import { cardAnswerOf, isMessageEntry, withheldAt } from "../extensions/conversations/message-model.ts";
import type { recaps } from "../extensions/conversations/recap.ts";
import { type Input, inputOf, quoteOf } from "../extensions/conversations/said.ts";
import { firstMessage, type Limit, NOTICE, type NoticeData, noticeKey } from "../extensions/conversations/steps.ts";
import { readable, type ThreadState, threadOwner } from "../extensions/conversations/threads.ts";
import { byOf, openCall, openProposals, turnEnd } from "../extensions/conversations/transcript.ts";
import { isLimit, limitAfter } from "../extensions/conversations/withholding.ts";
import { LIBRARY_REQUEST_TOOL } from "../extensions/library/library.ts";
import { type notifier, Push } from "../extensions/notifications/push.ts";
import { ASK_TOOL, Asking, questionsOf } from "../extensions/questions/ask.ts";
import { offersRunTools, ROUTINE_PROPOSAL_TOOLS, RUN_REQUEST } from "../extensions/routines/routines.ts";
import { type MessageKey, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { entriesOf, entryOf, firstEntry } from "../shared/scan.ts";
import { oneLine, PREVIEW_MAX } from "../shared/text.ts";
import type { OpenCards } from "./open-cards.ts";

const context = BACKGROUND_CONTEXT;

const UNANSWERED: Partial<Record<string, MessageKey>> = {
	no_model: "noticeNoModel",
	model_error: "noticeModelError",
};

/** The tools whose calls show as a card the person approves or not: changes to the calendar, and routines. */
const PROPOSAL_TOOLS: ReadonlySet<string> = new Set([...CALENDAR_PROPOSAL_TOOLS, ...ROUTINE_PROPOSAL_TOOLS]);

/** The request ID of the steer a queued follow-up is sent again as: one per follow-up, so a retried POST finds it. */
export const steerRequest = (id: SubmissionId) => `steer:${id}`;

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
	/** Whether conversation `id`'s turn is at rest on its cards, and hearing when one comes to be. */
	cards: Pick<OpenCards, "rests" | "onRest">;
	/** Logs what failed, but for what closing the app cut short. */
	logFailure(what: string, error: unknown): void;
};

export function answerWatch(deps: AnswerWatchDeps) {
	const { harness, owner, threadOf, titleOf, recapTurn, logFailure, cards } = deps;
	const { readers, notify } = deps.notifications;
	// Submissions whose outcome is being watched, so a retried POST does not watch (and report) twice.
	const watched = new Set<SubmissionId>();
	// Those whose outcome someone who answered a card hears too, by submission and person.
	const heard = new Set<string>();
	cards.onRest((id) => void notifyRest(id));

	/**
	 * Whether a conversation waits on the person's answer: its turn is at rest on its cards, or the question it records
	 * (`questions.pending`) is still open in the transcript. That check catches a message that was queued while the
	 * question was being asked, and so cleared the record before it was written.
	 */
	async function waitsOnAnswer(id: ConversationId): Promise<boolean> {
		if (await cards.rests(id)) {
			return true;
		}
		const call = (await harness.snapshot(Asking, id, context))?.call ?? "";
		if (call === "") {
			return false;
		}
		const conversation = await harness.conversation(id, context);
		if (conversation === undefined) {
			return false;
		}
		return (
			((await openCall(conversation, call, ASK_TOOL)) ?? (await openCall(conversation, call, LIBRARY_REQUEST_TOOL))) !==
				undefined || (await openProposals(conversation, PROPOSAL_TOOLS)).some((proposal) => proposal.call === call)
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
			watchAnswer(conversation, submission, quoteOf(input, language), language, person);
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
		const devices = (await harness.snapshot(Push, context))?.devices ?? [];
		return devices.find((device) => device.person === person)?.language ?? "en";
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
	 * they wait for it too. A routine's run told how it went when it came to rest on its card, so what follows is
	 * watched for them as an answer to a message of theirs is, its recap included.
	 */
	async function watchAnswered(conversation: Conversation, person: string): Promise<void> {
		const run = (await harness.snapshot(LiveDoc, conversation.id, context))?.run;
		const [id] = run?.inputs ?? [];
		const submission = id === undefined ? undefined : await harness.submission(id, context);
		const record = await submission?.status(context);
		if (submission === undefined || record === undefined) {
			return;
		}
		if (record.requestId?.startsWith(RUN_REQUEST) === true && !watched.has(submission.id)) {
			watchAnswer(conversation, submission, "", await languageOf(person), person);
			return;
		}
		const key = `${submission.id} ${person}`;
		if (heard.has(key) || (await turnPeople(conversation))?.wrote.has(person) !== false) {
			return;
		}
		heard.add(key);
		void submission
			.wait(context)
			.then(async (settled) => {
				const answer = settled.type === "input" && settled.status === "done" ? settled.answer : undefined;
				const stopped = answer === undefined ? undefined : await limitAfter(conversation, answer, context);
				await notifyTurn(conversation, settled, person, stopped);
			})
			.catch((error) => logFailure("waiting for an answer failed", error))
			.finally(() => heard.delete(key));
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
			const question = await questionWaiting(conversation);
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
		if (settled.reason === "model_error") {
			// Usually the failed answer is already in the transcript with its error; don't repeat it.
			const last = await firstEntry(conversation, {}, context);
			const answer = last?.kind === "pi.assistant" ? firstMessage(last, "assistant") : undefined;
			if (answer?.stopReason === "error") {
				return undefined;
			}
		}
		console.error(`message ${settled.id} unanswered: ${settled.reason}`, settled.detail ?? "");
		const reason = UNANSWERED[settled.reason];
		return t(language, "noticeNoAnswer", { reason: reason === undefined ? settled.reason : t(language, reason) });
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

	return { watchAnswer, watchAnswered, watchResumed, waitsOnAnswer, questionWaiting, explainUnanswered };
}
