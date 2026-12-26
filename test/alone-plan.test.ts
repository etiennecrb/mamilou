// The plan on Pi Durable alone, without the app: the model's call is the plan, read from the conversation's entries.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { PLAN_TOOL, planExtension, planOf } from "../src/extensions/plan/plan.ts";
import { alone, textOf } from "./alone-fixture.ts";

test("on its own, the plan extension keeps the steps the model gives, in the conversation", async () => {
	const { root, call, close } = await alone([planExtension()]);
	try {
		const steps = [
			{ step: "Compare the prices", status: "completed" },
			{ step: "Write the report", status: "in_progress" },
		];
		const { result } = await call(PLAN_TOOL, { steps });
		assert.equal(textOf(result), "The person sees the plan: 1 of 2 steps completed.");
		const { items } = await root.entries({ order: "ascending" }, 50, undefined, context);
		assert.deepEqual(planOf(items, new Set()), steps);
	} finally {
		await close();
	}
});
