// The owner's usage page (`/usage`, `routes/usage.tsx`): what the family's usage costs this month, in dollars, by
// person and by day, the budget alerts the month sent, the earlier months, and the form that sets the owner's limits,
// each person's cap among them, and, with the deployment's own Cliquet, who may have the assistant make apps. An
// earlier month (`/usage/YYYY-MM`) shows its figures alone, since the limits are today's. The owner sees totals by
// person, never anyone's conversations. This month's page ends with the people who can be removed from the family, each
// through a dialog that says what goes and what stays.

import type { Removal, RemovalRefusal, Removed } from "../agent/agent.ts";
import { appName } from "../agent/apps-model.ts";
import type { PersonSpend, UsageReport } from "../agent/usage.ts";
import type { LimitName } from "../agent/usage-limits.ts";
import { type Language, type MessageKey, monthName, t } from "../i18n.ts";
import { dateFormat, weekdayName } from "./dates.ts";
import { ErrorAlert, Field, Switch } from "./form.tsx";
import { CheckIcon, ChevronDownIcon, CircleDollarSignIcon, XIcon } from "./icons.tsx";
import { amountOf, fieldOf, moneyOf } from "./money.ts";

/** The fields of the family's limits, by the limit each sets: the limits form's first, before each person's cap. */
export const LIMIT_FIELDS = ["warnAt", "ceiling", "budget", "familyCap"] as const;

/** What starts the name of a person's cap in the limits form, before their address. */
export const CAP_FIELD = "cap:";

/** The name of person `email`'s cap in the limits form. */
const capField = (email: string) => `${CAP_FIELD}${email}`;

/**
 * The id of person `email`'s cap field, switch or button: their address in hex, a valid id whatever it holds, and
 * theirs alone, so a live update that lists someone ahead of them never moves it, nor what is typed there, to another
 * person's.
 */
const personId = (kind: "cap" | "build" | "remove", email: string) =>
	`usage-${kind}-${Buffer.from(email).toString("hex")}`;

/**
 * What starts the name of a person's switch in the limits form, before their address: whether they may have the
 * assistant make apps, `on` or `off`.
 */
export const BUILD_FIELD = "build:";

/** The name of person `email`'s switch in the limits form. */
const buildField = (email: string) => `${BUILD_FIELD}${email}`;

/** A person the page names. */
type Named = Pick<PersonSpend, "email" | "name">;

/** A person's address, as a hint under their name, unless their name is their address. */
const addressHint = ({ email, name }: Named) => (name === email ? undefined : email);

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
 * The owner's form: the family's limits, each person's cap, and with `builds` who may make apps. Refused, it shows what
 * was typed, with why under the field.
 */
