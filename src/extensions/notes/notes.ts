// Notes: what the assistant keeps from one conversation to the next, each a Markdown text. One special note, Family,
// holds what helps in any conversation: the people of the family, a section each, and their home. Every prompt holds it
// whole, under a character limit. Every other note holds one topic (a list, a plan, a project, a design), and the
// prompt only lists its title and summary: the model opens it with `note_open` when a message touches its topic, and
// searches the notes' text with `note_search`, as with grep, to find where something is already written. It keeps
// notes as it goes with `note_edit`, which shows in the transcript as a step, and people read and correct them on the
// Notes page.
//
// A note is a person's or the family's (`note-readers.ts`). Family is the family's, and so are the family's projects and the
// notes shared conversations start; a note a private conversation starts is its owner's. A conversation's prompt and
// tools see only the notes of its audience: its owner's and the family's while it is private, the family's once it is
// shared (`notesFor`). Only the person who owns a note gives it to the family, on its page or from its chip under the
// answer that started it, and nothing takes it back.
//
// Notes are Session-wide documents beside the transcripts, backed up with them: `notes.notebook` holds every note, and
// `notes.versions` one document per note with its last versions, which the page restores. Nothing the assistant does
// to a note is lost for good: archiving, merging and the trash keep it, and only a person deletes a note for good.
// The tools run in this process and reach nothing but these documents and the conversations' records, which a link to
// a conversation is checked against.
//
// Deleting a conversation leaves every note's text as it is, but the links to it, which become plain text, and stops
// naming it as a writer, in the notes, their versions and the older revisions of both, which are dropped
// (`forget.ts`); an edit that commits after the deletion does not name it either. A note belongs to its topic, not to
// one chat.
//
// This module stores them. What one edit does is `note-edit.ts`'s, a note's names `note-names.ts`'s, its links to
// conversations `note-links.ts`'s, the tools `note-tools.ts`'s, what the prompt says `note-prompt.ts`'s, and what a
// conversation is told changed `note-changes.ts`'s.

import type { Context } from "@earendil-works/chord/context";
import {
	type ConversationId,
	defineDoc,
	defineDocFamily,
	type EntryRecord,
	type Harness,
	type JsonObject,
	type Storage,
	type Tx,
} from "@earendil-works/pi-durable";
import { withDeltas } from "../../shared/scan.ts";
import { changed, markErased, plain, wholeOnErasure } from "../../shared/stored.ts";
import { upTo, visibleLine } from "../../shared/text.ts";
import { DAY_MS } from "../../shared/zone.ts";
import type { Seen } from "./note-changes.ts";
import { applyEdit, type EditResult, type NoteEdit, touched } from "./note-edit.ts";
import { linkedConversations, unlinked } from "./note-links.ts";
import { firstOwner, type NoteV1, noteFromV1, notesToV5, noteToV4, noteToV5 } from "./note-migrations.ts";
import {
	type EditRevisions,
	editRevisionsOf,
	forgetSource,
	givenSince,
	initialNotes,
	NOTE_BODY_MAX,
	NOTE_EDIT_TOOL,
	NOTE_SUMMARY_MAX,
	type Note,
	type NoteDetails,
	type NotesData,
	type Source,
	SPECIAL_LIMITS,
	TRASH_DAYS,
	type Version,
} from "./note-model.ts";
import { NoteError, nameTaken } from "./note-names.ts";
import { type Audience, reaches } from "./note-readers.ts";
import type { NotesNeeds } from "./notes-needs.ts";

/** How many past versions of a note are kept. */
const VERSIONS_MAX = 20;

/** A person's changes on a page this close together make one version: ticking ten lines is one change, not ten. */
const VERSION_GAP_MS = 10 * 60 * 1000;

