// The family's limits: once this month's cap is reached, the family's or a person's own, a person's next message, card
// answer or version stays in the conversation, is not sent, and a notice under it says why; nothing reaches the model,
// not even a title. Ask again makes no version then, and says the limit is still reached. A run under way goes on. The
// model is the dev model at set prices (`costly-model.ts`), whose log says every request that went; each test is in a
// month of its own, since the month's totals are the database's.
import "./instance.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import {
	type Conversation,
	type ConversationId,
	createRegistry,
	type EntryId,
	type EntryRecord,
	Harness,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { NoticeData } from "../src/extensions/conversations/steps.ts";
import { fakeClock } from "./fake-clock.ts";
import { ENDPOINT, KEYS, pushService } from "./push-service.ts";
import { approveRoutine } from "./routine-card.ts";
import { until } from "./until.ts";

process.env.TZ = "Europe/Paris";
const service = pushService();
const { pushed, restore } = service;
after(restore);

const { context, openAgent } = await import("../src/agent/agent.ts");
const { costlyModels, PRICES } = await import("./costly-model.ts");
const { scriptedModels } = await import("./scripted-model.ts");
const { ASK_TOOL, REPLIED } = await import("../src/extensions/questions/ask.ts");
const { MESSAGE } = await import("../src/extensions/conversations/message-model.ts");
const { NOTICE } = await import("../src/extensions/conversations/steps.ts");
const { Entries } = await import("../src/ui/chat.tsx");
const { RoutineList } = await import("../src/ui/routines.tsx");
const { ROUTINE_MESSAGE } = await import("../src/extensions/routines/routines.ts");
const { UsageMonth } = await import("../src/extensions/usage/usage-model.ts");
const { createApp } = await import("../src/server/app.tsx");

type Agent = Awaited<ReturnType<typeof openAgent>>;

const OWNER = "me@localhost";
const OTHER = "you@localhost";

/** The agent on the priced model, in the month `start` is in, with no limit set; `priced` logs every request. */
async function open(start: string) {
	const built = costlyModels();
	const agent = await openAgent(fakeClock(Date.parse(start)), built);
	// Named, the other is listed, so they can be capped before they spend.
	await agent.as(OTHER).setName("You");
	await agent
		.as(OWNER)
		.usage?.setLimits({ familyCap: null, ceiling: null, budget: null, personCaps: { [OWNER]: null, [OTHER]: null } });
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

/** The app as `person` sees it, the agent standing for theirs whoever signs in. */
function appAs(agent: Agent, person: string) {
	return createApp({ ...agent, as: () => agent.as(person) } as Agent);
}

/**
 * Posts `fields` to `path` as `person`, reading in `language`, as a button does: the answer's status, the limit that
 * refused it, its text, and the version it goes to.
 */
async function press(agent: Agent, person: string, path: string, fields: Record<string, string>, language: string) {
	const response = await appAs(agent, person).fetch(
		new Request(`http://localhost${path}`, {
			method: "POST",
			headers: { "hx-request": "true", cookie: `lang=${language}` },
			body: new URLSearchParams(fields),
		}),
	);
	const redirect = response.headers.get("hx-redirect");
	return {
		status: response.status,
		limit: response.headers.get("limit-reached"),
		text: response.status === 409 ? await response.text() : "",
		version: redirect === null ? undefined : (Number(redirect.replace("/c/", "")) as ConversationId),
	};
}

/** Presses Ask again under message `entry` of conversation `id`, as `person` reading in `language`. */
const askAgain = (agent: Agent, person: string, id: ConversationId, entry: number | undefined, language = "en") =>
	press(agent, person, `/c/${id}/retry`, { entry: String(entry) }, language);

/** Presses Send now on queued message `submission` of conversation `id`, as `person` reading in `language`. */
const sendNow = (agent: Agent, person: string, id: ConversationId, submission: number, language = "en") =>
	press(agent, person, `/c/${id}/queue/${submission}/steer`, {}, language);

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
		// Ask again under it tells the owner where to raise the cap first.
		assert.deepEqual(await askAgain(agent, OWNER, mine, (await me.forkMarks(mine)).retry), {
			status: 409,
			limit: "family",
			text: "This month's limit is still reached. Raise it on the usage page first.",
			version: undefined,
		});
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
		const conversation = await me.get(id);
		assert.ok(conversation);
		await until(async () => (await me.list("en")).find((listed) => listed.id === id)?.waiting === true, "the card");
		const call = await askedCall(conversation);
		await agent.usageRecorded();
		await me.usage?.setLimits({ personCaps: { [OWNER]: await me.spend() } });
		const before = priced.length;
		const reply = { picked: [[1]], texts: [] };
		assert.equal(await me.answer(conversation, call, reply), "sent");
		assert.equal(await me.answer(conversation, call, reply), "sent");
		let entries = await entriesOf(conversation);
		assert.equal(entries.filter((entry) => entry.kind === REPLIED).length, 0, "not answered");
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
		assert.equal(await me.answer(conversation, call, reply), "sent");
		await idle(agent, id);
		entries = await entriesOf(conversation);
		assert.equal(entries.filter((entry) => entry.kind === REPLIED).length, 1);
		assert.equal(entries.at(-1)?.kind, "pi.assistant");
	} finally {
		await agent.close();
	}
});

