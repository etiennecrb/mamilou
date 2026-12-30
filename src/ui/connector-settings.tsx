// Connectors in Settings: the ones a person's conversations have, each with its switch, their own connection to those
// that are each person's, and their own modes for their tools (`connector-model.ts`, `modes.ts`). The
// owner's catalog of them is `connectors.tsx`'s.

import type { Child } from "hono/jsx";
import { connectorCopy } from "../agent/built-in-connectors.ts";
import { MODES_LISTED, type OwnModeProblem, type OwnToolMode } from "../extensions/approvals/modes.ts";
import { KEY_MAX } from "../extensions/connectors/catalog-model.ts";
import type { ConnectorSetting } from "../extensions/connectors/connector-model.ts";
import { type MessageKey, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { modeText } from "./connector-words.ts";
import { Fold } from "./fold.tsx";
import { Switch } from "./form.tsx";
import { ConnectorIcon, PlugIcon } from "./icons.tsx";
import type { Viewer } from "./settings.tsx";
import { SettingsLink, SettingsRow } from "./settings-row.tsx";

/** What a connector each person's asks of someone who did not connect it yet, by the ways it takes. */
function toConnectHint(personal: NonNullable<ConnectorSetting["personal"]>): MessageKey {
	if (personal.key === undefined) {
		return "connectorConnectHint";
	}
	return personal.signIn ? "connectorEitherHint" : "connectorKeyHint";
}

/**
 * One connector's row in Settings: its switch, which posts at once and answers nothing, since the switch already shows
 * what it says. One not set up, or out for now, has its switch off and disabled, and says which. Each says whose it is:
 * the family's, or each person's, which offers what it takes until they connected it, Connect for their own sign-in and
 * a field for their own key, and Disconnect after, with their own modes for its tools (`modes`). A key saved answers
 * with this row again, connected, or saying why the key was refused (`refused`), the field empty: a key is never sent
 * back.
 */
export function ConnectorRow({
	setting,
	modes,
	refused,
	language,
}: {
	setting: ConnectorSetting;
	modes?: readonly OwnToolMode[];
	refused?: string;
	language: Language;
}) {
	const { connector, available, on, personal } = setting;
	const id = `settings-connector-${connector.id}`;
	const copy = connectorCopy(language, connector);
	const toConnect = personal !== undefined && personal.connected === undefined;
	let control: Child;
	if (toConnect) {
		control = personal.signIn ? (
			<button
				class="btn"
				data-variant="outline"
				data-size="sm"
				type="button"
				disabled={!available}
				aria-describedby={`${id}-about`}
				hx-post={`/settings/connectors/${connector.id}/connect`}
				hx-swap="none"
			>
				{t(language, "connectorConnect")}
			</button>
		) : undefined;
	} else {
		control = (
			<>
				{personal?.connected !== undefined && (
					<button
						class="btn"
						data-variant="ghost"
						data-size="sm"
						type="button"
						hx-post={`/settings/connectors/${connector.id}/disconnect`}
						hx-swap="none"
					>
						{t(language, "connectorDisconnect")}
					</button>
				)}
				<Switch
					id={id}
					on={available && on}
					disabled={!available}
					describedBy={`${id}-about`}
					post={`/settings/connectors/${connector.id}`}
				/>
			</>
		);
	}
	// Under the row: the field for their own key until they connected it, then their own modes.
	let below: Child;
	if (toConnect && personal.key !== undefined) {
		below = <KeyForm id={id} connector={connector.id} available={available} refused={refused} language={language} />;
	} else if (personal?.connected !== undefined && modes !== undefined) {
		below = <OwnModes id={id} connector={connector.id} modes={modes} language={language} />;
	}
	return (
		<SettingsRow
			id={`${id}-row`}
			label={copy.label}
			labelFor={toConnect ? undefined : id}
			hintId={`${id}-about`}
			lead={<ConnectorIcon id={connector.id} builtIn={connector.builtIn} />}
			hint={
				<>
					<p>{copy.about}</p>
					{!available && <p>{t(language, setting.unset === true ? "connectorUnset" : "connectorOut")}</p>}
					<p>{t(language, personal === undefined ? "whoseFamily" : "whosePerson")}</p>
					{toConnect && <p>{t(language, toConnectHint(personal))}</p>}
					{personal?.connected !== undefined && (
						<p>{t(language, personal.connected === "key" ? "connectorKeyed" : "connectorSignedIn")}</p>
					)}
				</>
			}
			below={below}
		>
			{control}
		</SettingsRow>
	);
}

/**
 * The field a person types their own key in, for a connector each person's that takes one, under its row as the name's
 * is: Save reads the server with it, and the row comes back connected, or saying why it was refused.
 */
function KeyForm({
	id,
	connector,
	available,
	refused,
	language,
}: {
	id: string;
	connector: string;
	available: boolean;
	refused?: string;
	language: Language;
}) {
	const field = `${id}-key`;
	return (
		<form
			class="settings-row-field flex-wrap"
			hx-post={`/settings/connectors/${connector}/key`}
			hx-target={`#${id}-row`}
			hx-swap="outerHTML"
			hx-disabled-elt="find button"
		>
			<label class="sr-only" for={field}>
				{t(language, "connectorKey")}
			</label>
			<input
				id={field}
				class="input min-w-0 flex-1"
				type="password"
				name="key"
				required
				maxlength={KEY_MAX}
				autocomplete="off"
				placeholder={t(language, "connectorKey")}
				disabled={!available}
				aria-invalid={refused === undefined ? undefined : "true"}
				aria-describedby={refused === undefined ? `${id}-about` : `${id}-about ${field}-refused`}
			/>
			<button class="btn" data-variant="outline" type="submit" disabled={!available}>
				{t(language, "save")}
			</button>
			{refused !== undefined && (
				<p class="w-full text-xs text-destructive" id={`${field}-refused`} role="alert">
					{refused}
				</p>
			)}
		</form>
	);
}

/**
 * What a select posts to go back to the administrator's mode: a field missing or not a mode is refused, never read so.
 */
export const ADMINISTRATORS = "administrator";

const OWN_MODE_PROBLEMS: Record<OwnModeProblem, MessageKey> = {
	gone: "ownModeGone",
	family: "ownModeFamily",
	noTool: "ownModeNoTool",
	looser: "ownModeLooser",
};

/** Why a person's own mode was refused, as Settings says it. */
export function ownModeText(language: Language, problem: OwnModeProblem): string {
	return t(language, OWN_MODE_PROBLEMS[problem]);
}

/**
 * A connector's tools, folded under its row once the person connected it, each with the mode its calls go by for them:
 * the administrator's, or one stricter they chose (`modes.ts`).
 */
function OwnModes({
	id,
	connector,
	modes,
	language,
}: {
	id: string;
	connector: string;
	modes: readonly OwnToolMode[];
	language: Language;
}) {
	if (modes.length === 0) {
		return null;
	}
	return (
		<Fold id={`${id}-modes`} class="w-full" label={t(language, "ownModes")}>
			<p class="text-xs text-muted-foreground">{t(language, "ownModesHint")}</p>
			<p class="text-xs text-muted-foreground">{t(language, "catalogModesHint")}</p>
			<ul class="connector-tools">
				{modes.map((tool) => (
					<OwnModeLine connector={connector} tool={tool} language={language} />
				))}
			</ul>
		</Fold>
	);
}

/**
 * A tool's line among a person's own modes: its name and a choice of the administrator's mode, which it names, or one
 * as strict or stricter, which posts at once and answers with this line again, saying in place why a mode was refused
 * (`refused`). What is chosen is what applies: an own mode the administrator's has since passed shows as theirs, and an
 * own Always, which would change nothing, is not offered. Without `tool`, no longer there, the line is the refusal.
 */
export function OwnModeLine({
	connector,
	tool,
	refused,
	language,
}: {
	connector: string;
	tool?: OwnToolMode;
	refused?: string;
	language: Language;
}) {
	// The select keeps its id across answers, so focus stays on it; a tool's name is its server's, whatever it holds.
	const select = `settings-connector-${connector}-mode-${(tool?.name ?? "").replace(/[^\w-]/g, "_")}`;
	const alert = refused !== undefined && (
		<p class="w-full text-xs text-destructive" id={`${select}-refused`} role="alert">
			{refused}
		</p>
	);
	if (tool === undefined) {
		return <li class="connector-tool">{alert}</li>;
	}
	const offered = MODES_LISTED.slice(Math.max(1, MODES_LISTED.indexOf(tool.owner)));
	const own = tool.own !== undefined && offered.includes(tool.own) ? tool.own : undefined;
	return (
		<li class="connector-tool flex-wrap">
			<span class="min-w-0 flex-1 basis-32 text-sm">{tool.label}</span>
			<select
				id={select}
				class="select w-auto max-w-full shrink-0"
				name="mode"
				aria-label={t(language, "catalogModeOf", { tool: tool.label })}
				aria-invalid={refused === undefined ? undefined : "true"}
				aria-describedby={refused === undefined ? undefined : `${select}-refused`}
				hx-post={`/settings/connectors/${connector}/modes`}
				hx-vals={JSON.stringify({ tool: tool.name })}
				hx-trigger="change"
				hx-target="closest li"
				hx-swap="outerHTML"
			>
				<option value={ADMINISTRATORS} selected={own === undefined}>
					{t(language, "ownModeAdministrator", { mode: modeText(language, tool.owner) })}
				</option>
				{offered.map((mode) => (
					<option value={mode} selected={mode === own}>
						{modeText(language, mode)}
					</option>
				))}
			</select>
			{alert}
		</li>
	);
}

/**
 * The connectors their conversations have (`connectors.ts`), a row each (`ConnectorRow`). The owner's way to the
 * catalog is a row of its own.
 */
export function ConnectorSettings({
	connectors,
	modes,
	owner,
	language,
}: {
	connectors: readonly ConnectorSetting[];
	modes?: Viewer["modes"];
	owner: boolean;
	language: Language;
}) {
	return (
		<>
			{connectors.length > 0 && (
				<div class="settings-card">
					{connectors.map((setting) => (
						<ConnectorRow setting={setting} modes={modes?.[setting.connector.id]} language={language} />
					))}
				</div>
			)}
			<p class="settings-note">{t(language, "connectorsHint")}</p>
			{owner && (
				<div class="settings-card">
					<SettingsLink href="/connectors" lead={<PlugIcon />} label={t(language, "connectorsManage")} />
				</div>
			)}
		</>
	);
}
