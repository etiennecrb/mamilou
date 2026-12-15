// Notes for the person to read and correct. The Notes page (`/notes`, `NotesIndex`) lists every note, Family first,
// then the archive and the trash; a note opens in the panel, beside that page, a project's or a conversation
// (`NoteView`, in the panel's note pane), where it is corrected. Mamilou starts and writes notes; the panel edits a
// note's text, its name and summary, archives it, trashes it and restores earlier versions. Every change
// posts and gets back what it came from, the panel's note or the page's content, morphed in like the streams'
// snapshots; an edit form is a fragment the server sends in place of what it edits, so no snapshot carries one.

import type { Child } from "hono/jsx";
import { type ExcerptDetails, excerptOf, excerptText, withoutTitle } from "../agent/excerpt.ts";
import {
	NOTE_BODY_MAX,
	NOTE_SUMMARY_MAX,
	NOTE_TITLE_MAX,
	type Note,
	type NotesData,
	notePath,
	type Source,
	SPECIAL_LIMITS,
	TRASH_DAYS,
	type Version,
} from "../agent/note-model.ts";
import { DAY_MS } from "../agent/zone.ts";
import { type Language, type MessageKey, t } from "../i18n.ts";
import { dayOf, momentOf } from "./dates.ts";
import { EmptyState } from "./empty.tsx";
import {
	ArchiveIcon,
	ArchiveRestoreIcon,
	ChevronRightIcon,
	FolderIcon,
	ListChecksIcon,
	NotebookIcon,
	PencilIcon,
	PlusIcon,
	RotateCcwIcon,
	TrashIcon,
	UsersIcon,
} from "./icons.tsx";
import { InlineEdit } from "./library.tsx";
import { markdown } from "./markdown.ts";
import { ActionsMenu } from "./menu.tsx";

/** The conversations a version can name, by id: their titles. One missing from it was deleted. */
export type Titles = ReadonlyMap<number, string>;

/** Who wrote a version on the page, by address: their name. */
export type Names = (email: string) => string;

/** What the page shows a special note as: its own copy, never the name the model reads. */
export function noteTitle(note: Note, language: Language): string {
	if (note.special === "family") {
		return t(language, "noteFamily");
	}
	return note.title;
}

/** Most recently changed first, as the sidebar lists its threads. */
const newestFirst = (a: Note, b: Note) => b.changed.at - a.changed.at;

export function ErrorAlert({ error }: { error?: string }) {
	if (error === undefined) {
		return null;
	}
	return (
		<div class="alert" data-variant="destructive" role="alert">
			<section>{error}</section>
		</div>
	);
}

/**
 * A part of the page that opens in place: earlier versions, the archive, the trash, archived schedules, a schedule's
 * prompt. Its line turns its chevron when open, so it reads as something to open. The id lets app/transcript.js keep
 * it open across snapshots and visits.
 */
export function Fold({
	id,
	label,
	class: kind,
	open,
	children,
}: {
	id: string;
	/** Its line: words, or a version's line of who changed it when. */
	label: Child;
	/** Open from the start, as a form refused with what was typed is. */
	open?: boolean;
	/** A class of its own beside `notes-fold`, for a fold set closer to what it opens. */
	class?: string;
	children: Child;
}) {
	return (
		<details id={id} class={kind === undefined ? "notes-fold" : `notes-fold ${kind}`} open={open}>
			<summary>
				<span class="notes-chevron">
					<ChevronRightIcon />
				</span>
				<span>{label}</span>
			</summary>
			<div class="notes-fold-content">{children}</div>
		</details>
	);
}

/** How many lines of a note's checklists are not ticked: `- [ ] …`. */
function toDo(note: Note): number {
	return note.body.match(/^\s*[-*+] \[ \] /gm)?.length ?? 0;
}

/** A note's icon in a list, by its kind: a project's folder, a list's checks once it has a box, ticked or not, or a note. */
function KindIcon({ note }: { note: Note }) {
	if (note.project === true) {
		return <FolderIcon />;
	}
	return /^\s*[-*+] \[[ xX]\] /m.test(note.body) ? <ListChecksIcon /> : <NotebookIcon />;
}

/** When a note last changed, once it has: Family starts out never changed, at time 0. */
function changedLine(note: Note, language: Language, timeZone: string): string | undefined {
	return note.changed.at === 0
		? undefined
		: t(language, "noteChanged", { date: dayOf(note.changed.at, language, timeZone) });
}