/**
 * Every note. Tens of kilobytes at most, changed a note at a time: deltas, and a whole copy now and then. Version 3
 * added a project's flag and the summary Mamilou improved, both optional, so a version 2 note is one as it is;
 * version 4 renamed Household to Family (`noteToV4`); version 5 gave notes their owner and ended You (`notesToV5`).
 */
export const Notes = defineDoc<NotesData>({
	kind: "notes.notebook",
	version: 5,
	scope: "session",
	initial: initialNotes,
	migrate: (value, fromVersion) => {
		const old = value as unknown as NotesData & { notes: NoteV1[] };
		const notes = fromVersion >= 2 ? (value as unknown as NotesData) : { ...old, notes: old.notes.map(noteFromV1) };
		const named = fromVersion >= 4 ? notes : { ...notes, notes: notes.notes.map(noteToV4) };
		return fromVersion >= 5 ? named : notesToV5(named, firstOwner());
	},
	checkpointWhen: wholeOnErasure(50),
});

/** The kinds of the documents the notes are in. */
export const NOTES_KEPT_IN: readonly string[] = [Notes.definition.kind];

type History = { versions: Version[]; erasures: number };

/** One note's past versions, oldest first, by the note's id. */
export const NoteHistory = defineDocFamily<History, null>({
	kind: "notes.versions",
	version: 5,
	scope: "session",
	family: true,
	initial: () => ({ versions: [], erasures: 0 }),
	migrate: (value: JsonObject, fromVersion: number) => {
		const old = value as unknown as { versions: { by: Source; note: NoteV1 }[]; erasures: number };
		const history =
			fromVersion >= 2
				? (value as unknown as History)
				: { ...old, versions: old.versions.map((version) => ({ by: version.by, note: noteFromV1(version.note) })) };
		const named =
			fromVersion >= 4
				? history
				: { ...history, versions: history.versions.map((version) => ({ ...version, note: noteToV4(version.note) })) };
		if (fromVersion >= 5) {
			return named;
		}
		const owner = firstOwner();
		return {
			...named,
			versions: named.versions.map((version) => ({ ...version, note: noteToV5(version.note, owner) })),
		};
	},
	checkpointWhen: wholeOnErasure(20),
});

/** The kinds of the documents the notes' past versions are in. */
export const VERSIONS_KEPT_IN: readonly string[] = [NoteHistory.definition.kind];

/**
 * The notes a conversation read, showed or changed, by id, as it last saw each, so that the next message can tell its
 * model what changed meanwhile elsewhere (`changeSince`). A revision of -1 is a note seen before this was kept, whose
 * text then is not known.
 */
export const NotesSeen = defineDoc<{ notes: Record<string, Seen> }>({
	kind: "notes.seen",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ notes: {} }),
	// A short list of small records: stored whole at every change, like `conversations.files`.
	checkpointWhen: () => true,
});

/** Record, inside a commit, that conversation `id` saw `note` as it is now, at `at`. */
export async function seeNote(tx: Tx, id: ConversationId, note: Pick<Note, "id" | "revision">, at: number) {
	const doc = await tx.doc(NotesSeen, id);
	doc.notes[String(note.id)] = { revision: note.revision, at };
}

/**
 * Inside a commit, forget what conversation `id` saw of the notes, which is then read again from its history
 * (`note-changed.ts`).
 */
export async function forgetSeen(tx: Tx, id: ConversationId): Promise<void> {
	await tx.retireDoc(NotesSeen, id);
}

/**
 * The notes `audience` sees: a person's own and the family's, or the family's alone. What it does not see stays
 * where it is, untouched, when an edit made through this view is written back.
 */
export function notesFor(data: NotesData, audience: Audience): NotesData {
	return { ...data, notes: data.notes.filter((note) => reaches(audience, note.owner)) };
}

/**
 * Whether `by` changing `before` makes a new version: not when the same person changed it last on a page, moments ago,
 * so a burst of ticks is one version, the note as it was before the burst; nor when the same answer did (`turn`), so
 * an answer's edits are one version, the note as it was before its first, which its chip puts back (`undoEdit`).
 */
