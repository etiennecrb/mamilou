// The owner's connectors page (`/connectors`) and a server's review (`/connectors/reviews/:id`): the catalog
// (`agent/catalog.ts`), which only the owner reaches. Every change posts and answers with the page's content, which
// htmx morphs into `#notes-main` as the page's other changes are (its target and swap are inherited), and the page's
// stream sends again as the catalog changes; a mode's select and a default's switch post on change and answer nothing,
// since they already show what they say.

import type { Child } from "hono/jsx";
import { ADDRESS_MAX } from "../agent/address.ts";
import {
	type AddedRow,
	type BuiltInRow,
	CALENDAR_ID_MAX,
	type CatalogPage,
	type CatalogProblem,
	CLIENT_MAX,
	CONNECTOR_LABEL_MAX,
	CONNECTOR_SENTENCE_MAX,
	KEY_HEADER_MAX,
	KEY_MAX,
	KEY_PREFIX_MAX,
	MODES_LISTED,
	type Mode,
	type Review,
	type ReviewChanges,
	type ToolRow,
	takesAddress,
	waitsForSignIn,
} from "../agent/catalog.ts";
import { connectorCopy, type PersonalWays, personalOf } from "../agent/connectors.ts";
import type { ToolLabels } from "../agent/tool-labels.ts";
import { type Language, type MessageKey, t } from "../i18n.ts";
import { EmptyState } from "./empty.tsx";
import { ConnectorIcon, PlugIcon, RotateCcwIcon, TrashIcon } from "./icons.tsx";
import { ActionsMenu } from "./menu.tsx";
import { ErrorAlert, Fold } from "./notes.tsx";
import { toolLabel } from "./tool-name.ts";

/** What the page says of a refusal. */
const PROBLEMS: Record<CatalogProblem, MessageKey> = {
	notAddress: "catalogNotAddress",
	notHttps: "catalogNotHttps",
	notPublic: "catalogNotPublic",
	noLabel: "catalogNoLabel",
	noSentence: "catalogNoSentence",
	badKey: "catalogBadKey",
	noConnectorKey: "catalogNoConnectorKey",
	unreachable: "catalogUnreachable",
	tooLarge: "catalogTooLarge",
	noTools: "catalogNoTools",
	gone: "catalogGone",
	noAppUrl: "catalogNoAppUrl",
	notConnected: "catalogNotConnected",
	notSignedIn: "catalogNotSignedIn",
	signInRefused: "catalogSignInRefused",
	keyRefused: "catalogKeyRefused",
	keyHeld: "catalogKeyHeld",
};

/** Refusal `problem` as the page says it. */
export function problemText(language: Language, problem: CatalogProblem): string {
	return t(language, PROBLEMS[problem]);
}

const MODE_LABELS: Record<Mode, MessageKey> = {
	always: "modeAlways",
	auto: "modeAuto",
	ask: "modeAsk",
	never: "modeNever",
};

/** Mode `mode` as the connectors' page and Settings name it. */
export function modeText(language: Language, mode: Mode): string {
	return t(language, MODE_LABELS[mode]);
}

/** A mode's choice: on the page it posts at once, in a review it is the form's field `mode:<tool>`. */
function ModeSelect({
	tool,
	field,
	mode,
	label,
	language,
}: {
	tool: string;
	field?: string;
	mode: Mode;
	label: string;
	language: Language;
}) {
	const posts = field === undefined;
	return (
		<select
			class="select w-auto shrink-0"
			name={field ?? "mode"}
			aria-label={t(language, "catalogModeOf", { tool: label })}
			hx-post={posts ? "/connectors/modes" : undefined}
			hx-vals={posts ? JSON.stringify({ tool }) : undefined}
			hx-trigger={posts ? "change" : undefined}
			hx-swap={posts ? "none" : undefined}
		>
			{MODES_LISTED.map((value) => (
				<option value={value} selected={value === mode}>
					{modeText(language, value)}
				</option>
			))}
		</select>
	);
}

