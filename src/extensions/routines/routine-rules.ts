// When a routine runs: its rule, from what the model or a form gave, and when it is next due.
//
// Times are the family's local time (`TZ`). A time the clocks skip, at the change to summer time, runs at the first
// one that exists after it; a time they repeat runs once, at its first occurrence.

import { Refusal } from "../../shared/refusal.ts";
import { DAY_MS, dayMs, instantOfWall, isoDay, localDay, offsetAt } from "../../shared/zone.ts";

/** The days of the week, Monday first, as the model and the forms name them; a rule keeps their number, 1 to 7. */
export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
type Weekday = (typeof WEEKDAYS)[number];

/** The days a repeating rule runs between, both included: from its first, until its last; each optional. */
type Span = { from?: string; until?: string };

/**
 * When a routine runs, at most once a day: once, on a day; every day; on some days of the week (1 for Monday to 7 for
 * Sunday); or on a day of the month, 1 to 28 or the last; the repeating ones between two days when they say so. `time`
 * and the days are the family's local `HH:MM` and `YYYY-MM-DD`.
 */
export type Rule =
	| { repeat: "once"; date: string; time: string }
	| ({ repeat: "daily"; time: string } & Span)
	| ({ repeat: "weekly"; days: number[]; time: string } & Span)
	| ({ repeat: "monthly"; day: number | "last"; time: string } & Span);

export const REPEATS = ["once", "daily", "weekly", "monthly"] as const;

/** Why a routine a page's form or button asks for cannot be. */
export type RoutineProblem =
	| "routineGone"
	| "routineArchived"
	| "routineRunning"
	| "routineNotFamilys"
	| "routineBadDay"
	| "routineDaysBackwards"
	| "routineBadTime"
	| "routineNoWeekday"
	| "routineBadMonthDay"
	| "routineNoPrompt"
	| "routinePromptLong"
	| "routineNever"
	| "nameMissing"
	| "projectGone";

/** The model's mistake in a proposal, or a form's: an error result it can correct, or the reason the page shows. */
export class RoutineError extends Refusal<RoutineProblem> {}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** The family's local time at instant `at`, `HH:MM`. */
export function localTime(at: number, timeZone: string): string {
	return new Date(at + offsetAt(at, timeZone)).toISOString().slice(11, 16);
}

/** 1 for Monday to 7 for Sunday. */
export function weekdayOf(day: string): number {
	return ((new Date(dayMs(day) ?? 0).getUTCDay() + 6) % 7) + 1;
}

/** The instant the family's clocks show `time` on `day`, as `instantOfWall` finds it across a change of clocks. */
export function instantAt(day: string, time: string, timeZone: string): number {
	const [hours, minutes] = time.split(":").map(Number);
	return instantOfWall((dayMs(day) ?? 0) + ((hours ?? 0) * 60 + (minutes ?? 0)) * 60_000, timeZone);
}

/** The days in a month, from one of its days. */
function lastOfMonth(day: string): number {
	const date = new Date(dayMs(day) ?? 0);
	return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
}

/** Whether `rule` runs on `day`. */
function runsOn(rule: Rule, day: string): boolean {
	switch (rule.repeat) {
		case "once":
			return day === rule.date;
		case "daily":
			return true;
		case "weekly":
			return rule.days.includes(weekdayOf(day));
		case "monthly": {
			const date = Number(day.slice(8, 10));
			return rule.day === "last" ? date === lastOfMonth(day) : date === rule.day;
		}
	}
}

/** When `rule` is next due strictly after `after`; `undefined` for a single run already past, or after its last day. */
export function nextDue(rule: Rule, after: number, timeZone: string): number | undefined {
	if (rule.repeat === "once") {
		const at = instantAt(rule.date, rule.time, timeZone);
		return at > after ? at : undefined;
	}
	const first = Math.max(dayMs(localDay(after, timeZone)) ?? 0, dayMs(rule.from ?? "") ?? 0);
	const last = dayMs(rule.until ?? "") ?? Number.POSITIVE_INFINITY;
	// A year and some covers a day of the month and any day of the week.
	for (let index = 0; index <= 400 && first + index * DAY_MS <= last; index++) {
		const day = isoDay(first + index * DAY_MS);
		if (runsOn(rule, day)) {
			const at = instantAt(day, rule.time, timeZone);
			if (at > after) {
				return at;
			}
		}
	}
	return undefined;
}

/** What a proposal or a form gives for a rule, before it is checked; an empty `from` or `until` is none. */
export type RuleFields = {
	repeat?: string;
	time?: string;
	date?: string;
	days?: readonly string[];
	day?: number | string;
	from?: string;
	until?: string;
};

