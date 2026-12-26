// When a routine runs, in the reader's language: its rule, the days between which it runs, and the time of one run.

import type { Rule } from "../extensions/routines/routine-rules.ts";
import { t } from "../i18n.ts";
import { type Language, locale } from "../shared/language.ts";
import { localDay } from "../shared/zone.ts";
import { dateFormat, wallDay, weekdayName } from "./dates.ts";

/** A local `HH:MM` as the person's language writes it. */
export function timeWords(time: string, language: Language): string {
	return dateFormat(language, { hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(
		new Date(`1970-01-01T${time}:00Z`),
	);
}

/** An instant as the family's local day and time, without the year: "Mon 11 Jan, 07:30". */
export function whenWords(at: number, language: Language, timeZone: string): string {
	return dateFormat(language, {
		weekday: "short",
		day: "numeric",
		month: "short",
		hour: "2-digit",
		minute: "2-digit",
		timeZone,
	}).format(at);
}

/** A local day as a span says it, its year only when it is not this one in the family's `timeZone`: "Sun 15 Nov". */
export function shortDay(day: string, language: Language, timeZone: string): string {
	const thisYear = localDay(Date.now(), timeZone).slice(0, 4) === day.slice(0, 4);
	return dateFormat(language, {
		weekday: "short",
		day: "numeric",
		month: "short",
		...(thisYear ? {} : { year: "numeric" }),
		timeZone: "UTC",
	}).format(new Date(`${day}T00:00:00Z`));
}

/** When a monthly rule runs, in words: its day, French's first of the month written its own way, or the last. */
function monthlyWords(day: number | "last", time: string, language: Language): string {
	switch (day) {
		case "last":
			return t(language, "ruleMonthlyLast", { time });
		case 1:
			return t(language, "ruleMonthlyFirst", { time });
		default:
			return t(language, "ruleMonthly", { day, time });
	}
}

/**
 * When a rule runs, in words: "Every weekday at 07:30", and the days it runs between when it says so, as the family's
 * `timeZone` has them.
 */
export function ruleWords(rule: Rule, language: Language, timeZone: string): string {
	const time = timeWords(rule.time, language);
	let words: string;
	switch (rule.repeat) {
		case "once":
			return t(language, "ruleOnce", { date: wallDay(rule.date, language), time });
		case "daily":
			words = t(language, "ruleDaily", { time });
			break;
		case "weekly": {
			if (rule.days.join() === "1,2,3,4,5") {
				words = t(language, "ruleWeekdays", { time });
				break;
			}
			const names = rule.days.map((day) => weekdayName(day, language, "long"));
			const days = new Intl.ListFormat(locale(language), { type: "conjunction" }).format(names);
			words = t(language, "ruleWeekly", { days, time });
			break;
		}
		case "monthly":
			words = monthlyWords(rule.day, time, language);
	}
	const from = rule.from === undefined ? undefined : shortDay(rule.from, language, timeZone);
	const until = rule.until === undefined ? undefined : shortDay(rule.until, language, timeZone);
	if (from !== undefined && until !== undefined) {
		return `${words}${t(language, "spanFromUntil", { from, until })}`;
	}
	if (from !== undefined) {
		return `${words}${t(language, "spanFrom", { from })}`;
	}
	return until === undefined ? words : `${words}${t(language, "spanUntil", { until })}`;
}
