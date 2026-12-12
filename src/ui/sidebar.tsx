import type { ConversationId } from "@earendil-works/pi-durable";
import type { ChatSummary } from "../agent/agent.ts";
import { initialNotes, NOTE_SUMMARY_MAX, NOTE_TITLE_MAX, type Note, type NotesData } from "../agent/note-model.ts";
import { dayNumber } from "../agent/zone.ts";
import { assistantName, type Language, t } from "../i18n.ts";
import { dateFormat } from "./dates.ts";
import { Dialog } from "./dialog.tsx";
import {
	ArchiveIcon,
	ArchiveRestoreIcon,
	ChevronDownIcon,
	ClockIcon,
	FileTextIcon,
	FolderIcon,
	FolderMinusIcon,
	FolderPlusIcon,
	FoldersIcon,
	GitBranchIcon,
	LayoutGridIcon,
	LoaderIcon,
	NotebookIcon,
	PanelLeftIcon,
	PencilIcon,
	PlusIcon,
	SearchIcon,
	SettingsIcon,
	StarIcon,
	StarOffIcon,
	TrashIcon,
	UsersIcon,
} from "./icons.tsx";
import { ActionsMenu } from "./menu.tsx";
import { PersonMark } from "./person.tsx";
import type { Viewer } from "./settings.tsx";

/**
 * Who is signed in, at the sidebar's foot, where a family sharing a laptop or a tablet looks first: their picture or
 * initial, name and address, and the gear, the whole one button that opens Settings, where they change them and,
 * behind Access, sign out for someone else. Its name is Settings, and who is signed in its description. Settings
 * answers a change with its insides again, out of band (`oob`): the button stays, so closing Settings brings the focus
 * back to it. `data-keep-mobile-sidebar-open` stops Basecoat from closing the mobile sidebar (and blurring the button)
 * while the dialog opens. No tooltip: one would widen the sidebar.
 */
export function Person({ viewer, language, oob }: { viewer?: Viewer; language: Language; oob?: boolean }) {
	return (
		<button
			id="person"
			class="person"
			type="button"
			data-dialog-open="settings-dialog"
			aria-haspopup="dialog"
			aria-label={t(language, "settings")}
			aria-describedby={viewer === undefined ? undefined : "person-signed-in"}
			data-keep-mobile-sidebar-open
			hx-swap-oob={oob ? "innerHTML" : undefined}
		>
			{viewer !== undefined && (
				<>
					<PersonMark name={viewer.name} picture={viewer.picture} class="person-mark" />
					<span id="person-signed-in" class="sr-only">
						{t(language, "signedInAs", { name: viewer.name, email: viewer.email })}
					</span>
					<span class="person-names" aria-hidden="true">
						<span class="person-name">{viewer.name}</span>
						<span class="person-email">{viewer.email}</span>
					</span>
				</>
			)}
			<span class="person-gear">
				<SettingsIcon />
			</span>
		</button>
	);
}

/** The pages under the search, as rows above the list; the Projects page's row is the list's first (`ProjectGroup`). */
export type PageOpen = "notes" | "documents" | "scheduled" | "apps" | "projects" | "connectors";

/**
 * Static sidebar chrome: the button that hides it, New chat and the way into the search (`search.tsx`), then the Notes
 * page, with a sandbox the Documents page, the Scheduled page and the Apps page, as rows above the list, which is
 * replaced over SSE and starts with the Projects page's row, and at its foot who is signed in, with the settings.
 */
