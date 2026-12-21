// What the family's usage costs: every model request recorded with who pays it, when and what it cost, by the family's
// day and month, and each conversation's own spend; once each, across restarts, from the deploy on; the budget alerts;
// and the owner's limits. The model is the dev model at set prices (`costly-model.ts`), whose log every total is held
// to; a bare Harness between two starts stands for what an older release, or a crash, left.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	type Conversation,
	type ConversationId,
	createRegistry,
	type EntryId,
	Harness,
	type SetTimer,
	UsageDoc,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-usage-"));
delete process.env.MODELS;
process.env.TZ = "Europe/Paris";
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
delete process.env.ACCESS_TEAM;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { NotYours } = await import("../src/agent/conversations.ts");
const { handOver } = await import("../src/agent/hand-over.ts");
const { costlyModels, PRICES } = await import("./costly-model.ts");
const { RECAP } = await import("../src/agent/recap.ts");
const { ConversationSpend, capReached, LimitsError, UsageDay, UsageLimits, UsageMonth, WARN_AT, CEILING } =
	await import("../src/agent/usage.ts");

type Agent = Awaited<ReturnType<typeof openAgent>>;
type LimitsChange = import("../src/agent/usage.ts").LimitsChange;
type Priced = ReturnType<typeof costlyModels>["priced"][number];

const OWNER = "me@localhost";
const OTHER = "you@localhost";
const PATH = join(process.env.DATA_DIR ?? "", "app.sqlite");

/** A clock that starts at `start` and moves on with real time; `advance` jumps it, firing the timers now due. */
function fakeClock(start: number) {
	let offset = start - Date.now();
	const timers = new Set<{ at: number; fire: () => void }>();
	const now = () => Date.now() + offset;
	const setTimer: SetTimer = (callback, delayMs) => {
		const timer = {
			at: now() + delayMs,
			fire: () => {
				timers.delete(timer);
				clearTimeout(real);
				callback();
			},
		};
		const real = setTimeout(timer.fire, Math.min(Math.max(0, delayMs), 2 ** 31 - 1));
		real.unref();
		timers.add(timer);
		return () => {
			timers.delete(timer);
			clearTimeout(real);
		};
	};
	const advance = (to: number) => {
		offset = to - Date.now();
		for (const timer of [...timers].filter((candidate) => candidate.at <= now())) {
			timer.fire();
		}
	};
	return { now, setTimer, advance };
}

/** Waits up to ten seconds for `check` to hold. */
async function until(check: () => Promise<boolean> | boolean, what: string): Promise<void> {
	const deadline = Date.now() + 10_000;
	while (!(await check())) {
		assert.ok(Date.now() < deadline, `${what} within 10 s`);
		await sleep(25);
	}
}

/** The agent on the priced model, on a clock that starts at `start`; `priced` logs what each answer cost. */
async function open(start: string) {
	const clock = fakeClock(Date.parse(start));
	const built = costlyModels();
	const agent = await openAgent(clock, built);
	return { agent, clock, priced: built.priced };
}

/** Opens the database between two starts, as a bare Harness: what an older release or a crash left. */
async function between<T>(use: (harness: Harness) => Promise<T>): Promise<T> {
	const harness = await Harness.open(
		await openNodeSqliteStorage(PATH),
		{ models: costlyModels().models, registry: createRegistry() },
		context,
	);
	try {
		return await use(harness);
	} finally {
		await harness.close(context);
	}
}

/** Day `day`'s records, read between two starts. */
const recordsOf = (day: string) =>
	between(async (harness) => (await harness.snapshot(UsageDay, day, context))?.requests ?? []);

/** What the answers `priced` logs cost, those for `kinds` alone when given. */
const sum = (priced: readonly Priced[], kinds?: readonly string[]) =>
	priced
		.filter((item) => kinds === undefined || kinds.includes(item.kind))
		.reduce((total, item) => total + item.cost, 0);

/** Conversation `id`, which `person` reads, once its run is over. */
async function idle(agent: Agent, id: ConversationId, person = OWNER): Promise<Conversation> {
	const conversation = await agent.as(person).get(id);
	assert.ok(conversation);
	await conversation.waitForIdle(context);
	return conversation;
}

