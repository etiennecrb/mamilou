// Steps: consecutive thinking and tool calls fold into one block, named by its latest step until the model's recap
// lands; while a run goes on, the running turn's trailing steps are drawn by the live part, as one block that says
// what is under way.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-steps-"));
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { viewState } = await import("../src/agent/transcript.ts");

/** Every request in these tests is the owner's, as without Cloudflare Access. */
const OWNER = "me@localhost";

const { RECAP, RECAP_MAX, recapRequest } = await import("../src/agent/recap.ts");
const { cleanAnswer } = await import("../src/agent/text.ts");
const { groupId, isShown, isStep, runsOf, stepId } = await import("../src/agent/steps.ts");
const { Entries, entriesKey } = await import("../src/ui/chat.tsx");
const { Live } = await import("../src/ui/live.tsx");

let nextId = 1;
const user = (text: string) => ({
	id: nextId++,
	kind: "pi.user",
	model: [{ role: "user", content: text, timestamp: 0 }],
});
const thinking = (text: string) => ({ type: "thinking", thinking: text });
const call = (id: string, name = "current_time", args: Record<string, unknown> = {}) => ({
	type: "toolCall",
	id,
	name,
	arguments: args,
});
const text = (value: string) => ({ type: "text", text: value });
/** A committed response made of `parts`, started at `timestamp`. */
const response = (timestamp: number, parts: unknown[], stopReason = "toolUse") => ({
	id: nextId++,
	kind: "pi.assistant",
	model: [{ role: "assistant", content: parts, stopReason, usage: {}, api: "x", provider: "x", model: "x", timestamp }],
});
const result = (callId: string, value: string, isError = false) => ({
	id: nextId++,
	kind: "pi.tool-result",
	model: [{ role: "toolResult", toolCallId: callId, toolName: "x", content: [text(value)], isError, timestamp: 0 }],
});
// biome-ignore lint/suspicious/noExplicitAny: test fixtures stand in for Pi Durable's records
const view = (entries: unknown[], docs: Record<string, unknown> = {}) => ({ conversation: {}, entries, docs }) as any;
const running = { "pi.live": { run: { taskId: 1, inputs: [] } } };
const html = async (node: { toString(): string | Promise<string> }) => String(await node.toString());
const blocks = (out: string) => [...out.matchAll(/<details class="activity" id="([^"]+)"/g)].map((m) => m[1]);

/** Two clock readings, each after a thought, then a last thought and the answer: five steps between two texts. */
function twice() {
	return [
		user("check the time twice"),
		response(1000, [thinking("Read the clock once."), call("a")]),
		result("a", "10:00"),
		response(2000, [thinking("Read it again."), call("b")]),
		result("b", "10:01"),
		response(3000, [thinking("Both agree."), text("It is 10:01.")], "stop"),
	];
}

test("consecutive steps make one run, and text or anything else stands on its own", () => {
	const runs = runsOf(["step", "step", "text", "step", "alert", "step", "step", "step"], (item) => item === "step");
	assert.deepEqual(
		runs.map((run) => run.length),
		[2, 1, 1, 1, 3],
	);
	const message = { content: [thinking("x"), call("c1")], timestamp: 42 } as never;
	assert.equal(stepId(message, 0), "thinking-42-0");
	assert.equal(stepId(message, 1), "tool-c1");
	assert.equal(groupId("thinking-42-0"), "steps-thinking-42-0");
});

test("a map, a picture shown or a file is not a step: it splits the steps around it, unless its call failed", async () => {
	const none = new Set<string>();
	const map = call("m", "show_map") as never;
	const file = call("f", "create_artifact") as never;
	const calls = { failed: none, held: none };
	assert.ok(isShown(map, none) && !isStep(map, calls));
	assert.ok(isShown(file, none) && !isStep(file, calls));
	assert.ok(isShown(call("p", "show_images") as never, none));
	assert.ok(isShown(call("o", "show_image") as never, none), "as older conversations showed a picture");
	assert.ok(isStep(call("s", "save_image") as never, calls), "a picture only saved for a document is a step");
	assert.ok(
		!isShown(file, new Set(["f"])) && isStep(file, { failed: new Set(["f"]), held: none }),
		"a failed hand-over is a step",
	);

	const entries = [
		user("where is it?"),
		response(1000, [thinking("Look it up."), call("s1"), call("m", "show_map")]),
		result("s1", "found"),
		result("m", "shown"),
		response(2000, [thinking("And the way there."), call("s2")]),
		result("s2", "found"),
		response(3000, [text("Here it is.")], "stop"),
	];
	const out = await html(Entries({ view: view(entries), language: "en" }));
	assert.deepEqual(blocks(out), ["steps-thinking-1000-0", "steps-thinking-2000-0"]);
});

