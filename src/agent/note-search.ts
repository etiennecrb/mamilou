// The search of the notes' text, as with grep, for `note_search`.

import { arr, bool, int, obj, opt, type Static, str, unsafe } from "@earendil-works/pi-schema";
import type { RE2JS } from "re2js";
import {
	capped,
	LINE_CUT,
	matchStart,
	PATTERN_MAX,
	type ResultLine,
	SEARCH_CONTEXT_MAX,
	SEARCH_LINE_MAX,
	searchPattern,
	shownLine,
} from "./grep.ts";
import { NOTE_STATES, type Note, type NoteState, type NotesData } from "./note-model.ts";
import { NoteError, noteOf, quote } from "./note-names.ts";

/**
 * How long a search may run, on the Harness's clock, checked between lines: one line alone can take a few hundred
 * milliseconds, and a full notebook on a slow or busy machine a good deal less than this.
 */
const SEARCH_MS = 1_000;
const SEARCH_LIMIT = 50;
const SEARCH_LIMIT_MAX = 200;

const SEARCH_FIELDS = ["text", "title", "summary", "aliases"] as const;
const SEARCH_OUTPUTS = ["lines", "notes", "count"] as const;

type SearchField = (typeof SEARCH_FIELDS)[number];

/** What `note_search` takes: a pattern, where to look, and what to show of what matches. */
export const NOTE_SEARCH_PARAMETERS = obj({
	pattern: str({
		description: `What to find: a regular expression, or plain text with fixed. At most ${PATTERN_MAX} characters.`,
	}),
	fixed: opt(bool({ description: "Match the pattern as plain text, its dots and brackets included." })),
	caseSensitive: opt(bool({ description: "Tell capitals apart, which the search ignores otherwise." })),
	in: opt(
		arr(unsafe<SearchField>({ type: "string", enum: [...SEARCH_FIELDS] }), {
			description:
				"Where to search: the notes' text alone unless you say; their titles, summaries and other names too.",
		}),
	),
	notes: opt(
		arr(str(), {
			description:
				"Only these notes, each by its title, another of its names, or its #number, as note_open takes them: in any state, unless states is given.",
		}),
	),
	states: opt(
		arr(unsafe<NoteState>({ type: "string", enum: [...NOTE_STATES] }), {
			description:
				"Which notes: the active ones unless you say; archived ones, or those in the trash, when asked about.",
		}),
	),
	before: opt(int({ minimum: 0, maximum: SEARCH_CONTEXT_MAX, description: "Lines shown before each match." })),
	after: opt(int({ minimum: 0, maximum: SEARCH_CONTEXT_MAX, description: "Lines shown after each match." })),
	context: opt(
		int({ minimum: 0, maximum: SEARCH_CONTEXT_MAX, description: "Lines shown before and after each match." }),
	),
	output: opt(
		unsafe<(typeof SEARCH_OUTPUTS)[number]>({
			type: "string",
			enum: [...SEARCH_OUTPUTS],
			description:
				"lines, the matching lines (the default); notes, only the notes that match; count, how many lines in each.",
		}),
	),
	limit: opt(
		int({
			minimum: 1,
			maximum: SEARCH_LIMIT_MAX,
			description: `How many matching lines to show, ${SEARCH_LIMIT} unless you say; the result says how many it left out.`,
		}),
	),
});

type SearchArgs = Static<typeof NOTE_SEARCH_PARAMETERS>;

/** What matched in one note: its labelled fields, then the lines of its text, counted from 0. */
type NoteMatch = { note: Note; fields: string[]; lines: number[] };

/** A note as a search names it: its title and number, and whether it is archived or in the trash. */
function searchedNote(note: Note): string {
	const where = { active: "", archived: ", archived", trashed: ", in the trash" }[note.state];
	return `${note.title} (#${note.id}${where})`;
}

/** `list`, or `undefined` for one left out or empty, which asks for nothing in particular. */
const given = <T>(list: readonly T[] | undefined) => (list === undefined || list.length === 0 ? undefined : list);

/**
 * The notes a search looks in: the active ones unless `states` says, but those it names in any state, since naming one
 * asks for it.
 */
function searchedNotes(data: NotesData, args: SearchArgs): readonly Note[] {
	const named = given(args.notes)?.map((ref) => noteOf(data, ref));
	const states = given(args.states);
	const notes = named === undefined ? data.notes : [...new Set(named)];
	if (states !== undefined) {
		return notes.filter((note) => states.includes(note.state));
	}
	return named === undefined ? notes.filter((note) => note.state === "active") : notes;
}

/** What of `note` matches `pattern` among the `fields` searched; `inTime` stops a search that takes too long. */
function matchOf(note: Note, fields: ReadonlySet<SearchField>, pattern: RE2JS, inTime: () => void): NoteMatch {
	const labelled: [field: SearchField, label: string, values: readonly string[]][] = [
		["title", "title", [note.title]],
		["summary", "summary", [note.summary]],
		["aliases", "also called", note.aliases],
	];
	const matching = labelled.flatMap(([field, label, values]) =>
		fields.has(field)
			? values.filter((value) => value !== "" && pattern.test(value)).map((value) => `${label}: ${value}`)
			: [],
	);
	const lines: number[] = [];
	for (const [index, line] of (fields.has("text") && note.body !== "" ? note.body.split("\n") : []).entries()) {
		inTime();
		if (pattern.test(line)) {
			lines.push(index);
		}
	}
	return { note, fields: matching, lines };
}

