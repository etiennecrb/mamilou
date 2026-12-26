// What the family's limits keep from the model (#51): a person's next input once this month's cap is reached, the
// family's or their own, the owner's included. The input stays in the transcript, as the entry it would have been
// placed as but without a model message, so the model never reads it, and a notice under it says why
// (`NoticeData.limit`, which the page words in the reader's language). Nothing is sent: no run, no title.
//
// An input is judged where it would start a run. Sent to an idle conversation, in the commit that would admit it
// (`messaging.ts`), after the responses stored so far are counted. Sent to a busy one, it is queued and judged when
// that run ends, so its entry and its notice come after the run's, never between its steps: by an `onYield` hook that
// sees the answer's cost before it is stored, and withdraws it before the final boundary places it; by an `afterTools`
// hook when the round ends the run (a card, `nothing_to_report`); and, left queued by a run that failed, before the
// next input would place it (`withdrawLeftovers`). A capped writer's queued message is not steered into a run, and its
// Send now says why; a steer already in one goes with it: a cap never stops a run under way.
//
// A conversation's ceiling is judged the same way, against what the conversation spent, and is the one limit that stops
// a run: once a round's responses reach it, an `afterTools` hook ends the run before another request, with a notice.

import type { Context } from "@earendil-works/chord/context";
import {
	type AfterToolsDecision,
	type Conversation,
	type ConversationId,
	defineExtension,
	defineTask,
	type EntryDraft,
	type EntryId,
	type EntryRecord,
	type Extension,
	GenerationTask,
	type HookApi,
	hook,
	hookTask,
	InboxDoc,
	type InboxItem,
	type InputEntry,
	LiveDoc,
	type SubmissionId,
	type Tx,
	UsageDoc,
} from "@earendil-works/pi-durable";
import { t } from "../../i18n.ts";
import { entriesOf } from "../../shared/scan.ts";
import { isMessageEntry } from "../conversations/message-model.ts";
import { callStates, firstMessage, isCard, NOTICE, type NoticeData, noticeKey } from "../conversations/steps.ts";
import { Thread, type ThreadState, threadOwner, threadState } from "../conversations/threads.ts";
import { byOf } from "../conversations/transcript.ts";
import { LIBRARY_REQUEST_TOOL } from "../library/library.ts";
import { NOTHING_TO_REPORT_TOOL, ROUTINE_MESSAGE, type RoutineMessageData } from "../routines/routines.ts";
import { type Limit, type Limits, limitReached, limitsOf, UsageLimits } from "./usage-limits.ts";
import { ConversationSpend, type MonthTotals, monthOf, pendingCost, plus, UsageMonth } from "./usage-model.ts";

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
 * Limit `limit`'s notice, `owner` when it is addressed to the owner, `stopped` when it stopped a run: its English
 * words, which anything may read.
 */
