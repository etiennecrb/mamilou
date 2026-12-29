// The entry of MODELS each conversation answers with: picked in the composer, kept by name, applied from the next
// message with a line the model never reads, kept across restarts, branches and versions, and `default` while MODELS
// lacks it. Two names of the dev model stand in for two models. One scenario on one database, in order.
import "./instance.ts";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { after, test } from "node:test";
import { contentText, type Provider } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import type { Conversation, ConversationId, EntryId, EntryRecord } from "@earendil-works/pi-durable";
import { context, openAgent } from "../src/agent/agent.ts";
import { devModelProvider } from "../src/agent/dev-model.ts";
import type { ModelsSetting } from "../src/config.ts";
import { NotYours } from "../src/extensions/conversations/conversations.ts";
import { MESSAGE } from "../src/extensions/conversations/message-model.ts";
import { ModelChoice, UnknownEntry } from "../src/extensions/conversations/model-choice.ts";
import { entriesOf } from "../src/shared/models.ts";
import { holdRun } from "./held-runs.ts";

type Agent = Awaited<ReturnType<typeof openAgent>>;

const OWNER = "me@localhost";

/** Quick, the default, thinks not at all; Deep thinks hard. */
const BOTH: ModelsSetting = {
	models: {
		Quick: { model: "faux/faux-1", thinking: "off" },
		Deep: { model: "faux/faux-2", thinking: "high" },
	},
	default: "Quick",
	guard: "Quick",
	light: "Quick",
};
/** MODELS once the owner took Deep out. */
const QUICK_ONLY: ModelsSetting = { ...BOTH, models: { Quick: { model: "faux/faux-1", thinking: "off" } } };

/** What every conversation request asked the dev model: the transcript it was sent, as text. */
const requests: string[] = [];

/** The agent on `setting`, the dev model under both names recording what it is sent. */
function open(setting: ModelsSetting): Promise<Agent> {
	const dev = devModelProvider(["faux-1", "faux-2"]);
	const recording: Provider = {
		...dev,
		streamSimple: (model, transcript, options) => {
			requests.push(
				transcript.messages
					.map((message) => (message.role === "assistant" ? "" : contentText(message.content)))
					.join("\n"),
			);
			return dev.streamSimple(model, transcript, options);
		},
	};
	const models = createModels();
	models.setProvider(recording);
	return openAgent(undefined, { models, ...entriesOf(models, setting) });
}

/** The entries of `conversation`, oldest first. */
async function transcript(conversation: Conversation): Promise<readonly EntryRecord[]> {
	return (await conversation.entries({ order: "ascending" }, 500, undefined, context)).items;
}

/** The model ID of each answer of `conversation`, in order. */
async function answers(conversation: Conversation): Promise<string[]> {
	return (await transcript(conversation)).flatMap((entry) =>
		(entry.model ?? []).flatMap((message) => (message.role === "assistant" ? [message.model] : [])),
	);
}

/** What the messages of `conversation` that switched entry say of it, in order: the transcript's lines. */
async function switches(conversation: Conversation): Promise<unknown[]> {
	return (await transcript(conversation)).flatMap((entry) => {
		const model = entry.kind === MESSAGE ? (entry.data as { model?: unknown }).model : undefined;
		return model === undefined ? [] : [model];
	});
}

/** The model and thinking level conversation `conversation` runs with now. */
async function runsOn(conversation: Conversation): Promise<string> {
	const agent = await conversation.agent(context);
	return `${agent.model?.modelId} ${agent.thinkingLevel}`;
}

/** Conversation `id`, once it is idle. */
async function settled(agent: Agent, id: ConversationId): Promise<Conversation> {
	const conversation = await agent.as(OWNER).get(id);
	assert.ok(conversation, `conversation ${id} is there`);
	await conversation.waitForIdle(context);
	return conversation;
}

/** Send `text` in conversation `id` as `requestId`, and wait for the answer. */
async function send(agent: Agent, id: ConversationId, text: string, requestId: string): Promise<Conversation> {
	const conversation = await settled(agent, id);
	await agent.as(OWNER).send(conversation, { text, files: [] }, requestId, "en");
	await conversation.waitForIdle(context);
	return conversation;
}

let agent: Agent;
// Each test leaves the agent open for the next, but a failed one must not keep the process up.
after(async () => {
	await (agent as Agent | undefined)?.close().catch(() => undefined);
});
/** A conversation nobody switched, then one started on Deep. */
let plain: ConversationId;
let deep: ConversationId;

