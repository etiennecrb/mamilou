import type { ConversationId, ConversationView } from "@earendil-works/pi-durable";
import type { Child } from "hono/jsx";
import type { ChatSummary } from "../agent/chat-list.ts";
import type { ConnectorSwitch } from "../agent/connectors.ts";
import type { PanelContext } from "../agent/librarian.ts";
import type { ModelPicker } from "../agent/model-choice.ts";
import type { NotesData, NoteVersions } from "../agent/note-model.ts";
import type { ToolLabels } from "../agent/tool-labels.ts";
import type { RequestIds } from "../agent/transcript.ts";
import type { ConversationCost } from "../agent/usage.ts";
import { assistantName, type Language, t } from "../i18n.ts";
import { AppDeleteDialog } from "./apps.tsx";
import { Entries, isBusy } from "./chat.tsx";
import { Composer, SpendWarning } from "./composer.tsx";
import { Dialog } from "./dialog.tsx";
import { ImageViewer } from "./files.tsx";
import {
	ArrowDownIcon,
	FolderIcon,
	GitBranchIcon,
	PanelLeftIcon,
	SearchIcon,
	StopIcon,
	UsersIcon,
	XIcon,
} from "./icons.tsx";
import { Live } from "./live.tsx";
import { type Authors, MessageMenu } from "./message.tsx";
import { Panel, PanelToggle, panelOf, ViewerPanel } from "./panel.tsx";
import { PersonMark } from "./person.tsx";
import { NewProjectButton } from "./projects.tsx";
import { SearchDialog } from "./search.tsx";
import { SettingsDialog, type Viewer } from "./settings.tsx";
import { type PageOpen, projectsOf, Sidebar, ThreadDialogs, ThreadMenu } from "./sidebar.tsx";
import type { Theme } from "./theme.ts";
import { RemovalDialog } from "./usage.tsx";

/** Where the page's modules are served (`public/app/`), under the asset version: `/app/<version>/main.js`. */
export const APP_MODULES = "/app/";

/** The browser tab's title for a header title: the conversation's name, then the app's. */
function documentTitle(title: string): string {
	const app = assistantName();
	return title === app ? app : `${title} · ${app}`;
}

/**
 * The header's title, sent again when a conversation's title changes: its name, or the app's for a conversation the
 * list has no record of (the draft, a deleted thread), after its project's chip when it is in one, which links to the
 * project's page, and before a pill that says the family reads it, with the face of whose it is when it is someone
 * else's. It carries the tab title too, so app/sidebar.js copies it into `document.title` without knowing how it is
 * made.
 */
export function ThreadHeader({ conversation, language }: { conversation?: ChatSummary; language: Language }) {
	const title = conversation?.title ?? assistantName();
	const project = conversation?.project;
	return (
		<span class="thread-heading" data-document-title={documentTitle(title)}>
			{project !== undefined && (
				<a class="thread-heading-project" href={`/projects/${project.id}`}>
					<FolderIcon />
					<span class="truncate">{project.title}</span>
				</a>
			)}
			<span class="thread-heading-title">{title}</span>
			{conversation?.shared === true && (
				<span
					class="thread-heading-shared"
					data-tooltip={
						conversation.mine
							? t(language, "sharedWithFamily")
							: t(language, "sharedBy", { name: conversation.owner.name })
					}
					data-side="bottom"
					data-align="center"
				>
					{conversation.mine ? (
						<UsersIcon />
					) : (
						<PersonMark
							name={conversation.owner.name}
							picture={conversation.owner.picture}
							class="thread-heading-face"
						/>
					)}
					<span class="thread-heading-shared-label">{t(language, "sharedShort")}</span>
				</span>
			)}
			{conversation?.branch !== undefined && <BranchChip from={conversation.branch.from} language={language} />}
		</span>
	);
}