function LimitsForm({
	limits,
	people,
	builds,
	buildsUntold,
	defaults,
	refused,
	typed,
	language,
}: {
	limits: UsageReport["limits"];
	people: readonly PersonSpend[];
} & Pick<UsageViewProps, "builds" | "buildsUntold" | "defaults" | "refused" | "typed" | "language">) {
	const value = (name: string, stored: number | undefined) => typed?.[name] ?? fieldOf(stored, language);
	// The refused field, a limit's own or a person's cap, and what it says under it, the person named.
	const refusal = refused && {
		field: refused.limit === "personCap" ? capField(refused.person ?? "") : refused.limit,
		text: refusalText(
			language,
			refused.limit,
			people.find((person) => person.email === refused.person)?.name ?? refused.person,
		),
	};
	const errorOf = (name: string) => (refusal?.field === name ? refusal.text : undefined);
	// A refusal no field on the page claims, the cap of someone no longer listed, is said at the form's top instead.
	const fields: string[] = [...LIMIT_FIELDS, ...people.map((person) => capField(person.email))];
	const unclaimed = refusal && !fields.includes(refusal.field) ? refusal.text : undefined;
	return (
		// Always on the page, not sent in place of what it edits: live updates wait only while it is unsaved.
		<form class="notes-form" data-live-form hx-post="/usage/limits">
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
						<AmountInput id={`usage-${name}`} name={name} value={value(name, limits[name])} error={errorOf(name)} />
					</Field>
				))}
			</div>
			<fieldset class="grid gap-3">
				<legend class="mb-1.5 text-sm font-medium">{t(language, "usageCaps")}</legend>
				<p class="text-xs text-muted-foreground">{t(language, "usageCapsHint")}</p>
				<div class="grid items-start gap-4 sm:grid-cols-2">
					{people.map((person) => (
						<Field id={personId("cap", person.email)} label={person.name} hint={addressHint(person)}>
							<AmountInput
								id={personId("cap", person.email)}
								name={capField(person.email)}
								value={value(capField(person.email), person.cap)}
								label={t(language, "usageCapOf", { name: person.name })}
								error={errorOf(capField(person.email))}
							/>
						</Field>
					))}
				</div>
			</fieldset>
			{builds !== undefined && (
				<BuildSwitches people={people} builds={builds} untold={buildsUntold} typed={typed} language={language} />
			)}
			<div>
				<button class="btn" data-size="sm" type="submit">
					{t(language, "save")}
				</button>
			</div>
		</form>
	);
}

