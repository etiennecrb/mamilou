import type { Child } from "hono/jsx";
import { KEY_MAX, MODES_LISTED } from "../agent/catalog.ts";
import { type ConnectorSetting, connectorCopy } from "../agent/connectors.ts";
import type { OwnModeProblem, OwnToolMode } from "../agent/modes.ts";
import { NAME_MAX } from "../agent/people.ts";
import { LANGUAGES, type Language, type MessageKey, t } from "../i18n.ts";
import { modeText } from "./connectors.tsx";
import { Dialog } from "./dialog.tsx";
import {
	BellIcon,
	ChevronRightIcon,
	CircleDollarSignIcon,
	ConnectorIcon,
	LayoutGridIcon,
	LogOutIcon,
	MonitorIcon,
	MoonIcon,
	PlugIcon,
	SunIcon,
	UserIcon,
} from "./icons.tsx";
import { monthSpendOf } from "./money.ts";
import { Fold } from "./notes.tsx";
import { PersonMark } from "./person.tsx";
import type { Theme } from "./theme.ts";

/**
 * Who is signed in: their address, the name and the picture the family sees, behind Cloudflare Access where to sign
 * out, so a shared laptop or tablet goes to someone else, the app's key their devices take notifications with, their
 * connectors, with the tools and their own modes of each one each person's they connected (`modes`, by connector), and
 * what they spent this month.
 */
export type Viewer = {
	email: string;
	name: string;
	picture?: string;
	signOut?: string;
	pushKey?: string;
	connectors?: readonly ConnectorSetting[];
	modes?: Readonly<Record<string, readonly OwnToolMode[]>>;
	/** Whether they are the owner, who manages the connectors' catalog (`/connectors`). */
	owner?: boolean;
	/** What their conversations cost this month, in US dollars at the catalog's prices (`agent/usage.ts`). */
	spend?: number;
};

/** The theme's choices, in the order a settings screen gives them. */
const THEME_OPTIONS = [
	{ value: "light", label: "themeLight", Icon: SunIcon },
	{ value: "dark", label: "themeDark", Icon: MoonIcon },
	{ value: "system", label: "themeSystem", Icon: MonitorIcon },
] as const;

/**
 * One of Settings' sections: on a phone, its heading over its cards, one under the other; wider, the panel its tab
 * shows (`data-active`, which app/settings.js moves), the first to begin with.
 */
function SettingsSection({
	id,
	title,
	active,
	children,
}: {
	id: string;
	title: string;
	active?: boolean;
	children: Child;
}) {
	return (
		<section
			class="settings-panel"
			id={`${id}-panel`}
			role="tabpanel"
			aria-labelledby={id}
			tabindex={-1}
			data-active={active === true ? "true" : undefined}
		>
			<h3 id={id} class="settings-heading">
				{title}
			</h3>
			{children}
		</section>
	);
}

/**
 * A row of a settings card: what it is (`label`, for its control when `labelFor` names it) and a muted line under it,
 * then its control at the end, which goes under them where the row is too narrow for both. `lead` is an icon or a
 * picture before them; `hint` may be several lines, which app/settings.js shows one at a time. `below` takes the row's
 * width under them, as a field does.
 */
function SettingsRow({
	id,
	label,
	labelFor,
	hint,
	hintId,
	lead,
	children,
	below,
}: {
	id?: string;
	label: Child;
	labelFor?: string;
	hint?: Child;
	hintId?: string;
	lead?: Child;
	children?: Child;
	below?: Child;
}) {
	return (
		<div class="settings-row" id={id}>
			{lead !== undefined && <span class="settings-row-lead">{lead}</span>}
			<div class="settings-row-text">
				{labelFor === undefined ? (
					<span class="settings-row-label">{label}</span>
				) : (
					<label class="settings-row-label" for={labelFor}>
						{label}
					</label>
				)}
				{hint !== undefined && (
					<div class="settings-row-hint" id={hintId}>
						{hint}
					</div>
				)}
			</div>
			{children !== undefined && <div class="settings-row-control">{children}</div>}
			{below}
		</div>
	);
}

/**
 * Their picture, or initial, with their name and address and the buttons that change and remove it, the first row of
 * You. A picture picked goes up as the small square app/settings.js draws from it (`data-picture-input`), and the
 * answer is this again, with the sidebar's foot out of band; a picture refused shows `data-picture-error`.
 */