/** A branch's chip after its title: a link to the conversation it was made from, while the reader reads that one. */
function BranchChip({ from, language }: { from?: { id: number; title: string }; language: Language }) {
	const label = <span class="thread-heading-branch-label">{t(language, "branchedShort")}</span>;
	if (from === undefined) {
		return (
			<span class="thread-heading-branch">
				<GitBranchIcon />
				{label}
			</span>
		);
	}
	return (
		<a
			class="thread-heading-branch"
			href={`/c/${from.id}`}
			aria-label={t(language, "branchedFrom", { title: from.title })}
			data-tooltip={t(language, "branchedFrom", { title: from.title })}
			data-side="bottom"
			data-align="center"
		>
			<GitBranchIcon />
			{label}
		</a>
	);
}

/**
 * The conversation's actions menu at the header's right, sent again when its state changes (starred, archived); none
 * for a conversation the list has no record of.
 */
export function ThreadActions({ conversation, language }: { conversation?: ChatSummary; language: Language }) {
	return conversation === undefined ? null : (
		<ThreadMenu conversation={conversation} language={language} id="header-thread" header />
	);
}

/**
 * What a button with `hx-confirm` asks before its request goes, in place of the browser's own prompt: app/dialogs.js fills in
 * the question, the button's `data-confirm-detail` when it has one, and its `data-confirm-label`, and sends the request
 * once it is confirmed.
 */
function ConfirmDialog({ language }: { language: Language }) {
	return (
		<Dialog
			id="confirm-dialog"
			labelledBy="confirm-dialog-question"
			describedBy="confirm-dialog-detail"
			alert
			header={
				<>
					{/* biome-ignore lint/a11y/useHeadingContent: app/dialogs.js writes the question in before the dialog opens. */}
					<h2 id="confirm-dialog-question" data-confirm-question />
					<p id="confirm-dialog-detail" data-confirm-detail hidden />
				</>
			}
		>
			<footer>
				<button class="btn" data-variant="outline" type="button" data-dialog-close>
					{t(language, "cancel")}
				</button>
				{/* Each asking button names its own answer (`data-confirm-label`); this one is for one that does not. */}
				<button
					class="btn"
					data-variant="destructive"
					type="button"
					data-confirm-yes
					data-default-label={t(language, "confirm")}
				/>
			</footer>
		</Dialog>
	);
}

/** The header on the Notes page: "Notes", or the open note's title, which names the tab too. */
export function NotesHeader({ title }: { title: string }) {
	return (
		<div class="flex min-w-0 items-center gap-1">
			<span
				class="block min-w-0 flex-1 truncate font-display text-base font-semibold tracking-tight"
				data-document-title={documentTitle(title)}
			>
				{title}
			</span>
		</div>
	);
}

/**
 * What every page shares: the head, the sidebar, and the header with its toggle, around a view's own title region and
 * content. The body's attributes say what the view needs: a stream to connect to (`stream`), and for a conversation
 * whether a run is under way and whether it has a message yet.
 */