/** Waits until conversation `id`, which `person` reads, has the model's title. */
const titled = (agent: Agent, id: ConversationId, person = OWNER) =>
	until(
		async () =>
			(await agent.as(person).list("en")).find((chat) => chat.id === id)?.title.startsWith("Dev title") === true,
		"the title",
	);

/** Starts a chat of `person`'s that says `text`, and waits for its answer and its title. */
async function chat(agent: Agent, text: string, person = OWNER): Promise<ConversationId> {
	const id = await agent.as(person).start({ text, files: [] }, `usage-${text}-${Math.random()}`, "en");
	await idle(agent, id, person);
	await titled(agent, id, person);
	return id;
}

/** The entries of `conversation`, oldest first. */
async function entriesOf(conversation: Conversation) {
	return (await conversation.entries({ order: "ascending" }, 200, undefined, context)).items;
}

test("a conversation's turns and its title are recorded with who pays them, when, and what they cost", async () => {
	const { agent, clock, priced } = await open("2027-01-12T09:00:00Z");
	const started = clock.now();
	let id: ConversationId;
	try {
		id = await chat(agent, "hello");
		await agent.usageRecorded();
		const me = agent.as(OWNER);
		const spent = sum(priced, ["conversation", "title"]);
		assert.ok(spent >= PRICES["faux-chat"] + PRICES["faux-quick"]);
		assert.equal(await me.spend(), spent, "their month's spend");
		assert.deepEqual(await me.conversationSpend(id), { spent, warnAt: WARN_AT, ceiling: CEILING });
		const report = await me.usage?.report();
		assert.equal(report?.month, "2027-01");
		assert.equal(report?.total, spent);
		assert.equal(report?.family, 0);
		assert.deepEqual(report?.people, [{ email: OWNER, name: "Me", spent }]);
		assert.deepEqual(report?.days, [{ day: "2027-01-12", spent }]);
		assert.deepEqual(await me.usage?.months(), ["2027-01"]);
	} finally {
		await agent.close();
	}
	const records = await recordsOf("2027-01-12");
	const turns = records.filter((record) => record.kind === "conversation");
	assert.equal(turns.length, priced.filter((item) => item.kind === "conversation").length, "each answer once");
	for (const record of records) {
		assert.equal(record.person, OWNER);
		assert.ok(record.at >= started && record.at <= clock.now(), "at the Harness's time");
		assert.ok(record.output > 0, "with its tokens");
	}
	assert.deepEqual(
		turns.map(({ model, cost }) => ({ model, cost })),
		turns.map(() => ({ model: "faux/faux-chat", cost: PRICES["faux-chat"] })),
	);
	assert.deepEqual(
		records.filter((record) => record.kind === "title").map(({ model, cost }) => ({ model, cost })),
		[{ model: "faux/faux-quick", cost: PRICES["faux-quick"] }],
	);
	assert.ok(
		records.every((record) => !("conversation" in record)),
		"the family's records name no conversation",
	);
});

test("in a shared conversation each turn is paid by whoever sent its message, and one queued behind a run by its own", async () => {
	const { agent } = await open("2027-02-03T09:00:00Z");
	try {
		const me = agent.as(OWNER);
		const you = agent.as(OTHER);
		const id = await chat(agent, "hello");
		await me.share(id, true);
		const conversation = await idle(agent, id);
		const before = (await entriesOf(conversation)).length;
		// The owner's run reads the clock twice; the other person's message, sent meanwhile, waits for it.
		await me.send(conversation, { text: "check the time twice", files: [] }, "shared-owner", "en");
		assert.equal((await me.list("en")).find((listed) => listed.id === id)?.running, true, "the owner's run goes on");
		await you.send(conversation, { text: "and you?", files: [] }, "shared-other", "en");
		await until(async () => {
			await conversation.waitForIdle(context);
			const entries = (await entriesOf(conversation)).slice(before);
			return (
				entries.filter((entry) => entry.kind === "app.message").length === 2 && entries.at(-1)?.kind === "pi.assistant"
			);
		}, "both answered");
		await agent.usageRecorded();
		const entries = (await entriesOf(conversation)).slice(before);
		const answers = (from: number, to: number) =>
			entries.slice(from, to === -1 ? undefined : to).filter((entry) => entry.kind === "pi.assistant").length;
		const second = entries.findIndex(
			(entry) => entry.kind === "app.message" && (entry.data as { by?: string }).by === OTHER,
		);
		const first = entries.findIndex((entry) => entry.kind === "app.message");
		assert.ok(first < second);
		assert.equal(await you.spend(), answers(second, -1) * PRICES["faux-chat"], "theirs: the answers to their message");
		assert.equal((await you.conversationSpend(id)).spent, (await me.conversationSpend(id)).spent, "one spend for both");
		assert.deepEqual(
			(await me.usage?.report())?.people.map(({ email, spent }) => ({ email, spent })),
			[
				{ email: OWNER, spent: await me.spend() },
				{ email: OTHER, spent: answers(second, -1) * PRICES["faux-chat"] },
			],
		);
		assert.ok((await me.spend()) >= answers(first, second) * PRICES["faux-chat"]);
	} finally {
		await agent.close();
	}
});

