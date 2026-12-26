// What a note is, without where it is stored: its shape, its limits and the names its tools and pages go by. It
// imports nothing, so the interface reads it without reaching the storage (`notes.ts`) or the configuration.

export const NOTE_OPEN_TOOL = "note_open";

export const NOTE_EDIT_TOOL = "note_edit";

export const NOTE_SEARCH_TOOL = "note_search";

/** The search of what people wrote in past conversations (`conversation-search.ts`), which notes stand beside. */
export const CONVERSATION_SEARCH_TOOL = "conversation_search";

/** The note every prompt holds whole. It is never renamed, archived or merged. */
const SPECIAL_NOTES = ["family"] as const;

export type SpecialNote = (typeof SPECIAL_NOTES)[number];

/** Its name as the model reads and writes it; the page shows its own copy (`i18n.ts`). */
export const SPECIAL_TITLES: Record<SpecialNote, string> = { family: "Family" };

/**
 * How many characters of text it holds at most: past it, an edit fails until the text is shortened. Room for what each
 * person's You held before, beside the home.
 */
export const SPECIAL_LIMITS: Record<SpecialNote, number> = { family: 6_000 };

/**
 * Who wrote something, and when: a conversation, or a person (`person`, their address) on the Notes page. A deleted
 * conversation is no longer named. A conversation's edit names the answer it was made in (`turn`, its run and the
 * latest message it answers), whose edits make one version.
 */
export type Source = { by: "chat" | "page"; at: number; conversation?: number; person?: string; turn?: string };

/** `source` without the conversation it names, nor the answer in it: who and when stay. */
export function unnamed(source: Source): Source {
	const { conversation: _, turn: __, ...rest } = source;
	return rest;
}

/** `source`, no longer naming its conversation when it is one of `ids`. */
export function forgetSource(source: Source, ids: ReadonlySet<number>): Source {
	return source.conversation !== undefined && ids.has(source.conversation) ? unnamed(source) : source;
}

export const NOTE_STATES = ["active", "archived", "trashed"] as const;

export type NoteState = (typeof NOTE_STATES)[number];

export type Note = {
	/** Never given twice. */
	id: number;
	special?: SpecialNote;
	/** Whose it is, by address: absent for the family's. */
	owner?: string;
	title: string;
	/** The note's line in the prompt's index: what it holds and when it is useful. */
	summary: string;
	/**
	 * The summary the person wrote on the page, when Mamilou improved it into `summary`, which says it was improved
	 * once. Only a project's summary is improved.
	 */
	summaryYours?: string;
	/**
	 * The note of a project, the layer above it with its own page: conversations belong to the project
	 * (`conversations.access`), this note is in their prompt, and with a sandbox its library holds their files. Only the
	 * person makes a project, which starts its note, and deletes it, which keeps the note or moves it to the trash.
	 */
	project?: true;
	/** Other names it answers to, an old title among them. */
	aliases: string[];
	/** Markdown. */
	body: string;
	/** Counts its changes: a whole new text names the revision it was written from, and is refused on another. */
	revision: number;
	/** The conversations that changed it, the most recent last, for what deleting one of them leaves behind. */
	conversations: number[];
	state: NoteState;
	/** When it went to the trash, which empties itself TRASH_DAYS later. */
	trashed?: number;
	/** The note it was merged into, which holds its text now. */
	mergedInto?: number;
	created: Source;
	changed: Source;
};

export type NotesData = {
	/** The next id for a note. */
	next: number;
	notes: Note[];
	/** Counts the changes that erase something; each is stored whole (`checkpointWhen`). */
	erasures: number;
};

/** A note as it was before `by` changed it. */
export type Version = { by: Source; note: Note };

export const NOTE_TITLE_MAX = 80;

export const NOTE_SUMMARY_MAX = 200;

/** The versions of notes, by note id. */
export type NoteVersions = ReadonlyMap<number, readonly Version[]>;

export const NOTE_BODY_MAX = 20_000;

export const TRASH_DAYS = 30;

/** How many of the conversations that changed a note it names. */
export const CONVERSATIONS_MAX = 30;

const NOBODY: Source = { by: "page", at: 0 };

function specialNote(id: number, special: SpecialNote): Note {
	return {
		id,
		special,
		title: SPECIAL_TITLES[special],
		summary: "",
		aliases: [],
		body: "",
		revision: 1,
		conversations: [],
		state: "active",
		created: NOBODY,
		changed: NOBODY,
	};
}

