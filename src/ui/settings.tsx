// Settings: the dialog that holds a person's preferences, and what a change of one answers with. Its connectors are
// `connector-settings.tsx`'s.

import type { Child } from "hono/jsx";
import type { OwnToolMode } from "../extensions/approvals/modes.ts";
import type { ConnectorSetting } from "../extensions/connectors/connector-model.ts";
import { NAME_MAX } from "../extensions/people/people.ts";
import { t } from "../i18n.ts";
import { LANGUAGES, type Language } from "../shared/language.ts";
import { ConnectorSettings } from "./connector-settings.tsx";
import { Dialog } from "./dialog.tsx";
import { Switch } from "./form.tsx";
import {
	BellIcon,
	CircleDollarSignIcon,
	LayoutGridIcon,
	LogOutIcon,
	MonitorIcon,
	MoonIcon,
	PlugIcon,
	SunIcon,
	UserIcon,
} from "./icons.tsx";
import { monthSpendOf } from "./money.ts";
import { PersonMark } from "./person.tsx";
import { SettingsLink, SettingsRow } from "./settings-row.tsx";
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
	/** What their conversations cost this month, in US dollars at the catalog's prices (`usage.ts`). */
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

/** The id of the line under the picture's buttons that says why it was not changed. */
const PICTURE_REFUSAL = "settings-picture-refusal";

/**
 * Their picture, or initial, with their name and address and the buttons that change and remove it, the first row of
 * You. A picture picked goes up as the small square app/settings.js draws from it (`data-picture-input`), and the
 * answer is this again, with the sidebar's foot out of band; refused, a line under the buttons says why.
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
						data-refusal={PICTURE_REFUSAL}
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
							data-refusal={PICTURE_REFUSAL}
						>
							{t(language, "removePicture")}
						</button>
					)}
				</div>
				<p
					id={PICTURE_REFUSAL}
					class="text-xs text-destructive"
					role="alert"
					data-unreadable={t(language, "pictureUnreadable")}
					hidden
				/>
			</div>
		</div>
	);
}

/** The id of their apps' card in You, and of the slot it is loaded into. */
const APPS_SETTINGS = "settings-apps";

/**
 * Where their apps' card goes in You, fetched from `/settings/apps` as You is seen, so a page load asks nothing: the
 * card in its place (`AppsSettings`), or nothing, which takes the slot away, without the deployment's own Cliquet or
 * when the owner turned building apps off for them. One that failed is asked again the next time. Empty, it has no
 * height to show while it waits.
 */
function AppsSettingsSlot() {
	return <div id={APPS_SETTINGS} hx-get="/settings/apps" hx-trigger="intersect" hx-swap="outerHTML" />;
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
				<Switch id={id} on={sharesMade} describedBy={`${id}-hint`} post="/settings/apps/shares-made" />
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
					{viewer.owner === true && <SettingsLink href="/usage" label={t(language, "usageManage")} />}
				</div>
			)}
			<AppsSettingsSlot />
			{viewer.signOut !== undefined && (
				<div class="settings-card">
					<SettingsLink
						href={viewer.signOut}
						lead={<LogOutIcon />}
						label={t(language, "signOut")}
						hint={t(language, "signOutHint")}
					/>
				</div>
			)}
		</>
	);
}

/**
 * Appearance: the theme and the language, each a segmented control. The theme is applied locally and immediately (a
 * cookie write plus a class change, `aria-pressed` on the choice). The language stays a link: its cookie is HttpOnly,
 * so the server sets it and redirects back to the page the link is pressed on, which app/settings.js adds to it.
 */
function AppearanceSettings({ language, theme }: { language: Language; theme: Theme }) {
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
						<a href={`/lang/${code}`} aria-current={code === language ? "true" : undefined}>
							{t(language, code === "en" ? "languageEnglish" : "languageFrench")}
						</a>
					))}
				</div>
			</SettingsRow>
		</div>
	);
}

/** A line under This device, shown in the states it names (`data-push-when`, set by app/notifications.js). */
function PushLine({ when, children }: { when: string; children: Child }) {
	return (
		<p data-push-when={when} hidden>
			{children}
		</p>
	);
}

/**
 * Notifications on this device, which a device turns on for itself: a row that says their state here, with the
 * button that turns them on or off, and, while on, one that sends a test. What shows is app/notifications.js's to say,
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

/**
 * The one place preferences live, in sections: You (the name, the picture, this month's spend and what the assistant
 * makes for them, the last fetched once seen), Appearance (the theme and the language), Notifications and Connectors,
 * each only when it has something for this viewer, its settings rows in inset cards. Wider than a phone, a vertical tab
 * list on the left shows one at a time (app/settings.js), and the section scrolls beside it; on a phone, the dialog is
 * the whole screen, its title fixed atop and the sections one under the other under their headings, scrolling under it.
 * A new setting is a row in one of them, or a new section with its tab; the dialog shell, the sidebar's foot and the
 * generic `data-dialog-open` / `data-dialog-close` hooks in `public/app/dialogs.js` stay put.
 */
export function SettingsDialog({ language, theme, viewer }: { language: Language; theme: Theme; viewer?: Viewer }) {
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
		body: () => <AppearanceSettings language={language} theme={theme} />,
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
