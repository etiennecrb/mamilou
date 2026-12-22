// Questions to the person: an ask_user call shows as a card, open until the person answers or writes something else,
// and the answer is their next message, which the model reads as text.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ToolCall } from "@earendil-works/pi-ai";
import type { Conversation } from "@earendil-works/pi-durable";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-ask-"));
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { viewState } = await import("../src/agent/transcript.ts");

/** Every request in these tests is the owner's, as without Cloudflare Access. */
const OWNER = "me@localhost";

const { ANSWER, ASK_TOOL, answersOf, answerText, questionsOf } = await import("../src/agent/ask.ts");
const { Entries, isBusy } = await import("../src/ui/chat.tsx");
const { Live } = await import("../src/ui/live.tsx");

let nextId = 1;
const user = (text: string) => ({
	id: nextId++,
	kind: "pi.user",
	model: [{ role: "user", content: text, timestamp: 0 }],
});
const room = {
	question: "Which room first?",
	options: [{ label: "Kitchen", description: "The most used" }, { label: "Bathroom" }, { label: "Living room" }],
};
const days = { question: "Which days?", options: [{ label: "Saturday" }, { label: "Sunday" }], multiSelect: true };
const ask = (id: string, questions: unknown[]) => ({ type: "toolCall", id, name: ASK_TOOL, arguments: { questions } });
const response = (parts: unknown[], stopReason = "toolUse") => ({
	id: nextId++,
	kind: "pi.assistant",
	model: [
		{ role: "assistant", content: parts, stopReason, usage: {}, api: "x", provider: "x", model: "x", timestamp: 0 },
	],
});
const result = (callId: string, isError = false) => ({
	id: nextId++,
	kind: "pi.tool-result",
	model: [
		{ role: "toolResult", toolCallId: callId, toolName: ASK_TOOL, content: [{ type: "text", text: "ok" }], isError },
	],
});
const answer = (call: string, answers: unknown[]) => ({
	id: nextId++,
	kind: ANSWER,
	data: { call, answers },
	model: [{ role: "user", content: "…", timestamp: 0 }],
});
const view = (entries: unknown[], docs: Record<string, unknown> = {}) =>
	// biome-ignore lint/suspicious/noExplicitAny: test fixtures stand in for Pi Durable's records
	({ conversation: { id: 3 }, entries, docs }) as any;
const html = async (node: { toString(): string | Promise<string> }) => String(await node.toString());

test("a call's questions are read with care: whatever is not a question or an option is left out", () => {
	assert.deepEqual(questionsOf(undefined), []);
	assert.deepEqual(questionsOf({ questions: "no" }), []);
	assert.deepEqual(
		questionsOf({
			questions: [
				{ question: "  Which room first? ", options: [{ label: " Kitchen ", description: " " }, { label: "" }, 3] },
				{ question: "" },
				// A call still being written: its options are not there yet.
				{ question: "Which days?", multiSelect: true },
			],
		}),
		[
			{ question: "Which room first?", options: [{ label: "Kitchen" }], multiSelect: false },
			{ question: "Which days?", options: [], multiSelect: true },
		],
	);
});

test("an answer keeps one option where only one may be picked, and leaves out options the card never offered", () => {
	const questions = questionsOf({ questions: [room, days] });
	assert.deepEqual(
		answersOf(questions, {
			picked: [
				[2, 0],
				[1, 0, 1, 7],
			],
			texts: ["", " evenings "],
		}),
		[
			{ question: "Which room first?", picked: ["Kitchen"], text: "" },
			{ question: "Which days?", picked: ["Saturday", "Sunday"], text: "evenings" },
		],
	);
	assert.equal(answersOf(questions, { picked: [[9], []], texts: [" ", ""] }), undefined);
});

test("the model reads each question quoted, then the person's answer to it", () => {
	assert.equal(
		answerText([
			{ question: "Which room first?", picked: ["Kitchen"], text: "" },
			{ question: "Which days?\nBoth?", picked: ["Saturday", "Sunday"], text: "mornings only" },
			{ question: "Anything else?", picked: [], text: "" },
		]),
		"> Which room first?\nKitchen\n\n> Which days?\n> Both?\nSaturday, Sunday\nmornings only\n\n> Anything else?\n(no answer)",
	);
});