/** Asks the dev model to schedule `prompt` and approves the card, for the family or not; the schedule's id. */
async function scheduled(agent: Agent, prompt: string, family?: boolean): Promise<number> {
	const me = agent.as(OWNER);
	const id = await me.start({ text: `schedule: ${prompt}`, files: [] }, `schedule-${prompt}`, "en");
	await until(async () => (await me.list("en")).find((listed) => listed.id === id)?.waiting === true, "the card");
	const conversation = await idle(agent, id);
	const call = (await entriesOf(conversation))
		.flatMap((entry) => entry.model ?? [])
		.flatMap((message) => (message.role === "assistant" ? message.content : []))
		.find((part) => part.type === "toolCall" && part.name === "schedule_propose");
	assert.ok(call?.type === "toolCall");
	assert.equal(await me.decideSchedule(conversation, call.id, true, family, "en"), "sent");
	await idle(agent, id);
	const made = (await me.schedules.list()).find((item) => item.schedule.prompt === prompt);
	assert.ok(made, "the schedule is written");
	return made.schedule.id;
}

test("a scheduled run is paid by its task's owner, and a family task's by the family", async () => {
	const { agent } = await open("2027-03-09T09:00:00Z");
	try {
		const me = agent.as(OWNER);
		const own = await scheduled(agent, "What time is it?");
		const family = await scheduled(agent, "What day is it?", true);
		await agent.usageRecorded();
		const before = (await me.usage?.report())?.family;
		assert.equal(before, 0, "the proposals were the owner's turns");
		for (const id of [own, family]) {
			await me.schedules.runNow(id);
			await until(
				async () => (await me.schedules.list()).find((item) => item.schedule.id === id)?.runs[0]?.state === "answered",
				"the run's answer",
			);
		}
		await agent.usageRecorded();
		assert.ok(((await me.usage?.report())?.family ?? 0) >= PRICES["faux-chat"], "the family's run is the family's");
	} finally {
		await agent.close();
	}
	const records = await recordsOf("2027-03-09");
	const runs = records.filter((record) => record.kind === "scheduled");
	assert.ok(
		runs.some((record) => record.person === OWNER),
		"the owner's task's run",
	);
	assert.ok(
		runs.some((record) => record.person === undefined),
		"the family task's run",
	);
	assert.ok(
		records.filter((record) => record.person === undefined).every((record) => record.kind === "scheduled"),
		"nothing else is the family's",
	);
});

