// The text helpers: what a line, a title or a name keeps when it is cut to a length.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanRoutineTitle, TITLE_MAX } from "../src/extensions/routines/routines.ts";
import { cut, firstLineOf, oneLine } from "../src/shared/text.ts";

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

test("a notification shows the answer's first line without its Markdown", () => {
	assert.equal(firstLineOf("## **Lyon**, in short\n\nMore."), "Lyon, in short");
	assert.equal(firstLineOf("```js\nconst x = 1;\n```\nThat sets [x](https://example.com)."), "That sets x.");
	assert.equal(firstLineOf("- [ ] buy *bread*\n- milk"), "buy bread");
	assert.equal(firstLineOf("> `snake_case` stays"), "snake_case stays");
	assert.equal(firstLineOf("| a | b |\n|---|---|\n\n---\nAfter the table"), "After the table");
	assert.equal(firstLineOf("\n\n"), undefined);
});
