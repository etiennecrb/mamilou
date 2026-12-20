// What the family's usage costs: every model request, in US dollars at its model's catalog price as pi-ai computes it
// (`usage.cost.total`), and every dictation and cloud voice request at its setting's price (`voice.ts`), kept by the
// family's day, totalled by the family's month, and counted for each conversation.
//
// A conversation's turns, its compactions and scheduled runs are recorded from Pi Durable's own `pi.usage`, which adds
// every response's usage in the commit that stores it: a watch on the commits charges what `pi.usage` holds beyond
// what the conversation's `app.spend` counted, in a commit of its own, so a request is counted once; a start charges
// what a crash left uncounted the same way. Counting starts at the deploy: a conversation from before it takes its
// `pi.usage` as counted without charging it. The one-shot requests beside the transcript (`complete.ts`) are charged
// as they answer, to their conversation when they have one, to the family otherwise.
//
// Who pays a run is the person whose input started it, its `by` (`transcript.ts`), in a shared conversation too, and a
// steer that joins the run changes nothing; a scheduled run's is its task's owner, or the family for a family task.
// The family's records name no conversation, so a conversation erased (`purgeDeleted`) leaves no number behind: its
// own `app.spend` goes with it, and its spend stays in the month. A person removed from the family leaves what they
// spent in each month too, under no name, and whoever takes over what they shared pays what they paid (`foldSpend`).
//
// This module reads no configuration (the family's time zone and the conversations' owners come from the agent), so
// the interface may import its types.

import type { Context } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
	type ConversationId,
	type Cursor,
	defineDoc,
	defineDocFamily,
	type EntryId,
	type Harness,
	LiveDoc,
	type LiveState,
	type Storage,
	type Tx,
	UsageDoc,
	type UsageState,
} from "@earendil-works/pi-durable";
import type { Charge } from "./complete.ts";
import { nameOf, People, type PeopleData } from "./people.ts";
import { SCHEDULED, type ScheduledData } from "./schedules.ts";
import { localDay } from "./zone.ts";

/** What a conversation may cost before a line above its composer says so, in dollars, until the owner sets another. */
export const WARN_AT = 2;
/** What a conversation may cost before its run stops, in dollars, until the owner sets another. */
export const CEILING = 10;

/** The shares of the monthly budget at which the owner is alerted, once each per month. */
const ALERT_LEVELS = [80, 100] as const;
export type AlertLevel = (typeof ALERT_LEVELS)[number];

/** The one-shot requests beside the transcript (`complete.ts`), by what they are for. */
export type OneShotKind = "title" | "recap" | "guard" | "labels" | "connector" | "description" | "summary";

/**
 * What keeps the next input from the model (`caps.ts`): the family's monthly cap, its payer's own, or its
 * conversation's ceiling.
 */
export type Limit = "family" | "person" | "ceiling";

/** The paid services beside the models (`voice.ts`): dictation's transcription and read aloud's cloud voice. */
export type ServiceKind = "transcription" | "speech";

/**
 * What a request was for: a conversation's turn (compaction included), a scheduled run's, a one-shot request, or a
 * service's.
 */
type RequestKind = "conversation" | "scheduled" | OneShotKind | ServiceKind;

/** A request's tokens and its cost in dollars. */
type Counts = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };

/**
 * One request: when it was recorded, who pays it (the family without `person`), what for, its model as
 * `provider/model` (`tool:<name>` for a tool that reported usage, `<service>:<model>` for a service's, with no
 * tokens), its tokens and its cost. No conversation: the conversation's own `app.spend` holds what it cost.
 */
type UsageRecord = Counts & { at: number; person?: string; kind: RequestKind; model: string };

/** The requests of one day of the family's time zone, by the day, `YYYY-MM-DD`, in the order they were recorded. */
export const UsageDay = defineDocFamily<{ requests: UsageRecord[] }, null>({
	kind: "app.usage-day",
	version: 1,
	scope: "session",
	family: true,
	initial: () => ({ requests: [] }),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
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
};

/**
 * The totals of one month of the family's time zone, by the month, `YYYY-MM`. Small, since a cap check reads it whole
 * before each message.
 */
export const UsageMonth = defineDocFamily<MonthTotals, null>({
	kind: "app.usage-month",
	version: 1,
	scope: "session",
	family: true,
	initial: () => ({ total: 0, family: 0, people: {}, days: {}, alerts: {} }),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

/** Who pays a run: a person, by address, or the family without one; and whether it is a scheduled run. */
type Payer = { person?: string; scheduled?: true };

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
	kind: "app.spend",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ spent: 0 }),
	// A few keys, changed at each response: stored whole every time, as Pi Durable's own `pi.usage` is.
	checkpointWhen: () => true,
});