test("the guard, a recap and a project's summary are recorded: the first two to their conversation, the last to the family", async () => {
	const { agent, priced } = await open("2027-04-06T09:00:00Z");
	let remembered: ConversationId;
	try {
		const me = agent.as(OWNER);
		await me.catalog?.setMode("note_edit", "auto");
		remembered = await chat(agent, "remember that the bins go out on Tuesday");
		const timed = await chat(agent, "check the time twice");
		const conversation = await idle(agent, timed);
		await until(async () => (await entriesOf(conversation)).some((entry) => entry.kind === RECAP), "the recap");
		const project = await me.projects.create("Kitchen", "refaire cuisine");
		await until(
			async () =>
				(await me.notes.read()).notes.find((note) => note.id === project)?.summary.startsWith("Dev summary") === true,
			"the tidied summary",
		);
		await agent.usageRecorded();
		const kinds = ["conversation", "title", "guard", "recap", "summary"];
		const report = await me.usage?.report();
		assert.equal(report?.total, sum(priced, [...kinds, "labels"]), "every priced answer, once");
		assert.equal(report?.family, sum(priced, ["summary", "labels"]));
		assert.ok(
			(await me.conversationSpend(remembered)).spent >=
				PRICES["faux-chat"] + PRICES["faux-quick"] + PRICES["faux-judge"],
			"the guard's judgement is its conversation's",
		);
	} finally {
		await agent.close();
	}
	const records = await recordsOf("2027-04-06");
	const of = (kind: string) => records.filter((record) => record.kind === kind);
	assert.deepEqual(
		of("guard").map(({ person, model }) => ({ person, model })),
		priced.filter((item) => item.kind === "guard").map(() => ({ person: OWNER, model: "faux/faux-judge" })),
	);
	assert.ok(of("guard").length > 0 && of("recap").length > 0 && of("summary").length === 1);
	assert.ok(of("recap").every((record) => record.person === OWNER && record.model === "faux/faux-quick"));
	assert.equal(of("summary")[0]?.person, undefined, "a project's summary is the family's");
});

test("a response is counted once across restarts: none twice, and one a crash left uncounted at the next start", async () => {
	let id: ConversationId;
	let spent: number;
	{
		const { agent } = await open("2027-05-11T09:00:00Z");
		try {
			id = await chat(agent, "hello");
			await agent.usageRecorded();
			spent = (await agent.as(OWNER).conversationSpend(id)).spent;
		} finally {
			await agent.close();
		}
	}
	const monthTotal = () => between(async (harness) => (await harness.snapshot(UsageMonth, "2027-05", context))?.total);
	assert.equal(await monthTotal(), spent);
	// A response stored in `pi.usage`, the process gone before the ledger's commit.
	await between((harness) =>
		harness.commit(async (tx) => {
			const usage = (await tx.doc(UsageDoc, id)).models["faux/faux-chat"];
			assert.ok(usage);
			usage.output += 12;
			usage.totalTokens += 12;
			usage.cost.output += PRICES["faux-chat"];
			usage.cost.total += PRICES["faux-chat"];
		}, context),
	);
	for (const restart of [1, 2]) {
		const { agent } = await open("2027-05-11T10:00:00Z");
		try {
			await agent.usageRecorded();
			assert.equal(
				(await agent.as(OWNER).conversationSpend(id)).spent,
				spent + PRICES["faux-chat"],
				`start ${restart}`,
			);
		} finally {
			await agent.close();
		}
		assert.equal(await monthTotal(), spent + PRICES["faux-chat"], `the month, start ${restart}`);
	}
	const caught = (await recordsOf("2027-05-11")).filter((record) => record.output === 12);
	assert.deepEqual(
		caught.map(({ person, kind, cost }) => ({ person, kind, cost })),
		[{ person: OWNER, kind: "conversation", cost: PRICES["faux-chat"] }],
	);
});

test("counting starts at the deploy: a conversation's earlier spend is never charged, however late it is seen", async () => {
	// A conversation from before the ledger, with what it already cost.
	const id = await between(async (harness) => {
		const conversation = await harness.createConversation({ ownership: { kind: "ownerless" } }, context);
		await harness.commit(async (tx) => {
			(await tx.doc(UsageDoc, conversation.id)).models["faux/faux-chat"] = {
				input: 1000,
				output: 1000,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 2000,
				cost: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0, total: 5 },
			};
		}, context);
		return conversation.id;
	});
	const { agent, priced } = await open("2027-06-08T09:00:00Z");
	try {
		const me = agent.as(OWNER);
		assert.equal((await me.conversationSpend(id)).spent, 0, "nothing old counts");
		assert.equal((await me.usage?.report())?.total, 0);
		// Written in only now, long after the start that counted it.
		const conversation = await idle(agent, id);
		await me.send(conversation, { text: "hello", files: [] }, "old-hello", "en");
		await idle(agent, id);
		await titled(agent, id);
		await agent.usageRecorded();
		const spent = sum(priced, ["conversation", "title"]);
		assert.equal((await me.conversationSpend(id)).spent, spent, "only what it cost since");
		assert.equal((await me.usage?.report())?.total, spent);
	} finally {
		await agent.close();
	}
});