/**
 * A note in a list, which opens it in the panel: its kind's icon, its title, its summary, what its checklists have left
 * to do and when it last changed. It carries what the page's search reads (app/notes.js).
 */
function NoteRow({
	note,
	language,
	timeZone,
	actions,
}: {
	note: Note;
	language: Language;
	timeZone: string;
	actions?: Child;
}) {
	const title = noteTitle(note, language);
	const open = toDo(note);
	const meta = [
		open > 0 ? t(language, "itemsToDo", { count: open }) : undefined,
		changedLine(note, language, timeZone),
	].filter((part) => part !== undefined);
	return (
		<li
			class="notes-row"
			data-note-row={String(note.id)}
			data-search={[title, ...note.aliases, note.summary].join(" ")}
		>
			<a href={notePath(note.id)}>
				<span class="notes-row-icon">
					<KindIcon note={note} />
				</span>
				<span class="notes-row-text">
					<span class="notes-row-title">
						<span>{title}</span>
						{note.project === true && <span class="sr-only">{` (${t(language, "panelProject")})`}</span>}
						{/* The family's notes are marked, the reader's own are not: a page lists only those two kinds. */}
						{note.owner === undefined && (
							<span class="notes-row-family" role="img" aria-label={t(language, "noteFamilys")}>
								<UsersIcon />
							</span>
						)}
					</span>
					{note.summary !== "" && <span class="notes-row-summary">{note.summary}</span>}
					{meta.length > 0 && <span class="notes-row-meta">{meta.join(" · ")}</span>}
				</span>
			</a>
			{actions}
		</li>
	);
}

/**
 * Family, pinned in a card of its own above the other notes: the family's mark, what it holds and when it last
 * changed. It opens in the panel, and the page's search reads it, as a row does.
 */
function FamilyCard({ note, language, timeZone }: { note: Note; language: Language; timeZone: string }) {
	const title = noteTitle(note, language);
	const changed = changedLine(note, language, timeZone);
	return (
		<div class="notes-family" data-note-row={String(note.id)} data-search={[title, ...note.aliases].join(" ")}>
			<a href={notePath(note.id)}>
				<span class="notes-family-mark">
					<UsersIcon />
				</span>
				<span class="notes-row-text">
					<span class="notes-family-title">{title}</span>
					<span class="notes-row-summary">{t(language, "noteFamilyHint")}</span>
					{changed !== undefined && <span class="notes-row-meta">{changed}</span>}
				</span>
				<span class="notes-family-chevron">
					<ChevronRightIcon />
				</span>
			</a>
		</div>
	);
}

/**
 * The Notes page: Family in its card, then the other notes the reader reads, the family's marked, then the archive and
 * the trash, folded. Every note opens in the panel.
 */
export function NotesIndex({
	data,
	language,
	timeZone,
	error,
}: {
	data: NotesData;
	language: Language;
	timeZone: string;
	/** Why the last change could not be made. */
	error?: string;
}) {
	const family = data.notes.find((note) => note.special === "family");
	const topics = data.notes.filter((note) => note.special === undefined && note.state === "active").sort(newestFirst);
	const archived = data.notes.filter((note) => note.state === "archived").sort(newestFirst);
	const trashed = data.notes
		.filter((note) => note.state === "trashed")
		.sort((a, b) => (b.trashed ?? 0) - (a.trashed ?? 0));
	return (
		<div class="notes">
			<ErrorAlert error={error} />
			{family !== undefined && (
				<div class="notes-section">
					<FamilyCard note={family} language={language} timeZone={timeZone} />
				</div>
			)}
			<div class="notes-section">
				{topics.length > 0 && (
					<ul class="notes-list">
						{topics.map((note) => (
							<NoteRow note={note} language={language} timeZone={timeZone} />
						))}
					</ul>
				)}
				{topics.length === 0 && (
					<EmptyState
						icon={<NotebookIcon />}
						text={t(language, "notesTopicsEmpty")}
						action={{ href: "/", label: t(language, "startConversation") }}
					/>
				)}
			</div>

			{archived.length > 0 && (
				<Fold id="notes-archived" label={t(language, "notesArchived", { count: archived.length })}>
					<ul class="notes-list">
						{archived.map((note) => (
							<NoteRow note={note} language={language} timeZone={timeZone} />
						))}
					</ul>
				</Fold>
			)}

			{trashed.length > 0 && (
				<Fold id="notes-trash" label={t(language, "notesTrash", { count: trashed.length })}>
					<p class="text-sm text-muted-foreground">{t(language, "notesTrashDetail", { days: TRASH_DAYS })}</p>
					<ul class="notes-list">
						{trashed.map((note) => (
							<NoteRow
								note={note}
								language={language}
								timeZone={timeZone}
								actions={<TrashActions note={note} language={language} />}
							/>
						))}
					</ul>
					<button
						class="btn self-start"
						data-variant="destructive"
						data-size="sm"
						type="button"
						hx-post="/notes/trash/empty"
						hx-confirm={t(language, "emptyTrashConfirm")}
						data-confirm-label={t(language, "emptyTrash")}
					>
						<TrashIcon />
						{t(language, "emptyTrash")}
					</button>
				</Fold>
			)}
		</div>
	);
}

