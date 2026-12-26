// What `note_search` and `conversation_search` share of a search as grep's: the pattern, a line cut around its match,
// and a result held to its size.

import { RE2JS } from "re2js";
import { quote, unaccented } from "./text.ts";

/** A pattern that cannot be searched, and why, in words the model reads. */
export class PatternError extends Error {}

/** A search's pattern, in characters, at most. */
export const PATTERN_MAX = 500;
/**
 * A pattern's steps, once RE2 expands its repeats, at most. RE2 runs in time linear in the text, but also in the
 * pattern's steps when its fast engine gives up: chained counts such as "[ab]{1000}" made a single line of 20,000
 * characters take seconds, and 600 steps, room for any plain text of PATTERN_MAX, a few hundred milliseconds.
 */
const PATTERN_STEPS_MAX = 600;

/** The lines a search shows on each side of a match, at most. */
export const SEARCH_CONTEXT_MAX = 20;
/** A search's result, in characters, at most, whatever the pattern matches. */
const SEARCH_OUTPUT_MAX = 10_000;
/** A line shown longer than this is cut around its match. */
export const SEARCH_LINE_MAX = 300;
/** How much of a long line is looked at at once for where its match starts, to cut around it. */
const MATCH_WINDOW = 1_000;

export const LINE_CUT = " [line cut]";