/** How many of a note's fields and lines matched. */
const matchCount = (match: NoteMatch) => match.fields.length + match.lines.length;

/**
 * What a search of `data`, the notes a conversation sees (`notesFor`), finds, as the model reads it: grouped by note,
 * with grep's line numbers and context, at most SEARCH_OUTPUT_MAX characters. Line numbers count the lines of a note's
 * text from 1, as `note_open` shows it, and a line comes back whole, as it is written, unless it is too long.
 */
export function searchNotes(data: NotesData, args: SearchArgs, now: () => number): string {
	const pattern = searchPattern(args.pattern, args.fixed === true, args.caseSensitive === true);
	const fields = new Set(given(args.in) ?? (["text"] as const));
	const notes = searchedNotes(data, args);
	const deadline = now() + SEARCH_MS;
	const inTime = () => {
		if (now() > deadline) {
			throw new NoteError(
				`The search took over ${SEARCH_MS} ms and stopped: give a simpler pattern, or name the notes to search.`,
			);
		}
	};
	const matches = notes.map((note) => matchOf(note, fields, pattern, inTime)).filter((match) => matchCount(match) > 0);
	const total = matches.reduce((sum, match) => sum + matchCount(match), 0);
	if (total === 0) {
		return `No note matches ${quote(args.pattern)}.`;
	}
	const head = `${total} matching line(s) in ${matches.length} note(s).`;
	if (args.output === "notes" || args.output === "count") {
		const listed = matches.map((match) => {
			const count = args.output === "count" ? `: ${matchCount(match)}` : "";
			return { line: `- ${searchedNote(match.note)}${count}`, match: true };
		});
		return capped([head], listed, "note(s)");
	}
	const limit = Math.min(args.limit ?? SEARCH_LIMIT, SEARCH_LIMIT_MAX);
	const { lines, left } = matchedLines(matches, args, limit, pattern, inTime);
	const intro = [
		head,
		"Line numbers count the lines of a note's text from 1, as note_open shows it under its heading. A line comes back whole, as it is written: give it as show_note's from, or as note_edit's replace old when it occurs once in the note.",
	];
	if (lines.some(({ line }) => line.endsWith(LINE_CUT))) {
		intro.push(`A line that ends in${LINE_CUT} is only part of it: open the note to quote it.`);
	}
	return capped(intro, lines, "matching line(s)", left > 0 ? `${left} past the limit of ${limit}` : undefined);
}

/**
 * The lines a search shows, grouped by note: each note's heading, its matching fields, then its matching lines with
 * those around them, "--" between parts apart when it shows some, up to `limit` matches; and how many it left out
 * past that.
 */
function matchedLines(
	matches: readonly NoteMatch[],
	args: SearchArgs,
	limit: number,
	pattern: RE2JS,
	inTime: () => void,
): { lines: ResultLine[]; left: number } {
	const around = (value: number | undefined) => Math.min(Math.max(value ?? args.context ?? 0, 0), SEARCH_CONTEXT_MAX);
	const [before, after] = [around(args.before), around(args.after)];

	/** The lines of `text` at `kept`, those that match, with the ones around them. */
	function shownAt(text: readonly string[], kept: ReadonlySet<number>): ResultLine[] {
		const shown = new Set<number>();
		for (const index of kept) {
			for (let line = Math.max(index - before, 0); line <= Math.min(index + after, text.length - 1); line += 1) {
				shown.add(line);
			}
		}
		const found: ResultLine[] = [];
		let last: number | undefined;
		for (const index of [...shown].sort((a, b) => a - b)) {
			inTime();
			if (last !== undefined && index > last + 1 && before + after > 0) {
				found.push({ line: "--", match: false });
			}
			last = index;
			const line = text[index] ?? "";
			const matched = kept.has(index);
			const start = matched && line.length > SEARCH_LINE_MAX ? matchStart(pattern, line) : 0;
			found.push({ line: `${index + 1}${matched ? ":" : "-"} ${shownLine(line, start)}`, match: matched });
		}
		return found;
	}

	const lines: ResultLine[] = [];
	let room = limit;
	let left = 0;
	for (const match of matches) {
		const fields = match.fields.slice(0, room);
		const kept = new Set(match.lines.slice(0, room - fields.length));
		left += matchCount(match) - fields.length - kept.size;
		room -= fields.length + kept.size;
		if (fields.length + kept.size === 0) {
			continue;
		}
		lines.push({ line: `# ${searchedNote(match.note)}`, match: false });
		lines.push(...fields.map((line) => ({ line, match: true })));
		lines.push(...shownAt(match.note.body.split("\n"), kept));
	}
	return { lines, left };
}