/** A tool's line: what the interface calls it, its name, and its mode, or that its own card asks. */
function ToolLine({ row, labels, language }: { row: ToolRow; labels?: ToolLabels; language: Language }) {
	const label = toolLabel(language, row.name, labels);
	return (
		<li class="connector-tool">
			<div class="flex min-w-0 flex-1 flex-col">
				<span class="text-sm">{label}</span>
				<code class="text-xs break-all text-muted-foreground">{row.name}</code>
			</div>
			{row.closed ? (
				<span class="text-xs text-muted-foreground">{t(language, "catalogClosed")}</span>
			) : (
				<ModeSelect tool={row.name} mode={row.mode} label={label} language={language} />
			)}
		</li>
	);
}

/** A connector's tools, folded, with their modes. */
function ToolsFold({
	id,
	rows,
	labels,
	language,
}: {
	id: string;
	rows: readonly ToolRow[];
	labels?: ToolLabels;
	language: Language;
}) {
	if (rows.length === 0) {
		return null;
	}
	return (
		<Fold id={`${id}-tools`} label={t(language, "catalogTools", { count: rows.length })}>
			<p class="text-xs text-muted-foreground">{t(language, "catalogModesHint")}</p>
			<ul class="connector-tools">
				{rows.map((row) => (
					<ToolLine row={row} labels={labels} language={language} />
				))}
			</ul>
		</Fold>
	);
}

/** A switch that posts at once: its answer swaps in when `swap` says so, and changes nothing on the page otherwise. */
function PostSwitch({
	field,
	post,
	on,
	label,
	swap = false,
}: {
	field: string;
	post: string;
	on: boolean;
	label: string;
	swap?: boolean;
}) {
	return (
		<label class="flex items-center gap-2 text-sm" for={field}>
			<input
				id={field}
				class="input"
				type="checkbox"
				// biome-ignore lint/a11y/useAriaPropsForRole: Basecoat's switch is a native checkbox, whose checked state is the switch's.
				role="switch"
				name="on"
				checked={on}
				hx-post={post}
				hx-trigger="change"
				{...(swap ? {} : { "hx-swap": "none" })}
			/>
			{label}
		</label>
	);
}

/** A connector's default for anyone who never chose: a switch that posts at once. */
function DefaultSwitch({ id, post, on, language }: { id: string; post: string; on: boolean; language: Language }) {
	return <PostSwitch field={`${id}-default`} post={post} on={on} label={t(language, "catalogDefault")} />;
}

/** One input of a form, with its label and an optional hint under it. */
export function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: Child }) {
	return (
		<div class="schedule-field">
			<label class="label" for={id}>
				{label}
			</label>
			{children}
			{hint !== undefined && <p class="text-xs text-muted-foreground">{hint}</p>}
		</div>
	);
}

const KEY_STATES: Record<Exclude<BuiltInRow["key"], "none">, MessageKey> = {
	typed: "catalogKeyTyped",
	deployment: "catalogKeyDeployment",
};

