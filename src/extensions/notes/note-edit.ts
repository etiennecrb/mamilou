// One edit of the notes, as a tool call or a form on the page asks for it: checked and applied to the notes as they
// are, outside any commit. `editNotes` (`notes.ts`) stores the result.

import { plain } from "../../shared/stored.ts";
import { cut, markOf, quote, visible } from "../../shared/text.ts";
import { unboxed } from "./note-changes.ts";
import {
	CHECKLIST_LINE,
	CONVERSATIONS_MAX,
	NOTE_BODY_MAX,
	type Note,
	type NoteState,
	type NotesData,
	notePath,
	type Source,
	SPECIAL_LIMITS,
	TRASH_DAYS,
} from "./note-model.ts";
import {
	ALIASES_MAX,
	aliasesOf,
	answersTo,
	indexed,
	NoteError,
	nameTaken,
	noteOf,
	summaryOf,
	takenBy,
	titleOf,
} from "./note-names.ts";
import { type Audience, FAMILY, ownerFor } from "./note-readers.ts";

/** Topic notes the index lists at most: past it, another waits for one to be archived or merged. */
const INDEX_MAX = 60;

/** How many of the lines a rewrite dropped its report quotes, and how much of each. */
const DROPPED_SHOWN = 5;
const DROPPED_LINE_MAX = 80;

/** How many times `part` occurs in `text`. */
function occurrences(text: string, part: string): number {
	let count = 0;
	for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + part.length)) {
		count += 1;
	}
	return count;
}

function roomInIndex(data: NotesData) {
	if (indexed(data).length >= INDEX_MAX) {
		throw new NoteError(`The index already lists ${INDEX_MAX} notes: archive or merge some first.`, "noteIndexFull", {
			max: INDEX_MAX,
		});
	}
}

/** The lines of `before` that `after` no longer holds, as a rewrite's report quotes them. */
function droppedLines(before: string, after: string): string[] {
	const kept = new Set(after.split("\n").map((line) => line.trim()));
	return before
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "" && !kept.has(line));
}

/**
 * A change to one line of a note, from the page: the line it drew at `line`, counted from 0, reading `text`, where a
 * box is ticked (`check`). Only the page sends these, so the note_edit tool has none.
 */
type LineEdit = { op: "check"; line: number; text: string; done: boolean };

/**
 * Where the line the page drew at `line`, reading `text`, is now: still there, or, when lines moved since, the one line
 * that reads `text`. Not found, or found twice elsewhere, is a NoteError: the page shows the note as it is now.
 */
function lineAt(lines: readonly string[], line: number, text: string, title: string): number {
	if (lines[line] === text) {
		return line;
	}
	const found = lines.flatMap((candidate, index) => (candidate === text ? [index] : []));
	if (found.length !== 1 || found[0] === undefined) {
		throw new NoteError(`${title} changed meanwhile: that line is no longer where it was.`, "noteLineGone");
	}
	return found[0];
}

/** What one edit asks: the tool's arguments, or what a form on the Notes page sends. */
export type NoteEdit = {
	note: string;
	create?: boolean;
	title?: string;
	summary?: string;
	aliases?: string[];
	/** The whole text at once, written from `revision`. */
	text?: string;
	revision?: number;
	/** With `text`, from a form: the mark of the text it was opened on (`markOf`), which the note may still hold. */
	textWas?: string;
	append?: string;
	replace?: { old: string; new: string }[];
	lines?: LineEdit[];
	mergeInto?: string;
	state?: NoteState;
	/** Make the note a project's, or no longer one: only the person does, from the project's page (`by.by` is "page"). */
	project?: boolean;
	/** Give the note to the family: only its owner does, on its page or its chip, and it stays the family's. */
	family?: true;
};

export type EditResult = {
	data: NotesData;
	/** The note edited, as it is now. */
	note: Note;
	/** What was done, for the model. */
	report: string;
	/** The notes that changed, which existed before: each gets a version. */
	changed: number[];
};

/** Whether an edit asks for more than a change of state. */
function changesMore({ title, summary, aliases, text, append, replace, lines, mergeInto, project, family }: NoteEdit) {
	return (
		[title, summary, aliases, text, append, mergeInto, project, family].some((value) => value !== undefined) ||
		(replace?.length ?? 0) > 0 ||
		(lines?.length ?? 0) > 0
	);
}

