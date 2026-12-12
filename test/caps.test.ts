// The family's limits: once this month's cap is reached, the family's or a person's own, a person's next message, card
// answer, version or Retry stays in the conversation, is not sent, and a notice under it says why; nothing reaches the
// model, not even a title. A run under way goes on. The model is the dev model at set prices (`costly-model.ts`), whose
// log says every request that went; each test is in a month of its own, since the month's totals are the database's.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Conversation, ConversationId, EntryId, EntryRecord, SetTimer } from "@earendil-works/pi-durable";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-caps-"));
delete process.env.MODELS;
process.env.TZ = "Europe/Paris";
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
delete process.env.ACCESS_TEAM;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { costlyModels, PRICES } = await import("./costly-model.ts");
const { ANSWER, ASK_TOOL } = await import("../src/agent/ask.ts");
const { MESSAGE } = await import("../src/agent/files.ts");
const { NOTICE } = await import("../src/agent/steps.ts");
const { Entries } = await import("../src/ui/chat.tsx");

type Agent = Awaited<ReturnType<typeof openAgent>>;
type NoticeData = import("../src/agent/steps.ts").NoticeData;

const OWNER = "me@localhost";
const OTHER = "you@localhost";

/** A clock that starts at `start` and moves on with real time. */
function clockAt(start: number) {
	const offset = start - Date.now();
	const setTimer: SetTimer = (callback, delayMs) => {
		const timer = setTimeout(callback, Math.min(Math.max(0, delayMs), 2 ** 31 - 1));
		timer.unref();
		return () => clearTimeout(timer);
	};
	return { now: () => Date.now() + offset, setTimer };
}

/** Waits up to ten seconds for `check` to hold. */
async function until(check: () => Promise<boolean> | boolean, what: string): Promise<void> {
	const deadline = Date.now() + 10_000;
	while (!(await check())) {
		assert.ok(Date.now() < deadline, `${what} within 10 s`);
		await sleep(25);
	}
}

/** The agent on the priced model, in the month `start` is in, with no limit set; `priced` logs every request. */
async function open(start: string) {
	const built = costlyModels();
	const agent = await openAgent(clockAt(Date.parse(start)), built);
	await agent
		.as(OWNER)
		.usage?.setLimits({ familyCap: null, ceiling: null, personCaps: { [OWNER]: null, [OTHER]: null } });
	return { agent, priced: built.priced };
}

async function entriesOf(conversation: Conversation): Promise<readonly EntryRecord[]> {
	return (await conversation.entries({ order: "ascending" }, 500, undefined, context)).items;
}

/** Conversation `id`, which `person` reads, once its run is over. */
async function idle(agent: Agent, id: ConversationId, person = OWNER): Promise<Conversation> {
	const conversation = await agent.as(person).get(id);
	assert.ok(conversation);
	await conversation.waitForIdle(context);
	return conversation;
}

/** Starts a chat of `person`'s that says `text`, and waits for its answer and its title. */
async function chat(agent: Agent, text: string, person = OWNER): Promise<ConversationId> {
	const id = await agent.as(person).start({ text, files: [] }, `caps-${text}-${Math.random()}`, "en");
	await idle(agent, id, person);
	await until(
		async () =>
			(await agent.as(person).list("en")).find((listed) => listed.id === id)?.title.startsWith("Dev title") === true,
		"the title",
	);
	await agent.usageRecorded();
	return id;
}

/** The notices of `entries` that a limit wrote. */
const limitNotices = (entries: readonly EntryRecord[]) =>
	entries.filter((entry) => entry.kind === NOTICE && (entry.data as NoticeData).limit !== undefined);

/** Asserts that `entries` end with message `text` kept from the model and the notice of `limit` under it. */
function assertWithheld(entries: readonly EntryRecord[], text: string, limit: string, owner = false) {
	const [message, notice] = entries.slice(-2);
	assert.ok(message !== undefined && notice !== undefined);
	assert.equal(message.kind, MESSAGE);
	assert.equal((message.data as { text: string }).text, text);
	assert.equal(message.model, undefined, "the model never reads it");
	assert.equal(notice.kind, NOTICE);
	assert.equal((notice.data as NoticeData).limit, limit);
	assert.equal((notice.data as NoticeData).owner, owner ? true : undefined);
}