test("five steps between two texts fold into one block named by its latest step", async () => {
	const out = await html(Entries({ view: view(twice()), language: "en" }));
	assert.deepEqual(blocks(out), ["steps-thinking-1000-0"]);
	// Done, the line names the latest step and the count, with a chevron and no status: done goes unsaid.
	assert.match(
		out,
		/<summary><span class="activity-icons" aria-hidden="true">(?:<svg[^>]*>.*?<\/svg>)+<\/span><span class="activity-label">Thinking<\/span><span class="activity-counts"><span>5 steps<\/span><\/span><svg[^>]*><path d="m9 18 6-6-6-6"><\/path><\/svg><\/summary>/,
	);
	// Open, the steps hang from the block's line as rows that open in place, by the ids the page keeps them open by. A
	// row's line names its step, and a tool's its output's size; what the step holds is inside, never on the line.
	const rows = [...out.matchAll(/<details class="activity-step" id="([^"]+)"/g)].map((m) => m[1]);
	assert.deepEqual(rows, ["thinking-1000-0", "tool-a", "thinking-2000-0", "tool-b", "thinking-3000-0"]);
	assert.match(
		out,
		/<div class="activity-steps"><details class="activity-step" id="thinking-1000-0"><summary><span class="activity-step-label">Thinking<\/span><svg[^>]*>.*?<\/svg><\/summary><div class="activity-thought-text">Read the clock once\.<\/div><\/details>/,
	);
	assert.match(
		out,
		/<details class="activity-step" id="tool-a"><summary><span class="activity-step-label">Checking the time<\/span><svg/,
	);
	assert.ok(![...out.matchAll(/<summary>(.*?)<\/summary>/g)].some((m) => /Read the clock|10:0/.test(m[1] ?? "")));
	// What the assistant wrote stays out of the group, and the toolbar copies it.
	assert.match(out, /<\/details><div class="md"><p>It is 10:01\.<\/p>/);
	assert.match(out, /data-copy="It is 10:01\."/);
});

test("a single step is a block that opens straight on what it holds, and text between steps splits them", async () => {
	const out = await html(
		Entries({
			view: view([
				user("what time is it?"),
				response(1000, [thinking("Only the clock knows."), text("Let me check the clock."), call("c")]),
				result("c", "10:00"),
				response(2000, [text("It is 10:00.")], "stop"),
			]),
			language: "fr",
		}),
	);
	assert.deepEqual(blocks(out), ["steps-thinking-1000-0", "steps-tool-c"]);
	// Its line names the step, with no count and not what it holds; open, there is nothing to open twice.
	assert.match(
		out,
		/<details class="activity" id="steps-thinking-1000-0"><summary><span class="activity-label">Réflexion<\/span><svg/,
	);
	assert.match(
		out,
		/<div class="activity-steps"><div class="activity-thought-text">Only the clock knows\.<\/div><\/div>/,
	);
	assert.match(
		out,
		/<details class="activity" id="steps-tool-c"><summary><span class="activity-icons" aria-hidden="true">(?:<svg[^>]*>.*?<\/svg>)+<\/span><span class="activity-label">Heure actuelle<\/span><svg/,
	);
	assert.match(out, /<div class="activity-steps"><div class="tool-body">/);
	assert.ok(!out.includes("activity-counts"));
	assert.ok(!out.includes('class="activity-step"'));
});

test("a group says how many of its steps failed, and its recap replaces the latest step's name, in full", async () => {
	const failing = [
		user("q"),
		response(1000, [call("a"), call("b")]),
		result("a", "boom", true),
		result("b", "ok"),
		response(2000, [text("Done.")], "stop"),
	];
	const out = await html(Entries({ view: view(failing), language: "fr" }));
	// Done goes unsaid; the count of failures follows the count of steps, in the destructive colour.
	assert.match(
		out,
		/<span class="activity-counts"><span>2 étapes<\/span><span class="text-destructive">1 en échec<\/span><\/span><svg/,
	);
	assert.ok(!out.includes("terminé"));
	// When the latest step is the one that failed, its own badge says so, and is not repeated.
	const lastFailed = [user("q"), response(1000, [call("a"), call("b")]), result("a", "ok"), result("b", "boom", true)];
	const latest = await html(Entries({ view: view(lastFailed), language: "en" }));
	assert.ok(!latest.includes("1 failed"));
	assert.match(
		latest,
		/<span class="activity-counts"><span>2 steps<\/span><\/span><span class="badge" data-variant="destructive">error<\/span><svg/,
	);

	const recap = { id: nextId++, kind: RECAP, data: { group: "steps-thinking-1000-0", text: "Read the clock twice" } };
	const named = await html(Entries({ view: view([...twice(), recap]), language: "en" }));
	// A step's name is cut to one line; a recap wraps across the line's width, its counts following its last words.
	assert.match(
		named,
		/<summary><span class="activity-icons" aria-hidden="true">(?:<svg[^>]*>.*?<\/svg>)+<\/span><span class="activity-recap">Read the clock twice<span class="activity-counts"><span>5 steps<\/span><\/span><\/span><svg/,
	);
	assert.ok(!named.includes("activity-label"));
});