function TrashActions({ note, language }: { note: Note; language: Language }) {
	return (
		<div class="notes-row-actions">
			<button class="btn" data-variant="outline" data-size="sm" type="button" hx-post={`/notes/${note.id}/restore`}>
				<ArchiveRestoreIcon />
				{t(language, "restore")}
			</button>
			<button
				class="btn"
				data-variant="destructive"
				data-size="sm"
				type="button"
				hx-post={`/notes/${note.id}/delete`}
				hx-confirm={t(language, "deleteNoteConfirm")}
				data-confirm-label={t(language, "deleteForever")}
			>
				<TrashIcon />
				{t(language, "deleteForever")}
			</button>
		</div>
	);
}

/**
 * A note's text, rendered like an answer, its boxes ticked in place, with its Edit button; empty, only the button that
 * starts it.
 */
function NoteBody({ note, language }: { note: Note; language: Language }) {
	const editable = note.state !== "trashed";
	const html = markdown(note.body, language, editable ? { note: note.id } : undefined);
	return (
		<div id="note-body" class="note-body">
			{note.body !== "" && <div class="md" dangerouslySetInnerHTML={{ __html: html }} />}
			{editable && (
				<button
					class="btn"
					data-variant="outline"
					data-size="sm"
					type="button"
					hx-get={`/notes/${note.id}/edit/body`}
					hx-target="#note-body"
					hx-swap="outerHTML"
				>
					{note.body === "" ? <PlusIcon /> : <PencilIcon />}
					{t(language, note.body === "" ? "addText" : "edit")}
				</button>
			)}
		</div>
	);
}

/**
 * The text being edited, as Markdown, in place of the rendered text. It names the revision it was opened at, so a save
 * after Mamilou changed the note meanwhile is refused rather than losing that change.
 */
export function BodyForm({ note, language }: { note: Note; language: Language }) {
	return (
		<div id="note-body" class="note-body">
			<form class="grid gap-2" data-note-form hx-post={`/notes/${note.id}/body`}>
				<input type="hidden" name="revision" value={String(note.revision)} />
				<textarea
					class="textarea note-textarea"
					name="body"
					rows={14}
					maxlength={note.special === undefined ? NOTE_BODY_MAX : SPECIAL_LIMITS[note.special]}
					aria-label={t(language, "noteText")}
					autofocus
				>
					{note.body}
				</textarea>
				<footer class="flex gap-2">
					<button class="btn" data-size="sm" type="submit">
						{t(language, "save")}
					</button>
					<button class="btn" data-variant="ghost" data-size="sm" type="button" hx-get={`/notes/${note.id}/main`}>
						{t(language, "cancel")}
					</button>
				</footer>
			</form>
		</div>
	);
}

/**
 * A note's title, summary and other names, being edited in place of where the page shows them, the field its pencil
 * was beside (`focus`) ready to type in.
 */
