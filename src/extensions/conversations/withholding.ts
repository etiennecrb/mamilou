// What a limit of the family's keeps from the model, and how the transcript keeps it: as the entry it would have been
// placed as but without a model message, so the model never reads it, and a notice under it says why
// (`NoticeData.limit`, which the page words in the reader's language).
//
// Which limit is reached is asked (`WithholdingDeps`). This asks before an input goes to a conversation: a card's
// decision, a routine's run, a message moved up, and what a failed run left queued. A message's own is judged in the
// commit that admits it (`messaging.ts`), and one queued behind a run when that run ends, by whoever watches the runs,
// who has it withdrawn (`withdrawQueued`).

import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
	type Conversation,
	type ConversationId,
	type EntryDraft,
	type EntryId,
	type EntryRecord,
	type Harness,
	InboxDoc,
	type InputEntry,
	LiveDoc,
	type SubmissionId,
	type Tx,
} from "@earendil-works/pi-durable";
import { entriesOf } from "../../shared/scan.ts";
import { isMessageEntry } from "./message-model.ts";
import { type Limit, limitNotice, NOTICE, type NoticeData } from "./steps.ts";
import { payerOf, Thread, type ThreadState, threadOwner } from "./threads.ts";

const context = BACKGROUND_CONTEXT;

const LIMITS: ReadonlySet<string> = new Set<Limit>(["family", "person", "ceiling"]);

/**
 * What a person pressed, refused while limit `limit` keeps an input from the model: Ask again (`retry`), which would
 * make a version whose message it keeps, or a queued message's Send now (`steer`), which stays queued for the run's end
 * to judge. The page says so in their words (`refusalKey`), `owner` when they are the owner, who can raise it.
 */
export class LimitReached extends Error {
	constructor(
		readonly limit: Limit,
		readonly owner: boolean,
		readonly action: "retry" | "steer",
	) {
		super(`${action} refused: the ${limit} limit is reached`);
	}
}

/** Whether a submission's `unanswered` reason is a limit's: its notice is already in the transcript. */
export function isLimit(reason: string): reason is Limit {
	return LIMITS.has(reason);
}

/**
 * Input `entry` as a limit keeps it in the transcript: its kind and data, with when (`withheld`), since it has no model
 * message to say so, and no model message, so the model never reads it.
 */
function withheldEntry(entry: Readonly<InputEntry>, at: number): EntryDraft {
	const data = entry.data;
	const own = typeof data === "object" && data !== null && !Array.isArray(data) ? data : {};
	return { kind: entry.kind, data: { ...own, withheld: at } };
}

/** When a limit kept entry `entry` from the model (`withheldEntry`); `undefined` for any other. */
export function withheldAt(entry: Pick<EntryRecord, "data">): number | undefined {
	const at = (entry.data as { withheld?: unknown } | undefined)?.withheld;
	return typeof at === "number" ? at : undefined;
}

/**
 * Inside the commit that would admit it, keep input `entry` from conversation `conversation`'s model, as limit `limit`
 * says: it is written as `withheldEntry`, with its request ID, so a retried POST finds it, and the notice under it.
 */
export async function withholdIn(
	tx: Tx,
	conversation: Conversation,
	input: { requestId: string; entry: InputEntry },
	limit: Limit,
	owner: boolean,
	at: number,
): Promise<void> {
	// A write of only a kind and data is placed at once, even while a run goes on, and never starts one.
	await conversation.admit(tx, { type: "write", requestId: input.requestId, entry: withheldEntry(input.entry, at) });
	await tx.appendEntry(conversation.id, { kind: NOTICE, data: limitNotice(limit, owner) });
}

/**
 * Inside a commit, write in conversation `id` that its run stops there, its ceiling reached; `owner` when who pays the
 * run is the owner.
 */
export async function noteCeiling(tx: Tx, id: ConversationId, owner: boolean): Promise<void> {
	await tx.appendEntry(id, { kind: NOTICE, data: limitNotice("ceiling", owner, true) });
}

/** What keeps an input from the model: the limit, and whether its payer is the owner, who can raise it. */
type Kept = { limit: Limit; owner: boolean };

/**
 * Inside a commit, withdraw the inputs queued in conversation `id` that `judge` keeps from the model: each is written
 * as `withheldEntry`, its submission placed there and settled `unanswered` with its limit, and the notice under it; the
 * others stay queued.
 */
export async function withdrawQueued(
	tx: Tx,
	id: ConversationId,
	judge: (id: SubmissionId, entry: InputEntry | undefined) => Kept | undefined,
	at: number,
): Promise<void> {
	const inbox = await tx.doc(InboxDoc, id);
	for (let index = 0; index < inbox.items.length; ) {
		const item = inbox.items[index];
		const kept = item === undefined || item.mode === "write" ? undefined : judge(item.id, item.entry);
		if (item === undefined || item.mode === "write" || kept === undefined) {
			index += 1;
			continue;
		}
		inbox.items.splice(index, 1);
		const entry = item.entry === undefined ? undefined : await tx.appendEntry(id, withheldEntry(item.entry, at));
		if (entry !== undefined) {
			tx.placeSubmission(item.id, entry.id);
		}
		tx.settleSubmission(item.id, { status: "unanswered", reason: kept.limit });
		await tx.appendEntry(id, { kind: NOTICE, data: limitNotice(kept.limit, kept.owner) });
	}
}

/**
 * Inside a commit, before an input is admitted to idle conversation `id`: withdraw the inputs a failed run left queued
 * (`afterFailedRun: "keep"`), which that input's run would place first, those `refusal` keeps from the model, by their
 * payer; `owner` is the owner's address, whose notice points to the usage page.
 */
async function withdrawLeftovers(
	tx: Tx,
	id: ConversationId,
	refusal: (payer: string | undefined) => Promise<Limit | undefined>,
	owner: string,
	at: number,
): Promise<void> {
	if ((await tx.doc(LiveDoc, id)).run !== undefined) {
		return;
	}
	const thread = await tx.doc(Thread, id);
	const judged = new Map<SubmissionId, Kept>();
	for (const item of (await tx.doc(InboxDoc, id)).items) {
		const payer = item.mode === "write" ? null : payerOf(item.entry, threadOwner(thread));
		const limit = payer === null ? undefined : await refusal(payer);
		if (limit !== undefined) {
			judged.set(item.id, { limit, owner: payer === owner });
		}
	}
	await withdrawQueued(tx, id, (item) => judged.get(item), at);
}

/**
 * The limit whose notice follows entry `from` in conversation `conversation`, before the next message: what stopped the
 * run that answered there, or kept the input written there from the model; `undefined` for none.
 */
export async function limitAfter(
	conversation: Conversation,
	from: EntryId,
	context: Context,
): Promise<Limit | undefined> {
	const after = { order: "ascending", minEntryId: (from + 1) as EntryId } as const;
	for await (const entry of entriesOf(conversation, after, context)) {
		if (entry.kind === NOTICE) {
			const limit = (entry.data as NoticeData | undefined)?.limit;
			if (limit !== undefined) {
				return limit;
			}
		} else if (isMessageEntry(entry)) {
			return undefined;
		}
	}
	return undefined;
}

/** What a withholding works with: the open Harness, and the family's limits. */
export type WithholdingDeps = {
	harness: Harness;
	/** The Harness clock. */
	now(): number;
	/**
	 * The family's limits: inside a commit, what keeps a person's next input to a conversation (the family's without
	 * one) from the model, and what settles once every response stored so far is counted, to await before.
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
