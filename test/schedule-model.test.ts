// A scheduled task's own entry of MODELS: taken from the conversation it was proposed in unless the card chose another,
// kept by a change the assistant proposes, changed on the Scheduled page, and `default` while MODELS lacks it. Each
// run's conversation answers from it and its composer reads it. Two names of the dev model stand in for two models,
// and an answer records the model it came from. One scenario on one database, in order.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createModels } from "@earendil-works/pi-ai/models";
import type { Conversation, ConversationId, SetTimer } from "@earendil-works/pi-durable";
import type { ModelsSetting } from "../src/config.ts";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-schedule-model-"));
delete process.env.MODELS;
process.env.TZ = "Europe/Paris";
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
delete process.env.ACCESS_TEAM;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { devModelProvider } = await import("../src/agent/dev-model.ts");
const { entriesOf } = await import("../src/agent/models.ts");
const { MESSAGE } = await import("../src/agent/message-model.ts");
const { createApp } = await import("../src/server/app.tsx");
const { ScheduleCard } = await import("../src/ui/scheduled.tsx");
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
/** MODELS once the owner took Deep out and offered Other instead. */
const WITHOUT_DEEP: ModelsSetting = {
	...BOTH,
	models: { Quick: { model: "faux/faux-1", thinking: "off" }, Other: { model: "faux/faux-2", thinking: "off" } },
};

/** Monday 11 January 2027, 13:00 in Paris, going on: no task's 07:30 comes while the file runs. */
const START = Date.parse("2027-01-11T12:00:00Z");
const offset = START - Date.now();
const setTimer: SetTimer = (callback, delayMs) => {
	const timer = setTimeout(callback, Math.min(Math.max(0, delayMs), 2 ** 31 - 1));
	timer.unref();
	return () => clearTimeout(timer);
};
const clock = { now: () => Date.now() + offset, setTimer };

/** The agent on `setting`, the dev model under both names. */
function open(setting: ModelsSetting): Promise<Agent> {
	const models = createModels();
	models.setProvider(devModelProvider(["faux-1", "faux-2"]));
	return openAgent(clock, { models, ...entriesOf(models, setting) });
}

/** Waits up to ten seconds for `check` to hold. */
async function until(check: () => Promise<boolean> | boolean, what: string) {
	const deadline = Date.now() + 10_000;
	while (!(await check())) {
		assert.ok(Date.now() < deadline, `${what} within 10 s`);
		await sleep(25);
	}
}

/** A POST from htmx to the app, with a form's fields. */
function post(path: string, values: Record<string, string>, from = "/scheduled") {
	return new Request(`http://localhost${path}`, {
		method: "POST",
		headers: { "hx-request": "true", "hx-current-url": `http://localhost${from}` },
		body: new URLSearchParams(values),
	});
}

/** The model ID of each answer of `conversation`, in order. */
async function answers(conversation: Conversation): Promise<string[]> {
	return (await conversation.entries({ order: "ascending" }, 500, undefined, context)).items.flatMap((entry) =>
		(entry.model ?? []).flatMap((message) => (message.role === "assistant" ? [message.model] : [])),
	);
}

/** The latest schedule_propose call of conversation `id`, once its card waits. */
async function cardOf(agent: Agent, id: ConversationId): Promise<string> {
	const me = agent.as(OWNER);
	await until(async () => (await me.list("en")).find((chat) => chat.id === id)?.waiting === true, "the card");
	const conversation = await me.get(id);
	assert.ok(conversation);
	const call = (await conversation.entries({}, 50, undefined, context)).items
		.flatMap((entry) => entry.model ?? [])
		.flatMap((message) => (message.role === "assistant" ? message.content : []))
		.filter((part) => part.type === "toolCall" && part.name === "schedule_propose")
		.at(-1);
	assert.ok(call?.type === "toolCall");
	return call.id;
}

/** Waits for the decision on conversation `id`'s card to be read. */
async function decided(agent: Agent, id: ConversationId): Promise<void> {
	const me = agent.as(OWNER);
	await until(async () => (await me.list("en")).find((chat) => chat.id === id)?.running === false, "the decision read");
}

/** Schedule `id` as stored. */
async function scheduleOf(agent: Agent, id: number) {
	const item = (await agent.as(OWNER).schedules.list()).find((listed) => listed.schedule.id === id);
	assert.ok(item, `schedule ${id} is there`);
	return item.schedule;
}