export function DetailsForm({
	note,
	focus = "title",
	language,
}: {
	note: Note;
	focus?: "title" | "summary";
	language: Language;
}) {
	return (
		<section id="note-details">
			<form class="form notes-form" data-note-form hx-post={`/notes/${note.id}/details`}>
				<div class="grid gap-2">
					<label class="label" for="note-title-field">
						{t(language, "noteTitle")}
					</label>
					<input
						class="input"
						id="note-title-field"
						name="title"
						value={note.title}
						required
						maxlength={NOTE_TITLE_MAX}
						autocomplete="off"
						autofocus={focus === "title"}
					/>
				</div>
				<div class="grid gap-2">
					<label class="label" for="note-summary-field">
						{t(language, "noteSummary")}
					</label>
					<input
						class="input"
						id="note-summary-field"
						name="summary"
						value={note.summary}
						required
						maxlength={NOTE_SUMMARY_MAX}
						autocomplete="off"
						autofocus={focus === "summary"}
					/>
					<p class="text-muted-foreground text-sm">{t(language, "noteSummaryHint")}</p>
				</div>
				<div class="grid gap-2">
					<label class="label" for="note-aliases-field">
						{t(language, "noteAliases")}
					</label>
					<input
						class="input"
						id="note-aliases-field"
						name="aliases"
						value={note.aliases.join(", ")}
						autocomplete="off"
					/>
					<p class="text-muted-foreground text-sm">{t(language, "noteAliasesHint")}</p>
				</div>
				<footer class="flex gap-2">
					<button class="btn" data-size="sm" type="submit">
						{t(language, "save")}
					</button>
					<button class="btn" data-variant="ghost" data-size="sm" type="button" hx-get={`/notes/${note.id}/main`}>
						{t(language, "cancel")}
					</button>
				</footer>
			</form>
		</section>
	);
}

/** Whose a note is, beside its title in the panel: the family's, with its mark, or the reader's own. */
function Whose({ note, language }: { note: Note; language: Language }) {
	const family = note.owner === undefined;
	return (
		<span class="note-whose-chip" data-family={family ? "true" : undefined}>
			{family && <UsersIcon />}
			{t(language, family ? "noteFamilys" : "noteYours")}
		</span>
	);
}

/**
 * What can be done to a note, in its header's menu: archive it or bring it back, give it to the family (its owner, once
 * and for good), and move it to the trash. A project's note has none: the project's page does that. Each item posts and
 * gets the note back, as anything in its region does.
 */
