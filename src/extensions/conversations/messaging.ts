// What a person's messages and decisions become: the input that goes to the model (`framing.ts`), unless a limit keeps
// it (`withholding.ts`); the first message's title; a card's answer, and a queued message moved up, or left by a run
// that failed. The app watches for each answer (`watchAnswer`).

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
import type { FileStore } from "../../shared/file-store.ts";
import type { Language } from "../../shared/language.ts";
import { goesOn } from "../../shared/run-steps.ts";
import { plain } from "../../shared/stored.ts";
import type { ConversationsNeeds } from "./conversations-needs.ts";
import { addUploads, BadFile, Files, type Upload } from "./files.ts";
import { type Framing, framing } from "./framing.ts";
import { inputOf, summaryOf } from "./message-kinds.ts";
import { MESSAGE, type MessageData, type ModelSwitch } from "./message-model.ts";
import { putBack } from "./moved-up.ts";
import { joinsTurn } from "./own-turn.ts";
import { storedTitle, Thread, type ThreadState, Title, threadOwner, versionsOf } from "./threads.ts";
import { generateTitle } from "./title.ts";
import { byOf, lastMessageAt, sentBefore } from "./transcript.ts";
import { LimitReached, withholdIn, withholding } from "./withholding.ts";

const context = BACKGROUND_CONTEXT;

/** How long a title request may take before the conversation keeps its first-message title. */
export const TITLE_TIMEOUT_MS = 20_000;

/** The request ID of the steer a queued follow-up is sent again as: one per follow-up, so a retried POST finds it. */
export const steerRequest = (id: SubmissionId) => `steer:${id}`;

/** A message from the composer: its text, and its files, by hash and the name each was picked under. */
export type OutgoingMessage = { text: string; files: readonly { sha: string; name: string }[] };

/** The cards a turn waits on, for an input written instead of an answer: how they close, and how it is then admitted. */
type ClosingCards = { close(): void; whenBusy: "steer" | "followUp" };

/** What the messenger works with: the open Harness and stored files, the model, and what the agent knows of a chat. */
type MessengerDeps = Pick<
	ConversationsNeeds,
	| "messages"
	| "owner"
	| "limits"
	| "changedNotes"
	| "people"
	| "keepInProject"
	| "chargeTitle"
	| "watchAnswer"
	| "syncConnectors"
	| "cards"