/** Runs schedule `id` now and waits for its answer: its conversation, and the models its answers came from. */
async function runNow(agent: Agent, id: number): Promise<{ conversation: ConversationId; models: string[] }> {
	const me = agent.as(OWNER);
	const before = (await me.schedules.list()).find((item) => item.schedule.id === id)?.runs.length ?? 0;
	await me.schedules.runNow(id);
	let conversation: ConversationId | undefined;
	await until(async () => {
		const runs = (await me.schedules.list()).find((item) => item.schedule.id === id)?.runs ?? [];
		conversation = runs.length > before && runs[0]?.state === "answered" ? runs[0].conversation : undefined;
		return conversation !== undefined;
	}, "the run's answer");
	assert.ok(conversation);
	const run = await me.get(conversation);
	assert.ok(run);
	await run.waitForIdle(context);
	return { conversation, models: await answers(run) };
}

/** The newest schedule, which the card just approved made. */
async function newest(agent: Agent): Promise<number> {
	const ids = (await agent.as(OWNER).schedules.list()).map((item) => item.schedule.id);
	return Math.max(...ids);
}

let agent: Agent;
// Each test leaves the agent open for the next, but a failed one must not keep the process up.
after(async () => {
	await (agent as Agent | undefined)?.close().catch(() => undefined);
});
/** The task proposed from a conversation on Deep, then one from a conversation nobody switched. */
let deep: number;
let plain: number;
/** The conversation on Deep the first task was proposed in. */
let deepChat: ConversationId;

test("a task approved untouched from a conversation on an entry runs on it, and an approved change keeps it", async () => {
	agent = await open(BOTH);
	const app = createApp(agent);
	const me = agent.as(OWNER);
	const chat = await me.start({ text: "schedule: say hello", files: [] }, "schedule-deep", "en", { model: "Deep" });
	deepChat = chat;
	const call = await cardOf(agent, chat);
	// The card offers every entry, the conversation's ticked, which it posts left so.
	const page = await (await app.fetch(new Request(`http://localhost/c/${chat}`))).text();
	assert.match(page, /<select class="select h-8 w-auto" id="scheduling-[^"]+-entry" name="entry">/);
	assert.match(page, /<option value="Quick">Quick<\/option><option value="Deep" selected="">Deep<\/option>/);
	const response = await app.fetch(
		post(`/c/${chat}/schedule`, { call, decision: "approve", entry: "Deep" }, `/c/${chat}`),
	);
	assert.equal(response.status, 204);
	await decided(agent, chat);
	deep = await newest(agent);
	assert.equal((await scheduleOf(agent, deep)).entry, "Deep");

	const run = await runNow(agent, deep);
	assert.deepEqual(run.models, ["faux-2"]);
	const conversation = await me.get(run.conversation);
	assert.ok(conversation);
	const configured = await conversation.agent(context);
	assert.equal(`${configured.model?.modelId} ${configured.thinkingLevel}`, "faux-2 high");
	assert.equal((await me.model.of(run.conversation)).current, "Deep", "its composer reads the task's entry");

	// A change the assistant proposes and they approve, here from a conversation nobody switched, keeps the task's
	// entry, and its card offers none.
	const other = await me.start({ text: "change the schedule", files: [] }, "change-deep", "en");
	const change = await cardOf(agent, other);
	const changePage = await (await app.fetch(new Request(`http://localhost/c/${other}`))).text();
	assert.match(changePage, /scheduling-/);
	assert.doesNotMatch(changePage, /name="entry"/, "a change's card offers no entry");
	const opened = await me.get(other);
	assert.ok(opened);
	assert.equal(await me.decideSchedule(opened, change, true, undefined, "en"), "sent");
	await decided(agent, other);
	const changed = await scheduleOf(agent, deep);
	assert.equal(changed.rule.time, "08:00");
	assert.equal(changed.entry, "Deep");
});

