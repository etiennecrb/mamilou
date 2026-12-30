// The sidebar: the way to a new chat and into the search, the pages' rows, then the projects and the conversations,
// sent again over the stream as they change, and at its foot who is signed in. What a row's menu offers is in
// `thread-menu.tsx` and `project-menu.tsx`, and the dialogs behind those menus in `thread-dialogs.tsx`.

import type { ConversationId } from "@earendil-works/pi-durable";
import type { ChatSummary } from "../extensions/conversations/chat-list.ts";
import { initialNotes, type Note, type NotesData } from "../extensions/notes/note-model.ts";
import { assistantName, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { dayNumber } from "../shared/zone.ts";
import { activeProjects } from "./active-projects.ts";
import { dateFormat } from "./dates.ts";
import {
	ChevronDownIcon,
	ClockIcon,
	FileTextIcon,
	FolderIcon,
	FoldersIcon,
	GitBranchIcon,
	LayoutGridIcon,
	LoaderIcon,
	NotebookIcon,
	PanelLeftIcon,
	PlusIcon,
	SearchIcon,
	SettingsIcon,
	UsersIcon,
} from "./icons.tsx";
import { etagOf, htmlOf, LivePart } from "./parts.tsx";
import { PersonMark } from "./person.tsx";
import { ProjectRowMenu } from "./project-menu.tsx";
import type { Viewer } from "./settings.tsx";
import { ThreadMenu } from "./thread-menu.tsx";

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
export type PageOpen = "notes" | "documents" | "routines" | "apps" | "projects" | "connectors" | "usage";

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
	projectIn,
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
	/** The project a new conversation is being started in, on its draft page (`ThreadList`). */
	projectIn?: number;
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
	const list = { conversations, notes, language, timeZone };
	return (
		<nav aria-label={t(language, "sidebarLabel")}>
			<header class="px-3 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
				<div class="flex items-center gap-2">
					<span class="avatar rounded-md" data-size="sm">
						<img src={`/icon.svg?v=${assetVersion}`} alt="" />
					</span>
					<span class="truncate font-display text-lg font-semibold tracking-tight">{assistantName()}</span>
					{/* app/sidebar.js closes the sidebar on a press: on a phone Basecoat, left to close it too, would do so
					    first, and the toggle after it would open it again. */}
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
						data-keep-mobile-sidebar-open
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
						<a href="/scheduled" aria-current={pageOpen === "routines" ? "page" : undefined}>
							<ClockIcon />
							<span>{t(language, "routines")}</span>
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
				{/* Its stream draws it the same whatever page it is on, and the page marks the open row (app/sidebar.js): drawn
				    marked here, it shows so from the first paint. */}
				<LivePart part="sidebar" id="threads" etag={etagOf(htmlOf(<ThreadList {...list} />))}>
					<ThreadList
						{...list}
						active={active}
						projectOpen={pageOpen === "projects" ? "all" : projectOpen}
						projectIn={projectIn}
					/>
				</LivePart>
			</section>
			{/* The border marks where the list, which scrolls under it, ends. */}
			<footer class="border-t px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
				<Person viewer={viewer} language={language} />
			</footer>
		</nav>
	);
}

/** Threads last written in longer ago than this many days share one "Older" group; the others get a group per day. */
const DAILY_GROUPS = 14;

type Group = { label: string; threads: ChatSummary[] };

/**
 * The list's groups, in order: the threads that wait on the person's answer, starred threads, then one group per
 * calendar day the person last wrote in a thread, for the last two weeks (today and yesterday by name), then everything
 * older. Each group keeps the list's order, latest first. Archived threads are in their day's group, never shown: the
 * search finds them (`search.ts`).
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

/** How many conversations the list shows before Show more, after the starred ones, which always show. */
const THREADS_SHOWN = 10;

/**
 * The button under the list that shows `THREADS_SHOWN` more of its conversations, a chevron before it as New chat has
 * its plus, so it reads as an action beside the conversations' titles. Every row is on the page, and app/sidebar.js
 * shows as many as the reader asked for in this tab, the open conversation always. Hidden when there is nothing more
 * to show.
 */
function ShowMore({ more, language }: { more: boolean; language: Language }) {
	return (
		<li data-more-row hidden={!more}>
			<button
				class="thread-more"
				type="button"
				data-more="threads"
				data-shown={String(THREADS_SHOWN)}
				data-keep-mobile-sidebar-open
			>
				<ChevronDownIcon />
				<span>{t(language, "showMore")}</span>
			</button>
		</li>
	);
}

/**
 * Which of `rows` start hidden, in order: those past the first `THREADS_SHOWN`, except the open conversation, and the
 * archived ones, which only the search finds. Starred rows, and those that wait on an answer, always show and do not
 * count.
 */
