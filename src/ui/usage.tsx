// The owner's usage page (`/usage`, `routes/usage.tsx`): what the family's usage costs this month, in dollars, by
// person and by day (`usage-year.tsx`), the budget alerts the month sent, the earlier months, and the form that sets
// the owner's limits (`usage-limits.tsx`). An earlier month (`/usage/YYYY-MM`) shows its figures alone, since the
// limits are today's. The owner sees totals by person, never anyone's conversations. This month's page ends with the
// people who can be removed from the family (`usage-removal.tsx`).

import type { PersonSpend, UsageReport } from "../extensions/usage/usage.ts";
import type { LimitName } from "../extensions/usage/usage-limits.ts";
import { type MessageKey, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { dateFormat } from "./dates.ts";
import { CheckIcon, ChevronDownIcon, CircleDollarSignIcon } from "./icons.tsx";
import { amountOf, moneyOf } from "./money.ts";
import { addressHint, LimitsForm, type Named } from "./usage-limits.tsx";
import { Removable } from "./usage-removal.tsx";
import { monthHeading, YearGrid } from "./usage-year.tsx";

/** How the month stands against the budget: green, amber from its 80% (as the budget's alert), red from its 100%. */
export type SpendLevel = "ok" | "near" | "over";

/** How `spent` stands against `limit`, the budget: from 80% of it amber, from 100% red. */
export function spendLevel(spent: number, limit: number): SpendLevel {
	if (spent >= limit) {
		return "over";
	}
	return spent >= limit * 0.8 ? "near" : "ok";
}

/** A limit's share used, in whole percent: the budget's line, which says it beside the bar's colour, and a cap's. */
function percentOf(spent: number, limit: number): number {
	return limit > 0 ? Math.floor((spent / limit) * 100) : 100;
}

/**
 * The budget's bar, `value` out of `max`: a native meter, which needs no inline style, coloured by `level` in the
 * palette (`app.css`) rather than by the browser from the meter's own low and high.
 */
function Bar({ value, max, label, level }: { value: number; max: number; label: string; level: SpendLevel }) {
	return (
		<meter
			class="usage-bar"
			min={0}
			max={max > 0 ? max : 1}
			value={Math.min(value, max)}
			data-level={level}
			aria-label={label}
		/>
	);
}

/** What the page shows, and the limits form when it is this month's: the content its stream and its changes send. */
export type UsageViewProps = {
	report: UsageReport;
	/** Everyone the owner may cap, a cap's field each in the limits form, this month only. An earlier month has none. */
	people?: readonly PersonSpend[];
	/**
	 * Whether each of `people` may have the assistant make apps, by address, with the deployment's own Cliquet alone: a
	 * switch each in the limits form.
	 */
	builds?: Readonly<Record<string, boolean>>;
	/** Whether a change of who may make apps was kept but Cliquet could not be told, which its switches say. */
	buildsUntold?: boolean;
	/** Everyone the owner may ask to remove from the family, this month only. */
	removable?: readonly Named[];
	/** This month, `YYYY-MM`, whose page is `/usage`. */
	current: string;
	/** The months with records, newest first: the heading's menu and the grid's month names link them. */
	months: readonly string[];
	/** What each day of the year `yearOf(report.today)` spans cost, the days with records only. */
	year: readonly UsageReport["days"][number][];
	/** The warning's and the ceiling's defaults, which an empty field goes back to. */
	defaults: { warnAt: number; ceiling: number };
	language: Language;
	timeZone: string;
	/** A refused change: which limit, and whose cap for a person's. Its field says why, under it. */
	refused?: { limit: LimitName; person?: string };
	/** What was typed in the refused form, every field of it, shown again in place of the stored limits. */
	typed?: Record<string, string>;
};

/**
 * The usage page's content: the month's alerts and total, who spent it, the year by day, the limits' form, and those
 * who can be removed from the family.
 */
export function UsageView(props: UsageViewProps) {
	const { report, people, removable = [], current, months, year, language, timeZone } = props;
	const now = report.month === current;
	const alertDay = dateFormat(language, { day: "numeric", month: "long", timeZone });
	return (
		<div class="notes">
			{report.alerts.map((alert) => (
				<div class="alert" role="status">
					<CircleDollarSignIcon />
					<h2>
						{t(language, now ? "usageAlertNow" : "usageAlertThen", {
							level: alert.level,
							day: alertDay.format(alert.at),
						})}
					</h2>
				</div>
			))}

			<section class="note-section" aria-labelledby="usage-month">
				<MonthHeading
					month={report.month}
					pages={[...new Set([current, ...months])].sort().reverse()}
					current={current}
					language={language}
				/>
				<MonthTotals report={report} now={now} language={language} />
			</section>

			<section class="note-section" aria-labelledby="usage-people">
				<h2 id="usage-people" class="library-title">
					{t(language, "usageByPerson")}
				</h2>
				<PeopleTable report={report} now={now} language={language} />
			</section>

			<section class="note-section" aria-labelledby="usage-year">
				<h2 id="usage-year" class="library-title">
					{t(language, "usageYear")}
				</h2>
				<YearGrid
					year={year}
					today={report.today}
					months={months}
					current={current}
					shown={now ? undefined : report.month}
					language={language}
				/>
			</section>

			{people !== undefined && (
				<section class="note-section" aria-labelledby="usage-limits">
					<h2 id="usage-limits" class="library-title">
						{t(language, "usageLimits")}
					</h2>
					<LimitsForm {...props} limits={report.limits} people={people} />
				</section>
			)}

			{removable.length > 0 && <Removable people={removable} language={language} />}

			<p class="text-xs text-muted-foreground">{t(language, "usageEstimate")}</p>
		</div>
	);
}

/** What the month cost, large, and, when it is this one, how that stands against the limits, which are today's. */
function MonthTotals({ report, now, language }: { report: UsageReport; now: boolean; language: Language }) {
	const { budget, familyCap } = report.limits;
	return (
		<>
			<p class="usage-total">
				<span class="usage-amount">{amountOf(report.total, language)}</span>
				<span class="text-sm text-muted-foreground">{t(language, now ? "usageTotalNow" : "usageTotalThen")}</span>
			</p>
			{now && budget !== undefined && (
				<div class="grid gap-1.5">
					<p class="text-sm">
						{t(language, "usageBudgetLine", {
							amount: moneyOf(budget, language),
							percent: percentOf(report.total, budget),
						})}
					</p>
					<Bar
						value={report.total}
						max={budget}
						level={spendLevel(report.total, budget)}
						label={t(language, "usageBudget")}
					/>
				</div>
			)}
			{now && familyCap !== undefined && (
				<p class="text-sm">{t(language, "usageCapLine", { amount: moneyOf(familyCap, language) })}</p>
			)}
			{now && budget === undefined && familyCap === undefined && (
				<p class="text-sm text-muted-foreground">{t(language, "usageNoLimits")}</p>
			)}
		</>
	);
}

/**
 * Who spent what in the month, most first, then the people who left, on one line, and the family's own requests, when
 * there are any: only who spent, since the caps are set in the limits form. This month, a capped row says its share of
 * the cap under the amount; an earlier month's do not, since the caps are today's.
 */
function PeopleTable({ report, now, language }: { report: UsageReport; now: boolean; language: Language }) {
	const rows: { name: string; hint?: string; spent: number; cap?: number; share?: MessageKey }[] = report.people.map(
		(person) => ({
			name: person.name,
			hint: addressHint(person),
			spent: person.spent,
			cap: now ? person.cap : undefined,
			share: "usageCapShare",
		}),
	);
	if (report.left !== undefined && report.left > 0) {
		rows.push({ name: t(language, "usageLeftRow"), spent: report.left });
	}
	if (report.family > 0) {
		rows.push({
			name: t(language, "usageFamilyRow"),
			hint: t(language, "usageFamilyRowHint"),
			spent: report.family,
			cap: now ? report.limits.familyCap : undefined,
			share: "usageFamilyCapShare",
		});
	}
	if (now && rows.length === 0) {
		return <p class="text-sm text-muted-foreground">{t(language, "spendNone")}</p>;
	}
	return (
		<div class="table-container">
			<table class="table usage-table">
				<thead>
					<tr>
						<th>{t(language, "usagePerson")}</th>
						<th class="text-end">{t(language, "usageSpent")}</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => (
						<tr>
							<td>
								<span class="usage-person">
									<span class="truncate">{row.name}</span>
									{row.hint !== undefined && <span class="truncate text-xs text-muted-foreground">{row.hint}</span>}
								</span>
							</td>
							<td class="text-end align-top tabular-nums">
								<span class="flex flex-col items-end">
									{amountOf(row.spent, language)}
									{row.cap !== undefined && row.share !== undefined && (
										<span class="text-xs whitespace-normal text-muted-foreground sm:whitespace-nowrap">
											{t(language, row.share, { percent: percentOf(row.spent, row.cap) })}
										</span>
									)}
								</span>
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

/**
 * The shown month's name as the page's heading, which opens a menu of every month with records, `pages`, newest first,
 * the shown one marked. The year's grid links those it spans, by their names.
 */
function MonthHeading({
	month,
	pages,
	current,
	language,
}: {
	month: string;
	pages: readonly string[];
	current: string;
	language: Language;
}) {
	const href = (page: string) => (page === current ? "/usage" : `/usage/${page}`);
	return (
		// Spans, not divs: a heading holds phrasing content only.
		<h2 class="library-title usage-heading">
			<span class="dropdown-menu">
				<button
					type="button"
					class="btn"
					data-variant="ghost"
					id="usage-month-trigger"
					aria-haspopup="menu"
					aria-controls="usage-month-menu"
					aria-expanded="false"
				>
					<span id="usage-month">{monthHeading(month, language)}</span>
					<ChevronDownIcon />
				</button>
				<span data-popover id="usage-month-popover" aria-hidden="true" data-align="start">
					<span role="menu" id="usage-month-menu" aria-labelledby="usage-month-trigger">
						{pages.map((page) => (
							<a role="menuitem" href={href(page)} aria-current={page === month ? "page" : undefined}>
								{monthHeading(page, language)}
								{page === month && <CheckIcon />}
							</a>
						))}
					</span>
				</span>
			</span>
		</h2>
	);
}