function Shell({
	title,
	conversations,
	active,
	notes,
	pageOpen,
	documents,
	apps,
	projectOpen,
	projectIn,
	language,
	theme,
	timeZone,
	assetVersion,
	stream,
	busy,
	empty,
	next,
	header,
	actions,
	menu,
	panel,
	panelOpen,
	dialogs,
	viewer,
	back,
	cloudVoice,
	children,
}: {
	/** The header's title, which names the browser tab too. */
	title: string;
	conversations: readonly ChatSummary[];
	active?: ConversationId;
	notes?: NotesData;
	/** Which of the sidebar's pages, under its search, the view is, which its row marks. */
	pageOpen?: PageOpen;
	/** Whether there are documents, with a sandbox: the sidebar links their page. */
	documents?: boolean;
	/** Whether a catalog entry is the family's apps service: the sidebar links the Apps page. */
	apps?: boolean;
	/** The project the view shows, which the sidebar's projects mark. */
	projectOpen?: number;
	/** The project the draft page starts a conversation in, which the sidebar's projects mark too. */
	projectIn?: number;
	language: Language;
	theme: Theme;
	timeZone: string;
	assetVersion: string;
	stream?: string;
	busy?: boolean;
	empty?: boolean;
	/** Where the language switch comes back to. */
	next: string;
	/** The header's title region, which the stream sends again. */
	header: Child;
	/** What the header shows after its title: the panel's button. */
	actions?: Child;
	/** The view's actions menu at the header's right, which the stream sends again; none on a view without one. */
	menu?: Child;
	/** The panel beside the view: a conversation's, or the viewer and the note pane on a page without one. */
	panel?: Child;
	/** The panel's pane the page opens on: the note pane, on the Notes page's address for a note. */
	panelOpen?: "note";
	/** Dialogs of the view's own, beside the page's. */
	dialogs?: Child;
	/** Who is signed in: the sidebar's foot and Settings say so. */
	viewer?: Viewer;
	/**
	 * The page a swipe to the right goes back to on a touch screen (app/sidebar.js), for a page that has one: an app's
	 * goes to the Apps page. Without one, the swipe opens the sidebar.
	 */
	back?: string;
	/** Whether read aloud has a cloud voice (SPEECH): its item shows with no voice on the device (app/speech.js). */
	cloudVoice?: boolean;
	children: Child;
}) {
	return (
		<html
			lang={language}
			data-theme={theme}
			class={theme === "dark" ? "dark" : undefined}
			data-panel={panelOpen}
			data-back={back}
			data-cloud-voice={cloudVoice === true ? "" : undefined}
		>
			<head>
				<meta charset="utf-8" />
				<meta
					name="viewport"
					content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"
				/>
				<title>{documentTitle(title)}</title>
				<meta name="theme-color" content="#151514" media="(prefers-color-scheme: dark)" />
				<meta name="theme-color" content="#fafaf9" media="(prefers-color-scheme: light)" />
				<meta name="mobile-web-app-capable" content="yes" />
				<meta name="apple-mobile-web-app-capable" content="yes" />
				<meta name="apple-mobile-web-app-status-bar-style" content="default" />
				{/* The home screen's name on iOS, which would otherwise offer the open conversation's title. */}
				<meta name="apple-mobile-web-app-title" content={assistantName()} />
				{/* htmx must not add inline styles or evaluate code: the CSP allows neither. */}
				<meta name="htmx-config" content='{"includeIndicatorStyles":false,"allowEval":false}' />
				{/* With its cookies: behind Cloudflare Access, a manifest request without them gets the sign-in page. */}
				<link rel="manifest" href={`/manifest.webmanifest?v=${assetVersion}`} crossorigin="use-credentials" />
				<link rel="icon" href={`/icon.svg?v=${assetVersion}`} type="image/svg+xml" />
				<link rel="apple-touch-icon" href={`/icon-apple-180.png?v=${assetVersion}`} />
				<link rel="stylesheet" href={`/app.css?v=${assetVersion}`} />
				{/* Applies the light/dark preference before first paint, so the page never flashes white. */}
				<script src={`/theme.js?v=${assetVersion}`} />
				<script defer src={`/vendor/htmx.min.js?v=${assetVersion}`} />
				<script defer src={`/vendor/htmx-sse.min.js?v=${assetVersion}`} />
				<script defer src={`/vendor/idiomorph-ext.min.js?v=${assetVersion}`} />
				<script defer src={`/vendor/basecoat.min.js?v=${assetVersion}`} />
				<script defer src={`/vendor/basecoat-sidebar.min.js?v=${assetVersion}`} />
				<script defer src={`/vendor/basecoat-dropdown-menu.min.js?v=${assetVersion}`} />
				<script defer src={`/vendor/basecoat-combobox.min.js?v=${assetVersion}`} />
				<script defer src={`/vendor/basecoat-toast.min.js?v=${assetVersion}`} />
				{/* A module, after the deferred scripts as they are in order: its folder carries the version, so the
				    modules it imports carry it too. */}
				<script type="module" src={`${APP_MODULES}${assetVersion}/main.js`} />
			</head>
			<body
				class="flex bg-background text-foreground antialiased"
				data-busy={busy === undefined ? undefined : String(busy)}
				data-empty={empty === undefined ? undefined : String(empty)}
				hx-ext={stream === undefined ? undefined : "sse,morph"}
				sse-connect={stream}
				data-service-worker={`/sw.js?v=${assetVersion}`}
			>
				<aside id="sidebar" class="sidebar" data-side="left" aria-hidden="false">
					<Sidebar
						conversations={conversations}
						active={active}
						notes={notes}
						pageOpen={pageOpen}
						documents={documents}
						apps={apps}
						projectOpen={projectOpen}
						projectIn={projectIn}
						viewer={viewer}
						language={language}
						timeZone={timeZone}
						assetVersion={assetVersion}
					/>
				</aside>

				<div class="page-column relative flex min-w-0 flex-1 flex-col">
					<header class="app-header">
						<button
							class="btn main-sidebar-toggle"
							data-variant="ghost"
							data-size="icon-sm"
							type="button"
							aria-label={t(language, "showSidebar")}
							aria-controls="sidebar"
							aria-expanded="true"
							data-tooltip={t(language, "showSidebar")}
							data-side="bottom"
							data-align="start"
							data-sidebar-toggle
						>
							<PanelLeftIcon />
						</button>
						<div id="thread-title" class="min-w-0 flex-1" sse-swap="title">
							{header}
						</div>
						{actions}
						{menu !== undefined && (
							<div id="thread-actions" class="flex" sse-swap="thread-actions">
								{menu}
							</div>
						)}
					</header>

					{children}
				</div>

				{panel}

				<SettingsDialog next={next} language={language} theme={theme} viewer={viewer} />
				<SearchDialog language={language} />
				<ThreadDialogs projects={projectsOf(notes, conversations)} language={language} />
				<ConfirmDialog language={language} />
				{dialogs}
				<ImageViewer language={language} />
				{/* Where app/connection.js says that Mamilou cannot be reached, or that a request failed: Basecoat's toaster, with the
				    words it uses. */}
				<div
					id="toaster"
					class="toaster"
					data-offline-title={t(language, "toastOfflineTitle")}
					data-offline-detail={t(language, "toastOfflineDetail")}
					data-unreachable-title={t(language, "toastUnreachableTitle")}
					data-unreachable-detail={t(language, "toastUnreachableDetail")}
					data-failed-title={t(language, "toastFailedTitle")}
					data-failed-detail={t(language, "toastFailedDetail")}
				/>
				{/* The one live region: app/transcript.js says here, once, that an answer finished, rather than on every snapshot. */}
				<div id="announcer" class="sr-only" role="status" aria-live="polite" aria-atomic="true" />
			</body>
		</html>
	);
}