test("Ask again under a refused message makes no version while capped and says why, and sends it once raised", async () => {
	const { agent, priced } = await open("2028-04-11T09:00:00Z");
	try {
		const you = agent.as(OTHER);
		const id = await chat(agent, "hello", OTHER);
		await agent.as(OWNER).usage?.setLimits({ personCaps: { [OTHER]: await you.spend() } });
		const conversation = await idle(agent, id, OTHER);
		await you.send(conversation, { text: "once more", files: [] }, "retry-capped", "en");
		const before = priced.length;
		const marks = await you.forkMarks(id);
		const entries = await entriesOf(conversation);
		const refused = entries.at(-2);
		assert.ok(refused !== undefined);
		assert.equal(marks.retry, refused.id, "Ask again is offered under it");
		const view = { conversation: { id }, entries, docs: {}, forks: marks };
		// biome-ignore lint/suspicious/noExplicitAny: the transcript as the page has it, without its documents
		const page = String(await Entries({ view: view as any, language: "en" }).toString());
		assert.match(page, /Ask the administrator for more/);
		assert.match(page, /class="failed-retry"/);
		assert.doesNotMatch(page, /data-limit="person"[^>]*data-variant="destructive"/);
		// Its button names the line that says why it is refused, hidden until then.
		assert.match(page, new RegExp(`data-refusal="retry-refusal-${refused.id}"`));
		assert.match(page, new RegExp(`<p id="retry-refusal-${refused.id}" class="limit-refusal" hidden=""></p>`));

		// Pressed while capped, in either language and however often: no version, nothing written or sent.
		assert.deepEqual(await askAgain(agent, OTHER, id, refused.id), {
			status: 409,
			limit: "person",
			text: "This month's limit is still reached. Ask the administrator for more.",
			version: undefined,
		});
		assert.deepEqual(await askAgain(agent, OTHER, id, refused.id, "fr"), {
			status: 409,
			limit: "person",
			text: "La limite de ce mois est toujours atteinte. Demande à l’administrateur de l’augmenter.",
			version: undefined,
		});
		assert.equal((await you.forkMarks(id)).versions, undefined, "no version");
		assert.deepEqual(await entriesOf(conversation), entries, "nothing written");
		await agent.usageRecorded();
		assert.equal(priced.length, before, "nothing reached the model");

		// Raised, Ask again makes the version, which sends the message.
		await agent.as(OWNER).usage?.setLimits({ personCaps: { [OTHER]: null } });
		const made = await askAgain(agent, OTHER, id, refused.id);
		assert.equal(made.status, 204);
		assert.ok(made.version !== undefined && made.version !== id);
		const answered = await entriesOf(await idle(agent, made.version, OTHER));
		assert.equal(answered.filter((entry) => (entry.data as { text?: string })?.text === "once more").length, 1);
		assert.equal(answered.at(-1)?.kind, "pi.assistant");
		assert.equal(Object.values((await you.forkMarks(made.version)).versions ?? {})[0]?.count, 2, "one version");
		await agent.usageRecorded();
		assert.deepEqual(
			priced.slice(before).map((item) => item.kind),
			["conversation"],
		);
	} finally {
		await agent.close();
	}
});

