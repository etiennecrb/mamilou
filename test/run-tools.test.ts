// The tools of a routine's run, `nothing_to_report` and `schedule_pause`, with Pi Durable's own tool search in place of
// the app's: it finds them in any conversation, and they must do nothing but in a run. On a bare Harness, whose
// routines hold no list of runs, with answers of the test's own.
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { contentText } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { AgentDoc, type Conversation, createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import { routinesExtension } from "../src/extensions/routines/routine-tools.ts";
import { offerRunTools, ROUTINE_MESSAGE, RUN_TOOLS } from "../src/extensions/routines/routines.ts";

const ANSWER = "Nothing new, but here is what I found.";
const REFUSED = /Only a scheduled run can use this/;

/** The model's call of `tool`, as one whole answer. */
const calling = (tool: string, args: Record<string, string>) =>
	fauxAssistantMessage([fauxToolCall(tool, args)], { stopReason: "toolUse" });

/** A conversation with the routines' extension and Pi Durable's own search, whose model gives `answers` in turn. */
async function withStockSearch(
	answers: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0],
	use: (conversation: Conversation, harness: Harness) => Promise<void>,
): Promise<void> {
	const faux = fauxProvider();
	faux.setResponses(answers);
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(
		routinesExtension(
			{
				timeZone: "UTC",
				now: Date.now,
				placeOf: async () => ({ audience: { family: true }, project: undefined, shared: true, run: false }),
				projectsFor: async () => () => undefined,
				waitsOnAnswer: async () => false,
				allowed: async () => undefined,
			},
			{ tasks: [], carryOut: async () => ({}) },
		),
	);
	registry.install(createToolSearchExtension());
	const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
	try {
		harness.resume();
		const conversation = await harness.createConversation({ ownership: { kind: "ownerless" } }, context);
		await conversation.configure({ model: { provider: "faux", modelId: "faux-1" } }, context);
		await use(conversation, harness);
	} finally {
		await harness.close(context);
	}
}

/** Sends `content`, as a run's first message or a person's own, and waits until it is answered. */
async function send(conversation: Conversation, content: string, run = false): Promise<void> {
	const entry = run ? { entry: { kind: ROUTINE_MESSAGE, data: {} } } : {};
	const submission = await conversation.submit({ type: "input", content, ...entry }, context);
	await submission.wait(context);
}

/** What the tools answered in `conversation`, by the tool, and the last thing the model said. */
async function readOf(conversation: Conversation) {
	const entries = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items;
	const messages = entries.flatMap((entry) => entry.model ?? []);
	const results = messages.flatMap((message) =>
		message.role === "toolResult"
			? [{ tool: message.toolName, refused: message.isError, text: contentText(message.content) }]
			: [],
	);
	const last = messages.findLast((message) => message.role === "assistant");
	return {
		results: results.filter(({ tool }) => RUN_TOOLS.includes(tool)),
		said: last?.role === "assistant" ? contentText(last.content) : "",
	};
}

for (const tool of RUN_TOOLS) {
	test(`${tool} found by another tool search is refused in an ordinary conversation, and the person gets an answer`, async () => {
		const answers = [
			calling("tool_search", { query: tool }),
			calling(tool, { reason: "nothing new" }),
			fauxAssistantMessage(ANSWER),
		];
		await withStockSearch(answers, async (conversation) => {
			await send(conversation, "Anything new?");
			const { results, said } = await readOf(conversation);
			assert.equal(results.length, 1, "the search found it, and the model called it");
			assert.equal(results[0]?.refused, true);
			assert.match(results[0]?.text ?? "", REFUSED);
			assert.equal(said, ANSWER);
			const { messages } = await conversation.context(context);
			const sections = messages.flatMap((message) =>
				message.role === "system" ? Object.keys(message.sections ?? {}) : [],
			);
			assert.ok(sections.includes("schedules"), sections.join(", "));
			assert.ok(!sections.includes("scheduled-run"), "nor does it read a run's rules");
		});
	});
}

test("a run under way is never refused its tools, though no list holds it, and its conversation is once it ended", async () => {
	const answers = [
		calling("schedule_pause", { reason: "the clinic says yes" }),
		calling("nothing_to_report", { reason: "nothing new" }),
		calling("tool_search", { query: "nothing_to_report" }),
		calling("nothing_to_report", { reason: "nothing new" }),
		fauxAssistantMessage(ANSWER),
	];
	await withStockSearch(answers, async (conversation, harness) => {
		await harness.commit((tx) => offerRunTools(tx, conversation.id, true), context);
		await send(conversation, "What does the clinic say?", true);
		const run = await readOf(conversation);
		assert.deepEqual(
			run.results.map(({ tool, refused }) => ({ tool, refused })),
			[
				{ tool: "schedule_pause", refused: false },
				{ tool: "nothing_to_report", refused: false },
			],
		);
		assert.equal(run.said, "", "it ended without an answer");
		await harness.commit((tx) => offerRunTools(tx, conversation.id, false), context);
		assert.equal((await harness.snapshot(AgentDoc, conversation.id, context))?.modelTools, undefined);

		await send(conversation, "Anything new since?");
		const after = await readOf(conversation);
		assert.match(after.results.at(-1)?.text ?? "", REFUSED);
		assert.equal(after.said, ANSWER);
	});
});