test("a new chat runs the default entry, and one started on an entry runs its model and thinking level", async () => {
	agent = await open(BOTH);
	const me = agent.as(OWNER);
	assert.deepEqual(await me.model.draft(), {
		options: [
			{ name: "Quick", model: "faux-1", thinking: "off", default: true },
			{ name: "Deep", model: "faux-2", thinking: "high" },
		],
		current: "Quick",
	});
	plain = await me.start({ text: "hello", files: [] }, "plain-1", "en");
	const first = await settled(agent, plain);
	assert.equal(await runsOn(first), "faux-1 off");
	assert.deepEqual(await answers(first), ["faux-1"]);

	deep = await me.start({ text: "think hard", files: [] }, "deep-1", "en", { model: "Deep" });
	const second = await settled(agent, deep);
	assert.equal(await runsOn(second), "faux-2 high");
	assert.deepEqual(await answers(second), ["faux-2"]);
	const said = (await transcript(second)).flatMap((entry) => entry.model ?? []).at(-1);
	assert.ok(said?.role === "assistant" && contentText(said.content).includes("development model** faux-2 talking"));
	assert.deepEqual((await me.model.of(deep)).current, "Deep");
	// A first message writes no line.
	assert.deepEqual([...(await switches(first)), ...(await switches(second))], []);

	await assert.rejects(me.start({ text: "hi", files: [] }, "nope-1", "en", { model: "Nope" }), UnknownEntry);
});

test("a choice applies from the next message, with one line the model never reads, even after two choices or a retry", async () => {
	const me = agent.as(OWNER);
	await me.model.choose(plain, "Deep");
	await me.model.choose(plain, "Quick");
	await me.model.choose(plain, "Deep");
	const conversation = await settled(agent, plain);
	// Only stored until a message goes.
	assert.equal(await runsOn(conversation), "faux-1 off");
	assert.equal((await me.model.of(plain)).current, "Deep");

	requests.length = 0;
	await send(agent, plain, "and now?", "plain-2");
	assert.deepEqual(await switches(conversation), [{ entry: "Deep", by: OWNER }]);
	assert.deepEqual(await answers(conversation), ["faux-1", "faux-2"]);
	assert.equal(await runsOn(conversation), "faux-2 high");
	assert.ok(requests.length > 0 && requests.every((request) => !request.includes("Deep")));

	// The same request again lands once, line and message.
	await send(agent, plain, "and now?", "plain-2");
	assert.equal((await switches(conversation)).length, 1);
	assert.deepEqual(await answers(conversation), ["faux-1", "faux-2"]);
	// Picking the entry it runs on already writes nothing either.
	await me.model.choose(plain, "Deep");
	await send(agent, plain, "again", "plain-3");
	assert.equal((await switches(conversation)).length, 1);
	assert.deepEqual(await answers(conversation), ["faux-1", "faux-2", "faux-2"]);
});

test("a message sent just as a turn answered goes out on the entry picked, with its line", async () => {
	const me = agent.as(OWNER);
	const run = holdRun();
	try {
		const id = await me.start({ text: "hello", files: [] }, "held-1", "en");
		await run.reached;
		const conversation = await me.get(id);
		assert.ok(conversation);
		await me.model.choose(id, "Deep");
		await me.send(conversation, { text: "and now?", files: [] }, "held-2", "en");
		run.release();
		await conversation.waitForIdle(context);
		assert.deepEqual(await answers(conversation), ["faux-1", "faux-2"]);
		assert.deepEqual(await switches(conversation), [{ entry: "Deep", by: OWNER }]);
	} finally {
		run.release();
	}
});

test("a name that is no entry, or a conversation the person does not read, is refused", async () => {
	await assert.rejects(agent.as(OWNER).model.choose(plain, "Nope"), UnknownEntry);
	await assert.rejects(agent.as(OWNER).model.choose(plain, "toString"), UnknownEntry);
	const other = agent.as("ann@example.com");
	await assert.rejects(other.model.choose(plain, "Quick"), NotYours);
	await assert.rejects(other.model.of(plain), NotYours);
	assert.equal((await agent.as(OWNER).model.of(plain)).current, "Deep");
});