/** Why RE2 refused `pattern`, from the part it names, in words that say what to change. */
function patternFault(pattern: string, error: unknown): string {
	const { error: fault, input } = error as { error?: unknown; input?: unknown };
	if (typeof fault !== "string" || typeof input !== "string") {
		return "it could not be read as a regular expression";
	}
	// The case flag the search adds is part of what RE2 quotes back.
	const part = input.replace(/^\(\?i\)/, "");
	if (/^\\[1-9k]/.test(part) || (part === "(?P" && pattern.includes("(?P="))) {
		return `backreferences, such as ${quote(part)}, are not supported`;
	}
	if (/^\(\?<?[=!]/.test(part)) {
		return "look-ahead and look-behind, such as (?= or (?<!, are not supported";
	}
	if (fault === "invalid repeat count") {
		return `the repeat count ${quote(part)} is invalid or too large: a count is 1000 at most, and counts inside counts multiply`;
	}
	return `${fault}: ${quote(part)}`;
}

/**
 * `pattern` as RE2 runs it: matched literally when `fixed`, in any case unless `caseSensitive`, and without its accents
 * when `accents` is false, for a text searched without its own (`unaccented`). Only the accents go: lowercase would
 * change what `\S` or `\W` mean.
 */
export function searchPattern(pattern: string, fixed: boolean, caseSensitive: boolean, accents = true): RE2JS {
	if (pattern === "") {
		throw new PatternError("Give a pattern: the text, or the regular expression, to find.");
	}
	if (pattern.length > PATTERN_MAX) {
		throw new PatternError(`A pattern is ${PATTERN_MAX} characters at most: yours has ${pattern.length}.`);
	}
	let compiled: RE2JS;
	try {
		const source = accents ? pattern : unaccented(pattern);
		compiled = RE2JS.compile(fixed ? RE2JS.quote(source) : source, caseSensitive ? 0 : RE2JS.CASE_INSENSITIVE);
	} catch (error) {
		throw new PatternError(
			`The pattern ${quote(pattern)} cannot be searched: ${patternFault(pattern, error)}. The syntax is RE2's, as ripgrep's; give fixed for plain text.`,
		);
	}
	if (compiled.programSize() > PATTERN_STEPS_MAX) {
		throw new PatternError(
			`The pattern ${quote(pattern)} is too complex to search: its repeats make ${compiled.programSize()} steps, over ${PATTERN_STEPS_MAX}. Use + or * rather than large counts.`,
		);
	}
	return compiled;
}

/**
 * Where a match of `line`, which matches, starts. First in windows of it, so finding where costs a window's length,
 * whatever the line's: a match counts only away from a window's edges that are not the line's, where `^`, `$` and `\b`
 * would take the edge for the line's start or end, or a repeat would stop short. Failing that, in the whole line,
 * which the cap on a pattern's steps keeps to a few hundred milliseconds.
 */
export function matchStart(pattern: RE2JS, line: string): number {
	for (let at = 0; at < line.length; at += MATCH_WINDOW / 2) {
		const window = line.slice(at, at + MATCH_WINDOW);
		const matcher = pattern.test(window) ? pattern.matcher(window) : undefined;
		while (matcher?.find() === true) {
			if ((at === 0 || matcher.start() > 0) && (at + window.length === line.length || matcher.end() < window.length)) {
				return at + matcher.start();
			}
		}
	}
	const matcher = pattern.matcher(line);
	return matcher.find() ? matcher.start() : 0;
}

/** `line` as a search shows it: whole, or, past SEARCH_LINE_MAX, cut around where it matches (`start`) and marked. */
export function shownLine(line: string, start: number): string {
	if (line.length <= SEARCH_LINE_MAX) {
		return line;
	}
	const unpaired = (at: number) => /[\udc00-\udfff]/.test(line[at] ?? "");
	let from = Math.max(0, Math.min(start - SEARCH_LINE_MAX / 3, line.length - SEARCH_LINE_MAX));
	from -= unpaired(from) ? 1 : 0;
	let to = from + SEARCH_LINE_MAX;
	to += unpaired(to) ? 1 : 0;
	return `${from > 0 ? "…" : ""}${line.slice(from, to)}${to < line.length ? "…" : ""}${LINE_CUT}`;
}

/** A line of a search's result, and whether it is one of the matches, which the limit and the cap count. */
export type ResultLine = { line: string; match: boolean };

/** What stands between two parts of a result that do not follow each other. */
export const APART: ResultLine = { line: "--", match: false };

/**
 * Which of `count` lines a search shows, in order: those that match, at `matching`, with those around them that the
 * search asks for, `context` on a side it names nothing for; and `undefined` between parts apart, for APART, when it
 * asks for some.
 */
export function shownAround(
	count: number,
	matching: Iterable<number>,
	asked: { before?: number; after?: number; context?: number },
): (number | undefined)[] {
	const around = (value: number | undefined) => Math.min(Math.max(value ?? asked.context ?? 0, 0), SEARCH_CONTEXT_MAX);
	const [before, after] = [around(asked.before), around(asked.after)];
	const shown = new Set<number>();
	for (const index of matching) {
		for (let at = Math.max(index - before, 0); at <= Math.min(index + after, count - 1); at += 1) {
			shown.add(at);
		}
	}
	const inOrder = [...shown].sort((a, b) => a - b);
	return inOrder.flatMap((at, place) => {
		const apart = place > 0 && at > (inOrder[place - 1] ?? 0) + 1 && before + after > 0;
		return apart ? [undefined, at] : [at];
	});
}

/**
 * A search's result: its `intro`, then as many of `lines` as fit in SEARCH_OUTPUT_MAX characters, and how many of the
 * matches, in `unit`, it left out: those `limited` says, past the limit, and those past the cap.
 */
export function capped(intro: readonly string[], lines: readonly ResultLine[], unit: string, limited?: string): string {
	const out = [intro.join(" ")];
	// Room for the line that says what was left out.
	let room = SEARCH_OUTPUT_MAX - (out[0]?.length ?? 0) - 200;
	let cut = 0;
	for (const [index, { line }] of lines.entries()) {
		if (line.length + 1 > room) {
			cut = lines.slice(index).filter((rest) => rest.match).length;
			break;
		}
		out.push(line);
		room -= line.length + 1;
	}
	const left = [
		...(limited === undefined ? [] : [limited]),
		...(cut > 0 ? [`${cut} past ${SEARCH_OUTPUT_MAX} characters`] : []),
	];
	if (left.length > 0) {
		out.push(`(Left out more ${unit}: ${left.join(", and ")}. Narrow the search.)`);
	}
	return out.join("\n");
}
