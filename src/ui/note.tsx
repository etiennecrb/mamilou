// One note for the person to read and correct, in the panel's note pane: beside the Notes page (`notes.tsx`), a
// project's or a conversation. Mamilou starts and writes notes; the panel edits a note's text, its name and summary,
// archives it, trashes it and restores earlier versions. Every change posts and gets back what it came from, the
// panel's note or the page's content, morphed in like the streams' snapshots; an edit form is a fragment the server
// sends in place of what it edits, so no snapshot carries one.

import type { Child } from "hono/jsx";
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
} from "../extensions/notes/note-model.ts";
import { type MessageKey, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { markOf } from "../shared/text.ts";
import { DAY_MS } from "../shared/zone.ts";
import { dayOf, momentOf } from "./dates.ts";
import { Fold } from "./fold.tsx";
import { EditFooter, ErrorAlert, InlineEdit, LineField, type RefusedSave, WAS } from "./form.tsx";
import {
	ArchiveIcon,
	ArchiveRestoreIcon,
	FolderIcon,
	PencilIcon,
	PlusIcon,
	RotateCcwIcon,
	TrashIcon,
	UsersIcon,
} from "./icons.tsx";
import { markdown } from "./markdown.ts";
import { ActionsMenu } from "./menu.tsx";
import { LivePart } from "./parts.tsx";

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

/** What a note in the trash has in place of its other actions: put it back, or delete it for good. */
export function TrashActions({ note, language }: { note: Note; language: Language }) {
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
 * The text being edited, as Markdown, in place of the rendered text. It names the revision it was opened at, and marks
 * the text it was opened on: a save after Mamilou changed that text meanwhile is refused rather than losing that
 * change, but one after the title alone changed is not. Once `refused`, it shows what was typed, still from there, for
 * the person to do again on what the note holds now.
 */
export function BodyForm({ note, refused, language }: { note: Note; refused?: RefusedSave; language: Language }) {
	const was = `${WAS}body`;
	return (
		<div id="note-body" class="note-body">
			<form class="grid gap-2" data-note-form hx-post={`/notes/${note.id}/body`}>
				<ErrorAlert error={refused?.error} />
				<input type="hidden" name="revision" value={refused?.typed.revision ?? String(note.revision)} />
				<input type="hidden" name={was} value={refused === undefined ? markOf(note.body) : refused.typed[was]} />
				<textarea
					class="textarea note-textarea"
					name="body"
					rows={14}
					maxlength={note.special === undefined ? NOTE_BODY_MAX : SPECIAL_LIMITS[note.special]}
					aria-label={t(language, "noteText")}
					autofocus
				>
					{refused?.typed.body ?? note.body}
				</textarea>
				<EditFooter cancel={`/notes/${note.id}/main`} language={language} />
			</form>
		</div>
	);
}

/**
 * A note's title, summary and other names, being edited in place of where the page shows them, the field its pencil
 * was beside (`focus`) ready to type in; after a save `refused`, as they were typed.
 */
export function DetailsForm({
	note,
	focus = "title",
	refused,
	language,
}: {
	note: Note;
	focus?: "title" | "summary";
	refused?: RefusedSave;
	language: Language;
}) {
	return (
		<section id="note-details">
			<form class="form notes-form" data-note-form hx-post={`/notes/${note.id}/details`}>
				<ErrorAlert error={refused?.error} />
				<LineField
					id="note-title-field"
					name="title"
					label={t(language, "noteTitle")}
					value={note.title}
					refused={refused}
					max={NOTE_TITLE_MAX}
					autofocus={focus === "title"}
				/>
				<LineField
					id="note-summary-field"
					name="summary"
					label={t(language, "noteSummary")}
					value={note.summary}
					refused={refused}
					max={NOTE_SUMMARY_MAX}
					hint={t(language, "noteSummaryHint")}
					autofocus={focus === "summary"}
				/>
				<LineField
					id="note-aliases-field"
					name="aliases"
					label={t(language, "noteAliases")}
					value={note.aliases.join(", ")}
					refused={refused}
					hint={t(language, "noteAliasesHint")}
				/>
				<EditFooter cancel={`/notes/${note.id}/main`} language={language} />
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
		<LivePart
			part="note"
			id="note-panel"
			data-note-id={String(id)}
			data-stream={`${notePath(id)}/stream`}
			hx-target="this"
			hx-swap="morph:innerHTML"
		>
			{children}
		</LivePart>
	);
}

/** What the panel says of a note deleted for good, or never there. */
export function NoteGone({ language }: { language: Language }) {
	return <p class="panel-empty">{t(language, "noteGone")}</p>;
}
