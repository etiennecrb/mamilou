// What the family's usage costs, as the app keeps it: every model request, in US dollars at its model's catalog price
// as pi-ai computes it (`usage.cost.total`), and every dictation and cloud voice request at its setting's price
// (`voice.ts`), kept by the family's day, totalled by the family's month, and counted for each conversation.
//
// The family's records name no conversation, so a conversation erased (`purgeDeleted`) leaves no number behind: its
// own `usage.conversation` goes with it, and its spend stays in the month. A person removed from the family leaves what
// they spent in each month and their requests in each day too, under no name, and whoever takes over what they shared
// pays what they paid (`foldSpend`, `foldLate`).

import { type ConversationId, defineDoc, defineDocFamily, type Tx, type UsageState } from "@earendil-works/pi-durable";
import { type Erasable, wholeOnErasure } from "../../shared/stored.ts";
import { localDay } from "../../shared/zone.ts";

/** The shares of the monthly budget at which the owner is alerted, once each per month. */
export const ALERT_LEVELS = [80, 100] as const;
export type AlertLevel = (typeof ALERT_LEVELS)[number];

/** The one-shot requests beside the transcript (`complete.ts`), by what they are for. */
export type OneShotKind = "title" | "recap" | "guard" | "labels" | "connector" | "description" | "summary";

/** The paid services beside the models (`voice.ts`): dictation's transcription and read aloud's cloud voice. */
export type ServiceKind = "transcription" | "speech";

/**
 * What a request was for: a conversation's turn (compaction included), a routine's, a one-shot request, or a
 * service's.
 */
export type RequestKind = "conversation" | "routine" | OneShotKind | ServiceKind;

/** A request's tokens and its cost in dollars. */
type Counts = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };

/**
 * One request: when it was recorded, who pays it (the family without `person`), what for, its model as
 * `provider/model` (`tool:<name>` for a tool that reported usage, `<service>:<model>` for a service's, with no
 * tokens), its tokens and its cost. No conversation: the conversation's own `usage.conversation` holds what it cost.
 * Someone who left the family since is no longer named: `left` says the request was a person's, not the family's own
 * (`foldLate`).
 */
export type UsageRecord = Counts & { at: number; person?: string; left?: true; kind: RequestKind; model: string };

/** The requests of one day of the family's time zone, by the day, `YYYY-MM-DD`, in the order they were recorded. */
export const UsageDay = defineDocFamily<{ requests: UsageRecord[] } & Erasable, null>({
	kind: "usage.day",
	version: 1,
	scope: "session",
	family: true,
	initial: () => ({ requests: [] }),
	checkpointWhen: wholeOnErasure(50),
});

/**
 * A month's totals, in dollars: the family's whole, the family's own requests (those nobody's input started), each
 * person's by address, each day's, the budget alerts already reached, with when, and those pushed to the owner since.
 */
export type MonthTotals = {
	total: number;
	family: number;
	people: Record<string, number>;
	/**
	 * What the people who left the family since had spent, all together (`foldSpend`): out of `people`, still in
	 * `total`. Absent until someone who spent that month leaves.
	 */
	left?: number;
	days: Record<string, number>;
	alerts: Partial<Record<`${AlertLevel}`, number>>;
	/** When each alert's push went: one reached and not pushed is pushed at the next start. Absent before #51. */
	pushed?: Partial<Record<`${AlertLevel}`, number>>;
} & Erasable;

/**
 * The totals of one month of the family's time zone, by the month, `YYYY-MM`. Small, since a cap check reads it whole
 * before each message.
 */
export const UsageMonth = defineDocFamily<MonthTotals, null>({
	kind: "usage.month",
	version: 1,
	scope: "session",
	family: true,
	initial: () => ({ total: 0, family: 0, people: {}, days: {}, alerts: {} }),
	checkpointWhen: wholeOnErasure(50),
});

/** Who pays a run: a person, by address, or the family without one; and whether it is a routine's run. */
export type Payer = { person?: string; routine?: true };

/** `pi.usage` as counted: each key's tokens and cost, copied exactly, never added up. */
type Counted = { models: Record<string, Counts>; tools: Record<string, Counts> };

/**
 * A conversation's own spend: what it cost in dollars, one-shot requests included; the `pi.usage` it has charged, which
 * is absent only on a conversation from before the deploy that has not been counted yet; and who paid its latest run.
 */
type SpendState = { spent: number; counted?: Counted; payer?: Payer };

/**
 * Each conversation's spend. A fork carries its source's (`current`); its own `pi.usage` starts empty, so it counts
 * from zero (`startSpend`). Erased with its conversation by `purgeDeleted`, like every conversation document.
 */
export const ConversationSpend = defineDoc<SpendState>({
	kind: "usage.conversation",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ spent: 0 }),
	// A few keys, changed at each response: stored whole every time, as Pi Durable's own `pi.usage` is.
	checkpointWhen: () => true,
});

/** A budget alert: the share of the budget the month's total reached, and the month. */
export type BudgetAlert = { level: AlertLevel; month: string };