export function SettingsPicture({ viewer, language }: { viewer: Viewer; language: Language }) {
	return (
		<div id="settings-picture" class="settings-row">
			<PersonMark name={viewer.name} picture={viewer.picture} class="person-mark size-12 text-lg" />
			<div class="settings-row-text gap-1.5">
				<div class="flex min-w-0 flex-col">
					<p class="truncate text-sm font-medium">{viewer.name}</p>
					<p class="truncate text-xs text-muted-foreground" data-signed-in-email>
						{viewer.email}
					</p>
				</div>
				<div class="flex flex-wrap gap-2">
					<form
						hx-post="/settings/picture"
						hx-encoding="multipart/form-data"
						hx-target="#settings-picture"
						hx-swap="outerHTML"
						data-picture-form
					>
						<input type="file" name="picture" accept="image/*" hidden data-picture-input />
						<button class="btn" data-variant="outline" data-size="sm" type="button" data-picture-pick>
							{t(language, viewer.picture === undefined ? "addPicture" : "changePicture")}
						</button>
					</form>
					{viewer.picture !== undefined && (
						<button
							class="btn"
							data-variant="ghost"
							data-size="sm"
							type="button"
							hx-post="/settings/picture/remove"
							hx-target="#settings-picture"
							hx-swap="outerHTML"
						>
							{t(language, "removePicture")}
						</button>
					)}
				</div>
				<p class="text-xs text-destructive" role="alert" hidden data-picture-error>
					{t(language, "pictureUnreadable")}
				</p>
			</div>
		</div>
	);
}

/** The id of their apps' card in You, and of the slot it is loaded into. */
const APPS_SETTINGS = "settings-apps";

/**
 * Where their apps' card goes in You, fetched from `/settings/apps` the first time You is seen, so a page load asks
 * nothing: the card in its place (`AppsSettings`), or nothing, which takes the slot away, without the deployment's own
 * Cliquet or when the owner turned building apps off for them. Empty, it has no height to show while it waits.
 */
function AppsSettingsSlot() {
	return <div id={APPS_SETTINGS} hx-get="/settings/apps" hx-trigger="intersect once" hx-swap="outerHTML" />;
}

/**
 * Their apps' card in You: whether an app the assistant makes for them in a conversation of their own is shared with
 * the family at its first publish, off by default. A switch that posts at once and answers nothing, as a connector's.
 */
export function AppsSettings({ sharesMade, language }: { sharesMade: boolean; language: Language }) {
	const id = "settings-shares-made";
	return (
		<div id={APPS_SETTINGS} class="settings-card">
			<SettingsRow
				label={t(language, "settingsSharesMade")}
				labelFor={id}
				hint={t(language, "settingsSharesMadeHint")}
				hintId={`${id}-hint`}
				lead={<LayoutGridIcon />}
			>
				<input
					id={id}
					class="input"
					type="checkbox"
					// biome-ignore lint/a11y/useAriaPropsForRole: Basecoat's switch is a native checkbox, whose checked state is the switch's.
					role="switch"
					name="on"
					checked={sharesMade}
					aria-describedby={`${id}-hint`}
					hx-post="/settings/apps/shares-made"
					hx-trigger="change"
					hx-swap="none"
				/>
			</SettingsRow>
		</div>
	);
}

/**
 * You: their picture and name in one card, their usage, what the assistant makes for them when they may have it make
 * apps, then, behind Access, signing out, so a shared laptop or tablet goes to someone else. The name's form is outside
 * the picture's row, which a change answers with, so what is typed stays.
 */
function YouSettings({ viewer, language }: { viewer: Viewer; language: Language }) {
	return (
		<>
			<div class="settings-card">
				<SettingsPicture viewer={viewer} language={language} />
				{/* The answer is the picture, whose initial and name may change, and the sidebar's foot. */}
				<form class="settings-row" hx-post="/settings/name" hx-target="#settings-picture" hx-swap="outerHTML">
					<div class="settings-row-text">
						<label class="settings-row-label" for="settings-name">
							{t(language, "yourName")}
						</label>
						<p class="settings-row-hint" id="settings-name-hint">
							{t(language, "yourNameHint")}
						</p>
					</div>
					<div class="settings-row-field">
						<input
							id="settings-name"
							class="input min-w-0 flex-1"
							type="text"
							name="name"
							value={viewer.name}
							maxlength={NAME_MAX}
							aria-describedby="settings-name-hint"
							autocomplete="name"
						/>
						<button class="btn" data-variant="outline" type="submit">
							{t(language, "save")}
						</button>
					</div>
				</form>
			</div>
			{viewer.spend !== undefined && (
				<div class="settings-card">
					<SettingsRow
						label={t(language, "settingsSpend")}
						hint={monthSpendOf(viewer.spend, language)}
						lead={<CircleDollarSignIcon />}
					/>
					{viewer.owner === true && (
						<a class="settings-row settings-row-link" href="/usage">
							{/* Under the spend's coin, so both labels line up. */}
							<span class="settings-row-lead w-4" aria-hidden="true" />
							<span class="settings-row-text">
								<span class="settings-row-label">{t(language, "usageManage")}</span>
							</span>
							<span class="settings-row-chevron">
								<ChevronRightIcon />
							</span>
						</a>
					)}
				</div>
			)}
			<AppsSettingsSlot />
			{viewer.signOut !== undefined && (
				<div class="settings-card">
					<a class="settings-row settings-row-link" href={viewer.signOut}>
						<span class="settings-row-lead">
							<LogOutIcon />
						</span>
						<span class="settings-row-text">
							<span class="settings-row-label">{t(language, "signOut")}</span>
							<span class="settings-row-hint">{t(language, "signOutHint")}</span>
						</span>
						<span class="settings-row-chevron">
							<ChevronRightIcon />
						</span>
					</a>
				</div>
			)}
		</>
	);
}

