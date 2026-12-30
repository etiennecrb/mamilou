// How a note is named and found: its number, its title and other names, what a name may be, and the error that says
// which note was meant or why an edit cannot be made.

import { Refusal, type RefusalValues } from "../../shared/refusal.ts";
import { quote, visibleLine } from "../../shared/text.ts";
import { NOTE_STATES, NOTE_SUMMARY_MAX, NOTE_TITLE_MAX, type Note, type NotesData } from "./note-model.ts";

export const ALIASES_MAX = 6;

/** Why an edit a page may ask for cannot be made. */
export type NoteProblem =
	| "noteGone"
	| "nameMissing"
	| "nameLong"
	| "nameNumber"
	| "nameTaken"
	| "nameTakenBy"
	| "otherNameBad"
	| "otherNamesMany"
	| "otherNamesManyRenamed"
	| "summaryMissing"
	| "summaryLong"
	| "noteLong"
	| "noteIndexFull"
	| "noteLineGone"
	| "noteRewritten"
	| "noteNewer"
	| "noteInTrash"
	| "noteLinkGone"
	| "noteGiven"
	| "noteGivenAlready"
	| "noteIsProject"
	| "versionGone"
	| "projectGone";

/** An edit that cannot be made, and why. */
export class NoteError extends Refusal<NoteProblem> {}

/** A note named by its number, `#12` or `12`. */
export function numberOf(ref: string): number | undefined {
	const match = /^#?(\d+)$/.exec(ref.trim());
	return match?.[1] === undefined ? undefined : Number(match[1]);
}

type Names = Pick<Note, "title" | "aliases">;

const sameName = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();

/** Whether `name` is a note's title or another of its names, in any case. */
export const answersTo = ({ title, aliases }: Names, name: string) =>
	[title, ...aliases].some((known) => sameName(known, name));

/**
 * The note `ref` names: its number, or its title or another of its names, in any case. An active note answers first,
 * then an archived one, then one in the trash; among those, a person's own before the family's, so what they keep to
 * themselves is never written where the family reads it because both have the name; and among those, the one titled so.
 */
export function findNote(data: NotesData, ref: string): Note | undefined {
	const id = numberOf(ref);
	if (id !== undefined) {
		return data.notes.find((note) => note.id === id);
	}
	const wanted = visibleLine(ref);
	for (const state of NOTE_STATES) {
		const found = data.notes.filter((note) => note.state === state && answersTo(note, wanted));
		const own = found.filter((note) => note.owner !== undefined);
		const first = own.length > 0 ? own : found;
		if (first.length > 0) {
			return first.find((note) => sameName(note.title, wanted)) ?? first[0];
		}
	}
	return undefined;
}

/** The notes outside the trash, as an error message lists them for the model to pick from. */
function listing(data: NotesData): string {
	return data.notes
		.filter((note) => note.state !== "trashed")
		.map((note) => `${note.title} (#${note.id})`)
		.join(", ");
}

export function noteOf(data: NotesData, ref: string): Note {
	const note = findNote(data, ref);
	if (note === undefined) {
		throw new NoteError(`There is no note ${quote(ref)}. The notes: ${listing(data)}.`, "noteGone");
	}
	return note;
}

export function titleOf(value: string): string {
	const title = visibleLine(value);
	if (title === "") {
		throw new NoteError("A note needs a title.", "nameMissing");
	}
	if (title.length > NOTE_TITLE_MAX) {
		throw new NoteError(`A title is ${NOTE_TITLE_MAX} characters at most: yours has ${title.length}.`, "nameLong", {
			max: NOTE_TITLE_MAX,
			count: title.length,
		});
	}
	if (numberOf(title) !== undefined) {
		throw new NoteError("A title cannot be a number: a number names a note by its id.", "nameNumber");
	}
	return title;
}

export function summaryOf(value: string): string {
	const summary = visibleLine(value);
	if (summary.length > NOTE_SUMMARY_MAX) {
		throw new NoteError(
			`A summary is one sentence of ${NOTE_SUMMARY_MAX} characters at most: yours has ${summary.length}.`,
			"summaryLong",
			{ max: NOTE_SUMMARY_MAX, count: summary.length },
		);
	}
	return summary;
}

/**
 * The note that keeps `name` from the one whose names were `had`, or from a new one: another that answers to it, not in
 * the trash, nor merged into another, which has its names. A name the note had is its own though another has it too: two
 * come to share one when a note leaves the trash, or when a conversation that does not see a person's own note gives its
 * name to the family's. To take it away then would send what is written under it to the other.
 */
export function nameTaken(data: NotesData, name: string, had?: Names): Note | undefined {
	if (had !== undefined && answersTo(had, name)) {
		return undefined;
	}
	const others = data.notes.filter((note) => note.state !== "trashed" && note.mergedInto === undefined);
	return findNote({ ...data, notes: others }, name);
}

/** The problem of a `name` that note `other` keeps (`nameTaken`): its title, or another of its names. */
export const takenBy = (name: string, other: Note): [NoteProblem, RefusalValues] =>
	sameName(other.title, name) ? ["nameTaken", { name }] : ["nameTakenBy", { name, note: other.title }];

/**
 * The other names that a note called `title`, whose names were `had`, takes of `values`: each once, and none its title.
 * One that another note has is refused (`nameTaken`), and so are more than a note has.
 */
export function aliasesOf(data: NotesData, values: readonly string[], title: string, had: Names): string[] {
	const aliases: string[] = [];
	for (const value of values) {
		const alias = visibleLine(value);
		if (alias === "" || answersTo({ title, aliases }, alias)) {
			continue;
		}
		// As long as a title may be: a note renamed keeps its old one here.
		if (alias.length > NOTE_TITLE_MAX || numberOf(alias) !== undefined) {
			throw new NoteError(
				`${quote(alias)} cannot be a name: a name is ${NOTE_TITLE_MAX} characters at most, not a number.`,
				"otherNameBad",
				{ name: alias, max: NOTE_TITLE_MAX },
			);
		}
		const other = nameTaken(data, alias, had);
		if (other !== undefined) {
			throw new NoteError(`${quote(alias)} already names ${other.title} (#${other.id}).`, ...takenBy(alias, other));
		}
		aliases.push(alias);
	}
	if (aliases.length > ALIASES_MAX) {
		const renamed = aliases.includes(had.title);
		const counted = renamed ? `, counting its old title, ${quote(had.title)}` : "";
		throw new NoteError(
			`A note has ${ALIASES_MAX} other names at most${counted}.`,
			renamed ? "otherNamesManyRenamed" : "otherNamesMany",
			{ max: ALIASES_MAX, old: had.title },
		);
	}
	return aliases;
}

/** The topic notes the index lists. */
export function indexed(data: NotesData): Note[] {
	return data.notes.filter((note) => note.special === undefined && note.state === "active");
}
