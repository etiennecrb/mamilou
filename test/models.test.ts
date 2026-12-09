// Model selection: the thinking level every conversation runs at.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseThinkingLevel } from "../src/agent/models.ts";

test("THINKING_LEVEL is one of pi-ai's levels, and anything else stops the start", () => {
	for (const level of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) {
		assert.equal(parseThinkingLevel(level), level);
	}
	for (const value of ["", "MAX", "maximum", " high"]) {
		assert.throws(() => parseThinkingLevel(value), /THINKING_LEVEL must be one of off, minimal/, value);
	}
});
