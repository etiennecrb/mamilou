// A priced faux model for the tests of what the family's usage costs (`usage.test.ts`): the dev model (`dev-model.ts`)
// under three names, one for each role of MODELS, each answer costing the price set for its name. pi-ai's faux provider
// always reports a cost of 0, even for a scripted usage, so the answer's cost is set here as it leaves the stream, as
// a real provider's would be from the catalog. Every priced answer is logged with what it was for: what the ledger
// records can be held to that log.
import { type AssistantMessage, contentText, type Provider } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { devModelProvider } from "../src/agent/dev-model.ts";
import { TOOL_LABEL_PROMPT } from "../src/agent/tool-labels.ts";
import { GUARD_PROMPT } from "../src/extensions/approvals/guard.ts";
import { CONNECTOR_SENTENCE_PROMPT } from "../src/extensions/connectors/connector-sentence.ts";
import { RECAP_PROMPT } from "../src/extensions/conversations/recap.ts";
import { TITLE_PROMPT } from "../src/extensions/conversations/title.ts";
import { FILE_DESCRIPTION_PROMPT } from "../src/extensions/library/describing.ts";
import { SUMMARY_PROMPT } from "../src/extensions/notes/project-summary.ts";
import type { OneShotKind } from "../src/extensions/usage/usage-model.ts";
import { type BuiltModels, entriesOf } from "../src/shared/models.ts";

/** What each answer costs, in dollars, by the dev model's name: sums of these are exact in binary. */
export const PRICES = { "faux-chat": 0.25, "faux-judge": 0.0625, "faux-quick": 0.03125 } as const;

/** One answer the model priced: its model as `provider/model`, what it was for, and its cost. */
export type Priced = { model: string; kind: OneShotKind | "conversation"; cost: number };

/** What a request is for, from its system prompt. */
function kindOf(system: string): Priced["kind"] {
	const prompts: [string, OneShotKind][] = [
		[GUARD_PROMPT, "guard"],
		[TITLE_PROMPT, "title"],
		[RECAP_PROMPT, "recap"],
		[TOOL_LABEL_PROMPT, "labels"],
		[CONNECTOR_SENTENCE_PROMPT, "connector"],
		[FILE_DESCRIPTION_PROMPT, "description"],
		[SUMMARY_PROMPT, "summary"],
	];
	return prompts.find(([prompt]) => system.includes(prompt))?.[1] ?? "conversation";
}

/**
 * The models of MODELS for `openAgent`, its `chat` entry the default, `judge` the guard and `quick` the light one,
 * each answer costing `prices` of its name; `priced`, every answer that cost something, in the order it ended; and
 * `asking`, how many requests are under way. An answer that ends in an error costs nothing, as most providers bill
 * none.
 */
export function costlyModels(prices: Record<keyof typeof PRICES, number> = PRICES): BuiltModels & {
	priced: Priced[];
	asking: () => number;
} {
	const priced: Priced[] = [];
	let asking = 0;
	const dev = devModelProvider(Object.keys(prices));
	const costly: Provider = {
		...dev,
		streamSimple: (model, transcript, options) => {
			const system = transcript.messages.find((message) => message.role === "system");
			const kind = kindOf(system === undefined ? "" : contentText(system.content));
			const cost = prices[model.id as keyof typeof PRICES] ?? 0;
			const inner = dev.streamSimple(model, transcript, options);
			const outer = createAssistantMessageEventStream();
			asking += 1;
			void (async () => {
				for await (const event of inner) {
					if (event.type !== "done") {
						outer.push(event);
						continue;
					}
					const message: AssistantMessage = {
						...event.message,
						usage: {
							...event.message.usage,
							cost: { input: 0, output: cost, cacheRead: 0, cacheWrite: 0, total: cost },
						},
					};
					priced.push({ model: `${message.provider}/${message.model}`, kind, cost });
					outer.push({ ...event, message });
					outer.end(message);
					return;
				}
				outer.end();
			})().finally(() => {
				asking -= 1;
			});
			return outer;
		},
	};
	const models = createModels();
	models.setProvider(costly);
	const resolved = entriesOf(models, {
		models: {
			chat: { model: "faux/faux-chat", thinking: "low" },
			judge: { model: "faux/faux-judge", thinking: "low" },
			quick: { model: "faux/faux-quick", thinking: "low" },
		},
		default: "chat",
		guard: "judge",
		light: "quick",
	});
	return { models, ...resolved, priced, asking: () => asking };
}