/** The owner's limits as stored: only what they set. */
type LimitsData = {
	warnAt?: number;
	ceiling?: number;
	budget?: number;
	familyCap?: number;
	personCaps: Record<string, number>;
};

/** The owner's limits, set on the usage page. */
export const UsageLimits = defineDoc<LimitsData>({
	kind: "app.usage-limits",
	version: 1,
	scope: "session",
	initial: () => ({ personCaps: {} }),
	checkpointWhen: () => true,
});

/**
 * The owner's limits, in dollars, with the defaults applied: a conversation's warning line and its ceiling; the monthly
 * budget, whose 80% and 100% alert the owner; the family's monthly cap, which counts every request; and each person's
 * monthly cap, by address. The budget and the caps are off until the owner sets them.
 */
export type Limits = {
	warnAt: number;
	ceiling: number;
	budget?: number;
	familyCap?: number;
	personCaps: Record<string, number>;
};

/**
 * A change to the limits: a number sets one, `null` clears it (`warnAt` and `ceiling` back to their defaults), a key
 * left out stays. `personCaps` changes only the people it names.
 */
export type LimitsChange = {
	warnAt?: number | null;
	ceiling?: number | null;
	budget?: number | null;
	familyCap?: number | null;
	personCaps?: Record<string, number | null>;
};

/** The limits a change sets: the warning, the ceiling, the budget, the family's cap, or a person's cap. */
export type LimitName = "warnAt" | "ceiling" | "budget" | "familyCap" | "personCap";

/**
 * A limit refused: not a finite number, negative, or zero for the warning or the ceiling, or a person's cap without
 * their address. `limit` says which, and `person` whose cap, for the page to say so in its own words.
 */
export class LimitsError extends Error {
	constructor(
		readonly limit: LimitName,
		message: string,
		readonly person?: string,
	) {
		super(message);
	}
}

/** A budget alert: the share of the budget the month's total reached, and the month. */
export type BudgetAlert = { level: AlertLevel; month: string };

/** A person's spend in a month as the owner's page lists them: their name, and their cap when they have one. */
export type PersonSpend = { email: string; name: string; spent: number; cap?: number };

/**
 * A month as the owner's page shows it: its total, the family's own requests, each person who spent, most first, what
 * the people who left since had spent, each day that has records, the budget alerts sent, and the limits as they are
 * now.
 */
export type UsageReport = {
	month: string;
	/** Today in the family's time zone, `YYYY-MM-DD`, by the agent's clock: where the page's year of days ends. */
	today: string;
	total: number;
	family: number;
	people: PersonSpend[];
	/** With `family` and `people`, it adds up to `total`. Absent while nobody who spent that month left. */
	left?: number;
	days: { day: string; spent: number }[];
	alerts: { level: AlertLevel; at: number }[];
	limits: Limits;
};

/** What a conversation cost, with the limits it is held to: the line above its composer and the ceiling. */
export type ConversationCost = { spent: number; warnAt: number; ceiling: number };

/** The month of the family's time zone at instant `at`, `YYYY-MM`. */
export function monthOf(at: number, timeZone: string): string {
	return localDay(at, timeZone).slice(0, 7);
}

/** The month before `month` (`YYYY-MM`), as `monthOf` gives it. */
function monthBefore(month: string): string {
	const [year, number] = month.split("-").map(Number) as [number, number];
	return number === 1 ? `${year - 1}-12` : `${year}-${String(number - 1).padStart(2, "0")}`;
}

/** The limits as stored, with the defaults applied. */
export function limitsOf(data: Readonly<LimitsData> | undefined): Limits {
	const limits: Limits = {
		warnAt: data?.warnAt ?? WARN_AT,
		ceiling: data?.ceiling ?? CEILING,
		personCaps: { ...data?.personCaps },
	};
	if (data?.budget !== undefined) {
		limits.budget = data.budget;
	}
	if (data?.familyCap !== undefined) {
		limits.familyCap = data.familyCap;
	}
	return limits;
}

/** Month `month`'s totals, inside a commit, for a cap check. */
export async function monthTotalsIn(tx: Tx, month: string): Promise<Readonly<MonthTotals>> {
	return tx.doc(UsageMonth, month, null);
}

/** The limits with their defaults, inside a commit. */
export async function limitsIn(tx: Tx): Promise<Limits> {
	return limitsOf(await tx.doc(UsageLimits));
}