/**
 * Appearance: the theme and the language, each a segmented control. The theme is applied locally and immediately (a
 * cookie write plus a class change, `aria-pressed` on the choice). The language stays a link: its cookie is HttpOnly,
 * so the server sets it and redirects back to `next`, a `/c/:id` path.
 */
function AppearanceSettings({ next, language, theme }: { next: string; language: Language; theme: Theme }) {
	return (
		<div class="settings-card">
			<SettingsRow label={t(language, "theme")} hint={t(language, "themeHint")}>
				{/* biome-ignore lint/a11y/useSemanticElements: older Safari lays out no fieldset as a flex box. */}
				<div class="segmented" role="group" aria-label={t(language, "theme")}>
					{THEME_OPTIONS.map((option) => {
						const Icon = option.Icon;
						return (
							<button
								type="button"
								data-theme-set={option.value}
								aria-pressed={theme === option.value ? "true" : "false"}
							>
								<Icon />
								<span>{t(language, option.label)}</span>
							</button>
						);
					})}
				</div>
			</SettingsRow>
			<SettingsRow label={t(language, "language")} hint={t(language, "languageHint")}>
				{/* biome-ignore lint/a11y/useSemanticElements: older Safari lays out no fieldset as a flex box. */}
				<div class="segmented" role="group" aria-label={t(language, "language")}>
					{LANGUAGES.map((code) => (
						<a
							href={`/lang/${code}?next=${encodeURIComponent(next)}`}
							aria-current={code === language ? "true" : undefined}
						>
							{t(language, code === "en" ? "languageEnglish" : "languageFrench")}
						</a>
					))}
				</div>
			</SettingsRow>
		</div>
	);
}

/** A line under This device, shown in the states it names (`data-push-when`, set by app/settings.js). */
function PushLine({ when, children }: { when: string; children: Child }) {
	return (
		<p data-push-when={when} hidden>
			{children}
		</p>
	);
}

/**
 * Notifications on this device, which a device turns on for itself: a row that says their state here, with the
 * button that turns them on or off, and, while on, one that sends a test. What shows is app/settings.js's to say,
 * from what the browser can do and whether this device is subscribed (`data-push-when`): until it knows, only the
 * row's name. Turning them on subscribes with the app's key (`data-push`).
 */
function PushSettings({ pushKey, language }: { pushKey: string; language: Language }) {
	return (
		<div class="settings-panel-body" data-push={pushKey}>
			<div class="settings-card">
				<SettingsRow
					label={t(language, "pushDevice")}
					lead={<BellIcon />}
					hint={
						<>
							<PushLine when="on">{t(language, "pushOn")}</PushLine>
							<PushLine when="off">{t(language, "pushOff")}</PushLine>
							<PushLine when="unsupported">{t(language, "pushUnsupported")}</PushLine>
							<PushLine when="install">{t(language, "pushInstall")}</PushLine>
							<PushLine when="denied">{t(language, "pushDenied")}</PushLine>
						</>
					}
				>
					<button class="btn" data-size="sm" type="button" data-push-when="off" data-push-on hidden>
						{t(language, "pushTurnOn")}
					</button>
					<button
						class="btn"
						data-variant="outline"
						data-size="sm"
						type="button"
						data-push-when="on"
						data-push-off
						hidden
					>
						{t(language, "pushTurnOff")}
					</button>
				</SettingsRow>
				<button class="settings-row settings-row-link" type="button" data-push-when="on" data-push-test hidden>
					<span class="settings-row-text">
						<span class="settings-row-label text-primary">{t(language, "pushTest")}</span>
					</span>
				</button>
			</div>
			<p class="settings-note" role="status" data-push-result="sent" hidden>
				{t(language, "pushTestSent")}
			</p>
			<p class="settings-note text-destructive" role="alert" data-push-result="failed" hidden>
				{t(language, "pushFailed")}
			</p>
			<p class="settings-note" data-push-when="off on" hidden>
				{t(language, "pushHint")}
			</p>
		</div>
	);
}

/** What a connector each person's asks of someone who did not connect it yet, by the ways it takes. */
function toConnectHint(personal: NonNullable<ConnectorSetting["personal"]>): MessageKey {
	if (personal.key === undefined) {
		return "connectorConnectHint";
	}
	return personal.signIn ? "connectorEitherHint" : "connectorKeyHint";
}

