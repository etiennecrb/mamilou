// What the family's limits keep from the model (#51): a person's next input once this month's cap is reached, the
// family's or their own, the owner's included. The input stays in the transcript, out of the model's sight, with a
// notice under it that says why (`withdrawQueued` in `usage-needs.ts`). Nothing is sent: no run, no title.
//
// An input is judged where it would start a run. Sent to an idle conversation, in the commit that would admit it, after
// the responses stored so far are counted: whoever admits it asks (`refusalIn` in `usage.ts`). Sent to a busy one, it
// is queued and judged here when that run ends, so its entry and its notice come after the run's, never between its steps: by an `onYield` hook that
// sees the answer's cost before it is stored, and withdraws it before the final boundary places it; by an `afterTools`
// hook when the round ends the run (`endsRun`); and, left queued by a run that failed, before the next input would
// place it, by whoever admits that one. A capped writer's queued message is not steered into a run, and its
// Send now says why; a steer already in one goes with it: a cap never stops a run under way.
//
// A conversation's ceiling is judged the same way, against what the conversation spent, and is the one limit that stops
// a run: once a round's responses reach it, an `afterTools` hook ends the run before another request, with a notice.

import type { Context } from "@earendil-works/chord/context";
import {
	type AfterToolsDecision,
	defineExtension,
	defineTask,
	type EntryId,
	type Extension,
	GenerationTask,
	type HookApi,
	hook,
	hookTask,
	InboxDoc,
	LiveDoc,
	type SubmissionId,
	UsageDoc,
} from "@earendil-works/pi-durable";
import { type Limit, type Limits, limitReached, limitsOf, UsageLimits } from "./usage-limits.ts";
import { ConversationSpend, type MonthTotals, monthOf, pendingCost, plus, UsageMonth } from "./usage-model.ts";
import type { UsageNeeds } from "./usage-needs.ts";

/** A queued input, as the app says who has the run it starts. */
type InputData = Parameters<UsageNeeds["startedBy"]>[0];

/** Queued inputs an answer keeps from the model: each submission, its limit, and whether its writer is the owner. */
type Withheld = { items: { id: SubmissionId; limit: Limit; owner: boolean }[] };

/** What the limits need of the app. */
type LimitsNeeds = Pick<
	UsageNeeds,
	"owner" | "timeZone" | "startedBy" | "ownerOf" | "ownerNow" | "endsRun" | "withdrawQueued" | "noteCeiling"
>;

/** The limits' extension. */
export function limitsExtension(needs: LimitsNeeds): Extension {
	const { owner, ownerOf, ownerNow, startedBy, endsRun, withdrawQueued, noteCeiling } = needs;

	/** Who pays the run input `entry` starts in a conversation of `whose`: `undefined` for the family. */
	function payerOf(entry: InputData | undefined, whose: string): string | undefined {
		const started = entry === undefined ? undefined : startedBy(entry);
		if (started !== undefined && "routine" in started) {
			return started.routine === "family" ? undefined : whose;
		}
		return started?.person ?? whose;
	}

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
			(await api.snapshot(UsageMonth, monthOf(api.now(), needs.timeZone), context)) ??
			UsageMonth.definition.initial(null);
		return { totals: plus(totals, pending, await payerNow(api, context)), limits, spent };
	}

	/** Who pays the run under way in the call's conversation (`charging.ts`): the family for a family task's. */
	async function payerNow(api: HookApi, context: Context): Promise<string | undefined> {
		const id = api.conversationId;
		const whose = await ownerNow(api, id, context);
		const first = (await api.snapshot(LiveDoc, id, context))?.run?.first;
		return payerOf(first === undefined ? undefined : await api.entry(first, context), whose);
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
		const whose = await ownerNow(api, api.conversationId, context);
		return queued.flatMap((item) => {
			const by = payerOf(item.entry, whose);
			const limit = limitReached(totals, limits, by, spent);
			return limit === undefined ? [] : [{ id: item.id, limit, owner: by === owner }];
		});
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
					await withdrawQueued(tx, runtime.conversationId, (item) => judged.get(item), runtime.now());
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
					await noteCeiling(tx, id, task.input.owner);
					const whose = await ownerOf(tx, id);
					const judge = (_item: SubmissionId, entry: InputData | undefined) => ({
						limit: "ceiling" as const,
						owner: payerOf(entry, whose) === owner,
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
				// spent its ceiling, whoever pays. A cap does not stop it. A round that ends the run on its own would
				// place the queued inputs in the commit that ends it, as an answer does: each is judged now.
				afterTools: async (assistant, results, api, context) => {
					const { limits, spent } = await spending(api, 0, context);
					if (spent >= limits.ceiling) {
						return { tasks: [hookTask(CeilingStop, { owner: (await payerNow(api, context)) === owner })] };
					}
					const items = await judgeQueued(api, 0, context);
					if (items.length === 0) {
						return undefined;
					}
					const round = await Promise.all([assistant, ...results].map((entry: EntryId) => api.entry(entry, context)));
					const entries = round.filter((entry) => entry !== undefined);
					if (!(await endsRun(entries, api, api.conversationId, context))) {
						return undefined;
					}
					return { tasks: [hookTask(Withhold, { items })] };
				},
			}),
		],
	}) as Extension;
}