export function makesVersion(before: Note, by: Source): boolean {
	const last = before.changed;
	const same = last.by === by.by && last.conversation === by.conversation && last.person === by.person;
	if (by.by === "chat") {
		return !(same && by.turn !== undefined && last.turn === by.turn);
	}
	return !(same && by.at - last.at < VERSION_GAP_MS);
}

/** Store `after` in the draft of `Notes`, writing only what differs from `before`, which the draft held. */
function writeNotes(doc: NotesData, before: NotesData, after: NotesData) {
	if (after.next !== before.next) {
		doc.next = after.next;
	}
	for (const note of after.notes) {
		const index = before.notes.findIndex((candidate) => candidate.id === note.id);
		if (index === -1) {
			doc.notes.push(note);
		} else if (before.notes[index] !== note) {
			doc.notes[index] = note;
		}
	}
}

/** Give each note `changed` names, as it was in `before`, a version, unless it is part of the same burst. */
async function keepVersions(tx: Tx, before: NotesData, changed: readonly number[], by: Source) {
	for (const id of changed) {
		const old = before.notes.find((note) => note.id === id);
		if (old === undefined || !makesVersion(old, by)) {
			continue;
		}
		const history = await tx.doc(NoteHistory, String(id), null);
		history.versions.push({ by, note: old });
		if (history.versions.length > VERSIONS_MAX) {
			history.versions.splice(0, history.versions.length - VERSIONS_MAX);
		}
	}
}

/** The conversations a note links to, from its text or its summary. */
const linksOf = (note: Note) => linkedConversations(`${note.summary}\n\n${note.body}`);

/**
 * Refuse a link `after` adds to a conversation that is not there, as `hasPage` says: one never made, or deleted, whose
 * page is gone, or one that lives off a deleted one. The conversation making the edit is there, unless it was deleted
 * meanwhile, and `by` no longer names it.
 */
async function checkLinks(tx: Tx, before: Note | undefined, after: Note, by: Source, hasPage: NotesNeeds["hasPage"]) {
	const known = before === undefined ? new Set<number>() : linksOf(before);
	for (const id of linksOf(after)) {
		if (known.has(id) || id === by.conversation) {
			continue;
		}
		if (!(await hasPage(tx, id as ConversationId))) {
			throw new NoteError(
				`There is no conversation /c/${id}: link only a conversation a note_edit result gave you, or one the note already links.`,
				"noteLinkGone",
				// Its path, not a count.
				{ page: `/c/${id}` },
			);
		}
	}
}

/**
 * Apply `edit` by `by` for `audience` inside a commit, with the versions it makes. The edit sees only the notes
 * `audience` sees: another person's note is one that does not exist, for the model and the page alike. `hasPage` says
 * which conversations a link may name.
 */
export async function editNotes(
	tx: Tx,
	edit: NoteEdit,
	by: Source,
	audience: Audience,
	hasPage: NotesNeeds["hasPage"],
): Promise<EditResult> {
	const doc = await tx.doc(Notes);
	const before = plain<NotesData>(doc);
	const result = applyEdit(notesFor(before, audience), edit, by, audience);
	const old = before.notes.find((note) => note.id === result.note.id);
	await checkLinks(tx, old, result.note, by, hasPage);
	await keepVersions(tx, before, result.changed, by);
	writeNotes(doc, before, result.data);
	return result;
}

/**
 * Put note `id` back as its version saved at `at` was, from the Notes page: its name, summary and text. What it is now
 * becomes a version in turn, so a restore can be undone the same way. A name another note has taken since is left out.
 * Only a note `audience` sees. By its time, not its place, which a change elsewhere moves once the list is full.
 */
export function restoreVersion(tx: Tx, id: number, at: number, by: Source, audience: Audience): Promise<Note> {
	return restoreWhere(tx, id, (version) => version.by.at === at, by, audience);
}