export function Page({
	conversations,
	notes,
	active,
	view,
	panel,
	draft,
	language,
	theme,
	labels,
	timeZone,
	mapsKey,
	documents,
	apps,
	assetVersion,
	viewer,
	authors,
	versions,
	requests,
	connectors,
	model,
	spend,
	dictation,
	cloudVoice,
}: {
	conversations: readonly ChatSummary[];
	/** The notes, whose projects the sidebar lists. */
	notes?: NotesData;
	/** The open conversation; absent on the draft page of a chat that has no message yet. */
	active?: ConversationId;
	/** The open conversation's committed state; absent on the draft page. */
	view?: ConversationView;
	/** What the open conversation's panel shows beside it: its project, and with a sandbox its libraries. */
	panel?: PanelContext;
	/**
	 * What the draft page's chat starts in: a project, and, with a sandbox, the switch that starts it without the
	 * library.
	 */
	draft?: { project?: { id: number; title: string }; library: boolean };
	language: Language;
	theme: Theme;
	/** The interface's names for tools it has no copy for, so every card does not need its own request. */
	labels: ToolLabels;
	/** The zone whose calendar days group the sidebar's threads. */
	timeZone: string;
	/** The browser key the assistant's maps are drawn with, when it can show any. */
	mapsKey?: string;
	/** Whether there are documents, with a sandbox: the sidebar links their page. */
	documents?: boolean;
	/** Whether a catalog entry is the family's apps service: the sidebar links the Apps page. */
	apps?: boolean;
	/** The content hash on the asset and icon URLs, so new HTML never runs a stale script or shows a stale icon. */
	assetVersion: string;
	/** Who is signed in. */
	viewer?: Viewer;
	/** Who wrote the open conversation's messages, for the reader. */
	authors?: Authors;
	/** The versions of the notes its answers changed, for their chips' undo. */
	versions?: NoteVersions;
	/** The request IDs its messages were sent with (`requestIdsOf`). */
	requests?: RequestIds;
	/** The set-up connectors and whether the open conversation, or the draft, has each (`connectors.ts`). */
	connectors?: readonly ConnectorSwitch[];
	/**
	 * The entries of MODELS, and the one the open conversation, or the draft, answers with: the composer offers them, and
	 * so does a new schedule's card.
	 */
	model?: ModelPicker;
	/** What the open conversation cost so far, with its warning's amount: past it, a line above the composer says so. */
	spend?: ConversationCost;
	/** Whether TRANSCRIPTION is set: the composer has a mic. */
	dictation?: boolean;
	/** Whether read aloud has a cloud voice (SPEECH). */
	cloudVoice?: boolean;
}) {
	const open = conversations.find((conversation) => conversation.id === active);
	const isEmpty = view === undefined || view.entries.length === 0;
	// The composer's library switch, with a sandbox: a draft's goes with its first message, a conversation's posts at once.
	let librarySwitch: { on: boolean; post?: string } | undefined;
	if (active === undefined) {
		librarySwitch = draft?.library === true ? { on: true } : undefined;
	} else if (panel?.library !== undefined) {
		librarySwitch = { on: panel.library.access, post: `/c/${active}/library/access` };
	}
	// Its connectors' switches: a draft's go with its first message, a conversation's post at once.
	const connectorSwitches =
		connectors === undefined
			? undefined
			: { switches: connectors, post: active === undefined ? undefined : `/c/${active}/connectors` };
	// Its model picker: a draft's pick goes with its first message, a conversation's posts at once.
	const modelPicker =
		model === undefined ? undefined : { picker: model, post: active === undefined ? undefined : `/c/${active}/model` };
	const busy = view !== undefined && isBusy(view);
	// The draft has nothing to show beside it yet.
	const conversation =
		active !== undefined && view !== undefined ? { id: active, panel: panelOf(view.entries) } : undefined;
	return (
		<Shell
			title={open?.title ?? assistantName()}
			conversations={conversations}
			notes={notes}
			documents={documents}
			apps={apps}
			active={active}
			projectIn={active === undefined ? draft?.project?.id : undefined}
			language={language}
			theme={theme}
			timeZone={timeZone}
			assetVersion={assetVersion}
			// The draft page has nothing to stream and no conversation to stream it from.
			stream={active === undefined ? undefined : `/c/${active}/stream`}
			busy={busy}
			empty={isEmpty}
			next={active === undefined ? "/" : `/c/${active}`}
			viewer={viewer}
			cloudVoice={cloudVoice}
			header={<ThreadHeader conversation={open} language={language} />}
			menu={<ThreadActions conversation={open} language={language} />}
			actions={conversation !== undefined && <PanelToggle plan={conversation.panel.plan} language={language} />}
			dialogs={view !== undefined && <MessageMenu language={language} />}
			panel={
				conversation !== undefined && (
					<Panel
						conversation={conversation.id}
						data={conversation.panel}
						notes={notes}
						context={panel}
						busy={busy}
						language={language}
						assetVersion={assetVersion}
					/>
				)
			}
		>
			<main id="scroller" class="flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
				<div class="mx-auto flex min-h-full w-full max-w-3xl flex-col px-4 py-6">
					<div id="welcome" class={isEmpty ? "flex flex-1 flex-col" : "hidden"}>
						<div class="empty border-0">
							<header class="max-w-none">
								<h1 class="font-display text-3xl font-semibold tracking-tight">{t(language, "welcome")}</h1>
							</header>
							<section id="welcome-composer" class="w-full max-w-3xl">
								{isEmpty && (
									<Composer
										post={active === undefined ? "/new/messages" : `/c/${active}/messages`}
										abort={active === undefined ? undefined : `/c/${active}/abort`}
										project={active === undefined ? draft?.project : undefined}
										library={librarySwitch}
										connectors={connectorSwitches}
										model={modelPicker}
										language={language}
										autofocus
										dictation={dictation}
									/>
								)}
							</section>
						</div>
					</div>

					{/* The transcript's snapshots are morphed into the page rather than replacing it: the nodes that did
					    not change stay, with what the reader opened or selected, and the browser's scroll anchoring
					    keeps holding on to them. */}
					{view !== undefined && (
						<>
							<div id="entries" sse-swap="entries" hx-swap="morph:innerHTML">
								<Entries
									view={view}
									language={language}
									labels={labels}
									timeZone={timeZone}
									mapsKey={mapsKey}
									library={panel?.library?.family.data}
									removed={panel?.removed}
									authors={authors}
									notes={notes}
									versions={versions}
									requests={requests}
									model={model}
								/>
							</div>
							<div id="live" class="mt-5" sse-swap="live" hx-swap="morph:innerHTML">
								<Live
									view={view}
									language={language}
									labels={labels}
									requests={requests}
									authors={authors}
									library={panel?.library?.family.data}
								/>
							</div>
						</>
					)}
					{/* The reader's messages on their way (`PendingMessageTemplate`), after the transcript and outside what its
					    snapshots morph, so each stays put until one brings it; on the draft page, alone. */}
					<div id="pending-messages" class="mt-5 space-y-5 empty:hidden" />
				</div>
			</main>

			<footer id="composer-footer" class="composer-bar">
				{/* Shown by app/transcript.js while the reader is scrolled up, away from the newest turn. */}
				<button id="jump-latest" class="btn jump-latest" data-variant="outline" data-size="sm" type="button" hidden>
					<ArrowDownIcon />
					<span class="jump-latest-label">{t(language, "jumpToLatest")}</span>
				</button>
				{/* Shown by app/speech.js while an answer is read aloud: a phone's menu that started it closes on the click. */}
				<button
					id="stop-reading"
					class="btn stop-reading"
					data-variant="outline"
					data-size="sm"
					type="button"
					data-started-label={t(language, "readingAloud")}
					data-stopped-label={t(language, "readingStopped")}
					data-failed-label={t(language, "voiceSpeakFailed")}
				>
					<StopIcon />
					{t(language, "stopReading")}
				</button>
				<div id="footer-composer" class="mx-auto w-full max-w-3xl px-4">
					{/* Sent again by the stream as runs start and end (`spend`), outside the composer, which moves. */}
					{active !== undefined && (
						<div id="spend-warning" sse-swap="spend">
							<SpendWarning cost={spend} language={language} />
						</div>
					)}
					{!isEmpty && active !== undefined && (
						<Composer
							post={`/c/${active}/messages`}
							abort={`/c/${active}/abort`}
							library={librarySwitch}
							connectors={connectorSwitches}
							model={modelPicker}
							language={language}
							autofocus
							dictation={dictation}
						/>
					)}
				</div>
			</footer>
		</Shell>
	);
}