function limited(
	rows: readonly ChatSummary[],
	active: ConversationId | undefined,
): { hidden: Set<ConversationId>; more: boolean } {
	const hidden = new Set<ConversationId>();
	let counted = 0;
	for (const row of rows) {
		if (row.archived) {
			hidden.add(row.id);
		} else if (!(row.pinned || row.waiting)) {
			counted += 1;
			if (counted > THREADS_SHOWN && row.id !== active) {
				hidden.add(row.id);
			}
		}
	}
	return { hidden, more: rows.some((row) => hidden.has(row.id) && !row.archived) };
}

/**
 * The Projects page's row atop the conversations, as the pages' rows above it are. While there are active projects it
 * is a fold: its name goes to the Projects page, and the rest of its row unfolds them, one row each, whose name goes to
 * its page and whose menu is at its end, as a conversation's is. Their conversations are in the list below and on their
 * pages. Archived projects are on the Projects page only. The fold stays as the reader left it in the tab
 * (app/transcript.js keeps it, theme.js reopens it before the first paint), and starts open on a project's page or one
 * of its conversations. A project's row is lit on its page; while one of its conversations is open its name only is
 * marked, so that conversation's row stays the lit one.
 */
function ProjectGroup({
	projects,
	activeIn,
	open,
	language,
}: {
	projects: readonly Note[];
	/** The project the open conversation is in, unless it is archived. */
	activeIn?: number;
	/** The project whose page is open, or the Projects page (`all`). */
	open?: number | "all";
	language: Language;
}) {
	const current = open === "all" ? "page" : undefined;
	const marked = (note: Note) => {
		if (note.id === open) {
			return "page";
		}
		return note.id === activeIn ? "true" : undefined;
	};
	return (
		<ul>
			<li>
				{projects.length === 0 ? (
					// Nothing to unfold: the row is the page's link alone, as the pages' rows above it are.
					<a href="/projects" aria-current={current}>
						<FoldersIcon />
						<span>{t(language, "projects")}</span>
					</a>
				) : (
					<details
						id="projects-fold"
						class="project-fold"
						open={projects.some((note) => note.id === open || note.id === activeIn)}
					>
						<summary data-active={current === undefined ? undefined : "true"}>
							<FoldersIcon />
							<a class="project-fold-name" href="/projects" aria-current={current}>
								{t(language, "projects")}
							</a>
						</summary>
						<ul>
							{projects.map((note) => (
								<li>
									<a href={`/projects/${note.id}`} aria-current={marked(note)} title={note.title} data-hold>
										{note.owner === undefined ? <UsersIcon /> : <FolderIcon />}
										<span>{note.title}</span>
									</a>
									<ProjectRowMenu note={note} language={language} />
								</li>
							))}
						</ul>
					</details>
				)}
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
	projectIn,
	notes,
	language,
	timeZone,
	now = Date.now(),
}: {
	conversations: readonly ChatSummary[];
	active?: ConversationId;
	/** The project whose page is open, or the Projects page (`all`). */
	projectOpen?: number | "all";
	/**
	 * The project a new conversation is being started in, on its draft page: its row is marked as an open
	 * conversation's project's is.
	 */
	projectIn?: number;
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
		active,
	);
	// A group whose rows all start hidden, archived or past Show more, starts hidden too: app/sidebar.js shows it as Show
	// more reaches them.
	return (
		<div class="thread-list px-2 pb-2">
			<ProjectGroup
				projects={projects}
				activeIn={
					conversations.find((conversation) => conversation.id === active && !conversation.archived)?.project?.id ??
					projectIn
				}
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
								data-running={conversation.running ? true : undefined}
								data-project={conversation.archived ? undefined : conversation.project?.id}
								hidden={hidden.has(conversation.id)}
							>
								<a
									href={`/c/${conversation.id}`}
									aria-current={conversation.id === active ? "page" : undefined}
									title={conversation.title}
									data-hold
								>
									{conversation.routine === true && (
										<span class="thread-routine" role="img" aria-label={t(language, "routineRun")}>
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
				<ShowMore more={more} language={language} />
			</ul>
		</div>
	);
}

/**
 * Whose a row's conversation is, after its title: someone else's picture or initial when it is theirs, shared with the
 * reader, and the family's mark on the reader's own shared ones, a family project's included. Nothing on a private one,
 * which is the reader's.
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
	if (conversation.shared) {
		return (
			<span class="thread-whose" role="img" aria-label={t(language, "sharedWithFamily")}>
				<UsersIcon />
			</span>
		);
	}
	return null;
}

/** A branch's row starts with the branch's mark, as its header's chip does. */
function BranchMark({ conversation, language }: { conversation: ChatSummary; language: Language }) {
	return conversation.branch === undefined ? null : (
		<span class="thread-branch" role="img" aria-label={t(language, "branchedShort")}>
			<GitBranchIcon />
		</span>
	);
}