test("while a run goes on, its trailing steps are drawn by the live part, as one block that says what is under way", async () => {
	const committed = [
		user("check the time twice"),
		response(1000, [thinking("Read the clock once."), call("a")]),
		result("a", "10:00"),
		response(2000, [thinking("Read it again."), call("b")]),
	];
	const docs = {
		"pi.live": {
			run: { taskId: 1, inputs: [] },
			tools: [{ callId: "b", name: "current_time", status: "running", output: "reading the clock" }],
		},
	};
	const transcript = await html(Entries({ view: view(committed, docs), language: "en" }));
	assert.deepEqual(blocks(transcript), [], "the transcript leaves them to the live part");
	assert.ok(!transcript.includes("answer-toolbar"), "a running turn has no toolbar yet");

	const live = await html(Live({ view: view(committed, docs), language: "en" }));
	assert.deepEqual(blocks(live), ["steps-thinking-1000-0"]);
	// The line spins and shimmers with the tool under way, without what it printed; no badge says it runs.
	assert.match(
		live,
		/<summary><span class="spinner"><svg[^>]*><path d="M21 12a9 9 0 1 1-6\.219-8\.56"><\/path><\/svg><\/span><span class="activity-label label-shimmer">Checking the time…<\/span><span class="activity-counts"><span>4 steps<\/span><\/span><svg/,
	);
	assert.ok(!live.includes('data-variant="outline"'));
	// Open, the running call's row shimmers too, with its output so far; the block replaces the pending line.
	assert.match(
		live,
		/<details class="activity-step" id="tool-b"><summary><span class="activity-step-label label-shimmer">/,
	);
	assert.ok(live.includes(">reading the clock</pre>"));
	assert.ok(!live.includes("activity-pending"));

	// The model now thinks again: the partial's thinking joins the group as its latest step.
	const partial = {
		role: "assistant",
		content: [thinking("Both agree")],
		stopReason: "stop",
		usage: {},
		api: "x",
		provider: "x",
		model: "x",
		timestamp: 3000,
	};
	const thinkingDocs = { "pi.live": { run: { taskId: 1, inputs: [] }, generation: { attempt: 1, message: partial } } };
	const withResult = [...committed, result("b", "10:01")];
	const thinkingNow = await html(Live({ view: view(withResult, thinkingDocs), language: "en" }));
	assert.match(
		thinkingNow,
		/<summary><span class="spinner"><svg[^>]*><path d="M21 12a9 9 0 1 1-6\.219-8\.56"><\/path><\/svg><\/span><span class="activity-label label-shimmer">Thinking…<\/span><span class="activity-counts"><span>5 steps<\/span><\/span><svg/,
	);

	// Between two steps, while the model starts its next response, the block says it thinks again.
	const between = await html(Live({ view: view(withResult, running), language: "en" }));
	assert.match(
		between,
		/<summary><span class="spinner"><svg[^>]*><path d="M21 12a9 9 0 1 1-6\.219-8\.56"><\/path><\/svg><\/span><span class="activity-label label-shimmer">Thinking…<\/span><span class="activity-counts"><span>4 steps<\/span><\/span><svg/,
	);

	// A retry says so on the block, rather than on a line of its own.
	const retryDocs = {
		"pi.live": { run: { taskId: 1, inputs: [] }, generation: { retry: { at: 0, error: "overloaded" } } },
	};
	const retrying = await html(Live({ view: view(withResult, retryDocs), language: "en" }));
	assert.match(retrying, /<span class="activity-label label-shimmer">Retrying after an error: overloaded<\/span>/);
	assert.ok(!retrying.includes("activity-pending"));

	// When the run ends, the transcript is sent again and the group goes back into it.
	assert.notEqual(entriesKey(view(withResult, running)), entriesKey(view(withResult)));
	const idle = await html(Live({ view: view(withResult), language: "en" }));
	assert.deepEqual(blocks(idle), []);
	assert.deepEqual(blocks(await html(Entries({ view: view(withResult), language: "en" }))), ["steps-thinking-1000-0"]);
});

