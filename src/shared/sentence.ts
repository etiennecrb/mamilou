// The one-sentence descriptions of what an index lists: a file, a project, a connector.

import { cut, unwrapped, visibleLine } from "./text.ts";

/** Longest description of one thing of an index, one sentence: the line it is. */
export const DESCRIPTION_MAX = 200;

/** A description as the index holds it: one visible line, one sentence long at most. */
export function cleanDescription(text: string): string {
	// Its ellipsis within the limit.
	const line = visibleLine(text);
	return line.length > DESCRIPTION_MAX ? cut(line, DESCRIPTION_MAX - 1) : line;
}

/** A model's sentence, without the quotes and Markdown it was asked not to add. */
export function sentenceOf(answer: string): string | undefined {
	const line = cleanDescription(unwrapped(answer));
	return line === "" ? undefined : line;
}
