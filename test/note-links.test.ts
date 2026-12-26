// The links a note has to conversations' pages, in every form Markdown takes: found when they are written, so none goes
// to a page that is not there, and turned into plain text once their conversation is deleted.
import assert from "node:assert/strict";
import { test } from "node:test";
import { linkedConversations, unlinked } from "../src/extensions/notes/note-links.ts";

const linked = (text: string) => [...linkedConversations(text)].sort((a, b) => a - b);

/** Each form of a link to conversation 12, and the same text once it is forgotten. */
const FORMS: [text: string, forgotten: string][] = [
	["[why](/c/12)", "why"],
	['Tea ([why](/c/12 "Why") we like it)', "Tea (why we like it)"],
	["[why](</c/12>) and [when](../c/12#end)", "why and when"],
	["- [ ] Dune, [said here](/c/12)", "- [ ] Dune, said here"],
	["[why][d]\n\n[d]: /c/12", "[why][d]\n\n"],
	["[the plan [v2]](/c/12)", "the plan [v2]"],
	["[the plan\nwe made](/c/12)", "the plan\nwe made"],
	["[a \\] in it](/c/12)", "a \\] in it"],
	["\\\\[why](/c/12)", "\\\\why"],
	["[ ] [one](/c/12), [two](/c/12)", "[ ] one, two"],
	["[one [two](/c/12)](/c/12)", "one two"],
];

test("a link to a conversation is found in every form, and turned into its words once it is forgotten", () => {
	for (const [text, forgotten] of FORMS) {
		assert.deepEqual(linked(text), [12], text);
		assert.equal(unlinked(text, new Set([12])), forgotten);
		assert.equal(unlinked(text, new Set([13])), text, "another's stays");
	}
});

test("what only looks like a link to a conversation is left as it is", () => {
	for (const text of [
		"/c/12",
		"[why](/notes/12)",
		"[why] (/c/12)",
		"why](/c/12)",
		"\\[why](/c/12)",
		"[why\\](/c/12)",
		"[a\n\nb](/c/12)",
	]) {
		assert.deepEqual(linked(text), [], text);
		assert.equal(unlinked(text, new Set([12])), text);
	}
});

test("only the forgotten conversations' links go, and the others keep theirs", () => {
	const text = "[a](/c/1) [b [c]](/c/2) [d](/c/3)\n\n[e]: /c/2\n[f]: /c/3";
	assert.deepEqual(linked(text), [1, 2, 3]);
	assert.equal(unlinked(text, new Set([2])), "[a](/c/1) b [c] [d](/c/3)\n\n\n[f]: /c/3");
	assert.equal(unlinked(text, new Set([1, 2, 3])), "a b [c] d\n\n\n");
});
