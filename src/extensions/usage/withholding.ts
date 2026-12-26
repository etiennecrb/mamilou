// What a limit of the family's (`usage-limits.ts`) keeps from the model before an input goes to a conversation: a
// card's decision, a routine's run, a message moved up, and what a failed run left queued. A message's own is judged in
// the commit that admits it (`messaging.ts`), and one queued behind a run when that run ends (`caps.ts`).

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	type Conversation,
	type ConversationId,
	type Harness,
	InboxDoc,
	type InputEntry,
	type Tx,
} from "@earendil-works/pi-durable";
import { NOTICE } from "../conversations/steps.ts";
import { Thread, type ThreadState } from "../conversations/threads.ts";
import { limitAfter, limitNotice, withdrawLeftovers, withholdIn } from "./caps.ts";
import type { Limit } from "./usage-limits.ts";

const context = BACKGROUND_CONTEXT;

/** What a withholding works with: the open Harness, and the family's limits. */
export type WithholdingDeps = {
	harness: Harness;
	/** The Harness clock. */
	now(): number;
	/**
	 * The family's limits (`usage-limits.ts`): inside a commit, what keeps a person's next input to a conversation (the
	 * family's without one) from the model, and what settles once every response stored so far is counted, to await
	 * before.
	 */
	limits: {
		refusalIn(tx: Tx, id: ConversationId, person: string | undefined): Promise<Limit | undefined>;
		recorded(): Promise<void>;
	};
	/** The owner's address: a limit's notice to them points to the usage page. */
	owner: string;
};

export function withholding({ harness, now, limits, owner }: WithholdingDeps) {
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

	return { judgeLeftovers, limitOn, withheld, keptFromModel };
}
