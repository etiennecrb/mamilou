// The owner's usage page (`/usage`, `routes/usage.tsx`): what the family's usage costs this month, in dollars, by person
// and by day, the budget alerts the month sent, the earlier months, and the form that sets the owner's limits, each
// person's cap among them. An earlier month (`/usage/YYYY-MM`) shows its figures alone, since the limits are today's.
// The owner sees totals by person, never anyone's conversations.

import type { LimitName, PersonSpend, UsageReport } from "../agent/usage.ts";
import { type Language, type MessageKey, monthName, t } from "../i18n.ts";
import { Field } from "./connectors.tsx";
import { dateFormat, weekdayName } from "./dates.ts";
import { CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, CircleDollarSignIcon } from "./icons.tsx";
import { amountOf, fieldOf, moneyOf } from "./money.ts";
import { ErrorAlert } from "./notes.tsx";

/** The fields of the family's limits, by the limit each sets: the limits form's first, before each person's cap. */
export const LIMIT_FIELDS = ["warnAt", "ceiling", "budget", "familyCap"] as const;

/** What starts the name of a person's cap in the limits form, before their address. */
export const CAP_FIELD = "cap:";

/** The name of person `email`'s cap in the limits form. */
const capField = (email: string) => `${CAP_FIELD}${email}`;

/**
 * The id of person `email`'s cap field: their address in hex, a valid id whatever it holds, and theirs alone, so a live
 * update that lists someone ahead of them never moves it, nor what is typed there, to another person's field.
 */
const capId = (email: string) => `usage-cap-${Buffer.from(email).toString("hex")}`;

/** A person's address, as a hint under their name, unless their name is their address. */
const addressHint = (person: PersonSpend) => (person.name === person.email ? undefined : person.email);

/** What a refusal of each limit says, in the page's own words. */
const REFUSALS: Record<LimitName, MessageKey> = {
	warnAt: "usageBadWarnAt",
	ceiling: "usageBadCeiling",
	budget: "usageBadBudget",
	familyCap: "usageBadFamilyCap",
	personCap: "usageBadPersonCap",
};

/** What the page says of limit `limit` refused, person `name`'s cap for a person's. */
function refusalText(language: Language, limit: LimitName, name?: string): string {
	return t(language, REFUSALS[limit], { name: name ?? "" });
}