test("Ask again opens the version it made before the cap was reached, sending nothing, and refuses a new one", async () => {
	const { agent, priced } = await open("2029-05-08T09:00:00Z");
	try {
		const you = agent.as(OTHER);
		const id = await chat(agent, "hello", OTHER);
		const entry = (await you.forkMarks(id)).retry;
		assert.ok(entry !== undefined, "Ask again is offered under the answered message");
		const made = await askAgain(agent, OTHER, id, entry);
		assert.equal(made.status, 204);
		assert.ok(made.version !== undefined && made.version !== id);
		const entries = await entriesOf(await idle(agent, made.version, OTHER));
		await agent.usageRecorded();

		// The cap reached since: pressed again where it was made, Ask again opens that version, as before.
		await agent.as(OWNER).usage?.setLimits({ personCaps: { [OTHER]: await you.spend() } });
		const before = priced.length;
		assert.deepEqual(await askAgain(agent, OTHER, id, entry), {
			status: 204,
			limit: null,
			text: "",
			version: made.version,
		});
		assert.equal(Object.values((await you.forkMarks(made.version)).versions ?? {})[0]?.count, 2, "still one version");
		assert.deepEqual(await entriesOf(await idle(agent, made.version, OTHER)), entries, "nothing written");

		// Asked again in that version, which would make another, it is refused.
		const again = (await you.forkMarks(made.version)).retry;
		assert.ok(again !== undefined);
		assert.deepEqual(await askAgain(agent, OTHER, made.version, again), {
			status: 409,
			limit: "person",
			text: "This month's limit is still reached. Ask the administrator for more.",
			version: undefined,
		});
		assert.equal(Object.values((await you.forkMarks(made.version)).versions ?? {})[0]?.count, 2, "no new version");
		await agent.usageRecorded();
		assert.equal(priced.length, before, "nothing reached the model");
	} finally {
		await agent.close();
	}
});