/** `note` once `by` changed it: its next revision, and `by`'s conversation last among those that changed it. */
export function touched(note: Note, by: Source): Note {
	const conversations =
		by.conversation === undefined
			? note.conversations
			: [...note.conversations.filter((id) => id !== by.conversation), by.conversation].slice(-CONVERSATIONS_MAX);
	return { ...note, revision: note.revision + 1, conversations, changed: by };
}

/**
 * An edit under way: each step below makes one part of what `edit` asks and says what it did, and throws a NoteError
 * saying why when that part cannot be made.
 */
type Draft = {
	edit: NoteEdit;
	by: Source;
	/** The notes, with a note merged into as the merge leaves it. */
	data: NotesData;
	/** The note edited, a copy the steps change in place, stored in `data` once they are all made. */
	note: Note;
	/** The note as it was before the edit: its title stays another name for it. */
	was: Note;
	said: string[];
	/** The notes stored in `data` that were there before. */
	changed: Set<number>;
};

/** Store `note` in the draft's notes: in its place, or at the end for a new one. */
function put({ data, changed }: Draft, note: Note) {
	const index = data.notes.findIndex((candidate) => candidate.id === note.id);
	if (index === -1) {
		data.notes.push(note);
	} else {
		data.notes[index] = note;
		changed.add(note.id);
	}
}

/** Refuse for the special note what only a topic note takes; `why` ends the sentence its title starts. */
function topicOnly(note: Note, why: string) {
	if (note.special !== undefined) {
		throw new NoteError(`${note.title} ${why}`);
	}
}

/** The note `edit` starts, `owner`'s or the family's, with the next id of `data`. */
function startedNote(data: NotesData, edit: NoteEdit, by: Source, owner: string | undefined): Note {
	const title = titleOf(edit.note);
	const other = nameTaken(data, title);
	if (other !== undefined) {
		throw new NoteError(
			`${title} already names ${other.title} (#${other.id}): edit that note instead.`,
			...takenBy(title, other),
		);
	}
	const summary = summaryOf(edit.summary ?? "");
	if (summary === "") {
		throw new NoteError(
			"Give the new note a summary: its line in the index, saying what it holds and when it helps.",
			"summaryMissing",
		);
	}
	roomInIndex(data);
	const id = data.next;
	data.next += 1;
	return {
		id,
		...(owner === undefined ? {} : { owner }),
		title,
		summary,
		aliases: [],
		body: "",
		revision: 0,
		conversations: [],
		state: "active",
		created: by,
		changed: by,
	};
}

function draftOf(notes: NotesData, edit: NoteEdit, by: Source, audience: Audience): Draft {
	const data: NotesData = { ...notes, notes: [...notes.notes] };
	const changed = new Set<number>();
	if (edit.create !== true) {
		const note = plain(noteOf(data, edit.note));
		return { edit, by, data, note, was: { ...note }, said: [], changed };
	}
	const owner = ownerFor(audience);
	const note = startedNote(data, edit, by, owner);
	const readers =
		owner === undefined ? "the family's: everyone in it reads it." : "which only this person's conversations read.";
	const said = [`Created ${note.title} (#${note.id}), ${readers}`];
	return { edit, by, data, note, was: { ...note }, said, changed };
}

function changeState({ edit, by, data, note, said }: Draft) {
	const { state } = edit;
	if (state === undefined || state === note.state) {
		return;
	}
	topicOnly(note, "is always active: it can be neither archived nor moved to the trash.");
	// The project goes first, from its page, where the person keeps its note or moves it to the trash with it. Only
	// they archive a project, or bring it back, there too, with an edit that names the project (`project: true`):
	// its note's state is the project's.
	if (note.project === true && state === "trashed") {
		throw new NoteError(
			`${note.title} is a project's note: it stays while the project does. Only the person deletes the project, on its page.`,
			"noteIsProject",
		);
	}
	if (note.project === true && (by.by !== "page" || edit.project !== true)) {
		throw new NoteError(
			`${note.title} is a project's note: only the person archives the project, or brings it back, on its page.`,
			"noteIsProject",
		);
	}
	if (state === "active") {
		roomInIndex(data);
	}
	delete note.trashed;
	delete note.mergedInto;
	note.state = state;
	if (state === "trashed") {
		note.trashed = by.at;
		said.push(`Moved ${note.title} to the trash, where the person can restore it for ${TRASH_DAYS} days.`);
	} else {
		said.push(state === "archived" ? `Archived ${note.title}.` : `${note.title} is active again.`);
	}
}

