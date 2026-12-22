// The pages around a list (the notes, the documents, the schedules, the projects and one of them, the apps, the
// connectors, the usage), each morphed in from its stream, and an app's own page.

import type { Child } from "hono/jsx";
import type { ChatSummary } from "../agent/chat-list.ts";
import type { NotesData } from "../agent/note-model.ts";
import { type Language, t } from "../i18n.ts";
import { AppDeleteDialog } from "./apps.tsx";
import { SearchIcon, XIcon } from "./icons.tsx";
import { ViewerPanel } from "./panel.tsx";
import { NewProjectButton } from "./projects.tsx";
import type { Viewer } from "./settings.tsx";
import { documentTitle, Shell } from "./shell.tsx";
import type { PageOpen } from "./sidebar.tsx";
import type { Theme } from "./theme.ts";
import { RemovalDialog } from "./usage.tsx";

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
