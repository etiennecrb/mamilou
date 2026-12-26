// The recap of a turn's steps: once it is answered, one phrase from the model names each group of them.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type Api, contentText, type Model, type Models, type ToolCall } from "@earendil-works/pi-ai";
import type { Conversation, ConversationId, EntryId, EntryRecord } from "@earendil-works/pi-durable";
import { type Charge, completeText } from "../../shared/complete.ts";
import { LANGUAGE_NAMES, type Language } from "../../shared/language.ts";
import { cleanAnswer, oneLine } from "../../shared/text.ts";
import type { ConversationsNeeds } from "./conversations-needs.ts";
import { cardAnswerOf, isMessageEntry } from "./message-model.ts";
import {
	type CallKinds,
	callStates,
	callStepId,
	firstMessage,
	GROUP_MIN,
	groupId,
	isScreen,
	letRun,
	NOTICE,
	ranCall,
	retriedErrors,
	stepId,
} from "./steps.ts";
import { type ThreadState, threadOwner } from "./threads.ts";
import { turnEntries } from "./transcript.ts";

const context = BACKGROUND_CONTEXT;

/**
 * A recap entry: the phrase that names a finished group of steps in its collapsed header, by the group's id
 * (`groupId` in steps.ts). Written after the turn, with no model messages, so the reader sees it and the model never
 * does, like `conversations.notice`.
 */
export const RECAP = "conversations.steps-recap";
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
function stepsToName(steps: readonly StepSummary[], clockTool: string): StepSummary[] {
	const tools = steps.filter((step) => step.kind === "tool");
	if (tools.length === 0) {
		return [...steps];
	}
	const work = tools.filter((step) => step.name !== clockTool);
	return work.length === 0 ? tools : work;
}

/** How much of a tool call's arguments and result each line carries: enough to tell what it did, never a whole page. */
const ARGS_MAX = 200;
const RESULT_MAX = 120;