/** A built-in connector: its default, where its key comes from and a new one, and its tools' modes. */
function BuiltInCard({
	row,
	sealing,
	labels,
	language,
}: {
	row: BuiltInRow;
	sealing: boolean;
	labels?: ToolLabels;
	language: Language;
}) {
	const { connector } = row;
	const id = `connector-${connector.id}`;
	const copy = connectorCopy(language, connector);
	const post = `/connectors/built-in/${connector.id}`;
	return (
		<li class="connector" id={id}>
			<div class="connector-head">
				<span class="flex text-muted-foreground">
					<ConnectorIcon id={connector.id} />
				</span>
				<div class="flex min-w-0 flex-1 flex-col">
					<span class="text-sm font-medium">{copy.label}</span>
					<span class="text-xs text-muted-foreground">{copy.about}</span>
				</div>
				{/* Whether conversations can have it now: a connector without its key is offered to no one. */}
				<span class="status-badge" data-state={row.available ? "ready" : "attention"}>
					{t(language, row.available ? "catalogReady" : "catalogNeedsKey")}
				</span>
			</div>
			{row.key !== "none" && <p class="text-xs text-muted-foreground">{t(language, KEY_STATES[row.key])}</p>}
			<DefaultSwitch id={id} post={`${post}/on`} on={row.on} language={language} />
			{sealing && row.keyed && (
				<Fold id={`${id}-key`} label={t(language, "catalogKeyChange")}>
					<form class="form grid gap-3" data-note-form hx-post={`${post}/key`}>
						<Field id={`${id}-key-value`} label={t(language, row.calendar ? "catalogServiceKey" : "catalogKey")}>
							{row.calendar ? (
								<textarea class="textarea" id={`${id}-key-value`} name="key" rows={3} required maxlength={KEY_MAX} />
							) : (
								<input
									class="input"
									id={`${id}-key-value`}
									name="key"
									type="password"
									required
									maxlength={KEY_MAX}
									autocomplete="off"
								/>
							)}
						</Field>
						{row.calendar && (
							<Field id={`${id}-calendar-id`} label={t(language, "catalogCalendarId")}>
								<input
									class="input"
									id={`${id}-calendar-id`}
									name="calendarId"
									value={row.calendarId}
									required
									maxlength={CALENDAR_ID_MAX}
									autocomplete="off"
								/>
							</Field>
						)}
						<div class="flex flex-wrap gap-2">
							<button class="btn" data-size="sm" type="submit">
								{t(language, "save")}
							</button>
							{row.key === "typed" && (
								<button class="btn" data-variant="outline" data-size="sm" type="button" hx-post={`${post}/key/remove`}>
									{t(language, "catalogKeyRemove")}
								</button>
							)}
						</div>
					</form>
				</Fold>
			)}
			<ToolsFold id={id} rows={row.tools} labels={labels} language={language} />
		</li>
	);
}

/** A connector the owner added: its words and address, its menu, its default, its key, its tools' modes. */
function AddedCard({
	row,
	sealing,
	labels,
	language,
}: {
	row: AddedRow;
	sealing: boolean;
	labels?: ToolLabels;
	language: Language;
}) {
	const id = `connector-${row.id}`;
	const post = `/connectors/${row.id}`;
	return (
		<li class="connector" id={id}>
			<div class="connector-head">
				<span class="flex text-muted-foreground">
					<ConnectorIcon id={row.id} builtIn={false} />
				</span>
				<div class="flex min-w-0 flex-1 flex-col">
					<span class="text-sm font-medium">{row.label}</span>
					<span class="text-xs text-muted-foreground">{row.sentence}</span>
					<code class="text-xs break-all text-muted-foreground">{row.address}</code>
				</div>
				<ActionsMenu
					id={`${id}-menu`}
					menu={`${id}-menu-items`}
					label={t(language, "catalogActionsFor", { label: row.label })}
				>
					<button type="button" role="menuitem" hx-post={`${post}/read`}>
						<RotateCcwIcon />
						{t(language, "catalogReadAgain")}
					</button>
					{/* biome-ignore lint/a11y/noRedundantRoles: Basecoat styles the menu's separator by its role. */}
					<hr role="separator" />
					<button
						type="button"
						role="menuitem"
						data-variant="destructive"
						hx-post={`${post}/remove`}
						hx-confirm={t(language, "catalogRemoveQuestion", { label: row.label })}
						data-confirm-label={t(language, "catalogRemove")}
					>
						<TrashIcon />
						{t(language, "catalogRemove")}
					</button>
				</ActionsMenu>
			</div>
			<Whose row={row} language={language} />
			<DefaultSwitch id={id} post={`${post}/on`} on={row.on} language={language} />
			<Fold id={`${id}-words`} label={t(language, "catalogChange")}>
				<form class="form grid gap-3" data-note-form hx-post={post}>
					<WordsFields id={id} label={row.label} sentence={row.sentence} language={language} />
					<div>
						<button class="btn" data-size="sm" type="submit">
							{t(language, "save")}
						</button>
					</div>
				</form>
			</Fold>
			{/* A key of the family's, which only a connector that is the family's takes. */}
			{sealing && row.personal === undefined && (
				<Fold id={`${id}-key`} label={t(language, "catalogKeyChange")}>
					<form class="form grid gap-3" data-note-form hx-post={`${post}/key`}>
						<KeyFields id={id} header={row.header} language={language} required />
						<div class="flex flex-wrap gap-2">
							<button class="btn" data-size="sm" type="submit">
								{t(language, "save")}
							</button>
							{row.header !== undefined && (
								<button class="btn" data-variant="outline" data-size="sm" type="button" hx-post={`${post}/key/remove`}>
									{t(language, "catalogKeyDrop")}
								</button>
							)}
						</div>
					</form>
				</Fold>
			)}
			<ToolsFold id={id} rows={row.tools} labels={labels} language={language} />
		</li>
	);
}