test("a lone question with one answer offers its options as buttons that send it, and a field for one's own", async () => {
	const out = await html(
		Entries({ view: view([user("plan the cleaning"), response([ask("c1", [room])]), result("c1")]), language: "en" }),
	);
	assert.match(out, /<div class="ask" id="question-c1">/);
	// Each option sends the card's form with its position; the words typed go in a form of their own.
	assert.match(
		out,
		/<form data-ask="true" hx-post="\/c\/3\/answers" hx-swap="none"><input type="hidden" name="call" value="c1"\/><fieldset class="ask-question"><legend class="ask-title">Which room first\?<\/legend>/,
	);
	assert.match(
		out,
		/<button class="ask-option" type="submit" name="q0" value="0" aria-keyshortcuts="1">.*?Kitchen.*?The most used.*?<span class="ask-key" aria-hidden="true">1<\/span><\/button>/,
	);
	assert.match(out, /<button class="ask-option" type="submit" name="q0" value="2" aria-keyshortcuts="3">/);
	assert.doesNotMatch(out, /ask-progress/, "a lone question has no place among others");
	assert.match(
		out,
		/<form class="ask-own" data-ask="true" hx-post="\/c\/3\/answers".*?name="t0" placeholder="Something else…"/,
	);
	assert.ok(!out.includes('type="radio"'));
	// A question is not a step of the work.
	assert.ok(!out.includes('class="activity"'));
});

test("several questions, or one with several answers, make one form with one Send", async () => {
	const out = await html(
		Entries({ view: view([user("plan"), response([ask("c2", [room, days])]), result("c2")]), language: "fr" }),
	);
	assert.equal(out.match(/<form /g)?.length, 1);
	assert.match(out, /<input class="input" type="radio" name="q0" value="1" aria-keyshortcuts="2"\/>/);
	assert.match(out, /<input class="input" type="checkbox" name="q1" value="0" aria-keyshortcuts="1"\/>/);
	// Each question says where it is among them, in its legend.
	assert.match(out, /<legend class="ask-title"><span class="ask-progress">1 sur 2<\/span>Which room first\?<\/legend>/);
	assert.match(out, /<span class="ask-progress">2 sur 2<\/span>/);
	const english = await html(
		Entries({ view: view([user("plan"), response([ask("c2", [room, days])]), result("c2")]), language: "en" }),
	);
	assert.match(english, /<span class="ask-progress">1 of 2<\/span>/);
	assert.match(out, /<p class="ask-hint">Plusieurs choix possibles<\/p>/);
	assert.match(out, /name="t1" placeholder="Autre chose…" aria-label="Ta propre réponse"/);
	assert.match(
		out,
		/<button class="btn" data-size="sm" type="submit" data-ask-send="true" disabled="">Envoyer<\/button>/,
	);
});

test("an answered card is a record of what it offered, the picked options ticked, and the answer is the person's bubble", async () => {
	const out = await html(
		Entries({
			view: view([
				user("plan"),
				response([ask("c3", [room, days])]),
				result("c3"),
				answer("c3", [
					{ question: "Which room first?", picked: ["Bathroom"], text: "" },
					{ question: "Which days?", picked: [], text: "" },
				]),
			]),
			language: "en",
		}),
	);
	assert.ok(!out.includes("<form"));
	assert.match(out, /<div class="ask" id="question-c3" data-state="closed">/);
	assert.match(
		out,
		/<li data-picked="true"><span class="ask-mark"><svg.*?<\/svg><\/span><span>Bathroom<span class="sr-only"> \(your answer\)<\/span><\/span><\/li>/,
	);
	assert.match(out, /<li><span class="ask-mark"><\/span><span>Kitchen<\/span><\/li>/);
	// Two questions: each answer under its question, and a question left blank says so.
	assert.match(
		out,
		/<div class="own-message[^"]*"><div class="bubble-own"><div class="space-y-2"><div><div class="text-xs opacity-80">Which room first\?<\/div><div class="whitespace-pre-wrap break-words">Bathroom<\/div><\/div><div><div class="text-xs opacity-80">Which days\?<\/div><div class="whitespace-pre-wrap break-words">No answer<\/div>/,
	);
});

test("a message written instead of an answer closes the card, and a question whose call failed is a failed step", async () => {
	const written = await html(
		Entries({
			view: view([user("plan"), response([ask("c4", [room])]), result("c4"), user("actually, never mind")]),
			language: "en",
		}),
	);
	assert.ok(!written.includes("<form"));
	assert.match(written, /data-state="closed"/);

	const failed = await html(
		Entries({ view: view([user("plan"), response([ask("c5", [room])]), result("c5", true)]), language: "en" }),
	);
	assert.ok(!failed.includes('class="ask"'));
	assert.match(
		failed,
		/<span class="activity-label">Asking you a question<\/span>.*?<span class="badge" data-variant="destructive">error/,
	);
});

test("a card the model is still writing shows in the live part as it comes, with nothing to answer yet", async () => {
	const partial = {
		role: "assistant",
		content: [
			{ type: "toolCall", id: "c6", name: ASK_TOOL, arguments: { questions: [{ question: "Which room first?" }] } },
		],
		timestamp: 0,
	};
	const out = await html(
		Live({
			view: view([user("plan")], { "pi.live": { run: { taskId: 1, inputs: [] }, generation: { message: partial } } }),
			language: "en",
		}),
	);
	assert.match(
		out,
		/<div class="ask" id="question-c6" data-state="closed"><div class="ask-question"><p class="ask-title">Which room first\?<\/p><ul class="ask-asked"><\/ul>/,
	);
	assert.ok(!out.includes("<form"));
});

