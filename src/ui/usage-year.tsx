// The usage page's year: a square for each of its days, shaded by what the family's usage cost that day.

import type { UsageReport } from "../extensions/usage/usage.ts";
import { t } from "../i18n.ts";
import { type Language, monthName } from "../shared/language.ts";
import { dateFormat, weekdayName } from "./dates.ts";
import { amountOf } from "./money.ts";

/** A month, `YYYY-MM`, as a heading or a link writes it: "December 2026", "Décembre 2026". */
export function monthHeading(month: string, language: Language): string {
	const name = monthName(month, language, { year: true });
	return name.charAt(0).toUpperCase() + name.slice(1);
}

/** A day's level in the activity grid: 0 for nothing spent, then 1 to 4, by quarters of the year's dearest day. */
export function activityLevel(spent: number, most: number): number {
	if (spent <= 0 || most <= 0) {
		return 0;
	}
	return Math.min(4, Math.max(1, Math.ceil((spent / most) * 4)));
}

/** A day as the year's grid labels it: "Tue 1 December 2026", without English's comma, "mar. 1 décembre 2026". */
function dayLabelOf(day: string, language: Language): string {
	return dateFormat(language, {
		weekday: "short",
		day: "numeric",
		month: "long",
		year: "numeric",
		timeZone: "UTC",
	})
		.format(new Date(`${day}T00:00:00Z`))
		.replace(/^([^\s,]+),/, "$1");
}

/** The day `count` days after `day`, `YYYY-MM-DD`, before it when negative. */
function dayAfter(day: string, count: number): string {
	const date = new Date(`${day}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + count);
	return date.toISOString().slice(0, 10);
}

/** A day's weekday, 0 for Monday to 6 for Sunday. */
function weekdayOf(day: string): number {
	return (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
}

/** The year the grid shows, the 365 days that end `today`: its first day, and its months, `YYYY-MM`, oldest first. */
export function yearOf(today: string): { start: string; months: string[] } {
	const start = dayAfter(today, -364);
	const months: string[] = [];
	for (let month = start.slice(0, 7); month <= today.slice(0, 7); month = dayAfter(`${month}-28`, 4).slice(0, 7)) {
		months.push(month);
	}
	return { start, months };
}

/** Where a week's first day sits, by weekday from Monday: Tailwind sees only whole class names. */
const ROW_STARTS = [
	"row-start-1",
	"row-start-2",
	"row-start-3",
	"row-start-4",
	"row-start-5",
	"row-start-6",
	"row-start-7",
];

/** The weekdays the grid names, as GitHub's: Monday, Wednesday and Friday, the other rows unnamed. */
const NAMED_WEEKDAYS = new Set([1, 3, 5]);

/**
 * The year's days as GitHub's grid: a column per week from Monday, each day shaded by `activityLevel` against the
 * year's dearest day (`app.css`), today ringed, nothing after it. A month's short name tops the week it starts in,
 * linked to its page when it has records, and marked when it is `shown`. The weeks are a list labelled by the
 * section's heading, each day with its date and amount in words, so a screen reader gets every figure; a pointer's
 * hover shows them in a tooltip (`app/usage.js`), which the grid's clip cannot cut. On a narrow screen the newest weeks
 * stay and the oldest are cut off on the left, without a scroll, and the same script hides the name of a month whose
 * week is cut, whose end would show at the edge.
 */
export function YearGrid({
	year,
	today,
	months,
	current,
	shown,
	language,
}: {
	year: readonly UsageReport["days"][number][];
	today: string;
	months: readonly string[];
	current: string;
	shown?: string;
	language: Language;
}) {
	const spent = new Map(year.map((day) => [day.day, day.spent]));
	const most = Math.max(0, ...year.map((day) => day.spent));
	const monthFormat = dateFormat(language, { month: "short", timeZone: "UTC" });
	const weeks: string[][] = [];
	for (let day = yearOf(today).start; day <= today; day = dayAfter(day, 1)) {
		if (weeks.length === 0 || weekdayOf(day) === 0) {
			weeks.push([]);
		}
		weeks[weeks.length - 1]?.push(day);
	}
	return (
		<div class="usage-days">
			<div class="usage-year">
				<ul class="usage-weekdays" aria-hidden="true">
					{[1, 2, 3, 4, 5, 6, 7].map((weekday) => (
						<li>{NAMED_WEEKDAYS.has(weekday) ? weekdayName(weekday, language, "short") : ""}</li>
					))}
				</ul>
				<div class="usage-weeks-clip">
					<ol class="usage-weeks" aria-labelledby="usage-year">
						{weeks.map((week) => {
							const first = week.find((day) => day.endsWith("-01"));
							const month = first?.slice(0, 7);
							const name = first === undefined ? undefined : monthFormat.format(new Date(`${first}T00:00:00Z`));
							return (
								<li class="usage-week">
									<span class="usage-month">
										{month !== undefined && months.includes(month) ? (
											<a
												href={month === current ? "/usage" : `/usage/${month}`}
												aria-label={monthHeading(month, language)}
												aria-current={month === shown ? "page" : undefined}
											>
												{name}
											</a>
										) : (
											name
										)}
									</span>
									<ol class="usage-week-days">
										{week.map((day, index) => {
											const amount = spent.get(day) ?? 0;
											const label = t(language, day === today ? "usageDayToday" : "usageDayAmount", {
												day: dayLabelOf(day, language),
												amount: amountOf(amount, language),
											});
											return (
												<li class={index === 0 ? ROW_STARTS[weekdayOf(day)] : undefined}>
													<span
														class="usage-day"
														role="img"
														aria-label={label}
														data-level={activityLevel(amount, most)}
														data-today={day === today ? "" : undefined}
													/>
												</li>
											);
										})}
									</ol>
								</li>
							);
						})}
					</ol>
				</div>
			</div>
			<p class="usage-key" aria-hidden="true">
				{t(language, "usageLess")}
				{[0, 1, 2, 3, 4].map((level) => (
					<span class="usage-day" data-level={level} />
				))}
				{t(language, "usageMore")}
			</p>
		</div>
	);
}