test("a task approved untouched from a conversation nobody switched follows the default, its runs on it", async () => {
	const app = createApp(agent);
	const me = agent.as(OWNER);
	const chat = await me.start({ text: "schedule: say hi", files: [] }, "schedule-plain", "en");
	const call = await cardOf(agent, chat);
	// The default is ticked with an empty value: the task follows it, as the card showed, even once the conversation
	// switched to another entry in the composer, which does not draw the card again.
	const page = await (await app.fetch(new Request(`http://localhost/c/${chat}`))).text();
	assert.match(page, /<option value="" selected="">Quick<\/option><option value="Deep">Deep<\/option>/);
	await me.model.choose(chat, "Deep");
	const response = await app.fetch(post(`/c/${chat}/schedule`, { call, decision: "approve", entry: "" }, `/c/${chat}`));
	assert.equal(response.status, 204);
	await decided(agent, chat);
	plain = await newest(agent);
	assert.equal((await scheduleOf(agent, plain)).entry, undefined, "no entry stored: it follows the default");
	const run = await runNow(agent, plain);
	assert.deepEqual(run.models, ["faux-1"]);
	assert.deepEqual(await me.model.of(run.conversation), {
		options: (await me.model.draft()).options,
		current: "Quick",
	});
	// The run's message went out on Quick: a reply on another entry says so, as in any conversation.
	await me.model.choose(run.conversation, "Deep");
	const conversation = await me.get(run.conversation);
	assert.ok(conversation);
	await me.send(conversation, { text: "and now?", files: [] }, "reply-deep", "en");
	await conversation.waitForIdle(context);
	assert.deepEqual(await answers(conversation), ["faux-1", "faux-2"]);
	const lines = (await conversation.entries({ order: "ascending" }, 500, undefined, context)).items.flatMap((entry) =>
		entry.kind === MESSAGE && (entry.data as { model?: unknown }).model !== undefined
			? [(entry.data as { model?: unknown }).model]
			: [],
	);
	assert.deepEqual(lines, [{ entry: "Deep", by: OWNER }]);
});

test("an entry chosen on the card is stored and its runs use it, and a name that is no entry is refused", async () => {
	const app = createApp(agent);
	const me = agent.as(OWNER);
	const chat = await me.start({ text: "schedule: say hey", files: [] }, "schedule-chosen", "en");
	const call = await cardOf(agent, chat);
	const forged = await app.fetch(
		post(`/c/${chat}/schedule`, { call, decision: "approve", entry: "Nope" }, `/c/${chat}`),
	);
	assert.equal(forged.status, 400);
	assert.equal(
		(await me.list("en")).find((listed) => listed.id === chat)?.waiting,
		true,
		"the card stays open after a refused name",
	);
	const response = await app.fetch(
		post(`/c/${chat}/schedule`, { call, decision: "approve", entry: "Deep" }, `/c/${chat}`),
	);
	assert.equal(response.status, 204);
	await decided(agent, chat);
	const chosen = await newest(agent);
	assert.equal((await scheduleOf(agent, chosen)).entry, "Deep");
	assert.deepEqual((await runNow(agent, chosen)).models, ["faux-2"]);
	assert.equal((await me.model.of(chat)).current, "Quick", "the conversation itself stays on its entry");
});

test("the page names a task's entry, and its form changes it, a form saved as it was changing nothing", async () => {
	const app = createApp(agent);
	const page = await (await app.fetch(new Request("http://localhost/scheduled"))).text();
	const row = (id: number) =>
		page.slice(page.indexOf(`id="schedule-${id}"`), page.indexOf("</article>", page.indexOf(`id="schedule-${id}"`)));
	assert.match(row(deep), /<span class="badge" data-variant="outline" title="Model">Deep<\/span>/);
	assert.match(row(plain), /<span class="badge" data-variant="outline" title="Model">Quick<\/span>/);

	const form = await (
		await app.fetch(new Request(`http://localhost/scheduled/${plain}/edit`, { headers: { "hx-request": "true" } }))
	).text();
	assert.match(form, /<option value="" selected="">Quick<\/option><option value="Deep">Deep<\/option>/);
	const fields = { title: "Dev schedule", prompt: "say hi", repeat: "daily", time: "07:30", family: "" };
	const kept = await app.fetch(post(`/scheduled/${plain}`, { ...fields, entry: "" }));
	assert.equal(kept.headers.get("hx-retarget"), "#notes-main");
	assert.equal((await scheduleOf(agent, plain)).entry, undefined, "saved as it was, it still follows the default");
	assert.deepEqual((await runNow(agent, plain)).models, ["faux-1"]);

	assert.equal((await app.fetch(post(`/scheduled/${plain}`, { ...fields, entry: "Nope" }))).status, 400);
	assert.equal((await scheduleOf(agent, plain)).entry, undefined);
	const saved = await app.fetch(post(`/scheduled/${plain}`, { ...fields, entry: "Deep" }));
	assert.equal(saved.headers.get("hx-retarget"), "#notes-main");
	assert.equal((await scheduleOf(agent, plain)).entry, "Deep");
	assert.deepEqual((await runNow(agent, plain)).models, ["faux-2"]);
});

