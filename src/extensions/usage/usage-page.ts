// The owner's usage page: what each month cost, with everyone named, and the limits. Only the owner reaches it
// (`agent.as`).

import type { Ledger, PersonSpend, UsageReport } from "./usage.ts";
import type { Limits, LimitsChange } from "./usage-limits.ts";
import type { UsageNeeds } from "./usage-needs.ts";

/** What the page works with. */
type UsagePageDeps = Pick<UsageNeeds, "people"> & {
	costs: Pick<Ledger, "report" | "months" | "limits" | "setLimits" | "people">;
	/** Whom the owner may cap even before they spend, by address: themselves and those the sign-in names. */
	known: readonly string[];
};

export function usagePage({ costs, people, known }: UsagePageDeps) {
	return {
		/** Month `month`'s totals, `YYYY-MM`, this month's by default, each person named. */
		report: async (month?: string): Promise<UsageReport> => costs.report(await people(), month),
		/** The months that have records, newest first. */
		months: (): Promise<string[]> => costs.months(),
		/** The limits, with their defaults applied. */
		limits: (): Promise<Limits> => costs.limits(),
		/**
		 * Change the limits; a LimitsError, which says why, changes nothing. A cap for someone `people` does not list, as
		 * from a form rendered before they were removed, is ignored.
		 */
		setLimits: (change: LimitsChange): Promise<Limits> => costs.setLimits(change, known),
		/** Everyone the owner may cap, with this month's spend and their cap: whoever spent, the named people, `known`. */
		people: async (): Promise<PersonSpend[]> => costs.people(await people(), known),
	};
}
