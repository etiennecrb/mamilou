// The notes' older shapes, and what each becomes: what `Notes` and `NoteHistory` migrate through (`notes.ts`).

import { config } from "../../config.ts";
import { addressName } from "../people/people.ts";
import { CONVERSATIONS_MAX, type Note, type NotesData, type Source, SPECIAL_TITLES } from "./note-model.ts";
import { ALIASES_MAX, findNote } from "./note-names.ts";

/** A note as version 1 stored it, when a note held a list of items beside its text. */
type ItemV1 = { text: string; done?: number; until?: string; created: Source; changed?: Source };
export type NoteV1 = Omit<Note, "revision" | "conversations"> & { items?: ItemV1[] };

/**
 * A version 1 note as Markdown: its items become the lines of a list after its text, a ticked one checked and one with
 * a last day saying it. The conversations its items name are the ones that changed it.
 */
export function noteFromV1(old: NoteV1): Note {
	const { items = [], ...rest } = old;
	const lines = items.map(
		(item) =>
			`- ${item.done === undefined ? "" : "[x] "}${item.text}${item.until === undefined ? "" : ` (until ${item.until})`}`,
	);
	const body = [old.body, lines.join("\n")].filter((part) => part !== "").join("\n\n");
	const conversations: number[] = [];
	for (const source of [old.created, ...items.flatMap((item) => [item.created, item.changed]), old.changed]) {
		if (source?.conversation !== undefined) {
			conversations.push(source.conversation);
		}
	}
	return { ...rest, body, revision: 1, conversations: [...new Set(conversations)].slice(-CONVERSATIONS_MAX) };
}

/**
 * A note as version 4 names it: the second special note, Household until then, is Family, and keeps its old name as
 * another of its names, so a conversation that still says Household finds it. Every other note is as it was.
 */
export function noteToV4(note: Note): Note {
	if ((note.special as string | undefined) !== "household") {
		return note;
	}
	return {
		...note,
		special: "family",
		title: note.title === "Household" ? SPECIAL_TITLES.family : note.title,
		aliases: note.aliases.includes("Household") ? note.aliases : [...note.aliases, "Household"],
	};
}

/** Whether `note` is You, the person's own special note before there were people. */
function wasYou(note: Note): boolean {
	return (note.special as string | undefined) === "you";
}

/**
 * One note as version 5 keeps it: a topic note or a project is the owner's, as is what You was. Family is as it was.
 */
export function noteToV5(note: Note): Note {
	if (wasYou(note)) {
		const { special: _, ...rest } = note;
		return { ...rest, owner: config.ownerEmail };
	}
	return note.special === undefined && note.owner === undefined ? { ...note, owner: config.ownerEmail } : note;
}

/**
 * The notes as version 5 keeps them, once there are people: everything made before is the owner's, but Family. You,
 * which held the person's own facts whole in every prompt, becomes a topic note of the owner's, under their name and
 * still answering to You, so a conversation that still says You finds it; an empty one goes. What of it the family may
 * know, the owner moves into Family.
 */
export function notesToV5(data: NotesData): NotesData {
	const name = addressName(config.ownerEmail);
	const notes: Note[] = [];
	for (const note of data.notes) {
		if (!wasYou(note)) {
			notes.push(noteToV5(note));
			continue;
		}
		if (note.body === "") {
			continue;
		}
		const free = (title: string) => findNote(data, title) === undefined;
		const title = [name, `About ${name}`].find(free) ?? `About ${name} (#${note.id})`;
		const aliases = ["You", ...note.aliases.filter((alias) => alias.toLowerCase() !== "you")];
		notes.push({
			...noteToV5(note),
			title,
			aliases: aliases.slice(0, ALIASES_MAX),
			summary: `What was kept about ${name} before Family held everyone's: what the family may know belongs in Family.`,
		});
	}
	return { ...data, notes };
}
