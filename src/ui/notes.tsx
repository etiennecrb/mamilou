// The Notes page (`/notes`), which lists every note, Family first, then the archive and the trash. A note opens in the
// panel beside it (`note.tsx`).

import type { Child } from "hono/jsx";
import { type Note, type NotesData, notePath, TRASH_DAYS } from "../extensions/notes/note-model.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { dayOf } from "./dates.ts";
import { EmptyState } from "./empty.tsx";
import { Fold } from "./fold.tsx";
import { ErrorAlert } from "./form.tsx";
import { ChevronRightIcon, FolderIcon, ListChecksIcon, NotebookIcon, TrashIcon, UsersIcon } from "./icons.tsx";
import { noteTitle, TrashActions } from "./note.tsx";

/** Most recently changed first, as the sidebar lists its threads. */
const newestFirst = (a: Note, b: Note) => b.changed.at - a.changed.at;

/** How many lines of a note's checklists are not ticked: `- [ ] …`. */
function toDo(note: Note): number {
	return note.body.match(/^\s*[-*+] \[ \] /gm)?.length ?? 0;
}

/**
 * A note's icon in a list, by its kind: a project's folder, a list's checks once it has a box, ticked or not, or a
 * note.
 */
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
