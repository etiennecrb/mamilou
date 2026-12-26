// What changed in a note since a conversation last saw it, for the message or the edit's result that tells the model.

import { cut } from "../../shared/text.ts";
import { nameOf, type PeopleData } from "../people/people.ts";
import { CHECKLIST_LINE, type Note, type Source, type Version } from "./note-model.ts";
import { quote } from "./note-names.ts";

/** What a conversation last read of a note, or wrote to it: the note's revision then, and when. */
export type Seen = { revision: number; at: number };

/**
 * How a note changed since a conversation saw it: who changed it, people by address and other conversations by id,
 * the lines ticked and unticked, by their text, and the lines added and removed. `known` is false when the text it
 * saw is not kept, and only the change is known.
 */
export type NoteChange = {
	id: number;
	title: string;
	people: string[];
	conversations: number[];
	ticked: string[];
	unticked: string[];
	added: string[];
	removed: string[];
	known: boolean;
};

/** The longest pair of texts `lineDiff` compares, in lines multiplied: past it, a change is only said to be one. */
const DIFF_MAX = 250_000;

/** The lines of `after` not in `before`, and those of `before` not in `after`, by their longest common run. */
function lineDiff(
	before: readonly string[],
	after: readonly string[],
): { added: string[]; removed: string[] } | undefined {
	if (before.length * after.length > DIFF_MAX) {
		return undefined;
	}
	const rows = before.length + 1;
	const columns = after.length + 1;
	const common = new Uint16Array(rows * columns);
	for (let i = before.length - 1; i >= 0; i -= 1) {
		for (let j = after.length - 1; j >= 0; j -= 1) {
			common[i * columns + j] =
				before[i] === after[j]
					? (common[(i + 1) * columns + j + 1] ?? 0) + 1
					: Math.max(common[(i + 1) * columns + j] ?? 0, common[i * columns + j + 1] ?? 0);
		}
	}
	const added: string[] = [];
	const removed: string[] = [];
	let i = 0;
	let j = 0;
	while (i < before.length || j < after.length) {
		if (i < before.length && j < after.length && before[i] === after[j]) {
			i += 1;
			j += 1;
		} else if (
			j < after.length &&
			(i === before.length || (common[i * columns + j + 1] ?? 0) >= (common[(i + 1) * columns + j] ?? 0))
		) {
			added.push(after[j] ?? "");
			j += 1;
		} else {
			removed.push(before[i] ?? "");
			i += 1;
		}
	}
	return { added, removed };
}

/** `body` with every box left empty: two texts that differ only by what is ticked are the same once unboxed. */
export function unboxed(body: string): string {
	return body
		.split("\n")
		.map((line) => line.replace(CHECKLIST_LINE, "$1[ ]"))
		.join("\n");
}

/** A checklist line's box and text, or `undefined` for a line that is not one. */
function checklistLine(line: string): { done: boolean; text: string } | undefined {
	const box = CHECKLIST_LINE.exec(line);
	return box === null ? undefined : { done: box[2] !== " ", text: line.slice(box[0].length).trim() };
}

/** Whether `by` is conversation `id`'s own change, which it knows of. */
const ownChange = (by: Source, id: number) => by.by === "chat" && by.conversation === id;

/**
 * How `note` changed since conversation `id` saw it (`seen`), from its `versions`, or `undefined` when it did not, or
 * only by that conversation. A writer that began changing the note after `seen` left a version of it as it was before,
 * at the revision seen: the lines between that text and the note's now say what changed, a line whose box flipped as
 * ticked or unticked. Without that version, only who changed it is known.
 */
export function changeSince(note: Note, versions: readonly Version[], seen: Seen, id: number): NoteChange | undefined {
	const changed = seen.revision >= 0 ? note.revision > seen.revision : note.changed.at > seen.at;
	if (!changed || ownChange(note.changed, id)) {
		return undefined;
	}
	const writers = [...versions.filter((version) => version.by.at > seen.at).map((version) => version.by), note.changed];
	const others = writers.filter((by) => !ownChange(by, id));
	const change: NoteChange = {
		id: note.id,
		title: note.title,
		people: [...new Set(others.flatMap((by) => (by.by === "page" && by.person !== undefined ? [by.person] : [])))],
		conversations: [
			...new Set(others.flatMap((by) => (by.by === "chat" && by.conversation !== undefined ? [by.conversation] : []))),
		],
		ticked: [],
		unticked: [],
		added: [],
		removed: [],
		known: false,
	};
	const before = seen.revision < 0 ? undefined : versions.find((version) => version.note.revision === seen.revision);
	const diff = before === undefined ? undefined : lineDiff(before.note.body.split("\n"), note.body.split("\n"));
	if (diff === undefined) {
		return change;
	}
	const added = [...diff.added];
	for (const line of diff.removed) {
		const was = checklistLine(line);
		const flipped =
			was === undefined
				? -1
				: added.findIndex((other) => {
						const now = checklistLine(other);
						return now !== undefined && now.text === was.text && now.done !== was.done;
					});
		if (was !== undefined && flipped !== -1) {
			added.splice(flipped, 1);
			(was.done ? change.unticked : change.ticked).push(was.text);
		} else if (line.trim() !== "") {
			change.removed.push(line.trim());
		}
	}
	change.added = added.filter((line) => line.trim() !== "").map((line) => line.trim());
	change.known = true;
	return change;
}

/** How many lines of a note's change `changeText` quotes, and how much of each. */
const CHANGE_LINES_SHOWN = 8;
const CHANGE_LINE_MAX = 80;

/**
 * A note's change as the model reads it: who changed it, and the lines ticked, unticked, added and removed, a few of
 * them quoted; or, its text then not kept, only that it changed.
 */
export function changeText(change: NoteChange, people: PeopleData | undefined): string {
	const who = [
		...change.people.map((email) => `by ${nameOf(people, email)}`),
		...change.conversations.map((id) => `in conversation /c/${id}`),
	];
	const head = `- ${change.title} (#${change.id}), changed${who.length === 0 ? "" : ` ${who.join(" and ")}`}`;
	if (!change.known) {
		return `${head}.`;
	}
	let room = CHANGE_LINES_SHOWN;
	const quoted = (lines: readonly string[]) => {
		const shown = lines.slice(0, Math.max(room, 0));
		room -= shown.length;
		return shown.map((line) => quote(cut(line, CHANGE_LINE_MAX)));
	};
	const parts: string[] = [];
	for (const [verb, lines] of [
		["ticked", change.ticked],
		["unticked", change.unticked],
		["added", change.added],
		["removed", change.removed],
	] as const) {
		const shown = quoted(lines);
		if (shown.length > 0) {
			parts.push(`${verb} ${shown.join(", ")}`);
		}
	}
	const total = change.ticked.length + change.unticked.length + change.added.length + change.removed.length;
	if (total > CHANGE_LINES_SHOWN) {
		parts.push(`and ${total - CHANGE_LINES_SHOWN} more lines`);
	}
	return parts.length === 0 ? `${head}.` : `${head}: ${parts.join("; ")}.`;
}

/** The notes that changed, a line each, as a message's <context> block tells them, or the result of an edit of one. */
export function changesText(changes: readonly NoteChange[], people: PeopleData | undefined): string[] {
	if (changes.length === 0) {
		return [];
	}
	return [
		"Notes changed since you last read them; open one again before relying on what you read of it then:",
		...changes.map((change) => changeText(change, people)),
	];
}
