// Questions to the person: an ask_user call shows as a card, open until the person answers or writes something else,
// and the answer is its result, which the model reads as text. Before, the call ended its turn, and the answer was the
// person's next message: those transcripts still read as they did.
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolCall } from "@earendil-works/pi-ai";
import type { Conversation } from "@earendil-works/pi-durable";
import { context, openAgent } from "../src/agent/agent.ts";
import { isBusy, withAsked } from "../src/agent/open-cards.ts";
import { viewState } from "../src/extensions/conversations/transcript.ts";
import {
	ANSWER,
	ASK_TOOL,
	Asking,
	answersOf,
	answerText,
	questionsOf,
	REPLIED,
} from "../src/extensions/questions/ask.ts";
import { Entries } from "../src/ui/chat.tsx";
import { Live } from "../src/ui/live.tsx";
import { until } from "./until.ts";

/** Every request in these tests is the owner's, as without Cloudflare Access. */
const OWNER = "me@localhost";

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
/** The documents of a turn that waits on question `call`. */
const waiting = (call: string) => ({
	"pi.live": {
		run: { taskId: 1, inputs: [] },
		tools: [{ callId: call, name: ASK_TOOL, status: "sleeping", taskId: 2 }],
	},
	[Asking.definition.kind]: { call: "", calls: { [call]: { task: 2, questions: [] } } },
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
		Entries({ view: view([user("plan the cleaning"), response([ask("c1", [room])])], waiting("c1")), language: "en" }),
	);
	assert.match(out, /<div class="ask" id="question-c1">/);
	// Each option sends the card's form with its position; the words typed go in a form of their own.
	assert.match(
		out,
		/<form data-ask="true" data-refusal="" hx-post="\/c\/3\/answers" hx-swap="none"><input type="hidden" name="call" value="c1"\/><fieldset class="ask-question"><legend class="ask-title">Which room first\?<\/legend>/,
	);
	assert.match(
		out,
		/<button class="ask-option" type="submit" name="q0" value="0" aria-keyshortcuts="1">.*?Kitchen.*?The most used.*?<span class="ask-key" aria-hidden="true">1<\/span><\/button>/,
	);
	assert.match(out, /<button class="ask-option" type="submit" name="q0" value="2" aria-keyshortcuts="3">/);
	assert.doesNotMatch(out, /ask-progress/, "a lone question has no place among others");
	assert.match(
		out,
		/<form class="ask-own" data-ask="true" data-refusal="" hx-post="\/c\/3\/answers".*?name="t0" placeholder="Something else…"/,
	);
	assert.ok(!out.includes('type="radio"'));
	// A question is not a step of the work.
	assert.ok(!out.includes('class="activity"'));
});

