// A project's summary, tidied from the person's words by one plain request beside any transcript, once theirs is saved:
// nothing waits on it, and a failure leaves theirs.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Api, Model, Models } from "@earendil-works/pi-ai";
import type { Harness } from "@earendil-works/pi-durable";
import { type Charge, completeText } from "../../shared/complete.ts";
import { sentenceOf } from "../../shared/sentence.ts";
import { improveSummary, projectNote, readNotes } from "./notes.ts";

/** How long the request may take. */
const TIDY_TIMEOUT_MS = 60_000;

/** The instruction of the request that tidies a project's summary. The dev model recognizes it too. */
export const SUMMARY_PROMPT = [
	"You tidy the one-sentence summary a person wrote for a project in their family's assistant. It is the project's line in the index of notes, which tells the assistant what the project is about and when its note helps.",
	"",
	"- One sentence, at most 200 characters, in the language the person wrote in.",
	"- When it already says what the project is about, answer with it, only its spelling, grammar and punctuation fixed.",
	"- When it is only a few words, or empty, make a sentence of them and of the project's name. Add no fact they do not give: no date, place, person, budget or goal. You may say what its note holds in general: the plan, the decisions, what is left to do.",
	"",
	"Answer with the sentence only.",
].join("\n");

/** A project's summary as Mamilou tidies the person's, from it and the project's name. */
export async function tidySummary(
	models: Models,
	model: Model<Api>,
	project: { title: string; summary: string },
	signal: AbortSignal,
	charge: Charge,
): Promise<string | undefined> {
	const answer = await completeText(
		models,
		model,
		{
			systemPrompt: SUMMARY_PROMPT,
			text: `Project: ${project.title}\nSummary: ${project.summary}`,
			maxTokens: 300,
			what: "summary request",
			charge,
		},
		signal,
	);
	return sentenceOf(answer);
}

/** What tidying the summaries needs. */
export type SummaryNeeds = {
	harness: Harness;
	models: Models;
	model: Model<Api>;
	/** Ends the requests on close. */
	signal: AbortSignal;
	/** Counts what each summary costs. */
	charge: Charge;
};

/**
 * Tidies the summary the person wrote for project `id`: its spelling fixed, or its few words made a sentence. Not
 * awaited; a failure leaves theirs.
 */
export function summaryTidier({ harness, models, model, signal, charge }: SummaryNeeds): (id: number) => void {
	return (id) => {
		void (async () => {
			const note = projectNote(await readNotes(harness, BACKGROUND_CONTEXT), id);
			if (note === undefined || note.summaryYours !== undefined) {
				return;
			}
			const tidied = await tidySummary(
				models,
				model,
				{ title: note.title, summary: note.summary },
				AbortSignal.any([signal, AbortSignal.timeout(TIDY_TIMEOUT_MS)]),
				charge,
			);
			if (tidied !== undefined) {
				await harness.commit((tx) => improveSummary(tx, id, note.summary, tidied), BACKGROUND_CONTEXT);
			}
		})().catch((error) => {
			if (!signal.aborted) {
				console.error(`tidying the summary of project ${id} failed`, error);
			}
		});
	};
}