test("Ask again that forks would refuse anyway is refused for that, not for the limit, before and after a raise", async () => {
	const { agent, priced } = await open("2029-06-05T09:00:00Z");
	try {
		const you = agent.as(OTHER);
		const id = await chat(agent, "hello", OTHER);
		const conversation = await idle(agent, id, OTHER);
		await you.send(conversation, { text: "and more", files: [] }, "not-last", "en");
		await conversation.waitForIdle(context);
		const [first] = (await entriesOf(conversation)).filter((entry) => entry.kind === MESSAGE);
		assert.ok(first !== undefined);
		assert.notEqual((await you.forkMarks(id)).retry, first.id, "no longer the last message");
		await agent.usageRecorded();
		await agent.as(OWNER).usage?.setLimits({ personCaps: { [OTHER]: await you.spend() } });
		const before = priced.length;

		// A stale page's Ask again under a message that is no longer the last: the plain conflict, as without a limit.
		const refused = {
			status: 409,
			limit: null,
			text: `message ${first.id} of conversation ${id} cannot be asked again`,
			version: undefined,
		};
		assert.deepEqual(await askAgain(agent, OTHER, id, first.id), refused);
		await agent.as(OWNER).usage?.setLimits({ personCaps: { [OTHER]: null } });
		assert.deepEqual(await askAgain(agent, OTHER, id, first.id), refused, "the same once raised");
		assert.equal((await you.forkMarks(id)).versions, undefined, "no version");
		await agent.usageRecorded();
		assert.equal(priced.length, before, "nothing reached the model");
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

test("a family task's run queued behind another run is judged against the family's cap, not who pressed Run now", async () => {
	const { agent } = await open("2028-11-07T09:00:00Z");
	try {
		const me = agent.as(OWNER);
		await chat(agent, "hello");
		// The owner, who pressed Run now, is at their own cap; the family has none.
		await me.usage?.setLimits({ personCaps: { [OWNER]: await me.spend() } });
		const id = await chat(agent, "hello", OTHER);
		const conversation = await idle(agent, id, OTHER);
		await agent.as(OTHER).send(conversation, { text: "check the time twice", files: [] }, "busy", "en");
		const data = { routine: 0, title: "Time", prompt: "What time is it?", rule: { repeat: "daily", time: "07:30" } };
		const entry = { kind: ROUTINE_MESSAGE, data: { ...data, due: 0, family: true, by: OWNER } };
		const content = [{ type: "text" as const, text: "What time is it?" }];
		const run = await conversation.submit({ type: "input", content, requestId: "family-run", entry }, context);
		assert.equal((await run.status(context)).status, "queued", "it waits behind the run under way");
		assert.equal((await run.wait(context)).status, "done", "it is answered");
		await conversation.waitForIdle(context);
		const entries = await entriesOf(conversation);
		assert.deepEqual(limitNotices(entries), []);
		const message = entries.find((each) => each.kind === ROUTINE_MESSAGE);
		assert.ok(message?.model !== undefined, "the model reads it");
		assert.equal(entries.at(-1)?.kind, "pi.assistant");
	} finally {
		await agent.close();
	}
});

/** How conversation `conversation` took request `requestId`: its submission's ID, type, status and reason. */
async function taken(conversation: Conversation, requestId: string) {
	const record = await conversation.commit((tx) => tx.submissionByRequest(conversation.id, requestId), context);
	assert.ok(record !== undefined, `request ${requestId} is taken`);
	return {
		id: record.id,
		type: record.type,
		status: record.status,
		...(record.status === "unanswered" ? { reason: record.reason } : {}),
	};
}

/** The owner's conversation that says `text`, shared, with you reading it at your cap; the owner's and yours. */
async function sharedAtYourCap(agent: Agent, text: string) {
	const id = await chat(agent, text);
	await agent.as(OWNER).share(id, true);
	await agent.as(OWNER).usage?.setLimits({ personCaps: { [OTHER]: 0 } });
	return { mine: await idle(agent, id), yours: await idle(agent, id, OTHER) };
}

test("a capped message written while someone else's run goes on comes after that run's answer, not inside its turn", async () => {
	const { agent, priced } = await open("2029-02-06T09:00:00Z");
	try {
		const { mine, yours } = await sharedAtYourCap(agent, "hello");
		const before = priced.length;
		await agent.as(OWNER).send(mine, { text: "check the time twice", files: [] }, "my-run", "en");
		assert.equal((await agent.as(OWNER).list("en")).find((listed) => listed.id === mine.id)?.running, true);
		await agent.as(OTHER).send(yours, { text: "me too", files: [] }, "your-turn", "en");
		// Queued behind the run, and not moved into it either: Send now says why, to whoever presses it.
		const queued = await taken(yours, "your-turn");
		assert.equal(queued.type, "input", "queued, not written at once");
		assert.deepEqual(await sendNow(agent, OTHER, yours.id, queued.id), {
			status: 409,
			limit: "person",
			text: "This month's limit is reached, so this can't be sent now. Ask the administrator for more.",
			version: undefined,
		});
		assert.deepEqual(await sendNow(agent, OWNER, mine.id, queued.id, "fr"), {
			status: 409,
			limit: "person",
			text: "La limite de ce mois est atteinte : ceci ne peut pas être envoyé maintenant. Tu peux l’augmenter sur la page Consommation.",
			version: undefined,
		});
		assert.deepEqual(await taken(yours, "your-turn"), queued, "still queued");
		const steered = await yours.commit((tx) => tx.submissionByRequest(yours.id, `steer:${queued.id}`), context);
		assert.equal(steered, undefined, "never steered");
		await until(async () => limitNotices(await entriesOf(mine)).length === 1, "your notice");
		await mine.waitForIdle(context);
		const entries = await entriesOf(mine);
		const asked = entries.findLastIndex((entry) => entry.kind === MESSAGE && entry.model !== undefined);
		const answer = entries.findLastIndex((entry) => entry.kind === "pi.assistant");
		assert.match(JSON.stringify(entries[answer]?.model), /I checked twice/);
		assert.ok(
			entries.slice(asked + 1, answer).every((entry) => entry.model !== undefined),
			"nothing of yours inside my turn",
		);
		assert.equal(answer, entries.length - 3, "your message and its notice come after my answer");
		assertWithheld(entries, "me too", "person");
		assert.deepEqual(await taken(yours, "your-turn"), { ...queued, status: "unanswered", reason: "person" });
		await agent.usageRecorded();
		assert.equal(priced.slice(before).filter((item) => item.kind === "conversation").length, 3, "my run's alone");
	} finally {
		await agent.close();
	}
});

test("a capped message queued behind a run that then asks is kept from the model at its end, once answered", async () => {
	const { agent, priced } = await open("2029-03-06T09:00:00Z");
	try {
		const { mine, yours } = await sharedAtYourCap(agent, "hello");
		const before = priced.length;
		await agent.as(OWNER).send(mine, { text: "ask me where to start", files: [] }, "my-question", "en");
		await agent.as(OTHER).send(yours, { text: "me too", files: [] }, "your-turn", "en");
		const me = agent.as(OWNER);
		await until(async () => (await me.list("en")).some(({ id, waiting }) => id === mine.id && waiting), "the card");
		assert.equal(limitNotices(await entriesOf(mine)).length, 0);
		assert.equal(await me.answer(mine, await askedCall(mine), { picked: [[1]], texts: [] }), "sent");
		await until(async () => limitNotices(await entriesOf(mine)).length === 1, "your notice");
		await mine.waitForIdle(context);
		const entries = await entriesOf(mine);
		assertWithheld(entries, "me too", "person");
		const way = await taken(yours, "your-turn");
		assert.deepEqual({ type: way.type, reason: way.reason }, { type: "input", reason: "person" });
		await agent.usageRecorded();
		assert.equal(priced.slice(before).filter((item) => item.kind === "conversation").length, 2, "the run's alone");
	} finally {
		await agent.close();
	}
});

test("a capped message left queued by someone else's run that failed is kept from the model then", async () => {
	const { agent } = await open("2029-04-10T09:00:00Z");
	try {
		const { mine, yours } = await sharedAtYourCap(agent, "hello");
		await agent.as(OWNER).send(mine, { text: "please fail", files: [] }, "my-failure", "en");
		await agent.as(OTHER).send(yours, { text: "me too", files: [] }, "your-turn", "en");
		await until(async () => limitNotices(await entriesOf(mine)).length === 1, "your notice");
		await mine.waitForIdle(context);
		assertWithheld(await entriesOf(mine), "me too", "person");
		assert.equal((await taken(yours, "your-turn")).reason, "person");
	} finally {
		await agent.close();
	}
});

test("a message left by its writer's own failed run is kept from the model at the next one, once they are capped", async () => {
	const { agent } = await open("2029-05-08T09:00:00Z");
	try {
		const { mine, yours } = await sharedAtYourCap(agent, "hello");
		await agent.as(OWNER).usage?.setLimits({ personCaps: { [OTHER]: null } });
		await agent.as(OTHER).send(yours, { text: "please fail", files: [] }, "your-failure", "en");
		await agent.as(OTHER).send(yours, { text: "me too", files: [] }, "your-turn", "en");
		await yours.waitForIdle(context);
		assert.equal((await taken(yours, "your-turn")).status, "queued", "a failed run leaves it queued");
		await agent.as(OWNER).usage?.setLimits({ personCaps: { [OTHER]: 0 } });
		await agent.as(OWNER).send(mine, { text: "hello again", files: [] }, "my-next", "en");
		await mine.waitForIdle(context);
		const entries = await entriesOf(mine);
		const next = entries.findIndex((entry) => (entry.data as { text?: unknown } | undefined)?.text === "hello again");
		assertWithheld(entries.slice(0, next), "me too", "person");
		assert.equal(entries.at(-1)?.kind, "pi.assistant", "the next message is answered");
		assert.equal((await taken(yours, "your-turn")).reason, "person");
	} finally {
		await agent.close();
	}
});

test("a message another's failed run left goes on, and the capped one before it is kept from the model", async () => {
	const failure = Promise.withResolvers<AssistantMessage>();
	const agent = await openAgent(
		fakeClock(Date.parse("2029-06-12T09:00:00Z")),
		scriptedModels({ "You: a doomed question": failure.promise }),
	);
	try {
		const { mine, yours } = await sharedAtYourCap(agent, "hello");
		await agent.as(OTHER).setName("You");
		await agent.as(OWNER).usage?.setLimits({ personCaps: { [OTHER]: null } });
		await agent.as(OTHER).send(yours, { text: "a doomed question", files: [] }, "your-failure", "en");
		await agent.as(OTHER).send(yours, { text: "me too", files: [] }, "your-turn", "en");
		await agent.as(OWNER).send(mine, { text: "hello again", files: [] }, "my-next", "en");
		await agent.as(OWNER).usage?.setLimits({ personCaps: { [OTHER]: 0 } });
		failure.resolve(fauxAssistantMessage([], { stopReason: "error", errorMessage: "Doomed" }));
		const texts = async () => (await entriesOf(mine)).map(({ data }) => (data as { text?: unknown } | undefined)?.text);
		await until(async () => (await texts()).includes("hello again"), "my message, sent by nobody");
		await mine.waitForIdle(context);
		const entries = await entriesOf(mine);
		assertWithheld(entries.slice(0, (await texts()).indexOf("hello again")), "me too", "person");
		assert.equal(entries.at(-1)?.kind, "pi.assistant", "and it is answered");
		assert.equal((await taken(yours, "your-turn")).reason, "person");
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
		assert.ok(await you.push.add({ endpoint: `${ENDPOINT}yours`, ...KEYS }, "en", "https://mamilou.example"));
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
		const told = "Stopped: this conversation has reached its spending limit. Start a new conversation to go on.";
		await until(() => pushed.some((push) => push.device === "yours" && push.body === told), "the push that says why");
		assert.deepEqual(
			priced.slice(before).map((item) => item.kind),
			["conversation", "conversation"],
			"two requests, and no recap of the stopped turn",
		);

		// Past its ceiling, the conversation refuses the next message, the owner's included.
		await you.send(conversation, { text: "please go on", files: [] }, "past-ceiling", "en");
		assertWithheld(await entriesOf(conversation), "please go on", "ceiling");

		// A branch carries what its source spent: it refuses too, and Ask again under what it refused makes no version.
		const answer = entries.find((entry) => entry.kind === "pi.assistant");
		assert.ok(answer !== undefined);
		const branch = await idle(agent, await you.branch(conversation, answer.id), OTHER);
		await you.send(branch, { text: "from here", files: [] }, "branched", "en");
		assertWithheld(await entriesOf(branch), "from here", "ceiling");
		const retry = (await you.forkMarks(branch.id)).retry;
		assert.ok(retry !== undefined);
		assert.deepEqual(await askAgain(agent, OTHER, branch.id, retry), {
			status: 409,
			limit: "ceiling",
			text: "This conversation's spending limit is still reached. Start a new conversation to go on.",
			version: undefined,
		});
		assert.equal((await you.forkMarks(branch.id)).versions, undefined, "no version");
		assertWithheld(await entriesOf(branch), "from here", "ceiling");
		await agent.usageRecorded();
		assert.equal(priced.length, before + 2, "nothing more reached the model");

		// Raised, Ask again sends it, in a version.
		await agent.as(OWNER).usage?.setLimits({ ceiling: null });
		const made = await askAgain(agent, OTHER, branch.id, retry);
		assert.equal(made.status, 204);
		assert.ok(made.version !== undefined && made.version !== branch.id);
		const sent = await idle(agent, made.version, OTHER);
		assert.equal((await entriesOf(sent)).at(-1)?.kind, "pi.assistant");
	} finally {
		await agent.close();
	}
});

/**
 * Asks the dev model for a routine of `prompt` and approves the card, for the family or not; the routine's id. The
 * routines are the database's: each test has a prompt of its own, and takes its routine away once over, which
 * would run in the tests after it, on later mornings.
 */
async function approvedRoutine(agent: Agent, prompt: string, family?: boolean): Promise<number> {
	const me = agent.as(OWNER);
	const id = await me.start({ text: `schedule: ${prompt}`, files: [] }, `routine-${prompt}-${Math.random()}`, "en");
	await until(async () => (await me.list("en")).find((listed) => listed.id === id)?.waiting === true, "the card");
	const conversation = await me.get(id);
	assert.ok(conversation);
	const call = (await entriesOf(conversation))
		.flatMap((entry) => entry.model ?? [])
		.flatMap((message) => (message.role === "assistant" ? message.content : []))
		.find((part) => part.type === "toolCall" && part.name === "schedule_propose");
	assert.ok(call?.type === "toolCall");
	await approveRoutine(me, conversation, call.id, family === undefined ? {} : { family });
	await idle(agent, id);
	const made = (await me.routines.list()).find((item) => item.routine.prompt === prompt);
	assert.ok(made, "the routine is written");
	await agent.usageRecorded();
	return made.routine.id;
}

/** Runs routine `id` now and waits for its run to end; that run, and its line on the Scheduled page. */
async function runNow(agent: Agent, id: number) {
	const me = agent.as(OWNER);
	await me.routines.runNow(id);
	const latest = async () => (await me.routines.list()).find((item) => item.routine.id === id);
	await until(async () => !["running", undefined].includes((await latest())?.runs[0]?.state), "the run's end");
	const item = await latest();
	assert.ok(item !== undefined);
	const page = String(
		await RoutineList({
			items: [item],
			person: OWNER,
			names: () => "Me",
			projects: [],
			language: "en",
			timeZone: "Europe/Paris",
		}).toString(),
	);
	const run = item.runs[0];
	assert.ok(run !== undefined);
	return { run, page };
}

test("a routine's run past its payer's cap never reaches the model, says why on its line and in a push, and stays out of the sidebar until someone writes in it", async () => {
	const { agent, priced } = await open("2028-07-11T09:00:00Z");
	try {
		const me = agent.as(OWNER);
		assert.ok(await me.push.add({ endpoint: `${ENDPOINT}mine`, ...KEYS }, "en", "https://mamilou.example"));
		pushed.length = 0;
		const id = await approvedRoutine(agent, "What time is it?");
		await until(() => pushed.some(({ body }) => body === "Noted:"), "the push of the answer to the approval");
		await me.usage?.setLimits({ personCaps: { [OWNER]: await me.spend() } });
		const before = priced.length;
		pushed.length = 0;
		const { run, page } = await runNow(agent, id);
		assert.deepEqual({ state: run.state, limit: run.limit }, { state: "failed", limit: "person" });
		assert.match(page, /Not run: this month&#39;s limit is reached/);
		assert.match(page, /class="routine-last" data-state="failed" data-limit="person"/, "amber, not red");
		const conversation = await idle(agent, run.conversation as ConversationId);
		const [message, notice] = (await entriesOf(conversation)).slice(-2);
		assert.equal(message?.kind, ROUTINE_MESSAGE);
		assert.equal(message?.model, undefined, "the model never reads it");
		assert.ok(notice?.kind === NOTICE);
		const { limit, owner } = notice.data as NoticeData;
		assert.deepEqual({ limit, owner }, { limit: "person", owner: true });
		// It holds only the run's message: reached from its line, out of the sidebar, as a run with nothing to report.
		assert.ok(!(await me.list("en")).some((listed) => listed.id === run.conversation), "out of the sidebar");
		await until(() => pushed.length === 1, "the push");
		assert.equal(pushed[0]?.body, "The scheduled task didn't run: this month's limit is reached.");
		await me.send(conversation, { text: "and now?", files: [] }, "caps-in-capped-run", "en");
		assertWithheld(await entriesOf(conversation), "and now?", "person", true);
		assert.ok(
			(await me.list("en")).some((listed) => listed.id === run.conversation),
			"in the sidebar, their message in it",
		);
		await agent.usageRecorded();
		assert.equal(priced.length, before, "nothing reached the model, not even a title");
		await me.routines.remove(id);
	} finally {
		await agent.close();
	}
});

test("a family task's run counts against the family's cap, not its owner's own", async () => {
	const { agent } = await open("2028-08-08T09:00:00Z");
	try {
		const me = agent.as(OWNER);
		const id = await approvedRoutine(agent, "What time is it for the family?", true);
		await me.usage?.setLimits({ personCaps: { [OWNER]: await me.spend() } });
		assert.equal((await runNow(agent, id)).run.state, "answered", "the owner's cap is theirs alone");
		await agent.usageRecorded();
		await me.usage?.setLimits({ personCaps: { [OWNER]: null }, familyCap: (await me.usage?.report())?.total ?? 0 });
		const { run } = await runNow(agent, id);
		assert.deepEqual({ state: run.state, limit: run.limit }, { state: "failed", limit: "family" });
		assert.ok(!(await me.list("en")).some((listed) => listed.id === run.conversation), "out of the sidebar");
		await me.routines.remove(id);
	} finally {
		await agent.close();
	}
});

test("a routine's run stopped at its conversation's ceiling says so on its line and in a push, and stays in the sidebar", async () => {
	const { agent, priced } = await open("2028-09-12T09:00:00Z");
	try {
		const me = agent.as(OWNER);
		assert.ok(await me.push.add({ endpoint: `${ENDPOINT}mine`, ...KEYS }, "en", "https://mamilou.example"));
		pushed.length = 0;
		const id = await approvedRoutine(agent, "make a plan");
		await until(() => pushed.some(({ body }) => body === "Noted:"), "the push of the answer to the approval");
		await me.usage?.setLimits({ ceiling: 0.6 });
		const before = priced.length;
		pushed.length = 0;
		const { run, page } = await runNow(agent, id);
		assert.deepEqual({ state: run.state, limit: run.limit }, { state: "failed", limit: "ceiling" });
		assert.match(page, /Stopped: its conversation reached its spending limit/);
		assert.match(page, /class="routine-run-text" data-state="failed" data-limit="ceiling"/, "amber, not red");
		const entries = await entriesOf(await idle(agent, run.conversation as ConversationId));
		const [stop] = limitNotices(entries);
		assert.ok(stop !== undefined);
		const { limit, owner, stopped } = stop.data as NoticeData;
		assert.deepEqual({ limit, owner, stopped }, { limit: "ceiling", owner: true, stopped: true });
		// It did work before it stopped: unlike a capped run, it stays in the sidebar.
		assert.ok(
			(await me.list("en")).some((listed) => listed.id === run.conversation),
			"in the sidebar",
		);
		await until(() => pushed.length === 1, "the push");
		assert.equal(pushed[0]?.body, "The scheduled task stopped: its conversation reached its spending limit.");
		await agent.usageRecorded();
		assert.equal(priced.slice(before).filter((item) => item.kind === "conversation").length, 3);
		await me.routines.remove(id);
	} finally {
		await agent.close();
	}
});

test("the owner hears once when the month passes 80% and 100% of the budget, and a start pushes one left unpushed", async () => {
	const alerts = () => pushed.filter((push) => push.tag.startsWith("usage-"));
	{
		const { agent } = await open("2028-10-10T09:00:00Z");
		try {
			const me = agent.as(OWNER);
			assert.ok(await me.push.add({ endpoint: `${ENDPOINT}mine`, ...KEYS }, "fr", "https://mamilou.example"));
			assert.ok(await agent.as(OTHER).push.add({ endpoint: `${ENDPOINT}yours`, ...KEYS }, "en", "https://x.example"));
			// Each chat costs 0.28125, its answer and its title: the second passes 80% of 0.6, the third 100%.
			await me.usage?.setLimits({ budget: 0.6 });
			pushed.length = 0;
			await chat(agent, "first");
			await chat(agent, "second");
			await until(() => alerts().length === 1, "the 80% push");
			await chat(agent, "third", OTHER);
			await until(() => alerts().length === 2, "the 100% push");
			await chat(agent, "fourth");
		} finally {
			// Closing waits for the pushes under way.
			await agent.close();
		}
	}
	assert.deepEqual(
		alerts().map(({ device, title, body, tag, navigate }) => ({ device, title, body, tag, navigate })),
		[80, 100].map((level) => ({
			device: "mine",
			title: "Budget mensuel",
			// A push is one line of plain spaces (`push.ts`): the copy's non-breaking one included.
			body: `En octobre, les dépenses ont dépassé ${level} % du budget.`,
			tag: `usage-2028-10-${level}`,
			navigate: "https://mamilou.example/usage/2028-10",
		})),
		"the owner alone, once each",
	);
	// The process stopped once the 100% alert was reached, before its push went.
	const harness = await Harness.open(
		await openNodeSqliteStorage(join(process.env.DATA_DIR ?? "", "app.sqlite")),
		{ models: costlyModels().models, registry: createRegistry() },
		context,
	);
	try {
		await harness.commit(async (tx) => {
			const totals = await tx.doc(UsageMonth, "2028-10", null);
			assert.ok(totals.pushed?.["80"] !== undefined && totals.pushed["100"] !== undefined);
			delete totals.pushed["100"];
		}, context);
	} finally {
		await harness.close(context);
	}
	// The next start's push fails at the push service: the one after tries again, and the last has nothing left to push.
	pushed.length = 0;
	for (const status of [500, 201, 201]) {
		service.status = status;
		const { agent } = await open("2028-10-11T09:00:00Z");
		await agent.close();
	}
	service.status = 201;
	assert.deepEqual(
		alerts().map((push) => push.tag),
		["usage-2028-10-100", "usage-2028-10-100"],
		"tried at the first start, pushed at the second, and only then",
	);
});

test("a budget alert reached at the end of a month and never pushed is pushed at the next start, naming its month", async () => {
	{
		const { agent } = await open("2029-01-01T00:30:00+01:00");
		try {
			const me = agent.as(OWNER);
			assert.ok(await me.push.add({ endpoint: `${ENDPOINT}mine`, ...KEYS }, "en", "https://x.example"));
			assert.ok(await me.push.add({ endpoint: `${ENDPOINT}mine-fr`, ...KEYS }, "fr", "https://x.example"));
		} finally {
			await agent.close();
		}
	}
	// The 100% alert was reached on 31 December at 23:58, and the process stopped before its push went.
	const harness = await Harness.open(
		await openNodeSqliteStorage(join(process.env.DATA_DIR ?? "", "app.sqlite")),
		{ models: costlyModels().models, registry: createRegistry() },
		context,
	);
	try {
		await harness.commit(async (tx) => {
			const totals = await tx.doc(UsageMonth, "2028-12", null);
			totals.alerts["100"] = Date.parse("2028-12-31T23:58:00+01:00");
		}, context);
	} finally {
		await harness.close(context);
	}
	pushed.length = 0;
	const { agent } = await open("2029-01-01T00:30:00+01:00");
	await agent.close();
	assert.deepEqual(
		pushed
			.filter((push) => push.tag.startsWith("usage-"))
			.map(({ device, title, body, tag, navigate }) => ({ device, title, body, tag, navigate }))
			.sort((a, b) => a.device.localeCompare(b.device)),
		[
			{
				device: "mine",
				title: "Monthly budget",
				body: "December's spending passed 100% of the budget.",
				tag: "usage-2028-12-100",
				navigate: "https://x.example/usage/2028-12",
			},
			{
				device: "mine-fr",
				title: "Budget mensuel",
				body: "En décembre, les dépenses ont dépassé 100 % du budget.",
				tag: "usage-2028-12-100",
				navigate: "https://x.example/usage/2028-12",
			},
		],
		"December's alert, pushed in January, names December and opens its page",
	);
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
	assert.match(stopped, /ou augmente la limite sur la page Consommation/);
	assert.match(stopped, /<a href="\/usage">Ouvrir la page Consommation<\/a>/);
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
