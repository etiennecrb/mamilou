// A conversation's title: its first line until the model has named it.

import type { Api, Model, Models } from "@earendil-works/pi-ai";
import { type Charge, completeText } from "../../shared/complete.ts";
import { cleanAnswer, oneLine, upTo } from "../../shared/text.ts";

/** Longest title the sidebar shows; a longer one is cut and ends in an ellipsis. */
export const TITLE_MAX = 60;

/**
 * The instruction of the title request. The dev model recognizes it, so it can answer a title request without
 * burning one of its scripted answers; keep the whole prompt unchanged when a test depends on it.
 */
export const TITLE_PROMPT = [
	"You name conversations in a chat app: write a title for the conversation, from the user's first message.",
	"",
	"- Six words at most, in the language of the message.",
	'- Name the subject, not the exchange: no "question about", no "help with".',
	"- No quotes, no Markdown, no final period.",
	"",
	"Answer with the title only.",
].join("\n");

/** How much of a long first message the title request carries; a pasted file does not belong in a title prompt. */
const TITLE_INPUT_MAX = 2_000;

/** One line, cut to TITLE_MAX: the title a conversation shows until the model has named it. */
export function titleFrom(text: string): string {
	return oneLine(text, TITLE_MAX);
}

/** The model's answer as a title, without the quotes, markers and final period it was asked not to add. */
export function cleanTitle(answer: string): string | undefined {
	return cleanAnswer(answer, TITLE_MAX);
}

/**
 * The title the model writes for a conversation from its first message. This is a plain completion beside the
 * transcript, not a durable task: it costs one call and leaves nothing behind but the title. Throws when the model
 * returns an error, and returns `undefined` when it returns nothing usable; the caller keeps the fallback title.
 */
export async function generateTitle(
	models: Models,
	model: Model<Api>,
	text: string,
	signal: AbortSignal,
	charge: Charge,
): Promise<string | undefined> {
	const answer = await completeText(
		models,
		model,
		{ systemPrompt: TITLE_PROMPT, text: upTo(text, TITLE_INPUT_MAX), maxTokens: 200, what: "title request", charge },
		signal,
	);
	return cleanTitle(answer);
}