/** Waits until the conversation is idle with `done` true of its transcript, polling the committed view. */
async function settled(conversation: Conversation, done: (entries: readonly { kind: string }[]) => boolean) {
	const deadline = Date.now() + 15_000;
	while (Date.now() < deadline) {
		const view = await viewState(conversation, context);
		try {
			if (!isBusy(view.value) && done(view.value.entries)) {
				return view.value;
			}
		} finally {
			view.dispose();
		}
		await sleep(50);
	}
	assert.fail("the dev model did not settle within 15 s");
}

/** The ask_user call in a transcript. */
function askedIn(entries: readonly { model?: readonly { role: string; content?: unknown }[] }[]): ToolCall {
	for (const entry of entries) {
		for (const message of entry.model ?? []) {
			if (message.role === "assistant" && Array.isArray(message.content)) {
				const call = message.content.find((part: ToolCall) => part.type === "toolCall" && part.name === ASK_TOOL);
				if (call !== undefined) {
					return call;
				}
			}
		}
	}
	assert.fail("no ask_user call");
}

test("the assistant's question ends its turn, and the card's answer is the next message, sent once", async () => {
	const agent = await openAgent();
	let conversation: Conversation | undefined;
	try {
		conversation = await agent
			.as(OWNER)
			.get(await agent.as(OWNER).start({ text: "ask me where to start", files: [] }, "ask-start", "en"));
		assert.ok(conversation);
		// The run ends on the call's result, with no request after it: the card waits for the person, idle.
		const asked = await settled(conversation, (entries) => entries.some((entry) => entry.kind === "pi.tool-result"));
		assert.equal(asked.entries.at(-1)?.kind, "pi.tool-result");
		const call = askedIn(asked.entries);
		const row = async () => (await agent.as(OWNER).list("en")).find((chat) => chat.id === conversation?.id);
		assert.deepEqual(
			{ running: (await row())?.running, waiting: (await row())?.waiting },
			{ running: false, waiting: true },
			"the sidebar marks a thread whose question waits",
		);
		assert.match(await html(Entries({ view: asked, language: "en" })), /<form data-ask="true"/);

		// Nothing picked is no answer; an unknown call is no open question.
		assert.equal(await agent.as(OWNER).answer(conversation, call.id, { picked: [], texts: [" "] }, "en"), "empty");
		assert.equal(await agent.as(OWNER).answer(conversation, "nope", { picked: [[0]], texts: [] }, "en"), "closed");

		assert.equal(await agent.as(OWNER).answer(conversation, call.id, { picked: [[1]], texts: [] }, "en"), "sent");
		// A second tap, or a retried POST, finds the answer already sent.
		assert.equal(await agent.as(OWNER).answer(conversation, call.id, { picked: [[0]], texts: [] }, "en"), "sent");

		const answered = await settled(conversation, (entries) => entries.at(-1)?.kind === "pi.assistant");
		assert.equal(answered.entries.filter((entry) => entry.kind === ANSWER).length, 1);
		assert.equal((await row())?.waiting, false);
		const out = await html(Entries({ view: answered, language: "en" }));
		assert.ok(!out.includes("<form"));
		assert.match(out, /<li data-picked="true"><span class="ask-mark"><svg.*?<\/svg><\/span><span>Bathroom/);
		// The model read the question and the answer as text.
		assert.match(out, /Noted:.*?Which room should we start with\?.*?Bathroom/s);
	} finally {
		await conversation?.abort(context);
		await agent.close();
	}
});

test("a message written instead closes the question: the card no longer takes an answer, nor the sidebar marks it", async () => {
	const agent = await openAgent();
	let conversation: Conversation | undefined;
	try {
		conversation = await agent
			.as(OWNER)
			.get(await agent.as(OWNER).start({ text: "ask me several questions", files: [] }, "ask-instead", "en"));
		assert.ok(conversation);
		const asked = await settled(conversation, (entries) => entries.some((entry) => entry.kind === "pi.tool-result"));
		const call = askedIn(asked.entries);
		assert.equal(questionsOf(call.arguments).length, 2);
		await agent
			.as(OWNER)
			.send(conversation, { text: "let's do it another day", files: [] }, "ask-instead-message", "en");
		assert.equal(
			await agent.as(OWNER).answer(conversation, call.id, { picked: [[0], [1]], texts: [] }, "en"),
			"closed",
		);
		await settled(conversation, (entries) => entries.at(-1)?.kind === "pi.assistant");
		assert.equal((await agent.as(OWNER).list("en")).find((chat) => chat.id === conversation?.id)?.waiting, false);
	} finally {
		await conversation?.abort(context);
		await agent.close();
	}
});
