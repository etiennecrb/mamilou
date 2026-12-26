// Extensions whose tools ask the person first, on Pi Durable with the approvals and none of the app, as another
// assistant would put them together: a call the model makes, the card it waits on, and what the answer lets it do.
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { contentText, type JsonObject } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { Extension, HarnessOptions, Storage } from "@earendil-works/pi-durable";
import type { Rule } from "../src/extensions/approvals/approvals-needs.ts";
import { AskedCalls } from "../src/extensions/approvals/cards.ts";
import { type Decisions, decisions } from "../src/extensions/approvals/decisions.ts";
import { approvalGate } from "../src/extensions/approvals/gate.ts";
import { alone } from "./alone-fixture.ts";
import { until } from "./until.ts";

/** `extensions` with their calls held as `rules` say, every mode Always, or by nothing when `gate` is false. */
export async function asking(
	extensions: readonly Extension[],
	rules: Readonly<Record<string, Rule>>,
	{
		gate = true,
		...options
	}: Pick<HarnessOptions, "now" | "setTimer"> & {
		/** What an earlier one stored, to go on from as after a restart. */
		storage?: Storage;
		gate?: boolean;
	} = {},
) {
	let cards: Decisions;
	const approvals = approvalGate({
		tools: extensions.flatMap((extension) => extension.tools ?? []),
		rules,
		mode: () => "always",
		asksWhen: () => undefined,
		ownMode: () => undefined,
		allowedHere: async () => false,
		judge: async () => undefined,
		asked: (call) => cards.asked(call),
	});
	const app = await alone(gate ? [...extensions, approvals] : [...extensions], options);
	cards = decisions({
		harness: app.harness,
		now: () => 7,
		rules,
		withheld: async () => false,
		answered: () => {},
		joinsTurn: async () => () => true,
	});
	return {
		...app,
		/** The card of call `id` of `tool`, which the model makes, once it is open: what it shows. */
		async card(tool: string, args: JsonObject, id = "change"): Promise<JsonObject | undefined> {
			app
				.send([
					fauxAssistantMessage(fauxToolCall(tool, args, { id }), { stopReason: "toolUse" }),
					fauxAssistantMessage("Done."),
				])
				.catch(() => {});
			await until(async () => (await cards.open(app.root.id)).has(id), "the card");
			return (await app.harness.snapshot(AskedCalls, app.root.id, context))?.calls[id]?.details;
		},
		/** The answer of `person` to that card, with what they picked on it. */
		decide: (tool: string, answer: "once" | "refuse", choice?: JsonValue, person = "ann@family", id = "change") =>
			cards.decide(app.root, id, tool, answer, choice, person),
		/** What call `id` gave, once the turn is over. */
		async result(id = "change") {
			await app.root.waitForIdle(context);
			const { items } = await app.root.entries({ order: "ascending" }, 50, undefined, context);
			const result = items
				.flatMap(({ model }) => model ?? [])
				.find((message) => message.role === "toolResult" && message.toolCallId === id);
			assert.ok(result?.role === "toolResult");
			return { text: contentText(result.content), isError: result.isError, details: result.details };
		},
	};
}