test("while tools run at once, the line names one that runs, though a later one is done", async () => {
	const fetching = { type: "toolCall", id: "a", name: "bash", arguments: { command: "sleep 30" } };
	const committed = [user("check both"), response(1000, [fetching, call("b")]), result("b", "10:00")];
	const docs = {
		"pi.live": {
			run: { taskId: 1, inputs: [] },
			tools: [
				{ callId: "a", name: "bash", status: "running" },
				{ callId: "b", name: "current_time", status: "done" },
			],
		},
	};
	const line = async (entries: unknown[]) =>
		/<span class="activity-label label-shimmer">([^<]*)</.exec(
			await html(Live({ view: view(entries, docs), language: "en" })),
		)?.[1];
	assert.equal(await line(committed), "Running a command…");
	assert.equal(await line([...committed, result("a", "")]), "Thinking…", "once both are done");
});

test("the recap request says which language to write in and what each step did, leaving out thinking and the clock", () => {
	const search = {
		kind: "tool",
		name: "web_search_exa",
		args: '{"query":"météo Lyon"}',
		result: "Lyon: 18 °C\nmore",
	} as const;
	const clock = { kind: "tool", name: "current_time", args: "{}", result: "10:00" } as const;
	const thought = { kind: "thinking" } as const;
	assert.equal(
		recapRequest([thought, clock, search, thought], "fr"),
		'Language: French\n\nSteps:\n- web_search_exa {"query":"météo Lyon"} → Lyon: 18 °C more',
	);
	// The clock is named when it is all the group did, and thinking when there was nothing else.
	assert.equal(recapRequest([thought, clock], "en"), "Language: English\n\nSteps:\n- current_time {} → 10:00");
	assert.equal(
		recapRequest([thought, thought], "en"),
		"Language: English\n\nSteps:\n- thought it over\n- thought it over",
	);
});

test("a recap too long for its line is cut before the word the limit falls in", () => {
	const long =
		"Consultation de la note, vérification des vols directs, recherche sur l'Alhambra et ses billets du soir";
	const recap = cleanAnswer(long, RECAP_MAX, true);
	assert.equal(
		recap,
		"Consultation de la note, vérification des vols directs, recherche sur l'Alhambra et ses billets du…",
	);
	assert.ok((recap?.length ?? 0) <= RECAP_MAX + 1);
	assert.equal(cleanAnswer("Recherche web, puis tri", 14, true), "Recherche web…", "a comma before the cut goes too");
	assert.equal(
		cleanAnswer("x".repeat(30), 10, true),
		`${"x".repeat(10)}…`,
		"a word longer than the line is cut inside",
	);
});

test("a finished turn's group gets the model's recap, written as an entry the transcript shows", async () => {
	const agent = await openAgent();
	try {
		const id = await agent.as(OWNER).start({ text: "check the time twice", files: [] }, "steps-recap-request", "en");
		const conversation = await agent.as(OWNER).get(id);
		assert.ok(conversation);
		const deadline = Date.now() + 15_000;
		let recap: { group: string; text: string } | undefined;
		while (recap === undefined) {
			assert.ok(Date.now() < deadline, "no recap within 15 s");
			const page = await conversation.entries({ order: "ascending" }, 100, undefined, context);
			recap = page.items.find((entry) => entry.kind === RECAP)?.data as typeof recap;
			if (recap === undefined) {
				await sleep(100);
			}
		}
		assert.match(recap.group, /^steps-thinking-\d+-0$/);
		// The dev model counts the steps it was asked to name: the two clock readings, without the three thoughts.
		assert.equal(recap.text, "Dev recap: 2 steps");

		const state = await viewState(conversation, context);
		try {
			const out = await html(Entries({ view: state.value, language: "en" }));
			assert.ok(out.includes(`id="${recap.group}"`));
			assert.match(
				out,
				/<span class="activity-recap">Dev recap: 2 steps<span class="activity-counts"><span>5 steps<\/span><\/span><\/span>/,
			);
		} finally {
			state.dispose();
		}
		// The title request for the same message is still answered as a title.
		const chat = (await agent.as(OWNER).list("en")).find((candidate) => candidate.id === id);
		assert.ok(chat?.title === "check the time twice" || chat?.title === "Dev title: check the time twice", chat?.title);
	} finally {
		await agent.close();
	}
});

test("a call held for approval is a card, never a step, on the page and in the recap alike", async () => {
	const { callStates, isCard } = await import("../src/agent/steps.ts");
	const fetch = call("h", "mcp__exa__web_fetch_exa") as never;
	const entries = [
		{
			id: 1,
			kind: "pi.tool-result",
			model: [{ role: "toolResult", toolCallId: "h", toolName: "x", content: [], details: { approval: true } }],
		},
	] as never;
	const calls = callStates(entries);
	assert.deepEqual([...calls.held], ["h"]);
	assert.deepEqual([...calls.failed], []);
	assert.ok(isCard(fetch, calls) && !isStep(fetch, calls));
	const ran = { failed: new Set<string>(), held: new Set<string>() };
	assert.ok(!isCard(fetch, ran) && isStep(fetch, ran), "once it ran, the same tool is a step");
});