test("a version and a branch carry what their source cost, and count their own answers on top, once in the month", async () => {
	const { agent, priced } = await open("2027-07-13T09:00:00Z");
	try {
		const me = agent.as(OWNER);
		const id = await chat(agent, "hello");
		await agent.usageRecorded();
		const source = await idle(agent, id);
		const before = (await me.conversationSpend(id)).spent;
		const entries = await entriesOf(source);
		const asked = entries.find((entry) => entry.kind === "app.message");
		const answer = entries.filter((entry) => entry.kind === "pi.assistant").at(-1);
		assert.ok(asked && answer);

		// Asked again: a new conversation that takes what a fork would, its first message's answers its own.
		const again = await me.retry(source, asked.id, "en");
		await idle(agent, again);
		await agent.usageRecorded();
		const answered = priced.filter((item) => item.kind === "conversation").length;
		const own = (await me.conversationSpend(again)).spent - before;
		assert.ok(own >= PRICES["faux-chat"], "its own answer on top of its source's");

		// A branch from the answer: a fork, whose own usage starts from nothing.
		const branch = await me.branch(source, answer.id as EntryId);
		assert.equal((await me.conversationSpend(branch)).spent, before, "a branch starts at its source's spend");
		await me.send(await idle(agent, branch), { text: "go on", files: [] }, "branch-go-on", "en");
		await idle(agent, branch);
		await agent.usageRecorded();
		const added = (priced.filter((item) => item.kind === "conversation").length - answered) * PRICES["faux-chat"];
		assert.ok(added > 0);
		assert.equal((await me.conversationSpend(branch)).spent, before + added, "its first answer counted");
		assert.equal(
			(await me.usage?.report())?.total,
			sum(priced, ["conversation", "title"]),
			"carried spend is never charged",
		);
	} finally {
		await agent.close();
	}
});

test("an erased conversation leaves no number in the family's records, and what it cost stays in the month", async () => {
	let id: ConversationId;
	let total: number | undefined;
	{
		const { agent } = await open("2027-08-10T09:00:00Z");
		try {
			const me = agent.as(OWNER);
			id = await chat(agent, "hello");
			await agent.usageRecorded();
			total = (await me.usage?.report())?.total;
			const conversation = await me.get(id);
			assert.ok(conversation);
			await me.remove(conversation);
		} finally {
			await agent.close();
		}
	}
	// The next start erases it.
	const { agent } = await open("2027-08-10T10:00:00Z");
	try {
		assert.equal(await agent.as(OWNER).get(id), undefined);
		assert.equal((await agent.as(OWNER).usage?.report("2027-08"))?.total, total, "its spend stays in the month");
	} finally {
		await agent.close();
	}
	await between(async (harness) => {
		assert.equal(await harness.conversation(id, context), undefined);
		assert.equal(await harness.snapshot(ConversationSpend, id, context), undefined, "its own spend went with it");
	});
	const records = await recordsOf("2027-08-10");
	assert.ok(records.length > 0);
	for (const record of records) {
		assert.deepEqual(
			Object.keys(record).filter(
				(key) => !["at", "person", "kind", "model", "input", "output", "cacheRead", "cacheWrite", "cost"].includes(key),
			),
			[],
		);
	}
});

test("days and months are the family's: a request at 00:30 in Paris is the next day's, and the next month's", async () => {
	// 30 September 2027, 23:30 in Paris, then 1 October 00:30, though both are 30 September in UTC.
	const { agent, clock, priced } = await open("2027-09-30T21:30:00Z");
	try {
		const me = agent.as(OWNER);
		const id = await chat(agent, "hello");
		await agent.usageRecorded();
		const september = sum(priced);
		clock.advance(Date.parse("2027-09-30T22:30:00Z"));
		await me.send(await idle(agent, id), { text: "and now?", files: [] }, "midnight", "en");
		await idle(agent, id);
		await agent.usageRecorded();
		assert.deepEqual((await me.usage?.report("2027-09"))?.days, [{ day: "2027-09-30", spent: september }]);
		assert.deepEqual((await me.usage?.report("2027-10"))?.days, [
			{ day: "2027-10-01", spent: sum(priced) - september },
		]);
		assert.deepEqual((await me.usage?.months())?.slice(0, 2), ["2027-10", "2027-09"]);
		assert.equal(await me.spend(), sum(priced) - september, "this month's alone");
	} finally {
		await agent.close();
	}
});

