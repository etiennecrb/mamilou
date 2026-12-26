// What a person's messages and decisions become: the input that goes to the model (`framing.ts`), unless a limit keeps
// it (`withholding.ts`); the first message's title; a card's answer, and a queued message moved up; then the watch on
// each answer (`answer-watch.ts`).

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Api, Model, Models } from "@earendil-works/pi-ai";
import {
	type Conversation,
	type ConversationId,
	type Harness,
	InboxDoc,
	type InputEntry,
	LiveDoc,
	type Submission,
	type SubmissionId,
	type Tx,
} from "@earendil-works/pi-durable";
import { answerWatch, steerRequest } from "../../agent/answer-watch.ts";
import type { FileStore } from "../../shared/file-store.ts";
import type { Language } from "../../shared/language.ts";
import { collectIntoProject } from "../library/library-tools.ts";
import type { NoteChange } from "../notes/note-changes.ts";
import type { notifier } from "../notifications/push.ts";
import {
	ANSWER,
	type AnswerData,
	ASK_TOOL,
	Asking,
	answersOf,
	answerText,
	questionsOf,
	type Reply,
} from "../questions/ask.ts";
import type { Charger } from "../usage/charging.ts";
import { addUploads, BadFile, Files, type Upload } from "./files.ts";
import { type Framing, framing } from "./framing.ts";
import { MESSAGE, type MessageData, type ModelSwitch, type NoteChangeShown } from "./message-model.ts";
import { recaps } from "./recap.ts";
import { inputOf, quoteOf, summaryOf } from "./said.ts";
import {
	chatSource,
	payerOf,
	storedTitle,
	Thread,
	type ThreadState,
	Title,
	threadOwner,
	versionsOf,
} from "./threads.ts";
import { generateTitle } from "./title.ts";
import { byOf, lastMessageAt, openCall, sentBefore } from "./transcript.ts";
import { LimitReached, type WithholdingDeps, withholdIn, withholding } from "./withholding.ts";

const context = BACKGROUND_CONTEXT;

/** How long a title request may take before the conversation keeps its first-message title. */
export const TITLE_TIMEOUT_MS = 20_000;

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
	/** The family's limits (`withholding.ts`). */
	limits: WithholdingDeps["limits"];
	/** The owner's address: a limit's notice to them points to the usage page. */
	owner: string;
	/** Whether `person` was removed from the family and their removal is not over (`removal.ts`). */
	leaving(person: string): Promise<boolean>;
	/** Aborted when the app closes, so a title or recap request in flight does not outlive it. */
	closing: AbortSignal;
	notifications: Pick<Awaited<ReturnType<typeof notifier>>, "readers" | "notify">;
	/** Whether a turn is at rest on its cards, for who waits on it (`answer-watch.ts`). */
	cards: Parameters<typeof answerWatch>[0]["cards"];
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
		/**
		 * Inside a commit, the cards the turn under way in conversation `id` waits on: how to close them, for the input
		 * that commit admits, and whether nothing else of that turn goes on. `undefined` when none is open.
		 */
		openCards(tx: Tx, id: ConversationId): Promise<{ rests: boolean; close(): void } | undefined>;
		/** Told after a commit that closed cards of conversation `id`: their calls end, and the turn reads the input. */
		cardsClosed(id: ConversationId): Promise<void>;
	};
};

/** What the agent does with a conversation's messages, for the modules that send or watch them too. */
export type Messenger = ReturnType<typeof messenger>;

export function messenger(deps: MessengerDeps) {
	const { harness, store, now, timeZone, computer, models, model, closing, charge, limits, owner, leaving } = deps;
	const { threadOf, titleOf, describeUpload, refusalOf, beforeMessage, switchModel, openCards, cardsClosed } =
		deps.conversations;
	const { contentOf, framed } = framing({ harness, store, now, timeZone, computer, threadOf });
	const { judgeLeftovers, limitOn, withheld, keptFromModel } = withholding({ harness, now, limits, owner });
	const { recapTurn } = recaps({
		models,
		model,
		charge,
		payerLeaves: async (id, message) => {
			const payer = payerOf(message, threadOwner(await threadOf(id)));
			return payer !== undefined && (await leaving(payer));
		},
		closing,
		logFailure,
	});
	const { watchAnswer, ...watch } = answerWatch({
		cards: deps.cards,
		harness,
		owner,
		notifications: deps.notifications,
		threadOf,
		titleOf,
		recapTurn,
		logFailure,
	});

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
	 * Inside a commit, before its first table write, place input `requestId` in conversation `conversation`: what the
	 * model reads (`framing`), and the entry the transcript shows. With it, the changes it tells are recorded as told,
	 * and the question the conversation waited on is closed: one its own turn asks comes after. A conversation that is
	 * not `asking` is not written to, since a commit that opens a document stores it. The cards the turn under way waits
	 * on close too (`cards`), and the input goes to that turn, which reads it once their calls ended.
	 */
	async function place(
		tx: Tx,
		conversation: Conversation,
		{ content, saw }: Framing,
		{ asking, cards, ...input }: { requestId: string; entry: InputEntry; asking: boolean; cards?: { close(): void } },
	): Promise<SubmissionId> {
		await saw(tx);
		if (asking) {
			(await tx.doc(Asking, conversation.id)).call = "";
		}
		const sent = { type: "input", content, ...input } as const;
		if (cards === undefined) {
			return conversation.admit(tx, sent);
		}
		cards.close();
		return conversation.admit(tx, { ...sent, whenBusy: "steer" });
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
			if (thread.routine !== undefined && thread.quiet !== false) {
				for (const version of await versionsOf(tx, conversation.id)) {
					(await tx.doc(Thread, version)).quiet = false;
				}
			}
			// A turn at rest on its cards is judged as one that ended: none of its steps goes on.
			const cards = await openCards(tx, conversation.id);
			const idle = cards?.rests === true || (await tx.doc(LiveDoc, conversation.id)).run === undefined;
			const limit = idle || cards !== undefined ? await limits.refusalIn(tx, conversation.id, person) : undefined;
			if (limit !== undefined && idle) {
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
			// One a limit keeps from the model closes nothing: it waits for the run's end, which judges it.
			const closing = limit === undefined ? cards : undefined;
			return place(tx, conversation, framing, { requestId, entry, asking, cards: closing });
		}, context);
		await cardsClosed(conversation.id);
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
		const admitted = await harness.commit(
			async (tx) => place(tx, conversation, framing, { ...input, cards: await openCards(tx, conversation.id) }),
			context,
		);
		await cardsClosed(conversation.id);
		const submission = await submissionOf(conversation, admitted);
		watchAnswer(conversation, submission, quoteOf({ entry, content: text }, language), language, person);
		return "sent";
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
	 * left it queued, it starts one at once. The withdrawn follow-up gets no notice (`explainUnanswered`). "gone" when
	 * the message is no longer a queued follow-up: taken up or withdrawn meanwhile. Refused (LimitReached, addressed to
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
		const capped = await limitOn(conversation, (thread) => payerOf(entry, threadOwner(thread)));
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

	return {
		sendMessage,
		sendDecision,
		withheld,
		keptFromModel,
		limitOn,
		answer,
		steer,
		recapTurn,
		...watch,
	};
}