/** What conversation `id` cost so far, inside a commit, for its ceiling. */
export async function spentIn(tx: Tx, id: ConversationId): Promise<number> {
	return (await tx.doc(ConversationSpend, id)).spent;
}

/** What `person` spent in the month `totals` are of. */
export function spentBy(totals: Readonly<MonthTotals>, person: string): number {
	return totals.people[person] ?? 0;
}

/**
 * Which cap a request by `person` (the family's own without one) would go past, given the month's totals: the
 * family's, which counts every request, then the person's own, which holds for the owner too; `undefined` for none.
 */
export function capReached(
	totals: Readonly<MonthTotals>,
	limits: Limits,
	person: string | undefined,
): "family" | "person" | undefined {
	if (limits.familyCap !== undefined && totals.total >= limits.familyCap) {
		return "family";
	}
	const cap = person === undefined ? undefined : limits.personCaps[person];
	if (person !== undefined && cap !== undefined && spentBy(totals, person) >= cap) {
		return "person";
	}
	return undefined;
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
 * What keeps `person`'s next input from the model (the family's own without one), given the month's totals and what
 * its conversation `spent`: a cap the month reached (`capReached`), else the conversation's ceiling, else nothing.
 */
export function limitReached(
	totals: Readonly<MonthTotals>,
	limits: Limits,
	person: string | undefined,
	spent: number,
): Limit | undefined {
	return capReached(totals, limits, person) ?? (spent >= limits.ceiling ? "ceiling" : undefined);
}

/** A limit as a change gives it: `undefined` to clear it, else a finite number at least 0 (above 0 when `positive`). */
function checkedLimit(name: LimitName, value: number | null, person?: string): number | undefined {
	if (value === null) {
		return undefined;
	}
	const positive = name === "warnAt" || name === "ceiling";
	if (!Number.isFinite(value) || value < 0 || (positive && value === 0)) {
		const what = person === undefined ? name : `${person}'s cap`;
		throw new LimitsError(name, `${what} must be a number ${positive ? "above" : "at least"} 0, not ${value}`, person);
	}
	return value;
}

/** Apply `change` to the stored limits, every number checked first: a LimitsError changes nothing. */
function changeLimits(data: LimitsData, change: LimitsChange): void {
	const set: Partial<Record<"warnAt" | "ceiling" | "budget" | "familyCap", number | undefined>> = {};
	for (const name of ["warnAt", "ceiling", "budget", "familyCap"] as const) {
		const value = change[name];
		if (value !== undefined) {
			set[name] = checkedLimit(name, value);
		}
	}
	const caps = Object.entries(change.personCaps ?? {}).map(([person, value]) => {
		if (person.trim() === "") {
			throw new LimitsError("personCap", "a person's cap needs their address");
		}
		return [person, checkedLimit("personCap", value, person)] as const;
	});
	for (const [name, value] of Object.entries(set)) {
		if (value === undefined) {
			delete data[name as keyof typeof set];
		} else {
			data[name as keyof typeof set] = value;
		}
	}
	for (const [person, value] of caps) {
		if (value === undefined) {
			delete data.personCaps[person];
		} else {
			data.personCaps[person] = value;
		}
	}
}

/**
 * In the commit that creates or forks conversation `id` (`HarnessOptions.conversationCreated`): its `pi.usage`, which a
 * fork's starts empty too, is counted from zero, and a fork keeps the spend its source carried.
 */
export async function startSpend(tx: Tx, id: ConversationId): Promise<void> {
	(await tx.doc(ConversationSpend, id)).counted = { models: {}, tools: {} };
}

/**
 * Inside the commit that makes conversation `to` a version of `from` without forking it (`copyOf` in `forks.ts`): it
 * carries what `from` cost, as a fork does.
 */
export async function carrySpend(tx: Tx, from: ConversationId, to: ConversationId): Promise<void> {
	const source = await tx.doc(ConversationSpend, from);
	const doc = await tx.doc(ConversationSpend, to);
	doc.spent = source.spent;
	if (source.payer !== undefined) {
		doc.payer = { ...source.payer };
	}
}

/**
 * Inside `handOver`'s commit (`agent.ts`), when the owner's address `from` becomes `to`: their cap, their part of month
 * `month`'s totals, and the conversations they pay the latest run of follow. Earlier months keep the address they had.
 */