test("a branch keeps the entry, and so does a version of a first message, with no line", async () => {
	const me = agent.as(OWNER);
	const source = await settled(agent, deep);
	const answer = (await transcript(source)).findLast((entry) => entry.kind === "pi.assistant");
	assert.ok(answer);
	const branch = await settled(agent, await me.branch(source, answer.id as EntryId));
	assert.equal(await runsOn(branch), "faux-2 high");
	assert.equal((await me.model.of(branch.id)).current, "Deep");

	// Quick picked but not sent yet: the version of the first message is a new conversation that starts on it.
	await me.model.choose(deep, "Quick");
	const message = (await transcript(source)).find((entry) => entry.kind === "conversations.message");
	assert.ok(message);
	const version = await settled(agent, await me.edit(source, message.id as EntryId, "think less", "edit-1", "en"));
	assert.deepEqual(await answers(version), ["faux-1"]);
	assert.deepEqual(await switches(version), []);
	assert.equal(await runsOn(version), "faux-1 off");
	// The source still runs on what its last message went out on.
	assert.equal(await runsOn(source), "faux-2 high");
	await me.model.choose(deep, "Deep");
});

test("a message asked again after a pick goes out on the new entry, with its line, and keeps its versions' arrows", async () => {
	const me = agent.as(OWNER);
	const id = await me.start({ text: "one", files: [] }, "again-1", "en");
	const source = await send(agent, id, "two", "again-2");
	await me.model.choose(id, "Deep");
	const second = (await transcript(source)).findLast((entry) => entry.kind === "conversations.message");
	assert.ok(second);
	const version = await settled(agent, await me.retry(source, second.id as EntryId, "en"));
	assert.deepEqual(await answers(version), ["faux-1", "faux-2"]);
	assert.deepEqual(await switches(version), [{ entry: "Deep", by: OWNER }]);
	const asked = (await transcript(version)).findLast((entry) => entry.kind === "conversations.message");
	assert.ok(asked);
	assert.deepEqual((await me.forkMarks(version.id)).versions, {
		[asked.id]: { index: 2, count: 2, previous: id },
	});
	assert.deepEqual((await me.forkMarks(id)).versions, { [second.id]: { index: 1, count: 2, next: version.id } });
});

test("a message sent while an answer runs waits on that answer's entry, and the pick goes with the next one", async () => {
	const me = agent.as(OWNER);
	const id = await me.start({ text: "one", files: [] }, "busy-1", "en");
	const conversation = await settled(agent, id);
	await me.send(conversation, { text: "two", files: [] }, "busy-2", "en");
	await me.model.choose(id, "Deep");
	await me.send(conversation, { text: "three", files: [] }, "busy-3", "en");
	await me.model.choose(id, "Quick");
	await me.model.choose(id, "Deep");
	await me.send(conversation, { text: "four", files: [] }, "busy-4", "en");
	await conversation.waitForIdle(context);
	// Neither the running answer nor the messages queued behind it moved, and none says it did.
	assert.ok((await answers(conversation)).every((model) => model === "faux-1"));
	assert.deepEqual(await switches(conversation), []);
	assert.equal(await runsOn(conversation), "faux-1 off");
	await send(agent, id, "five", "busy-5");
	assert.deepEqual(await switches(conversation), [{ entry: "Deep", by: OWNER }]);
	assert.equal((await answers(conversation)).at(-1), "faux-2");
});

test("a branch goes on with the entry in force where it starts, and says so when its next message goes on another", async () => {
	const me = agent.as(OWNER);
	const id = await me.start({ text: "one", files: [] }, "fork-1", "en");
	await me.model.choose(id, "Deep");
	const source = await send(agent, id, "two", "fork-2");
	const answersOf = (await transcript(source)).filter((entry) => entry.kind === "pi.assistant");
	const [before, after] = [answersOf[0], answersOf.at(-1)];
	assert.ok(before && after);

	// From the answer before the switch: Quick there, Deep picked, so its next message says it goes on Deep.
	const early = await settled(agent, await me.branch(source, before.id as EntryId));
	assert.equal(await runsOn(early), "faux-1 off");
	await send(agent, early.id, "three", "fork-3");
	assert.deepEqual(await switches(early), [{ entry: "Deep", by: OWNER }]);
	assert.equal((await answers(early)).at(-1), "faux-2");

	// From the answer after it: Deep already, no line.
	const late = await settled(agent, await me.branch(source, after.id as EntryId));
	assert.equal(await runsOn(late), "faux-2 high");
	await send(agent, late.id, "four", "fork-4");
	assert.deepEqual(await switches(late), [{ entry: "Deep", by: OWNER }]);
	assert.equal((await answers(late)).at(-1), "faux-2");
});

