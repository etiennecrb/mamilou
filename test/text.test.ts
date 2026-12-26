// The text helpers: what a line, a title or a name keeps when it is cut to a length.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanRoutineTitle, TITLE_MAX } from "../src/extensions/routines/routines.ts";
import { cut, oneLine } from "../src/shared/text.ts";

/** One emoji, which a string counts as two characters. */
const PARTY = "🎉";

test("a text cut to a length never ends in half an emoji", () => {
	assert.equal(cut(`abc${PARTY} party`, 5), `abc${PARTY}…`, "one that fits stays");
	assert.equal(cut(`abc${PARTY} party`, 4), "abc…", "one the cut falls in goes whole");
	assert.equal(cut(`${PARTY}${PARTY}${PARTY}`, 3, true), `${PARTY}…`);
	assert.equal(oneLine(`  abc\n${PARTY}${PARTY}`, 5), "abc…");
	const name = "x".repeat(TITLE_MAX - 1);
	assert.equal(cleanRoutineTitle(`${name}${PARTY}`), name, "a name is cut without an ellipsis");
});