/**
 * A page's title, large, over the line that says what the page is for: outside what its stream replaces, since neither
 * changes. The header's small title gives way to it (app.css), so the page is named once.
 */
function PageTitle({ title, lead, action }: { title: string; lead: string; action?: Child }) {
	return (
		<header class="page-head">
			{action === undefined ? (
				<h1 class="page-title">{title}</h1>
			) : (
				<div class="library-header">
					<h1 class="page-title">{title}</h1>
					{action}
				</div>
			)}
			<p class="page-lead">{lead}</p>
		</header>
	);
}

/**
 * The search of a page that lists things, the Notes page's notes or the Documents page's files, keyed like the
 * conversations' ("/", app/sidebar.js): it sits outside what the stream replaces, so what is typed survives an update.
 */
function PageSearch({ label, empty }: { label: string; empty: string }) {
	return (
		<div class="notes-search">
			<div class="input-group">
				<input id="page-search" type="search" placeholder={label} aria-label={label} aria-keyshortcuts="/" />
				<span data-align="start" aria-hidden="true">
					<SearchIcon />
				</span>
				<span data-align="end" data-key-hint aria-hidden="true">
					<kbd class="kbd">/</kbd>
				</span>
			</div>
			<p id="page-search-empty" class="mt-3 text-sm text-muted-foreground" role="status" hidden>
				{empty}
			</p>
		</div>
	);
}