test("a budget's 80% and 100% are each marked once in the month, and each tells the listener once", async () => {
	const { agent } = await open("2027-11-09T09:00:00Z");
	try {
		const me = agent.as(OWNER);
		await me.usage?.setLimits({ budget: 1 });
		const alerts: [number, string][] = [];
		agent.onBudgetAlert((level, month) => alerts.push([level, month]));
		const id = await chat(agent, "hello");
		const conversation = await idle(agent, id);
		await agent.usageRecorded();
		assert.equal(alerts.length, 0, "not yet");
		for (let turn = 0; ((await me.usage?.report())?.total ?? 0) < 1.5; turn += 1) {
			await me.send(conversation, { text: "hello", files: [] }, `budget-${turn}`, "en");
			await idle(agent, id);
			await agent.usageRecorded();
			const total = (await me.usage?.report())?.total ?? 0;
			assert.deepEqual(
				alerts.map(([level]) => level),
				[80, 100].filter((level) => total >= level / 100),
				`at $${total}`,
			);
		}
		assert.deepEqual(alerts, [
			[80, "2027-11"],
			[100, "2027-11"],
		]);
		const marked = (await me.usage?.report())?.alerts ?? [];
		assert.deepEqual(
			marked.map((alert) => alert.level),
			[80, 100],
		);
		assert.ok(marked.every((alert) => alert.at >= Date.parse("2027-11-09T09:00:00Z")));
		await me.usage?.setLimits({ budget: null });
	} finally {
		await agent.close();
	}
});

test("only the owner reads the family's usage; each person reads their own spend and that of the conversations they read", async () => {
	const { agent } = await open("2027-12-07T09:00:00Z");
	try {
		const me = agent.as(OWNER);
		const you = agent.as(OTHER);
		assert.ok(me.usage);
		assert.equal(you.usage, undefined);
		const id = await chat(agent, "hello");
		assert.equal(await you.spend(), 0);
		await assert.rejects(you.conversationSpend(id), NotYours);
		await chat(agent, "hello", OTHER);
		await agent.usageRecorded();
		assert.ok((await you.spend()) > 0);
		assert.equal((await me.spend()) + (await you.spend()), (await me.usage?.report())?.total);
	} finally {
		await agent.close();
	}
});

