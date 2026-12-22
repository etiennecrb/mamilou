// How a note is named and found: its number, its title and other names, what a name may be, and the error that says
// which note was meant or why an edit cannot be made.

import { NOTE_STATES, NOTE_SUMMARY_MAX, NOTE_TITLE_MAX, type Note, type NotesData } from "./note-model.ts";
import { visibleLine } from "./text.ts";

export const ALIASES_MAX = 6;

/** An edit that cannot be made, and why, in words shown as they are: to the model, or on the page. */
export class NoteError extends Error {}

export const quote = (text: string) => `"${text}"`;

/** A note named by its number, `#12` or `12`. */
export function numberOf(ref: string): number | undefined {
	const match = /^#?(\d+)$/.exec(ref.trim());
	return match?.[1] === undefined ? undefined : Number(match[1]);
}

/**
 * The note `ref` names: its number, or its title or another of its names, in any case. An active note answers first,
 * then an archived one, then one in the trash; and among those, a person's own before the family's, so what they keep
 * to themselves is never written where the family reads it because both have the name.
 */
export function findNote(data: NotesData, ref: string): Note | undefined {
	const id = numberOf(ref);
	if (id !== undefined) {
		return data.notes.find((note) => note.id === id);
	}
	const wanted = visibleLine(ref).toLowerCase();
	const named = (note: Note) =>
		note.title.toLowerCase() === wanted || note.aliases.some((alias) => alias.toLowerCase() === wanted);
	for (const state of NOTE_STATES) {
		const found = data.notes.filter((note) => note.state === state && named(note));
		if (found.length > 0) {
			return found.find((note) => note.owner !== undefined) ?? found[0];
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
		throw new NoteError(`There is no note ${quote(ref)}. The notes: ${listing(data)}.`);
	}
	return note;
}

export function titleOf(value: string): string {
	const title = visibleLine(value);
	if (title === "") {
		throw new NoteError("A note needs a title.");
	}
	if (title.length > NOTE_TITLE_MAX) {
		throw new NoteError(`A title is ${NOTE_TITLE_MAX} characters at most: yours has ${title.length}.`);
	}
	if (numberOf(title) !== undefined) {
		throw new NoteError("A title cannot be a number: a number names a note by its id.");
	}
	return title;
}

export function summaryOf(value: string): string {
	const summary = visibleLine(value);
	if (summary.length > NOTE_SUMMARY_MAX) {
		throw new NoteError(
			`A summary is one sentence of ${NOTE_SUMMARY_MAX} characters at most: yours has ${summary.length}.`,
		);
	}
	return summary;
}

/** Whether another note than `self` already answers to `name`. */
export function nameTaken(data: NotesData, name: string, self?: number): Note | undefined {
	const other = findNote(data, name);
	return other !== undefined && other.id !== self && other.state !== "trashed" ? other : undefined;
}

export function aliasesOf(data: NotesData, values: readonly string[], title: string, self?: number): string[] {
	const aliases: string[] = [];
	for (const value of values) {
		const alias = visibleLine(value);
		const lower = alias.toLowerCase();
		if (alias === "" || lower === title.toLowerCase() || aliases.some((known) => known.toLowerCase() === lower)) {
			continue;
		}
		// As long as a title may be: a note renamed keeps its old one here.
		if (alias.length > NOTE_TITLE_MAX || numberOf(alias) !== undefined) {
			throw new NoteError(
				`${quote(alias)} cannot be a name: a name is ${NOTE_TITLE_MAX} characters at most, not a number.`,
			);
		}
		const other = nameTaken(data, alias, self);
		if (other !== undefined) {
			throw new NoteError(`${quote(alias)} already names ${other.title} (#${other.id}).`);
		}
		aliases.push(alias);
	}
	if (aliases.length > ALIASES_MAX) {
		throw new NoteError(`A note has ${ALIASES_MAX} other names at most.`);
	}
	return aliases;
}

/** The topic notes the index lists. */
export function indexed(data: NotesData): Note[] {
	return data.notes.filter((note) => note.special === undefined && note.state === "active");
}