test("several questions, or one with several answers, make one form with one Send", async () => {
	const out = await html(
		Entries({ view: view([user("plan"), response([ask("c2", [room, days])])], waiting("c2")), language: "fr" }),
	);
	assert.equal(out.match(/<form /g)?.length, 1);
	assert.match(out, /<input class="input" type="radio" name="q0" value="1" aria-keyshortcuts="2"\/>/);
	assert.match(out, /<input class="input" type="checkbox" name="q1" value="0" aria-keyshortcuts="1"\/>/);
	// Each question says where it is among them, in its legend.
	assert.match(out, /<legend class="ask-title"><span class="ask-progress">1 sur 2<\/span>Which room first\?<\/legend>/);
	assert.match(out, /<span class="ask-progress">2 sur 2<\/span>/);
	const english = await html(
		Entries({ view: view([user("plan"), response([ask("c2", [room, days])])], waiting("c2")), language: "en" }),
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
		/<div [^>]*class="own-message[^"]*"><div class="bubble-own"><div class="space-y-2"><div><div class="text-xs opacity-80">Which room first\?<\/div><div class="whitespace-pre-wrap break-words">Bathroom<\/div><\/div><div><div class="text-xs opacity-80">Which days\?<\/div><div class="whitespace-pre-wrap break-words">No answer<\/div>/,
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

	// One that ended its turn, as they did before: nothing waits for its answer any more.
	const old = await html(
		Entries({ view: view([user("plan"), response([ask("c4", [room])]), result("c4")]), language: "en" }),
	);
	assert.ok(!old.includes("<form"));
	assert.match(old, /id="question-c4" data-state="closed"/);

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

/** The conversation as `me` sees it, once its turn is over or waits on a card, and `done` of its transcript. */
async function settled(me: Me, conversation: Conversation, done: (entries: readonly { kind: string }[]) => boolean) {
	let shown: ReturnType<typeof withAsked> | undefined;
	await until(async () => {
		const state = await viewState(conversation, context);
		try {
			const page = withAsked(state.value, await me.asked(conversation.id));
			shown = !isBusy(page) && done(page.entries) ? page : undefined;
			return shown !== undefined;
		} finally {
			state.dispose();
		}
	}, "the turn");
	assert.ok(shown);
	return shown as typeof shown & ReturnType<typeof view>;
}

type Me = ReturnType<Awaited<ReturnType<typeof openAgent>>["as"]>;

/** Starts a conversation of `me` that says `text`, whose turn then waits on a question, and that question's call. */
async function asked(me: Me, text: string) {
	const conversation = await me.get(await me.start({ text, files: [] }, `ask-${text}`, "en"));
	assert.ok(conversation);
	await until(async () => (await row(me, conversation)).waiting, "the question");
	const shown = await settled(me, conversation, () => true);
	const call = (shown.entries as { model?: readonly { role: string; content?: unknown }[] }[])
		.flatMap((entry) => entry.model ?? [])
		.flatMap((message) => (message.role === "assistant" ? (message.content as ToolCall[]) : []))
		.find((part) => part.type === "toolCall" && part.name === ASK_TOOL);
	assert.ok(call);
	return { conversation, shown, call };
}

/** What the sidebar says of `conversation`. */
async function row(me: Me, conversation: Conversation) {
	const chat = (await me.list("en")).find((listed) => listed.id === conversation.id);
	return { running: chat?.running === true, waiting: chat?.waiting === true };
}

test("the assistant's question waits in its turn, and the card's answer is its result, given once", async () => {
	const agent = await openAgent();
	const me = agent.as(OWNER);
	try {
		const { conversation, shown, call } = await asked(me, "ask me where to start");
		// The turn waits for the person, with no result yet and nothing that runs.
		assert.equal(shown.entries.at(-1)?.kind, "pi.assistant");
		assert.deepEqual(await row(me, conversation), { running: false, waiting: true }, "the sidebar marks the thread");
		assert.match(await html(Entries({ view: shown, language: "en" })), /<form data-ask="true"/);

		// Nothing picked is no answer; an unknown call is no open question.
		assert.equal(await me.answer(conversation, call.id, { picked: [], texts: [" "] }), "empty");
		assert.equal(await me.answer(conversation, "nope", { picked: [[0]], texts: [] }), "closed");

		assert.equal(await me.answer(conversation, call.id, { picked: [[1]], texts: [] }), "sent");
		// A second tap, or a retried POST, finds the answer already sent.
		assert.equal(await me.answer(conversation, call.id, { picked: [[0]], texts: [] }), "sent");

		const answered = await settled(me, conversation, (entries) => entries.at(-1)?.kind === "pi.assistant");
		assert.equal(answered.entries.filter((entry: { kind: string }) => entry.kind === REPLIED).length, 1);
		assert.deepEqual(await row(me, conversation), { running: false, waiting: false });
		const out = await html(Entries({ view: answered, language: "en" }));
		assert.ok(!out.includes("<form"));
		assert.match(out, /<li data-picked="true"><span class="ask-mark"><svg.*?<\/svg><\/span><span>Bathroom/);
		// The answer is the person's bubble, and the turn goes on under it: the model read the question and the answer.
		assert.match(out, /<div class="bubble-own">.*?Bathroom.*?Noted:.*?Which room should we start with\?.*?Bathroom/s);
	} finally {
		await agent.close();
	}
});

test("a message written instead closes the question: the card no longer takes an answer, nor the sidebar marks it", async () => {
	const agent = await openAgent();
	const me = agent.as(OWNER);
	try {
		const { conversation, call } = await asked(me, "ask me several questions");
		assert.equal(questionsOf(call.arguments).length, 2);
		await me.send(conversation, { text: "let's do it another day", files: [] }, "ask-instead-message", "en");
		assert.equal(await me.answer(conversation, call.id, { picked: [[0], [1]], texts: [] }), "closed");
		const shown = await settled(me, conversation, (entries) => entries.at(-1)?.kind === "pi.assistant");
		assert.equal((await row(me, conversation)).waiting, false);
		assert.match(await html(Entries({ view: shown, language: "en" })), /id="question-[^"]*" data-state="closed"/);
	} finally {
		await agent.close();
	}
});

test("in a shared conversation, the model reads who answered, and a branch made at the question shows it closed", async () => {
	const agent = await openAgent();
	const me = agent.as(OWNER);
	try {
		const { conversation, shown, call } = await asked(me, "ask me where to start");
		const answerEntry = shown.entries.at(-1);
		assert.ok(answerEntry);
		const branched = await me.get(await me.branch(conversation, answerEntry.id));
		assert.ok(branched);
		const there = await settled(me, branched, () => true);
		assert.match(await html(Entries({ view: there, language: "en" })), /id="question-[^"]*" data-state="closed"/);
		assert.equal(await me.answer(branched, call.id, { picked: [[0]], texts: [] }), "closed");

		await me.share(conversation.id, true);
		const zoe = agent.as("zoe@family");
		const theirs = await zoe.get(conversation.id);
		assert.ok(theirs);
		assert.equal(await zoe.answer(theirs, call.id, { picked: [[0]], texts: [] }), "sent");
		const answered = await settled(me, conversation, (entries) => entries.at(-1)?.kind === "pi.assistant");
		const read = (answered.entries as { model?: readonly { role: string; content?: { text?: string }[] }[] }[])
			.flatMap((entry) => entry.model ?? [])
			.find((message) => message.role === "toolResult")?.content?.[0]?.text;
		assert.match(read ?? "", /^<context>\nSent [^\n]*\n<\/context>\n+zoe: > Which room/i);
	} finally {
		await agent.close();
	}
});