export async function handOverSpend(
	tx: Tx,
	from: string,
	to: string,
	month: string,
	conversations: readonly ConversationId[],
): Promise<void> {
	const limits = await tx.doc(UsageLimits);
	const cap = limits.personCaps[from];
	if (cap !== undefined) {
		limits.personCaps[to] ??= cap;
		delete limits.personCaps[from];
	}
	const totals = await tx.doc(UsageMonth, month, null);
	const spent = totals.people[from];
	if (spent !== undefined) {
		totals.people[to] = (totals.people[to] ?? 0) + spent;
		delete totals.people[from];
	}
	for (const id of conversations) {
		const spend = await tx.doc(ConversationSpend, id);
		if (spend.payer?.person === from) {
			spend.payer = { ...spend.payer, person: to };
		}
	}
}

/**
 * Inside the commit that removes `leaver` from the family (`removePerson` in `agent.ts`), and again once the requests
 * of the runs it stopped are recorded (`foldLate`): their cap goes; in each of `months`, those that have records
 * (`months`), what they spent joins what the people who left spent, so they are no longer one of the month's people
 * and its total stands; and each of `conversations`, those that stay, whose latest run they paid is `heir`'s to pay
 * until someone else writes in it. The days' records keep their address: they say who asked what, and nothing reads
 * them to act. Writes documents only. Run again, it changes nothing unless a request was charged to them since.
 */
export async function foldSpend(
	tx: Tx,
	leaver: string,
	heir: string,
	months: readonly string[],
	conversations: readonly ConversationId[],
): Promise<void> {
	const limits = await tx.doc(UsageLimits);
	if (limits.personCaps[leaver] !== undefined) {
		delete limits.personCaps[leaver];
	}
	for (const month of months) {
		const totals = await tx.doc(UsageMonth, month, null);
		const spent = totals.people[leaver];
		if (spent !== undefined) {
			totals.left = (totals.left ?? 0) + spent;
			delete totals.people[leaver];
		}
	}
	for (const id of conversations) {
		const spend = await tx.doc(ConversationSpend, id);
		if (spend.payer?.person === leaver) {
			spend.payer = { ...spend.payer, person: heir };
		}
	}
}

/**
 * The people the limits form lists, by address: whoever spent in the month `totals` are of, the people who gave a
 * name, those `known` lists, and those with a cap.
 */
function listed(
	totals: Readonly<MonthTotals>,
	people: Readonly<PeopleData>,
	known: Iterable<string>,
	caps: Readonly<Record<string, number>>,
): Set<string> {
	return new Set([...Object.keys(totals.people), ...Object.keys(people.names), ...known, ...Object.keys(caps)]);
}

/** A usage's counts, as `Counted` keeps them. */
function countsOf(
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

const NONE: Counts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };

/** Whether `counts` holds a token or a cent: a request that reported nothing leaves nothing to record. */
const anything = (counts: Counts) => Object.values(counts).some((value) => value !== 0);

/** A new request's counts, as `pi.usage` holds them beyond what was counted: one per key that grew. */
type Usage = { model: string; counts: Counts };

/**
 * What `usage` holds beyond `counted`, by key, and `counted` moved up to it: each key that grew is copied whole, so a
 * key never drifts from `pi.usage`. A value older than what was counted, from a commit a start already caught up,
 * holds nothing new.
 */