/** A new database's notes: Family alone. Its id is the one it had beside You, which was 1. */
export function initialNotes(): NotesData {
	return { next: 3, notes: [specialNote(2, "family")], erasures: 0 };
}

/** A checklist line's start: its indent, list marker and box, `- [ ] `, ticked as `- [x] `. */
export const CHECKLIST_LINE = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\](?=\s|$)/;

/**
 * Whether `line` of a note is one whose box the page ticks: a list item that starts with it, at any depth, but not one
 * in a quote or after another list's marker on its line.
 */
export function isChecklistLine(line: string): boolean {
	return CHECKLIST_LINE.test(line);
}

/** Where the Notes page shows note `id`: the link the model gives the person, which opens in the app itself. */
export function notePath(id: number): string {
	return `/notes/${id}`;
}

/**
 * The revisions around one `note_edit` call: the note's before it, absent for a note the call created, and after it.
 * Only a call that changed one note's text, names or summary has them: an archive, a trash or a merge is not undone.
 */
export type EditRevisions = { before?: number; after: number };

/**
 * What a note tool's result carries for the interface: the note it read or changed, and for an edit that can be undone
 * from its chip under the answer, its revisions. A result stored before there were any has none.
 */
export type NoteDetails = { note: { id: number; title: string }; revision?: EditRevisions };

/** A `note_edit` result's revisions as the page reads them, or `undefined` when it has none. */
export function editRevisionsOf(details: unknown): EditRevisions | undefined {
	const revision = (details as Partial<NoteDetails> | undefined)?.revision;
	if (typeof revision?.after !== "number") {
		return undefined;
	}
	return typeof revision.before === "number"
		? { before: revision.before, after: revision.after }
		: { after: revision.after };
}

/** Where an answer's edits of a note stand, which its chip says and acts on (`editState`). */
export type EditState = "saved" | "undone" | "changed";

/**
 * Whether `note`, which an answer started at revision `started`, is the family's now though it started as someone's
 * own: it was given to the family since, and undoing its start would take it from everyone. `versions` are those kept,
 * or those the reader sees; without the version it started as, a note of the family's counts as given, as it may be.
 */
export function givenSince(note: Note, versions: readonly Version[], started: number): boolean {
	if (note.owner !== undefined || note.revision === started) {
		return false;
	}
	const first = versions.find((version) => version.note.revision === started)?.note;
	return first === undefined || first.owner !== undefined;
}

/** What a note says, as text to compare, without its names and with them. */
const wordsOf = ({ summary, body }: Note) => JSON.stringify([summary, body]);
const wordsAndNamesOf = ({ title, aliases, summary, body }: Note) => JSON.stringify([title, aliases, summary, body]);

/**
 * Where an answer's edits of a note stand now, from the note as the reader sees it and its versions, which its chip
 * says and acts on: `saved` while the note holds what they made, `undone` while it holds what was there before (a note
 * they created is in the trash), `changed` once anything else changed it since. `undefined` when it cannot be undone
 * or done again: the note is not the reader's, a note that was there before is in the trash, the version to put
 * back is no longer kept, or a note the answer started was given to the family since (`givenSince`). Nothing is
 * stored: the state is read from what the note holds, its text and summary, and its names with them only for edits
 * that changed nothing else, since a version put back can leave out a name another note took meanwhile.
 */
export function editState(
	note: Note | undefined,
	versions: readonly Version[],
	edit: EditRevisions,
): EditState | undefined {
	if (note === undefined) {
		return undefined;
	}
	const at = (revision: number) =>
		note.revision === revision ? note : versions.find((version) => version.note.revision === revision)?.note;
	const after = at(edit.after);
	if (edit.before === undefined) {
		if (note.state === "trashed") {
			return "undone";
		}
		if (givenSince(note, versions, edit.after)) {
			return undefined;
		}
		return after !== undefined && wordsOf(note) === wordsOf(after) ? "saved" : "changed";
	}
	const before = at(edit.before);
	if (note.state === "trashed" || before === undefined) {
		return undefined;
	}
	// Edits that changed its names alone are told by them.
	const held = after !== undefined && wordsOf(after) === wordsOf(before) ? wordsAndNamesOf : wordsOf;
	if (after !== undefined && held(note) === held(after)) {
		return "saved";
	}
	if (held(note) === held(before)) {
		return after === undefined ? undefined : "undone";
	}
	return "changed";
}
