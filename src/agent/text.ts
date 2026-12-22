import { createHash } from "node:crypto";

/** The characters a reader cannot see: format and control ones, and those Unicode says to show as nothing. */
const HIDDEN = /[\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}]/gu;
/** What `visible` keeps of them. */
const KEPT = new Set(["\n", "\t", "\u200d", "\ufe0e", "\ufe0f"]);

/**
 * `text` without what a reader cannot see: format characters (zero-width ones, direction overrides, the Unicode tags
 * that can spell out a hidden instruction), control characters, and the other characters Unicode says to show as
 * nothing (fillers, variation selectors). What reaches a prompt or a page may not hide. Line breaks and tabs stay, and
 * so do the zero-width joiner, for emoji such as a family's, and one of the two selectors that pick an emoji's or a
 * text's form after a character: a run of selectors could carry hidden bytes.
 */
export function visible(text: string): string {
	return text
		.normalize("NFC")
		.replace(HIDDEN, (char) => (KEPT.has(char) ? char : ""))
		.replace(/([\ufe0e\ufe0f])[\ufe0e\ufe0f]+/g, "$1");
}

/**
 * `text` with what `visible` drops written as its code, such as `\u{202e}`: for a person who checks what a call would
 * send, which must not look cleaner than it is.
 */
export function withHiddenShown(text: string): string {
	const code = (char: string) => `\\u{${char.codePointAt(0)?.toString(16)}}`;
	return text
		.replace(/\r\n/g, "\n")
		.replace(HIDDEN, (char) => (KEPT.has(char) ? char : code(char)))
		.replace(/(?<=[\ufe0e\ufe0f])[\ufe0e\ufe0f]/g, code);
}

/** One line of visible text, its spaces collapsed. */
export function visibleLine(text: string): string {
	return visible(text).replace(/\s+/g, " ").trim();
}

/** `part`, cut from a text, less the half of an emoji, which counts as two characters, that either end may hold. */
export function wholeEnds(part: string): string {
	return part.replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, "");
}

/** The first `max` characters of `text`, less the last when it is only half of an emoji. */
export function upTo(text: string, max: number): string {
	return wholeEnds(text.slice(0, max));
}

/**
 * `line` cut to `max` characters, ending in an ellipsis when it was longer. With `atWord`, the cut goes before the word
 * the limit falls in, unless that would leave less than half the line.
 */
export function cut(line: string, max: number, atWord = false): string {
	if (line.length <= max) {
		return line;
	}
	let kept = upTo(line, max);
	const space = kept.lastIndexOf(" ");
	if (atWord && line[max] !== " " && space >= max / 2) {
		kept = kept.slice(0, space);
	}
	return `${kept.replace(/[\s,;:]+$/, "")}…`;
}

/** `text` on one line, its whitespace collapsed, cut to `max` characters. */
export function oneLine(text: string, max: number): string {
	return cut(text.replace(/\s+/g, " ").trim(), max);
}

/** A model's answer without the quotes and Markdown markers it was asked not to wrap it in. */
export function unwrapped(answer: string): string {
	return answer
		.replace(/^[\s#>*`"'«“_-]+/, "")
		.replace(/[\s`*#_"'»”]+$/, "")
		.trim();
}

/**
 * A model's one-line answer, without the quotes, Markdown markers and final period it was asked not to add, cut to
 * `max` characters, before a word with `atWord`; `undefined` when nothing is left.
 */
export function cleanAnswer(answer: string, max: number, atWord = false): string | undefined {
	const line = unwrapped(answer)
		.replace(/\s+/g, " ")
		.replace(/[.。]$/, "")
		.trim();
	return line === "" ? undefined : cut(line, max, atWord);
}

/**
 * `content`, an input to the model, after a <context> block of `lines`: what the app tells the model and never shows,
 * as when it was sent.
 */
export function withContext(lines: readonly string[], content: string): string {
	return `<context>\n${lines.join("\n")}\n</context>\n${content}`;
}

/** An input to the model without the <context> block before it (`withContext`): what was said. */
export function withoutContext(input: string): string {
	return input.replace(/^<context>\n[\s\S]*?\n<\/context>\n/, "");
}

/**
 * A detached copy of a document's value, to work on outside its draft or to keep after the commit: JSON, which is what
 * a document holds.
 */
export function plain<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Whether a document's change bumps its `erasures` counter, which marks a change that erased something: such a change
 * is stored whole (`checkpointWhen`), and Pi Durable then drops the older revisions of a session document that still
 * held what it erased.
 */
function erases(ops: readonly unknown[]): boolean {
	return ops.some((op) => Array.isArray(op) && op[0] === "s" && Array.isArray(op[1]) && op[1][0] === "erasures");
}

/** A document that keeps no history of its own: what it erases goes from every revision Pi Durable keeps. */
export type Erasable = {
	/** Counts the changes that erase something, absent before the first; each is stored whole (`checkpointWhen`). */
	erasures?: number;
};

/** Mark a change of `doc` that erased something, inside its commit: the change is stored whole (`wholeOnErasure`). */
export function markErased(doc: Erasable): void {
	doc.erasures = (doc.erasures ?? 0) + 1;
}

/** A `checkpointWhen` that stores a document whole at a change that erases something, and after `deltas` deltas. */
export function wholeOnErasure(deltas: number) {
	return (_value: unknown, ops: readonly unknown[], info: { deltasSinceBase: number }): boolean =>
		erases(ops) || info.deltasSinceBase >= deltas;
}

/**
 * `list` with `change` applied to each item, or `undefined` when it changes none: items are compared as JSON, which is
 * what a document holds.
 */
export function changed<T>(list: readonly T[], change: (item: T) => T): T[] | undefined {
	let any = false;
	const after = list.map((item) => {
		const next = change(item);
		any ||= JSON.stringify(next) !== JSON.stringify(item);
		return next;
	});
	return any ? after : undefined;
}

/** How much of a text a one-line preview quotes: a withdrawn message's notice, a failed run's notification. */
export const PREVIEW_MAX = 80;

/** `text` without its accents, in any case, so "meteo" finds "Météo": a regular expression keeps its meaning. */
export function unaccented(text: string): string {
	return text.normalize("NFD").replace(/\p{M}/gu, "");
}

/** A short mark of `text` that no other text has, for a form to say which one it was opened on. */
export function markOf(text: string): string {
	return createHash("sha256").update(text).digest("hex").slice(0, 16);
}
