// What the ledger writes itself, in each language: its notification to the owner.

import type { Language } from "../../shared/language.ts";

type Texts = {
	budgetTitle: string;
	/** Month `month`, named in the language, spent more than `level` percent of the budget. */
	budgetPassed: (level: number, month: string) => string;
};

export const texts: Record<Language, Texts> = {
	en: {
		budgetTitle: "Monthly budget",
		budgetPassed: (level, month) => `${month}'s spending passed ${level}% of the budget.`,
	},
	fr: {
		budgetTitle: "Budget mensuel",
		budgetPassed: (level, month) => `En ${month}, les dépenses ont dépassé ${level}\u00a0% du budget.`,
	},
};