/** Put note `id` back as the first of its versions `match` picks was, by `restoreVersion`'s rules. */
async function restoreWhere(
	tx: Tx,
	id: number,
	match: (version: Version) => boolean,
	by: Source,
	audience: Audience,
): Promise<Note> {
	const doc = await tx.doc(Notes);
	const before = plain<NotesData>(doc);
	const current = notesFor(before, audience).notes.find((note) => note.id === id);
	const history = await tx.doc(NoteHistory, String(id), null);
	// Only a version the audience could read: one saved while the note was another person's stays theirs.
	const stored = history.versions.find((version) => match(version) && reaches(audience, version.note.owner));
	if (current === undefined || stored === undefined) {
		throw new NoteError("There is no such version.", "versionGone");
	}
	// The rules of an edit hold for what is put back: a note in the trash takes nothing, and no note grows past its size.
	if (current.state === "trashed") {
		throw new NoteError(
			`${current.title} is in the trash: restore it before putting back one of its versions.`,
			"noteInTrash",
		);
	}
	const version = plain(stored);
	const limit = current.special === undefined ? NOTE_BODY_MAX : SPECIAL_LIMITS[current.special];
	if (version.note.body.length > limit) {
		throw new NoteError(
			`That version of ${current.title} is over its ${limit} characters: it cannot be put back.`,
			"noteLong",
			{ count: version.note.body.length, max: limit },
		);
	}
	// Its names are those it has now, and those the audience's notes leave free, as an edit's are.
	const seen = notesFor(before, audience);
	const free = (name: string) => nameTaken(seen, name, current) === undefined;
	const title = free(version.note.title) ? version.note.title : current.title;
	const aliases = version.note.aliases.filter(free);
	const restored = touched({ ...current, title, summary: version.note.summary, aliases, body: version.note.body }, by);
	history.versions.push({ by, note: current });
	if (history.versions.length > VERSIONS_MAX) {
		history.versions.splice(0, history.versions.length - VERSIONS_MAX);
	}
	const after = { ...before, notes: before.notes.map((note) => (note.id === id ? restored : note)) };
	writeNotes(doc, before, after);
	return restored;
}

/**
 * Note `id` as `audience` reads it, for a click on its chip, drawn at revision `seen`. Refused when it changed since:
 * the person confirmed what the chip said, and a click sent twice finds the note already moved. `doing` says what
 * waits.
 */
async function noteOfChip(tx: Tx, id: number, seen: number, doing: string, audience: Audience): Promise<Note> {
	const current = notesFor(await tx.doc(Notes), audience).notes.find((note) => note.id === id);
	if (current === undefined) {
		throw new NoteError("There is no such note.", "noteGone");
	}
	if (current.revision !== seen) {
		throw new NoteError(`${current.title} changed meanwhile: look at it again before ${doing}.`, "noteNewer");
	}
	return current;
}

/** For an edit from a chip, which changes no text: it adds no link (`checkLinks`). */
const noLink = async () => false;

/**
 * Undo an answer's `edit` of note `id`, from its chip, or do it again (`redo`), for `audience`: put back the note's
 * version from before it, or the one it made, by `restoreVersion`'s rules, so what the note holds now becomes a version
 * in turn and nothing is lost. A note the answer created goes to the trash, and comes back from it. Refused when the
 * note changed since the chip was drawn (`noteOfChip`). A note the answer started that was given to the family since
 * stays (`givenSince`): its start undone would take it from everyone, after a question that said nothing of it.
 */