/** A connector's name and sentence, as the owner writes them. */
function WordsFields({
	id,
	label,
	sentence,
	language,
}: {
	id: string;
	label?: string;
	sentence?: string;
	language: Language;
}) {
	return (
		<>
			<Field id={`${id}-label`} label={t(language, "catalogName")}>
				<input
					class="input"
					id={`${id}-label`}
					name="label"
					value={label}
					required
					maxlength={CONNECTOR_LABEL_MAX}
					autocomplete="off"
				/>
			</Field>
			<Field id={`${id}-sentence`} label={t(language, "catalogSentence")} hint={t(language, "catalogSentenceHint")}>
				<textarea
					class="textarea"
					id={`${id}-sentence`}
					name="sentence"
					rows={2}
					required
					maxlength={CONNECTOR_SENTENCE_MAX}
				>
					{sentence}
				</textarea>
			</Field>
		</>
	);
}

/** A key's header and value. */
function KeyFields({
	id,
	header,
	required,
	language,
}: {
	id: string;
	header?: string;
	required?: boolean;
	language: Language;
}) {
	return (
		<>
			<Field id={`${id}-header`} label={t(language, "catalogHeader")} hint={t(language, "catalogHeaderHint")}>
				<input
					class="input"
					id={`${id}-header`}
					name="header"
					value={header}
					placeholder="x-api-key"
					required={required}
					maxlength={KEY_HEADER_MAX}
					autocomplete="off"
				/>
			</Field>
			<Field id={`${id}-key-value`} label={t(language, "catalogKey")}>
				<input
					class="input"
					id={`${id}-key-value`}
					name="key"
					type="password"
					required={required}
					maxlength={KEY_MAX}
					autocomplete="off"
				/>
			</Field>
		</>
	);
}

/** How each person connects a connector that is each person's, in a sentence: their sign-in, their key, or either. */
function waysText(language: Language, personal: PersonalWays): string {
	const key = personal.key;
	if (key === undefined) {
		return t(language, "catalogSignsIn");
	}
	// The header as the server reads it, the key itself left out.
	const header = `${key.header}: ${key.prefix === undefined ? "" : `${key.prefix} `}…`;
	return t(language, personal.signIn ? "catalogSignsInOrKey" : "catalogTypesKey", { header });
}

/** Whose a connector is, on its card: the family's, with the key typed here when it has one, or each person's, and how. */
function Whose({ row, language }: { row: AddedRow; language: Language }) {
	const { personal } = row;
	let how: string | undefined;
	if (personal !== undefined) {
		how = waysText(language, personal);
	} else if (row.header !== undefined) {
		how = t(language, "catalogKeyTyped");
	}
	return (
		<p class="text-xs text-muted-foreground">
			<span class="font-medium text-foreground">
				{t(language, personal === undefined ? "whoseFamily" : "whosePerson")}
			</span>
			{how !== undefined && ` ${how}`}
		</p>
	);
}

/** A way each person connects a connector, a box to tick with what it means under it. */
function WayBox({
	id,
	name,
	label,
	hint,
	checked,
}: {
	id: string;
	name: string;
	label: string;
	hint: string;
	checked?: boolean;
}) {
	return (
		<label class="flex items-start gap-2 text-sm" for={id}>
			<input class="input" id={id} type="checkbox" name={name} value="on" checked={checked} />
			<span class="flex min-w-0 flex-col">
				{label}
				<span class="text-xs text-muted-foreground">{hint}</span>
			</span>
		</label>
	);
}

/**
 * Whose a new connector is, and the fields of each choice: the family's key, or how each person connects it, their own
 * sign-in with the client the owner typed for a server that registers none, their own key in the header and after the
 * word the owner names, with the owner's own key, or both. The fields of a choice not made are hidden by the page's
 * styles (`connector-add`), with no script, and still post: the server reads only those of the choice made.
 */