export function Sidebar({
	conversations,
	active,
	notes = initialNotes(),
	projectOpen,
	pageOpen,
	documents,
	apps,
	viewer,
	language,
	timeZone,
	assetVersion,
}: {
	conversations: readonly ChatSummary[];
	/** The open conversation; absent on the new chat's draft page. */
	active?: ConversationId;
	notes?: NotesData;
	/** The project open on the page, which its row marks. */
	projectOpen?: number;
	/** Which of the pages under the search the page is, which its row marks. */
	pageOpen?: PageOpen;
	/** Whether there are documents, with a sandbox: a row links their page. */
	documents?: boolean;
	/** Whether a catalog entry is the family's apps service: a row links the Apps page. */
	apps?: boolean;
	/** Who is signed in, at the foot. */
	viewer?: Viewer;
	language: Language;
	/** The zone whose calendar days group the threads. */
	timeZone: string;
	/** The version on the brand mark's URL, so a new icon is not hidden by the browser cache. */
	assetVersion: string;
}) {
	return (
		<nav aria-label={t(language, "sidebarLabel")}>
			<header class="px-3 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
				<div class="flex items-center gap-2">
					<span class="avatar rounded-md" data-size="sm">
						<img src={`/icon.svg?v=${assetVersion}`} alt="" />
					</span>
					<span class="truncate font-display text-lg font-semibold tracking-tight">{assistantName()}</span>
					<button
						class="btn ms-auto"
						data-variant="ghost"
						data-size="icon-sm"
						type="button"
						aria-label={t(language, "hideSidebar")}
						aria-controls="sidebar"
						data-tooltip={t(language, "hideSidebar")}
						data-side="bottom"
						data-align="center"
						data-sidebar-toggle
					>
						<PanelLeftIcon />
					</button>
				</div>

				<a
					class="btn mt-3 w-full justify-start"
					data-variant="outline"
					href="/"
					data-new-chat
					data-tooltip={t(language, "newChatTitle")}
					data-side="bottom"
					data-align="center"
					aria-keyshortcuts="Meta+N Control+N"
				>
					<PlusIcon />
					{t(language, "newChat")}
					<kbd class="kbd ms-auto" data-shortcut>
						⌘N
					</kbd>
				</a>

				{/* The way into the search, which looks like the field it opens: app/search.js shows the key of the
				    platform it is on. */}
				<button
					type="button"
					class="sidebar-search mt-2"
					data-search-open
					aria-haspopup="dialog"
					aria-controls="search-dialog"
					aria-keyshortcuts="Meta+K Control+K /"
				>
					<SearchIcon />
					<span>{t(language, "searchThreads")}</span>
					<kbd class="kbd ms-auto" data-search-shortcut>
						Ctrl K
					</kbd>
				</button>
			</header>

			{/* No gap: the list goes on with the Projects page's row right under the pages, as one more of them. */}
			<section class="scrollbar gap-0">
				{/* Pages, as rows like the list's, under the search. */}
				<ul class="sidebar-pages">
					<li>
						<a href="/notes" aria-current={pageOpen === "notes" ? "page" : undefined}>
							<NotebookIcon />
							<span>{t(language, "notes")}</span>
						</a>
					</li>
					{documents && (
						<li>
							<a href="/library" aria-current={pageOpen === "documents" ? "page" : undefined}>
								<FileTextIcon />
								<span>{t(language, "library")}</span>
							</a>
						</li>
					)}
					<li>
						<a href="/scheduled" aria-current={pageOpen === "scheduled" ? "page" : undefined}>
							<ClockIcon />
							<span>{t(language, "scheduled")}</span>
						</a>
					</li>
					{apps && (
						<li>
							<a href="/apps" aria-current={pageOpen === "apps" ? "page" : undefined}>
								<LayoutGridIcon />
								<span>{t(language, "apps")}</span>
							</a>
						</li>
					)}
				</ul>
				<div id="threads" sse-swap="sidebar">
					<ThreadList
						conversations={conversations}
						active={active}
						projectOpen={pageOpen === "projects" ? "all" : projectOpen}
						notes={notes}
						language={language}
						timeZone={timeZone}
					/>
				</div>
			</section>
			{/* The border marks where the list, which scrolls under it, ends. */}
			<footer class="border-t px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
				<Person viewer={viewer} language={language} />
			</footer>
		</nav>
	);
}

/** Threads started longer ago than this many days share one "Older" group; the ones before get a group per day. */
const DAILY_GROUPS = 14;

type Group = { label: string; threads: ChatSummary[] };

/**
 * The list's groups, in order: the threads that wait on the person's answer, starred threads, then one group per calendar day the person last wrote in a thread, for
 * the last two weeks (today and yesterday by name), then everything older. Each group keeps the list's order, latest
 * first. Archived threads are in their day's group, never shown: the search finds them (`search.ts`).
 */