/** The month of the family's time zone at instant `at`, `YYYY-MM`. */
export function monthOf(at: number, timeZone: string): string {
	return localDay(at, timeZone).slice(0, 7);
}

/** The month before `month` (`YYYY-MM`), as `monthOf` gives it. */
export function monthBefore(month: string): string {
	const [year, number] = month.split("-").map(Number) as [number, number];
	return number === 1 ? `${year - 1}-12` : `${year}-${String(number - 1).padStart(2, "0")}`;
}

/** What `person` spent in the month `totals` are of. */
export function spentBy(totals: Readonly<MonthTotals>, person: string): number {
	return totals.people[person] ?? 0;
}

/**
 * Month `totals` with `cost` more, paid by `person` (the family without one): what a response stored but not counted
 * yet adds, since a conversation's spend lags its response by one commit.
 */
export function plus(totals: Readonly<MonthTotals>, cost: number, person: string | undefined): MonthTotals {
	const people = { ...totals.people };
	if (person !== undefined) {
		people[person] = (people[person] ?? 0) + cost;
	}
	return {
		...totals,
		total: totals.total + cost,
		family: totals.family + (person === undefined ? cost : 0),
		people,
	};
}

/** What `usage`, a conversation's `pi.usage`, holds beyond what it `counted`, in dollars: nothing before the deploy. */
export function pendingCost(usage: Readonly<UsageState> | undefined, counted: Readonly<Counted> | undefined): number {
	if (usage === undefined || counted === undefined) {
		return 0;
	}
	// Copied, since `newUsage` moves what it counts up, and `counted` may be a commit's draft.
	const copy = (bucket: Counted["models"]) =>
		Object.fromEntries(Object.entries(bucket).map(([key, counts]) => [key, { ...counts }]));
	const moved: Counted = { models: copy(counted.models), tools: copy(counted.tools) };
	return newUsage(usage, moved).reduce((sum, { counts }) => sum + counts.cost, 0);
}

/**
 * In the commit that creates or forks conversation `id` (`HarnessOptions.conversationCreated`): its `pi.usage`, which a
 * fork's starts empty too, is counted from zero, and a fork keeps the spend its source carried.
 */
export async function startSpend(tx: Tx, id: ConversationId): Promise<void> {
	(await tx.doc(ConversationSpend, id)).counted = { models: {}, tools: {} };
}

/**
 * Inside the commit that makes conversation `to` a version of `from` without forking it (`copyOf` in
 * `fork-making.ts`): it carries what `from` cost, as a fork does.
 */
export async function carrySpend(tx: Tx, from: ConversationId, to: ConversationId): Promise<void> {
	const source = await tx.doc(ConversationSpend, from);
	const doc = await tx.doc(ConversationSpend, to);
	doc.spent = source.spent;
	if (source.payer !== undefined) {
		doc.payer = { ...source.payer };
	}
}

/** A usage's counts, as `Counted` keeps them. */
export function countsOf(
	usage: Readonly<Pick<Counts, "input" | "output" | "cacheRead" | "cacheWrite">> & { cost: { total: number } },
): Counts {
	return {
		input: usage.input,
		output: usage.output,
		cacheRead: usage.cacheRead,
		cacheWrite: usage.cacheWrite,
		cost: usage.cost.total,
	};
}

export const NONE: Counts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };

/** Whether `counts` holds a token or a cent: a request that reported nothing leaves nothing to record. */
export const anything = (counts: Counts) => Object.values(counts).some((value) => value !== 0);

/** A new request's counts, as `pi.usage` holds them beyond what was counted: one per key that grew. */
export type Usage = { model: string; counts: Counts };

/**
 * What `usage` holds beyond `counted`, by key, and `counted` moved up to it: each key that grew is copied whole, so a
 * key never drifts from `pi.usage`. A value older than what was counted, from a commit a start already caught up,
 * holds nothing new.
 */
export function newUsage(usage: Readonly<UsageState>, counted: Counted): Usage[] {
	const found: Usage[] = [];
	for (const bucket of ["models", "tools"] as const) {
		for (const [key, total] of Object.entries(usage[bucket])) {
			const now = countsOf(total);
			const was = (Object.hasOwn(counted[bucket], key) ? counted[bucket][key] : undefined) ?? NONE;
			if (!(Object.keys(now) as (keyof Counts)[]).some((name) => now[name] > was[name])) {
				continue;
			}
			counted[bucket][key] = now;
			const delta = Object.fromEntries(
				(Object.keys(now) as (keyof Counts)[]).map((name) => [name, Math.max(0, now[name] - was[name])]),
			) as Counts;
			found.push({ model: bucket === "models" ? key : `tool:${key}`, counts: delta });
		}
	}
	return found;
}

/** `pi.usage` as counted, copied: a conversation from before the deploy starts its count there. */
export function countedOf(usage: Readonly<UsageState>): Counted {
	const copy = (bucket: UsageState["models"]) =>
		Object.fromEntries(Object.entries(bucket).map(([key, total]) => [key, countsOf(total)]));
	return { models: copy(usage.models), tools: copy(usage.tools) };
}