function WhoseFields({ id, values, language }: { id: string; values?: AddValues; language: Language }) {
	const person = values?.person === true;
	return (
		<>
			<fieldset class="schedule-chips">
				<legend class="schedule-chips-label">{t(language, "catalogWhose")}</legend>
				<label>
					<input type="radio" name="whose" value="family" checked={!person} />
					{t(language, "catalogFamilys")}
				</label>
				<label>
					<input type="radio" name="whose" value="person" checked={person} />
					{t(language, "catalogPersons")}
				</label>
			</fieldset>
			<div class="connector-choice connector-family">
				<p class="text-xs text-muted-foreground">{t(language, "catalogFamilysHint")}</p>
				<KeyFields id={id} header={values?.header} language={language} />
			</div>
			<div class="connector-choice connector-person">
				<p class="text-xs text-muted-foreground">{t(language, "catalogPersonsHint")}</p>
				<WayBox
					id={`${id}-sign-in`}
					name="signIn"
					label={t(language, "catalogSignIn")}
					hint={t(language, "catalogSignInHint")}
					checked={values?.signIn}
				/>
				<div class="connector-choice connector-sign-in">
					<Field id={`${id}-client-id`} label={t(language, "catalogClientId")} hint={t(language, "catalogClientHint")}>
						<input
							class="input"
							id={`${id}-client-id`}
							name="clientId"
							value={values?.clientId}
							maxlength={CLIENT_MAX}
							autocomplete="off"
						/>
					</Field>
					<Field id={`${id}-client-secret`} label={t(language, "catalogClientSecret")}>
						<input
							class="input"
							id={`${id}-client-secret`}
							name="clientSecret"
							type="password"
							maxlength={CLIENT_MAX}
							autocomplete="off"
						/>
					</Field>
				</div>
				<WayBox
					id={`${id}-personal-key`}
					name="personalKey"
					label={t(language, "catalogPersonalKey")}
					hint={t(language, "catalogPersonalKeyHint")}
					checked={values?.personalKey}
				/>
				<div class="connector-choice connector-key">
					<Field
						id={`${id}-key-header`}
						label={t(language, "catalogHeader")}
						hint={t(language, "catalogKeyHeaderHint")}
					>
						<input
							class="input"
							id={`${id}-key-header`}
							name="keyHeader"
							value={values?.keyHeader}
							placeholder="Authorization"
							maxlength={KEY_HEADER_MAX}
							autocomplete="off"
						/>
					</Field>
					<Field id={`${id}-prefix`} label={t(language, "catalogPrefix")} hint={t(language, "catalogPrefixHint")}>
						<input
							class="input"
							id={`${id}-prefix`}
							name="prefix"
							value={values?.prefix}
							placeholder="Bearer"
							maxlength={KEY_PREFIX_MAX}
							autocomplete="off"
						/>
					</Field>
					<Field id={`${id}-own-key`} label={t(language, "catalogOwnKey")} hint={t(language, "catalogOwnKeyHint")}>
						<input
							class="input"
							id={`${id}-own-key`}
							name="ownKey"
							type="password"
							maxlength={KEY_MAX}
							autocomplete="off"
						/>
					</Field>
				</div>
			</div>
		</>
	);
}

/**
 * What the owner typed in the form to add a connector, to show it again when it was refused: never a key or a secret.
 * `person` when it is each person's, with the ways they connect it and where their key goes.
 */
export type AddValues = {
	label?: string;
	sentence?: string;
	address?: string;
	header?: string;
	person?: boolean;
	signIn?: boolean;
	personalKey?: boolean;
	keyHeader?: string;
	prefix?: string;
	clientId?: string;
};