test("a person at their cap keeps their message, is told to ask the administrator, and nothing reaches the model", async () => {
	const { agent, priced } = await open("2028-01-11T09:00:00Z");
	try {
		const you = agent.as(OTHER);
		const id = await chat(agent, "hello", OTHER);
		await agent.as(OWNER).usage?.setLimits({ personCaps: { [OTHER]: await you.spend() } });
		const conversation = await idle(agent, id, OTHER);
		const before = priced.length;
		await you.send(conversation, { text: "and again", files: [] }, "capped-1", "en");
		// A retried POST finds it.
		await you.send(conversation, { text: "and again", files: [] }, "capped-1", "en");
		const entries = await entriesOf(conversation);
		assertWithheld(entries, "and again", "person");
		assert.equal(entries.filter((entry) => (entry.data as { text?: string })?.text === "and again").length, 1);
		assert.equal(limitNotices(entries).length, 1, "one notice");
		assert.equal((await you.requestIds(id)).entries.get(entries.at(-2)?.id as EntryId), "capped-1");

		// A new conversation's first message too: it keeps its words as its title, and no title is asked for.
		const fresh = await you.start({ text: "a new idea", files: [] }, "capped-new", "en");
		const opened = await idle(agent, fresh, OTHER);
		assertWithheld(await entriesOf(opened), "a new idea", "person");
		assert.equal((await you.list("en")).find((listed) => listed.id === fresh)?.title, "a new idea");

		// The owner raises the cap: the next message goes at once, and the model never read the earlier one.
		await agent.as(OWNER).usage?.setLimits({ personCaps: { [OTHER]: null } });
		await you.send(opened, { text: "go on", files: [] }, "uncapped", "en");
		await idle(agent, fresh, OTHER);
		await agent.usageRecorded();
		assert.deepEqual(
			priced.slice(before).map((item) => item.kind),
			["conversation"],
			"one request since the cap, for the message after it",
		);
		const answered = await entriesOf(opened);
		assert.equal(answered.at(-1)?.kind, "pi.assistant");
		assert.ok(!JSON.stringify(answered.at(-1)?.model).includes("a new idea"));
	} finally {
		await agent.close();
	}
});

test("the family's cap refuses everyone, the owner too, whose notice points to the usage page", async () => {
	const { agent, priced } = await open("2028-02-08T09:00:00Z");
	try {
		const me = agent.as(OWNER);
		const you = agent.as(OTHER);
		const mine = await chat(agent, "hello");
		const theirs = await chat(agent, "hi", OTHER);
		await me.usage?.setLimits({ familyCap: (await me.usage?.report())?.total ?? 0 });
		const before = priced.length;
		const own = await idle(agent, mine);
		await me.send(own, { text: "more", files: [] }, "family-owner", "en");
		assertWithheld(await entriesOf(own), "more", "family", true);
		const other = await idle(agent, theirs, OTHER);
		await you.send(other, { text: "more", files: [] }, "family-other", "en");
		assertWithheld(await entriesOf(other), "more", "family");
		await agent.usageRecorded();
		assert.equal(priced.length, before, "nothing reached the model");
	} finally {
		await agent.close();
	}
});

/** The `ask_user` call conversation `conversation` waits on. */
async function askedCall(conversation: Conversation): Promise<string> {
	const call = (await entriesOf(conversation))
		.flatMap((entry) => entry.model ?? [])
		.flatMap((message) => (message.role === "assistant" ? message.content : []))
		.findLast((part) => part.type === "toolCall" && part.name === ASK_TOOL);
	assert.ok(call?.type === "toolCall");
	return call.id;
}

test("a card's answer and an edit are refused at the cap: the card stays open for once it is raised", async () => {
	const { agent, priced } = await open("2028-03-07T09:00:00Z");
	try {
		const me = agent.as(OWNER);
		const id = await me.start({ text: "ask me where to start", files: [] }, "caps-ask", "en");
		const conversation = await idle(agent, id);
		const call = await askedCall(conversation);
		await agent.usageRecorded();
		await me.usage?.setLimits({ personCaps: { [OWNER]: await me.spend() } });
		const before = priced.length;
		const reply = { picked: [[1]], texts: [] };
		assert.equal(await me.answer(conversation, call, reply, "en"), "sent");
		assert.equal(await me.answer(conversation, call, reply, "en"), "sent");
		let entries = await entriesOf(conversation);
		assert.equal(entries.filter((entry) => entry.kind === ANSWER).length, 0, "not answered");
		assert.equal(limitNotices(entries).length, 1, "one notice, however often it is tapped");
		assert.equal((limitNotices(entries)[0]?.data as NoticeData | undefined)?.owner, true);
		assert.equal(await askedCall(conversation), call, "the card is still open");

		const first = entries.find((entry) => entry.kind === MESSAGE);
		assert.ok(first);
		const version = await me.edit(conversation, first.id, "ask me where to end", "caps-edit", "en");
		assertWithheld(await entriesOf(await idle(agent, version)), "ask me where to end", "person", true);
		await agent.usageRecorded();
		assert.equal(priced.length, before, "nothing reached the model");

		await me.usage?.setLimits({ personCaps: { [OWNER]: null } });
		assert.equal(await me.answer(conversation, call, reply, "en"), "sent");
		await idle(agent, id);
		entries = await entriesOf(conversation);
		assert.equal(entries.filter((entry) => entry.kind === ANSWER).length, 1);
		assert.equal(entries.at(-1)?.kind, "pi.assistant");
	} finally {
		await agent.close();
	}
});