/**
 * What a page around a list takes from its route: the sidebar's conversations and notes, the reader's settings, its
 * title, and its content (`main`), as its stream sends it again.
 */
type ListPageProps = {
	conversations: readonly ChatSummary[];
	notes: NotesData;
	title: string;
	main: Child;
	documents?: boolean;
	apps?: boolean;
	viewer?: Viewer;
	language: Language;
	theme: Theme;
	timeZone: string;
	assetVersion: string;
};

/**
 * A page around a list, at `path`: its content is morphed in from its stream (`<path>/stream`) as what it lists
 * changes, and fetched again (`<path>/main`) once the reader stops editing. `open` is what the sidebar marks.
 */
function ListPage({
	path,
	open,
	search,
	panel,
	panelOpen,
	menu,
	dialogs,
	title,
	lead,
	action,
	wide,
	main,
	...frame
}: ListPageProps & {
	path: string;
	open: { pageOpen: PageOpen } | { projectOpen: number };
	/** The page's line under its title, which says what it is for: the page then shows its title large, over it. */
	lead?: string;
	/** A button beside that large title, such as the Projects page's New project. */
	action?: Child;
	/** Content wider than a list's, for a page that lays some of it side by side: a project's. */
	wide?: boolean;
	search?: Child;
	panel?: Child;
	panelOpen?: "note";
	menu?: Child;
	dialogs?: Child;
}) {
	return (
		<Shell
			{...frame}
			{...open}
			title={title}
			stream={`${path}/stream`}
			next={path}
			header={<NotesHeader title={title} />}
			menu={menu}
			panel={panel}
			panelOpen={panelOpen}
			dialogs={dialogs}
		>
			<NotesMain
				main={main}
				refresh={`${path}/main`}
				search={search}
				wide={wide}
				heading={lead === undefined ? undefined : <PageTitle title={title} lead={lead} action={action} />}
			/>
		</Shell>
	);
}