function changeTitle({ edit, data, note, was, said }: Draft) {
	if (edit.title === undefined) {
		return;
	}
	topicOnly(note, "cannot be renamed.");
	const title = titleOf(edit.title);
	if (title === was.title) {
		return;
	}
	const other = nameTaken(data, title, was);
	if (other !== undefined) {
		throw new NoteError(`${title} already names ${other.title} (#${other.id}).`, ...takenBy(title, other));
	}
	note.title = title;
	note.aliases = aliasesOf(data, [...note.aliases, was.title], title, was);
	said.push(`Renamed ${was.title} to ${title}, which stays another name for it.`);
}

/** The summary of a note that was there; a new one starts with its own. */
function changeSummary({ edit, note, said }: Draft) {
	if (edit.summary === undefined || edit.create === true) {
		return;
	}
	topicOnly(note, "has no summary: the prompt holds it whole.");
	const summary = summaryOf(edit.summary);
	if (summary === "") {
		throw new NoteError("A note's summary cannot be empty.", "summaryMissing");
	}
	if (summary !== note.summary) {
		note.summary = summary;
		// A summary written again is the writer's own: nothing of theirs was improved.
		delete note.summaryYours;
		said.push("Changed its summary.");
	}
}

function changeProject({ edit, by, note, said }: Draft) {
	if (edit.project === undefined || edit.project === (note.project === true)) {
		return;
	}
	if (by.by !== "page") {
		throw new NoteError("Only the person makes a project, or deletes one, on its page.");
	}
	topicOnly(note, "cannot be a project.");
	if (edit.project) {
		note.project = true;
		said.push(`${note.title} is a project.`);
	} else {
		delete note.project;
		delete note.summaryYours;
		said.push(`${note.title} is no longer a project.`);
	}
}

function giveToFamily({ edit, by, note, said }: Draft) {
	if (edit.family !== true || note.owner === undefined) {
		return;
	}
	if (by.by !== "page" || by.person !== note.owner) {
		throw new NoteError(
			`Only the person whose note ${note.title} is gives it to the family, on its page or from its chip under the answer that started it.`,
		);
	}
	delete note.owner;
	said.push(`${note.title} is the family's now: everyone in it reads it.`);
}

/** The note's other names, its old title among them when the same edit renames it. */
function changeAliases({ edit, data, note, was, said }: Draft) {
	if (edit.aliases === undefined) {
		return;
	}
	topicOnly(note, "has no other names.");
	note.aliases = aliasesOf(data, [...edit.aliases, was.title], note.title, was);
	said.push(note.aliases.length === 0 ? "It has no other names now." : `Its other names: ${note.aliases.join(", ")}.`);
}

/** The whole text at once, written from the revision it names, or from a text the note still holds (`textWas`). */
function rewriteText({ edit, note, said }: Draft) {
	if (edit.text === undefined) {
		return;
	}
	if (edit.create !== true && edit.revision === undefined) {
		throw new NoteError(
			`A whole new text names the revision it was written from: open ${note.title} and give its revision.`,
		);
	}
	if (edit.create !== true && edit.revision !== note.revision && edit.textWas !== markOf(note.body)) {
		throw new NoteError(
			`${note.title} changed since revision ${edit.revision}: it is at revision ${note.revision}. Open it again and redo your change on what it holds now.`,
			"noteRewritten",
		);
	}
	// note_open's heading lines describe the note and are not in it: a rewrite that starts with them would keep them as
	// its text, as one did.
	if (/^#[^\n]*\(#\d+\)\s*\n+Page: \/notes\/\d+/.test(edit.text.trim())) {
		throw new NoteError(
			"Give the note's text alone, without the title, page, revision and summary lines note_open shows above it.",
		);
	}
	const text = visible(edit.text).trim();
	if (text === note.body) {
		return;
	}
	const dropped = droppedLines(note.body, text);
	const quoted = dropped.slice(0, DROPPED_SHOWN).map((line) => quote(cut(line, DROPPED_LINE_MAX)));
	note.body = text;
	said.push(
		dropped.length === 0
			? "Rewrote its text, dropping no line."
			: `Rewrote its text, dropping ${dropped.length} line(s): ${quoted.join(", ")}${dropped.length > DROPPED_SHOWN ? ", …" : ""}.`,
	);
}