/** The form that adds a connector: it reads the server, then the review opens. */
function AddForm({
	sealing,
	values,
	error,
	language,
}: {
	sealing: boolean;
	values?: AddValues;
	error?: string;
	language: Language;
}) {
	const id = "connector-add";
	return (
		<form
			class="form connector-add grid gap-3"
			id={id}
			data-note-form
			hx-post="/connectors"
			hx-disabled-elt="find button"
		>
			<ErrorAlert error={error} />
			<WordsFields id={id} label={values?.label} sentence={values?.sentence} language={language} />
			<Field id={`${id}-address`} label={t(language, "catalogAddress")} hint={t(language, "catalogAddressHint")}>
				<input
					class="input"
					id={`${id}-address`}
					name="address"
					type="url"
					value={values?.address}
					placeholder="https://"
					required
					maxlength={ADDRESS_MAX}
					autocomplete="off"
				/>
			</Field>
			{/* Without CONNECTOR_KEY, no key can be typed: one that takes none is the family's. */}
			{sealing && <WhoseFields id={id} values={values} language={language} />}
			<div>
				<button class="btn" data-size="sm" type="submit">
					<span class="connector-reading">{t(language, "catalogReading")}</span>
					<span class="connector-read">{t(language, "catalogRead")}</span>
				</button>
			</div>
		</form>
	);
}

/**
 * The content of the owner's page: the built-in connectors, the ones they added, the form that adds one, and the
 * app's own tools' modes. `add` is the form again with what they typed and why it was refused.
 */
export function ConnectorsView({
	page,
	labels,
	language,
	error,
	add,
}: {
	page: CatalogPage;
	labels?: ToolLabels;
	language: Language;
	error?: string;
	add?: { values: AddValues; error: string };
}) {
	return (
		<div class="notes">
			<ErrorAlert error={error} />
			<p class="text-sm text-muted-foreground">{t(language, "catalogDefaults")}</p>
			{!page.sealing && <p class="text-xs text-muted-foreground">{t(language, "catalogNoSealing")}</p>}
			<section class="note-section" aria-labelledby="connectors-built-in">
				<h2 id="connectors-built-in" class="library-title">
					{t(language, "catalogBuiltIn")}
				</h2>
				<ul class="connectors">
					{page.builtIn.map((row) => (
						<BuiltInCard row={row} sealing={page.sealing} labels={labels} language={language} />
					))}
				</ul>
			</section>
			<section class="note-section" aria-labelledby="connectors-added">
				<h2 id="connectors-added" class="library-title">
					{t(language, "catalogAdded")}
				</h2>
				{page.added.length === 0 ? (
					<EmptyState icon={<PlugIcon />} text={t(language, "catalogAddedNone")} />
				) : (
					<ul class="connectors">
						{page.added.map((row) => (
							<AddedCard row={row} sealing={page.sealing} labels={labels} language={language} />
						))}
					</ul>
				)}
				<Fold id="connector-add-fold" label={t(language, "catalogAdd")} open={add !== undefined}>
					<AddForm sealing={page.sealing} values={add?.values} error={add?.error} language={language} />
				</Fold>
			</section>
			<section class="note-section" aria-labelledby="connectors-own">
				<h2 id="connectors-own" class="library-title">
					{t(language, "catalogAppTools")}
				</h2>
				<p class="text-xs text-muted-foreground">{t(language, "catalogAppToolsHint")}</p>
				<ToolsFold id="connectors-own" rows={page.own} labels={labels} language={language} />
			</section>
		</div>
	);
}

/** What changed at a reading of a server, a line each: the tools new, gone and changed, and its guidance. */
function ChangeLines({ changes, language }: { changes: ReviewChanges; language: Language }) {
	const listed = [
		["reviewAdded", changes.added],
		["reviewRemoved", changes.removed],
		["reviewChanged", changes.changed],
	] as const;
	const changed = [
		...listed.flatMap(([key, tools]) => (tools.length > 0 ? [t(language, key, { tools: tools.join(", ") })] : [])),
		...(changes.guidance ? [t(language, "reviewGuidanceChanged")] : []),
	];
	return (
		<ul class="break-words">
			{changed.length === 0 ? <li>{t(language, "reviewNoChange")}</li> : changed.map((line) => <li>{line}</li>)}
		</ul>
	);
}

/**
 * A server's review: its address, what changed since the last reading, what it says, the sentence to keep, and each
 * tool with a mode to confirm. Confirmed, the connector is stored as it was read; cancelled, nothing is.
 */