function newUsage(usage: Readonly<UsageState>, counted: Counted): Usage[] {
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
function countedOf(usage: Readonly<UsageState>): Counted {
	const copy = (bucket: UsageState["models"]) =>
		Object.fromEntries(Object.entries(bucket).map(([key, total]) => [key, countsOf(total)]));
	return { models: copy(usage.models), tools: copy(usage.tools) };
}

/** Who a one-shot request is charged to: its conversation's payer, that of the input `entry` when it names one. */
type ChargeOn = { conversation: ConversationId; entry?: EntryId };

/** The ledger's charge for one-shot requests of `kind` (`complete.ts`), its conversation's or the family's. */
export type Charger = (kind: OneShotKind, on?: ChargeOn) => Charge;

/** What the ledger works with. */
type LedgerDeps = {
	harness: Harness;
	/** Pi Durable's storage, for the months that have records. */
	storage: Storage;
	context: Context;
	/** The Harness clock. */
	now(): number;
	/** The family's time zone: its days and months. */
	timeZone: string;
	/** Inside a commit, whose conversation `id` is: who pays when nothing says (`threadOwner`). */
	ownerOf(tx: Tx, id: ConversationId): Promise<string>;
};

/**
 * The ledger: the watch that charges every conversation's responses, the charge of one-shot requests, the reads of
 * what was spent, and the owner's limits. Made right after the Harness opens, before any run resumes.
 */
export function ledger(deps: LedgerDeps) {
	const { harness, context, now, timeZone } = deps;
	const listeners = new Set<(level: AlertLevel, month: string) => void>();
	/**
	 * The input entry that started each conversation's current run, from the commits that start runs (`pi.live`'s
	 * `run.first`): read in commit order, so a response is charged to the run it belongs to, even when the commit that
	 * stores the run's last answer starts the next one.
	 */
	const starters = new Map<ConversationId, EntryId>();
	/** The charges, one commit at a time, in the order of the commits that made them. */
	let queue: Promise<void> = Promise.resolve();
	let closed = false;

	/** Settles once every charge queued so far, and any it queued meanwhile, is recorded. */
	async function flush(): Promise<void> {
		let last: Promise<void>;
		do {
			last = queue;
			await last;
		} while (last !== queue);
	}

	/** Queue `work`, a commit that records requests; `failed` says what a failure loses. */
	function later(work: () => Promise<BudgetAlert[]>, failed: string): void {
		queue = queue
			.then(async () => {
				if (!closed) {
					alert(await work());
				}
			})
			.catch((error) => {
				if (!closed) {
					console.error(`recording what a request cost failed; ${failed}`, error);
				}
			});
	}

	/** Tell the listeners of the budget alerts just marked, once their commit is stored. */
	function alert(alerts: readonly BudgetAlert[]): void {
		for (const { level, month } of alerts) {
			for (const listener of listeners) {
				try {
					listener(level, month);
				} catch (error) {
					console.error(`the budget alert at ${level}% of ${month} failed`, error);
				}
			}
		}
	}

	const observation = harness.observeCommits({
		advance: (publication) => {
			const used: [ConversationId, UsageState][] = [];
			const started: [ConversationId, EntryId][] = [];
			for (const change of publication.changes) {
				if (change.type !== "document" || change.kind !== "change" || change.conversationId === undefined) {
					continue;
				}
				if (change.record.kind === UsageDoc.definition.kind) {
					used.push([change.conversationId, change.value as unknown as UsageState]);
				} else if (change.record.kind === LiveDoc.definition.kind) {
					const first = (change.value as unknown as LiveState).run?.first;
					if (first !== undefined) {
						started.push([change.conversationId, first]);
					}
				}
			}
			// A commit that ends a run and starts the next stores the ended run's answer: charged to the run before it.
			for (const [id, usage] of used) {
				const starter = starters.get(id);
				later(() => settle(id, usage, starter), "the next start counts it");
			}
			for (const [id, first] of started) {
				starters.set(id, first);
			}
		},
		end: () => {},
	});

	/** Who pays the run input `entry` of conversation `id` started; `undefined` when the entry says nobody. */
	async function payerOfEntry(tx: Tx, id: ConversationId, entry: EntryId): Promise<Payer | undefined> {
		const record = await tx.entry(entry);
		if (record?.kind === SCHEDULED) {
			// A family task's run is the family's; any other's is its owner's, whose conversation the run is.
			return (record.data as ScheduledData).family
				? { scheduled: true }
				: { person: await deps.ownerOf(tx, id), scheduled: true };
		}
		const by = (record?.data as { by?: unknown } | undefined)?.by;
		return typeof by === "string" ? { person: by } : undefined;
	}

	/**
	 * Who pays conversation `id`'s requests now: whoever started its run (`starter`, else the run `pi.live` holds after a
	 * restart), else whoever paid its latest run, else its owner.
	 */
	async function payerIn(tx: Tx, id: ConversationId, starter: EntryId | undefined): Promise<Payer> {
		const first = starter ?? (await tx.doc(LiveDoc, id)).run?.first;
		const started = first === undefined ? undefined : await payerOfEntry(tx, id, first);
		const kept = (await tx.doc(ConversationSpend, id)).payer;
		return started ?? (kept === undefined ? undefined : { ...kept }) ?? { person: await deps.ownerOf(tx, id) };
	}

	/**
	 * Inside a commit, add request `usage` to its day and its month, paid by `payer`, and mark the budget alerts it
	 * reaches; returns those, for the listeners once the commit is stored. Its conversation's spend is the caller's.
	 */
	async function record(tx: Tx, usage: Usage, kind: RequestKind, payer: Payer): Promise<BudgetAlert[]> {
		const at = now();
		const day = localDay(at, timeZone);
		const month = day.slice(0, 7);
		const { counts } = usage;
		const person = payer.person;
		const entry: UsageRecord = { at, kind, model: usage.model, ...counts, ...(person === undefined ? {} : { person }) };
		(await tx.doc(UsageDay, day, null)).requests.push(entry);
		const totals = await tx.doc(UsageMonth, month, null);
		totals.total += counts.cost;
		if (person === undefined) {
			totals.family += counts.cost;
		} else {
			totals.people[person] = (totals.people[person] ?? 0) + counts.cost;
		}
		totals.days[day] = (totals.days[day] ?? 0) + counts.cost;
		const { budget } = await tx.doc(UsageLimits);
		if (budget === undefined || counts.cost <= 0) {
			return [];
		}
		// Once each per month: from the request that brings the total to its share, which a budget set below the
		// month's total makes the next one.
		const reached: BudgetAlert[] = [];
		for (const level of ALERT_LEVELS) {
			const key = `${level}` as const;
			if (totals.alerts[key] === undefined && totals.total >= (budget * level) / 100) {
				totals.alerts[key] = at;
				reached.push({ level, month });
			}
		}
		return reached;
	}

	/**
	 * Charge what conversation `id`'s `pi.usage` holds beyond what it counted, `usage` being its value in the commit
	 * that changed it (read now without), to whoever pays its run. A conversation from before the deploy is counted
	 * from here, uncharged.
	 */
	async function settle(id: ConversationId, usage?: Readonly<UsageState>, starter?: EntryId): Promise<BudgetAlert[]> {
		return harness.commit(async (tx) => {
			const spend = await tx.doc(ConversationSpend, id);
			const value = usage ?? (await tx.doc(UsageDoc, id));
			if (spend.counted === undefined) {
				spend.counted = countedOf(value);
				return [];
			}
			const found = newUsage(value, spend.counted);
			if (found.length === 0) {
				return [];
			}
			const payer = await payerIn(tx, id, starter);
			spend.payer = payer;
			const reached: BudgetAlert[] = [];
			for (const request of found) {
				spend.spent += request.counts.cost;
				reached.push(...(await record(tx, request, payer.scheduled ? "scheduled" : "conversation", payer)));
			}
			return reached;
		}, context);
	}

	/** Every month that has records, newest first. */
	async function months(): Promise<string[]> {
		const found: string[] = [];
		let cursor: Cursor | undefined;
		do {
			const page = await deps.storage.scanDocuments(
				{ scope: { kind: "session" }, at: "current", kind: UsageMonth.definition.kind },
				100,
				cursor,
				context,
			);
			const keys = page.items.flatMap((record) => (record.key === undefined ? [] : [record.key]));
			const totals = await Promise.all(keys.map((key) => harness.snapshot(UsageMonth, key, context)));
			// A cap check reads a month before its first request, which stores it empty.
			found.push(...keys.filter((_, index) => Object.keys(totals[index]?.days ?? {}).length > 0));
			cursor = page.next;
		} while (cursor !== undefined);
		return found.sort().reverse();
	}

	/** Month `month`'s totals, or empty ones. */
	async function totalsOf(month: string): Promise<Readonly<MonthTotals>> {
		return (await harness.snapshot(UsageMonth, month, context)) ?? UsageMonth.definition.initial(null);
	}

	async function limits(): Promise<Limits> {
		return limitsOf(await harness.snapshot(UsageLimits, context));
	}

	return {
		/**
		 * The charge of a one-shot request of `kind` (`completeText`): to conversation `on.conversation`'s payer now, or
		 * to the payer of its input `on.entry` when given, and into that conversation's spend; to the family without
		 * `on`. It never fails the request: a commit that fails is logged.
		 */
		charge(kind: OneShotKind, on?: ChargeOn): Charge {
			return (message: AssistantMessage) => {
				const counts = countsOf(message.usage);
				if (!anything(counts)) {
					return;
				}
				const usage: Usage = { model: `${message.provider}/${message.model}`, counts };
				const starter = on === undefined ? undefined : starters.get(on.conversation);
				later(
					() =>
						harness.commit(async (tx) => {
							if (on === undefined) {
								return record(tx, usage, kind, {});
							}
							const named = on.entry === undefined ? undefined : await payerOfEntry(tx, on.conversation, on.entry);
							const payer = named ?? (await payerIn(tx, on.conversation, starter));
							(await tx.doc(ConversationSpend, on.conversation)).spent += counts.cost;
							return record(tx, usage, kind, payer);
						}, context),
					"that request's cost is lost",
				);
			};
		},
		/**
		 * Charge a request of service `kind` on `model` (`voice.ts`), which cost `cost` dollars, to `person`, and into
		 * conversation `conversation`'s spend when given; a request that cost nothing leaves nothing. It never fails the
		 * request: a commit that fails is logged.
		 */
		chargeService(kind: ServiceKind, model: string, cost: number, person: string, conversation?: ConversationId): void {
			if (!(Number.isFinite(cost) && cost > 0)) {
				return;
			}
			const usage: Usage = { model: `${kind}:${model}`, counts: { ...NONE, cost } };
			later(
				() =>
					harness.commit(async (tx) => {
						if (conversation !== undefined) {
							(await tx.doc(ConversationSpend, conversation)).spent += cost;
						}
						return record(tx, usage, kind, { person });
					}, context),
				"that request's cost is lost",
			);
		},
		/**
		 * The cap of this month that refuses `person` a request outside any conversation, the family's or their own
		 * (`capReached`), once every request seen so far is counted; `undefined` for none.
		 */
		async capFor(person: string): Promise<"family" | "person" | undefined> {
			await flush();
			const [totals, set] = await Promise.all([totalsOf(monthOf(now(), timeZone)), limits()]);
			return capReached(totals, set, person);
		},
		/**
		 * At startup, before any run resumes: count conversation `id` from here when it is from before the deploy, else
		 * charge what a crash left uncounted; and note who started the run it resumes.
		 */
		async catchUp(id: ConversationId): Promise<void> {
			const [spend, usage, live] = await Promise.all([
				harness.snapshot(ConversationSpend, id, context),
				harness.snapshot(UsageDoc, id, context),
				harness.snapshot(LiveDoc, id, context),
			]);
			// The run under way, so a commit that ends it and starts the next charges its answer to it.
			const first = live?.run?.first;
			if (first !== undefined && !starters.has(id)) {
				starters.set(id, first);
			}
			const counted = spend?.counted;
			if (
				counted !== undefined &&
				newUsage(usage ?? { models: {}, tools: {} }, structuredClone(counted)).length === 0
			) {
				return;
			}
			alert(await settle(id));
		},
		/**
		 * Call `listener` with each budget alert, once its month records it: the level reached and the month. It must
		 * return at once. Returns how to stop.
		 */
		onBudgetAlert(listener: (level: AlertLevel, month: string) => void): () => void {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		/**
		 * Inside a commit, what keeps `person`'s next input to conversation `id` from the model (the family's own without
		 * one): this month's caps, then the conversation's ceiling. Await `flush` first, so every response stored so far is
		 * counted; what the conversation stored since is counted here, to its latest payer.
		 */
		async refusalIn(tx: Tx, id: ConversationId, person: string | undefined): Promise<Limit | undefined> {
			const totals = await tx.doc(UsageMonth, monthOf(now(), timeZone), null);
			const limits = await limitsIn(tx);
			const spend = await tx.doc(ConversationSpend, id);
			const usage = await tx.doc(UsageDoc, id);
			const pending = pendingCost(usage, spend.counted);
			return limitReached(plus(totals, pending, spend.payer?.person), limits, person, spend.spent + pending);
		},
		/**
		 * The budget alerts reached but not pushed to the owner: a process that stopped between the two left them. This
		 * month's and the last one's, since an alert reached at the end of a month is pushed at the next start, in the
		 * next month.
		 */
		async unpushedAlerts(): Promise<BudgetAlert[]> {
			const month = monthOf(now(), timeZone);
			const unpushed: BudgetAlert[] = [];
			for (const each of [monthBefore(month), month]) {
				const totals = await totalsOf(each);
				for (const level of ALERT_LEVELS) {
					if (totals.alerts[`${level}`] !== undefined && totals.pushed?.[`${level}`] === undefined) {
						unpushed.push({ level, month: each });
					}
				}
			}
			return unpushed;
		},
		/** Whether budget alert `alert` was pushed to the owner. */
		async pushed({ level, month }: BudgetAlert): Promise<boolean> {
			return (await totalsOf(month)).pushed?.[`${level}`] !== undefined;
		},
		/** Marks budget alert `alert` pushed to the owner, once. */
		async markPushed({ level, month }: BudgetAlert): Promise<void> {
			await harness.commit(async (tx) => {
				const totals = await tx.doc(UsageMonth, month, null);
				totals.pushed ??= {};
				totals.pushed[`${level}`] ??= now();
			}, context);
		},
		/** Settles once every request seen so far is recorded. */
		flush,
		/** Stop watching, once what is under way is recorded: before the Harness closes. */
		async close(): Promise<void> {
			observation.detach();
			await flush();
			closed = true;
		},
		/** What `person` spent this month. */
		async spentBy(person: string): Promise<number> {
			return spentBy(await totalsOf(monthOf(now(), timeZone)), person);
		},
		/** What conversation `id` cost, with the limits it is held to. */
		async conversation(id: ConversationId): Promise<ConversationCost> {
			const [spend, { warnAt, ceiling }] = await Promise.all([
				harness.snapshot(ConversationSpend, id, context),
				limits(),
			]);
			return { spent: spend?.spent ?? 0, warnAt, ceiling };
		},
		/** Month `month`'s report, this month's by default; `people` names them. */
		async report(people: PeopleData, month = monthOf(now(), timeZone)): Promise<UsageReport> {
			const [totals, set] = await Promise.all([totalsOf(month), limits()]);
			return {
				month,
				today: localDay(now(), timeZone),
				total: totals.total,
				family: totals.family,
				people: Object.entries(totals.people)
					.map(([email, spent]) => personSpend(people, set, email, spent))
					.sort((a, b) => b.spent - a.spent || a.name.localeCompare(b.name)),
				days: Object.entries(totals.days)
					.map(([day, spent]) => ({ day, spent }))
					.sort((a, b) => a.day.localeCompare(b.day)),
				alerts: ALERT_LEVELS.flatMap((level) => {
					const at = totals.alerts[`${level}`];
					return at === undefined ? [] : [{ level, at }];
				}),
				limits: set,
				...(totals.left === undefined ? {} : { left: totals.left }),
			};
		},
		months,
		limits,
		/**
		 * Change the limits as `change` says; a LimitsError, which says why, changes nothing. With `known`, those the
		 * form lists whatever they spent (`people`), a cap for someone the form would not list is ignored: a form
		 * rendered before a person was removed does not bring them back.
		 */
		async setLimits(change: LimitsChange, known?: Iterable<string>): Promise<Limits> {
			return harness.commit(async (tx) => {
				const data = await tx.doc(UsageLimits);
				let asked = change;
				if (change.personCaps !== undefined && known !== undefined) {
					const totals = await tx.doc(UsageMonth, monthOf(now(), timeZone), null);
					const shown = listed(totals, await tx.doc(People), known, data.personCaps);
					const caps = Object.entries(change.personCaps).filter(([person]) => shown.has(person));
					asked = { ...change, personCaps: Object.fromEntries(caps) };
				}
				changeLimits(data, asked);
				return limitsOf(data);
			}, context);
		},
		/**
		 * Everyone the owner may cap, by name: whoever spent this month, the people who gave a name, those `known` lists
		 * (the owner and FAMILY), and those with a cap; with this month's spend and their cap.
		 */
		async people(people: PeopleData, known: Iterable<string>): Promise<PersonSpend[]> {
			const [totals, set] = await Promise.all([totalsOf(monthOf(now(), timeZone)), limits()]);
			return [...listed(totals, people, known, set.personCaps)]
				.map((email) => personSpend(people, set, email, spentBy(totals, email)))
				.sort((a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email));
		},
		/**
		 * Once the commit that removed `leaver` is stored and the runs it stopped are over: fold again
		 * (`foldSpend`) what those runs were charged to them meanwhile, in the months that have records now. And the
		 * runs their input started, now over, stop saying who pays `conversations`' next requests, title or recap:
		 * whoever paid the latest run does, `heir` where that was them.
		 */
		async foldLate(leaver: string, heir: string, conversations: readonly ConversationId[]): Promise<void> {
			await flush();
			const all = await months();
			const stale = await harness.commit(async (tx) => {
				const theirs: [ConversationId, EntryId][] = [];
				for (const id of conversations) {
					const entry = starters.get(id);
					if (entry !== undefined && (await payerOfEntry(tx, id, entry))?.person === leaver) {
						theirs.push([id, entry]);
					}
				}
				await foldSpend(tx, leaver, heir, all, conversations);
				return theirs;
			}, context);
			for (const [id, entry] of stale) {
				if (starters.get(id) === entry) {
					starters.delete(id);
				}
			}
		},
	};
}

/** Person `email`'s line on the owner's page. */
function personSpend(people: PeopleData, limits: Limits, email: string, spent: number): PersonSpend {
	const cap = limits.personCaps[email];
	return { email, name: nameOf(people, email), spent, ...(cap === undefined ? {} : { cap }) };
}