/** A month, `YYYY-MM`, as a heading or a link writes it: "December 2026", "Décembre 2026". */
function monthHeading(month: string, language: Language): string {
	const name = monthName(month, language, { year: true });
	return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Without a cap, a person's month turns amber from this many dollars, and red from SPEND_OVER. */
export const SPEND_NEAR = 5;
/** Without a cap, a person's month turns red from this many dollars. */
export const SPEND_OVER = 20;

/** How a spend stands: green, amber past a limit's 80% (as the budget's alert), red from its 100%. */
export type SpendLevel = "ok" | "near" | "over";

/**
 * How `spent` stands against `limit`, a cap or the budget: from 80% of it amber, from 100% red. Without one, against
 * SPEND_NEAR and SPEND_OVER dollars.
 */
export function spendLevel(spent: number, limit?: number): SpendLevel {
	const [near, over] = limit === undefined ? [SPEND_NEAR, SPEND_OVER] : [limit * 0.8, limit];
	if (spent >= over) {
		return "over";
	}
	return spent >= near ? "near" : "ok";
}

/** A limit's share used, in whole percent: what the text beside its bar says, so the colour is never the only sign. */
function percentOf(spent: number, limit: number): number {
	return limit > 0 ? Math.floor((spent / limit) * 100) : 100;
}

/**
 * A bar for `value` out of `max`: a native meter, which needs no inline style, coloured by `level` (`app.css`). The
 * meter's own low and high are not used: it clamps them to its maximum, which for a person is the biggest spender's
 * bar, not their cap.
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
	/** This month, `YYYY-MM`, whose page is `/usage`. */
	current: string;
	/** The months with records, newest first: the heading's menu and arrows, and the grid's month names, link them. */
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

export function UsageView({
	report,
	people,
	current,
	months,
	defaults,
	language,
	timeZone,
	year,
	refused,
	typed,
}: UsageViewProps) {
	const now = report.month === current;
	const { limits } = report;
	const alertDay = dateFormat(language, { day: "numeric", month: "long", timeZone });
	const pages = [...new Set([current, ...months])].sort().reverse();
	const shown = pages.indexOf(report.month);
	const value = (name: string, stored: number | undefined) => typed?.[name] ?? fieldOf(stored, language);
	// The refused field, a limit's own or a person's cap, and what it says under it, the person named.
	const refusal = refused && {
		field: refused.limit === "personCap" ? capField(refused.person ?? "") : refused.limit,
		text: refusalText(
			language,
			refused.limit,
			people?.find((person) => person.email === refused.person)?.name ?? refused.person,
		),
	};
	const errorOf = (name: string) => (refusal?.field === name ? refusal.text : undefined);
	// A refusal no field on the page claims, the cap of someone no longer listed, is said at the form's top instead.
	const fields: string[] = [...LIMIT_FIELDS, ...(people ?? []).map((person) => capField(person.email))];
	const unclaimed = refusal && !fields.includes(refusal.field) ? refusal.text : undefined;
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
					pages={pages}
					previous={pages[shown + 1]}
					next={shown > 0 ? pages[shown - 1] : undefined}
					current={current}
					language={language}
				/>
				<p class="usage-total">
					<span class="usage-amount">{amountOf(report.total, language)}</span>
					<span class="text-sm text-muted-foreground">{t(language, now ? "usageTotalNow" : "usageTotalThen")}</span>
				</p>
				{now && limits.budget !== undefined && (
					<div class="grid gap-1.5">
						<p class="text-sm">
							{t(language, "usageBudgetLine", {
								amount: moneyOf(limits.budget, language),
								percent: percentOf(report.total, limits.budget),
							})}
						</p>
						<Bar
							value={report.total}
							max={limits.budget}
							level={spendLevel(report.total, limits.budget)}
							label={t(language, "usageBudget")}
						/>
					</div>
				)}
				{now && limits.familyCap !== undefined && (
					<p class="text-sm">{t(language, "usageCapLine", { amount: moneyOf(limits.familyCap, language) })}</p>
				)}
				{now && limits.budget === undefined && limits.familyCap === undefined && (
					<p class="text-sm text-muted-foreground">{t(language, "usageNoLimits")}</p>
				)}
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
					<form class="notes-form" data-note-form hx-post="/usage/limits">
						<ErrorAlert error={unclaimed} />
						<p class="text-xs text-muted-foreground">{t(language, "usageLimitsHint")}</p>
						<div class="grid items-start gap-4 sm:grid-cols-2">
							{LIMIT_FIELDS.map((name) => (
								<Field
									id={`usage-${name}`}
									label={t(language, LIMIT_COPY[name].label)}
									hint={t(language, LIMIT_COPY[name].hint, {
										amount: moneyOf(name === "warnAt" ? defaults.warnAt : defaults.ceiling, language),
									})}
								>
									<AmountInput
										id={`usage-${name}`}
										name={name}
										value={value(name, limits[name])}
										error={errorOf(name)}
									/>
								</Field>
							))}
						</div>
						<fieldset class="grid gap-3">
							<legend class="mb-1.5 text-sm font-medium">{t(language, "usageCaps")}</legend>
							<p class="text-xs text-muted-foreground">{t(language, "usageCapsHint")}</p>
							<div class="grid items-start gap-4 sm:grid-cols-2">
								{people.map((person) => (
									<Field id={capId(person.email)} label={person.name} hint={addressHint(person)}>
										<AmountInput
											id={capId(person.email)}
											name={capField(person.email)}
											value={value(capField(person.email), person.cap)}
											label={t(language, "usageCapOf", { name: person.name })}
											error={errorOf(capField(person.email))}
										/>
									</Field>
								))}
							</div>
						</fieldset>
						<div>
							<button class="btn" data-size="sm" type="submit">
								{t(language, "save")}
							</button>
						</div>
					</form>
				</section>
			)}

			<p class="text-xs text-muted-foreground">{t(language, "usageEstimate")}</p>
		</div>
	);
}

