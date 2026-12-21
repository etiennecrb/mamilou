// The Projects page (`/projects`): the active projects as tiles, the one written in most recently first, then the
// archived ones, folded. Each tile opens its project's page, and its menu does what the sidebar row's does.
//
// A project's page (`/projects/:id`): the layer above its note. Its name and summary beside the button that starts a
// chat in it, then the top of its note, which Mamilou keeps as the work goes and the person reads whole and corrects in
// the panel, then its conversations beside its library (with a sandbox), and its schedules when it has any. The
// header's menu archives it, or deletes it, keeping its note or moving it to the trash with it (the page's dialog,
// `ProjectDeleteDialog` in `ui/sidebar.tsx`, which the sidebar's project menus open too).

import type { Child } from "hono/jsx";
import type { ChatSummary } from "../agent/chat-list.ts";
import { excerptOf, excerptText, withoutTitle } from "../agent/excerpt.ts";
import type { LibraryData } from "../agent/library.ts";
import { NOTE_SUMMARY_MAX, NOTE_TITLE_MAX, type Note, type NotesData, notePath } from "../agent/note-model.ts";
import { type Language, t } from "../i18n.ts";
import { dayOf, momentOf } from "./dates.ts";
import { EmptyState } from "./empty.tsx";
import {
	ArchiveIcon,
	ArchiveRestoreIcon,
	FolderIcon,
	MessageSquareIcon,
	NotebookIcon,
	PlusIcon,
	TrashIcon,
	UsersIcon,
} from "./icons.tsx";
import { InlineEdit, LibrarySection, SHORT_LIST, ShowAll } from "./library.tsx";
import { blockCut, markdown } from "./markdown.ts";
import { ActionsMenu } from "./menu.tsx";
import { type ChangedWords, ErrorAlert, Fold, type Names, type Titles, whoChanged } from "./notes.tsx";
import { activeProjects, lastActive, ProjectRowMenu } from "./sidebar.tsx";

/** The Projects page's New project, beside its title: the sidebar's + opens the same dialog (app/sidebar.js). */
export function NewProjectButton({ language }: { language: Language }) {
	return (
		<button class="btn" data-variant="outline" data-size="sm" type="button" data-new-project="">
			<PlusIcon />
			{t(language, "newProject")}
		</button>
	);
}

/**
 * A project as a tile, like an app's: its mark, the family's or a folder, its name, which opens its page over the whole
 * tile, its summary in two lines at most, how many conversations it has and when it was last written in, and its menu
 * in the corner.
 */
function ProjectTile({
	note,
	conversations,
	language,
	timeZone,
}: {
	note: Note;
	conversations: readonly ChatSummary[];
	language: Language;
	timeZone: string;
}) {
	const family = note.owner === undefined;
	const count = conversations.filter((chat) => chat.project?.id === note.id).length;
	const line =
		count === 0
			? t(language, "projectNoConversations")
			: [
					count === 1 ? t(language, "projectChatsOne") : t(language, "projectChatsMany", { count }),
					dayOf(lastActive(note, conversations), language, timeZone),
				].join(" · ");
	return (
		<li class="app-tile" id={`project-tile-${note.id}-item`}>
			<span class="app-tile-icon">{family ? <UsersIcon /> : <FolderIcon />}</span>
			<a class="app-tile-link" href={`/projects/${note.id}`}>
				{note.title}
			</a>
			{note.summary !== "" && <p class="app-tile-description">{note.summary}</p>}
			<p class="app-tile-address">{family ? `${t(language, "noteFamilys")} · ${line}` : line}</p>
			<ProjectRowMenu note={note} tile language={language} />
		</li>
	);
}

/**
 * The Projects page's content, which its stream sends again as the projects and their conversations change: the
 * active projects, the one written in most recently first, then the archived ones, by name, folded; without any
 * project, what one is for. `error` says why a change was refused.
 */