test("Retry under a refused message is refused while capped, and sends it once the cap is raised", async () => {
	const { agent, priced } = await open("2028-04-11T09:00:00Z");
	try {
		const you = agent.as(OTHER);
		const id = await chat(agent, "hello", OTHER);
		await agent.as(OWNER).usage?.setLimits({ personCaps: { [OTHER]: await you.spend() } });
		const conversation = await idle(agent, id, OTHER);
		await you.send(conversation, { text: "once more", files: [] }, "retry-capped", "en");
		const before = priced.length;
		const marks = await you.forkMarks(id);
		const refused = (await entriesOf(conversation)).at(-2);
		assert.equal(marks.retry, refused?.id, "Retry is offered under it");
		const view = { conversation: { id }, entries: await entriesOf(conversation), docs: {}, forks: marks };
		// biome-ignore lint/suspicious/noExplicitAny: the transcript as the page has it, without its documents
		const page = String(await Entries({ view: view as any, language: "en" }).toString());
		assert.match(page, /Ask the administrator for more/);
		assert.match(page, /class="failed-retry"/);
		assert.doesNotMatch(page, /data-limit="person"[^>]*data-variant="destructive"/);

		const again = await you.retry(conversation, marks.retry as EntryId, "en");
		const capped = await idle(agent, again, OTHER);
		assertWithheld(await entriesOf(capped), "once more", "person");
		await agent.usageRecorded();
		assert.equal(priced.length, before, "nothing reached the model");

		await agent.as(OWNER).usage?.setLimits({ personCaps: { [OTHER]: null } });
		const retry = (await you.forkMarks(again)).retry;
		assert.ok(retry !== undefined);
		const sent = await you.retry(capped, retry as EntryId, "en");
		const answered = await entriesOf(await idle(agent, sent, OTHER));
		assert.equal(answered.filter((entry) => (entry.data as { text?: string })?.text === "once more").length, 1);
		assert.equal(answered.at(-1)?.kind, "pi.assistant");
		await agent.usageRecorded();
		assert.deepEqual(
			priced.slice(before).map((item) => item.kind),
			["conversation"],
		);
	} finally {
		await agent.close();
	}
});

test("a run under way when the cap is crossed finishes, and a message queued behind it is kept from the model", async () => {
	const { agent, priced } = await open("2028-05-09T09:00:00Z");
	try {
		const you = agent.as(OTHER);
		await agent.as(OWNER).usage?.setLimits({ personCaps: { [OTHER]: PRICES["faux-chat"] * 1.5 } });
		const id = await chat(agent, "hello", OTHER);
		const conversation = await idle(agent, id, OTHER);
		const before = priced.length;
		// Three requests: the cap is crossed by the first, and the run goes on to its answer.
		await you.send(conversation, { text: "check the time twice", files: [] }, "mid-run", "en");
		assert.equal((await you.list("en")).find((listed) => listed.id === id)?.running, true, "the run goes on");
		await you.send(conversation, { text: "and then?", files: [] }, "queued", "en");
		await until(async () => limitNotices(await entriesOf(conversation)).length === 1, "the queued message's notice");
		await conversation.waitForIdle(context);
		const entries = await entriesOf(conversation);
		const answer = entries.findLastIndex((entry) => entry.kind === "pi.assistant");
		assert.match(JSON.stringify(entries[answer]?.model), /I checked twice/);
		assert.ok(answer < entries.length - 2, "the queued message comes after the answer");
		assertWithheld(entries, "and then?", "person");
		assert.equal((await you.requestIds(id)).entries.get(entries.at(-2)?.id as EntryId), "queued");
		await agent.usageRecorded();
		assert.equal(priced.slice(before).filter((item) => item.kind === "conversation").length, 3);
	} finally {
		await agent.close();
	}
});

