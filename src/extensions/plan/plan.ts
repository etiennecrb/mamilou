// The assistant's plan for a task of several steps, which the person follows beside the conversation. An
// `update_plan` call gives the whole list each time, every step pending, in progress or completed, and the latest call
// that did not fail is the plan. Nothing is stored beside the transcript: a restart loses nothing, a fork has the plan
// of the entry it starts from, and the panel and the header's count read the transcript like the rest of the page.

import { defineExtension, defineTool, type EntryRecord, type Extension } from "@earendil-works/pi-durable";
import { arr, obj, str, unsafe } from "@earendil-works/pi-schema";
import { oneLine } from "../../shared/text.ts";
import { firstMessage } from "../conversations/steps.ts";

export const PLAN_TOOL = "update_plan";

const STEP_STATUSES = ["pending", "in_progress", "completed"] as const;
type PlanStatus = (typeof STEP_STATUSES)[number];
export type PlanStep = { step: string; status: PlanStatus };

/** How many steps a plan has at most, and how long one is. */
export const PLAN_STEPS_MAX = 12;
const STEP_MAX = 120;

const planTool = defineTool({
	name: PLAN_TOOL,
	description: [
		"Show the person your plan for a task of several steps, beside the conversation, and keep it current as you work.",
		"Use it only when the work takes three steps or more and several tool calls, such as research across sources or",
		"making a document; never for a question you answer at once. Give the whole list every time: mark a step",
		"in_progress as you start it, one at a time, and completed once it is done, and change the list when the plan",
		"changes. Before your final answer, mark every step you did completed. The person sees the plan, so do not repeat",
		"it in your text.",
	].join(" "),
	parameters: obj(
		{
			steps: arr(
				obj(
					{
						step: str({
							description: "What the step does, in a few words, in the person's language: 'Compare the prices'.",
						}),
						status: unsafe<PlanStatus>({ type: "string", enum: [...STEP_STATUSES] }),
					},
					{ open: true },
				),
				{ minItems: 1, maxItems: PLAN_STEPS_MAX },
			),
		},
		{ open: true },
	),
	// Only the model's calls reach the transcript, where the plan is read: a script's call would show nobody.
	callers: ["model"],
	// It only shows what the call holds: running it again shows the same plan.
	replay: "safe",
	execute: async (args) => {
		const done = args.steps.filter((step) => step.status === "completed").length;
		return {
			output: [{ type: "text", text: `The person sees the plan: ${done} of ${args.steps.length} steps completed.` }],
		};
	},
});

/** `update_plan`: every conversation has it. */
export function planExtension(): Extension {
	return defineExtension({ name: "plan", tools: [planTool] });
}

/**
 * The steps in a call's arguments. Read with care: the arguments of a call the Harness refused were never checked, so
 * whatever is not a step is left out, and a status it does not know reads as pending.
 */
export function stepsOf(args: unknown): PlanStep[] {
	const steps = (args as { steps?: unknown } | undefined)?.steps;
	if (!Array.isArray(steps)) {
		return [];
	}
	return steps.slice(0, PLAN_STEPS_MAX).flatMap((item: unknown) => {
		const raw = item as { step?: unknown; status?: unknown } | null;
		const step = typeof raw?.step === "string" ? oneLine(raw.step, STEP_MAX) : "";
		if (step === "") {
			return [];
		}
		const status = STEP_STATUSES.find((known) => known === raw?.status) ?? "pending";
		return [{ step, status }];
	});
}

/**
 * The plan in a transcript: the steps of its latest `update_plan` call whose result is not an error (`failed`, by call
 * id), or `undefined` when there is none. A call still waiting for its result counts: it only shows what it holds.
 */
export function planOf(entries: readonly EntryRecord[], failed: ReadonlySet<string>): PlanStep[] | undefined {
	for (const entry of entries.toReversed()) {
		const message = firstMessage(entry, "assistant");
		for (const part of (message?.content ?? []).toReversed()) {
			if (part.type === "toolCall" && part.name === PLAN_TOOL && !failed.has(part.id)) {
				const steps = stepsOf(part.arguments);
				if (steps.length > 0) {
					return steps;
				}
			}
		}
	}
	return undefined;
}