export function ReviewView({ review, language, error }: { review: Review; language: Language; error?: string }) {
	const post = `/connectors/reviews/${review.id}`;
	const changes = review.changes;
	const { personal } = personalOf(review);
	return (
		<form class="notes" id="connector-review" hx-post={post} data-note-form>
			<ErrorAlert error={error} />
			{/* Whose it is, as the owner chose when they added it, and how each person connects it. */}
			<p class="text-sm text-muted-foreground">
				{t(language, personal === undefined ? "reviewIntroFamily" : "reviewIntroPerson")}
			</p>
			{personal !== undefined && <p class="text-xs text-muted-foreground">{waysText(language, personal)}</p>}
			<p class="text-xs break-all text-muted-foreground">{t(language, "reviewAddress", { address: review.address })}</p>
			{changes !== undefined && (
				<div class="text-sm">
					<ChangeLines changes={changes} language={language} />
				</div>
			)}
			<section class="note-section" aria-labelledby="review-guidance">
				<h2 id="review-guidance" class="library-title">
					{t(language, "reviewGuidance")}
				</h2>
				{review.guidance === undefined ? (
					<p class="text-sm text-muted-foreground">{t(language, "reviewNoGuidance")}</p>
				) : (
					<pre class="connector-guidance">{review.guidance}</pre>
				)}
			</section>
			{review.again !== true && review.tidied !== undefined && (
				<fieldset class="note-section">
					<legend class="library-title">{t(language, "reviewSentence")}</legend>
					<label class="flex items-start gap-2 text-sm">
						<input class="input" type="radio" name="sentence" value="tidied" checked />
						{t(language, "reviewSentenceTidied", { sentence: review.tidied })}
					</label>
					<label class="flex items-start gap-2 text-sm">
						<input class="input" type="radio" name="sentence" value="yours" />
						{t(language, "reviewSentenceYours", { sentence: review.sentence })}
					</label>
				</fieldset>
			)}
			{/* One read as the owner waits for them to sign in: its tools show once they did. */}
			{waitsForSignIn(review) ? (
				<section class="note-section" aria-labelledby="review-tools">
					<h2 id="review-tools" class="library-title">
						{t(language, "reviewTools")}
					</h2>
					<p class="text-sm text-muted-foreground">{t(language, "reviewSignInHint")}</p>
				</section>
			) : (
				<ReviewTools review={review} language={language} />
			)}
			<div class="flex flex-wrap gap-2">
				{waitsForSignIn(review) ? (
					<button class="btn" data-size="sm" type="button" hx-post={`${post}/sign-in`}>
						{t(language, "reviewSignIn")}
					</button>
				) : (
					<button class="btn" data-size="sm" type="submit">
						{t(language, "confirm")}
					</button>
				)}
				<button class="btn" data-variant="outline" data-size="sm" type="button" hx-post={`${post}/cancel`}>
					{t(language, "cancel")}
				</button>
			</div>
		</form>
	);
}

/** A review's tools, each with a mode to confirm. */
function ReviewTools({ review, language }: { review: Review; language: Language }) {
	return (
		<section class="note-section" aria-labelledby="review-tools">
			<h2 id="review-tools" class="library-title">
				{t(language, "reviewTools")}
			</h2>
			<p class="text-xs text-muted-foreground">{t(language, "reviewModesHint")}</p>
			<ul class="connector-tools">
				{review.tools.map((tool) => {
					const label = tool.title ?? tool.name;
					return (
						<li class="connector-tool">
							<div class="flex min-w-0 flex-1 flex-col gap-1">
								<span class="text-sm font-medium">{label}</span>
								<code class="text-xs break-all text-muted-foreground">{tool.name}</code>
								<p class="text-xs whitespace-pre-line text-muted-foreground">{tool.description}</p>
								{takesAddress(tool.inputSchema) && (
									<p class="text-xs text-muted-foreground">{t(language, "reviewAddressTool")}</p>
								)}
							</div>
							<ModeSelect
								tool={tool.name}
								field={`mode:${tool.name}`}
								mode={tool.mode}
								label={label}
								language={language}
							/>
						</li>
					);
				})}
			</ul>
		</section>
	);
}