test("a run stops at its conversation's ceiling between requests, says why, and keeps what follows from the model", async () => {
	const { agent, priced } = await open("2028-06-13T09:00:00Z");
	try {
		const you = agent.as(OTHER);
		const id = await chat(agent, "hello", OTHER);
		const conversation = await idle(agent, id, OTHER);
		// The first answer and its title cost 0.28125; each request of the plan, 0.25: the second crosses 0.6.
		await agent.as(OWNER).usage?.setLimits({ ceiling: 0.6 });
		const before = priced.length;
		await you.send(conversation, { text: "make a plan", files: [] }, "plan", "en");
		await you.send(conversation, { text: "and then?", files: [] }, "after-plan", "en");
		await until(async () => limitNotices(await entriesOf(conversation)).length === 2, "both notices");
		await conversation.waitForIdle(context);
		await agent.usageRecorded();
		const entries = await entriesOf(conversation);
		const stop = limitNotices(entries)[0];
		assert.ok(stop !== undefined);
		assert.equal((stop.data as NoticeData).limit, "ceiling");
		assert.equal((stop.data as NoticeData).owner, undefined);
		assert.equal((stop.data as NoticeData).stopped, true);
		const last = entries[entries.indexOf(stop) - 1];
		assert.match(JSON.stringify(last?.model), /"role":"toolResult"/, "it stops after a round");
		assert.ok(!JSON.stringify(entries).includes("Done: all three steps"));
		assertWithheld(entries, "and then?", "ceiling");
		assert.deepEqual(
			priced.slice(before).map((item) => item.kind),
			["conversation", "conversation"],
			"two requests, and no recap of the stopped turn",
		);

		// Past its ceiling, the conversation refuses the next message, the owner's included.
		await you.send(conversation, { text: "please go on", files: [] }, "past-ceiling", "en");
		assertWithheld(await entriesOf(conversation), "please go on", "ceiling");

		// A branch carries what its source spent: it refuses too, and so does a Retry of what it refused.
		const answer = entries.find((entry) => entry.kind === "pi.assistant");
		assert.ok(answer !== undefined);
		const branch = await idle(agent, await you.branch(conversation, answer.id), OTHER);
		await you.send(branch, { text: "from here", files: [] }, "branched", "en");
		assertWithheld(await entriesOf(branch), "from here", "ceiling");
		const retry = (await you.forkMarks(branch.id)).retry;
		assert.ok(retry !== undefined);
		const again = await idle(agent, await you.retry(branch, retry as EntryId, "en"), OTHER);
		assertWithheld(await entriesOf(again), "from here", "ceiling");
		await agent.usageRecorded();
		assert.equal(priced.length, before + 2, "nothing more reached the model");

		// Raised, the Retry sends it.
		await agent.as(OWNER).usage?.setLimits({ ceiling: null });
		const raised = (await you.forkMarks(again.id)).retry;
		assert.ok(raised !== undefined);
		const sent = await idle(agent, await you.retry(again, raised as EntryId, "en"), OTHER);
		assert.equal((await entriesOf(sent)).at(-1)?.kind, "pi.assistant");
	} finally {
		await agent.close();
	}
});

test("a limit's notice reads calmly in the reader's language, the owner's with a link to the usage page", async () => {
	const message = { id: 1, kind: MESSAGE, data: { text: "more", files: [], by: OTHER, withheld: 5 } };
	const notice = (data: NoticeData) => ({ id: 2, kind: NOTICE, data });
	const draw = async (data: NoticeData, language: "en" | "fr") =>
		String(
			await Entries({
				// biome-ignore lint/suspicious/noExplicitAny: test fixtures stand in for Pi Durable's records
				view: { conversation: { id: 3 }, entries: [message, notice(data)], docs: {}, forks: { retry: 1 } } as any,
				language,
			}).toString(),
		);
	const person = await draw({ text: "x", limit: "person" }, "fr");
	assert.match(person, /Demande à l’administrateur de l’augmenter/);
	assert.doesNotMatch(person, /data-variant="destructive"/);
	assert.doesNotMatch(person, /href="\/usage"/);
	assert.match(person, /class="failed-retry"/);
	const owner = await draw({ text: "x", limit: "family", owner: true }, "en");
	assert.match(owner, /You can raise it on the usage page/);
	assert.match(owner, /<a href="\/usage">Open the usage page<\/a>/);
	// The ceiling's: a message it kept is offered again, a run it stopped is not.
	const kept = await draw({ text: "x", limit: "ceiling" }, "en");
	assert.match(kept, /reached its spending limit, so this wasn&#39;t sent. Start a new conversation to go on/);
	assert.match(kept, /class="failed-retry"/);
	const stopped = await draw({ text: "x", limit: "ceiling", owner: true, stopped: true }, "fr");
	assert.match(stopped, /Arrêté : cette conversation a atteint sa limite de dépense/);
	assert.match(stopped, /ou augmente la limite sur la page des dépenses/);
	assert.match(stopped, /<a href="\/usage">Ouvrir la page des dépenses<\/a>/);
	assert.doesNotMatch(stopped, /class="failed-retry"/);
	// Each with the $ of the line that warns of a conversation's cost, in its amber (`.alert[data-limit]`).
	const dollar = /<div class="alert" data-limit="(?:person|family|ceiling)"><svg[^>]*>[\s\S]*?M16 8h-6/;
	for (const page of [person, owner, kept, stopped]) {
		assert.match(page, dollar);
	}
	// A notice of no limit is still an error, with no $.
	const error = await draw({ text: "No answer: boom." }, "en");
	assert.match(error, /data-variant="destructive"/);
	assert.doesNotMatch(error, /M16 8h-6/);
});
