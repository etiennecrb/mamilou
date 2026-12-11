// The Projects page (`/projects`): the active projects as tiles, the one written in most recently first, then the
// archived ones, folded. Each tile opens its project's page, and its menu does what the sidebar row's does.
//
// A project's page (`/projects/:id`): the layer above its note. Its name and summary, the button that starts a chat in
// it, its conversations, its schedules when it has any, its library with a sandbox, and its note, which Mamilou keeps as the work goes and the person
// corrects in the panel. The header's menu archives it, or deletes it, keeping its note or moving it to the trash with
// it (the page's dialog, `ProjectDeleteDialog` in `ui/sidebar.tsx`, which the sidebar's project menus open too).

import type { Child } from "hono/jsx";
import type { ChatSummary } from "../agent/agent.ts";
import type { LibraryData } from "../agent/library.ts";
import { NOTE_SUMMARY_MAX, NOTE_TITLE_MAX, type Note, type NotesData, notePath } from "../agent/note-model.ts";
import { type Language, t } from "../i18n.ts";
import { dayOf } from "./dates.ts";
import { EmptyState } from "./empty.tsx";
import {
	ArchiveIcon,
	ArchiveRestoreIcon,
	FolderIcon,
	MessageSquareIcon,
	PencilIcon,
	PlusIcon,
	TrashIcon,
	UsersIcon,
} from "./icons.tsx";
import { InlineEdit, LibrarySection } from "./library.tsx";
import { markdown } from "./markdown.ts";
import { ActionsMenu } from "./menu.tsx";
import { ErrorAlert, Fold } from "./notes.tsx";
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

/** A project's name and summary, each with its pencil, and whether it is archived. */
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
			<h1 class="page-title">
				{note.title}
				{edit("title")}
			</h1>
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
 * The project's conversations, the latest first, and New conversation in its heading while it is not archived; without
 * any, the empty list starts one.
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
	// An archived project starts no chat until it is brought back.
	return (
		<section class="note-section" aria-labelledby="project-chats-title">
			<header class="library-header">
				<h2 id="project-chats-title" class="library-title">
					{t(language, "projectConversations")}
				</h2>
				{/* Without any, the empty list offers the same. */}
				{note.state !== "archived" && conversations.length > 0 && (
					<a class="btn" data-variant="outline" data-size="sm" href={`/projects/${note.id}/new`}>
						<PlusIcon />
						{t(language, "newConversation")}
					</a>
				)}
			</header>
			{conversations.length === 0 ? (
				<EmptyState
					icon={<MessageSquareIcon />}
					text={t(language, "projectNoConversations")}
					action={
						note.state === "archived"
							? undefined
							: { href: `/projects/${note.id}/new`, label: t(language, "startConversation") }
					}
				/>
			) : (
				<ul class="project-chats">
					{[...conversations]
						.sort((a, b) => b.lastMessageAt - a.lastMessageAt)
						.map((chat) => (
							<li>
								<a href={`/c/${chat.id}`}>
									<span class="project-chat-title">{chat.title}</span>
									<span class="project-chat-day">{dayOf(chat.lastMessageAt, language, timeZone)}</span>
								</a>
							</li>
						))}
				</ul>
			)}
		</section>
	);
}

/** The project's note as Mamilou keeps it, read only here: its Edit opens it in the panel, where it is corrected. */
function ProjectNote({ note, language }: { note: Note; language: Language }) {
	return (
		<section class="note-section" aria-labelledby="project-note-title">
			<header class="library-header">
				<h2 id="project-note-title" class="library-title">
					{t(language, "projectNote")}
				</h2>
				<a class="btn" data-variant="outline" data-size="sm" href={notePath(note.id)}>
					<PencilIcon />
					{t(language, "edit")}
				</a>
			</header>
			{note.body === "" ? (
				<p class="text-sm text-muted-foreground">{t(language, "projectNoteEmpty")}</p>
			) : (
				<div class="md" dangerouslySetInnerHTML={{ __html: markdown(note.body, language, { note: note.id }) }} />
			)}
		</section>
	);
}

/** The page's content, which its stream sends again as the project changes. */
export function ProjectView({
	note,
	conversations,
	library,
	schedules,
	language,
	timeZone,
	error,
}: {
	/** The project's note, which holds its name and summary. */
	note: Note;
	conversations: readonly ChatSummary[];
	/** Its library, with a sandbox. */
	library?: LibraryData;
	/** Its schedules, as the Scheduled page lists them (`ui/scheduled.tsx`), when it has any. */
	schedules?: Child;
	language: Language;
	timeZone: string;
	error?: string;
}) {
	return (
		<div class="notes">
			<ErrorAlert error={error} />
			<ProjectDetails note={note} language={language} />
			<ProjectChats note={note} conversations={conversations} language={language} timeZone={timeZone} />
			{schedules !== undefined && (
				<section class="note-section" aria-labelledby="project-schedules-title">
					<h2 id="project-schedules-title" class="library-title">
						{t(language, "scheduled")}
					</h2>
					{schedules}
				</section>
			)}
			{library !== undefined && (
				<LibrarySection note={note.id} data={library} project language={language} timeZone={timeZone} />
			)}
			<ProjectNote note={note} language={language} />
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