function NoteMenu({ note, language }: { note: Note; language: Language }) {
	if (note.state === "trashed" || note.project === true) {
		return null;
	}
	const label = t(language, "noteActions");
	const archived = note.state === "archived";
	return (
		<ActionsMenu id={`note-${note.id}-menu`} menu={`note-${note.id}-menu-items`} label={label} tooltip={label}>
			<button type="button" role="menuitem" hx-post={`/notes/${note.id}/${archived ? "unarchive" : "archive"}`}>
				{archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
				{t(language, archived ? "unarchive" : "archive")}
			</button>
			{note.owner !== undefined && (
				<button
					type="button"
					role="menuitem"
					hx-post={`/notes/${note.id}/share`}
					hx-confirm={t(language, "shareNoteQuestion", { title: note.title })}
					data-confirm-label={t(language, "shareNoteConfirm")}
					data-confirm-variant="primary"
				>
					<UsersIcon />
					{t(language, "shareNote")}
				</button>
			)}
			{/* biome-ignore lint/a11y/noRedundantRoles: Basecoat styles the menu's separator by its role. */}
			<hr role="separator" />
			<button type="button" role="menuitem" data-variant="destructive" hx-post={`/notes/${note.id}/trash`}>
				<TrashIcon />
				{t(language, "delete")}
			</button>
		</ActionsMenu>
	);
}

/**
 * A note's header in the panel: its name, with its pencil, and its menu on one line, then whose it is, its summary and
 * other names, and its state. A note in the trash has its Restore and Delete forever instead of a menu.
 */
function NoteDetails({ note, data, language }: { note: Note; data: NotesData; language: Language }) {
	const merged = note.mergedInto === undefined ? undefined : data.notes.find((other) => other.id === note.mergedInto);
	// A note in the trash is restored before it is changed: it has no pencil.
	const edit = (focus: "title" | "summary") =>
		note.state === "trashed" ? null : (
			<InlineEdit
				get={`/notes/${note.id}/edit/details?focus=${focus}`}
				target="#note-details"
				label={t(language, focus === "title" ? "editTitle" : "editSummary")}
			/>
		);
	return (
		<section id="note-details" class="note-details">
			{note.project === true && (
				<p class="note-project">
					<FolderIcon />
					<a href={`/projects/${note.id}`}>{t(language, "projectOfNote")}</a>
				</p>
			)}
			<header class="note-head">
				<h3 class="note-title">
					{note.title}
					{edit("title")}
				</h3>
				<NoteMenu note={note} language={language} />
			</header>
			<Whose note={note} language={language} />
			{note.summary !== "" && (
				<p class="text-muted-foreground">
					{note.summary}
					{edit("summary")}
				</p>
			)}
			{note.aliases.length > 0 && (
				<p class="text-sm text-muted-foreground">
					{t(language, "noteAliasesLine", { names: note.aliases.join(", ") })}
				</p>
			)}
			{note.state === "archived" && (
				<p class="text-sm">
					{merged === undefined ? (
						t(language, "noteArchived")
					) : (
						<>
							{t(language, "noteMergedInto")} <a href={notePath(merged.id)}>{merged.title}</a>.
						</>
					)}
				</p>
			)}
			{note.state === "trashed" && (
				<div class="note-actions">
					<TrashActions note={note} language={language} />
				</div>
			)}
		</section>
	);
}

/**
 * The words that say who made a change, for each kind of source: a page's, a person's on a page (`{name}`), a
 * conversation's before its linked title, a deleted one's and another person's private one's.
 */
export type ChangedWords = Record<"page" | "person" | "chat" | "gone" | "private", MessageKey>;

const VERSION_WORDS: ChangedWords = {
	page: "versionByPage",
	person: "versionByPerson",
	chat: "versionByChat",
	gone: "versionByGone",
	private: "versionByPrivate",
};

/**
 * Who made a change (`source`), in `words`: someone on a page, named; a conversation the reader reads, linked; another
 * person's private one, never named; or one deleted since, which the notes forget.
 */
export function whoChanged(
	source: Source,
	words: ChangedWords,
	titles: Titles,
	names: Names | undefined,
	language: Language,
): Child {
	if (source.by === "page") {
		return source.person === undefined || names === undefined
			? t(language, words.page)
			: t(language, words.person, { name: names(source.person) });
	}
	if (source.conversation === undefined) {
		return t(language, words.gone);
	}
	const title = titles.get(source.conversation);
	if (title === undefined) {
		return t(language, words.private);
	}
	return (
		<>
			{t(language, words.chat)} <a href={`/c/${source.conversation}`}>{title}</a>
		</>
	);
}

/** Who made the changes a version was taken before (`whoChanged`), and when. */
function VersionLine({
	version,
	titles,
	names,
	language,
	timeZone,
}: {
	version: Version;
	titles: Titles;
	names?: Names;
	language: Language;
	timeZone: string;
}) {
	return (
		<span class="note-version-line">
			<span>{whoChanged(version.by, VERSION_WORDS, titles, names, language)}</span>
			<span class="text-muted-foreground">{momentOf(version.by.at, language, timeZone)}</span>
		</span>
	);
}

/** A note's past versions, newest first, each opening on what it held, with a button that puts it back. */
function Versions({
	note,
	versions,
	titles,
	names,
	language,
	timeZone,
}: {
	note: Note;
	versions: readonly Version[];
	titles: Titles;
	names?: Names;
	language: Language;
	timeZone: string;
}) {
	if (versions.length === 0 || note.state === "trashed") {
		return null;
	}
	const shown = [...versions].reverse();
	return (
		<Fold id={`note-${note.id}-versions`} label={t(language, "versions", { count: versions.length })}>
			<ul class="note-versions">
				{shown.map((version) => (
					<li class="note-version">
						<Fold
							id={`note-${note.id}-version-${version.by.at}`}
							label={
								<VersionLine version={version} titles={titles} names={names} language={language} timeZone={timeZone} />
							}
							class="note-version-fold"
						>
							{version.note.body === "" ? (
								<p class="text-sm text-muted-foreground">{t(language, "versionEmpty")}</p>
							) : (
								<pre class="note-version-body">{version.note.body}</pre>
							)}
						</Fold>
						<button
							class="btn"
							data-variant="outline"
							data-size="sm"
							type="button"
							hx-post={`/notes/${note.id}/versions/${version.by.at}/restore`}
						>
							<RotateCcwIcon />
							{t(language, "restore")}
						</button>
					</li>
				))}
			</ul>
		</Fold>
	);
}

/**
 * One note, as the panel shows it to be corrected: its name and summary, or what Family holds, then its text and its
 * earlier versions, each naming who made the changes after it. A project's note links to the project's page.
 */
export function NoteView({
	note,
	data,
	versions,
	titles,
	names,
	language,
	timeZone,
	error,
	now = Date.now(),
}: {
	note: Note;
	data: NotesData;
	versions: readonly Version[];
	/** The titles of the conversations the reader reads, by id: another person's private one is not among them. */
	titles: Titles;
	/** People's names, for the versions they made on a page. */
	names?: Names;
	language: Language;
	timeZone: string;
	error?: string;
	now?: number;
}) {
	return (
		<div class="notes">
			<ErrorAlert error={error} />
			{note.special === undefined ? (
				<NoteDetails note={note} data={data} language={language} />
			) : (
				<section class="note-details">
					<header class="note-head">
						<h3 class="note-title">{noteTitle(note, language)}</h3>
					</header>
					<Whose note={note} language={language} />
					<p class="text-muted-foreground">{t(language, "noteFamilyHint")}</p>
					<p class="text-sm text-muted-foreground">
						{t(language, "charactersUsed", { used: note.body.length, limit: SPECIAL_LIMITS[note.special] })}
					</p>
				</section>
			)}
			{note.state === "trashed" && (
				<div class="alert">
					<section>
						{t(language, "noteTrashed", {
							date: dayOf((note.trashed ?? now) + TRASH_DAYS * DAY_MS, language, timeZone),
						})}
					</section>
				</div>
			)}
			<section class="note-section" aria-label={t(language, "noteText")}>
				<NoteBody note={note} language={language} />
			</section>
			<Versions note={note} versions={versions} titles={titles} names={names} language={language} timeZone={timeZone} />
		</div>
	);
}

/**
 * The note in the panel's note pane: its view, kept current by its own stream (the `note` snapshot of
 * `/notes/:id/stream`, morphed in), and the target of everything inside it that posts or fetches, which answers with
 * the view again. Without `id`, a note that is not there any more, with no stream.
 */
export function NoteRegion({ id, children }: { id?: number; children: Child }) {
	if (id === undefined) {
		return <div id="note-panel">{children}</div>;
	}
	return (
		<div
			id="note-panel"
			data-note-id={String(id)}
			sse-connect={`${notePath(id)}/stream`}
			sse-swap="note"
			hx-target="this"
			hx-swap="morph:innerHTML"
		>
			{children}
		</div>
	);
}

/** What the panel says of a note deleted for good, or never there. */
export function NoteGone({ language }: { language: Language }) {
	return <p class="panel-empty">{t(language, "noteGone")}</p>;
}

/**
 * A note, or a part of it, that the assistant showed in its answer (`show_note`): drawn from `notes`, those the reader
 * sees, as the note is now, its boxes ticked in place, never from what the call returned. Its title opens the note in
 * the panel. A note the reader does not see shows as one, without its title or text: a private note shown before its
 * conversation was shared stays its owner's. Its body scrolls within the answer; its id, the call's, keeps the node and
 * its scroll when the transcript is drawn again.
 */
export function NoteExcerpt({
	id,
	shown,
	notes,
	language,
}: {
	id: string;
	shown: ExcerptDetails;
	notes?: NotesData;
	language: Language;
}) {
	const note = notes?.notes.find((candidate) => candidate.id === shown.note.id);
	if (note === undefined) {
		return (
			<section id={id} class="note-excerpt">
				<p class="note-excerpt-empty">{t(language, "excerptNotYours")}</p>
			</section>
		);
	}
	const found = note.state === "trashed" ? undefined : excerptOf(note.body, shown);
	const range = found === undefined ? undefined : withoutTitle(note.body, found, note.title);
	const text = range === undefined ? "" : excerptText(note.body, range);
	let body: Child;
	if (note.state === "trashed") {
		body = <p class="note-excerpt-empty">{t(language, "excerptTrashed")}</p>;
	} else if (range === undefined) {
		body = <p class="note-excerpt-empty">{t(language, "excerptGone")}</p>;
	} else if (text === "") {
		body = <p class="note-excerpt-empty">{t(language, "excerptEmpty")}</p>;
	} else {
		const html = markdown(text, language, { note: note.id, offset: range.start });
		body = <div class="note-excerpt-body md" dangerouslySetInnerHTML={{ __html: html }} />;
	}
	return (
		<section id={id} class="note-excerpt" aria-label={noteTitle(note, language)}>
			<header class="note-excerpt-header">
				<NotebookIcon />
				<a href={notePath(note.id)}>{noteTitle(note, language)}</a>
				{shown.section !== undefined && <span class="note-excerpt-section">› {shown.section}</span>}
			</header>
			{body}
		</section>
	);
}