test("a task whose entry left MODELS runs on the default, keeps the name, and its row, card and form say so", async () => {
	await agent.close();
	agent = await open(WITHOUT_DEEP);
	const app = createApp(agent);
	const me = agent.as(OWNER);
	const run = await runNow(agent, deep);
	assert.deepEqual(run.models, ["faux-1"]);
	assert.deepEqual(await me.model.of(run.conversation), {
		options: (await me.model.draft()).options,
		current: "Quick",
		missing: "Deep",
	});
	assert.equal((await scheduleOf(agent, deep)).entry, "Deep");

	// Its row names the entry it keeps, as no longer offered.
	const listed = await (await app.fetch(new Request("http://localhost/scheduled"))).text();
	assert.match(listed, /<span class="badge" data-variant="outline" title="Model">Deep \(no longer offered\)<\/span>/);

	// A card in a conversation whose entry left MODELS shows it as no longer offered, and posts it left so.
	const conversation = await me.get(deepChat);
	assert.ok(conversation);
	await me.send(conversation, { text: "schedule: say bye", files: [] }, "schedule-gone", "en");
	const call = await cardOf(agent, deepChat);
	const page = await (await app.fetch(new Request(`http://localhost/c/${deepChat}`))).text();
	assert.match(
		page,
		/<option value="Deep" selected="">Deep \(no longer offered\)<\/option><option value="Quick">Quick<\/option><option value="Other">Other<\/option>/,
	);
	const approved = await app.fetch(
		post(`/c/${deepChat}/schedule`, { call, decision: "approve", entry: "Deep" }, `/c/${deepChat}`),
	);
	assert.equal(approved.status, 204);
	await decided(agent, deepChat);
	assert.equal((await scheduleOf(agent, await newest(agent))).entry, "Deep");

	const form = await (
		await app.fetch(new Request(`http://localhost/scheduled/${deep}/edit`, { headers: { "hx-request": "true" } }))
	).text();
	assert.match(
		form,
		/<option value="" selected="">Deep \(no longer offered\)<\/option><option value="Quick">Quick<\/option><option value="Other">Other<\/option>/,
	);
	assert.match(form, /Deep is no longer offered: its runs use Quick until it comes back\./);
	// Saved as it was, it keeps the name for when Deep comes back; the default chosen by its name replaces it.
	const fields = { title: "Dev schedule", prompt: "say hello", repeat: "daily", time: "08:00", family: "" };
	await app.fetch(post(`/scheduled/${deep}`, { ...fields, entry: "" }));
	assert.equal((await scheduleOf(agent, deep)).entry, "Deep");
	await app.fetch(post(`/scheduled/${deep}`, { ...fields, entry: "Quick" }));
	assert.equal((await scheduleOf(agent, deep)).entry, "Quick");
});

test("a card shows no choice of entry when MODELS has one", async () => {
	const proposal = {
		title: "Hello",
		prompt: "Say hello",
		rule: { repeat: "daily", time: "07:30" },
		family: false,
		next: START + 86_400_000,
	} as const;
	const card = (options: { name: string; model: string; thinking: "off"; default?: true }[]) =>
		String(
			ScheduleCard({
				call: { type: "toolCall", id: "call-1", name: "schedule_propose", arguments: {} },
				proposal,
				draw: { post: "/c/1/schedule", web: false, now: START, models: { options, current: "Quick" } },
				language: "en",
				timeZone: "Europe/Paris",
			}),
		);
	assert.doesNotMatch(card([{ name: "Quick", model: "faux-1", thinking: "off", default: true }]), /name="entry"/);
	assert.match(
		card([
			{ name: "Quick", model: "faux-1", thinking: "off", default: true },
			{ name: "<b>Deep</b>", model: "faux-2", thinking: "off" },
		]),
		/<option value="&lt;b&gt;Deep&lt;\/b&gt;">&lt;b&gt;Deep&lt;\/b&gt;<\/option>/,
	);
});