function replaceText({ edit, note, said }: Draft) {
	for (const change of edit.replace ?? []) {
		const old = change.old;
		if (old === "") {
			throw new NoteError("A replacement names the text it replaces; add text with append.");
		}
		const count = occurrences(note.body, old);
		if (count === 0) {
			throw new NoteError(
				`The text of ${note.title} does not contain ${quote(old)}: open the note to see it as it is now.`,
			);
		}
		if (count > 1) {
			throw new NoteError(
				`The text of ${note.title} contains ${quote(old)} ${count} times: give more of what surrounds it.`,
			);
		}
		const replacement = visible(change.new);
		note.body = note.body.replace(old, () => replacement).trim();
		said.push("Changed its text.");
	}
}

function tickLines({ edit, note, said }: Draft) {
	for (const change of edit.lines ?? []) {
		const lines = note.body.split("\n");
		const at = lineAt(lines, change.line, change.text, note.title);
		const line = lines[at] ?? "";
		const box = CHECKLIST_LINE.exec(line);
		if (box === null) {
			throw new NoteError(`That line of ${note.title} has no box to tick.`, "noteLineGone");
		}
		if ((box[2] !== " ") !== change.done) {
			lines[at] = `${box[1]}[${change.done ? "x" : " "}]${line.slice(box[0].length)}`;
			note.body = lines.join("\n");
			said.push(change.done ? "Ticked a line." : "Unticked a line.");
		}
	}
}

function appendText({ edit, note, said }: Draft) {
	const text = visible(edit.append ?? "").trim();
	if (text !== "") {
		note.body = note.body === "" ? text : `${note.body}\n\n${text}`;
		said.push("Added to its text.");
	}
}

/** Refuse a text over what the note may hold; it was `before` characters long. */
function checkLength({ special, title, body }: Note, before: number) {
	if (body.length > NOTE_BODY_MAX) {
		throw new NoteError(
			`${title} would hold ${body.length} characters, over a note's ${NOTE_BODY_MAX}: it holds ${before} now. Split it, or move part of it to another note.`,
			"noteLong",
			{ count: body.length, max: NOTE_BODY_MAX },
		);
	}
	if (special !== undefined && body.length > SPECIAL_LIMITS[special]) {
		throw new NoteError(
			`${title} would hold ${body.length} characters, over its ${SPECIAL_LIMITS[special]}. Rewrite it shorter with text and its revision, merging or dropping lines, or keep in a topic's note what only matters there.`,
			"noteLong",
			{ count: body.length, max: SPECIAL_LIMITS[special] },
		);
	}
}

/** Refuse to merge `note` into `target`, for what either is. */
function checkMerge(note: Note, target: Note) {
	if (target.id === note.id) {
		throw new NoteError("A note cannot be merged into itself.");
	}
	if (target.special !== undefined) {
		throw new NoteError(
			`Nothing is merged into ${target.title}: add what belongs there with append, then archive this note.`,
		);
	}
	if (target.state === "trashed") {
		throw new NoteError(`${target.title} is in the trash: restore it before merging into it.`);
	}
	if (target.state === "archived") {
		throw new NoteError(`${target.title} is archived: make it active again before merging into it.`);
	}
	if (note.project === true || target.project === true) {
		throw new NoteError(
			"A project is never merged: its conversations and files belong to it. Add what belongs there with append, then archive the other note.",
		);
	}
	// What one person keeps never goes where the family reads it, or the other way round, by a merge.
	if (note.owner !== target.owner) {
		throw new NoteError(
			`${note.title} and ${target.title} are not read by the same people: move with append only what belongs in ${target.title}.`,
		);
	}
}

/**
 * The other names of `target` once `note` is merged into it: its own and all of the note's, which answer for it from
 * then on. Every name must come along, or one would find the empty archived note instead.
 */
function mergedNames(note: Note, target: Note): string[] {
	const names: string[] = [];
	for (const name of [...target.aliases, note.title, ...note.aliases]) {
		if (!answersTo({ title: target.title, aliases: names }, name)) {
			names.push(name);
		}
	}
	if (names.length > ALIASES_MAX) {
		throw new NoteError(
			`${target.title} cannot take the names of ${note.title}: it would have more than ${ALIASES_MAX} other names. Give either fewer aliases first.`,
		);
	}
	return names;
}