export async function undoEdit(
	tx: Tx,
	id: number,
	edit: EditRevisions,
	seen: number,
	redo: boolean,
	by: Source,
	audience: Audience,
): Promise<Note> {
	const current = await noteOfChip(tx, id, seen, "undoing", audience);
	if (edit.before === undefined) {
		const kept = (await tx.doc(NoteHistory, String(id), null)).versions;
		if (!redo && givenSince(current, kept, edit.after)) {
			throw new NoteError(
				`${current.title} was given to the family since: undoing its start would take it from everyone. Move it to the trash on its page if it should go.`,
				"noteGiven",
			);
		}
		return (await editNotes(tx, { note: `#${id}`, state: redo ? "active" : "trashed" }, by, audience, noLink)).note;
	}
	const revision = redo ? edit.after : edit.before;
	if (current.revision === revision) {
		return current;
	}
	return restoreWhere(tx, id, (version) => version.note.revision === revision, by, audience);
}

/**
 * Give note `id` to the family from its chip under the answer that started it, as its owner (`editNotes` refuses anyone
 * else): only a topic note of theirs, never a project, whose conversations would go with it, and not one in the trash.
 * Refused when the note changed since the chip was drawn, as an undo is. Its earlier versions, each saved while it was
 * theirs, stay theirs (`reaches`).
 */
export async function shareFromChip(tx: Tx, id: number, seen: number, by: Source, audience: Audience): Promise<Note> {
	const current = await noteOfChip(tx, id, seen, "giving it to the family", audience);
	if (current.owner === undefined) {
		throw new NoteError(`${current.title} is the family's already.`, "noteGivenAlready");
	}
	if (current.project === true) {
		throw new NoteError(
			`${current.title} is a project: it is given to the family from its menu, with its conversations.`,
			"noteIsProject",
		);
	}
	if (current.state === "trashed") {
		throw new NoteError(`${current.title} is in the trash: restore it before giving it to the family.`, "noteInTrash");
	}
	return (await editNotes(tx, { note: `#${id}`, family: true }, by, audience, noLink)).note;
}

/** Each note the transcript's `note_edit` calls changed, by id, with each call's revisions, in order. */
export function editsIn(entries: readonly Pick<EntryRecord, "model">[]): Map<number, EditRevisions[]> {
	const edits = new Map<number, EditRevisions[]>();
	for (const entry of entries) {
		for (const message of entry.model ?? []) {
			if (message.role !== "toolResult" || message.toolName !== NOTE_EDIT_TOOL || message.isError) {
				continue;
			}
			const id = (message.details as Partial<NoteDetails> | undefined)?.note?.id;
			const revisions = editRevisionsOf(message.details);
			if (typeof id === "number" && revisions !== undefined) {
				edits.set(id, [...(edits.get(id) ?? []), revisions]);
			}
		}
	}
	return edits;
}

/**
 * Put Mamilou's improvement of a project's summary in place of the one the person wrote, `yours`, unless it changed
 * meanwhile: the person's stays beside it, which says it was improved once. Returns whether it was put in place. No
 * version and no revision: the summary is still the person's, its spelling fixed or its few words made a sentence.
 */
export async function improveSummary(tx: Tx, id: number, yours: string, improved: string): Promise<boolean> {
	const doc = await tx.doc(Notes);
	const index = doc.notes.findIndex((note) => note.id === id);
	const note = doc.notes[index];
	const summary = upTo(visibleLine(improved), NOTE_SUMMARY_MAX).trim();
	if (note === undefined || note.project !== true || note.summary !== yours || summary === "" || summary === yours) {
		return false;
	}
	doc.notes[index] = { ...plain(note), summary, summaryYours: yours };
	return true;
}

/**
 * The project note `id` names, while it is one: flagged, and not in the trash. A conversation whose project is no
 * longer one belongs to none.
 */
export function projectNote(data: NotesData, id: number | undefined): Note | undefined {
	const note = id === undefined ? undefined : data.notes.find((candidate) => candidate.id === id);
	return note?.project === true && note.state !== "trashed" ? note : undefined;
}

/**
 * Inside a commit, erase note `id`'s versions for good: its history is stored whole, so no older revision keeps one.
 */
