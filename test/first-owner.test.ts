// A conversation from before there were people names nobody: it is the owner's, whoever the settings say that is.
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";

const ANN = "ann@example.org";
process.env.OWNER_EMAIL = ANN;

const { openAgent } = await import("../src/agent/agent.ts");
const { NotYours } = await import("../src/extensions/conversations/conversations.ts");
const { threadFromV2 } = await import("../src/extensions/conversations/threads.ts");

test("a conversation that names nobody is the owner's once the app is open, and nobody else's", async () => {
	const agent = await openAgent();
	try {
		// The conversation a first start makes, before anyone wrote in it.
		const root = 1 as ConversationId;
		assert.equal(await agent.as(ANN).owner(root), ANN);
		await assert.rejects(agent.as("me@localhost").owner(root), NotYours);
		assert.deepEqual(threadFromV2({ pinned: true, visibility: "visible" }).pinnedBy, [ANN]);
	} finally {
		await agent.close();
	}
});
