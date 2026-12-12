// How the interface writes what the family's usage costs: in US dollars, the currency of the models' catalog and of
// the provider's console, to the cent, in the reader's language ("$4.20", "4,20 $"). Never tokens.

import { type Language, t } from "../i18n.ts";
import { locale } from "./dates.ts";

/** An amount in dollars, to the cent: "$4.20", or in French "4,20 $". */
function moneyOf(amount: number, language: Language): string {
	return new Intl.NumberFormat(locale(language), {
		style: "currency",
		currency: "USD",
		currencyDisplay: "narrowSymbol",
	}).format(amount);
}

/** Whether `amount` was spent but rounds to no cent, which "$0.00" would hide. */
function underACent(amount: number): boolean {
	return amount > 0 && amount < 0.005;
}

/** What someone spent this month, in a line: "About $4.20 this month", "Less than $0.01 this month", or nothing yet. */
export function monthSpendOf(amount: number, language: Language): string {
	if (amount <= 0) {
		return t(language, "spendNone");
	}
	return underACent(amount)
		? t(language, "spendUnderCent", { amount: moneyOf(0.01, language) })
		: t(language, "spendAbout", { amount: moneyOf(amount, language) });
}