async function eraseVersions(tx: Tx, id: number): Promise<void> {
	const history = await tx.doc(NoteHistory, String(id), null);
	if (history.versions.length > 0) {
		history.versions.splice(0, history.versions.length);
		markErased(history);
	}
}

/** Erase notes in the trash for good, with their versions. A note outside the trash is left as it is. */
export async function purgeNotes(tx: Tx, ids: readonly number[]): Promise<number[]> {
	const doc = await tx.doc(Notes);
	const purged: number[] = [];
	for (const id of ids) {
		const index = doc.notes.findIndex((note) => note.id === id);
		if (index === -1 || doc.notes[index]?.state !== "trashed") {
			continue;
		}
		doc.notes.splice(index, 1);
		purged.push(id);
		await eraseVersions(tx, id);
	}
	if (purged.length > 0) {
		markErased(doc);
	}
	return purged;
}

/**
 * What removing `person` from the family erases of the notes (`eraseNotesOf`): how many notes are theirs, projects
 * aside, and how many projects, in any state, the archive and the trash included. For the dialog that removes them,
 * from the notes as a commit or a snapshot reads them.
 */
export function notesOf(data: NotesData, person: string): { notes: number; projects: number } {
	const theirs = data.notes.filter((note) => note.owner === person);
	const projects = theirs.filter((note) => note.project === true).length;
	return { notes: theirs.length - projects, projects };
}

/**
 * Inside the commit that removes `leaver` from the family: erase every note and project that is theirs for good, in any
 * state, with its versions, and not through the trash, which only they could restore from. In the history of each note
 * that stays, the versions saved while it was theirs go too: only they could read those (`reaches`), with whatever they
 * deleted before giving the note to the family. A note that stays no longer says it was merged into one of theirs. Who
 * wrote what in a note that stays is left as it is. Each document this changes is stored whole, the notes too, so no
 * older revision keeps what they wrote. It reads and writes documents only, and run again it changes nothing. Returns
 * the ids of the notes it erased.
 */
export async function eraseNotesOf(tx: Tx, leaver: string): Promise<number[]> {
	const doc = await tx.doc(Notes);
	const before = plain<NotesData>(doc);
	const gone = new Set(before.notes.filter((note) => note.owner === leaver).map((note) => note.id));
	const staying = before.notes.filter((note) => !gone.has(note.id));
	let erased = gone.size > 0;
	if (erased) {
		doc.notes = staying.map((note) => {
			const { mergedInto, ...rest } = note;
			return mergedInto !== undefined && gone.has(mergedInto) ? rest : note;
		});
	}
	for (const id of gone) {
		await eraseVersions(tx, id);
	}
	for (const note of staying) {
		const history = await tx.doc(NoteHistory, String(note.id), null);
		const kept = plain(history.versions).filter((version) => version.note.owner !== leaver);
		if (kept.length !== history.versions.length) {
			history.versions = kept;
			markErased(history);
			erased = true;
		}
	}
	// The notes too when only versions went: their older revisions hold the note as it was while theirs.
	if (erased) {
		markErased(doc);
	}
	return [...gone];
}

/**
 * Inside a commit, before its first table write: the notes and projects of the person at `from` are those of `to`.
 * Returns how many.
 */
export async function moveNotes(tx: Tx, from: string, to: string): Promise<number> {
	const doc = await tx.doc(Notes);
	let moved = 0;
	for (const [index, note] of doc.notes.entries()) {
		if (note.owner === from) {
			doc.notes[index] = { ...plain(note), owner: to };
			moved += 1;
		}
	}
	return moved;
}

/** Inside a commit, before its first table write: the owner of each note and project that is a person's. */
export async function peopleWithNotes(tx: Tx): Promise<string[]> {
	return (await tx.doc(Notes)).notes.flatMap(({ owner }) => (owner === undefined ? [] : [owner]));
}

