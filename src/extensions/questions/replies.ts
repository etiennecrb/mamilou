// What a person answers on the card of a question that waits (`ask.ts`): one answer per card, given in one commit with
// the line of the transcript that says it, whatever the taps and wherever the app stops. And a message written back
// instead, which closes the card in the commit that sends it.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type Conversation, type ConversationId, type Harness, LiveDoc, type Tx } from "@earendil-works/pi-durable";
import { plain } from "../../shared/stored.ts";
import { closedCalls, closing, type JoinsTurn, openCalls, WROTE } from "../../shared/waiting-calls.ts";
import {
	type AnswerData,
	Asking,
	answersOf,
	answerText,
	type Question,
	REPLIED,
	Replied,
	type Reply,
	WROTE_APART,
	WROTE_BACK,
} from "./ask.ts";

const context = BACKGROUND_CONTEXT;

/** What the questions need of the app. */
export type QuestionsNeeds = {
	/**
	 * Whether a limit keeps `person`'s answer to call `call` from the model: the card then stays open, and the app says
	 * why. Asked before anything is written.
	 */
	withheld: (conversation: Conversation, person: string, call: string) => Promise<boolean>;
	/** What the model reads of `person`'s answer `text`, given now, beside its words: when, and whose it is. */
	framed: (conversation: Conversation, person: string, text: string) => Promise<string>;
	/** Told once `person` answered a card of `conversation`, whose turn goes on. */
	answered: (conversation: Conversation, person: string) => void;
	/** Which messages a conversation's turn under way reads: one that waits keeps a question from being asked. */
	joinsTurn: JoinsTurn;
};

/** The answers to the questions of `harness`, whose clock is `now`. */
export function questionReplies({
	harness,
	now,
	withheld,
	framed,
	answered,
}: Omit<QuestionsNeeds, "joinsTurn"> & { harness: Harness; now: () => number }) {
	/** What conversation `id` keeps of its questions, and its run. */
	async function kept(id: ConversationId) {
		const [asking, live] = await Promise.all([
			harness.snapshot(Asking, id, context),
			harness.snapshot(LiveDoc, id, context),
		]);
		return { calls: asking?.calls ?? {}, live };
	}

	return {
		/** The questions conversation `id` waits on, first asked first. */
		async waiting(id: ConversationId): Promise<Question[]> {
			const { calls, live } = await kept(id);
			return [...openCalls(calls, live).values()].flatMap(({ questions }) => plain(questions));
		},

		/**
		 * Answer the card of call `call` in `conversation`, as `person`, with what they picked and typed. Only an open card
		 * takes an answer, once: a second one changes nothing, one that comes too late is `closed`, and one that answers
		 * none of the questions is `empty`.
		 */
		async answer(
			conversation: Conversation,
			call: string,
			reply: Reply,
			person: string,
		): Promise<"sent" | "closed" | "empty"> {
			const { id } = conversation;
			const { calls, live } = await kept(id);
			const record = Object.hasOwn(calls, call) ? calls[call] : undefined;
			if (record === undefined || record.answer === WROTE) {
				return "closed";
			}
			if (record.answer !== undefined) {
				return "sent";
			}
			if (!openCalls(calls, live).has(call)) {
				return "closed";
			}
			const answers = answersOf(record.questions, reply);
			if (answers === undefined) {
				return "empty";
			}
			// Nothing is said while a limit keeps the answer from the model: the card waits for it to be raised.
			if (await withheld(conversation, person, call)) {
				return "sent";
			}
			const line: AnswerData = { call, answers, by: person, at: now() };
			const given = { text: await framed(conversation, person, answerText(answers)), by: person };
			const outcome = await harness.commit(async (tx) => {
				const doc = await tx.doc(Asking, id);
				const asked = doc.calls?.[call];
				if (asked === undefined || asked.task !== record.task || asked.answer === WROTE) {
					return "closed";
				}
				// The signal reads the call before the commit's first write, and says whether this answer is the one that counts.
				const sent = await tx.signal(record.task, Replied, call, given);
				if (sent !== "delivered") {
					return sent === "duplicate" ? "sent" : "closed";
				}
				asked.answer = "given";
				await tx.appendEntry(id, { kind: REPLIED, data: line });
				return "delivered";
			}, context);
			if (outcome === "delivered") {
				answered(conversation, person);
				return "sent";
			}
			return outcome;
		},

		/** Inside `tx`, the questions open in conversation `id`, for a message written back to close them (`closing`). */
		closing: async (tx: Tx, id: ConversationId) => closing(tx, id, await tx.doc(Asking, id)),

		/** End the calls of conversation `id` whose cards a message closed (`closing`), which were not told yet. */
		async wake(id: ConversationId): Promise<void> {
			const { calls, live } = await kept(id);
			const closed = closedCalls(calls, live);
			if (closed.length > 0) {
				await harness.commit(
					(tx) =>
						Promise.all(
							closed.map(([call, { task, apart }]) =>
								tx.signal(task, Replied, call, { text: apart === undefined ? WROTE_BACK : WROTE_APART, by: "" }),
							),
						),
					context,
				);
			}
		},
	};
}