export function ProjectsView({
	notes,
	conversations,
	language,
	timeZone,
	error,
}: {
	notes: NotesData;
	conversations: readonly ChatSummary[];
	language: Language;
	timeZone: string;
	error?: string;
}) {
	const active = activeProjects(notes, conversations);
	const archived = notes.notes
		.filter((note) => note.project === true && note.state === "archived")
		.sort((a, b) => a.title.localeCompare(b.title));
	// The active ones' list is named; the archived ones' fold names theirs.
	const tiles = (projects: readonly Note[], label?: string) => (
		<ul class="app-tiles" aria-label={label}>
			{projects.map((note) => (
				<ProjectTile note={note} conversations={conversations} language={language} timeZone={timeZone} />
			))}
		</ul>
	);
	return (
		<div class="flex flex-col gap-6">
			<ErrorAlert error={error} />
			{active.length + archived.length === 0 && <EmptyState icon={<FolderIcon />} text={t(language, "projectsNone")} />}
			{active.length > 0 && tiles(active, t(language, "projects"))}
			{archived.length > 0 && (
				<Fold id="projects-archived" label={t(language, "archivedProjects", { count: archived.length })}>
					{tiles(archived)}
				</Fold>
			)}
		</div>
	);
}

/**
 * A project's name and summary, each with its pencil, New conversation beside the name while it is not archived, and
 * whether it is archived.
 */
function ProjectDetails({ note, language }: { note: Note; language: Language }) {
	const edit = (focus: "title" | "summary") => (
		<InlineEdit
			get={`/projects/${note.id}/edit/details?focus=${focus}`}
			target="#project-details"
			label={t(language, focus === "title" ? "editTitle" : "editSummary")}
		/>
	);
	return (
		<section id="project-details" class="note-details">
			<div class="library-header">
				<h1 class="page-title">
					{note.title}
					{edit("title")}
				</h1>
				{/* An archived project starts no chat until it is brought back. */}
				{note.state !== "archived" && (
					<a class="btn" data-size="sm" href={`/projects/${note.id}/new`}>
						<PlusIcon />
						{t(language, "newConversation")}
					</a>
				)}
			</div>
			<p class="text-muted-foreground">
				{note.summary}
				{edit("summary")}
			</p>
			<p class="note-whose">
				{note.owner === undefined && <UsersIcon />}
				{t(language, note.owner === undefined ? "projectFamilysLine" : "projectYoursLine")}
			</p>
			{note.state === "archived" && (
				<div class="alert">
					<ArchiveIcon />
					<section>{t(language, "projectArchived")}</section>
				</div>
			)}
		</section>
	);
}

/** The name and summary being edited in place, the field its pencil was beside (`focus`) ready to type in. */
export function ProjectDetailsForm({
	note,
	focus = "title",
	language,
}: {
	note: Note;
	focus?: "title" | "summary";
	language: Language;
}) {
	return (
		<section id="project-details">
			<form class="form notes-form" data-note-form hx-post={`/projects/${note.id}/details`}>
				<div class="grid gap-2">
					<label class="label" for="project-name-field">
						{t(language, "projectName")}
					</label>
					<input
						class="input"
						id="project-name-field"
						name="title"
						value={note.title}
						required
						maxlength={NOTE_TITLE_MAX}
						autocomplete="off"
						autofocus={focus === "title"}
					/>
				</div>
				<div class="grid gap-2">
					<label class="label" for="project-about-field">
						{t(language, "projectSummary")}
					</label>
					<input
						class="input"
						id="project-about-field"
						name="summary"
						value={note.summary}
						required
						maxlength={NOTE_SUMMARY_MAX}
						autocomplete="off"
						autofocus={focus === "summary"}
					/>
					<p class="text-muted-foreground text-sm">{t(language, "projectSummaryHint")}</p>
				</div>
				<footer class="flex gap-2">
					<button class="btn" data-size="sm" type="submit">
						{t(language, "save")}
					</button>
					<button class="btn" data-variant="ghost" data-size="sm" type="button" hx-get={`/projects/${note.id}/main`}>
						{t(language, "cancel")}
					</button>
				</footer>
			</form>
		</section>
	);
}

