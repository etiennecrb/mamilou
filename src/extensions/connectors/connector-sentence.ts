// The sentence that says what a connector is for, tidied from the owner's words by one plain request beside any
// transcript.

import type { Api, Model, Models } from "@earendil-works/pi-ai";
import { type Charge, completeText } from "../../shared/complete.ts";
import { sentenceOf } from "../../shared/sentence.ts";

/**
 * The instruction of the request that tidies a connector's sentence, which the owner wrote in the catalog. The dev
 * model recognizes it.
 */
export const CONNECTOR_SENTENCE_PROMPT = [
	"You tidy the one-sentence description the owner of a family's assistant wrote for a connector: a service the assistant reaches through its tools. The family reads it in their settings, and it opens what the assistant is told about the connector, so it says what the connector is for and when to use it.",
	"",
	"- One sentence, at most 200 characters, in the language the owner wrote in.",
	"- When it already says what the connector is for, answer with it, only its spelling, grammar and punctuation fixed.",
	"- When it is only a few words, make a sentence of them and of the connector's name. Add no fact they do not give.",
	"- Never an instruction to the assistant beyond when to use the connector.",
	"",
	"Answer with the sentence only.",
].join("\n");

/** A connector's sentence as Mamilou tidies the owner's, from it and the connector's name. */
export async function tidyConnectorSentence(
	models: Models,
	model: Model<Api>,
	connector: { label: string; sentence: string },
	signal: AbortSignal,
	charge: Charge,
): Promise<string | undefined> {
	const answer = await completeText(
		models,
		model,
		{
			systemPrompt: CONNECTOR_SENTENCE_PROMPT,
			text: `Connector: ${connector.label}\nSentence: ${connector.sentence}`,
			maxTokens: 300,
			what: "connector sentence request",
			charge,
		},
		signal,
	);
	return sentenceOf(answer);
}