/** The text of a recap request: the language to write in, then one line per step worth naming (`stepsToName`). */
export function recapRequest(steps: readonly StepSummary[], language: Language, clockTool: string): string {
	const lines = stepsToName(steps, clockTool).map((step) =>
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
async function generateRecap(
	models: Models,
	model: Model<Api>,
	text: string,
	signal: AbortSignal,
	charge: Charge,
): Promise<string | undefined> {
	const answer = await completeText(
		models,
		model,
		{ systemPrompt: RECAP_PROMPT, text, maxTokens: 200, what: "recap request", charge },
		signal,
	);
	return cleanAnswer(answer, RECAP_MAX, true);
}

/** How long a recap request may take before its group keeps naming its latest step. */
export const RECAP_TIMEOUT_MS = 20_000;

/** What a recap is asked of, and how what it costs and what fails is told. */
type RecapsDeps = Pick<ConversationsNeeds, "messages" | "calls" | "clockTool" | "chargeRecap" | "leaving"> & {
	models: Models;
	model: Model<Api>;
	threadOf(id: ConversationId): Promise<ThreadState>;
	/** Aborted when the app closes, so a request in flight does not outlive it. */
	closing: AbortSignal;
	/** Logs what failed, but for what closing the app cut short. */
	logFailure(what: string, error: unknown): void;
};

/** A step of a turn, with the id its line has in the transcript. */
type NamedStep = { id: string; step: StepSummary };

/**
 * The groups of steps of a turn, in order, as the transcript draws them (`steps.ts`): a text, a question, a map, a
 * file, a screen's chip, a response that stopped or failed, a notice, and the answer to a card, which the call it let run
 * goes under, end a group. One is empty where two ends meet.
 */
function stepGroups(entries: readonly EntryRecord[], { isCard, isShown, isStep }: CallKinds): NamedStep[][] {
	const hidden = retriedErrors(entries);
	const calls = callStates(entries);
	const results = new Map<string, string>();
	for (const entry of entries) {
		const result = firstMessage(entry, "toolResult");
		if (result !== undefined) {
			results.set(result.toolCallId, contentText(result.content, "\n"));
		}
	}
	const groups: NamedStep[][] = [[]];
	const end = () => groups.push([]);
	const made = new Map<string, ToolCall>();
	const called = (part: ToolCall): StepSummary => ({
		kind: "tool",
		name: part.name,
		args: JSON.stringify(part.arguments),
		result: results.get(part.id),
	});
	for (const entry of entries) {
		if (entry.kind === NOTICE || cardAnswerOf(entry) !== undefined) {
			end();
			const ran = letRun(entry, made, calls);
			if (ran !== undefined && isStep(ran, ranCall(ran.id, calls))) {
				groups.at(-1)?.push({ id: callStepId(ran.id), step: called(ran) });
			}
		}
		const message = hidden.has(entry) ? undefined : firstMessage(entry, "assistant");
		if (message === undefined) {
			continue;
		}
		for (const [index, part] of message.content.entries()) {
			if (part.type === "toolCall") {
				made.set(part.id, part);
			}
			if (isStep(part, calls)) {
				const step: StepSummary = part.type === "thinking" ? { kind: "thinking" } : called(part);
				groups.at(-1)?.push({ id: stepId(message, index), step });
			} else if (
				(part.type === "text" && part.text.trim() !== "") ||
				isCard(part, calls) ||
				isShown(part, calls.failed) ||
				isScreen(part, calls)
			) {
				end();
			}
		}
		if (message.stopReason === "error" || message.stopReason === "aborted") {
			end();
		}
	}
	return groups;
}

export function recaps(deps: RecapsDeps) {
	const { models, model, closing, logFailure, calls } = deps;

	/** Whether the person who pays for the turn that `message` of conversation `id` started is being removed. */
	async function payerLeaves(id: ConversationId, message: EntryRecord | undefined): Promise<boolean> {
		const payer = deps.messages.payerOf(message, threadOwner(await deps.threadOf(id)));
		return payer !== undefined && (await deps.leaving(payer));
	}

	/**
	 * Name each group of steps in a turn that has just been answered, from its message (`from`) to its answer (`to`):
	 * one recap request per group of at least GROUP_MIN steps (`stepGroups`), its phrase written as a
	 * `conversations.steps-recap` entry, which the transcript snapshot then carries to the page. A failed request is only
	 * logged, and the group keeps naming its latest step; the entry's request ID makes it land once. The requests go one
	 * after the other, for a long turn longer than a removal waits (LATE_MS in `removal.ts`): none is asked for once the
	 * person it would be charged to is being removed.
	 */
	async function recapTurn(conversation: Conversation, from: EntryId, to: EntryId, language: Language) {
		const read = await turnEntries(conversation, from, to);
		// A message steered into the run starts a turn of its own on the page, which its own submission recaps.
		const next = read.findIndex((entry) => entry.id !== from && isMessageEntry(entry));
		for (const steps of stepGroups(next === -1 ? read : read.slice(0, next), calls)) {
			const first = steps[0];
			if (first === undefined || steps.length < GROUP_MIN) {
				continue;
			}
			const group = groupId(first.id);
			const signal = AbortSignal.any([closing, AbortSignal.timeout(RECAP_TIMEOUT_MS)]);
			try {
				// Asked each time, since a conversation handed on has another owner.
				if (await payerLeaves(conversation.id, read[0])) {
					return;
				}
				// The turn's writer pays for its recap, whoever writes in the conversation since.
				const charged = deps.chargeRecap(conversation.id, from);
				const text = await generateRecap(
					models,
					model,
					recapRequest(
						steps.map(({ step }) => step),
						language,
						deps.clockTool,
					),
					signal,
					charged,
				);
				if (text === undefined) {
					continue;
				}
				await conversation.submit(
					{
						type: "write",
						requestId: `recap:${group}`,
						entry: { kind: RECAP, data: { group, text } satisfies RecapData },
					},
					context,
				);
			} catch (error) {
				logFailure(`recapping ${group} in conversation ${conversation.id} failed`, error);
			}
		}
	}

	return { recapTurn };
}
