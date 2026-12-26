// The assistant's plan: what an `update_plan` call holds, and which call is the plan.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { PLAN_STEPS_MAX, planOf, stepsOf } from "../src/extensions/plan/plan.ts";

let nextId = 1;
const call = (id: string, args: unknown) => ({
	id: nextId++,
	kind: "pi.assistant",
	model: [
		{
			role: "assistant",
			content: [{ type: "toolCall", id, name: "update_plan", arguments: args }],
			stopReason: "toolUse",
		},
	],
});

test("a plan's steps are read with care: what is not a step is left out, and an unknown status reads as pending", () => {
	assert.deepEqual(stepsOf(undefined), []);
	assert.deepEqual(stepsOf({ steps: "write the report" }), []);
	assert.deepEqual(
		stepsOf({
			steps: [
				{ step: "  Compare\n the prices ", status: "completed" },
				{ step: "", status: "pending" },
				null,
				{ step: "Book the hotel", status: "started" },
				{ status: "in_progress" },
			],
		}),
		[
			{ step: "Compare the prices", status: "completed" },
			{ step: "Book the hotel", status: "pending" },
		],
	);
	const many = Array.from({ length: PLAN_STEPS_MAX + 5 }, (_, index) => ({ step: `Step ${index}`, status: "pending" }));
	assert.equal(stepsOf({ steps: many }).length, PLAN_STEPS_MAX);
	assert.ok(stepsOf({ steps: [{ step: "x".repeat(500), status: "pending" }] })[0]?.step.endsWith("…"));
});

test("the plan is the latest call that did not fail, and a transcript without one has none", () => {
	const entries = [
		call("a", { steps: [{ step: "First", status: "completed" }] }),
		call("b", { steps: [{ step: "Second", status: "in_progress" }] }),
		call("c", { steps: [{ step: "Refused", status: "pending" }] }),
		call("d", { steps: [] }),
	] as unknown as EntryRecord[];
	assert.deepEqual(planOf(entries, new Set(["c"])), [{ step: "Second", status: "in_progress" }]);
	assert.deepEqual(planOf(entries.slice(0, 1), new Set()), [{ step: "First", status: "completed" }]);
	assert.equal(planOf([], new Set()), undefined);
});