test("the owner's limits take their defaults until set, refuse a bad number whole, and clear with an empty value", async () => {
	const { agent } = await open("2028-01-11T09:00:00Z");
	try {
		const usage = agent.as(OWNER).usage;
		assert.ok(usage);
		assert.deepEqual(await usage.limits(), { warnAt: 2, ceiling: 10, personCaps: {} });
		// A cap for someone the form does not list, as one rendered before they were removed, is ignored, bad or not, and
		// the rest is saved.
		assert.deepEqual(await usage.setLimits({ budget: 40, personCaps: { [OTHER]: 5 } }), {
			warnAt: 2,
			ceiling: 10,
			budget: 40,
			personCaps: {},
		});
		assert.deepEqual((await usage.setLimits({ budget: 45, personCaps: { [OTHER]: -2, " ": 1 } })).budget, 45);
		assert.deepEqual(
			(await usage.people()).map((person) => person.email),
			[OWNER],
		);
		// Listed once they gave a name, who never spent.
		await agent.as(OTHER).setName("You");
		const set = await usage.setLimits({ budget: 50, familyCap: 80, warnAt: 3, personCaps: { [OTHER]: 5 } });
		assert.deepEqual(set, { warnAt: 3, ceiling: 10, budget: 50, familyCap: 80, personCaps: { [OTHER]: 5 } });
		// Each with the limit the page names, and whose cap.
		const refused: [LimitsChange, string, string?][] = [
			[{ budget: -1 }, "budget"],
			[{ familyCap: Number.NaN }, "familyCap"],
			[{ budget: Number.POSITIVE_INFINITY }, "budget"],
			[{ warnAt: 0 }, "warnAt"],
			[{ ceiling: 0 }, "ceiling"],
			[{ personCaps: { [OTHER]: -2 } }, "personCap", OTHER],
			[{ budget: 10, ceiling: 0 }, "ceiling"],
		];
		for (const [bad, limit, person] of refused) {
			await assert.rejects(
				usage.setLimits(bad),
				(error) => error instanceof LimitsError && error.limit === limit && error.person === person,
				JSON.stringify(bad),
			);
		}
		assert.deepEqual(await usage.limits(), set, "a refused change changes nothing");
		const cleared = await usage.setLimits({ budget: null, warnAt: null, personCaps: { [OTHER]: null, [OWNER]: 0 } });
		assert.deepEqual(cleared, { warnAt: 2, ceiling: 10, familyCap: 80, personCaps: { [OWNER]: 0 } });
		// Someone who never spent, capped all the same.
		const people = await usage.people();
		assert.deepEqual(
			people.map(({ email, cap }) => ({ email, cap })),
			[
				{ email: OWNER, cap: 0 },
				{ email: OTHER, cap: undefined },
			],
		);
		await usage.setLimits({ personCaps: { [OTHER]: 1 } });
		assert.ok(
			(await usage.people()).some((person) => person.email === OTHER && person.cap === 1 && person.spent === 0),
		);
		// Cleared before the owner writes: their cap of 0 would keep the message from the model (`caps.ts`).
		await usage.setLimits({ familyCap: null, personCaps: { [OWNER]: null, [OTHER]: null } });
		assert.equal((await agent.as(OWNER).conversationSpend(await chat(agent, "hello"))).warnAt, 2);
	} finally {
		await agent.close();
	}
});

test("a cap is reached by the family's total for everyone, or by a person's own total for them, the owner included", () => {
	const totals = { total: 10, family: 2, people: { [OWNER]: 3, [OTHER]: 5 }, days: {}, alerts: {} };
	const limits = { warnAt: 2, ceiling: 10, personCaps: {} };
	assert.equal(capReached(totals, limits, OWNER), undefined, "no cap set");
	assert.equal(capReached(totals, { ...limits, familyCap: 10 }, OTHER), "family");
	assert.equal(capReached(totals, { ...limits, familyCap: 10 }, undefined), "family", "a family task's too");
	assert.equal(capReached(totals, { ...limits, familyCap: 20, personCaps: { [OWNER]: 3 } }, OWNER), "person");
	assert.equal(capReached(totals, { ...limits, personCaps: { [OWNER]: 3 } }, OTHER), undefined);
	assert.equal(capReached(totals, { ...limits, personCaps: { [OTHER]: 6 } }, OTHER), undefined, "below their cap");
	assert.equal(capReached(totals, { ...limits, personCaps: { [OWNER]: 3 } }, undefined), undefined);
});

test("a new owner's address takes over the old one's cap and this month's spend", async () => {
	const at = Date.parse("2028-02-08T09:00:00Z");
	await between(async (harness) => {
		await harness.commit(async (tx) => {
			(await tx.doc(UsageLimits)).personCaps[OWNER] = 4;
			(await tx.doc(UsageMonth, "2028-02", null)).people[OWNER] = 1.5;
			(await tx.doc(UsageMonth, "2028-01", null)).people[OWNER] = 0.5;
		}, context);
		await handOver(harness, "new@example.org", at);
		assert.deepEqual((await harness.snapshot(UsageLimits, context))?.personCaps, { "new@example.org": 4 });
		assert.deepEqual((await harness.snapshot(UsageMonth, "2028-02", context))?.people, { "new@example.org": 1.5 });
		assert.equal(
			(await harness.snapshot(UsageMonth, "2028-01", context))?.people[OWNER],
			0.5,
			"an earlier month stays",
		);
		await handOver(harness, OWNER, at);
		await harness.commit(async (tx) => {
			delete (await tx.doc(UsageLimits)).personCaps[OWNER];
		}, context);
	});
});
