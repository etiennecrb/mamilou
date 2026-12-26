// Charging what every request costs (`usage-model.ts`) to who pays it.
//
// A conversation's turns, its compactions and routines' runs are recorded from Pi Durable's own `pi.usage`, which adds
// every response's usage in the commit that stores it: a watch on the commits charges what `pi.usage` holds beyond
// what the conversation's `usage.conversation` counted, in a commit of its own, so a request is counted once; a start
// charges what a crash left uncounted the same way. Counting starts at the deploy: a conversation from before it takes
// its `pi.usage` as counted without charging it. The one-shot requests beside the transcript (`complete.ts`) are
// charged as they answer, to their conversation when they have one, to the family otherwise.
//
// Who pays a run is the person whose input started it, its `by` (`transcript.ts`), in a shared conversation too, and a
// steer that joins the run changes nothing; a routine's is its owner, or the family for a family routine.

import type { Context } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
	type ConversationId,
	type EntryId,
	type Harness,
	LiveDoc,
	type LiveState,
	type Tx,
	UsageDoc,
	type UsageState,
} from "@earendil-works/pi-durable";
import type { Charge } from "../../shared/complete.ts";
import { localDay } from "../../shared/zone.ts";
import { ROUTINE_MESSAGE, type RoutineMessageData } from "../routines/routines.ts";
import { UsageLimits } from "./usage-limits.ts";
import {
	ALERT_LEVELS,
	type AlertLevel,
	anything,
	type BudgetAlert,
	ConversationSpend,
	countedOf,
	countsOf,
	NONE,
	newUsage,
	type OneShotKind,
	type Payer,
	type RequestKind,
	type ServiceKind,
	type Usage,
	UsageDay,
	UsageMonth,
	type UsageRecord,
} from "./usage-model.ts";

/** Who a one-shot request is charged to: its conversation's payer, that of the input `entry` when it names one. */
type ChargeOn = { conversation: ConversationId; entry?: EntryId };

/** The ledger's charge for one-shot requests of `kind` (`complete.ts`), its conversation's or the family's. */
export type Charger = (kind: OneShotKind, on?: ChargeOn) => Charge;

/** What the charging works with. */
export type ChargingDeps = {
	harness: Harness;
	context: Context;
	/** The Harness clock. */
	now(): number;
	/** The family's time zone: its days and months. */
	timeZone: string;
	/** Inside a commit, whose conversation `id` is: who pays when nothing says (`threadOwner`). */
	ownerOf(tx: Tx, id: ConversationId): Promise<string>;
};

/**
 * The charging: the watch that charges every conversation's responses, and the charges of the requests beside them.
 * Made right after the Harness opens, before any run resumes.
 */
export function charging(deps: ChargingDeps) {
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
		if (record?.kind === ROUTINE_MESSAGE) {
			// A family task's run is the family's; any other's is its owner's, whose conversation the run is.
			return (record.data as RoutineMessageData).family
				? { routine: true }
				: { person: await deps.ownerOf(tx, id), routine: true };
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
				reached.push(...(await record(tx, request, payer.routine ? "routine" : "conversation", payer)));
			}
			return reached;
		}, context);
	}

	/**
	 * The charge of a one-shot request of `kind` (`completeText`): to conversation `on.conversation`'s payer now, or
	 * to the payer of its input `on.entry` when given, and into that conversation's spend; to the family without
	 * `on`. It never fails the request: a commit that fails is logged.
	 */
	function charge(kind: OneShotKind, on?: ChargeOn): Charge {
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
	}

	/**
	 * Charge a request of service `kind` on `model` (`voice.ts`), which cost `cost` dollars, to `person`, and into
	 * conversation `conversation`'s spend when given; a request that cost nothing leaves nothing. It never fails the
	 * request: a commit that fails is logged.
	 */
	function chargeService(
		kind: ServiceKind,
		model: string,
		cost: number,
		person: string,
		conversation?: ConversationId,
	): void {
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
	}

	/**
	 * At startup, before any run resumes: count conversation `id` from here when it is from before the deploy, else
	 * charge what a crash left uncounted; and note who started the run it resumes.
	 */
	async function catchUp(id: ConversationId): Promise<void> {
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
		if (counted !== undefined && newUsage(usage ?? { models: {}, tools: {} }, structuredClone(counted)).length === 0) {
			return;
		}
		alert(await settle(id));
	}

	/**
	 * The runs of `conversations` that `person`'s input started, now over, stop saying who pays what those conversations
	 * ask next, a title or a recap: whoever paid their latest run does.
	 */
	async function forgetRunsOf(person: string, conversations: readonly ConversationId[]): Promise<void> {
		const theirs = await harness.commit(async (tx) => {
			const found: [ConversationId, EntryId][] = [];
			for (const id of conversations) {
				const entry = starters.get(id);
				if (entry !== undefined && (await payerOfEntry(tx, id, entry))?.person === person) {
					found.push([id, entry]);
				}
			}
			return found;
		}, context);
		for (const [id, entry] of theirs) {
			// Unless another run started there meanwhile.
			if (starters.get(id) === entry) {
				starters.delete(id);
			}
		}
	}

	/**
	 * Call `listener` with each budget alert, once its month records it: the level reached and the month. It must
	 * return at once. Returns how to stop.
	 */
	function onBudgetAlert(listener: (level: AlertLevel, month: string) => void): () => void {
		listeners.add(listener);
		return () => listeners.delete(listener);
	}

	/** Stop watching, once what is under way is recorded: before the Harness closes. */
	async function close(): Promise<void> {
		observation.detach();
		await flush();
		closed = true;
	}

	return { charge, chargeService, catchUp, forgetRunsOf, onBudgetAlert, flush, close };
}
