// When the app starts what a failed run left waiting (`left-queued.ts`): the order of it alone, which an app that opens
// rarely shows. What starts, and for whom, is tested in the app (`approvals.test.ts`).
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { type CommitPublication, type ConversationId, type Harness, LiveDoc } from "@earendil-works/pi-durable";
import { leftQueued } from "../src/agent/left-queued.ts";

test("what a failed run left waits for the answers to be watched after a start; what was moved up into it then goes back in the queue, and the rest waits for the failure to be told", async () => {
	const id = 1 as ConversationId;
	const failed = { runFailure: { inputs: [7] } };
	const told = Promise.withResolvers<void>();
	const steps: string[] = [];
	let commit: (publication: CommitPublication) => void = () => {};
	const left = leftQueued({
		harness: {
			snapshot: async () => failed,
			commit: async () => void steps.push("putting back"),
		} as unknown as Harness,
		onCommit: (listener) => {
			commit = listener;
		},
		reported: async (ids) => {
			steps.push(`telling ${ids.join()}`);
			await told.promise;
		},
		start: async () => {
			steps.push("started");
		},
		logFailure: (what, error) => assert.fail(`${what}: ${error}`),
	});
	const record = { kind: LiveDoc.definition.kind };
	const change = { type: "document", kind: "change", conversationId: id, record, value: failed };
	commit({ changes: [change] } as unknown as CommitPublication);
	await turn();
	assert.deepEqual(steps, [], "a run a restart carried on failed before its answer was watched");
	await left.resume([]);
	await turn();
	assert.deepEqual(steps, ["putting back", "telling 7"]);
	told.resolve();
	await turn();
	assert.deepEqual(steps, ["putting back", "telling 7", "started"]);
});