/** Each limit's label and hint on the page. */
const LIMIT_COPY: Record<(typeof LIMIT_FIELDS)[number], { label: MessageKey; hint: MessageKey }> = {
	warnAt: { label: "usageWarnAt", hint: "usageWarnAtHint" },
	ceiling: { label: "usageCeiling", hint: "usageCeilingHint" },
	budget: { label: "usageBudget", hint: "usageBudgetHint" },
	familyCap: { label: "usageFamilyCap", hint: "usageFamilyCapHint" },
};

/**
 * An amount in dollars, typed with decimals, a comma too: text, since a number field refuses a French comma. Refused,
 * with its `error`: marked invalid, the error right under it, and focused once htmx swaps it in, which brings it into
 * view in a long form.
 */
function AmountInput({
	id,
	name,
	value,
	label,
	error,
}: {
	id: string;
	name: string;
	value: string;
	label?: string;
	error?: string;
}) {
	const refused = error !== undefined;
	return (
		<>
			<input
				class="input"
				id={id}
				name={name}
				type="text"
				inputmode="decimal"
				autocomplete="off"
				value={value}
				aria-label={label}
				aria-invalid={refused ? "true" : undefined}
				aria-describedby={refused ? `${id}-error` : undefined}
				autofocus={refused}
			/>
			{refused && (
				<p id={`${id}-error`} class="text-sm text-destructive">
					{error}
				</p>
			)}
		</>
	);
}

/**
 * Who spent what in the month, most first, and the family's own requests when there are any, each with a bar against
 * the month's biggest spender, coloured by `spendLevel`. This month, a capped row says its share of the cap in words
 * under the amount, and its cap colours its bar; an earlier month's bars go by dollars alone, since the caps are
 * today's. Only who spent is listed: the caps themselves are set in the limits form.
 */
function PeopleTable({ report, now, language }: { report: UsageReport; now: boolean; language: Language }) {
	const rows: { name: string; hint?: string; spent: number; cap?: number; share: MessageKey }[] = report.people.map(
		(person) => ({
			name: person.name,
			hint: addressHint(person),
			spent: person.spent,
			cap: now ? person.cap : undefined,
			share: "usageCapShare",
		}),
	);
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
	const most = Math.max(...rows.map((row) => row.spent));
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
									<Bar
										value={row.spent}
										max={most}
										level={spendLevel(row.spent, row.cap)}
										label={t(language, "usageSpentBy", { name: row.name })}
									/>
								</span>
							</td>
							<td class="text-end align-top tabular-nums">
								<span class="flex flex-col items-end">
									{amountOf(row.spent, language)}
									{row.cap !== undefined && (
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

/** A day's level of the activity grid: 0 for nothing spent, then 1 to 4 by quarters of the month's dearest day, `most`. */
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
 * section's heading, each day with its date and amount in words, so a screen reader gets every figure. On a narrow
 * screen the newest weeks stay and the oldest are cut off on the left, without a scroll.
 */
function YearGrid({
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
														title={label}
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

/**
 * The shown month's name as the page's heading, which opens a menu of every month with records, `pages`, newest first,
 * the shown one marked; beside it, arrows to the month with records before it and after it, none past either end.
 */
function MonthHeading({
	month,
	pages,
	previous,
	next,
	current,
	language,
}: {
	month: string;
	pages: readonly string[];
	previous?: string;
	next?: string;
	current: string;
	language: Language;
}) {
	const href = (page: string) => (page === current ? "/usage" : `/usage/${page}`);
	return (
		<div class="usage-heading">
			{/* Spans, not divs: a heading holds phrasing content only. */}
			<h2 class="library-title">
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
			{previous !== undefined && (
				<a
					class="btn"
					data-variant="ghost"
					data-size="icon-sm"
					href={href(previous)}
					aria-label={t(language, "usagePrevious")}
					title={t(language, "usagePrevious")}
				>
					<ChevronLeftIcon />
				</a>
			)}
			{next !== undefined && (
				<a
					class="btn"
					data-variant="ghost"
					data-size="icon-sm"
					href={href(next)}
					aria-label={t(language, "usageNext")}
					title={t(language, "usageNext")}
				>
					<ChevronRightIcon />
				</a>
			)}
		</div>
	);
}
