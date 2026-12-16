// The apps on the page: the Apps page (`/apps`), which lists the viewer's own apps, each shared with the family or
// theirs alone, the family's, with who made each, those shared with them alone, then the shares that wait for them; an
// app's page (`/apps/<owner>/<name>`), its screen alone; the chip in an answer that opens a screen again; and the box a
// screen is drawn in, which app/screens.js fills with a frame. The words of an app (its name, description, screens) are
// its author's, drawn as text.

import type { ToolCall } from "@earendil-works/pi-ai";
import type { ConversationId } from "@earendil-works/pi-durable";
import {
	type AppRow,
	type AppsView as AppsSeen,
	appName,
	appPath,
	FAMILY_LOGIN,
	namePart,
	ownerPart,
	type ScreenMessageData,
	screenCallOf,
	type WaitingShare,
} from "../agent/apps-model.ts";
import type { ToolLabels } from "../agent/tool-labels.ts";
import { type Language, t } from "../i18n.ts";
import { Dialog } from "./dialog.tsx";
import { EmptyState } from "./empty.tsx";
import { ExternalLinkIcon, EyeIcon, EyeOffIcon, LayoutGridIcon, TrashIcon, UsersIcon } from "./icons.tsx";
import { ActionsMenu } from "./menu.tsx";
import { ErrorAlert, Fold } from "./notes.tsx";
import { toolLabel } from "./tool-name.ts";

/**
 * What the Apps page shows: what the viewer sees of the apps, as last kept (`view`), whether the service answered when
 * the page read them (`read`), the apps they may delete there (`deletable`), who made each app another person made, by
 * its owner's login (`makers`), and the role the family would get of each of their own apps not shared yet, when it has
 * several (`roles`).
 */
export type AppsPageData = {
	view: AppsSeen;
	read: boolean;
	deletable: ReadonlySet<string>;
	makers: Readonly<Record<string, string>>;
	roles: Readonly<Record<string, string>>;
};

/** Whose an app is on the page: the viewer's own, the family's, or someone's who shared it with the viewer alone. */
type AppKind = "own" | "family" | "others";

