// Whether a run that failed says so in the transcript (`endsOnError` in `answer-watch.ts`): when it doesn't, a notice
// says why the message got no answer (`noAnswerText`).
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { endsOnError, noAnswerText } from "../src/agent/answer-watch.ts";

type Entries = Parameters<typeof endsOnError>[0];

const entry = (message: object) => ({ kind: "pi.any", model: [message] });
const MESSAGE = { ...entry({ role: "user" }), kind: "conversations.message" };
const SUMMARY = entry({ role: "user" });
const FAILED = entry({ role: "assistant", stopReason: "error" });
const CALLED = entry({ role: "assistant", stopReason: "toolUse" });
const RESULT = entry({ role: "toolResult" });
const ANSWERED = entry({ role: "assistant", stopReason: "stop" });
const NOTICE = { kind: "app.notice" };

const CASES: [string, object[], boolean][] = [
	["ends on the answer that failed", [MESSAGE, CALLED, RESULT, FAILED], true],
	["ends on it, with a notice after", [MESSAGE, FAILED, NOTICE], true],
	["ends on it, and another person's run started since", [MESSAGE, FAILED, MESSAGE, ANSWERED], true],
	["went on after a failure that was tried again", [MESSAGE, FAILED, CALLED, RESULT], false],
	["went on after a compaction the failure asked for", [MESSAGE, FAILED, SUMMARY, CALLED, RESULT], false],
	["read another message on the way, then failed", [MESSAGE, CALLED, RESULT, MESSAGE, FAILED], true],
	["failed before any answer", [MESSAGE], false],
];

for (const [what, entries, says] of CASES) {
	test(`a run that ${what} ${says ? "says so itself" : "needs a notice"}`, async () => {
		assert.equal(await endsOnError(entries as unknown as Entries), says);
	});
}

test("the notice of a message with no answer says why in words, never by the name of a failure", () => {
	assert.equal(noAnswerText("en", "model_error"), "No answer: the model returned an error.");
	assert.equal(noAnswerText("en", "no_model"), "No answer: its model is no longer offered.");
	assert.equal(noAnswerText("fr", "no_model"), "Pas de réponse : son modèle n’est plus proposé.");
	for (const reason of ["interrupted", "restart_limit"]) {
		assert.equal(noAnswerText("en", reason), "No answer: Mamilou was restarted while answering.");
	}
	for (const reason of ["faulted", "orphaned", "reset", "nothing_to_answer", "one Pi Durable adds later"]) {
		assert.equal(noAnswerText("fr", reason), "Pas de réponse : un problème est survenu.");
	}
});