/** Who may have the assistant make apps, a switch each; `untold` when Cliquet does not know of the last change yet. */
function BuildSwitches({
	people,
	builds,
	untold,
	typed,
	language,
}: {
	people: readonly PersonSpend[];
	builds: Readonly<Record<string, boolean>>;
	untold?: boolean;
	typed?: Record<string, string>;
	language: Language;
}) {
	const isOn = (email: string) => {
		const kept = typed?.[buildField(email)];
		return kept === undefined ? builds[email] !== false : kept === "on";
	};
	return (
		<fieldset class="grid gap-3">
			<legend class="mb-1.5 text-sm font-medium">{t(language, "usageBuilds")}</legend>
			<p class="text-xs text-muted-foreground">{t(language, "usageBuildsHint")}</p>
			{/* A status, not an alert: the choice is saved, so live updates need not wait for it. */}
			{untold === true && (
				<div class="alert" role="status">
					<section>{t(language, "usageBuildsUntold")}</section>
				</div>
			)}
			<div class="grid items-start gap-4 sm:grid-cols-2">
				{people.map((person) => (
					<BuildSwitch person={person} on={isOn(person.email)} language={language} />
				))}
			</div>
		</fieldset>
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
 * Whether person `person` may have the assistant make apps: a switch, saved with the limits form. Its hidden `off`
 * comes first under the same name, so an unticked switch still says so, the form's last value being the one read.
 */
function BuildSwitch({ person, on, language }: { person: PersonSpend; on: boolean; language: Language }) {
	const id = personId("build", person.email);
	const hint = addressHint(person);
	return (
		<div class="grid gap-1">
			<input type="hidden" name={buildField(person.email)} value="off" />
			<label class="flex items-center gap-2 text-sm" for={id}>
				<Switch id={id} name={buildField(person.email)} value="on" on={on} />
				{t(language, "usageBuildOf", { name: person.name })}
			</label>
			{/* Under the label's words, past the switch. */}
			{hint !== undefined && <p class="ps-10 text-xs text-muted-foreground">{hint}</p>}
		</div>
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

/** Where the dialog that removes a person is on the page: outside its content, which live updates send again. */
const REMOVAL_ID = "usage-removal";

/**
 * Those who can be removed from the family, a button each that opens the dialog and does nothing else: app/usage.js
 * opens it once what it says of that person came back.
 */
function Removable({ people, language }: { people: readonly Named[]; language: Language }) {
	return (
		<section class="note-section" aria-labelledby="usage-remove">
			<h2 id="usage-remove" class="library-title" tabindex={-1}>
				{t(language, "usageRemove")}
			</h2>
			<p class="text-xs text-muted-foreground">{t(language, "usageRemoveHint")}</p>
			<ul class="divide-y rounded-lg border">
				{people.map(({ email, name }) => (
					<li class="flex items-center gap-3 px-3 py-2">
						<span class="flex min-w-0 flex-1 flex-col text-sm">
							<span class="truncate">{name}</span>
							{name !== email && <span class="truncate text-xs text-muted-foreground">{email}</span>}
						</span>
						<button
							class="btn"
							id={personId("remove", email)}
							data-variant="outline"
							data-size="sm"
							type="button"
							aria-haspopup="dialog"
							aria-label={t(language, "usageRemoveOf", { name })}
							hx-get={`/usage/removal?email=${encodeURIComponent(email)}`}
							hx-target={`#${REMOVAL_ID}`}
							hx-swap="innerHTML"
						>
							{t(language, "usageRemoveOpen")}
						</button>
					</li>
				))}
			</ul>
		</section>
	);
}

/** The dialog that removes a person, empty until a button of the page fills it with that person's (`RemovalView`). */
export function RemovalDialog() {
	return (
		<dialog
			id={REMOVAL_ID}
			class="dialog"
			role="alertdialog"
			aria-labelledby="usage-removal-title"
			aria-describedby="usage-removal-detail"
		/>
	);
}

/** Why each person who is not removed is not, for the owner. */
const REMOVAL_REFUSALS: Record<RemovalRefusal, MessageKey> = {
	owner: "usageRemoveOwner",
	appsAccount: "usageRemoveAppsAccount",
	family: "usageRemoveFamily",
	unknown: "usageRemoveUnknown",
};

/** `count` things in a line's words, `one` or `many`; no line for none. */
function counted(language: Language, count: number, one: MessageKey, many: MessageKey): string[] {
	return count === 0 ? [] : [t(language, count === 1 ? one : many, { count })];
}

/** A part of what a removal does, a title over its lines; nothing without a line. */
function RemovalPart({ title, lines }: { title: string; lines: readonly string[] }) {
	if (lines.length === 0) {
		return null;
	}
	return (
		<div class="grid gap-1">
			<h3 class="font-medium">{title}</h3>
			<ul class="list-disc ps-5 text-muted-foreground">
				{lines.map((line) => (
					<li class="break-words">{line}</li>
				))}
			</ul>
		</div>
	);
}

/**
 * The dialog's content for the person at `email`: what removing them deletes, what the family loses, what becomes the
 * owner's and what stays, then their address to type again, which the route checks. `mistyped` is what was typed that
 * is not it, shown again. When they are not removed, it says why, with nothing to confirm.
 */
export function RemovalView({
	email,
	removal,
	mistyped,
	language,
}: {
	email: string;
	removal: Removal;
	mistyped?: string;
	language: Language;
}) {
	if (removal.refused !== undefined) {
		return (
			<div>
				<header>
					<h2 id="usage-removal-title" class="break-words">
						{t(language, "usageRemoveRefused", { email })}
					</h2>
					<p id="usage-removal-detail">{t(language, REMOVAL_REFUSALS[removal.refused])}</p>
				</header>
				<footer>
					<button class="btn" data-variant="outline" type="button" data-dialog-close>
						{t(language, "close")}
					</button>
				</footer>
			</div>
		);
	}
	const { name, conversations, notes, projects, schedules, apps } = removal;
	const refused = mistyped !== undefined;
	return (
		<div>
			<header>
				<h2 id="usage-removal-title" class="break-words">
					{t(language, "usageRemoveTitle", { name })}
				</h2>
				<p id="usage-removal-detail" class="break-words">
					{t(language, "usageRemoveDetail", { email })}
				</p>
			</header>
			{/* Scrolls on its own, so the field and the buttons under it stay in sight on a phone: what may be cut there
			    comes last. */}
			<section class="grid gap-3 overflow-y-auto text-sm">
				<p class="break-words">{t(language, "usageRemoveSignIn", { name })}</p>
				<RemovalPart
					title={t(language, "usageRemoveDeleted")}
					lines={[
						...counted(language, conversations.private, "usageRemoveChatsOne", "usageRemoveChatsMany"),
						...counted(language, notes, "usageRemoveNotesOne", "usageRemoveNotesMany"),
						...counted(language, projects, "usageRemoveProjectsOne", "usageRemoveProjectsMany"),
						...counted(language, schedules.own, "usageRemoveTasksOne", "usageRemoveTasksMany"),
						...counted(language, apps.own, "usageRemoveAppsOne", "usageRemoveAppsMany"),
						t(language, "usageRemoveRest"),
					]}
				/>
				<RemovalPart title={t(language, "usageRemoveLost")} lines={apps.shared.map(appName)} />
				<RemovalPart
					title={t(language, "usageRemoveYours")}
					lines={[
						...counted(language, conversations.shared, "usageRemoveSharedOne", "usageRemoveSharedMany"),
						...counted(language, schedules.family, "usageRemoveFamilyTasksOne", "usageRemoveFamilyTasksMany"),
					]}
				/>
				<RemovalPart
					title={t(language, "usageRemoveStays")}
					lines={[t(language, "usageRemoveStaysName"), t(language, "usageRemoveStaysSpend")]}
				/>
			</section>
			<form
				id="usage-removal-form"
				class="grid gap-1.5"
				hx-post="/usage/removal"
				hx-target={`#${REMOVAL_ID}`}
				hx-swap="innerHTML"
				hx-disabled-elt="#usage-removal-confirm"
			>
				<input type="hidden" name="email" value={email} />
				<label class="label block break-words" for="usage-removal-typed">
					{t(language, "usageRemoveType", { email })}
				</label>
				<input
					class="input"
					id="usage-removal-typed"
					name="confirm"
					type="text"
					inputmode="email"
					autocomplete="off"
					autocapitalize="off"
					spellcheck={false}
					required
					autofocus
					value={mistyped}
					aria-invalid={refused ? "true" : undefined}
					aria-describedby={refused ? "usage-removal-error" : undefined}
				/>
				{refused && (
					<p id="usage-removal-error" class="text-sm break-words text-destructive">
						{t(language, "usageRemoveMismatch", { email })}
					</p>
				)}
			</form>
			<footer>
				<button class="btn" data-variant="outline" type="button" data-dialog-close>
					{t(language, "cancel")}
				</button>
				<button
					class="btn"
					id="usage-removal-confirm"
					data-variant="destructive"
					type="submit"
					form="usage-removal-form"
				>
					{t(language, "usageRemoveConfirm")}
				</button>
			</footer>
		</div>
	);
}

/**
 * What a removal did, sent beside the page's content: a toast, since the live updates that follow a removal would take
 * a line of the page away at once. It stays until it is closed.
 */
export function RemovedNotice({ name, removed, language }: { name: string; removed: Removed; language: Language }) {
	return (
		<div hx-swap-oob="beforeend:#toaster">
			<div class="toast" data-category="success" data-duration="-1">
				<div class="toast-content" role="status" aria-atomic="true">
					<CheckIcon />
					<section>
						<h2>{t(language, "usageRemoved", { name })}</h2>
						<p>
							{[
								t(language, "usageRemovedDetail"),
								...(removed.stopping ? [t(language, "usageRemovedStopping")] : []),
								...(removed.appsPending ? [t(language, "usageRemovedApps")] : []),
							].join(" ")}
						</p>
					</section>
					<footer>
						<button
							class="btn"
							data-variant="ghost"
							data-size="icon-sm"
							type="button"
							aria-label={t(language, "close")}
						>
							<XIcon />
						</button>
					</footer>
				</div>
			</div>
		</div>
	);
}