export function limitNotice(limit: Limit, owner: boolean, stopped = false): NoticeData {
	return {
		text: t("en", noticeKey(limit, owner, stopped)),
		limit,
		...(owner ? { owner: true as const } : {}),
		...(stopped ? { stopped: true as const } : {}),
	};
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
 * Inside a commit, withdraw the inputs queued in conversation `id` that `judge` keeps from the model: each is written
 * as `withheldEntry`, its submission placed there and settled `unanswered` with its limit, and the notice under it; the
 * others stay queued.
 */
async function withdrawQueued(
	tx: Tx,
	id: ConversationId,
	judge: (item: Extract<InboxItem, { content: unknown }>) => { limit: Limit; owner: boolean } | undefined,
	at: number,
): Promise<void> {
	const inbox = await tx.doc(InboxDoc, id);
	for (let index = 0; index < inbox.items.length; ) {
		const item = inbox.items[index];
		const kept = item === undefined || item.mode === "write" ? undefined : judge(item);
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
export async function withdrawLeftovers(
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
	const judged = new Map<SubmissionId, { limit: Limit; owner: boolean }>();
	for (const item of (await tx.doc(InboxDoc, id)).items) {
		const payer = item.mode === "write" ? null : payerOf(item.entry, thread);
		const limit = payer === null ? undefined : await refusal(payer);
		if (limit !== undefined) {
			judged.set(item.id, { limit, owner: payer === owner });
		}
	}
	await withdrawQueued(tx, id, (item) => judged.get(item.id), at);
}

/**
 * The limit whose notice follows entry `from` in conversation `conversation`, before the next message: what stopped the
 * run that answered there (`CeilingStop`), or kept the input written there from the model; `undefined` for none.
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

/**
 * Who pays the run input `entry` starts in a conversation of thread `thread`, as the ledger says (`charging.ts`): a
 * routine's owner, or the family (`undefined`) for a family routine's, whoever pressed "Run now"; any other
 * input's writer, or the thread's owner.
 */
export function payerOf(entry: { kind: string; data?: unknown } | undefined, thread: ThreadState): string | undefined {
	if (entry?.kind === ROUTINE_MESSAGE) {
		return (entry.data as RoutineMessageData).family ? undefined : threadOwner(thread);
	}
	return byOf(entry) ?? threadOwner(thread);
}

/** Queued inputs an answer keeps from the model: each submission, its limit, and whether its writer is the owner. */
type Withheld = { items: { id: SubmissionId; limit: Limit; owner: boolean }[] };

/** The limits' extension, with what it needs of the app: the owner's address and the family's time zone. */
export function limitsExtension(deps: { owner: string; timeZone: string }): Extension {
	const { owner } = deps;

	/**
	 * What conversation `api.conversationId` spent, as a hook reads it: with what it stored and has not counted yet and
	 * `extra`, a response not stored yet (`pending`, both); and the limits.
	 */
	async function spending(
		api: HookApi,
		extra: number,
		context: Context,
	): Promise<{ limits: Limits; spent: number; pending: number }> {
		const id = api.conversationId;
		const limits = limitsOf(await api.snapshot(UsageLimits, context));
		const spend = await api.snapshot(ConversationSpend, id, context);
		const pending = pendingCost(await api.snapshot(UsageDoc, id, context), spend?.counted) + extra;
		return { limits, spent: (spend?.spent ?? 0) + pending, pending };
	}

	/** As `spending`, with this month's totals, the pending cost its run's payer's. */
	async function standing(
		api: HookApi,
		extra: number,
		context: Context,
	): Promise<{ totals: MonthTotals; limits: Limits; spent: number }> {
		const { limits, spent, pending } = await spending(api, extra, context);
		const totals =
			(await api.snapshot(UsageMonth, monthOf(api.now(), deps.timeZone), context)) ??
			UsageMonth.definition.initial(null);
		return { totals: plus(totals, pending, await payerNow(api, context)), limits, spent };
	}

	/** Who pays the run under way in the call's conversation (`charging.ts`): the family for a family task's. */
	async function payerNow(api: HookApi, context: Context): Promise<string | undefined> {
		const id = api.conversationId;
		const thread = await threadState(api, id, context);
		const first = (await api.snapshot(LiveDoc, id, context))?.run?.first;
		return payerOf(first === undefined ? undefined : await api.entry(first, context), thread);
	}

	/**
	 * The inputs queued in conversation `api.conversationId` that would start a run its payer may not, once the run under
	 * way ends: each judged against its payer's caps and the conversation's ceiling, `extra` a response not stored yet.
	 */
	async function judgeQueued(api: HookApi, extra: number, context: Context): Promise<Withheld["items"]> {
		const inbox = await api.snapshot(InboxDoc, api.conversationId, context);
		const queued = (inbox?.items ?? []).filter((item) => item.mode !== "write");
		if (queued.length === 0) {
			return [];
		}
		const { totals, limits, spent } = await standing(api, extra, context);
		const thread = await threadState(api, api.conversationId, context);
		return queued.flatMap((item) => {
			const by = payerOf(item.entry, thread);
			const limit = limitReached(totals, limits, by, spent);
			return limit === undefined ? [] : [{ id: item.id, limit, owner: by === owner }];
		});
	}

	/**
	 * Whether the round of `assistant`'s calls, whose results are `results`, ends the run: every call shows a card or is
	 * `nothing_to_report`, as the tools that end a turn do (`cardResult`). A call that failed ends nothing, nor a request
	 * for library files the conversation may read already, whose result has no card's details.
	 */
	async function endsRun(
		assistant: EntryId,
		results: readonly EntryId[],
		api: HookApi,
		context: Context,
	): Promise<boolean> {
		const entries = (await Promise.all([assistant, ...results].map((id) => api.entry(id, context)))).filter(
			(entry) => entry !== undefined,
		);
		const calls = callStates(entries);
		const details = new Map<string, unknown>();
		for (const entry of entries) {
			const result = firstMessage(entry, "toolResult");
			if (result !== undefined) {
				details.set(result.toolCallId, result.details);
			}
		}
		const parts = (entries[0] === undefined ? undefined : firstMessage(entries[0], "assistant"))?.content ?? [];
		const round = parts.filter((part) => part.type === "toolCall");
		const ends = (part: (typeof round)[number]) => {
			const { id, name } = part;
			if (name === NOTHING_TO_REPORT_TOOL) {
				return !calls.failed.has(id);
			}
			const granted = name === LIBRARY_REQUEST_TOOL && !calls.held.has(id) && details.get(id) === undefined;
			return !granted && isCard(part, calls);
		};
		return round.length > 0 && round.every(ends);
	}

	/** Withdraws the queued inputs its hook judged, those still queued, once the run ends. */
	const Withhold = defineTask<Withheld, { phase: "withdraw" }, null>({
		name: "usage.blocked-messages",
		version: 1,
		initial: () => ({ phase: "withdraw" }),
		phases: {
			withdraw: (task, runtime, context) =>
				runtime.commit(async (tx) => {
					const judged = new Map(task.input.items.map((item) => [item.id, item]));
					await withdrawQueued(tx, runtime.conversationId, (item) => judged.get(item.id), runtime.now());
					return { status: "terminal", outcome: { status: "completed", result: null } };
				}, context),
		},
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});

	/**
	 * Stops a run at its conversation's ceiling, after the round its hook judged: the notice says why, `owner` when its
	 * payer is the owner, and the inputs queued behind it are withdrawn, since none could start a run there.
	 */
	const CeilingStop = defineTask<{ owner: boolean }, { phase: "stop" }, AfterToolsDecision>({
		name: "usage.ceiling-stop",
		version: 1,
		initial: () => ({ phase: "stop" }),
		phases: {
			stop: (task, runtime, context) =>
				runtime.commit(async (tx) => {
					const id = runtime.conversationId;
					await tx.appendEntry(id, { kind: NOTICE, data: limitNotice("ceiling", task.input.owner, true) });
					const thread = await tx.doc(Thread, id);
					const judge = (item: Extract<InboxItem, { content: unknown }>) => ({
						limit: "ceiling" as const,
						owner: payerOf(item.entry, thread) === owner,
					});
					await withdrawQueued(tx, id, judge, runtime.now());
					return { status: "terminal", outcome: { status: "completed", result: { terminate: true } } };
				}, context),
		},
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});

	return defineExtension({
		name: "usage",
		tasks: [Withhold, CeilingStop],
		hooks: [
			hook(GenerationTask, {
				// A run answers: the inputs queued behind it would start the next run in the commit that stores the answer,
				// with no app code between. Each is judged now, against its payer's caps, the answer's cost counted.
				onYield: async (answer, api, context) => {
					const items = await judgeQueued(api, answer.usage.cost.total, context);
					return items.length === 0 ? undefined : { kind: "tasks", tasks: [hookTask(Withhold, { items })] };
				},
				// A round is done and its responses stored: the run stops here, before another request, once its conversation
				// spent its ceiling, whoever pays. A cap does not stop it. A round that ends the run on its own (a card) would
				// place the queued inputs in the commit that ends it, as an answer does: each is judged now.
				afterTools: async (assistant, results, api, context) => {
					const { limits, spent } = await spending(api, 0, context);
					if (spent >= limits.ceiling) {
						return { tasks: [hookTask(CeilingStop, { owner: (await payerNow(api, context)) === owner })] };
					}
					const items = await judgeQueued(api, 0, context);
					if (items.length === 0 || !(await endsRun(assistant, results, api, context))) {
						return undefined;
					}
					return { tasks: [hookTask(Withhold, { items })] };
				},
			}),
		],
	}) as Extension;
}
