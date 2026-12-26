// Excerpts: a note, or a part of it, that the assistant shows in its answer with `show_note` (`note-tools.ts`), drawn
// from the note as it is whenever someone looks, never from a copy, so a box ticked there or anywhere else shows ticked
// in every excerpt of it. The call keeps only what names the part: a heading, or its first and last lines, found again
// in the note's current text, so lines added above it, or a box ticked in it, do not lose it.

import type { EntryRecord } from "@earendil-works/pi-durable";

export const SHOW_NOTE_TOOL = "show_note";

/** What names an excerpt: a heading of the note, a line it starts at and one it ends at, or none for the whole note. */
export type Anchors = { section?: string; from?: string; to?: string };

/** What a `show_note` result carries for the page: the note it showed, and the part of it. */
export type ExcerptDetails = { note: { id: number; title: string } } & Anchors;

/** Where an excerpt is in a note's text: from line `start` up to `end`, not included, counted from 0. */
type Range = { start: number; end: number };

/** A list line's start, its indent, marker and box, which a line is compared without. */
const LIST_START = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\](?:\s+|$))?/;

/** A text as it is compared: whatever its spaces and case. */
const plain = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

/** A line as an anchor names it: its words, whatever its list marker or box. */
const words = (line: string) => plain(line.replace(LIST_START, ""));

/** A heading's words without the number or the `#`s around them, which a call may leave out. */
const looseWords = (heading: string) => words(heading.replace(/^#+\s*|(?<!#)#+\s*$/g, ""));

/** A Markdown heading's level and its text, without the `#`s that may close it, or `undefined` for another line. */
function headingOf(line: string): { level: number; text: string } | undefined {
	const marks = /^#{1,6}(?=\s)/.exec(line)?.[0];
	if (marks === undefined) {
		return undefined;
	}
	const text = line.slice(marks.length).replace(/\s#+\s*$/, "");
	return { level: marks.length, text: text.trim() };
}

/** An anchor no longer in a note's text, and a line there that holds its words, to name instead (a heading's text). */
export type Miss = { anchor: keyof Anchors; near?: string };

/** `anchor`, missed among `candidates` where it was looked for, with the first of them whose words hold `wanted`. */
function missed(anchor: keyof Anchors, wanted: string, candidates: readonly string[]): Miss {
	const near = wanted === "" ? undefined : candidates.find((candidate) => words(candidate).includes(wanted));
	return near === undefined ? { anchor } : { anchor, near: near.trim() };
}

/** The first of `lines` in `range` that `is` holds for, or `undefined` when none is there. */
function lineIn(lines: readonly string[], range: Range, is: (line: string) => boolean): number | undefined {
	const found = lines.findIndex((line, index) => index >= range.start && index < range.end && is(line));
	return found === -1 ? undefined : found;
}

const isBlank = (line: string) => line.trim() === "";

/** The part under the heading `section` names, as written or loosely, up to the next heading of its level or above. */
function partUnder(lines: readonly string[], section: string): Range | Miss {
	const headings = lines.flatMap((line, at) => {
		const heading = headingOf(line);
		return heading === undefined ? [] : [{ ...heading, at }];
	});
	const written = headingOf(section)?.text ?? section;
	const named =
		headings.find((heading) => plain(heading.text) === plain(written)) ??
		headings.find((heading) => looseWords(heading.text) === looseWords(written));
	if (named === undefined) {
		return missed(
			"section",
			looseWords(written),
			headings.map((heading) => heading.text),
		);
	}
	const next = headings.find((heading) => heading.at > named.at && heading.level <= named.level);
	return { start: named.at + 1, end: next?.at ?? lines.length };
}

/**
 * Within `part`, from the line `from` names to the one `to` names, or without one to the end of the list or paragraph
 * it starts.
 */
function linesBetween(lines: readonly string[], part: Range, from: string, to: string | undefined): Range | Miss {
	const named = (anchor: string) => (line: string) => words(line) === words(anchor);
	const start = lineIn(lines, part, named(from));
	if (start === undefined) {
		return missed("from", words(from), lines.slice(part.start, part.end));
	}
	if (to === undefined) {
		return { start, end: lineIn(lines, { start: start + 1, end: part.end }, isBlank) ?? part.end };
	}
	const last = lineIn(lines, { start, end: part.end }, named(to));
	return last === undefined ? missed("to", words(to), lines.slice(start, part.end)) : { start, end: last + 1 };
}

/** `range` without the blank lines around it. */
function trimmed(lines: readonly string[], range: Range): Range {
	let { start, end } = range;
	while (start < end && isBlank(lines[start] ?? "")) {
		start += 1;
	}
	while (end > start && isBlank(lines[end - 1] ?? "")) {
		end -= 1;
	}
	return { start, end };
}

/**
 * Where `anchors` are in `body` now: the part under the heading `section` names, or the whole note; within it, the
 * lines `from` and `to` name. Blank lines around it are left out. When an anchor is no longer in the note, which one,
 * with the first line where it was looked for whose words hold its own.
 */
export function locateExcerpt(body: string, anchors: Anchors): Range | Miss {
	const lines = body.split("\n");
	let found: Range | Miss = { start: 0, end: lines.length };
	if (anchors.section !== undefined) {
		found = partUnder(lines, anchors.section);
	}
	if (anchors.from !== undefined && !("anchor" in found)) {
		found = linesBetween(lines, found, anchors.from, anchors.to);
	}
	return "anchor" in found ? found : trimmed(lines, found);
}

/** Where `anchors` are in `body` now (`locateExcerpt`), or `undefined` when one of them is no longer in the note. */
export function excerptOf(body: string, anchors: Anchors): Range | undefined {
	const found = locateExcerpt(body, anchors);
	return "anchor" in found ? undefined : found;
}

/**
 * `range` without a first heading that only says the note's `title`, which the excerpt's header shows already, nor the
 * blank lines after it.
 */
export function withoutTitle(body: string, range: Range, title: string): Range {
	const lines = body.split("\n");
	const heading = range.start < range.end ? headingOf(lines[range.start] ?? "") : undefined;
	if (heading === undefined || plain(heading.text) !== plain(title)) {
		return range;
	}
	const rest = { start: range.start + 1, end: range.end };
	return { start: lineIn(lines, rest, (line) => !isBlank(line)) ?? rest.end, end: rest.end };
}

/** The lines of `body` an excerpt covers. */
export function excerptText(body: string, range: Range): string {
	return body.split("\n").slice(range.start, range.end).join("\n");
}

/** A `show_note` result's details as the page reads them, or `undefined` for anything else. */
export function excerptDetailsOf(details: unknown): ExcerptDetails | undefined {
	const value = details as Partial<ExcerptDetails> | undefined;
	if (typeof value?.note?.id !== "number" || typeof value.note.title !== "string") {
		return undefined;
	}
	const text = (anchor: unknown) => (typeof anchor === "string" ? anchor : undefined);
	return {
		note: { id: value.note.id, title: value.note.title },
		section: text(value.section),
		from: text(value.from),
		to: text(value.to),
	};
}

/** The notes a transcript shows excerpts of, by id: its page is drawn again when one of them changes. */
export function shownNotes(entries: readonly Pick<EntryRecord, "model">[]): number[] {
	const ids = new Set<number>();
	for (const entry of entries) {
		for (const message of entry.model ?? []) {
			if (message.role === "toolResult" && message.toolName === SHOW_NOTE_TOOL && !message.isError) {
				const shown = excerptDetailsOf(message.details);
				if (shown !== undefined) {
					ids.add(shown.note.id);
				}
			}
		}
	}
	return [...ids];
}
