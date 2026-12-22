// The owner's limits on what the usage costs: a conversation's warning line and its ceiling, the monthly budget, and
// the monthly caps, the family's and each person's; what they keep from the model, and how they change.
//
// The interface reads this module for its types, so it reaches no configuration.

import { defineDoc, type Tx } from "@earendil-works/pi-durable";
import { type MonthTotals, spentBy } from "./usage-model.ts";

/** What a conversation may cost before a line above its composer says so, in dollars, until the owner sets another. */
export const WARN_AT = 2;
/** What a conversation may cost before its run stops, in dollars, until the owner sets another. */
export const CEILING = 10;

/**
 * What keeps the next input from the model (`caps.ts`): the family's monthly cap, its payer's own, or its
 * conversation's ceiling.
 */
export type Limit = "family" | "person" | "ceiling";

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

/** The limits with their defaults, inside a commit. */
export async function limitsIn(tx: Tx): Promise<Limits> {
	return limitsOf(await tx.doc(UsageLimits));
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
export function changeLimits(data: LimitsData, change: LimitsChange): void {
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
