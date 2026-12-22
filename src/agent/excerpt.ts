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

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
/** A list line's start, its indent, marker and box, which a line is compared without. */
const LIST_START = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\](?:\s+|$))?/;

/** A line as an anchor names it: its words, whatever its spaces, case, list marker or box. */
function words(line: string): string {
	return line.replace(LIST_START, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** A heading's text, whatever its level, as `section` names it. */
function headingText(line: string): string | undefined {
	const heading = HEADING.exec(line);
	return heading?.[2] === undefined ? undefined : words(heading[2]);
}

/** An anchor no longer in a note's text, and a line there that holds its words, to name instead (a heading's text). */
export type Miss = { anchor: keyof Anchors; near?: string };

/** `anchor`, missed among `candidates` where it was looked for, with the first of them whose words hold `wanted`. */
function missed(anchor: keyof Anchors, wanted: string, candidates: readonly string[]): Miss {
	const near = wanted === "" ? undefined : candidates.find((candidate) => words(candidate).includes(wanted));
	return near === undefined ? { anchor } : { anchor, near: near.trim() };
}

/**
 * Where `anchors` are in `body` now: the part under the heading `section` names, up to the next heading of its level
 * or above; within it, from the line `from` names to the one `to` names, or to the end of the list or paragraph `from`
 * starts; or the whole note. Blank lines around it are left out. When an anchor is no longer in the note, which one,
 * with the first line where it was looked for whose words hold its own.
 */
export function locateExcerpt(body: string, anchors: Anchors): Range | Miss {
	const lines = body.split("\n");
	let start = 0;
	let end = lines.length;
	if (anchors.section !== undefined) {
		const wanted = words(anchors.section.replace(/^#+\s*/, ""));
		const heading = lines.findIndex((line) => headingText(line) === wanted);
		if (heading === -1) {
			return missed(
				"section",
				wanted,
				lines.flatMap((line) => HEADING.exec(line)?.[2] ?? []),
			);
		}
		const level = HEADING.exec(lines[heading] ?? "")?.[1]?.length ?? 1;
		const next = lines.findIndex((line, index) => {
			const other = HEADING.exec(line);
			return index > heading && other?.[1] !== undefined && other[1].length <= level;
		});
		start = heading + 1;
		end = next === -1 ? lines.length : next;
	}
	if (anchors.from !== undefined) {
		const from = words(anchors.from);
		const first = lines.findIndex((line, index) => index >= start && index < end && words(line) === from);
		if (first === -1) {
			return missed("from", from, lines.slice(start, end));
		}
		if (anchors.to === undefined) {
			const blank = lines.findIndex((line, index) => index > first && index < end && line.trim() === "");
			end = blank === -1 ? end : blank;
		} else {
			const to = words(anchors.to);
			const last = lines.findIndex((line, index) => index >= first && index < end && words(line) === to);
			if (last === -1) {
				return missed("to", to, lines.slice(first, end));
			}
			end = last + 1;
		}
		start = first;
	}
	while (start < end && (lines[start] ?? "").trim() === "") {
		start += 1;
	}
	while (end > start && (lines[end - 1] ?? "").trim() === "") {
		end -= 1;
	}
	return { start, end };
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
	if (range.start >= range.end || headingText(lines[range.start] ?? "") !== words(title)) {
		return range;
	}
	let start = range.start + 1;
	while (start < range.end && (lines[start] ?? "").trim() === "") {
		start += 1;
	}
	return { start, end: range.end };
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
