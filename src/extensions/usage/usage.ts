// The ledger: what the family's usage costs (`usage-model.ts`), charged as it goes (`charging.ts`), read for the
// owner's page and the line above a composer, and held to the owner's limits (`usage-limits.ts`, `caps.ts`).
//
// This module reads no configuration (the family's time zone and the conversations' owners come from the agent), so
// the interface may import its types.

import { type ConversationId, type Storage, type Tx, UsageDoc } from "@earendil-works/pi-durable";
import { everyItem } from "../../shared/scan.ts";
import { markErased } from "../../shared/stored.ts";
import { localDay } from "../../shared/zone.ts";
import { type ChargingDeps, charging } from "./charging.ts";
import {
	capReached,
	changeLimits,
	type Limit,
	type Limits,
	type LimitsChange,
	limitReached,
	limitsIn,
	limitsOf,
	UsageLimits,
} from "./usage-limits.ts";
import {
	ALERT_LEVELS,
	type AlertLevel,
	type BudgetAlert,
	ConversationSpend,
	type MonthTotals,
	monthBefore,
	monthOf,
	pendingCost,
	plus,
	spentBy,
	UsageDay,
	UsageMonth,
} from "./usage-model.ts";
import type { UsageNeeds } from "./usage-needs.ts";

/** What the people are called, as the app says it. */
type PeopleNamed = Awaited<ReturnType<UsageNeeds["people"]>>;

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

/**
 * Inside `handOver`'s commit (`hand-over.ts`), when the owner's address `from` becomes `to`: their cap, their part of
 * month `month`'s totals, and the conversations they pay the latest run of follow. Earlier months keep the address they
 * had.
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
 * Inside the commit that removes `leaver` from the family (`leaving.ts`), and again once the requests of the runs it
 * stopped are recorded (`foldLate`): their cap goes; in each of `months`, those that have records (`months`), what they
 * spent joins what the people who left spent, so they are no longer one of the month's people and its total stands,
 * stored whole so no older revision names them; and each of `conversations`, those that stay, whose latest run they
 * paid is `heir`'s to pay until someone else writes in it. The days' records still name them until `foldLate`. Writes
 * documents only. Run again, it changes nothing unless a request was charged to them since.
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
			markErased(totals);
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
 * Inside a commit, before its first table write: everyone `foldSpend` takes out, by address, with a cap or with spend
 * in one of `months`.
 */
export async function peopleWithSpend(tx: Tx, months: readonly string[]): Promise<string[]> {
	const people = Object.keys((await tx.doc(UsageLimits)).personCaps);
	for (const month of months) {
		people.push(...Object.keys((await tx.doc(UsageMonth, month, null)).people));
	}
	return people;
}

/**
 * The people the limits form lists, by address: whoever spent in the month `totals` are of, the people who gave a
 * name, those `known` lists, and those with a cap.
 */
function listed(
	totals: Readonly<MonthTotals>,
	named: readonly string[],
	known: Iterable<string>,
	caps: Readonly<Record<string, number>>,
): Set<string> {
	return new Set([...Object.keys(totals.people), ...named, ...known, ...Object.keys(caps)]);
}

/** What the ledger works with: what its charging does, and Pi Durable's storage, for the days and months it has. */
type LedgerDeps = ChargingDeps & Pick<UsageNeeds, "namedIn"> & { storage: Storage };

/**
 * The ledger: the charging of every request (`charging.ts`), the reads of what was spent, and the owner's limits. Made
 * right after the Harness opens, before any run resumes.
 */