/** The notes whose TRASH_DAYS in the trash are over at `now`. */
export function expiredTrash(data: NotesData, now: number): number[] {
	return data.notes
		.filter((note) => note.state === "trashed" && now - (note.trashed ?? 0) >= TRASH_DAYS * DAY_MS)
		.map((note) => note.id);
}

/** `note` once conversations `ids` are forgotten: no longer naming them, and its links to them plain text. */
function forgetInNote(note: Note, ids: ReadonlySet<number>): Note {
	return {
		...note,
		summary: unlinked(note.summary, ids),
		...(note.summaryYours === undefined ? {} : { summaryYours: unlinked(note.summaryYours, ids) }),
		body: unlinked(note.body, ids),
		conversations: note.conversations.filter((id) => !ids.has(id)),
		created: forgetSource(note.created, ids),
		changed: forgetSource(note.changed, ids),
	};
}

/**
 * Forget conversations `ids` in every note and every version (`forgetConversations` in `forget.ts`): what they wrote
 * stays, without naming them, and a link to one becomes its plain label. Each document this changes is stored whole, so
 * no older revision of it names them either; undoing and putting a version back read the versions it keeps. Returns
 * the notes as they were read, whose ids and kinds forgetting does not change.
 */
export async function forgetInNotes(tx: Tx, ids: ReadonlySet<number>): Promise<NotesData> {
	const doc = await tx.doc(Notes);
	const before = plain<NotesData>(doc);
	const notes = changed(before.notes, (note) => forgetInNote(note, ids));
	if (notes !== undefined) {
		doc.notes = notes;
		markErased(doc);
	}
	for (const note of before.notes) {
		const history = await tx.doc(NoteHistory, String(note.id), null);
		const versions = changed(
			plain(history.versions),
			(version): Version => ({ by: forgetSource(version.by, ids), note: forgetInNote(version.note, ids) }),
		);
		if (versions !== undefined) {
			history.versions = versions;
			markErased(history);
		}
	}
	return before;
}

/**
 * For a start's commit that forgets erased conversations (`forgetAtStart` in `forget.ts`): what it calls, before its
 * first table write, to have the notes and their versions stored whole when `storage` keeps an older revision, which may
 * still name one: Pi Durable then drops those.
 */
export async function wholeNotes(storage: Storage, context: Context): Promise<(tx: Tx) => Promise<void>> {
	const notes = await withDeltas(storage, Notes.definition.kind, context);
	const histories = await withDeltas(storage, NoteHistory.definition.kind, context);
	return async (tx) => {
		if (notes.length > 0) {
			markErased(await tx.doc(Notes));
		}
		for (const note of histories) {
			markErased(await tx.doc(NoteHistory, note, null));
		}
	};
}

/** The notes as they are now, outside any commit. */
export async function readNotes(harness: Pick<Harness, "snapshot">, context: Context): Promise<NotesData> {
	return (await harness.snapshot(Notes, context)) ?? initialNotes();
}

/** The notes as a commit reads them, before its first table write. */
export async function notesIn(tx: Tx): Promise<NotesData> {
	return plain<NotesData>(await tx.doc(Notes));
}

/** A note's versions, oldest first. */
export async function readVersions(
	harness: Pick<Harness, "snapshot">,
	id: number,
	context: Context,
): Promise<readonly Version[]> {
	return (await harness.snapshot(NoteHistory, String(id), context))?.versions ?? [];
}

/** The notes outside the trash each conversation changed: what stays when it is deleted. */
export function notesChangedBy(data: NotesData): Map<ConversationId, Note[]> {
	const changed = new Map<ConversationId, Note[]>();
	for (const note of data.notes) {
		if (note.state === "trashed") {
			continue;
		}
		for (const id of note.conversations) {
			const notes = changed.get(id as ConversationId) ?? [];
			notes.push(note);
			changed.set(id as ConversationId, notes);
		}
	}
	return changed;
}