function groupThreads(
	conversations: readonly ChatSummary[],
	language: Language,
	timeZone: string,
	now: number,
): Group[] {
	const today = dayNumber(now, timeZone);
	const dateLabel = dateFormat(language, {
		timeZone,
		weekday: "long",
		day: "numeric",
		month: "long",
	});
	const groups = new Map<number, Group>();
	const add = (order: number, make: () => Omit<Group, "threads">, conversation: ChatSummary) => {
		let group = groups.get(order);
		if (group === undefined) {
			group = { ...make(), threads: [] };
			groups.set(order, group);
		}
		group.threads.push(conversation);
	};
	for (const conversation of conversations) {
		if (conversation.waiting && !conversation.archived) {
			add(-2, () => ({ label: t(language, "waitingForYou") }), conversation);
		} else if (conversation.pinned) {
			add(-1, () => ({ label: t(language, "starred") }), conversation);
		} else {
			const days = Math.max(0, today - dayNumber(conversation.lastMessageAt, timeZone));
			if (days === 0) {
				add(0, () => ({ label: t(language, "today") }), conversation);
			} else if (days === 1) {
				add(1, () => ({ label: t(language, "yesterday") }), conversation);
			} else if (days <= DAILY_GROUPS) {
				const label = dateLabel.format(conversation.lastMessageAt);
				add(days, () => ({ label: label.charAt(0).toUpperCase() + label.slice(1) }), conversation);
			} else {
				add(DAILY_GROUPS + 1, () => ({ label: t(language, "older") }), conversation);
			}
		}
	}
	return [...groups.entries()].sort(([a], [b]) => a - b).map(([, group]) => group);
}

/** A project the project dialog offers: its note's id and title, and whether it is the family's. */
type ProjectSummary = { id: number; title: string; family: boolean };

function projectSummary(note: Note): ProjectSummary {
	return { id: note.id, title: note.title, family: note.owner === undefined };
}

/** When a project was last written in: its conversations' last message, or its note's last change when that is later. */
export function lastActive(note: Note, conversations: readonly ChatSummary[]): number {
	return Math.max(
		note.changed.at,
		...conversations.filter((chat) => chat.project?.id === note.id).map((chat) => chat.lastMessageAt),
	);
}

/** The active projects' notes, the one written in most recently first. Archived ones are on the Projects page only. */
export function activeProjects(notes: NotesData | undefined, conversations: readonly ChatSummary[]): Note[] {
	return (notes?.notes ?? [])
		.filter((note) => note.project === true && note.state === "active")
		.sort((a, b) => lastActive(b, conversations) - lastActive(a, conversations));
}

/** The active projects, as the sidebar lists them and the project dialog offers them. */
export function projectsOf(notes: NotesData | undefined, conversations: readonly ChatSummary[]): ProjectSummary[] {
	return activeProjects(notes, conversations).map(projectSummary);
}

/** How many conversations the list shows before Show more, after the starred ones, which always show. */
const THREADS_SHOWN = 10;
/** How many of its conversations a project's fold shows before Show more. */
const PROJECT_THREADS_SHOWN = 3;

/**
 * The button under a list that shows `THREADS_SHOWN` more of its rows, a chevron before it as New has its plus, so it
 * reads as an action beside the conversations' titles. Every row is on the page, and app/sidebar.js shows as many as the reader asked for in this tab, the open conversation always. Hidden when there is
 * nothing more to show.
 */
function ShowMore({ list, shown, more, language }: { list: string; shown: number; more: boolean; language: Language }) {
	return (
		<li data-more-row hidden={!more}>
			<button
				class="thread-more"
				type="button"
				data-more={list}
				data-shown={String(shown)}
				data-keep-mobile-sidebar-open
			>
				<ChevronDownIcon />
				<span>{t(language, "showMore")}</span>
			</button>
		</li>
	);
}

/**
 * Which of `rows` start hidden, in order: those past the first `shown`, except the open conversation, and the archived
 * ones, which only the search finds. Starred rows, and those that wait on an answer, always show and do not count,
 * unless `starred` is false.
 */
function limited(
	rows: readonly ChatSummary[],
	shown: number,
	active: ConversationId | undefined,
	starred = true,
): { hidden: Set<ConversationId>; more: boolean } {
	const hidden = new Set<ConversationId>();
	let counted = 0;
	for (const row of rows) {
		if (row.archived) {
			hidden.add(row.id);
		} else if (!(starred && (row.pinned || row.waiting))) {
			counted += 1;
			if (counted > shown && row.id !== active) {
				hidden.add(row.id);
			}
		}
	}
	return { hidden, more: rows.some((row) => hidden.has(row.id) && !row.archived) };
}

/**
 * A project's actions, a Basecoat dropdown: at the end of its sidebar row, like a thread's, or in the corner of its tile
 * on the Projects page (`tile`). A new chat in it, give it to the family, archive (or bring back) and delete, which asks
 * first (`ProjectDeleteDialog`, app/sidebar.js). A row's answer is the sidebar's list; a tile's, the page's content,
 * which its buttons inherit from `#notes-main`. A touch screen opens a row's with a long press.
 */
