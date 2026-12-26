// The usage page's form: the family's limits, each person's cap among them, and, with the deployment's own Cliquet, who
// may have the assistant make apps.

import type { PersonSpend, UsageReport } from "../extensions/usage/usage.ts";
import type { LimitName } from "../extensions/usage/usage-limits.ts";
import { type MessageKey, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { ErrorAlert, Field, Switch } from "./form.tsx";
import { fieldOf, moneyOf } from "./money.ts";
import type { UsageViewProps } from "./usage.tsx";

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
export const personId = (kind: "cap" | "build" | "remove", email: string) =>
	`usage-${kind}-${Buffer.from(email).toString("hex")}`;

/**
 * What starts the name of a person's switch in the limits form, before their address: whether they may have the
 * assistant make apps, `on` or `off`.
 */
export const BUILD_FIELD = "build:";

/** The name of person `email`'s switch in the limits form. */
const buildField = (email: string) => `${BUILD_FIELD}${email}`;

/** A person the page names. */
export type Named = Pick<PersonSpend, "email" | "name">;

/** A person's address, as a hint under their name, unless their name is their address. */
export const addressHint = ({ email, name }: Named) => (name === email ? undefined : email);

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

/**
 * The owner's form: the family's limits, each person's cap, and with `builds` who may make apps. Refused, it shows what
 * was typed, with why under the field.
 */
export function LimitsForm({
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