test("a conversation from before the entries were kept went out on the default, which a pick then says it leaves", async () => {
	const me = agent.as(OWNER);
	const id = await me.start({ text: "one", files: [] }, "old-1", "en");
	const conversation = await settled(agent, id);
	const forget = () =>
		conversation.commit(async (tx) => {
			delete (await tx.doc(ModelChoice, id)).sent;
		}, context);
	await forget();
	await send(agent, id, "two", "old-2");
	assert.deepEqual(await switches(conversation), []);
	await forget();
	await me.model.choose(id, "Deep");
	// A branch made before the next message goes on with the default its messages went out on.
	const answer = (await transcript(conversation)).findLast((entry) => entry.kind === "pi.assistant");
	assert.ok(answer);
	assert.equal(await runsOn(await settled(agent, await me.branch(conversation, answer.id as EntryId))), "faux-1 off");
	await send(agent, id, "three", "old-3");
	assert.deepEqual(await switches(conversation), [{ entry: "Deep", by: OWNER }]);
	assert.equal((await answers(conversation)).at(-1), "faux-2");
});

test("a restart keeps each entry, runs the default while MODELS lacks one, and the entry again once it is back", async () => {
	await agent.close();
	agent = await open(BOTH);
	assert.equal(await runsOn(await settled(agent, plain)), "faux-2 high");
	assert.equal(await runsOn(await settled(agent, deep)), "faux-2 high");
	await agent.close();

	agent = await open(QUICK_ONLY);
	const me = agent.as(OWNER);
	let conversation = await settled(agent, plain);
	assert.equal(await runsOn(conversation), "faux-1 off");
	assert.deepEqual(await me.model.of(plain), {
		options: [{ name: "Quick", model: "faux-1", thinking: "off", default: true }],
		current: "Quick",
		missing: "Deep",
	});
	conversation = await send(agent, plain, "still there?", "plain-4");
	// MODELS moved it, not a person: the line names nobody.
	assert.deepEqual(await switches(conversation), [{ entry: "Deep", by: OWNER }, { entry: "Quick" }]);
	assert.equal((await answers(conversation)).at(-1), "faux-1");
	await agent.close();

	agent = await open(BOTH);
	assert.deepEqual(await agent.as(OWNER).model.of(plain), {
		...(await agent.as(OWNER).model.draft()),
		current: "Deep",
	});
	conversation = await send(agent, plain, "welcome back", "plain-5");
	assert.deepEqual((await switches(conversation)).at(-1), { entry: "Deep", by: OWNER });
	assert.equal((await answers(conversation)).at(-1), "faux-2");
	await agent.close();
});

test("a version of a later message runs the default while MODELS lacks its entry, says so, and the entry once it is back", async () => {
	agent = await open(BOTH);
	const id = await agent.as(OWNER).start({ text: "one", files: [] }, "gone-1", "en");
	await settled(agent, id);
	await agent.as(OWNER).model.choose(id, "Deep");
	await send(agent, id, "two", "gone-2");
	await send(agent, id, "three", "gone-3");
	await agent.close();

	agent = await open(QUICK_ONLY);
	const me = agent.as(OWNER);
	const source = await settled(agent, id);
	const third = (await transcript(source)).findLast((entry) => entry.kind === MESSAGE);
	assert.ok(third);
	const version = await settled(agent, await me.edit(source, third.id as EntryId, "three again", "gone-edit", "en"));
	assert.deepEqual(await answers(version), ["faux-1", "faux-2", "faux-1"]);
	assert.deepEqual(await me.model.of(version.id), {
		options: [{ name: "Quick", model: "faux-1", thinking: "off", default: true }],
		current: "Quick",
		missing: "Deep",
	});
	// As in any conversation whose entry MODELS lacks, the line names nobody.
	assert.deepEqual(await switches(version), [{ entry: "Deep", by: OWNER }, { entry: "Quick" }]);
	await agent.close();

	agent = await open(BOTH);
	const back = await send(agent, version.id, "four", "gone-4");
	assert.deepEqual(await answers(back), ["faux-1", "faux-2", "faux-1", "faux-2"]);
	assert.deepEqual((await switches(back)).at(-1), { entry: "Deep", by: OWNER });
	await agent.close();
});