/**
 * About how many lines of the note its card shows: it is cut after the block, or the list's item, that reaches them
 * (`blockCut`).
 */
const EXCERPT_LINES = 10;

const UPDATED_WORDS: ChangedWords = {
	page: "noteUpdatedOnPage",
	person: "noteUpdatedBy",
	chat: "noteUpdatedIn",
	gone: "noteUpdatedGone",
	private: "noteUpdatedPrivate",
};

/**
 * The project's note, the top of it, in a card like the excerpts the assistant shows: once it has text, its header says
 * when it last changed and where, as its versions do (`whoChanged`), and its text stops after about `EXCERPT_LINES`
 * lines, faded, without a first heading that only repeats the project's name. Its boxes tick in place, so the card is
 * not one link: its title and the link at its foot open the whole note in the panel (app/panel.js), and while it is
 * open there the card folds to its header, marked as the Notes page's rows are (`markOpenNote`).
 */
function ProjectNoteCard({
	note,
	titles,
	names,
	language,
	timeZone,
}: {
	note: Note;
	titles: Titles;
	names?: Names;
	language: Language;
	timeZone: string;
}) {
	const range = withoutTitle(note.body, excerptOf(note.body, {}) ?? { start: 0, end: 0 }, note.title);
	const whole = excerptText(note.body, range);
	const lines = whole.split("\n");
	const kept = blockCut(whole, EXCERPT_LINES);
	const text = lines.slice(0, kept).join("\n");
	// The excerpt ends on a line with words (`excerptOf`), so any line left is cut.
	const cut = kept < lines.length;
	return (
		<section class="note-excerpt project-note" data-note-row={String(note.id)} aria-labelledby="project-note-title">
			<header class="note-excerpt-header">
				<NotebookIcon />
				<a id="project-note-title" href={notePath(note.id)}>
					{t(language, "projectNoteCard")}
				</a>
				{/* A note that never changed (at 0, as Family starts out), or has no text past its name, says nothing of it. */}
				{note.changed.at !== 0 && whole.trim() !== "" && (
					<span class="project-note-changed">
						{whoChanged(note.changed, UPDATED_WORDS, titles, names, language)}
						{` · ${momentOf(note.changed.at, language, timeZone)}`}
					</span>
				)}
			</header>
			{text.trim() === "" ? (
				<p class="note-excerpt-empty">{t(language, "projectNoteEmpty")}</p>
			) : (
				<div
					class="project-note-body md"
					data-cut={cut ? "true" : undefined}
					dangerouslySetInnerHTML={{ __html: markdown(text, language, { note: note.id, offset: range.start }) }}
				/>
			)}
			<a class="project-note-read" href={notePath(note.id)}>
				{t(language, "projectNoteRead")}
			</a>
		</section>
	);
}

/** Whether a conversation waits for the reader's answer, as the sidebar's dot says: never once archived. */
function waits(chat: ChatSummary): boolean {
	return chat.waiting && !chat.archived;
}

/**
 * A conversation of the project: its title over a line that says, as the sidebar's dot does, that it waits for the
 * reader's answer, or else when it was last written in and whether it updated the note.
 */
function ProjectChat({
	chat,
	updated,
	extra,
	language,
	timeZone,
}: {
	chat: ChatSummary;
	/** Whether it changed the project's note. */
	updated: boolean;
	/** Past the rows the list shows, until its Show all opens (`ShowAll`). */
	extra: boolean;
	language: Language;
	timeZone: string;
}) {
	const day = dayOf(chat.lastMessageAt, language, timeZone);
	return (
		<li data-extra={extra ? "true" : undefined}>
			<a href={`/c/${chat.id}`}>
				<span class="project-chat-title">{chat.title}</span>
				{waits(chat) ? (
					<span class="project-chat-meta project-chat-waiting">
						<span class="project-chat-dot" aria-hidden="true" />
						{t(language, "threadWaiting")}
					</span>
				) : (
					<span class="project-chat-meta">{updated ? `${day} · ${t(language, "chatUpdatedNote")}` : day}</span>
				)}
			</a>
		</li>
	);
}