/**
 * The Notes page (`/notes`): what the assistant keeps between conversations, the whole of it, with a search over the
 * notes. A note opens in the panel; the page's address for a note (`/notes/:id`) is this page with that note open there
 * (`note`, its region, `NoteRegion`).
 */
export function NotesPage({ note, ...props }: ListPageProps & { note?: Child }) {
	return (
		<ListPage
			{...props}
			path="/notes"
			open={{ pageOpen: "notes" }}
			lead={t(props.language, "notesLead")}
			search={<PageSearch label={t(props.language, "searchNotes")} empty={t(props.language, "noNotesMatch")} />}
			panel={<ViewerPanel language={props.language} assetVersion={props.assetVersion} note={note} />}
			panelOpen={note === undefined ? undefined : "note"}
		/>
	);
}

/**
 * The Documents page (`/library`): the family's documents and each project's, with a search over them. A file opens in
 * the panel's viewer, as beside a conversation.
 */
export function DocumentsPage(props: ListPageProps) {
	return (
		<ListPage
			{...props}
			documents
			path="/library"
			open={{ pageOpen: "documents" }}
			lead={t(props.language, "documentsLead")}
			search={<PageSearch label={t(props.language, "searchDocuments")} empty={t(props.language, "noDocumentsMatch")} />}
			panel={<ViewerPanel language={props.language} assetVersion={props.assetVersion} />}
		/>
	);
}

/** The Scheduled page (`/scheduled`): the reader's schedules and the family's, which change as their runs go. */
export function ScheduledPage(props: ListPageProps) {
	return (
		<ListPage {...props} path="/scheduled" open={{ pageOpen: "scheduled" }} lead={t(props.language, "scheduledLead")} />
	);
}

/**
 * The Projects page (`/projects`): the active projects and the archived ones, which change as projects and their
 * conversations do. New project, beside its title, opens the sidebar's dialog, which every page has.
 */
export function ProjectsPage(props: ListPageProps) {
	return (
		<ListPage
			{...props}
			path="/projects"
			open={{ pageOpen: "projects" }}
			lead={t(props.language, "projectsLead")}
			action={<NewProjectButton language={props.language} />}
		/>
	);
}

/**
 * The Apps page (`/apps`): the family's apps, the shares that wait and those hidden from Mamilou, which change as the
 * list Mamilou reads from the service does. Deleting one asks for its name again in a dialog of its own.
 */
export function AppsPage(props: ListPageProps) {
	return (
		<ListPage
			{...props}
			path="/apps"
			open={{ pageOpen: "apps" }}
			lead={t(props.language, "appsLead")}
			dialogs={<AppDeleteDialog language={props.language} />}
		/>
	);
}