test("a version of a later message, in a conversation started on an entry since gone, says it runs the default, then the entry", async () => {
	agent = await open(BOTH);
	const id = await agent.as(OWNER).start({ text: "one", files: [] }, "left-1", "en", { model: "Deep" });
	await send(agent, id, "two", "left-2");
	await send(agent, id, "three", "left-3");
	await agent.close();

	agent = await open(QUICK_ONLY);
	const source = await settled(agent, id);
	const third = (await transcript(source)).findLast((entry) => entry.kind === MESSAGE);
	assert.ok(third);
	const made = await agent.as(OWNER).edit(source, third.id as EntryId, "three again", "left-edit", "en");
	const version = await settled(agent, made);
	assert.deepEqual(await answers(version), ["faux-2", "faux-2", "faux-1"]);
	// No message switched before: the version knows it went out on Deep, which MODELS lacks.
	assert.deepEqual(await switches(version), [{ entry: "Quick" }]);
	await agent.close();

	agent = await open(BOTH);
	const back = await send(agent, made, "four", "left-4");
	assert.deepEqual(await answers(back), ["faux-2", "faux-2", "faux-1", "faux-2"]);
	assert.deepEqual(await switches(back), [{ entry: "Quick" }, { entry: "Deep", by: OWNER }]);
	await agent.close();
});

test("a version made while another message switches entry starts from the entry in force where it starts", async () => {
	agent = await open(BOTH);
	const me = agent.as(OWNER);
	const id = await me.start({ text: "one", files: [] }, "race-1", "en", { model: "Deep" });
	const source = await send(agent, id, "two", "race-2");
	const before = await transcript(source);
	const second = before.findLast((entry) => entry.kind === MESSAGE);
	const last = before.at(-1);
	assert.ok(second && last);

	// Another tab picks Quick and sends as the version is made: after it read the thread as it was, before it commits.
	const editing = new AsyncLocalStorage<true>();
	const prototype = Object.getPrototypeOf(source) as Conversation;
	const entries = prototype.entries;
	let sent = false;
	prototype.entries = async function (this: Conversation, ...args: Parameters<Conversation["entries"]>) {
		if (editing.getStore() !== true || this.id !== id) {
			return entries.apply(this, args);
		}
		if (!sent) {
			sent = true;
			await editing.exit(async () => {
				await me.model.choose(id, "Quick");
				await me.send(source, { text: "three", files: [] }, "race-3", "en");
			});
		}
		const page = await entries.apply(this, args);
		return { ...page, items: page.items.filter((entry) => entry.id <= last.id) };
	};
	let made: ConversationId;
	try {
		made = await editing.run(true, () => me.edit(source, second.id as EntryId, "two again", "race-edit", "en"));
	} finally {
		prototype.entries = entries;
	}
	assert.ok(sent);
	assert.deepEqual(await switches(await settled(agent, id)), [{ entry: "Quick", by: OWNER }]);
	// The version leaves Deep, which ran where it starts, for the entry picked meanwhile, and says so.
	const version = await settled(agent, made);
	assert.deepEqual(await answers(version), ["faux-2", "faux-1"]);
	assert.deepEqual(await switches(version), [{ entry: "Quick", by: OWNER }]);
	await agent.close();
});

test("a fork from before a switch, on an entry since gone, says what its next message goes out on, after a restart too", async () => {
	agent = await open(BOTH);
	let me = agent.as(OWNER);
	const id = await me.start({ text: "one", files: [] }, "lost-1", "en", { model: "Deep" });
	await send(agent, id, "two", "lost-2");
	await me.model.choose(id, "Quick");
	await send(agent, id, "three", "lost-3");
	await agent.close();

	agent = await open(QUICK_ONLY);
	me = agent.as(OWNER);
	const source = await settled(agent, id);
	const entries = await transcript(source);
	const first = entries.find((entry) => entry.kind === "pi.assistant");
	const second = entries.filter((entry) => entry.kind === MESSAGE)[1];
	assert.ok(first && second);
	// Its history up to there names no entry, and none of MODELS has Deep's model: its next message says which it uses.
	const version = await settled(agent, await me.edit(source, second.id as EntryId, "two again", "lost-edit", "en"));
	assert.deepEqual(await answers(version), ["faux-2", "faux-1"]);
	assert.deepEqual(await switches(version), [{ entry: "Quick", by: OWNER }]);
	const branch = await me.branch(source, first.id as EntryId);
	await agent.close();

	agent = await open(QUICK_ONLY);
	const branched = await send(agent, branch, "two, branched", "lost-4");
	assert.deepEqual(await answers(branched), ["faux-2", "faux-1"]);
	assert.deepEqual(await switches(branched), [{ entry: "Quick", by: OWNER }]);
	await agent.close();
});
