// A message moved up ("Send now") that its turn did not read, in a conversation of two people: it has a turn of its own,
// with its writer's rights and on their budget, as each message queued beside it does, whatever ends the turn before.
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { type AssistantMessage, contentText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { Conversation, ConversationView, EntryRecord, LiveState } from "@earendil-works/pi-durable";
import { type Agent, context, openAgent } from "../src/agent/agent.ts";
import { CURRENT_TIME_TOOL } from "../src/agent/tools.ts";
import { isMessageEntry, type MessageData, withheldAt } from "../src/extensions/conversations/message-model.ts";
import { NOTICE, type NoticeData } from "../src/extensions/conversations/steps.ts";
import { byOf, inboxOf, viewState } from "../src/extensions/conversations/transcript.ts";
import { Live } from "../src/ui/live.tsx";
import { holdRun, rounds } from "./held-runs.ts";
import { scriptedModels } from "./scripted-model.ts";
import { until } from "./until.ts";

const ALEX = "me@localhost";
const SAM = "sam@family";

type Reader = ReturnType<Agent["as"]>;

/** An answer that costs `dollars`. */
const costing = (dollars: number, answer: AssistantMessage): AssistantMessage => ({
	...answer,
	usage: { ...answer.usage, cost: { ...answer.usage.cost, total: dollars } },
});
const says = (dollars: number, text: string) => costing(dollars, fauxAssistantMessage(text));
/** An answer that asks the time, and so is not the last of its turn. */
const looks = (dollars: number) =>
	costing(dollars, fauxAssistantMessage(fauxToolCall(CURRENT_TIME_TOOL, {}), { stopReason: "toolUse" }));
const fails = fauxAssistantMessage("", { stopReason: "error", errorMessage: "Told to fail." });

/** How many messages were sent, for each to have a request of its own. */
let sent = 0;

/** What the later messages are answered, each at a price of its own, all under a conversation's ceiling. */
const LATER = {
	"Alex: and bread": says(2, "Bread too."),
	"Alex: and jam": says(0.5, "Jam too."),
	"Sam: and soap": says(4, "Soap too."),
	"Kim: and eggs": says(0, "Eggs too."),
};

type Scene = Awaited<ReturnType<typeof scene>>;

/** Conversation `id`, which Alex shares with Sam, as `agent` has it open: what each does there, and what it holds. */
async function scene(agent: Agent, id: Conversation["id"]) {
	const alex = agent.as(ALEX);
	const sam = agent.as(SAM);
	const [conversation, theirs] = [await alex.get(id), await sam.get(id)];
	assert.ok(conversation && theirs);
	/** What `read` says of the conversation as a page has it. */
	const seen = async <T>(read: (view: ConversationView) => T | Promise<T>): Promise<T> => {
		const state = await viewState(conversation, context);
		try {
			return await read(state.value);
		} finally {
			state.dispose();
		}
	};
	const queue = () => seen(inboxOf);
	const textOf = ({ data }: Pick<EntryRecord, "data">) => (data as MessageData | undefined)?.text ?? "";
	/** The messages that wait: how each does, and what it says. */
	const waiting = async () =>
		(await queue()).map((item) => [item.mode, item.mode === "write" || !item.entry ? "" : textOf(item.entry)]);
	const entries = async () => (await conversation.entries({ order: "ascending" }, 200, undefined, context)).items;
	return {
		agent,
		alex,
		conversation,
		entries,
		waiting,
		alexWrites: (text: string) => alex.send(conversation, { text, files: [] }, `moved-up-${++sent}`, "en"),
		samWrites: (text: string) => sam.send(theirs, { text, files: [] }, `moved-up-${++sent}`, "en"),
		/** Alex presses Send now on the message that says `text`. */
		async movesUp(text: string) {
			const item = (await queue()).find(
				(each) => each.mode === "followUp" && each.entry && textOf(each.entry) === text,
			);
			assert.ok(item, `"${text}" can be sent now`);
			assert.equal(await alex.steer(conversation, item.id, "en"), "steered");
		},
		/** Whether the run under way is held once done. */
		held: () => seen(({ docs }) => (docs["pi.live"] as LiveState | undefined)?.run?.afterRun !== undefined),
		/** What the page's live part shows `reader`. */
		live: (reader: Reader) =>
			seen(async (view) => {
				const authors = { viewer: reader.person, owner: ALEX, people: await reader.people() };
				return String(await Live({ view, language: "en", authors }).toString());
			}),
		/** Settles once nothing goes on and nothing waits. */
		over: () =>
			until(async () => {
				await conversation.waitForIdle(context);
				return (await waiting()).length === 0;
			}, "every message has its turn"),
		/**
		 * The turns since the first message, which opened the conversation: whose rights each had, and what it read. A run
		 * reads the messages placed together as it starts, and those placed after a round of tools.
		 */
		async turns(): Promise<[string | undefined, ...string[]][]> {
			const turns: [string | undefined, ...string[]][] = [];
			let ended = true;
			for (const entry of await entries()) {
				const [message] = entry.model ?? [];
				if (isMessageEntry(entry) && withheldAt(entry) === undefined) {
					const last = turns.at(-1);
					if (ended || last === undefined) {
						turns.push([byOf(entry), textOf(entry)]);
					} else {
						last.push(textOf(entry));
					}
					ended = false;
				} else if (message?.role === "assistant") {
					ended = message.stopReason !== "toolUse" || rounds.end;
				}
			}
			return turns.slice(1);
		},
	};
}

/** What the model was given last, at each request of a turn. */
const heard: string[] = [];

/** What the model says to Alex's "add milk", once the test gives it. */
type AnswerWith = (message: AssistantMessage) => void;

/** Plays `use` in a new conversation, once Alex's "add milk" waits for its answer, then checks what each of them `paid`. */
async function shared(
	paid: { alex: number; sam: number },
	use: (scene: Scene, answerWith: AnswerWith) => Promise<void>,
	/** Whether `use` ends with the app closed on it; then what goes on once it is opened again. */
	after?: (scene: Scene) => Promise<void>,
): Promise<void> {
	heard.length = 0;
	rounds.end = false;
	const { promise, resolve } = Promise.withResolvers<AssistantMessage>();
	const answers = { hello: says(0, "Hi."), "Alex: add milk": promise, ...LATER };
	const models = scriptedModels(answers, (_instructions, text) => heard.push(text));
	let agent = await openAgent(undefined, models);
	try {
		await agent.as(ALEX).setName("Alex");
		await agent.as(SAM).setName("Sam");
		const id = await agent.as(ALEX).start({ text: "hello", files: [] }, `moved-up-${++sent}`, "en");
		await (await agent.as(ALEX).get(id))?.waitForIdle(context);
		await agent.as(ALEX).share(id, true);
		const spent = async () => ({ alex: await agent.as(ALEX).spend(), sam: await agent.as(SAM).spend() });
		await agent.usageRecorded();
		const before = await spent();
		const opened = await scene(agent, id);
		await opened.alexWrites("add milk");
		await until(() => heard.includes("Alex: add milk"), "the turn");
		await use(opened, resolve);
		if (after !== undefined) {
			await agent.close();
			agent = await openAgent(undefined, models);
			await after(await scene(agent, id));
		}
		await agent.usageRecorded();
		const now = await spent();
		assert.deepEqual({ alex: now.alex - before.alex, sam: now.sam - before.sam }, paid, "who pays");
	} finally {
		await agent.close();
	}
}

test("messages moved up too late and another person's queued one have a turn each, on their writer's budget", async () => {
	for (const ends of ["an answer", "a round of tools"]) {
		for (const first of [SAM, ALEX]) {
			await shared({ alex: 3.5, sam: 4 }, async (scene, answerWith) => {
				const { alexWrites, samWrites, movesUp, waiting } = scene;
				rounds.end = ends === "a round of tools";
				if (first === SAM) {
					await samWrites("and soap");
				}
				for (const text of ["and bread", "and jam"]) {
					await alexWrites(text);
					await movesUp(text);
				}
				if (first === ALEX) {
					await samWrites("and soap");
				}
				assert.deepEqual((await waiting()).toSorted(), [
					["followUp", "and soap"],
					["steer", "and bread"],
					["steer", "and jam"],
				]);
				answerWith(ends === "an answer" ? says(1, "Milk it is.") : looks(1));
				await scene.over();
				assert.deepEqual(
					await scene.turns(),
					[
						[ALEX, "add milk"],
						[ALEX, "and bread"],
						[ALEX, "and jam"],
						[SAM, "and soap"],
					],
					`${ends}, ${first} first`,
				);
			});
		}
	}
});

test("one person's messages still share a turn when the one moved up is read after a round of tools", async () => {
	await shared({ alex: 3, sam: 4 }, async (scene, answerWith) => {
		await scene.samWrites("and soap");
		await scene.alexWrites("and bread");
		await scene.movesUp("and bread");
		answerWith(looks(1));
		await scene.over();
		assert.deepEqual(await scene.turns(), [
			[ALEX, "add milk", "and bread"],
			[SAM, "and soap"],
		]);
	});
});

test("a message moved up into a turn that fails can be sent now again, or goes before the next one, in a turn of its own", async () => {
	for (const again of [true, false]) {
		await shared({ alex: 2, sam: again ? 0 : 4 }, async (scene, answerWith) => {
			await scene.alexWrites("and bread");
			await scene.movesUp("and bread");
			answerWith(fails);
			await until(async () => (await scene.waiting())[0]?.[0] === "followUp", "it is back in the queue");
			assert.match(await scene.live(scene.alex), /\/queue\/\d+\/steer/, "with its button");
			await (again ? scene.movesUp("and bread") : scene.samWrites("and soap"));
			await scene.over();
			const turns = [
				[ALEX, "add milk"],
				[ALEX, "and bread"],
				[SAM, "and soap"],
			];
			assert.deepEqual(await scene.turns(), again ? turns.slice(0, 2) : turns);
		});
	}
});

test("a turn that answered reads as over at once, and a message moved up then is the first of the queue", async () => {
	await shared({ alex: 3, sam: 4 }, async (scene, answerWith) => {
		const { agent, alex, conversation, waiting } = scene;
		const run = holdRun();
		let drawn = 0;
		const stop = agent.subscribeThreads(() => {
			drawn += 1;
		});
		try {
			answerWith(says(1, "Milk it is."));
			await run.reached;
			assert.equal(drawn, 1, "the sidebar is drawn again");
			const live = await scene.live(alex);
			assert.match(live, /data-busy="false"/);
			assert.doesNotMatch(live, /activity-pending/);
			const listed = (await alex.list("en")).find(({ id }) => id === conversation.id);
			assert.equal(listed?.running, false, "in the sidebar too");
			const answer = (await scene.entries()).findLast(({ kind }) => kind === "pi.assistant");
			assert.ok(answer && (await alex.branch(conversation, answer.id)), "and it can be branched");

			await scene.samWrites("and soap");
			await scene.alexWrites("and bread");
			await scene.movesUp("and bread");
			assert.deepEqual(await waiting(), [
				["followUp", "and bread"],
				["followUp", "and soap"],
			]);
		} finally {
			stop();
			run.release();
		}
		await scene.over();
		assert.deepEqual(await scene.turns(), [
			[ALEX, "add milk"],
			[ALEX, "and bread"],
			[SAM, "and soap"],
		]);
	});
});

test("a message sent just as a turn answered, by someone who reached their cap, is kept from the model at once", async () => {
	await shared({ alex: 1, sam: 0 }, async (scene, answerWith) => {
		const { alex, conversation } = scene;
		const run = holdRun();
		try {
			answerWith(says(1, "Milk it is."));
			await run.reached;
			await scene.samWrites("and soap");
			assert.deepEqual(await scene.waiting(), [["followUp", "and soap"]]);
			// Sam's own next one, and so the one that waits, which no hook judges any more.
			await alex.usage?.setLimits({ personCaps: { [SAM]: 0 } });
			await scene.samWrites("and salt");
			assert.deepEqual(await scene.waiting(), []);
			const [answer, ...kept] = (await scene.entries()).slice(-5);
			assert.equal(answer?.kind, "pi.assistant");
			assert.deepEqual(
				kept.map((entry) =>
					isMessageEntry(entry)
						? withheldAt(entry) !== undefined && entry.model === undefined
						: (entry.data as NoticeData | undefined)?.limit,
				),
				[true, "person", true, "person"],
			);
		} finally {
			run.release();
			await conversation.waitForIdle(context);
			await alex.usage?.setLimits({ personCaps: { [SAM]: null } });
		}
		assert.deepEqual(await scene.turns(), [[ALEX, "add milk"]]);
		assert.ok(!heard.some((text) => /soap|salt/.test(text)));
	});
});

/** Alex's turn, held once it answered, with a message of Alex's moved up too late and one of Sam's behind it. */
async function heldWithTwo(scene: Scene, answerWith: AnswerWith) {
	await scene.samWrites("and soap");
	await scene.alexWrites("and bread");
	await scene.movesUp("and bread");
	const run = holdRun();
	answerWith(says(1, "Milk it is."));
	await run.reached;
	return run;
}

test("a stop just as a turn answered keeps the answer, says which messages it took back, and mixes nothing after", async () => {
	await shared({ alex: 1, sam: 4 }, async (scene, answerWith) => {
		const run = await heldWithTwo(scene, answerWith);
		await scene.conversation.abort(context);
		run.release();
		await scene.conversation.waitForIdle(context);
		assert.deepEqual(await scene.waiting(), []);
		const notices = async () => (await scene.entries()).filter(({ kind }) => kind === NOTICE);
		await until(async () => (await notices()).length === 2, "a notice for each");
		const said = (await scene.entries()).flatMap(({ model }) => model ?? []).at(-1);
		assert.equal(said?.role === "assistant" && contentText(said.content), "Milk it is.");

		await scene.samWrites("and soap");
		await scene.over();
		assert.deepEqual(await scene.turns(), [
			[ALEX, "add milk"],
			[SAM, "and soap"],
		]);
	});
});

test("a person removed just as their turn answered has it ended, which the rest of their removal waits for", async () => {
	await shared({ alex: 1, sam: 0 }, async (scene, answerWith) => {
		const { agent, alex, conversation } = scene;
		answerWith(says(1, "Milk it is."));
		await scene.over();
		const kim = agent.as("kim@family");
		await kim.setName("Kim");
		const theirs = await kim.get(conversation.id);
		assert.ok(theirs && alex.removal);
		const run = holdRun();
		try {
			await kim.send(theirs, { text: "and eggs", files: [] }, `moved-up-${++sent}`, "en");
			await run.reached;
			assert.deepEqual(await alex.removal.remove(kim.person), { stopping: false, appsPending: false });
			assert.equal(await scene.held(), false);
		} finally {
			run.release();
		}
	});
});

test("a restart just as a turn answered loses no message, and mixes none", async () => {
	let release = () => {};
	await shared(
		{ alex: 3, sam: 4 },
		async (scene, answerWith) => {
			({ release } = await heldWithTwo(scene, answerWith));
		},
		async (scene) => {
			assert.ok(await scene.held(), "it carries on where the app was closed");
			assert.deepEqual(await scene.waiting(), [
				["followUp", "and soap"],
				["steer", "and bread"],
			]);
			release();
			await scene.over();
			assert.deepEqual(await scene.turns(), [
				[ALEX, "add milk"],
				[ALEX, "and bread"],
				[SAM, "and soap"],
			]);
		},
	);
});
