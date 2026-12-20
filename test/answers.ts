// What the faux model answered in a conversation, read through the app as its person reads it.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { openAgent } from "../src/agent/agent.ts";

/** The text of the last answer in `person`'s conversation `id`, once its run is over. */
export async function lastAnswer(
	agent: Awaited<ReturnType<typeof openAgent>>,
	person: string,
	id: ConversationId,
): Promise<string> {
	const me = agent.as(person);
	const deadline = Date.now() + 10_000;
	while ((await me.list("en")).find((chat) => chat.id === id)?.running !== false) {
		assert.ok(Date.now() < deadline, "the answer within 10 s");
		await sleep(25);
	}
	const conversation = await me.get(id);
	assert.ok(conversation);
	const entries = (await conversation.entries({ order: "descending" }, 20, undefined, context)).items;
	for (const listed of entries) {
		const message = listed.model?.find((candidate) => candidate.role === "assistant");
		if (message?.role === "assistant") {
			return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
		}
	}
	return "";
}