> & {
	harness: Harness;
	store: FileStore;
	/** The Harness clock. */
	now(): number;
	timeZone: string;
	/** Whether a sandbox runs the coding tools: a message's files then go in its workspace, and its project's library. */
	computer: boolean;
	/** The model titles are asked of. */
	models: Models;
	model: Model<Api>;
	/** Aborted when the app closes, so a title request in flight does not outlive it. */
	closing: AbortSignal;
	/** Logs what failed, but for what closing the app cut short: that is not a failure worth a line in the log. */
	logFailure: (what: string, error: unknown) => void;
	conversations: {
		threadOf(id: ConversationId): Promise<ThreadState>;
		/** What conversation `id` is called in the lists, in no language: `undefined` before its first message. */
		titleOf(id: ConversationId): Promise<string | undefined>;
		/** A stored file named for a message; BadFile when it is not stored. */
		describeUpload(named: { sha: string; name: string }): Promise<Upload>;
		/** Why the model conversation `id`'s next message goes out on could not read `file`, when it could not. */
		refusalOf(file: Upload, id: ConversationId): Promise<string | undefined>;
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
	const { harness, store, now, timeZone, computer, models, model, closing, limits, owner, logFailure } = deps;
	const { changedNotes, people, watchAnswer } = deps;
	const { quoteOf, payerOf } = deps.messages;
	const { threadOf, titleOf, describeUpload, refusalOf, switchModel } = deps.conversations;
	const { contentOf, framed, framedAnswer } = framing({
		store,
		now,
		timeZone,
		computer,
		threadOf,
		changedNotes,
		people,
	});
	const { judgeLeftovers, limitOn, withheld, keptFromModel } = withholding({
		harness,
		now,
		limits,
		owner,
		messages: deps.messages,
	});

	// Conversations whose title request is running, so two quick messages do not ask the model twice.
	const naming = new Set<ConversationId>();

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
			const title = await generateTitle(models, model, text, signal, deps.chargeTitle(conversation.id));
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

	/**
	 * Inside a commit, before its first table write, place input `requestId` in conversation `conversation`: what the
	 * model reads (`framing`), and the entry the transcript shows. With it, the changes it tells are recorded as told.
	 * The cards the turn under way waits on close (`cards`): that turn reads the input once their calls ended, or the
	 * input starts a run of its own after it (`openCards`). With no turn under way, it goes behind what a failed one left,
	 * whose first message then has a run of its own (`putBack`).
	 */
	async function place(
		tx: Tx,
		conversation: Conversation,
		{ content, saw }: Framing,
		{ cards, ...input }: { requestId: string; entry: InputEntry; cards?: ClosingCards },
	): Promise<SubmissionId> {
		await saw(tx);
		const sent = { type: "input", content, ...input } as const;
		if (cards === undefined) {
			await putBack(tx, conversation.id);
			return conversation.admit(tx, sent);
		}
		cards.close();
		return conversation.admit(tx, { ...sent, whenBusy: cards.whenBusy });
	}

	/**
	 * Inside a commit, before its first table write, the cards the turn under way in conversation `id` waits on, for
	 * input `entry`, written instead of an answer. The turn reads it (`steer`) when it is of the person that turn is for,
	 * and any other starts a run of its own next (`followUp`, `joinsTurn`). `undefined` when no card is open.
	 */
	async function openCards(
		tx: Tx,
		id: ConversationId,
		entry: InputEntry | undefined,
	): Promise<(ClosingCards & { rests: boolean }) | undefined> {
		const cards = await deps.cards.open(tx, id);
		if (cards === undefined) {
			return undefined;
		}
		const apart = !(await joinsTurn(tx, id, deps.messages))(entry);
		return { rests: cards.rests, close: () => cards.close(apart), whenBusy: apart ? "followUp" : "steer" };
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
							await deps.keepInProject(tx, conversation.id, added, { at: now(), person }, language);
						}
						return added;
					}, context);
		const text = summaryOf({ text: message.text, files });
		// The first message names the conversation, and the model writes that name once the message is admitted.
		const first = (await titleOf(conversation.id)) === undefined;
		await deps.syncConnectors(conversation.id);
		const earlier = (await lastMessageAt(conversation)) !== undefined;
		const framing = await framed(conversation, person, await contentOf(message.text, files), replaces);
		// Every message says who wrote it, for the transcript, shared now or later, and the notes changed meanwhile.
		const since = framing.changes;
		const data: MessageData = { text: message.text, files, by: person, ...(since.length === 0 ? {} : { since }) };
		// The limits count every response stored so far.
		await limits.recorded();
		await judgeLeftovers(conversation);
		// All of it in one commit, so that the message, the model it goes out on, what it says of both and what the
		// conversation keeps of it agree, or nothing is stored. A message a limit keeps from the model is stored in that
		// commit too, with its notice, and goes no further. Sent while a run goes on, it is queued, and judged when that
		// run ends (`withdrawQueued`): its entry and its notice written now would land between the run's steps.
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
			// A turn at rest on its cards, or held after its answer, is judged as one that ended: none of its steps goes on.
			const cards = await openCards(tx, conversation.id, { kind: MESSAGE, data });
			const idle = cards?.rests === true || !goesOn(await tx.doc(LiveDoc, conversation.id));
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
			return place(tx, conversation, framing, { requestId, entry, cards: closing });
		}, context);
		await deps.cards.closed(conversation.id);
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
	 * Send what the person did elsewhere, as in an app's screen, as their next message: `text` for the model, framed with
	 * what changed in the notes meanwhile; `entry`, what the transcript shows; `requestId`, what finds it again on a
	 * retry; `fromApp`, for a screen's message, which is never named as the person's in a shared conversation. Its answer
	 * is watched.
	 */
	async function sendDecision(
		conversation: Conversation,
		person: string,
		language: Language,
		decision: { requestId: string; text: string; entry: InputEntry; fromApp?: boolean },
	): Promise<"sent"> {
		await deps.syncConnectors(conversation.id);
		await judgeLeftovers(conversation);
		const framing = await framed(conversation, person, decision.text, undefined, decision.fromApp !== true);
		const { requestId, text, entry } = decision;
		const admitted = await harness.commit(
			async (tx) =>
				place(tx, conversation, framing, { requestId, entry, cards: await openCards(tx, conversation.id, entry) }),
			context,
		);
		await deps.cards.closed(conversation.id);
		const submission = await submissionOf(conversation, admitted);
		watchAnswer(conversation, submission, quoteOf({ entry, content: text }), language, person);
		return "sent";
	}

	/**
	 * Inside a commit, before its first table write, send the message at `index` of conversation `conversation`'s queue
	 * again, `next`: as a steer, which the run under way reads after its tool round, or as the first follow-up, which
	 * starts a run of its own, at once with none under way. The message withdrawn for it gets no notice
	 * (`explainUnanswered`).
	 */
	async function sendAgain(
		tx: Tx,
		conversation: Conversation,
		index: number,
		next: "steer" | "followUp",
	): Promise<SubmissionId | undefined> {
		const { items } = await tx.doc(InboxDoc, conversation.id);
		const [item] = plain(items.splice(index, 1));
		if (item === undefined || item.mode === "write") {
			return undefined;
		}
		const { entry, content } = inputOf(item);
		const again = { type: "input", content, requestId: steerRequest(item.id), ...(entry && { entry }) } as const;
		// Alone in the queue as it goes in: it is then the first of it, and with no run under way starts one alone. The
		// others wait for the end of that run, those moved up that the last one left unread included (`putBack`).
		await putBack(tx, conversation.id);
		const others = next === "steer" ? [] : plain(items.splice(0));
		const admitted = await conversation.admit(tx, { ...again, whenBusy: next });
		items.push(...others);
		tx.settleSubmission(item.id, { status: "unanswered", reason: "aborted" });
		return admitted;
	}

	/**
	 * Have a queued message read now rather than after the answer: in one commit, the follow-up leaves the queue and goes
	 * in again (`sendAgain`). One the turn under way may read (`joinsTurn`) is a steer, read at its next step; with no
	 * tool round left, it goes back in the queue once the turn answered, ahead of the others (`moved-up.ts`). Any other
	 * never enters that turn, which is another person's, or answered already: it is the first of the queue. With no run
	 * under way, where a failed one left it queued, it starts its own at once. In a turn that waits on cards, it is what
	 * its writer writes instead of an answer, whoever moved it up (`openCards`). "gone" when the message is no longer a
	 * queued follow-up: taken up or withdrawn meanwhile. Refused (LimitReached, addressed to `person`, who pressed) while
	 * a limit keeps its writer's from the model: it stays queued, for the run's end to judge (`withdrawQueued`).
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
			const running = goesOn(await tx.doc(LiveDoc, conversation.id));
			const reads = running && (await joinsTurn(tx, conversation.id, deps.messages))(entry);
			(await openCards(tx, conversation.id, entry))?.close();
			return sendAgain(tx, conversation, index, reads ? "steer" : "followUp");
		}, context);
		await deps.cards.closed(conversation.id);
		if (admitted === undefined) {
			return outcome();
		}
		const submission = await submissionOf(conversation, admitted);
		// The message's author hears of its answer, whoever moved it up.
		watchAnswer(conversation, submission, quoteOf({ entry, content }), language, byOf(entry) ?? person);
		return "steered";
	}

	/**
	 * Inside a commit, before its first table write, the first message that waited in conversation `id` for a run of its
	 * own, and that the run before it, which failed, left there: one that is not of the person that run was for, and who
	 * wrote it. `undefined` for none, and while a run goes on.
	 */
	async function leftApart(tx: Tx, id: ConversationId): Promise<{ id: SubmissionId; person: string } | undefined> {
		const { run, runFailure } = await tx.doc(LiveDoc, id);
		const { items } = await tx.doc(InboxDoc, id);
		if (run !== undefined || runFailure === undefined || items.length === 0) {
			return undefined;
		}
		const whose = threadOwner(await tx.doc(Thread, id));
		const failed = runFailure.first === undefined ? undefined : await tx.entry(runFailure.first);
		for (const item of items) {
			if (item.mode !== "write" && !deps.messages.joins(item.entry, failed, whose)) {
				return { id: item.id, person: byOf(item.entry) ?? whose };
			}
		}
		return undefined;
	}

	/**
	 * Start the run of the first message that waited in conversation `id` for another person's run to end, when that run
	 * failed: Pi Durable starts the next one after an answer, and leaves the queue as it is after a failure. What the
	 * person of the failed run wrote starts nothing by itself, since what failed may fail again: it goes after the next
	 * run there. A message a limit keeps from the model goes no further (`judgeLeftovers`). `languageOf` says which
	 * language `person` sent a message in. Nothing to do, however often it is asked, once a run goes on.
	 */
	async function startApart(
		id: ConversationId,
		languageOf: (submission: SubmissionId, person: string) => Promise<Language>,
	): Promise<void> {
		const left = () => harness.commit((tx) => leftApart(tx, id), context);
		const conversation = await harness.conversation(id, context);
		if (conversation === undefined || (await left()) === undefined) {
			return;
		}
		await judgeLeftovers(conversation);
		const next = await left();
		if (next === undefined) {
			return;
		}
		const language = await languageOf(next.id, next.person);
		const sent = await harness.commit(async (tx) => {
			// Sent meanwhile, by someone's tap or behind the next message.
			if ((await leftApart(tx, id))?.id !== next.id) {
				return undefined;
			}
			const { items } = await tx.doc(InboxDoc, id);
			const index = items.findIndex((item) => item.id === next.id);
			const item = plain(items[index]);
			if (item === undefined || item.mode === "write") {
				return undefined;
			}
			return { text: quoteOf(inputOf(item)), admitted: await sendAgain(tx, conversation, index, "followUp") };
		}, context);
		if (sent?.admitted !== undefined) {
			const submission = await submissionOf(conversation, sent.admitted);
			watchAnswer(conversation, submission, sent.text, language, next.person);
		}
	}

	return {
		sendMessage,
		sendDecision,
		withheld,
		keptFromModel,
		limitOn,
		framedAnswer,
		steer,
		startApart,
	};
}