/**
 * An app's page (`/apps/<owner>/<name>`), over the whole page: its screen alone, drawn in a frame (app/screens.js). Its
 * content is never sent again by a stream, which would draw the frame again: only the sidebar follows the
 * conversations. A swipe to the right goes back to the Apps page. On a phone it opens as the panel does: a thin bar
 * that says App and closes it, then the screen over the rest.
 */
export function AppPage({
	path,
	main,
	title,
	...frame
}: Omit<ListPageProps, "notes"> & { notes?: NotesData; path: string }) {
	return (
		<Shell
			{...frame}
			pageOpen="apps"
			title={title}
			stream={`${path}/stream`}
			next={path}
			header={<NotesHeader title={title} />}
			back="/apps"
		>
			<header class="panel-header app-bar">
				<h1 class="panel-title">{t(frame.language, "appBar")}</h1>
				<a class="btn" data-variant="ghost" data-size="icon-sm" href="/apps" aria-label={t(frame.language, "appClose")}>
					<XIcon />
				</a>
			</header>
			<main id="app-scroller" class="flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
				{/* Over the frame's left edge on a phone, where a swipe to the right starts as on the bar: the frame keeps
				    its own touches. In the scroller, so a drag down from it still scrolls the screen. */}
				<div class="app-edge" aria-hidden="true" />
				<div class="app-page">{main}</div>
			</main>
		</Shell>
	);
}

/** The owner's connectors page, or a server's review, at `path` (`ui/connectors.tsx`): no list of the sidebar's. */
export function ConnectorsPage({ path, ...props }: ListPageProps & { path: string }) {
	return (
		<ListPage
			{...props}
			path={path}
			open={{ pageOpen: "connectors" }}
			// The catalog says what it is for; a review has its own words.
			lead={path === "/connectors" ? t(props.language, "catalogIntro") : undefined}
		/>
	);
}

/**
 * The owner's usage page, this month's at `/usage` or an earlier month's at `/usage/YYYY-MM` (`ui/usage.tsx`): no list
 * of the sidebar's. Removing a person asks first in a dialog of its own.
 */
export function UsagePage({ path, ...props }: ListPageProps & { path: string }) {
	return (
		<ListPage
			{...props}
			path={path}
			open={{ pageOpen: "usage" }}
			lead={t(props.language, "usageLead")}
			dialogs={<RemovalDialog />}
		/>
	);
}

/**
 * The content of the Notes page, the Documents page, the Scheduled page and a project's, morphed in from its stream, which `refresh`
 * fetches again once the reader stops editing (app/notes.js). They behave alike, forms and libraries included, so they share
 * the id: what a button or form inside posts or fetches comes back here.
 */
function NotesMain({
	main,
	refresh,
	search,
	wide,
	heading,
}: {
	main: Child;
	refresh: string;
	search?: Child;
	wide?: boolean;
	heading?: Child;
}) {
	// Nothing scrolls it sideways: a pencil at the end of a line keeps its tooltip, invisible until hovered, laid out
	// past the screen's edge on a phone. Tables and code scroll inside themselves.
	return (
		<main id="notes-scroller" class="flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
			{heading}
			{search}
			<div
				id="notes-main"
				class={`mx-auto w-full ${wide === true ? "max-w-4xl" : "max-w-3xl"} px-4 py-6`}
				sse-swap="notes"
				hx-target="this"
				hx-swap="morph:innerHTML"
				data-refresh={refresh}
			>
				{main}
			</div>
		</main>
	);
}

/**
 * A project's page (`/projects/:id`): its project, its note, its conversations and its library, and its header's menu,
 * which its stream sends again as the project is archived or brought back. Its content is wider than a list's, for its
 * conversations and documents side by side.
 */
export function ProjectPage({ project, menu, ...props }: ListPageProps & { project: number; menu: Child }) {
	return (
		<ListPage
			{...props}
			path={`/projects/${project}`}
			open={{ projectOpen: project }}
			wide
			menu={menu}
			panel={<ViewerPanel language={props.language} assetVersion={props.assetVersion} />}
		/>
	);
}