/** Move the note's text and names to another, and archive it: it keeps its title, for the page. */
function mergeNote(draft: Draft) {
	const { edit, by, data, note, said } = draft;
	if (edit.mergeInto === undefined) {
		return;
	}
	topicOnly(note, "cannot be merged into another note.");
	const target = plain(noteOf(data, edit.mergeInto));
	checkMerge(note, target);
	if (note.body !== "") {
		target.body = target.body === "" ? note.body : `${target.body}\n\n## ${note.title}\n\n${note.body}`;
	}
	if (target.body.length > NOTE_BODY_MAX) {
		throw new NoteError(`${target.title} cannot take all of ${note.title}: it would be over a note's size.`);
	}
	target.aliases = mergedNames(note, target);
	put(draft, touched(target, by));
	note.body = "";
	note.aliases = [];
	note.state = "archived";
	note.mergedInto = target.id;
	said.push(`Merged it into ${target.title} (#${target.id}), and archived it.`);
}

/**
 * A summary left as it was while the text changed went on announcing what a note no longer held: the model is told what
 * it says. Not for boxes ticked or unticked alone, which leave what the note holds as it was, nor ever to the person:
 * the page shows the summary beside the text.
 */
function remindOfSummary({ edit, by, note, was, said }: Draft) {
	if (
		by.by === "chat" &&
		edit.create !== true &&
		note.special === undefined &&
		edit.mergeInto === undefined &&
		edit.summary === undefined &&
		unboxed(note.body) !== unboxed(was.body) &&
		note.summary !== ""
	) {
		said.push(
			`Its summary still says ${quote(note.summary)}: change it with summary only if that no longer says what the note holds.`,
		);
	}
}

/** What an edit that did `said` to `note` says of it, for the model. */
function reportOf(note: Note, said: readonly string[], conversation: number | undefined): string {
	const did = said.length === 0 ? "Nothing to change." : said.join(" ");
	const sentences = [`${note.title} (#${note.id}, page ${notePath(note.id)}, revision ${note.revision}): ${did}`];
	if (note.special !== undefined) {
		sentences.push(`It holds ${note.body.length} of its ${SPECIAL_LIMITS[note.special]} characters.`);
	}
	if (conversation !== undefined) {
		sentences.push(`This conversation's page: /c/${conversation}.`);
	}
	return sentences.join(" ");
}

/**
 * `notes` after `edit`, made by `by` for `audience`: `notes` holds the notes `audience` sees (`notesFor`), and a note
 * it starts is its person's, or the family's. Everything it asks applies, or nothing does: the first part that cannot
 * be made throws a NoteError saying why. The notes it does not change keep their identity, so the caller writes only
 * the others.
 */
export function applyEdit(notes: NotesData, edit: NoteEdit, by: Source, audience: Audience = FAMILY): EditResult {
	const draft = draftOf(notes, edit, by, audience);
	const { was } = draft;
	let { note } = draft;

	// A note leaves the trash before anything else changes in it; it goes there, or to the archive, last.
	const leaving = note.state === "trashed";
	if (leaving) {
		changeState(draft);
	}
	if (note.state === "trashed" && changesMore(edit)) {
		throw new NoteError(`${note.title} is in the trash: restore it first, with state "active".`, "noteInTrash");
	}
	changeTitle(draft);
	changeSummary(draft);
	changeProject(draft);
	giveToFamily(draft);
	changeAliases(draft);
	rewriteText(draft);
	replaceText(draft);
	tickLines(draft);
	appendText(draft);
	checkLength(note, was.body.length);
	mergeNote(draft);
	// Merged, it stays archived, since it holds nothing any more, unless it goes to the trash.
	if (!leaving && !(edit.mergeInto !== undefined && edit.state === "active")) {
		changeState(draft);
	}
	remindOfSummary(draft);

	// Text already there changes nothing.
	if (edit.create === true || JSON.stringify(note) !== JSON.stringify(was)) {
		note = touched(note, by);
		put(draft, note);
	}
	const { data, said, changed } = draft;
	return { data, note, report: reportOf(note, said, by.conversation), changed: [...changed] };
}