/** An app's id on the page: its address's path, `owner/name`, made an element id. */
function appId(app: string): string {
	return `app-${app.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

/** The line under an app's description: whether the family has it, for one's own; else who made it. */
function AppWhose({
	row,
	kind,
	page,
	language,
}: {
	row: AppRow;
	kind: AppKind;
	page: AppsPageData;
	language: Language;
}) {
	if (kind === "own") {
		return row.shared === true ? (
			<span class="badge self-start" data-variant="secondary">
				<UsersIcon />
				{t(language, "appsSharedMark")}
			</span>
		) : (
			<span class="badge self-start" data-variant="outline">
				{t(language, "appsPrivateMark")}
			</span>
		);
	}
	const text =
		row.owner === FAMILY_LOGIN
			? t(language, "appsByFamily")
			: t(language, "appsBy", { name: page.makers[row.owner] ?? row.owner });
	return <span class="text-xs text-muted-foreground">{text}</span>;
}

/**
 * The menu's item that shares one's own app with the family, or stops sharing it, once the app's own dialog said what
 * the family will see.
 */
function ShareItem({ row, page, language }: { row: AppRow; page: AppsPageData; language: Language }) {
	const app = appName(row.app);
	const role = page.roles[row.app];
	if (row.shared === true) {
		return (
			<button
				type="button"
				role="menuitem"
				hx-post="/apps/unshare"
				hx-vals={JSON.stringify({ app: row.app })}
				hx-confirm={t(language, "appsUnshareTitle", { app })}
				data-confirm-detail={t(language, "appsUnshareDetail")}
				data-confirm-label={t(language, "appsUnshareConfirm")}
			>
				<UsersIcon />
				{t(language, "appsUnshare")}
			</button>
		);
	}
	return (
		<button
			type="button"
			role="menuitem"
			hx-post="/apps/share"
			hx-vals={JSON.stringify({ app: row.app })}
			hx-confirm={t(language, "appsShareTitle", { app })}
			data-confirm-detail={
				role === undefined ? t(language, "appsShareDetail") : t(language, "appsShareDetailRole", { role })
			}
			data-confirm-label={t(language, "appsShareConfirm")}
			data-confirm-variant="primary"
		>
			<UsersIcon />
			{t(language, "appsShare")}
		</button>
	);
}

/**
 * An app, a tile in the grid: its icon, its name, its description in two lines at most, whose it is, what is wrong with
 * it, and its address; the whole tile opens its page, and its menu sits in the corner, beside the link rather than in
 * it.
 */
function AppItem({
	row,
	kind,
	page,
	hidden,
	language,
}: {
	row: AppRow;
	kind: AppKind;
	page: AppsPageData;
	hidden?: boolean;
	language: Language;
}) {
	const id = appId(row.app);
	const name = appName(row.app);
	return (
		<li class="app-tile" id={id}>
			<span class="app-tile-icon">
				<LayoutGridIcon />
			</span>
			<a class="app-tile-link" href={appPath(row.app)}>
				{name}
			</a>
			{row.description !== "" && <p class="app-tile-description">{row.description}</p>}
			<AppWhose row={row} kind={kind} page={page} language={language} />
			{row.problem !== undefined && <p class="text-xs text-destructive">{row.problem}</p>}
			<code class="app-tile-address">{row.app}</code>
			<ActionsMenu
				id={`${id}-menu`}
				menu={`${id}-menu-items`}
				label={t(language, "appsActionsFor", { app: name })}
				class="app-tile-menu"
			>
				{row.page !== undefined && (
					<a role="menuitem" href={row.page} target="_blank" rel="noopener noreferrer">
						<ExternalLinkIcon />
						{t(language, "appsOpenInService")}
					</a>
				)}
				{kind === "own" && <ShareItem row={row} page={page} language={language} />}
				<button
					type="button"
					role="menuitem"
					hx-post="/apps/hide"
					hx-vals={JSON.stringify({ app: row.app, hidden: hidden === true ? "off" : "on" })}
				>
					{hidden === true ? <EyeIcon /> : <EyeOffIcon />}
					{t(language, hidden === true ? "appsShow" : "appsHide")}
				</button>
				{page.deletable.has(row.app) && (
					<>
						{/* biome-ignore lint/a11y/noRedundantRoles: Basecoat styles the menu's separator by its role. */}
						<hr role="separator" />
						<button
							type="button"
							role="menuitem"
							data-variant="destructive"
							data-dialog-open="app-delete-dialog"
							data-app-delete={row.app}
							data-app-name={namePart(row.app)}
						>
							<TrashIcon />
							{t(language, "appsDelete")}
						</button>
					</>
				)}
			</ActionsMenu>
		</li>
	);
}

/** A share that waits: only its app, its owner and the role it gives, with a button to accept it. */
function WaitingItem({ share, language }: { share: WaitingShare; language: Language }) {
	return (
		<li class="app-row" id={`${appId(share.app)}-waiting`}>
			<span class="flex min-w-0 flex-1 flex-col">
				<span class="text-sm font-medium">{share.app}</span>
				<span class="text-xs text-muted-foreground">
					{t(language, "appsWaitingLine", { owner: share.owner, role: share.role })}
				</span>
			</span>
			<button
				class="btn shrink-0"
				data-size="sm"
				type="button"
				hx-post="/apps/shares"
				hx-vals={JSON.stringify({ app: share.app })}
			>
				{t(language, "appsAccept")}
			</button>
		</li>
	);
}

/** A section of the Apps page: its heading, a line that says what it holds, and its apps' tiles. */
function AppsSection({
	id,
	title,
	hint,
	rows,
	kind,
	page,
	language,
}: {
	id: string;
	title: string;
	hint?: string;
	rows: readonly AppRow[];
	kind: AppKind;
	page: AppsPageData;
	language: Language;
}) {
	return (
		<section class="flex flex-col gap-2" aria-labelledby={id}>
			<h2 id={id} class="text-sm font-medium">
				{title}
			</h2>
			{hint !== undefined && <p class="text-xs text-muted-foreground">{hint}</p>}
			<ul class="app-tiles" aria-labelledby={id}>
				{rows.map((row) => (
					<AppItem row={row} kind={kind} page={page} language={language} />
				))}
			</ul>
		</section>
	);
}

/**
 * The Apps page's content: the viewer's own apps, then the family's, those shared with them alone, the shares that wait
 * for them, and those hidden from Mamilou, folded. A section with nothing in it is left out. There is no New app:
 * Mamilou makes them. `error` says why a change was refused.
 */
export function AppsView({ page, language, error }: { page: AppsPageData; language: Language; error?: string }) {
	const { view } = page;
	const hidden = new Set(view.hidden);
	const kinds: [AppKind, readonly AppRow[]][] = [
		["own", view.own],
		["family", view.family],
		["others", view.others],
	];
	const shown = (rows: readonly AppRow[]) => rows.filter((row) => !hidden.has(row.app));
	const hiddenRows = kinds.flatMap(([kind, rows]) =>
		rows.filter((row) => hidden.has(row.app)).map((row) => ({ kind, row })),
	);
	const [own, family, others] = [shown(view.own), shown(view.family), shown(view.others)];
	return (
		<div class="flex flex-col gap-6">
			<ErrorAlert error={error} />
			{!page.read && (
				<div class="alert" role="status">
					<section>{t(language, "appsUnreachable")}</section>
				</div>
			)}
			{own.length + family.length + others.length === 0 && (
				<EmptyState
					icon={<LayoutGridIcon />}
					text={t(language, "appsNone")}
					action={{ href: "/", label: t(language, "startConversation") }}
				/>
			)}
			{own.length > 0 && (
				<AppsSection
					id="apps-mine"
					title={t(language, "appsMine")}
					hint={t(language, "appsMineHint")}
					rows={own}
					kind="own"
					page={page}
					language={language}
				/>
			)}
			{family.length > 0 && (
				<AppsSection
					id="apps-family"
					title={t(language, "appsFamily")}
					rows={family}
					kind="family"
					page={page}
					language={language}
				/>
			)}
			{others.length > 0 && (
				<AppsSection
					id="apps-others"
					title={t(language, "appsOthers")}
					rows={others}
					kind="others"
					page={page}
					language={language}
				/>
			)}
			{view.waiting.length > 0 && (
				<section class="flex flex-col gap-2" aria-labelledby="apps-waiting">
					<h2 id="apps-waiting" class="text-sm font-medium">
						{t(language, "appsWaiting")}
					</h2>
					<p class="text-xs text-muted-foreground">{t(language, "appsWaitingHint")}</p>
					<ul class="app-list">
						{view.waiting.map((share) => (
							<WaitingItem share={share} language={language} />
						))}
					</ul>
				</section>
			)}
			{hiddenRows.length > 0 && (
				<Fold id="apps-hidden" label={t(language, "appsHidden", { count: hiddenRows.length })}>
					<ul class="app-tiles">
						{hiddenRows.map(({ kind, row }) => (
							<AppItem row={row} kind={kind} page={page} hidden language={language} />
						))}
					</ul>
				</Fold>
			)}
		</div>
	);
}

/**
 * Deleting an app, from its menu: the dialog asks for its name again, which app/apps.js fills in from the item that
 * opened it, and posts it with the app.
 */
export function AppDeleteDialog({ language }: { language: Language }) {
	return (
		<Dialog
			id="app-delete-dialog"
			labelledBy="app-delete-title"
			describedBy="app-delete-detail"
			alert
			header={
				<>
					<h2 id="app-delete-title">{t(language, "appsDeleteTitle")}</h2>
					<p id="app-delete-detail" data-app-delete-detail data-template={t(language, "appsDeleteDetail")} />
				</>
			}
		>
			<section>
				<form id="app-delete-form" class="form" hx-post="/apps/delete" hx-target="#notes-main" data-app-delete-form>
					<input type="hidden" name="app" />
					<input
						class="input"
						type="text"
						name="confirm"
						aria-label={t(language, "appsDeleteName")}
						placeholder={t(language, "appsDeleteName")}
						autocomplete="off"
						required
					/>
				</form>
			</section>
			<footer>
				<button class="btn" data-variant="outline" type="button" data-dialog-close>
					{t(language, "cancel")}
				</button>
				<button class="btn" data-variant="destructive" type="submit" form="app-delete-form">
					{t(language, "appsDeleteConfirm")}
				</button>
			</footer>
		</Dialog>
	);
}

/**
 * The box a screen is drawn in: app/screens.js reads the screen at `src`, then draws it in a frame with no origin and no
 * network, and sends its buttons' calls to `call`. Until then, and when it cannot be drawn, it holds a line of text.
 */
function ScreenBox({
	id,
	src,
	call,
	title,
	language,
}: {
	id: string;
	src: string;
	call: string;
	title: string;
	language: Language;
}) {
	return (
		<div
			class="screen"
			id={id}
			data-screen-src={src}
			data-screen-call={call}
			data-screen-title={title}
			data-failed={t(language, "screenFailed")}
		>
			<p class="screen-line">{t(language, "screenLoading")}</p>
		</div>
	);
}

/** An app's page's content: its screen, as the app opens it, which shows the app's views and roles itself. */
export function AppView({ app, language }: { app: string; language: Language }) {
	return (
		<ScreenBox
			id="app-screen"
			src={`${appPath(app)}/screens`}
			call={`${appPath(app)}/call`}
			title={appName(app)}
			language={language}
		/>
	);
}

/**
 * The chip a screen's call leaves in the answer: the app and the screen, which opens it again in the panel, laid out
 * afresh. A click with a modifier, or without the page's scripts, opens the app's page instead.
 */
export function ScreenChip({
	conversation,
	call,
	labels,
	language,
}: {
	conversation: ConversationId;
	call: ToolCall;
	labels?: ToolLabels;
	language: Language;
}) {
	const label = toolLabel(language, call.name, labels, call.arguments);
	// The app's page needs its owner too; a screen named by the app's name alone opens the Apps page.
	const shown = screenCallOf(call.arguments);
	const app = shown !== undefined && ownerPart(shown.app) !== undefined ? shown.app : undefined;
	const screen = `/c/${conversation}/screens/${encodeURIComponent(call.id)}`;
	return (
		<a
			class="screen-chip"
			id={`screen-${call.id}`}
			href={app === undefined ? "/apps" : appPath(app)}
			data-screen-open
			data-screen-src={screen}
			data-screen-call={`${screen}/call`}
			data-screen-message={`${screen}/message`}
			data-screen-title={label}
		>
			<LayoutGridIcon />
			<span>{label}</span>
		</a>
	);
}

/**
 * A message a screen sent for the person, a panel's "the file is in" say, where they would have written: the app's,
 * not theirs, said so above it, with who used the screen in a shared conversation.
 */
export function ScreenMessageBubble({
	data,
	by,
	language,
}: {
	data: ScreenMessageData;
	by?: string;
	language: Language;
}) {
	const app = appName(data.app);
	return (
		<div class="own-message flex flex-col items-end gap-2">
			<div class="message-author">
				<LayoutGridIcon />
				{by === undefined
					? t(language, "screenMessageBubble", { app })
					: t(language, "screenMessageBubbleBy", { app, name: by })}
			</div>
			<div class="bubble-own scheduled-prompt">{data.text}</div>
		</div>
	);
}
