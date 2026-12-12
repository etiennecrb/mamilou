import type { Api, Model, Models } from "@earendil-works/pi-ai";
import { LANGUAGE_NAMES, type Language } from "../i18n.ts";
import { type Charge, completeText } from "./complete.ts";
import { cleanAnswer, oneLine } from "./text.ts";
import { CURRENT_TIME_TOOL } from "./tools.ts";

/**
 * A recap entry: the phrase that names a finished group of steps in its collapsed header, by the group's id
 * (`groupId` in steps.ts). Written after the turn, with no model messages, so the reader sees it and the model never
 * does, like `app.notice`.
 */
export const RECAP = "app.recap";
export type RecapData = { group: string; text: string };

/**
 * Longest recap the header shows, where it wraps; a longer one is cut before the word the limit falls in, and ends in
 * an ellipsis. French noun phrases run long, so this leaves room for the eight words the prompt asks for.
 */
export const RECAP_MAX = 100;

/**
 * The instruction of the recap request. The dev model recognizes it, as it does the title prompt; keep the whole
 * prompt unchanged when a test depends on it.
 */
export const RECAP_PROMPT = [
	"You sum up what an assistant did in a chat app, for the one-line header of the steps it took between two messages.",
	"",
	"- One short phrase, eight words at most, in the language the request names.",
	'- In English, past tense with no subject: "Checked the time and searched the web".',
	'- In French, a noun phrase, as a French interface names actions: "Vérification de l\'heure et recherche sur le web".',
	"- The actions only, not what they found. No quotes, no Markdown, no final period.",
	"",
	"Answer with the phrase only.",
].join("\n");

/** One step as the recap request describes it: a thinking block, or a tool call with what it was given and returned. */
export type StepSummary = { kind: "thinking" } | { kind: "tool"; name: string; args: string; result?: string };

/**
 * The steps a recap names: the tool calls, without the clock reading when another tool did the work, and the thinking
 * only in a group that did nothing else. Nearly every group thinks and many check the time first, so a recap that
 * names them says nothing the reader did not know.
 */
function stepsToName(steps: readonly StepSummary[]): StepSummary[] {
	const tools = steps.filter((step) => step.kind === "tool");
	if (tools.length === 0) {
		return [...steps];
	}
	const work = tools.filter((step) => step.name !== CURRENT_TIME_TOOL);
	return work.length === 0 ? tools : work;
}

/** How much of a tool call's arguments and result each line carries: enough to tell what it did, never a whole page. */
const ARGS_MAX = 200;
const RESULT_MAX = 120;

/** The text of a recap request: the language to write in, then one line per step worth naming (`stepsToName`). */
export function recapRequest(steps: readonly StepSummary[], language: Language): string {
	const lines = stepsToName(steps).map((step) =>
		step.kind === "thinking"
			? "- thought it over"
			: `- ${step.name} ${oneLine(step.args, ARGS_MAX)}${step.result === undefined ? "" : ` → ${oneLine(step.result, RESULT_MAX)}`}`,
	);
	return [`Language: ${LANGUAGE_NAMES[language]}`, "", "Steps:", ...lines].join("\n");
}

/**
 * The phrase the model writes for a group of steps. Like the title request, this is a plain completion beside the
 * transcript, not a durable task. Throws when the model returns an error, and returns `undefined` when it returns
 * nothing usable; the header then keeps naming the group's latest step.
 */
export async function generateRecap(
	models: Models,
	model: Model<Api>,
	steps: readonly StepSummary[],
	language: Language,
	signal: AbortSignal,
	charge: Charge,
): Promise<string | undefined> {
	const answer = await completeText(
		models,
		model,
		{ systemPrompt: RECAP_PROMPT, text: recapRequest(steps, language), maxTokens: 200, what: "recap request", charge },
		signal,
	);
	return cleanAnswer(answer, RECAP_MAX, true);
}