export function ProjectRowMenu({ note, tile, language }: { note: Note; tile?: boolean; language: Language }) {
	const archived = note.state === "archived";
	const id = tile ? `project-tile-${note.id}` : `project-${note.id}`;
	const target = tile ? undefined : "#threads";
	return (
		<ActionsMenu
			id={id}
			menu={`${id}-menu`}
			label={t(language, "threadActionsFor", { title: note.title })}
			class={tile ? "app-tile-menu" : "thread-menu project-menu"}
			keepSidebar={tile ? undefined : true}
		>
			{!archived && (
				<a role="menuitem" href={`/projects/${note.id}/new`}>
					<PlusIcon />
					{t(language, "newConversation")}
				</a>
			)}
			{note.owner !== undefined && (
				<button
					type="button"
					role="menuitem"
					hx-post={`/notes/${note.id}/share`}
					hx-target={target}
					hx-confirm={t(language, "shareProjectQuestion", { title: note.title })}
					data-confirm-label={t(language, "shareProjectConfirm")}
					data-confirm-variant="primary"
				>
					<UsersIcon />
					{t(language, "shareProject")}
				</button>
			)}
			<button
				type="button"
				role="menuitem"
				hx-post={`/projects/${note.id}/${archived ? "unarchive" : "archive"}`}
				hx-target={target}
			>
				{archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
				{t(language, archived ? "unarchiveProject" : "archiveProject")}
			</button>
			{/* biome-ignore lint/a11y/noRedundantRoles: Basecoat styles the menu's separator by its role. */}
			<hr role="separator" />
			<button
				type="button"
				role="menuitem"
				data-variant="destructive"
				data-project-delete={String(note.id)}
				data-title={note.title}
			>
				<TrashIcon />
				{t(language, "deleteProject")}
			</button>
		</ActionsMenu>
	);
}

/**
 * The Projects page's row atop the conversations, as the pages' rows above it are, with New project (its +) at its end.
 * While there are active projects it is a fold: its name goes to the Projects page, and the rest of its row unfolds
 * them, each a fold of its own whose name goes to its page and whose row unfolds its latest conversations, Show more,
 * then a new chat in it; its menu is at its end. Archived projects are on the Projects page only. A fold stays as the
 * reader left it in the tab (app/transcript.js), and starts open on a project's page or one of its conversations.
 */
function ProjectGroup({
	projects,
	conversations,
	active,
	open,
	language,
}: {
	projects: readonly Note[];
	conversations: readonly ChatSummary[];
	active?: ConversationId;
	/** The project whose page is open, or the Projects page (`all`). */
	open?: number | "all";
	language: Language;
}) {
	const folds = projects.map((note) => {
		const chats = conversations
			.filter((chat) => chat.project?.id === note.id && !chat.archived)
			.sort((a, b) => b.lastMessageAt - a.lastMessageAt);
		const here = note.id === open || chats.some((chat) => chat.id === active);
		// Starred or not, a project's conversations all count: the fold is in order of the last message.
		const { hidden, more } = limited(chats, PROJECT_THREADS_SHOWN, active, false);
		return {
			here,
			row: (
				<li data-thread data-project>
					<details id={`project-fold-${note.id}`} class="project-fold" open={here}>
						<summary>
							{note.owner === undefined ? <UsersIcon /> : <FolderIcon />}
							<a
								class="project-fold-name"
								href={`/projects/${note.id}`}
								aria-current={note.id === open ? "page" : undefined}
								title={note.title}
								data-hold
							>
								{note.title}
							</a>
						</summary>
						<ul>
							{chats.map((chat) => (
								<li data-project-chat hidden={hidden.has(chat.id)}>
									<a href={`/c/${chat.id}`} aria-current={chat.id === active ? "page" : undefined} title={chat.title}>
										<BranchMark conversation={chat} language={language} />
										<span>{chat.title}</span>
										<WhoseMark conversation={chat} language={language} />
									</a>
								</li>
							))}
							<ShowMore list={`project-${note.id}`} shown={PROJECT_THREADS_SHOWN} more={more} language={language} />
							<li>
								<a class="project-fold-new" href={`/projects/${note.id}/new`}>
									<PlusIcon />
									<span>{t(language, "newChat")}</span>
								</a>
							</li>
						</ul>
					</details>
					<ProjectRowMenu note={note} language={language} />
				</li>
			),
		};
	});
	const current = open === "all" ? "page" : undefined;
	return (
		<ul>
			<li>
				{folds.length === 0 ? (
					// Nothing to unfold: the row is the page's link alone, as the pages' rows above it are.
					<a href="/projects" aria-current={current}>
						<FoldersIcon />
						<span>{t(language, "projects")}</span>
					</a>
				) : (
					<details id="projects-fold" class="project-fold" open={folds.some((fold) => fold.here)}>
						<summary data-active={current === undefined ? undefined : "true"}>
							<FoldersIcon />
							<a class="project-fold-name" href="/projects" aria-current={current}>
								{t(language, "projects")}
							</a>
						</summary>
						<ul>{folds.map((fold) => fold.row)}</ul>
					</details>
				)}
				{/* In a box of its own: Basecoat makes a row of a button that is the row's child. */}
				<span class="projects-new">
					<button
						class="btn size-6"
						data-variant="ghost"
						type="button"
						aria-label={t(language, "newProject")}
						data-tooltip={t(language, "newProject")}
						data-side="bottom"
						data-align="end"
						data-new-project=""
						data-keep-mobile-sidebar-open
					>
						<PlusIcon />
					</button>
				</span>
			</li>
		</ul>
	);
}

/**
 * The part of the sidebar sent again when a conversation's title or state changes, the person writes, or a run starts
 * or ends. A running thread's row shows a spinner where its menu button is, until the button shows, and one whose
 * question waits for the person's answer a dot there. The projects come first.
 */
export function ThreadList({
	conversations,
	active,
	projectOpen,
	notes,
	language,
	timeZone,
	now = Date.now(),
}: {
	conversations: readonly ChatSummary[];
	active?: ConversationId;
	/** The project whose page is open, or the Projects page (`all`). */
	projectOpen?: number | "all";
	/** The notes, whose projects the list starts with. */
	notes?: NotesData;
	language: Language;
	timeZone: string;
	/** What "today" is; a test sets it. */
	now?: number;
}) {
	const projects = activeProjects(notes, conversations);
	const groups = groupThreads(conversations, language, timeZone, now);
	const { hidden, more } = limited(
		groups.flatMap((group) => group.threads),
		THREADS_SHOWN,
		active,
	);
	// A group whose rows all start hidden, archived or past Show more, starts hidden too: app/sidebar.js shows it as Show
	// more reaches them.
	return (
		<div class="thread-list px-2 pb-2">
			<ProjectGroup
				projects={projects}
				conversations={conversations}
				active={active}
				open={projectOpen}
				language={language}
			/>
			{groups.map((group) => (
				<div class="thread-group" hidden={group.threads.every((conversation) => hidden.has(conversation.id))}>
					<h3 class="mb-1 px-1 text-xs font-medium text-muted-foreground">{group.label}</h3>
					<ul>
						{group.threads.map((conversation) => (
							<li
								data-thread
								data-archived={conversation.archived ? true : undefined}
								data-starred={conversation.pinned ? true : undefined}
								data-waiting={conversation.waiting && !conversation.archived ? true : undefined}
								hidden={hidden.has(conversation.id)}
							>
								<a
									href={`/c/${conversation.id}`}
									aria-current={conversation.id === active ? "page" : undefined}
									title={conversation.title}
									data-hold
								>
									{conversation.scheduled === true && (
										<span class="thread-scheduled" role="img" aria-label={t(language, "scheduledRun")}>
											<ClockIcon />
										</span>
									)}
									<BranchMark conversation={conversation} language={language} />
									<span>{conversation.title}</span>
									<WhoseMark conversation={conversation} language={language} />
								</a>
								{conversation.running && (
									<span class="thread-spinner" role="img" aria-label={t(language, "threadRunning")}>
										<LoaderIcon />
									</span>
								)}
								{conversation.waiting && (
									<span class="thread-waiting" role="img" aria-label={t(language, "threadWaiting")} />
								)}
								<ThreadMenu conversation={conversation} language={language} id={`thread-${conversation.id}`} />
							</li>
						))}
					</ul>
				</div>
			))}
			<ul class="thread-more-list">
				<ShowMore list="threads" shown={THREADS_SHOWN} more={more} language={language} />
			</ul>
		</div>
	);
}

/**
 * Whose a row's conversation is, after its title: someone else's picture or initial when it is theirs, shared with the
 * reader, and the family's mark on the reader's own shared ones. Nothing on a private one, which is the reader's. A
 * family project's conversations are all shared, so its fold marks only the others'.
 */
function WhoseMark({ conversation, language }: { conversation: ChatSummary; language: Language }) {
	if (!conversation.mine) {
		return (
			<PersonMark
				name={conversation.owner.name}
				picture={conversation.owner.picture}
				label={t(language, "sharedBy", { name: conversation.owner.name })}
				class="thread-whose"
			/>
		);
	}
	if (conversation.shared && conversation.project?.family !== true) {
		return (
			<span class="thread-whose" role="img" aria-label={t(language, "sharedWithFamily")}>
				<UsersIcon />
			</span>
		);
	}
	return null;
}

/** What deleting a thread says of the `count` branches made from it. */
function branchesLine(count: number | undefined, language: Language): string {
	if (count === undefined) {
		return "";
	}
	return count === 1
		? t(language, "deleteThreadKeepsBranchOne")
		: t(language, "deleteThreadKeepsBranchMany", { count });
}

/** A branch's row starts with the branch's mark, as its header's chip does. */
function BranchMark({ conversation, language }: { conversation: ChatSummary; language: Language }) {
	return conversation.branch === undefined ? null : (
		<span class="thread-branch" role="img" aria-label={t(language, "branchedShort")}>
			<GitBranchIcon />
		</span>
	);
}

/**
 * What deleting a thread leaves: the notes it changed, as they are, the files it brought to its project, and the
 * branches made from it. Its dialog
 * names them, when there are any.
 */
function keeps(conversation: ChatSummary, language: Language): string | undefined {
	const notes = conversation.notes ?? [];
	const lines = [
		notes.length === 0 ? "" : t(language, "deleteThreadKeepsNotes", { names: notes.join(", ") }),
		conversation.project === undefined
			? ""
			: t(language, "deleteThreadKeepsFiles", { project: conversation.project.title }),
		branchesLine(conversation.branches, language),
	].filter((line) => line !== "");
	return lines.length === 0 ? undefined : lines.join(" ");
}

/**
 * A thread's actions, a Basecoat dropdown: in each sidebar row and at the right of the header. Star and archive post at once and get the list back; rename and delete open a dialog first
 * (`public/app/sidebar.js`), which posts the same way. Starring is "pinning" in the data: the thread stays at the top. Starring,
 * archiving and renaming are anyone's who reads it; sharing it or making it private, moving it and deleting it are its
 * owner's alone, and ask first what that does.
 */
export function ThreadMenu({
	conversation,
	language,
	id,
	header,
}: {
	conversation: ChatSummary;
	language: Language;
	/** Unique on the page: the header's menu and the row's can name the same thread. */
	id: string;
	/** The header's menu is labelled by the title beside it; a row's names its thread. */
	header?: boolean;
}) {
	const path = `/c/${conversation.id}`;
	const label = header ? t(language, "threadActions") : t(language, "threadActionsFor", { title: conversation.title });
	// A phone's sidebar closes on any button inside it; the menu, and the dialogs it opens, keep it open.
	return (
		<ActionsMenu
			id={id}
			menu={`${id}-menu`}
			label={label}
			tooltip={header ? label : undefined}
			class={header ? undefined : "thread-menu"}
			keepSidebar={!header}
		>
			{!conversation.archived && (
				<button
					type="button"
					role="menuitem"
					hx-post={`${path}/${conversation.pinned ? "unpin" : "pin"}`}
					hx-target="#threads"
				>
					{conversation.pinned ? <StarOffIcon /> : <StarIcon />}
					{t(language, conversation.pinned ? "unstar" : "star")}
				</button>
			)}
			<button type="button" role="menuitem" data-rename={`${path}/rename`} data-title={conversation.title}>
				<PencilIcon />
				{t(language, "rename")}
			</button>
			<button
				type="button"
				role="menuitem"
				hx-post={`${path}/${conversation.archived ? "unarchive" : "archive"}`}
				hx-target="#threads"
			>
				{conversation.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
				{t(language, conversation.archived ? "unarchive" : "archive")}
			</button>
			{conversation.mine && <OwnerItems conversation={conversation} path={path} language={language} />}
		</ActionsMenu>
	);
}

/**
 * What only a thread's owner does, in its menu: share it with the family or make it private, each asking first what that
 * does; move it into a project or out of one; delete it, for everyone.
 */
function OwnerItems({ conversation, path, language }: { conversation: ChatSummary; path: string; language: Language }) {
	const project = conversation.project;
	let question: string;
	if (conversation.shared) {
		question = t(language, project?.family === true ? "unshareQuestionProject" : "unshareQuestion", {
			title: conversation.title,
		});
	} else {
		question = t(language, project === undefined ? "shareQuestion" : "shareQuestionProject", {
			title: conversation.title,
		});
	}
	return (
		<>
			{/* biome-ignore lint/a11y/noRedundantRoles: Basecoat styles the menu's separator by its role. */}
			<hr role="separator" />
			<button
				type="button"
				role="menuitem"
				hx-post={`${path}/${conversation.shared ? "unshare" : "share"}`}
				hx-target="#threads"
				hx-confirm={question}
				data-confirm-label={t(language, conversation.shared ? "unshareConfirm" : "shareConfirm")}
				data-confirm-variant="primary"
			>
				<UsersIcon />
				{t(language, conversation.shared ? "unshare" : "share")}
			</button>
			{/* The project dialog (app/sidebar.js) picks one, or makes one, for this conversation. */}
			<button
				type="button"
				role="menuitem"
				data-project-pick={String(conversation.id)}
				data-project-current={project === undefined ? undefined : String(project.id)}
			>
				<FolderPlusIcon />
				{t(language, project === undefined ? "addToProject" : "changeProject")}
			</button>
			{project !== undefined && (
				<button
					type="button"
					role="menuitem"
					hx-post={`${path}/project`}
					hx-vals={JSON.stringify({ project: "" })}
					hx-target="#threads"
				>
					<FolderMinusIcon />
					{t(language, "removeFromProject")}
				</button>
			)}
			{/* biome-ignore lint/a11y/noRedundantRoles: Basecoat styles the menu's separator by its role. */}
			<hr role="separator" />
			<button
				type="button"
				role="menuitem"
				data-variant="destructive"
				data-delete={`${path}/delete`}
				data-title={conversation.title}
				data-keeps={keeps(conversation, language)}
			>
				<TrashIcon />
				{t(language, "delete")}
			</button>
		</>
	);
}

/**
 * The dialogs behind the menus' Rename, Add to project and Delete, one of each for the page: app/sidebar.js points them at the
 * thread or the project whose menu opened them. Delete asks first because it cannot be undone: the thread's data is
 * erased at the next start.
 */
export function ThreadDialogs({ projects, language }: { projects: readonly ProjectSummary[]; language: Language }) {
	return (
		<>
			<Dialog
				id="rename-dialog"
				labelledBy="rename-dialog-title"
				close={t(language, "close")}
				header={<h2 id="rename-dialog-title">{t(language, "renameThread")}</h2>}
			>
				<section>
					<form id="rename-form" class="form">
						<input
							class="input"
							type="text"
							name="title"
							aria-label={t(language, "threadTitle")}
							autocomplete="off"
							required
						/>
					</form>
				</section>
				<footer>
					<button class="btn" data-variant="outline" type="button" data-dialog-close>
						{t(language, "cancel")}
					</button>
					<button class="btn" type="submit" form="rename-form">
						{t(language, "save")}
					</button>
				</footer>
			</Dialog>

			{/* Add to a project, from a thread's menu: pick one in the combobox, or make one (New project, which the
			    sidebar's Projects row and the Projects page open directly). app/sidebar.js shows one mode or the other and posts the pick. */}
			<Dialog
				id="project-dialog"
				labelledBy="project-dialog-title"
				close={t(language, "close")}
				header={
					<h2 id="project-dialog-title">
						<span data-project-mode="pick">{t(language, "pickProject")}</span>
						<span data-project-mode="create">{t(language, "newProject")}</span>
					</h2>
				}
			>
				<section class="project-dialog-body">
					<form id="project-pick-form" class="form grid gap-4" data-project-mode="pick">
						<input type="hidden" name="conversation" />
						<div class="grid gap-2">
							<label class="label" for="project-pick-input">
								{t(language, "projectToPick")}
							</label>
							<div id="project-pick" class="combobox w-full">
								<input
									class="input"
									id="project-pick-input"
									type="text"
									role="combobox"
									placeholder={t(language, "searchProjects")}
									autocomplete="off"
									autocorrect="off"
									spellcheck={false}
									aria-autocomplete="list"
									aria-expanded="false"
									aria-controls="project-pick-listbox"
								/>
								<span class="combobox-trigger-icon">
									<ChevronDownIcon />
								</span>
								<div id="project-pick-popover" data-popover aria-hidden="true">
									<div
										role="listbox"
										id="project-pick-listbox"
										aria-orientation="vertical"
										data-empty={t(language, "noProjectMatch")}
									>
										{projects.map((project) => (
											// biome-ignore lint/a11y/useFocusableInteractive: Basecoat's combobox keeps the focus in its input and marks the option it highlights with aria-activedescendant.
											<div role="option" data-value={String(project.id)}>
												{project.family ? <UsersIcon /> : <FolderIcon />}
												<span class="truncate">{project.title}</span>
											</div>
										))}
									</div>
								</div>
								<input type="hidden" name="project" value="" />
							</div>
						</div>
						<p class="text-sm text-muted-foreground">{t(language, "familyProjectHint")}</p>
						<p class="text-sm text-destructive" role="alert" data-project-error hidden>
							{t(language, "pickProjectFirst")}
						</p>
						<button
							class="btn justify-self-start"
							data-variant="ghost"
							data-size="sm"
							type="button"
							data-project-create
						>
							<PlusIcon />
							{t(language, "newProject")}
						</button>
					</form>
					{/* The conversation whose menu opened it goes into the new project (app/sidebar.js); none from the sidebar. */}
					<form id="project-form" class="form grid gap-4" hx-post="/projects" hx-swap="none" data-project-mode="create">
						<input type="hidden" name="conversation" />
						<div class="grid gap-2">
							<label class="label" for="project-title-field">
								{t(language, "projectName")}
							</label>
							<input
								class="input"
								id="project-title-field"
								type="text"
								name="title"
								maxlength={NOTE_TITLE_MAX}
								autocomplete="off"
								required
							/>
						</div>
						<div class="grid gap-2">
							<label class="label" for="project-summary-field">
								{t(language, "projectSummary")}
							</label>
							<input
								class="input"
								id="project-summary-field"
								type="text"
								name="summary"
								maxlength={NOTE_SUMMARY_MAX}
								autocomplete="off"
							/>
							<p class="text-sm text-muted-foreground">{t(language, "projectSummaryHint")}</p>
						</div>
						<p class="text-sm text-destructive" role="alert" data-project-error hidden />
					</form>
				</section>
				<footer>
					<button class="btn" data-variant="outline" type="button" data-dialog-close>
						{t(language, "cancel")}
					</button>
					<button class="btn" type="submit" form="project-pick-form" data-project-mode="pick">
						{t(language, "addToProjectDone")}
					</button>
					<button class="btn" type="submit" form="project-form" data-project-mode="create">
						{t(language, "createProject")}
					</button>
				</footer>
			</Dialog>

			<Dialog
				id="delete-dialog"
				labelledBy="delete-dialog-title"
				describedBy="delete-dialog-detail"
				alert
				header={
					<>
						<h2 id="delete-dialog-title">{t(language, "deleteThread")}</h2>
						<p id="delete-dialog-detail">{t(language, "deleteThreadDetail")}</p>
					</>
				}
			>
				<section>
					<p class="truncate font-medium" data-delete-name />
					<p class="mt-2 text-sm text-muted-foreground" data-delete-keeps hidden />
				</section>
				<footer>
					<button class="btn" data-variant="outline" type="button" data-dialog-close>
						{t(language, "cancel")}
					</button>
					<button class="btn" data-variant="destructive" type="button" data-delete-confirm>
						{t(language, "delete")}
					</button>
				</footer>
			</Dialog>

			<ProjectDeleteDialog language={language} />
		</>
	);
}

/**
 * A project's Delete, asked first, from its page's menu or its row's: the conversations stay, out of any project, and
 * the library's files go but in the conversations they were given to. The person keeps the note, the default, or
 * moves it to the trash too. app/sidebar.js names the project and posts the choice.
 */
function ProjectDeleteDialog({ language }: { language: Language }) {
	return (
		<Dialog
			id="project-delete-dialog"
			labelledBy="project-delete-title"
			describedBy="project-delete-detail"
			alert
			close={t(language, "close")}
			header={
				<>
					<h2 id="project-delete-title">{t(language, "deleteProjectQuestion")}</h2>
					<p id="project-delete-detail">{t(language, "deleteProjectDetail")}</p>
				</>
			}
		>
			<section>
				<p class="mb-3 truncate font-medium" data-project-delete-name />
				<form id="project-delete-form" class="form grid gap-3">
					<fieldset class="grid gap-3">
						<legend class="sr-only">{t(language, "projectNote")}</legend>
						<label class="label gap-3 font-normal">
							<input class="input" type="radio" name="note" value="keep" checked />
							{t(language, "keepProjectNote")}
						</label>
						<label class="label gap-3 font-normal">
							<input class="input" type="radio" name="note" value="trash" />
							{t(language, "trashProjectNote")}
						</label>
					</fieldset>
				</form>
			</section>
			<footer>
				<button class="btn" data-variant="outline" type="button" data-dialog-close>
					{t(language, "cancel")}
				</button>
				<button class="btn" data-variant="destructive" type="submit" form="project-delete-form">
					{t(language, "deleteProject")}
				</button>
			</footer>
		</Dialog>
	);
}