/**
 * One connector's row in Settings: its switch, which posts at once and answers nothing, since the switch already shows
 * what it says. One that is not set up has its switch off and disabled, and says so. Each says whose it is: the
 * family's, or each person's, which offers what it takes until they connected it, Connect for their own sign-in and a
 * field for their own key, and Disconnect after, with their own modes for its tools (`modes`). A key saved answers with
 * this row again, connected, or saying why the key was refused (`refused`), the field empty: a key is never sent back.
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
				<input
					id={id}
					class="input"
					type="checkbox"
					// biome-ignore lint/a11y/useAriaPropsForRole: Basecoat's switch is a native checkbox, whose checked state is the switch's.
					role="switch"
					name="on"
					checked={available && on}
					disabled={!available}
					aria-describedby={`${id}-about`}
					hx-post={`/settings/connectors/${connector.id}`}
					hx-trigger="change"
					hx-swap="none"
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
					{!available && <p>{t(language, "connectorUnavailable")}</p>}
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

/** What a select posts to go back to the administrator's mode: a field missing or not a mode is refused, never read so. */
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
function ConnectorSettings({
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
					<a class="settings-row settings-row-link" href="/connectors">
						<span class="settings-row-lead">
							<PlugIcon />
						</span>
						<span class="settings-row-text">
							<span class="settings-row-label">{t(language, "connectorsManage")}</span>
						</span>
						<span class="settings-row-chevron">
							<ChevronRightIcon />
						</span>
					</a>
				</div>
			)}
		</>
	);
}

/**
 * The one place preferences live, in sections: You (the name, the picture, this month's spend and what the assistant
 * makes for them, the last fetched once seen), Appearance (the
 * theme and the language), Notifications and Connectors, each only when it has something for this viewer, its settings
 * rows in inset cards.
 * Wider than a phone, a vertical tab list on the left shows one at a time (app/settings.js), and the section scrolls
 * beside it; on a phone, the dialog is the whole screen, its title fixed atop and the sections one under the other
 * under their headings, scrolling under it. A new setting is a row in one of them, or a new section with its tab;
 * the dialog shell, the sidebar's foot and the generic `data-dialog-open` / `data-dialog-close` hooks in
 * `public/app/dialogs.js` stay put.
 */
export function SettingsDialog({
	next,
	language,
	theme,
	viewer,
}: {
	next: string;
	language: Language;
	theme: Theme;
	viewer?: Viewer;
}) {
	const sections: { id: string; title: string; Icon: typeof SunIcon; body: () => Child }[] = [];
	if (viewer !== undefined) {
		sections.push({
			id: "settings-person",
			title: t(language, "settingsYou"),
			Icon: UserIcon,
			body: () => <YouSettings viewer={viewer} language={language} />,
		});
	}
	sections.push({
		id: "settings-appearance",
		title: t(language, "appearance"),
		Icon: SunIcon,
		body: () => <AppearanceSettings next={next} language={language} theme={theme} />,
	});
	const pushKey = viewer?.pushKey;
	if (pushKey !== undefined) {
		sections.push({
			id: "settings-notifications",
			title: t(language, "notifications"),
			Icon: BellIcon,
			body: () => <PushSettings pushKey={pushKey} language={language} />,
		});
	}
	const connectors = viewer?.connectors;
	if (connectors !== undefined) {
		sections.push({
			id: "settings-connectors",
			title: t(language, "connectors"),
			Icon: PlugIcon,
			body: () => (
				<ConnectorSettings
					connectors={connectors}
					modes={viewer?.modes}
					owner={viewer?.owner === true}
					language={language}
				/>
			),
		});
	}
	return (
		<Dialog
			id="settings-dialog"
			class="settings-dialog"
			labelledBy="settings-title"
			close={t(language, "close")}
			header={<h2 id="settings-title">{t(language, "settings")}</h2>}
		>
			<section class="tabs settings-tabs" data-settings-tabs>
				{sections.length > 1 && (
					<div role="tablist" aria-orientation="vertical" data-variant="line" aria-label={t(language, "settings")}>
						{sections.map((section, index) => (
							<button
								type="button"
								role="tab"
								id={`${section.id}-tab`}
								aria-controls={`${section.id}-panel`}
								aria-selected={index === 0 ? "true" : "false"}
								tabindex={index === 0 ? 0 : -1}
							>
								<section.Icon />
								{section.title}
							</button>
						))}
					</div>
				)}
				<div class="settings-panels">
					{sections.map((section, index) => (
						<SettingsSection id={section.id} title={section.title} active={index === 0}>
							{section.body()}
						</SettingsSection>
					))}
				</div>
			</section>
		</Dialog>
	);
}