/** A rule's fields, as a proposal changing it starts from. */
export function ruleFields(rule: Rule): RuleFields {
	switch (rule.repeat) {
		case "once":
			return { repeat: "once", time: rule.time, date: rule.date };
		case "daily":
			return { repeat: "daily", time: rule.time, from: rule.from, until: rule.until };
		case "weekly":
			return {
				repeat: "weekly",
				time: rule.time,
				days: rule.days.map((day) => WEEKDAYS[day - 1] ?? ""),
				from: rule.from,
				until: rule.until,
			};
		case "monthly":
			return { repeat: "monthly", time: rule.time, day: rule.day, from: rule.from, until: rule.until };
	}
}

/** The days a repeating rule runs between, checked: each a day, the last not before the first. */
function spanOf(fields: RuleFields): Span {
	const day = (value: string | undefined, what: string) => {
		const text = value?.trim() ?? "";
		if (text !== "" && dayMs(text) === undefined) {
			throw new RoutineError(`The ${what} "${value}" is not a day: give it as YYYY-MM-DD.`, "routineBadDay");
		}
		return text === "" ? undefined : text;
	};
	const from = day(fields.from, "first day");
	const until = day(fields.until, "last day");
	if (from !== undefined && until !== undefined && until < from) {
		throw new RoutineError(`The last day (${until}) is before the first (${from}).`, "routineDaysBackwards");
	}
	return { ...(from === undefined ? {} : { from }), ...(until === undefined ? {} : { until }) };
}

/** A rule from what the model or a form gave; throws what to give instead. */
export function ruleOf(fields: RuleFields): Rule {
	const time = fields.time?.trim() ?? "";
	if (!TIME.test(time)) {
		throw new RoutineError(
			`"${fields.time ?? ""}" is not a time: give the family's local time as HH:MM.`,
			"routineBadTime",
		);
	}
	switch (fields.repeat) {
		case "once": {
			const date = fields.date?.trim() ?? "";
			if (dayMs(date) === undefined) {
				throw new RoutineError(`"${fields.date ?? ""}" is not a day: give it as YYYY-MM-DD.`, "routineBadDay");
			}
			return { repeat: "once", date, time };
		}
		case "daily":
			return { repeat: "daily", time, ...spanOf(fields) };
		case "weekly": {
			const days = [
				...new Set((fields.days ?? []).map((day) => WEEKDAYS.indexOf(day.trim().toLowerCase() as Weekday) + 1)),
			];
			if (days.length === 0 || days.includes(0)) {
				throw new RoutineError(`Give the days of the week among ${WEEKDAYS.join(", ")}.`, "routineNoWeekday");
			}
			return { repeat: "weekly", days: days.sort((a, b) => a - b), time, ...spanOf(fields) };
		}
		case "monthly": {
			const day = fields.day === "last" ? "last" : Number(fields.day);
			if (day !== "last" && !(Number.isInteger(day) && day >= 1 && day <= 28)) {
				throw new RoutineError(`A day of the month is 1 to 28, or "last".`, "routineBadMonthDay");
			}
			return { repeat: "monthly", day, time, ...spanOf(fields) };
		}
		default:
			throw new RoutineError(`A schedule repeats ${REPEATS.join(", ")}.`);
	}
}

/** A rule as stored, read with care: whatever is not one is no rule to show or run. */
export function isRule(value: unknown): value is Rule {
	const rule = value as
		| {
				repeat?: unknown;
				time?: unknown;
				date?: unknown;
				days?: unknown;
				day?: unknown;
				from?: unknown;
				until?: unknown;
		  }
		| undefined;
	if (typeof rule?.time !== "string" || !TIME.test(rule.time)) {
		return false;
	}
	const aDay = (day: unknown) => day === undefined || (typeof day === "string" && dayMs(day) !== undefined);
	if (rule.repeat !== "once" && !(aDay(rule.from) && aDay(rule.until))) {
		return false;
	}
	const dayOfMonth = (day: unknown) => typeof day === "number" && Number.isInteger(day) && day >= 1 && day <= 28;
	switch (rule.repeat) {
		case "once":
			return typeof rule.date === "string" && dayMs(rule.date) !== undefined;
		case "daily":
			return true;
		case "weekly":
			return (
				Array.isArray(rule.days) &&
				rule.days.length > 0 &&
				rule.days.every((day) => typeof day === "number" && Number.isInteger(day) && day >= 1 && day <= 7)
			);
		case "monthly":
			return rule.day === "last" || dayOfMonth(rule.day);
		default:
			return false;
	}
}