/**
 * The project's conversations, counted in their heading: those that wait for the reader's answer first, as the
 * sidebar lists them, then the latest; the first `SHORT_LIST` show and the others are behind Show all. Without any,
 * the empty list says so, and New conversation, beside the project's name, starts one.
 */
function ProjectChats({
	note,
	conversations,
	language,
	timeZone,
}: {
	note: Note;
	conversations: readonly ChatSummary[];
	language: Language;
	timeZone: string;
}) {
	const chats = [...conversations].sort(
		(a, b) => Number(waits(b)) - Number(waits(a)) || b.lastMessageAt - a.lastMessageAt,
	);
	return (
		<section class="note-section" aria-labelledby="project-chats-title">
			<header class="library-header">
				<h2 id="project-chats-title" class="library-title">
					{t(language, "projectConversations")}
					{chats.length > 0 && (
						<span class="badge" data-variant="secondary">
							{chats.length}
						</span>
					)}
				</h2>
			</header>
			{chats.length === 0 ? (
				<EmptyState icon={<MessageSquareIcon />} text={t(language, "projectNoConversations")} />
			) : (
				<ul class="project-chats">
					{chats.map((chat, index) => (
						<ProjectChat
							chat={chat}
							updated={note.conversations.includes(chat.id)}
							extra={index >= SHORT_LIST}
							language={language}
							timeZone={timeZone}
						/>
					))}
					<ShowAll
						id={`project-${note.id}-chats-all`}
						count={chats.length}
						label={t(language, "showAllConversations", { count: chats.length })}
						language={language}
					/>
				</ul>
			)}
		</section>
	);
}

/**
 * The page's content, which its stream sends again as the project changes: its name, the top of its note, its
 * conversations beside its documents, side by side where the content is wide enough (app.css), and its schedules.
 */
export function ProjectView({
	note,
	conversations,
	titles,
	names,
	library,
	schedules,
	language,
	timeZone,
	error,
}: {
	/** The project's note, which holds its name and summary. */
	note: Note;
	conversations: readonly ChatSummary[];
	/** The titles of every conversation the reader reads, by id, which the note's last change may name. */
	titles: Titles;
	/** People's names, for a change made on a page. */
	names?: Names;
	/** Its library, with a sandbox. */
	library?: LibraryData;
	/** Its schedules, as the Scheduled page lists them (`ui/scheduled.tsx`), when it has any. */
	schedules?: Child;
	language: Language;
	timeZone: string;
	error?: string;
}) {
	return (
		<div class="notes project">
			<ErrorAlert error={error} />
			<ProjectDetails note={note} language={language} />
			<ProjectNoteCard note={note} titles={titles} names={names} language={language} timeZone={timeZone} />
			<div class="project-lists">
				<ProjectChats note={note} conversations={conversations} language={language} timeZone={timeZone} />
				{library !== undefined && (
					<LibrarySection note={note.id} data={library} project compact language={language} timeZone={timeZone} />
				)}
			</div>
			{schedules !== undefined && (
				<section class="note-section" aria-labelledby="project-schedules-title">
					<h2 id="project-schedules-title" class="library-title">
						{t(language, "scheduled")}
					</h2>
					{schedules}
				</section>
			)}
		</div>
	);
}

/**
 * The header's menu: give the project to the family, its owner only and once, archive it, or bring it back, which
 * answer with the page's content, and delete it, which asks first. The project's stream sends it again when the project
 * changes elsewhere.
 */
export function ProjectMenu({ note, language }: { note: Note; language: Language }) {
	const label = t(language, "projectActions");
	const archived = note.state === "archived";
	return (
		<ActionsMenu id="project-menu" menu="project-menu" label={label} tooltip={label}>
			{note.owner !== undefined && (
				<button
					type="button"
					role="menuitem"
					hx-post={`/notes/${note.id}/share`}
					hx-target="#notes-main"
					hx-swap="morph:innerHTML"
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
				hx-target="#notes-main"
				hx-swap="morph:innerHTML"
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
