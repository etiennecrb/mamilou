// How the interface writes what the family's usage costs: in US dollars, the currency of the models' catalog and of
// the provider's console, to the cent, in the reader's language ("$4.20", "4,20 $"). Never tokens.

import { t } from "../i18n.ts";
import { type Language, locale } from "../shared/language.ts";

/** An amount in dollars, to the cent: "$4.20", or in French "4,20 $". */
export function moneyOf(amount: number, language: Language): string {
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

/** An amount as a figure: "$4.20", or "less than $0.01" for a spend that rounds to no cent. */
export function amountOf(amount: number, language: Language): string {
	return underACent(amount)
		? t(language, "moneyUnderCent", { amount: moneyOf(0.01, language) })
		: moneyOf(amount, language);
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

/** An amount as a field shows it for editing, which the usage page reads back (`routes/usage.tsx`): "4.20", "4,20". */
export function fieldOf(amount: number | undefined, language: Language): string {
	if (amount === undefined) {
		return "";
	}
	// To the cent, as an amount is written ("0.30"), unless the owner typed finer: that stays as typed.
	const text = Math.round(amount * 100) / 100 === amount ? amount.toFixed(2) : String(amount);
	return language === "fr" ? text.replace(".", ",") : text;
}
