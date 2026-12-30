// The owner's connectors page (`/connectors`): the catalog (`catalog.ts`), which only the owner reaches, as is a
// server's review (`connector-review.tsx`). Every change posts and answers with the page's content, which htmx morphs
// into `#notes-main` as the page's other changes are (its target and swap are inherited), and the page's stream sends
// again as the catalog changes; a mode's select and a default's switch post on change and answer nothing, since they
// already show what they say.

import type { Child } from "hono/jsx";
import { connectorCopy } from "../agent/built-in-connectors.ts";
import type { ModesPage, ToolRow } from "../agent/connector-modes.ts";
import type { ToolLabels } from "../agent/tool-labels.ts";
import type { Mode } from "../extensions/approvals/approvals-needs.ts";
import { MODES_LISTED } from "../extensions/approvals/modes.ts";
import { ACCOUNT_KEY_MAX, CALENDAR_ID_MAX } from "../extensions/calendar/calendar-model.ts";
import { KEY_MAX } from "../extensions/connectors/catalog-model.ts";
import { type MessageKey, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { AddForm, type AddValues, KeyFields, WordsFields } from "./connector-form.tsx";
import { modeText, problemText, waysText } from "./connector-words.ts";
import { EmptyState } from "./empty.tsx";
import { Fold } from "./fold.tsx";
import { Field, Switch } from "./form.tsx";
import { ConnectorIcon, PlugIcon, RotateCcwIcon, TrashIcon } from "./icons.tsx";
import { ActionsMenu } from "./menu.tsx";
import { toolLabel } from "./tool-name.ts";

/** A mode's choice: on the page it posts at once, in a review it is the form's field `mode:<tool>`. */
export function ModeSelect({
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

/** A connector's default for anyone who never chose: a switch that posts at once. */
function DefaultSwitch({ id, post, on, language }: { id: string; post: string; on: boolean; language: Language }) {
	const field = `${id}-default`;
	return (
		<label class="flex items-center gap-2 text-sm" for={field}>
			<Switch id={field} on={on} post={post} />
			{t(language, "catalogDefault")}
		</label>
	);
}

const KEY_STATES: Record<Exclude<ModesPage["builtIn"][number]["key"], "none">, MessageKey> = {
	typed: "catalogKeyTyped",
	deployment: "catalogKeyDeployment",
};

/** What a built-in connector's badge says: a connector without its key, or whose server is out, is offered to no one. */
function badgeOf(row: ModesPage["builtIn"][number]): MessageKey {
	if (row.available && row.problem === undefined) {
		return "catalogReady";
	}
	return row.key === "none" ? "catalogNeedsKey" : "catalogOut";
}

/**
 * A connector's key typed again, folded: its fields, Save, and with `remove`, the words of the button that drops it.
 */
function KeyFold({
	id,
	post,
	remove,
	language,
	children,
}: {
	id: string;
	post: string;
	remove?: string;
	language: Language;
	children: Child;
}) {
	return (
		<Fold id={`${id}-key`} label={t(language, "catalogKeyChange")}>
			<form class="form grid gap-3" data-live-form hx-post={`${post}/key`}>
				{children}
				<div class="flex flex-wrap gap-2">
					<button class="btn" data-size="sm" type="submit">
						{t(language, "save")}
					</button>
					{remove !== undefined && (
						<button class="btn" data-variant="outline" data-size="sm" type="button" hx-post={`${post}/key/remove`}>
							{remove}
						</button>
					)}
				</div>
			</form>
		</Fold>
	);
}

/** A built-in connector: its default, where its key comes from, why it is out, a new key, and its tools' modes. */
function BuiltInCard({
	row,
	sealing,
	labels,
	language,
}: {
	row: ModesPage["builtIn"][number];
	sealing: boolean;
	labels?: ToolLabels;
	language: Language;
}) {
	const { connector } = row;
	const id = `connector-${connector.id}`;
	const copy = connectorCopy(language, connector);
	const post = `/connectors/built-in/${connector.id}`;
	const badge = badgeOf(row);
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
				<span class="status-badge" data-state={badge === "catalogReady" ? "ready" : "attention"}>
					{t(language, badge)}
				</span>
			</div>
			{row.key !== "none" && <p class="text-xs text-muted-foreground">{t(language, KEY_STATES[row.key])}</p>}
			{row.problem !== undefined && (
				<p class="text-xs text-destructive" role="alert">
					{problemText(language, row.problem)}
					{row.problem !== "keyRefused" && ` ${t(language, "catalogTriesAgain")}`}
				</p>
			)}
			<DefaultSwitch id={id} post={`${post}/on`} on={row.on} language={language} />
			{sealing && row.keyed && (
				<KeyFold
					id={id}
					post={post}
					remove={row.key === "typed" ? t(language, "catalogKeyRemove") : undefined}
					language={language}
				>
					<Field id={`${id}-key-value`} label={t(language, row.calendar ? "catalogServiceKey" : "catalogKey")}>
						{row.calendar ? (
							<textarea
								class="textarea"
								id={`${id}-key-value`}
								name="key"
								rows={3}
								required
								maxlength={ACCOUNT_KEY_MAX}
							/>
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
				</KeyFold>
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
	row: ModesPage["added"][number];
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
				<form class="form grid gap-3" data-live-form hx-post={post}>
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
				<KeyFold
					id={id}
					post={post}
					remove={row.header === undefined ? undefined : t(language, "catalogKeyDrop")}
					language={language}
				>
					<KeyFields id={id} header={row.header} language={language} required />
				</KeyFold>
			)}
			<ToolsFold id={id} rows={row.tools} labels={labels} language={language} />
		</li>
	);
}

/**
 * Whose a connector is, on its card: the family's, with the key typed here when it has one, or each person's, and how.
 */
function Whose({ row, language }: { row: ModesPage["added"][number]; language: Language }) {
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

/**
 * The content of the owner's page: the built-in connectors, the ones they added, the form that adds one, and the
 * app's own tools' modes. `add` is the form again with what they typed and why it was refused.
 */
export function ConnectorsView({
	page,
	labels,
	language,
	add,
}: {
	page: ModesPage;
	labels?: ToolLabels;
	language: Language;
	add?: { values: AddValues; error: string };
}) {
	return (
		<div class="notes">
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
