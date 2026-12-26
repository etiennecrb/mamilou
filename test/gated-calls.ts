// A model that makes the calls a test asks for, through Pi Durable: what holds a call before it runs (`gate.ts`) is
// between the model and the tool, so a test that called the tool itself would go round it. A call waits on its card or
// has its result, and a card takes its answer as the app gives it.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { contentText, type Models, type TranscriptContext } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {
	AgentDoc,
	type ConversationId,
	type Extension,
	type Harness,
	type JsonObject,
} from "@earendil-works/pi-durable";
import { type ApprovalAnswer, type AskedCall, AskedCalls } from "../src/extensions/approvals/cards.ts";
import { type Decisions, decisions } from "../src/extensions/approvals/decisions.ts";
import { allowTool } from "../src/extensions/approvals/modes.ts";
import { plain } from "../src/shared/stored.ts";

/** What a call gave: its result, or the card it waits on, with what that shows. */
export type Called = { text: string; isError: boolean; card: AskedCall["details"] | undefined };

/** The models of a Harness whose every message is a call, written by `GatedCalls.call`. */
export function callingModels(): Models {
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	// A message that asks for a call gets it, its result the end of the turn.
	const answer = ({ messages }: TranscriptContext) => {
		const last = messages.at(-1);
		if (last?.role !== "user") {
			return fauxAssistantMessage("Done.");
		}
		const { tool, args, id } = JSON.parse(contentText(last.content)) as { tool: string; args: JsonObject; id: string };
		return fauxAssistantMessage(fauxToolCall(tool, args, { id }), { stopReason: "toolUse" });
	};
	faux.setResponses(Array.from({ length: 200 }, () => answer));
	return models;
}

export type GatedCalls = ReturnType<typeof gatedCalls>;

/**
 * The calls of the conversations of `harness()`, opened with `callingModels`, and the answers to their cards. They have
 * the extensions the Harness opened with, and `extensions`, installed since.
 */
export function gatedCalls(harness: () => Harness, extensions: () => Extension[] = () => []) {
	let calls = 0;
	let made: Decisions | undefined;
	const deciding = () => {
		made ??= decisions({
			harness: harness(),
			now: () => 1,
			rules: {},
			withheld: async () => false,
			allowTool: (tx, id, tool, person) => allowTool(tx, id, tool, { by: person, at: 1 }),
			answered: () => {},
		});
		return made;
	};

	/** What call `call` of conversation `id` gave, once it ended or waits. */
	async function outcome(id: ConversationId, call: string): Promise<Called> {
		const conversation = await harness().conversation(id, context);
		assert.ok(conversation);
		for (const deadline = Date.now() + 10_000; ; ) {
			if ((await deciding().open(id)).has(call)) {
				const details = (await harness().snapshot(AskedCalls, id, context))?.calls[call]?.details;
				return { text: "", isError: false, card: details };
			}
			const { items } = await conversation.entries({ order: "descending" }, 20, undefined, context);
			const result = items
				.flatMap((entry) => entry.model ?? [])
				.find((message) => message.role === "toolResult" && message.toolCallId === call);
			if (result?.role === "toolResult") {
				await conversation.waitForIdle(context);
				return { text: contentText(result.content), isError: result.isError, card: undefined };
			}
			assert.ok(Date.now() < deadline, `call ${call} ended or waits within 10 s`);
			await sleep(2);
		}
	}

	return {
		/** Keep the card of a call, as the gate asks (`GateDeps.asked`). */
		asked: ((call) => deciding().asked(call)) satisfies Decisions["asked"],
		/** Have the model of conversation `id` call `tool` with `args`. */
		async call(id: ConversationId, tool: string, args: JsonObject, call = `call-${++calls}`): Promise<Called> {
			const conversation = await harness().conversation(id, context);
			assert.ok(conversation);
			await conversation.configure(
				{ model: { provider: "faux", modelId: "faux-1" }, extensions: { add: extensions() } },
				context,
			);
			// Loaded, as `tool_search` loads one the model is not offered from the start.
			await conversation.commit(async (tx) => {
				const agent = await tx.doc(AgentDoc, id);
				agent.modelTools = { ...plain(agent.modelTools ?? {}), add: [tool] };
			}, context);
			const content = JSON.stringify({ tool, args, id: call });
			// A message closes the cards open there, as the app's do (`messaging.ts`).
			await conversation.commit(async (tx) => {
				(await deciding().closing(tx, id))?.close();
				await conversation.admit(tx, { type: "input", content, requestId: call, whenBusy: "steer" });
			}, context);
			await deciding().wake(id);
			return outcome(id, call);
		},
		/** Answer the card of call `call` of `tool` as `person`: what the call gave then. */
		async answer(id: ConversationId, call: string, tool: string, said: ApprovalAnswer, person = "ann@family") {
			const conversation = await harness().conversation(id, context);
			assert.ok(conversation);
			assert.equal(await deciding().decide(conversation, call, tool, said, undefined, person), "sent");
			return outcome(id, call);
		},
	};
}
