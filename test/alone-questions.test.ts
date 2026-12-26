// The questions on Pi Durable alone, with none of the app nor any other extension: a question waits in its own call,
// which the person's answer ends, once, whatever the taps, the messages and the restarts.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { contentText, type ToolResultMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { type AnswerData, ASK_TOOL, questionsExtension, REPLIED } from "../src/extensions/questions/ask.ts";
import { type QuestionsNeeds, questionReplies } from "../src/extensions/questions/replies.ts";
import { alone } from "./alone-fixture.ts";
import { until } from "./until.ts";

const ANN = "ann@family";
const BOB = "bob@family";
const ROOM = { question: "Which room first?", options: [{ label: "Kitchen" }, { label: "Bathroom" }] };
const PICKED = { picked: [[1]], texts: [""] };

/** A round that asks which room, then what the model says once it has read the answer. */
const asking = [
	fauxAssistantMessage(fauxToolCall(ASK_TOOL, { questions: [ROOM] }, { id: "ask" }), { stopReason: "toolUse" }),
	fauxAssistantMessage("Done."),
];

/** The questions alone in `folder`, and who was told of an answer. */
async function questions(folder: string, needs: Partial<QuestionsNeeds> = {}) {
	const app = await alone([questionsExtension({ joinsTurn: async () => () => true })], {
		storage: await openNodeSqliteStorage(join(folder, "db.sqlite")),
	});
	const told: string[] = [];
	const replies = questionReplies({
		harness: app.harness,
		now: () => 7,
		withheld: async () => false,
		framed: async (_conversation, person, text) => `${person}: ${text}`,
		answered: (_conversation, person) => told.push(person),
		...needs,
	});
	const waits = async () => (await replies.waiting(app.root.id)).length > 0;
	const entries = async () => (await app.root.entries({ order: "ascending" }, 50, undefined, context)).items;
	return {
		...app,
		replies,
		told,
		/** Sends the message whose turn then waits on the question; a close may cut it. */
		async asks(): Promise<void> {
			app.send(asking).catch(() => {});
			await until(waits, "the question");
		},
		waits,
		/** The question's result, and what the transcript says of its answer. */
		async ended() {
			await app.root.waitForIdle(context);
			const all = await entries();
			const results = all
				.flatMap((entry) => entry.model ?? [])
				.filter((message): message is ToolResultMessage => message.role === "toolResult");
			return {
				read: results.map((result) => contentText(result.content)),
				details: results.map((result) => result.details),
				said: all.filter((entry) => entry.kind === REPLIED).map((entry) => entry.data as AnswerData),
			};
		},
	};
}

async function within(use: (folder: string) => Promise<void>): Promise<void> {
	const folder = mkdtempSync(join(tmpdir(), "alone-questions-"));
	try {
		await use(folder);
	} finally {
		rmSync(folder, { recursive: true });
	}
}

test("a question waits across a restart, and its answer is its call's own result, given once", async () => {
	await within(async (folder) => {
		const before = await questions(folder);
		await before.asks();
		assert.deepEqual((await before.replies.waiting(before.root.id))[0]?.question, ROOM.question);
		await before.close();

		const app = await questions(folder);
		app.harness.resume();
		assert.equal(await app.waits(), true, "the restart left the question open");
		app.answers([fauxAssistantMessage("Done.")]);
		assert.equal(await app.replies.answer(app.root, "ask", { picked: [], texts: [" "] }, ANN), "empty");
		assert.equal(await app.replies.answer(app.root, "other", PICKED, ANN), "closed");
		// Two people tap at once, and one taps again later: one answer counts.
		assert.deepEqual(
			await Promise.all([
				app.replies.answer(app.root, "ask", PICKED, ANN),
				app.replies.answer(app.root, "ask", { picked: [[0]], texts: [] }, BOB),
			]),
			["sent", "sent"],
		);
		const { read, details, said } = await app.ended();
		assert.equal(said.length, 1);
		const [by] = app.told;
		assert.deepEqual(app.told, [said[0]?.by]);
		assert.deepEqual(read, [`${by}: > Which room first?\n${said[0]?.answers[0]?.picked[0]}`]);
		assert.deepEqual(details, [{ asked: { by } }]);
		assert.equal(await app.replies.answer(app.root, "ask", PICKED, ANN), "sent", "a retried tap finds it answered");
		await app.close();
	});
});

test("a message written back closes the question, even when the app stops before its call is told", async () => {
	await within(async (folder) => {
		const before = await questions(folder);
		await before.asks();
		await before.root.commit(async (tx) => {
			(await before.replies.closing(tx, before.root.id)).close();
			await before.root.admit(tx, { type: "input", content: "Never mind.", requestId: "back", whenBusy: "steer" });
		}, context);
		assert.equal(await before.replies.answer(before.root, "ask", PICKED, ANN), "closed");
		await before.close();

		const app = await questions(folder);
		app.answers([fauxAssistantMessage("Done.")]);
		app.harness.resume();
		await app.replies.wake(app.root.id);
		const { read, details, said } = await app.ended();
		assert.match(read[0] ?? "", /^The person wrote back/);
		assert.deepEqual([details, said], [[{ asked: {} }], []]);
		await app.close();
	});
});

test("a message of another person's ends the turn at rest on the question, over a restart too, and comes next", async () => {
	for (const restarts of [false, true]) {
		await within(async (folder) => {
			const before = await questions(folder);
			await before.asks();
			let read = "";
			const [, done] = asking;
			const next = [
				(transcript: { messages: readonly unknown[] }) => {
					read = JSON.stringify(transcript.messages.at(-1));
					return done as NonNullable<typeof done>;
				},
			];
			before.answers(next);
			await before.root.commit(async (tx) => {
				(await before.replies.closing(tx, before.root.id)).close("ends");
				await before.root.admit(tx, { type: "input", content: "Never mind.", requestId: "back" });
			}, context);
			let app = before;
			if (restarts) {
				await before.close();
				app = await questions(folder);
				app.answers(next);
				app.harness.resume();
			}
			await app.replies.wake(app.root.id);
			const ended = await app.ended();
			assert.deepEqual(ended.read, ["Someone wrote instead of answering: their message comes after this turn."]);
			assert.deepEqual(ended.details, [{ asked: {} }]);
			assert.match(read, /Never mind\./, "the one request since is the message's own");
			await app.close();
		});
	}
});

test("a message that waits already keeps the question from being asked", async () => {
	await within(async (folder) => {
		const app = await questions(folder);
		const [round, done] = asking;
		await app.send([
			async () => {
				await app.root.submit({ type: "input", content: "One more thing.", requestId: "more" }, context);
				return round as NonNullable<typeof round>;
			},
			done as NonNullable<typeof done>,
			fauxAssistantMessage("Done."),
		]);
		const { read, said } = await app.ended();
		assert.match(read[0] ?? "", /^The person wrote again meanwhile/);
		assert.deepEqual(said, []);
		await app.close();
	});
});

test("a limit keeps the question open, and a stop closes it", async () => {
	await within(async (folder) => {
		let limited = true;
		const app = await questions(folder, { withheld: async () => limited });
		await app.asks();
		assert.equal(await app.replies.answer(app.root, "ask", PICKED, ANN), "sent");
		assert.equal(await app.waits(), true, "nothing was answered");
		limited = false;
		await app.root.abort(context);
		assert.equal(await app.replies.answer(app.root, "ask", PICKED, ANN), "closed");
		const { details, said } = await app.ended();
		assert.deepEqual([details, said], [[{ asked: {} }], []]);
		await app.close();
	});
});