export function ledger(deps: LedgerDeps) {
	const { harness, context, now, timeZone } = deps;
	const charges = charging(deps);

	/** The key of every document stored of the family of `kind`: its days or its months. */
	async function keysOf(kind: string): Promise<string[]> {
		const found: string[] = [];
		const query = { scope: { kind: "session" }, at: "current", kind } as const;
		const stored = everyItem((cursor, limit) => deps.storage.scanDocuments(query, limit, cursor, context));
		for await (const { key } of stored) {
			if (key !== undefined) {
				found.push(key);
			}
		}
		return found;
	}

	/** Every month that has records, newest first. */
	async function months(): Promise<string[]> {
		const found: string[] = [];
		for (const key of await keysOf(UsageMonth.definition.kind)) {
			// A cap check reads a month before its first request, which stores it empty.
			if (Object.keys((await totalsOf(key)).days).length > 0) {
				found.push(key);
			}
		}
		return found.sort().reverse();
	}

	/**
	 * Take `leaver` out of the days' records, which say from then on that someone who left asked: a commit for each day
	 * that names them, stored whole so no older revision does. Stopped anywhere and run again, it does the days left.
	 */
	async function forgetInDays(leaver: string): Promise<void> {
		for (const day of await keysOf(UsageDay.definition.kind)) {
			const stored = await harness.snapshot(UsageDay, day, context);
			if (stored?.requests.some((request) => request.person === leaver) !== true) {
				continue;
			}
			await harness.commit(async (tx) => {
				const doc = await tx.doc(UsageDay, day, null);
				for (const request of doc.requests) {
					if (request.person === leaver) {
						delete request.person;
						request.left = true;
					}
				}
				markErased(doc);
			}, context);
		}
	}

	/** Month `month`'s totals, or empty ones. */
	async function totalsOf(month: string): Promise<Readonly<MonthTotals>> {
		return (await harness.snapshot(UsageMonth, month, context)) ?? UsageMonth.definition.initial(null);
	}

	async function limits(): Promise<Limits> {
		return limitsOf(await harness.snapshot(UsageLimits, context));
	}

	return {
		...charges,
		/**
		 * The cap of this month that refuses `person` a request outside any conversation, the family's or their own
		 * (`capReached`), once every request seen so far is counted; `undefined` for none.
		 */
		async capFor(person: string): Promise<"family" | "person" | undefined> {
			await charges.flush();
			const [totals, set] = await Promise.all([totalsOf(monthOf(now(), timeZone)), limits()]);
			return capReached(totals, set, person);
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
		async report(people: PeopleNamed, month = monthOf(now(), timeZone)): Promise<UsageReport> {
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
					const shown = listed(totals, await deps.namedIn(tx), known, data.personCaps);
					const caps = Object.entries(change.personCaps).filter(([person]) => shown.has(person));
					asked = { ...change, personCaps: Object.fromEntries(caps) };
				}
				changeLimits(data, asked);
				return limitsOf(data);
			}, context);
		},
		/**
		 * Everyone the owner may cap, by name: whoever spent this month, the people who gave a name, those `known` lists
		 * (the owner and those the sign-in names), and those with a cap; with this month's spend and their cap.
		 */
		async people(people: PeopleNamed, known: Iterable<string>): Promise<PersonSpend[]> {
			const [totals, set] = await Promise.all([totalsOf(monthOf(now(), timeZone)), limits()]);
			return [...listed(totals, people.named, known, set.personCaps)]
				.map((email) => personSpend(people, set, email, spentBy(totals, email)))
				.sort((a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email));
		},
		/**
		 * Once the commit that removed `leaver` is stored and the runs it stopped are over: those runs no longer say who
		 * pays what `conversations` ask next (`forgetRunsOf`), what they were charged to `leaver` meanwhile is folded again
		 * (`foldSpend`), in the months that have records now, and the days' records no longer name them.
		 */
		async foldLate(leaver: string, heir: string, conversations: readonly ConversationId[]): Promise<void> {
			await charges.forgetRunsOf(leaver, conversations);
			await charges.flush();
			const all = await months();
			await harness.commit((tx) => foldSpend(tx, leaver, heir, all, conversations), context);
			await forgetInDays(leaver);
		},
	};
}

export type Ledger = ReturnType<typeof ledger>;

/** Person `email`'s line on the owner's page. */
function personSpend(people: PeopleNamed, limits: Limits, email: string, spent: number): PersonSpend {
	const cap = limits.personCaps[email];
	return { email, name: people.nameOf(email), spent, ...(cap === undefined ? {} : { cap }) };
}
