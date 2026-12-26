// The owner's usage page: what each month cost, with everyone named, the limits, and who may build apps
// (`cliquet-accounts.ts`). Only the owner reaches it (`agent.as`).

import type { CliquetAccounts } from "../cliquet-apps/cliquet-accounts.ts";
import type { PeopleData } from "../people/people.ts";
import type { Ledger, PersonSpend, UsageReport } from "./usage.ts";
import type { Limits, LimitsChange } from "./usage-limits.ts";

/** What the page works with. */
type UsagePageDeps = {
	costs: Pick<Ledger, "report" | "months" | "limits" | "setLimits" | "people">;
	/** The accounts in the deployment's own Cliquet, which say who may build apps; none without one. */
	accounts: Pick<CliquetAccounts, "mayBuild" | "setMayBuild"> | undefined;
	peopleNow(): Promise<PeopleData>;
	/** Whom the owner may cap even before they spend: the owner and FAMILY, by address. */
	known: readonly string[];
};

export function usagePage({ costs, accounts, peopleNow, known }: UsagePageDeps) {
	return {
		/** Month `month`'s totals, `YYYY-MM`, this month's by default, each person named. */
		report: async (month?: string): Promise<UsageReport> => costs.report(await peopleNow(), month),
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
		people: async (): Promise<PersonSpend[]> => costs.people(await peopleNow(), known),
		/** Whether person `email` may build apps: everyone by default. */
		mayBuild: async (email: string): Promise<boolean> => (await accounts?.mayBuild(email)) ?? false,
		/**
		 * Let person `email` build apps or not; rejects when Cliquet could not be told, the choice kept, which the
		 * builder's tools follow at once.
		 */
		setMayBuild: async (email: string, allowed: boolean): Promise<void> => accounts?.setMayBuild(email, allowed),
	};
}
