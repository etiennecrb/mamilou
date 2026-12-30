// Routines: rules and their times across the changes of clocks, then the app on a fake clock. A card approved
// writes a routine whose clock opens a run at its time, in a conversation of its own that tells its person; a run with
// nothing to report tells nobody and stays out of the list; a clock that wakes too late skips its run and says so; a
// family routine tells everyone who did not mute it; a run whose conversation is deleted keeps its line, naming it
// nowhere, as does a routine whose conversation is deleted as its card is approved; and the notes' trash is emptied at
// night. The push service is a stand-in that keeps what it is sent; the device's keys are RFC 8291's example, whose
// private key decrypts it (`push-service.ts`).
import "./instance.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {
	AgentDoc,
	type Conversation,
	type ConversationId,
	createRegistry,
	defineExtension,
	Harness,
	type TaskId,
	type Tx,
} from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { fakeClock } from "./fake-clock.ts";
import { decrypt, ENDPOINT, KEYS } from "./push-service.ts";
import { naming, runTasks, storedRevisions } from "./revisions.ts";
import { approveRoutine } from "./routine-card.ts";
import { until } from "./until.ts";

process.env.TZ = "Europe/Paris";
// A connector each person signs in to, which the owner connects to through the faux authorization server.
process.env.CONNECTOR_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.APP_URL = "http://127.0.0.1:8765";

const { openAgent } = await import("../src/agent/agent.ts");
const {
	addRoutine,
	NOTHING_TO_REPORT_TOOL,
	ROUTINE_PROPOSAL_TOOLS,
	RUN_TOOLS,
	removeFromRoutines,
	SCHEDULE_OPEN_TOOL,
	ROUTINE_MESSAGE,
	Routines,
	routinesOf,
} = await import("../src/extensions/routines/routines.ts");
const { jobClocks } = await import("../src/extensions/jobs/clocks.ts");
const { routineClocks } = await import("../src/extensions/routines/routine-clock.ts");
const { startClocks } = await import("../src/agent/startup.ts");
const { routineChanges } = await import("../src/extensions/routines/routine-changes.ts");
const { buildModels } = await import("../src/agent/build-models.ts");
const { FAUX_MODELS } = await import("../src/config.ts");
const { instantAt, nextDue, ruleOf, RoutineError } = await import("../src/extensions/routines/routine-rules.ts");
const { routinesPrompt, routineText, outcomeText } = await import("../src/extensions/routines/routine-prompt.ts");
const { ASK_TOOL } = await import("../src/extensions/questions/ask.ts");
const { RECAP_PROMPT } = await import("../src/extensions/conversations/recap.ts");
const { DEV_SIGN_IN_ADDRESS } = await import("../src/agent/dev-mcp.ts");
const { Thread } = await import("../src/extensions/conversations/threads.ts");
const { scriptedModels } = await import("./scripted-model.ts");
const { cardOf: cardIn, isStep } = await import("../src/agent/messages.ts");
const { createApp } = await import("../src/server/app.tsx");
const { RoutineCard, RoutineBubble, routineDecisionLine } = await import("../src/ui/routine-card.tsx");
const { ruleWords } = await import("../src/ui/routine-words.ts");
const { RoutinesView } = await import("../src/ui/routines.tsx");
const { Sidebar } = await import("../src/ui/sidebar.tsx");

const OWNER = "me@localhost";
const OTHER = "you@localhost";
const THIRD = "them@localhost";
const TZ = "Europe/Paris";

test("a time the clocks skip runs at the first that exists, and one they repeat runs once", () => {
	const daily = ruleOf({ repeat: "daily", time: "02:30" });
	// Summer time starts on 29 March 2026: 02:00 is 03:00, so 02:30 runs at 03:00, 01:00 UTC.
	assert.equal(instantAt("2026-03-29", "02:30", TZ), Date.parse("2026-03-29T01:00:00Z"));
	assert.equal(nextDue(daily, Date.parse("2026-03-28T12:00:00Z"), TZ), Date.parse("2026-03-29T01:00:00Z"));
	// It ends on 25 October 2026: 02:30 comes twice, and runs at the first, then the next day.
	const first = Date.parse("2026-10-25T00:30:00Z");
	assert.equal(nextDue(daily, Date.parse("2026-10-24T12:00:00Z"), TZ), first);
	assert.equal(nextDue(daily, first, TZ), Date.parse("2026-10-26T01:30:00Z"));
});

test("a rule runs on its days: some days of the week, a day of the month or its last, or once", () => {
	const monday = Date.parse("2027-01-11T05:00:00Z");
	const weekly = ruleOf({ repeat: "weekly", days: ["wed", "mon"], time: "07:30" });
	assert.deepEqual(weekly, { repeat: "weekly", days: [1, 3], time: "07:30" });
	assert.equal(nextDue(weekly, monday, TZ), Date.parse("2027-01-11T06:30:00Z"));
	assert.equal(nextDue(weekly, Date.parse("2027-01-11T06:30:00Z"), TZ), Date.parse("2027-01-13T06:30:00Z"));
	const last = ruleOf({ repeat: "monthly", day: "last", time: "09:00" });
	assert.equal(nextDue(last, Date.parse("2027-02-01T00:00:00Z"), TZ), Date.parse("2027-02-28T08:00:00Z"));
	const fifth = ruleOf({ repeat: "monthly", day: 5, time: "09:00" });
	assert.equal(nextDue(fifth, Date.parse("2027-02-06T00:00:00Z"), TZ), Date.parse("2027-03-05T08:00:00Z"));
	const once = ruleOf({ repeat: "once", date: "2027-01-12", time: "18:00" });
	assert.equal(nextDue(once, monday, TZ), Date.parse("2027-01-12T17:00:00Z"));
	assert.equal(nextDue(once, Date.parse("2027-01-13T00:00:00Z"), TZ), undefined);
	assert.throws(() => ruleOf({ repeat: "monthly", day: 31, time: "09:00" }), RoutineError);
	assert.throws(() => ruleOf({ repeat: "daily", time: "25:00" }), RoutineError);
	assert.throws(() => ruleOf({ repeat: "weekly", days: [], time: "07:00" }), RoutineError);
});

const html = async (node: { toString(): string | Promise<string> }) => String(await node.toString());

test("a rule reads in the person's language, the days of the week named and listed", () => {
	assert.equal(ruleWords(ruleOf({ repeat: "daily", time: "07:30" }), "en", TZ), "Every day at 07:30");
	assert.equal(
		ruleWords(ruleOf({ repeat: "weekly", days: ["mon", "tue", "wed", "thu", "fri"], time: "07:30" }), "fr", TZ),
		"Du lundi au vendredi à 07:30",
	);
	assert.equal(
		ruleWords(ruleOf({ repeat: "weekly", days: ["sun", "wed"], time: "19:00" }), "en", TZ),
		"Every Wednesday and Sunday at 19:00",
	);
	assert.equal(
		ruleWords(ruleOf({ repeat: "weekly", days: ["sun", "wed"], time: "19:00" }), "fr", TZ),
		"Chaque mercredi et dimanche à 19:00",
	);
	assert.equal(
		ruleWords(ruleOf({ repeat: "monthly", day: "last", time: "09:00" }), "en", TZ),
		"On the last day of every month at 09:00",
	);
	assert.equal(
		ruleWords(ruleOf({ repeat: "once", date: "2027-01-12", time: "18:00" }), "fr", TZ),
		"Une fois, le mar. 12 janv. 2027 à 18:00",
	);
});

const proposeCall = (id: string) => ({ type: "toolCall" as const, id, name: "schedule_propose", arguments: {} });
const proposal = {
	title: "Morning summary",
	prompt: "Look at today's calendar.\nSay nothing when it is empty.",
	rule: ruleOf({ repeat: "weekly", days: ["mon", "tue", "wed", "thu", "fri"], time: "07:30" }),
	family: false,
	next: Date.parse("2027-01-11T06:30:00Z"),
};

test("a proposed routine is a card, not a step, unless its call failed", () => {
	assert.equal(cardIn(proposeCall("p1"), { failed: new Set(), held: new Set() })?.kind, "routine");
	assert.ok(!isStep(proposeCall("p1"), { failed: new Set(), held: new Set() }));
	assert.ok(isStep(proposeCall("p1"), { failed: new Set(["p1"]), held: new Set() }));
});

test("an open card shows the routine whole, its next three runs, and whose it is, chosen unless its project decides", async () => {
	// Friday 8 January 2027, at noon: the next weekdays are Monday, Tuesday and Wednesday.
	const now = Date.parse("2027-01-08T11:00:00Z");
	const open = await html(
		RoutineCard({
			call: proposeCall("p1"),
			proposal,
			draw: { post: "/c/3/schedule", web: true, now },
			language: "en",
			timeZone: TZ,
		}),
	);
	assert.match(open, /hx-post="\/c\/3\/schedule"/);
	assert.match(open, /Mamilou wants to schedule a task/);
	assert.match(open, /<dd>Every weekday at 07:30<\/dd>/);
	assert.match(
		open,
		/<dt>Next runs<\/dt><dd><ul class="routine-next-runs"><li>Mon 11 Jan, 07:30<\/li><li>Tue 12 Jan, 07:30<\/li><li>Wed 13 Jan, 07:30<\/li><\/ul><\/dd>/,
	);
	const french = await html(
		RoutineCard({
			call: proposeCall("p1"),
			proposal,
			draw: { post: "/c/3/schedule", web: false, now },
			language: "fr",
			timeZone: TZ,
		}),
	);
	assert.match(french, /<dt>Prochaines fois<\/dt><dd><ul class="routine-next-runs"><li>lun\. 11 janv\., 07:30<\/li>/);
	// A routine that ends sooner lists the runs it has left; one that runs once has none to list.
	const ending = { ...proposal, rule: { ...proposal.rule, until: "2027-01-11" } };
	const last = await html(
		RoutineCard({
			call: proposeCall("p1"),
			proposal: ending,
			draw: { post: "/c/3/schedule", web: false, now },
			language: "en",
			timeZone: TZ,
		}),
	);
	assert.match(last, /<ul class="routine-next-runs"><li>Mon 11 Jan, 07:30<\/li><\/ul>/);
	const once = { ...proposal, rule: ruleOf({ repeat: "once", date: "2027-01-11", time: "07:30" }) };
	const single = await html(
		RoutineCard({
			call: proposeCall("p1"),
			proposal: once,
			draw: { post: "/c/3/schedule", web: false, now },
			language: "en",
			timeZone: TZ,
		}),
	);
	assert.doesNotMatch(single, /Next runs/);
	assert.match(open, /Look at today&#39;s calendar.\nSay nothing when it is empty./);
	assert.match(open, /<input type="radio" name="family" value="" checked=""\/>You/);
	assert.match(open, /This conversation has used web tools/);
	assert.match(open, /name="decision" value="approve">Schedule</);

	const inProject = await html(
		RoutineCard({
			call: proposeCall("p2"),
			proposal: { ...proposal, family: true, project: { id: 4, title: "Holidays", family: true } },
			draw: { post: "/c/3/schedule", web: false },
			language: "fr",
			timeZone: TZ,
		}),
	);
	assert.doesNotMatch(inProject, /name="family"/);
	assert.match(inProject, /Dans le projet Holidays/);
	assert.doesNotMatch(inProject, /grant-web/);
});

test("a decided card is a record with the page's link, the decision is the person's bubble, and a run says its routine", async () => {
	const answer = { action: "create", approved: true, title: "Morning summary", family: false, routine: 7 } as const;
	const closed = await html(
		RoutineCard({ call: proposeCall("p1"), proposal, draw: { answer, web: false }, language: "en", timeZone: TZ }),
	);
	assert.match(closed, /data-state="closed"/);
	assert.doesNotMatch(closed, /<form/);
	assert.match(closed, /<a class="calendar-link" href="\/scheduled">See it in Scheduled<\/a>/);
	assert.equal(routineDecisionLine(answer, "en"), "Scheduled: Morning summary");
	assert.equal(routineDecisionLine({ ...answer, approved: false }, "fr"), "Pas programmée : Morning summary");

	const data = {
		routine: 7,
		title: "Morning summary",
		prompt: "Look <b>here</b>",
		rule: proposal.rule,
		due: 0,
		family: false,
	};
	const bubble = await html(RoutineBubble({ data, language: "en" }));
	assert.match(bubble, /Scheduled · Morning summary/);
	assert.match(bubble, /Look &lt;b&gt;here&lt;\/b&gt;/);
	assert.match(await html(RoutineBubble({ data, by: "Marie", language: "fr" })), /Lancée par Marie · Morning summary/);
});

test("the Scheduled page lists the reader's, then the family's, with their runs; without any, how to ask for one", async () => {
	const props = {
		person: OWNER,
		names: (email: string) => (email === OWNER ? "Me" : "Marie"),
		projects: [{ id: 4, title: "Holidays", family: false, archived: false }],
		language: "en" as const,
		timeZone: TZ,
	};
	const empty = await html(RoutinesView({ items: [], ...props }));
	assert.match(empty, /Nothing scheduled yet. Ask Mamilou in a chat/);

	const base = { prompt: "What is on?", setAt: 1, changedAt: 1, setBy: OWNER, changedBy: OWNER };
	const page = await html(
		RoutinesView({
			items: [
				{
					routine: {
						...base,
						id: 2,
						title: "Bins",
						rule: ruleOf({ repeat: "weekly", days: ["tue"], time: "19:00" }),
						muted: [OWNER],
						paused: true,
						changedBy: OTHER,
						changedAt: Date.parse("2027-01-10T12:00:00Z"),
					},
					runs: [],
				},
				{
					routine: { ...base, id: 1, title: "Morning", owner: OWNER, project: 4, rule: proposal.rule },
					runs: [
						{
							due: Date.parse("2027-01-11T06:30:00Z"),
							at: 0,
							state: "answered",
							conversation: 9 as ConversationId,
							text: "Three things today",
						},
						{
							due: Date.parse("2027-01-08T06:30:00Z"),
							at: 0,
							state: "quiet",
							conversation: 8 as ConversationId,
							text: "nothing planned",
						},
						{ due: Date.parse("2027-01-07T06:30:00Z"), at: Date.parse("2027-01-07T14:10:00Z"), state: "skipped" },
						{ due: Date.parse("2027-01-06T06:30:00Z"), at: 0, state: "failed", limit: "person" },
						{ due: Date.parse("2027-01-05T06:30:00Z"), at: 0, state: "failed", text: "401 no such key" },
					],
					next: Date.parse("2027-01-12T06:30:00Z"),
				},
			],
			...props,
		}),
	);
	assert.ok(page.indexOf("Yours") < page.indexOf("The family’s"), "the reader's first");
	assert.match(page, /Every weekday at 07:30 · next Tue 12 Jan, 07:30/);
	assert.match(page, /<a class="badge" data-variant="outline" href="\/projects\/4">Holidays<\/a>/);
	assert.match(page, /<a href="\/c\/9">.*Three things today/);
	assert.match(page, /Nothing to report: nothing planned/);
	assert.match(page, /Skipped: Mamilou was off until Thu 7 Jan, 15:10/);
	assert.match(page, /Every Tuesday at 19:00 · paused/);
	assert.match(page, /Set up by Me · changed by Marie on 10 Jan/);
	assert.match(page, />Muted for you</);
	assert.match(page, /hx-post="\/scheduled\/2\/unmute"/);
	assert.match(page, /hx-post="\/scheduled\/2\/resume"/);
	assert.doesNotMatch(page, /hx-post="\/scheduled\/1\/(un)?mute"/, "only the family's are muted");
	// The running one that comes next leads the page, large, with Run now; the paused one never does.
	assert.match(page, /<section class="routine-next"[\s\S]*?Next up · Tuesday 12 January[\s\S]*?07:30[\s\S]*?Morning/);
	assert.match(page, /class="routine-next"[\s\S]*?hx-post="\/scheduled\/1\/run"/);
	// Each row shows its time and repeat in a column, and how its latest run went.
	assert.match(page, /<span class="routine-clock">19:00<\/span><span class="routine-repeat">Tue<\/span>/);
	assert.match(page, /<p class="routine-last" data-state="answered">[\s\S]*?Mon 11 Jan, 07:30: Three things today/);
	// A run a limit held back is marked as such, for its amber; one that failed is not, and stays red.
	assert.match(page, /<span class="routine-run-text" data-state="failed" data-limit="person">Not run: this month/);
	assert.match(page, /<span class="routine-run-text" data-state="failed">Failed: no such key \(401\)/);
	assert.match(page, /<article class="routine" id="schedule-2" data-paused="true">/);
});

test("the sidebar links the Scheduled page, and a run's row starts with a clock", async () => {
	const run = {
		id: 9 as ConversationId,
		title: "Morning",
		pinned: false,
		archived: false,
		mine: true,
		owner: { email: OWNER, name: "Me" },
		shared: false,
		lastMessageAt: Date.now(),
		running: false,
		waiting: false,
		notes: [],
		routine: true,
	};
	const sidebar = await html(
		Sidebar({ conversations: [run], pageOpen: "routines", language: "en", timeZone: TZ, assetVersion: "v" }),
	);
	assert.match(sidebar, /<a href="\/scheduled" aria-current="page">/);
	assert.match(sidebar, /<span class="thread-routine" role="img" aria-label="Scheduled run">/);
});

/** The push service: whose device each message went to, its urgency and what it says. */
const pushed: { device: string; urgency: string | null; title: string; body: string; tag: string }[] = [];
const realFetch = globalThis.fetch;
/** What a search for pictures waits for, when a test holds one back. */
let searching: Promise<void> | undefined;
globalThis.fetch = async (input, init) => {
	if (searching !== undefined && String(input).startsWith("https://commons.wikimedia.org/")) {
		// A search stops with its call, as when the app closes.
		const stopped = new Promise<never>((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
		});
		await Promise.race([searching, stopped]);
		return Response.json({});
	}
	if (!String(input).startsWith(ENDPOINT)) {
		return realFetch(input, init);
	}
	pushed.push({
		device: String(input).slice(ENDPOINT.length),
		urgency: new Headers(init?.headers).get("urgency"),
		...(decrypt(Buffer.from(init?.body as Uint8Array)).notification as { title: string; body: string; tag: string }),
	});
	return new Response(null, { status: 201 });
};
after(() => {
	globalThis.fetch = realFetch;
});

type Agent = Awaited<ReturnType<typeof openAgent>>;
type Person = ReturnType<Agent["as"]>;

/**
 * Asks the dev model for a routine of `prompt`, in project `project` if any, and approves the card, for the family or
 * not, as `person`, the owner unless named, once `shown` has run; the routine's id.
 */
async function approvedRoutine(
	agent: Agent,
	prompt: string,
	family?: boolean,
	{ project, shown, person = OWNER }: { project?: number; shown?: () => Promise<void>; person?: string } = {},
): Promise<number> {
	const me = agent.as(person);
	const options = project === undefined ? {} : { project };
	const id = await me.start({ text: `schedule: ${prompt}`, files: [] }, `routine-${prompt}`, "en", options);
	await until(async () => (await me.list("en")).find((chat) => chat.id === id)?.waiting === true, "the card");
	await shown?.();
	const conversation = await me.get(id);
	assert.ok(conversation);
	const entries = (await conversation.entries({}, 50, undefined, BACKGROUND_CONTEXT)).items;
	const call = entries
		.flatMap((entry) => entry.model ?? [])
		.flatMap((message) => (message.role === "assistant" ? message.content : []))
		.find((part) => part.type === "toolCall" && part.name === "schedule_propose");
	assert.ok(call?.type === "toolCall");
	await approveRoutine(me, conversation, call.id, family === undefined ? {} : { family });
	await until(async () => (await me.list("en")).find((chat) => chat.id === id)?.running === false, "the decision read");
	// Known by the conversation of its card: another test's may ask the same.
	const made = (await me.routines.list()).find((item) => item.routine.from === id);
	assert.ok(made, "the routine is written");
	return made.routine.id;
}

/** Deletes conversation `id`, as its owner does. */
async function remove(agent: Agent, id: number) {
	const me = agent.as(OWNER);
	const conversation = await me.get(id as ConversationId);
	assert.ok(conversation);
	await me.remove(conversation);
}

/** Routine `id` as the page lists it, with its runs, latest first. */
async function itemOf(agent: Agent, id: number) {
	return (await agent.as(OWNER).routines.list()).find((item) => item.routine.id === id);
}

async function runsOf(agent: Agent, id: number) {
	return (await itemOf(agent, id))?.runs ?? [];
}

test("a routine approved on its card runs at its time in a conversation of its own, which tells its person", async () => {
	// Monday 11 January 2027, 06:00 in Paris.
	const clock = fakeClock(Date.parse("2027-01-11T05:00:00Z"));
	const agent = await openAgent(clock);
	try {
		const me = agent.as(OWNER);
		assert.ok(await me.push.add({ endpoint: `${ENDPOINT}mine`, ...KEYS }, "en", "https://mamilou.example"));
		const id = await approvedRoutine(agent, "What time is it?");
		const [item] = await me.routines.list();
		assert.equal(item?.routine.owner, OWNER);
		assert.equal(item?.next, Date.parse("2027-01-11T06:30:00Z"), "today at 07:30");

		pushed.length = 0;
		clock.advance(Date.parse("2027-01-11T06:30:00Z"));
		await until(async () => (await runsOf(agent, id))[0]?.state === "answered", "the run's answer");
		const [run] = await runsOf(agent, id);
		assert.equal(run?.due, Date.parse("2027-01-11T06:30:00Z"));
		assert.match(run?.text ?? "", /right now/);
		const chat = (await me.list("en")).find((listed) => listed.id === run?.conversation);
		assert.equal(chat?.title, "Dev schedule");
		assert.equal(chat?.routine, true);
		await until(() => pushed.length === 1, "the notification");
		const [push] = pushed;
		assert.deepEqual(
			{ device: push?.device, urgency: push?.urgency, title: push?.title, tag: push?.tag },
			{ device: "mine", urgency: "normal", title: "Dev schedule", tag: `c${run?.conversation}` },
		);
		assert.match(push?.body ?? "", /right now/);
		assert.equal((await me.routines.list())[0]?.next, Date.parse("2027-01-12T06:30:00Z"), "tomorrow at 07:30");
	} finally {
		await agent.close();
	}
});

test("a run with nothing to report tells nobody and stays out of the list until someone writes in it", async () => {
	const clock = fakeClock(Date.parse("2027-01-12T05:00:00Z"));
	const agent = await openAgent(clock);
	try {
		const me = agent.as(OWNER);
		const id = await approvedRoutine(agent, "say nothing");
		pushed.length = 0;
		await me.routines.runNow(id);
		await assert.rejects(me.routines.runNow(id), RoutineError, "one run at a time");
		await until(async () => (await runsOf(agent, id))[0]?.state === "quiet", "the quiet run");
		const [run] = await runsOf(agent, id);
		assert.equal(run?.text, "Dev: nothing new");
		assert.equal(run?.by, OWNER);
		assert.equal(
			(await me.list("en")).find((chat) => chat.id === run?.conversation),
			undefined,
		);
		// Out of the list, its page still names its owner, which it reads on its own.
		assert.equal(await me.owner(run?.conversation as ConversationId), OWNER);
		await sleep(200);
		assert.equal(pushed.length, 0);

		const conversation = await me.get(run?.conversation as ConversationId);
		assert.ok(conversation, "it opens from the Scheduled page");
		await me.send(conversation, { text: "thanks", files: [] }, "quiet-thanks", "en");
		assert.ok((await me.list("en")).some((chat) => chat.id === run?.conversation));
		await until(
			async () => (await me.list("en")).find((chat) => chat.id === run?.conversation)?.running === false,
			"the answer",
		);
	} finally {
		await agent.close();
	}
});

test("a run is offered its two tools until it ends, and no other conversation is, nor a branch of its own", async () => {
	const clock = fakeClock(Date.parse("2027-01-12T05:00:00Z"));
	const ending = Promise.withResolvers<AssistantMessage>();
	const agent = await openAgent(clock, scriptedModels({ "Anything in the post?": ending.promise }));
	try {
		const me = agent.as(OWNER);
		/** The tools conversation `id` adds to every conversation's, and which of a run's its next request holds. */
		const offeredIn = async (id: ConversationId) => {
			const conversation = await me.get(id);
			assert.ok(conversation);
			const added = await conversation.commit(
				async (tx) => JSON.parse(JSON.stringify((await tx.doc(AgentDoc, id)).modelTools ?? null)),
				BACKGROUND_CONTEXT,
			);
			const { tools } = await conversation.agent(BACKGROUND_CONTEXT);
			return { added, offered: tools.map((tool) => tool.name).filter((name) => RUN_TOOLS.includes(name)) };
		};
		const id = await approvedRoutine(agent, "Anything in the post?");
		await me.routines.runNow(id);
		const running = (await runsOf(agent, id))[0]?.conversation as ConversationId;
		assert.deepEqual(await offeredIn(running), {
			added: { add: ["nothing_to_report", "schedule_pause"] },
			offered: ["nothing_to_report", "schedule_pause"],
		});
		const ordinary = (await me.list("en")).find((chat) => chat.id !== running);
		assert.ok(ordinary);
		assert.deepEqual(await offeredIn(ordinary.id), { added: null, offered: [] });
		const page = JSON.stringify(await me.catalog?.page());
		assert.match(page, /schedule_propose/, "the Connectors page lists the app's own tools");
		assert.doesNotMatch(page, /nothing_to_report|schedule_pause/, "but not a run's");

		ending.resolve(fauxAssistantMessage("Nothing much."));
		await until(async () => (await runsOf(agent, id))[0]?.state === "answered", "the run");
		assert.deepEqual(await offeredIn(running), { added: null, offered: [] });
		// The branch starts at the run's answer, where the conversation was still offered them.
		const conversation = await me.get(running);
		assert.ok(conversation);
		const answer = (await conversation.entries({}, 50, undefined, BACKGROUND_CONTEXT)).items.findLast(
			(entry) => entry.kind === "pi.assistant",
		);
		assert.ok(answer);
		assert.deepEqual(await offeredIn(await me.branch(conversation, answer.id)), { added: null, offered: [] });
	} finally {
		await agent.close();
	}
});

test("a run someone writes in while it goes on stays in the list, though it ends with nothing to report", async () => {
	const clock = fakeClock(Date.parse("2027-01-12T05:00:00Z"));
	const ending = Promise.withResolvers<AssistantMessage>();
	const agent = await openAgent(clock, scriptedModels({ "Anything new today?": ending.promise }));
	try {
		const me = agent.as(OWNER);
		const id = await approvedRoutine(agent, "Anything new today?");
		await me.routines.runNow(id);
		const running = (await runsOf(agent, id))[0]?.conversation as ConversationId;
		const listed = async () => (await me.list("en")).find((chat) => chat.id === running);
		await until(async () => (await listed())?.running === true, "the run's turn");
		const conversation = await me.get(running);
		assert.ok(conversation);
		await me.send(conversation, { text: "And the weather?", files: [] }, "weather", "en");
		const call = fauxToolCall(NOTHING_TO_REPORT_TOOL, { reason: "nothing new" }, { id: "quiet-1" });
		ending.resolve(fauxAssistantMessage([call], { stopReason: "toolUse" }));
		await until(async () => (await runsOf(agent, id))[0]?.state === "quiet", "the quiet run");
		assert.ok(await listed(), "with their message in it");
		await until(async () => (await listed())?.running === false, "the answer to their message");
	} finally {
		await agent.close();
	}
});

test("a run that asked says so on its line until its question is answered, on the page and to the model", async () => {
	const clock = fakeClock(Date.parse("2027-01-12T05:00:00Z"));
	const looking = Promise.withResolvers<AssistantMessage>();
	const agent = await openAgent(clock, scriptedModels({ "How did it go?": looking.promise }));
	try {
		const me = agent.as(OWNER);
		const id = await approvedRoutine(agent, "ask me which room");
		await me.routines.runNow(id);
		await until(async () => (await runsOf(agent, id))[0]?.state === "waiting", "the question");
		const [asking] = await runsOf(agent, id);
		assert.match(asking?.text ?? "", /Which room/);
		const conversation = await me.get(asking?.conversation as ConversationId);
		assert.ok(conversation);
		await me.send(conversation, { text: "The kitchen", files: [] }, "which-room", "en");
		const [answered] = await runsOf(agent, id);
		assert.deepEqual({ state: answered?.state, text: answered?.text }, { state: "answered", text: undefined });
		await conversation.waitForIdle(BACKGROUND_CONTEXT);
		const went = JSON.stringify((await conversation.entries({}, 50, undefined, BACKGROUND_CONTEXT)).items);
		assert.match(went, /The person wrote back instead of answering/, "the run is theirs: it reads their message");

		const chat = await me.get(await me.start({ text: "How did it go?", files: [] }, "how-did-it-go", "en"));
		assert.ok(chat);
		const call = fauxToolCall(SCHEDULE_OPEN_TOOL, { schedule: id }, { id: "open-1" });
		looking.resolve(fauxAssistantMessage([call], { stopReason: "toolUse" }));
		await chat.waitForIdle(BACKGROUND_CONTEXT);
		const read = JSON.stringify((await chat.entries({}, 50, undefined, BACKGROUND_CONTEXT)).items);
		assert.match(read, /Latest runs:\\n- Tuesday 2027-01-12 06:00 answered, run now by me@localhost/);
	} finally {
		await agent.close();
	}
});

test("whoever writes instead of answering a run of the family's has a turn of their own, and the run ends there", async () => {
	const clock = fakeClock(Date.parse("2027-01-12T05:00:00Z"));
	const agent = await openAgent(clock);
	try {
		const id = await approvedRoutine(agent, "ask me which room, for the family", true);
		await devices(agent);
		await agent.as(OWNER).routines.runNow(id);
		await until(async () => (await runsOf(agent, id))[0]?.state === "waiting", "the question");
		assert.deepEqual(await toldOnce(1), ["mine"]);
		const at = (await runsOf(agent, id))[0]?.conversation as ConversationId;
		const you = agent.as(OTHER);
		const run = await you.get(at);
		assert.ok(run);
		await you.send(run, { text: "What is this?", files: [] }, "family-run", "en");
		await run.waitForIdle(BACKGROUND_CONTEXT);
		const { items } = await run.entries({ order: "ascending" }, 50, undefined, BACKGROUND_CONTEXT);
		assert.deepEqual(
			items.filter(({ kind }) => /^pi\.(assistant|tool-result)$|message$/.test(kind)).map(({ kind }) => kind),
			["routines.message", "pi.assistant", "pi.tool-result", "conversations.message", "pi.assistant"],
			"the run asks nothing more of the model",
		);
		assert.match(JSON.stringify(items), /Someone wrote instead of answering/);
		assert.deepEqual(
			await toldOnce(2),
			["mine", "yours"],
			"the end of the run is told no more, that of the message is",
		);
		assert.equal((await runsOf(agent, id))[0]?.state, "answered", "its line waits for nobody");
	} finally {
		await agent.close();
	}
});

/** A round that asks a question, and beside it searches for pictures twice, which a test holds back (`searching`). */
const asksAtWork = () =>
	fauxAssistantMessage(
		[
			roomQuestion("room"),
			fauxToolCall("find_images", { query: "market" }, { id: "find-1" }),
			fauxToolCall("find_images", { query: "square" }, { id: "find-2" }),
		],
		{ stopReason: "toolUse" },
	);

/** A question to the person, as the call `id`. */
const roomQuestion = (id: string) =>
	fauxToolCall(
		ASK_TOOL,
		{ questions: [{ question: "Which room?", options: [{ label: "Kitchen" }, { label: "Attic" }] }] },
		{ id },
	);

/** Gives `agent`'s owner a device, and OTHER one, named "mine" and "yours", and forgets what was pushed before. */
async function devices(agent: Agent) {
	for (const [person, name] of [
		[OWNER, "mine"],
		[OTHER, "yours"],
	] as const) {
		assert.ok(await agent.as(person).push.add({ endpoint: `${ENDPOINT}${name}`, ...KEYS }, "en", "https://x.example"));
	}
	pushed.length = 0;
}

/** Starts a run of routine `id` now, whose first question `person` answers once it is asked. */
async function answeredRun(agent: Agent, id: number, person: string): Promise<Conversation> {
	await agent.as(OWNER).routines.runNow(id);
	const at = (await runsOf(agent, id))[0]?.conversation as ConversationId;
	await answerIn(agent, at, "room", person);
	const run = await agent.as(OWNER).get(at);
	assert.ok(run);
	return run;
}

/** Answers question `call` of conversation `at` as `person`, once it is asked. */
async function answerIn(agent: Agent, at: ConversationId, call: string, person: string): Promise<void> {
	const theirs = agent.as(person);
	const conversation = await theirs.get(at);
	assert.ok(conversation);
	await until(async () => (await theirs.asked(at))["questions.pending"]?.calls?.[call] !== undefined, "the question");
	assert.equal(await theirs.answer(conversation, call, { picked: [[0]], texts: [] }), "sent");
}

/** The devices told so far, once `count` are, and no other after a moment. */
async function toldOnce(count: number): Promise<string[]> {
	await until(() => pushed.length >= count, "the notifications");
	await sleep(200);
	return pushed.map(({ device }) => device).toSorted();
}

test("a run of the family's that fails leaves whoever wrote in it meanwhile a turn of their own", async () => {
	const clock = fakeClock(Date.parse("2027-01-12T05:00:00Z"));
	const held = Promise.withResolvers<void>();
	searching = held.promise;
	const looks = fauxAssistantMessage([fauxToolCall("find_images", { query: "fair" }, { id: "find" })], {
		stopReason: "toolUse",
	});
	const fails = fauxAssistantMessage("", { stopReason: "error", errorMessage: "Told to fail." });
	const agent = await openAgent(clock, scriptedModels({ "Is the fair open?": [looks, fails] }));
	try {
		const id = await approvedRoutine(agent, "Is the fair open?", true);
		await devices(agent);
		await agent.as(OWNER).routines.runNow(id);
		const at = (await runsOf(agent, id))[0]?.conversation as ConversationId;
		const you = agent.as(OTHER);
		const run = await you.get(at);
		assert.ok(run);
		await until(async () => (await run.entries({}, 50, undefined, BACKGROUND_CONTEXT)).items.length > 2, "its round");
		await you.send(run, { text: "What is this?", files: [] }, "family-failed", "en");
		held.resolve();
		assert.deepEqual(await toldOnce(2), ["mine", "yours"], "the failure, and the answer");
		const { items } = await run.entries({ order: "ascending" }, 50, undefined, BACKGROUND_CONTEXT);
		assert.deepEqual(
			items.filter(({ kind }) => /^pi\.assistant$|message$|notice$/.test(kind)).map(({ kind }) => kind),
			["routines.message", "pi.assistant", "pi.assistant", "conversations.message", "pi.assistant"],
		);
		assert.equal((await runsOf(agent, id))[0]?.state, "failed");
	} finally {
		searching = undefined;
		await agent.close();
	}
});

test("a run whose question is answered while it still works tells its person once, and is recapped once", async () => {
	const clock = fakeClock(Date.parse("2027-01-12T05:00:00Z"));
	const held = Promise.withResolvers<void>();
	searching = held.promise;
	let recaps = 0;
	const agent = await openAgent(
		clock,
		scriptedModels({ "Is it market day?": asksAtWork() }, (instructions) => {
			recaps += instructions === RECAP_PROMPT ? 1 : 0;
		}),
	);
	try {
		const id = await approvedRoutine(agent, "Is it market day?");
		await devices(agent);
		recaps = 0;
		const run = await answeredRun(agent, id, OWNER);
		assert.equal((await runsOf(agent, id))[0]?.state, "running");
		held.resolve();
		await run.waitForIdle(BACKGROUND_CONTEXT);
		assert.deepEqual(await toldOnce(1), ["mine"]);
		assert.equal((await runsOf(agent, id))[0]?.state, "answered");
		assert.equal(recaps, 1);
	} finally {
		searching = undefined;
		await agent.close();
	}
});

test("a run answered while it still works, then cut short by a restart, tells its person once", async () => {
	const clock = fakeClock(Date.parse("2027-01-12T05:00:00Z"));
	const held = Promise.withResolvers<void>();
	searching = held.promise;
	const agent = await openAgent(clock, scriptedModels({ "Is the fair on?": asksAtWork() }));
	let id = 0;
	try {
		id = await approvedRoutine(agent, "Is the fair on?");
		await devices(agent);
		await answeredRun(agent, id, OWNER);
	} finally {
		await agent.close();
	}
	assert.equal(pushed.length, 0);
	let recaps = 0;
	const restarted = await openAgent(
		clock,
		scriptedModels({}, (instructions) => {
			recaps += instructions === RECAP_PROMPT ? 1 : 0;
		}),
	);
	try {
		held.resolve();
		await until(async () => (await runsOf(restarted, id))[0]?.state === "answered", "the run's end");
		assert.deepEqual(await toldOnce(1), ["mine"]);
		assert.equal(recaps, 1);
	} finally {
		searching = undefined;
		await restarted.close();
	}
});

test("whoever answers a run that still works hears how it ends once, muted, not concerned, or with nothing to report", async () => {
	const clock = fakeClock(Date.parse("2027-01-14T05:00:00Z"));
	const agent = await openAgent(
		clock,
		scriptedModels({ "Where is the fair?": asksAtWork(), "say nothing of the fair": asksAtWork() }),
	);
	try {
		const fair = await approvedRoutine(agent, "Where is the fair?", true);
		const quiet = await approvedRoutine(agent, "say nothing of the fair", true);
		await devices(agent);
		await agent.as(OTHER).routines.mute(fair, true);
		for (const [id, state, told] of [
			// Run now, it concerns the owner alone, and the one who answered.
			[fair, "answered", ["mine", "yours"]],
			[quiet, "quiet", ["yours"]],
		] as const) {
			pushed.length = 0;
			const held = Promise.withResolvers<void>();
			searching = held.promise;
			const run = await answeredRun(agent, id, OTHER);
			held.resolve();
			await run.waitForIdle(BACKGROUND_CONTEXT);
			await until(async () => (await runsOf(agent, id))[0]?.state === state, "the run's end");
			assert.deepEqual(await toldOnce(told.length), told);
		}
	} finally {
		searching = undefined;
		await agent.close();
	}
});

test("a run at rest on two questions tells whoever answers them once how it ends, and is recapped once", async () => {
	const clock = fakeClock(Date.parse("2027-01-12T05:00:00Z"));
	let recaps = 0;
	const agent = await openAgent(
		clock,
		scriptedModels(
			{
				"Which market?": fauxAssistantMessage(
					[
						...["now-1", "now-2"].map((call) => fauxToolCall("current_time", {}, { id: call })),
						roomQuestion("room"),
						roomQuestion("other"),
					],
					{ stopReason: "toolUse" },
				),
			},
			(instructions) => {
				recaps += instructions === RECAP_PROMPT ? 1 : 0;
			},
		),
	);
	try {
		const id = await approvedRoutine(agent, "Which market?", true);
		await devices(agent);
		await agent.as(OWNER).routines.runNow(id);
		await until(async () => (await runsOf(agent, id))[0]?.state === "waiting", "the questions");
		assert.deepEqual(await toldOnce(1), ["mine"], "it waits");
		pushed.length = 0;
		recaps = 0;
		const at = (await runsOf(agent, id))[0]?.conversation as ConversationId;
		await answerIn(agent, at, "room", OTHER);
		await answerIn(agent, at, "other", OTHER);
		assert.deepEqual(await toldOnce(1), ["yours"]);
		assert.equal(recaps, 1);
	} finally {
		await agent.close();
	}
});

test("a run whose conversation is deleted keeps its line on the Scheduled page without a link, and nothing stored names it", async () => {
	const clock = fakeClock(Date.parse("2027-01-12T05:00:00Z"));
	const agent = await openAgent(clock);
	const deleted: number[] = [];
	try {
		const me = agent.as(OWNER);
		const id = await approvedRoutine(agent, "Tell me the date, for the deleted run");
		await me.routines.runNow(id);
		await until(async () => (await runsOf(agent, id))[0]?.state === "answered", "the run's answer");
		const [answered] = await runsOf(agent, id);
		assert.ok(answered?.conversation !== undefined && answered.text !== undefined);
		await remove(agent, answered.conversation);
		deleted.push(answered.conversation);
		// A run under way when its conversation is deleted ends after the deletion, and names it no more either.
		await me.routines.runNow(id);
		const running = (await runsOf(agent, id))[0]?.conversation;
		assert.ok(running !== undefined);
		await remove(agent, running);
		deleted.push(running);
		await until(async () => (await runsOf(agent, id))[0]?.state === "stopped", "the stopped run");

		const item = await itemOf(agent, id);
		assert.ok(item);
		assert.deepEqual(
			item.runs.map((run) => [run.state, run.text, run.conversation]),
			[
				["stopped", undefined, undefined],
				["answered", answered.text, undefined],
			],
		);
		const page = await html(
			RoutinesView({ items: [item], person: OWNER, names: () => "Me", projects: [], language: "en", timeZone: TZ }),
		);
		assert.match(
			page,
			/<li><div><span class="routine-run-when">[^<]*<\/span><span class="routine-run-text" data-state="answered">/,
		);
		for (const gone of deleted) {
			assert.ok(!page.includes(`/c/${gone}"`), "no link to it");
		}
	} finally {
		await agent.close();
	}
	const path = join(process.env.DATA_DIR ?? "", "app.sqlite");
	assert.ok(storedRevisions(path, ["routines.latest-runs"]).length > 0);
	assert.deepEqual(naming(path, deleted, ["routines.latest-runs"]), []);
});

test("a run a restart cut short tells its person once: its message is never watched as one they wrote", async () => {
	const clock = fakeClock(Date.parse("2027-01-12T05:00:00Z"));
	const prompt = "Is it market day?";
	const agent = await openAgent(clock, scriptedModels({ [prompt]: new Promise(() => {}) }));
	let id = 0;
	let conversation: number | undefined;
	try {
		const me = agent.as(OWNER);
		assert.ok(await me.push.add({ endpoint: `${ENDPOINT}mine`, ...KEYS }, "en", "https://mamilou.example"));
		id = await approvedRoutine(agent, prompt);
		await me.routines.runNow(id);
		conversation = (await runsOf(agent, id))[0]?.conversation;
		await until(
			async () => (await me.list("en")).find((chat) => chat.id === conversation)?.running === true,
			"the run",
		);
	} finally {
		await agent.close();
	}
	pushed.length = 0;

	const restarted = await openAgent(clock);
	try {
		await until(async () => (await runsOf(restarted, id))[0]?.state === "answered", "the run's end");
		await until(() => pushed.length > 0, "the notification");
		await sleep(200);
		assert.deepEqual(
			pushed.map((push) => push.tag),
			[`c${conversation}`],
		);
	} finally {
		await restarted.close();
	}
});

test("a run whose conversation is erased before it ends is stopped, and its routine can run again", async () => {
	const clock = fakeClock(Date.parse("2027-01-12T05:00:00Z"));
	const agent = await openAgent(clock, scriptedModels({ "How long is a day?": new Promise(() => {}) }));
	const id = await approvedRoutine(agent, "How long is a day?");
	await agent.as(OWNER).routines.runNow(id);
	const conversation = (await runsOf(agent, id))[0]?.conversation;
	await agent.close();
	// The app stopped just after a deletion's commit, before the deletion ended what ran in the conversation.
	const harness = await Harness.open(
		await openNodeSqliteStorage(join(process.env.DATA_DIR ?? "", "app.sqlite")),
		{ models: scriptedModels({}).models, registry: createRegistry() },
		BACKGROUND_CONTEXT,
	);
	await harness.commit(async (tx) => {
		(await tx.doc(Thread, conversation as ConversationId)).visibility = "deleted";
	}, BACKGROUND_CONTEXT);
	await harness.close(BACKGROUND_CONTEXT);

	const restarted = await openAgent(clock);
	try {
		await until(async () => (await runsOf(restarted, id))[0]?.state === "stopped", "the run's end");
		await restarted.as(OWNER).routines.runNow(id);
		await until(async () => (await runsOf(restarted, id))[0]?.state === "answered", "another run");
	} finally {
		await restarted.close();
	}
});

test("a start that erases a run's conversation leaves nothing naming it: not its finished task, nor a deleted routine", async () => {
	const clock = fakeClock(Date.parse("2027-01-12T05:00:00Z"));
	const prompt = "Tell me the date, until the next start";
	const path = join(process.env.DATA_DIR ?? "", "app.sqlite");
	const agent = await openAgent(clock);
	let id = 0;
	const deleted: number[] = [];
	try {
		const me = agent.as(OWNER);
		id = await approvedRoutine(agent, prompt);
		const proposed = (await itemOf(agent, id))?.routine.from;
		assert.ok(proposed !== undefined);
		await me.routines.runNow(id);
		await until(async () => (await runsOf(agent, id))[0]?.state === "answered", "the run's answer");
		const ran = (await runsOf(agent, id))[0]?.conversation;
		assert.ok(ran !== undefined);
		// The routine goes first, with its runs: deleting the conversations then changes nothing that names them.
		await me.routines.remove(id);
		for (const gone of [ran, proposed]) {
			await remove(agent, gone);
			deleted.push(gone);
		}
	} finally {
		await agent.close();
	}
	assert.deepEqual(
		[...new Set(naming(path, deleted).map((revision) => revision.kind))].sort(),
		["routines.definitions", "routines.latest-runs"],
		"older revisions still name them until the next start",
	);

	// The next start erases them, stores those documents whole, and takes them out of the run's finished task.
	const restarted = await openAgent(clock);
	try {
		assert.equal((await itemOf(restarted, id))?.routine, undefined);
	} finally {
		await restarted.close();
	}
	assert.deepEqual(naming(path, deleted), []);
	const [task, ...others] = runTasks(path).filter((candidate) => candidate.input.routine === id);
	assert.deepEqual([task?.status, others.length], ["terminal", 0]);
	assert.deepEqual(
		Object.keys(task?.input ?? {}).sort(),
		["due", "family", "routine", "rule"],
		"nor what it was asked, nor who asked",
	);
	assert.ok(!readFileSync(path).includes(prompt), "nor does anything else in the file");
});

test("a routine card in a conversation that was already deleted takes no answer, and makes no routine", async () => {
	const clock = fakeClock(Date.parse("2027-01-12T05:00:00Z"));
	const agent = await openAgent(clock);
	const prompt = "Tell me the date, decided after the deletion";
	let id: ConversationId | undefined;
	try {
		const me = agent.as(OWNER);
		id = await me.start({ text: `schedule: ${prompt}`, files: [] }, "routine-after-deletion", "en");
		const { conversation, call } = await cardOf(agent, id, "schedule_propose");
		// The card was open in a tab when the conversation was deleted in another; its decision comes after.
		await me.remove(conversation);
		const answer = await me.approve(conversation, call.id, ROUTINE_PROPOSAL_TOOLS, "once");
		assert.equal(answer, "closed");
		assert.ok(!(await me.routines.list()).some((item) => item.routine.prompt === prompt), "nothing is scheduled");
	} finally {
		await agent.close();
	}
	const path = join(process.env.DATA_DIR ?? "", "app.sqlite");
	assert.deepEqual(naming(path, [id ?? 0], ["routines.definitions"]), []);
});

test("a routine whose conversation is deleted as its call makes it never names it", async () => {
	const clock = fakeClock(Date.parse("2027-01-12T05:00:00Z"));
	const agent = await openAgent(clock);
	let id: ConversationId | undefined;
	try {
		const me = agent.as(OWNER);
		const prompt = "Tell me the date, deleted as it is decided";
		id = await me.start({ text: `schedule: ${prompt}`, files: [] }, "routine-as-deleted", "en");
		const { conversation, call } = await cardOf(agent, id, "schedule_propose");
		assert.equal(await me.approve(conversation, call.id, ROUTINE_PROPOSAL_TOOLS, "once"), "sent");
		// The call goes on meanwhile: it may have made the routine by then, or not.
		await me.remove(conversation);
		const made = (await me.routines.list()).find((item) => item.routine.prompt === prompt);
		assert.equal(made?.routine.from, undefined);
	} finally {
		await agent.close();
	}
	const path = join(process.env.DATA_DIR ?? "", "app.sqlite");
	assert.deepEqual(naming(path, [id ?? 0], ["routines.definitions"]), []);
});

test("a clock that wakes more than six hours late skips its run, says so, and runs at the next time after", async () => {
	const clock = fakeClock(Date.parse("2027-01-13T05:00:00Z"));
	const agent = await openAgent(clock);
	try {
		const id = await approvedRoutine(agent, "late, What time is it?");
		const late = Date.parse("2027-01-13T15:00:00Z");
		clock.advance(late);
		await until(async () => (await runsOf(agent, id))[0]?.state === "skipped", "the skipped run");
		const [run] = await runsOf(agent, id);
		assert.equal(run?.due, Date.parse("2027-01-13T06:30:00Z"));
		assert.ok((run?.at ?? 0) >= late, "skipped when the clock woke");
		assert.equal(run?.conversation, undefined, "no conversation");
		assert.equal((await itemOf(agent, id))?.next, Date.parse("2027-01-14T06:30:00Z"));
	} finally {
		await agent.close();
	}
});

test("after days away, every time a routine was due too long ago is recorded as skipped, and the latest still runs", async () => {
	const clock = fakeClock(Date.parse("2027-01-13T05:00:00Z"));
	const agent = await openAgent(clock);
	try {
		const id = await approvedRoutine(agent, "away, What time is it?");
		// Back at 08:00 on the 16th: 06:30 on the 13th to the 15th went by, and the 16th's is only 90 minutes late.
		clock.advance(Date.parse("2027-01-16T08:00:00Z"));
		await until(async () => (await runsOf(agent, id)).length === 4, "a line for each time");
		const runs = await runsOf(agent, id);
		assert.deepEqual(
			runs.slice(1).map((run) => [new Date(run.due).toISOString(), run.state]),
			[
				["2027-01-15T06:30:00.000Z", "skipped"],
				["2027-01-14T06:30:00.000Z", "skipped"],
				["2027-01-13T06:30:00.000Z", "skipped"],
			],
		);
		assert.equal(runs[0]?.due, Date.parse("2027-01-16T06:30:00Z"));
		assert.notEqual(runs[0]?.state, "skipped", "run now, late but not too late");
		assert.equal((await itemOf(agent, id))?.next, Date.parse("2027-01-17T06:30:00Z"));
	} finally {
		await agent.close();
	}
});

test("a family routine tells everyone who did not mute it, and anyone in the family changes it", async () => {
	const clock = fakeClock(Date.parse("2027-01-14T05:00:00Z"));
	const agent = await openAgent(clock);
	try {
		const me = agent.as(OWNER);
		const you = agent.as(OTHER);
		assert.ok(await you.push.add({ endpoint: `${ENDPOINT}yours`, ...KEYS }, "fr", "https://mamilou.example"));
		const id = await approvedRoutine(agent, "family, What time is it?", true);
		const item = (await you.routines.list()).find((listed) => listed.routine.id === id);
		assert.equal(item?.routine.owner, undefined, "the family's: everyone sees it");
		await you.routines.mute(id, true);
		assert.ok(await me.push.add({ endpoint: `${ENDPOINT}mine`, ...KEYS }, "en", "https://mamilou.example"));
		pushed.length = 0;
		await me.routines.runNow(id);
		await until(async () => (await runsOf(agent, id))[0]?.state === "answered", "the run");
		// Every device the run tells is told in one go: once the asker's has it, any other's would have it too.
		await until(async () => pushed.some((push) => push.device === "mine"), "the asker's notification");
		assert.ok(!pushed.some((push) => push.device === "yours"), "a run now tells only who asked");

		await you.routines.mute(id, false);
		clock.advance(Date.parse("2027-01-14T06:30:00Z"));
		await until(async () => (await runsOf(agent, id))[0]?.due === Date.parse("2027-01-14T06:30:00Z"), "the run");
		await until(async () => (await runsOf(agent, id))[0]?.state === "answered", "its answer");
		await until(() => pushed.some((push) => push.device === "yours"), "the family's notification");

		await you.routines.edit(
			id,
			{ title: "Evening", prompt: "What time is it?", rule: ruleOf({ repeat: "daily", time: "19:00" }), family: true },
			"fr",
		);
		const changed = await itemOf(agent, id);
		assert.equal(changed?.routine.changedBy, OTHER);
		assert.equal(changed?.next, Date.parse("2027-01-14T18:00:00Z"));
		await you.routines.pause(id, true);
		assert.equal((await itemOf(agent, id))?.next, undefined);
		await you.routines.remove(id);
		assert.equal(await itemOf(agent, id), undefined);
	} finally {
		await agent.close();
	}
});

test("a routine given to the family keeps how its past runs went, not what a private conversation said", async () => {
	const clock = fakeClock(Date.parse("2027-01-14T05:00:00Z"));
	const last = Promise.withResolvers<AssistantMessage>();
	const agent = await openAgent(clock, scriptedModels({ "Anything from the clinic?": last.promise }));
	try {
		const me = agent.as(OWNER);
		const you = agent.as(OTHER);
		const id = await approvedRoutine(agent, "given, What time is it?");
		const { title, prompt, rule } = (await itemOf(agent, id))?.routine ?? assert.fail("the routine");
		const answered = async (count: number) => {
			const [run, ...before] = await runsOf(agent, id);
			return run?.state === "answered" && before.length === count - 1;
		};
		await me.routines.runNow(id);
		await until(() => answered(1), "the first run's answer");
		const [shared] = await runsOf(agent, id);
		assert.ok(shared?.text !== undefined && shared.conversation !== undefined);
		await me.share(shared.conversation, true);
		await me.routines.runNow(id);
		await until(() => answered(2), "the second run's answer");
		assert.notEqual((await runsOf(agent, id))[0]?.text, undefined);

		// Given while a third one runs, in its owner's own conversation as the second did.
		await me.routines.edit(id, { title, prompt: "Anything from the clinic?", rule, family: false }, "en");
		await me.routines.runNow(id);
		await me.routines.edit(id, { title, prompt, rule, family: true }, "en");
		last.resolve(fauxAssistantMessage("The clinic says yes."));
		await until(() => answered(3), "the third run's answer");

		const lines = async (person: Person) =>
			(await person.routines.list())
				.find((item) => item.routine.id === id)
				?.runs.map(({ state, text, conversation }) => ({ state, text, private: conversation !== shared.conversation }));
		const kept = [
			{ state: "answered", text: undefined, private: true },
			{ state: "answered", text: undefined, private: true },
			{ state: "answered", text: shared.text, private: false },
		];
		assert.deepEqual(await lines(you), kept);
		assert.deepEqual(await lines(me), kept);
		assert.equal(
			(await runsOf(agent, id)).filter((run) => run.conversation !== undefined).length,
			3,
			"theirs still open",
		);
	} finally {
		await agent.close();
	}
});

test("a routine given to the family stays paused, without the reason a private run gave for it", async () => {
	const clock = fakeClock(Date.parse("2027-01-14T05:00:00Z"));
	const ending = Promise.withResolvers<AssistantMessage>();
	const agent = await openAgent(clock, scriptedModels({ "Anything from the clinic?": ending.promise }));
	try {
		const me = agent.as(OWNER);
		const answered = (id: number) =>
			until(async () => (await runsOf(agent, id))[0]?.state === "answered", "the run's answer");
		const give = async (id: number) => {
			const { title, prompt, rule } = (await itemOf(agent, id))?.routine ?? assert.fail("the routine");
			await me.routines.edit(id, { title, prompt, rule, family: true }, "en");
		};
		const read = async (id: number) => {
			const listed = (await agent.as(OTHER).routines.list()).find((item) => item.routine.id === id);
			return { paused: listed?.routine.paused, reason: listed?.routine.pausedBy?.reason };
		};
		const over = await approvedRoutine(agent, "done, then given to the family");
		await me.routines.runNow(over);
		await answered(over);
		assert.equal((await itemOf(agent, over))?.routine.pausedBy?.reason, "Dev: done");
		await give(over);
		assert.deepEqual(await read(over), { paused: true, reason: undefined });

		// Given while the run that pauses it is under way, in its owner's own conversation.
		const watching = await approvedRoutine(agent, "Anything from the clinic?");
		await me.routines.runNow(watching);
		await give(watching);
		const pause = fauxToolCall("schedule_pause", { reason: "the clinic says yes" }, { id: "pause-1" });
		ending.resolve(fauxAssistantMessage([pause], { stopReason: "toolUse" }));
		await answered(watching);
		assert.deepEqual(await read(watching), { paused: true, reason: undefined });
	} finally {
		await agent.close();
	}
});

test("a project given to the family gives its routines with it, as the page says they follow it", async () => {
	const clock = fakeClock(Date.parse("2027-01-14T05:00:00Z"));
	const agent = await openAgent(clock);
	try {
		const me = agent.as(OWNER);
		const you = agent.as(OTHER);
		const seen = async (...ids: number[]) =>
			(await you.routines.list()).map((item) => item.routine.id).filter((id) => ids.includes(id));
		const project = await me.projects.create("Garden", "");
		const inIt = await approvedRoutine(agent, "garden, What time is it?", undefined, { project });
		const outside = await approvedRoutine(agent, "elsewhere, What time is it?");
		assert.equal((await itemOf(agent, inIt))?.routine.project, project);
		assert.deepEqual(await seen(inIt, outside), []);

		// Given while the card of another waits.
		const waiting = await approvedRoutine(agent, "later, What time is it?", undefined, {
			project,
			shown: () => me.notes.share(project),
		});
		assert.deepEqual(await seen(inIt, outside, waiting), [inIt, waiting]);
	} finally {
		await agent.close();
	}
});

/** The extensions run conversation `id` adds to the host's, as its first turn had them. */
async function addedIn(agent: Agent, id: ConversationId): Promise<string[]> {
	const conversation = await agent.as(OWNER).get(id);
	assert.ok(conversation);
	return conversation.commit(async (tx) => {
		const stored = (await tx.doc(AgentDoc, id)).extensions;
		return stored === null || stored === undefined || Array.isArray(stored) ? [] : [...(stored.add ?? [])];
	}, BACKGROUND_CONTEXT);
}

test("a family routine's run is never offered its owner's own sign-in connectors, while their own run is", async () => {
	const clock = fakeClock(Date.parse("2027-01-15T05:00:00Z"));
	const agent = await openAgent(clock);
	try {
		const me = agent.as(OWNER);
		const catalog = me.catalog;
		assert.ok(catalog);
		// The owner adds a connector each person signs in to, and signs in to read it: they are connected.
		const review = await catalog.propose(OWNER, {
			label: "App",
			sentence: "An app.",
			address: DEV_SIGN_IN_ADDRESS,
			signIn: true,
		});
		const state = (await catalog.signInFor(review)).searchParams.get("state") ?? "";
		await me.connectors.signedIn({ state, code: "faux-code" });
		const connector = await catalog.confirm(OWNER, review, { modes: {}, sentence: "yours" });
		const extension = `mcp-${connector}`;

		const own = await approvedRoutine(agent, "What time is it, for me?");
		await me.routines.runNow(own);
		await until(async () => (await runsOf(agent, own))[0]?.state === "answered", "the owner's run");
		const [ownRun] = await runsOf(agent, own);
		assert.ok((await addedIn(agent, ownRun?.conversation as ConversationId)).includes(extension));

		const family = await approvedRoutine(agent, "family, What time is it, for us?", true);
		await me.routines.runNow(family);
		await until(async () => (await runsOf(agent, family))[0]?.state === "answered", "the family's run");
		const [familyRun] = await runsOf(agent, family);
		assert.ok(
			!(await addedIn(agent, familyRun?.conversation as ConversationId)).includes(extension),
			"nobody's sign-in goes in a shared conversation, from its first turn",
		);
	} finally {
		await agent.close();
	}
});

test("the notes' trash is emptied at night, by the app's own job", async () => {
	// A note in the trash stays its 30 days, then is erased at the next 04:00, by the same clock that dated it.
	const clock = fakeClock(Date.parse("2027-01-15T02:00:00Z"));
	const agent = await openAgent(clock);
	try {
		const me = agent.as(OWNER);
		const { note } = await me.notes.edit({ note: "Old plans", create: true, summary: "Plans we dropped" });
		await me.notes.edit({ note: `#${note.id}`, state: "trashed" });
		const kept = async () => (await me.notes.read()).notes.some((listed) => listed.id === note.id);
		clock.advance(Date.parse("2027-01-15T03:00:00Z"));
		await sleep(200);
		assert.ok(await kept(), "the first night is too soon");
		clock.advance(Date.parse("2027-02-15T03:00:00Z"));
		await until(async () => !(await kept()), "the purge");
	} finally {
		await agent.close();
	}
});

/** A POST from htmx to the app, with a form's fields. */
function post(path: string, values: Record<string, string | string[]> = {}, from = "/scheduled") {
	const body = new URLSearchParams();
	for (const [name, value] of Object.entries(values)) {
		for (const item of [value].flat()) {
			body.append(name, item);
		}
	}
	return new Request(`http://localhost${path}`, {
		method: "POST",
		headers: { "hx-request": "true", "hx-current-url": `http://localhost${from}` },
		body,
	});
}

test("the card's decision and the page's changes go through their routes, a refused edit answering with its form", async () => {
	const clock = fakeClock(Date.parse("2027-01-16T05:00:00Z"));
	const agent = await openAgent(clock);
	const app = createApp(agent);
	try {
		const me = agent.as(OWNER);
		const chat = await me.start({ text: "schedule: routes, What time is it?", files: [] }, "routine-routes", "en");
		await until(async () => (await me.list("en")).find((listed) => listed.id === chat)?.waiting === true, "the card");
		const conversation = await me.get(chat);
		assert.ok(conversation);
		const call = (await conversation.entries({}, 50, undefined, BACKGROUND_CONTEXT)).items
			.flatMap((entry) => entry.model ?? [])
			.flatMap((message) => (message.role === "assistant" ? message.content : []))
			.find((part) => part.type === "toolCall" && part.name === "schedule_propose");
		assert.ok(call?.type === "toolCall");
		assert.equal((await app.fetch(post(`/c/${chat}/schedule`, { call: call.id, decision: "maybe" }))).status, 400);
		assert.equal((await app.fetch(post(`/c/${chat}/schedule`, { call: "nope", decision: "approve" }))).status, 409);
		const decided = await app.fetch(post(`/c/${chat}/schedule`, { call: call.id, decision: "approve", family: "1" }));
		assert.equal(decided.status, 204);
		await until(
			async () => (await me.list("en")).find((listed) => listed.id === chat)?.running === false,
			"the decision read",
		);
		const made = (await me.routines.list()).find((item) => item.routine.prompt === "routes, What time is it?");
		assert.ok(made);
		assert.equal(made.routine.owner, undefined, "the family's, as chosen on the card");
		const id = made.routine.id;

		const page = await app.fetch(new Request("http://localhost/scheduled"));
		assert.equal(page.status, 200);
		assert.match(await page.text(), new RegExp(`id="schedule-${id}"`));

		const form = await app.fetch(
			new Request(`http://localhost/scheduled/${id}/edit`, { headers: { "hx-request": "true" } }),
		);
		assert.match(await form.text(), /data-note-form/);
		const fields = { title: "Routes", prompt: "What time is it?", repeat: "weekly", time: "08:00", family: "1" };
		const refused = await app.fetch(post(`/scheduled/${id}`, { ...fields, days: [] }));
		assert.equal(refused.headers.get("hx-retarget"), null);
		const refusedForm = await refused.text();
		assert.match(refusedForm, /That couldn&#39;t be done\. Pick at least one day of the week\./);
		// It comes back as it was typed, the times it was refused for included.
		assert.match(refusedForm, /value="Routes"/);
		assert.match(refusedForm, /name="repeat" value="weekly" checked=""/);
		assert.doesNotMatch(refusedForm, /name="days" value="[a-z]+" checked/);
		assert.match(refusedForm, /name="time" value="08:00"/);
		const saved = await app.fetch(post(`/scheduled/${id}`, { ...fields, days: ["sat", "sun"] }));
		assert.equal(saved.headers.get("hx-retarget"), "#notes-main");
		assert.match(await saved.text(), /Every Saturday and Sunday at 08:00 · next Sat 16 Jan, 08:00/);
		const spanned = await app.fetch(
			post(`/scheduled/${id}`, { ...fields, days: ["sat", "sun"], from: "2027-01-23", until: "2027-02-28" }),
		);
		// A day of another year than this one says its year.
		assert.match(await spanned.text(), /, from Sat,? 23 Jan( 2027)? to Sun,? 28 Feb( 2027)? · next Sat 23 Jan, 08:00/);
		const archived = await app.fetch(post(`/scheduled/${id}/archive`));
		assert.match(await archived.text(), /Archived \(1\)/);
		assert.equal((await itemOf(agent, id ?? 0))?.next, undefined);
		await app.fetch(post(`/scheduled/${id}/unarchive`));
		assert.equal((await itemOf(agent, id ?? 0))?.next, Date.parse("2027-01-23T07:00:00Z"));

		const ran = await app.fetch(post(`/scheduled/${id}/run`));
		assert.equal(ran.status, 200);
		await until(async () => (await runsOf(agent, id ?? 0))[0]?.state === "answered", "the run");
		assert.equal((await app.fetch(post(`/scheduled/${id}/delete`))).status, 200);
		assert.equal(await itemOf(agent, id ?? 0), undefined);
		// Deleted from another page while its form was open, a save has no form to come back to: the answer is why alone, as
		// for any change to it, and the form that sent it stays.
		for (const late of [post(`/scheduled/${id}`, { ...fields, days: ["sat"] }), post(`/scheduled/${id}/pause`)]) {
			const answer = await app.fetch(late);
			assert.deepEqual(
				[answer.status, answer.headers.get("app-reason"), answer.headers.get("hx-retarget"), await answer.text()],
				[409, "1", null, "That couldn't be done. This scheduled task is no longer there."],
			);
		}
		// On the page of a project deleted meanwhile, there is no page left to answer with.
		const homeless = await app.fetch(post(`/scheduled/${id}/pause`, {}, "/projects/9999"));
		assert.deepEqual([homeless.headers.get("hx-redirect"), homeless.headers.get("hx-trigger")], ["/", "page-gone"]);
	} finally {
		await agent.close();
	}
});

test("a repeating rule runs between its first and last days, both included, and says so", () => {
	const span = ruleOf({ repeat: "daily", time: "09:00", from: "2026-11-15", until: "2026-12-13" });
	assert.deepEqual(span, { repeat: "daily", time: "09:00", from: "2026-11-15", until: "2026-12-13" });
	assert.equal(nextDue(span, Date.parse("2026-11-02T17:00:00Z"), TZ), Date.parse("2026-11-15T08:00:00Z"));
	assert.equal(nextDue(span, Date.parse("2026-12-12T09:00:00Z"), TZ), Date.parse("2026-12-13T08:00:00Z"));
	assert.equal(nextDue(span, Date.parse("2026-12-13T08:00:00Z"), TZ), undefined, "ended after its last day");
	assert.deepEqual(ruleOf({ repeat: "weekly", days: ["mon"], time: "08:00", from: "", until: " " }), {
		repeat: "weekly",
		days: [1],
		time: "08:00",
	});
	assert.throws(
		() => ruleOf({ repeat: "daily", time: "09:00", from: "2026-12-13", until: "2026-11-15" }),
		RoutineError,
	);
	assert.throws(() => ruleOf({ repeat: "daily", time: "09:00", from: "15/11/2026" }), RoutineError);
	assert.match(
		ruleWords(span, "fr", TZ),
		/^Tous les jours à 09:00, du dim\. 15 nov\.( 2026)? au dim\. 13 déc\.( 2026)?$/,
	);
	assert.match(
		ruleWords(ruleOf({ repeat: "monthly", day: 1, time: "08:00", until: "2027-06-01" }), "en", TZ),
		/^On day 1 of every month at 08:00, until Tue,? 1 Jun( 2027)?$/,
	);
});

test("the first of the month reads as French writes it, and a span's day has its year only when it is not the family's own", () => {
	const monthly = ruleOf({ repeat: "monthly", day: 1, time: "08:00" });
	assert.equal(ruleWords(monthly, "fr", TZ), "Le 1er de chaque mois à 08:00");
	assert.equal(
		ruleWords(ruleOf({ repeat: "monthly", day: 2, time: "08:00" }), "fr", TZ),
		"Le 2 de chaque mois à 08:00",
	);
	const january = ruleOf({ repeat: "daily", time: "08:00", from: "2027-01-05" });
	mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-31T23:30:00Z") });
	try {
		assert.match(ruleWords(january, "en", "Europe/Paris"), /, from Tue,? 5 Jan$/, "2027 already began in Paris");
		mock.timers.setTime(Date.parse("2027-01-01T01:00:00Z"));
		assert.match(ruleWords(january, "en", "America/Los_Angeles"), /, from Tue,? 5 Jan 2027$/, "and not there yet");
	} finally {
		mock.timers.reset();
	}
});

test("Mamilou's index lists the routines her conversation's readers reach, by id, without the archived ones", () => {
	const base = { prompt: "x", setBy: OWNER, setAt: 0, changedBy: OWNER, changedAt: 0 };
	const data = {
		next: 5,
		routines: [
			{ ...base, id: 1, title: "Mine", owner: OWNER, rule: ruleOf({ repeat: "daily", time: "07:00" }) },
			{ ...base, id: 2, title: "Theirs", owner: OTHER, rule: ruleOf({ repeat: "daily", time: "07:00" }) },
			{ ...base, id: 3, title: "Bins", paused: true, rule: ruleOf({ repeat: "weekly", days: ["tue"], time: "19:00" }) },
			{ ...base, id: 4, title: "Old", archived: true, rule: ruleOf({ repeat: "daily", time: "07:00" }) },
		],
	};
	const mine = routinesPrompt(data, { person: OWNER }) ?? "";
	assert.match(mine, /- #1 "Mine" \(the person's own\): every day at 07:00\n/);
	assert.match(mine, /- #3 "Bins" \(the family's\): every Tuesday at 19:00; paused/);
	assert.doesNotMatch(mine, /Theirs|Old/);
	assert.doesNotMatch(
		routinesPrompt(data, { family: true }) ?? "",
		/Mine/,
		"a shared conversation sees the family's alone",
	);
	assert.equal(routinesPrompt({ next: 1, routines: [] }, { person: OWNER }), undefined);
});

/** The latest card call of `tool` in conversation `id`, once its card waits: another than `seen`, the one before it. */
async function cardOf(agent: Agent, id: number, tool: string, seen?: string) {
	const me = agent.as(OWNER);
	const conversation = await me.get(id as ConversationId);
	assert.ok(conversation);
	const latest = async () =>
		(await conversation.entries({}, 100, undefined, BACKGROUND_CONTEXT)).items
			.flatMap((entry) => entry.model ?? [])
			.flatMap((message) => (message.role === "assistant" ? message.content : []))
			// Newest first.
			.find((part) => part.type === "toolCall" && part.name === tool);
	await until(async () => {
		const call = await latest();
		const waiting = (await me.list("en")).find((chat) => chat.id === id)?.waiting === true;
		return waiting && call?.type === "toolCall" && call.id !== seen;
	}, "the card");
	const call = await latest();
	assert.ok(call?.type === "toolCall");
	return { conversation, call };
}

/** Waits until conversation `id` has read the person's last message. */
async function idle(agent: Agent, id: number) {
	await until(async () => (await agent.as(OWNER).list("en")).find((chat) => chat.id === id)?.running === false, "idle");
}

test("the model reads when a routine it changed next runs, or why no run is to come", () => {
	const rule = ruleOf({ repeat: "once", date: "2027-01-12", time: "08:00" });
	const proposal = { action: "update" as const, title: "Bins", prompt: "Take them out", rule, family: false };
	const said = (done: { routine: number; paused?: true }, now: string) =>
		outcomeText(proposal, done, Date.parse(now), TZ);
	const decided = { routine: 4 };
	const changed =
		'The person approved the change: the schedule #4 "Bins" now runs once, on Tuesday 2027-01-12 at 08:00';
	assert.equal(said(decided, "2027-01-11T09:00:00Z"), `${changed}, next on Tuesday 2027-01-12 08:00.`);
	assert.equal(said(decided, "2027-01-12T09:00:00Z"), `${changed}, but that time has passed: no run is to come.`);
	assert.equal(
		said({ ...decided, paused: true }, "2027-01-11T09:00:00Z"),
		`${changed}, but it is paused: it runs no more until someone resumes it on its page.`,
	);
});

test("Mamilou changes a routine on a card, or deletes one, and only as the card showed it", async () => {
	const clock = fakeClock(Date.parse("2027-01-17T05:00:00Z"));
	const agent = await openAgent(clock);
	try {
		const me = agent.as(OWNER);
		for (const { routine } of await me.routines.list()) {
			await me.routines.archive(routine.id, true);
		}
		const id = await approvedRoutine(agent, "changed, What time is it?");
		const chat = await me.start({ text: "change the schedule", files: [] }, "routine-change", "en");
		const change = await cardOf(agent, chat, "schedule_propose");
		assert.equal(change.call.arguments.schedule, id, "the one its index lists");
		await approveRoutine(me, change.conversation, change.call.id);
		const item = await itemOf(agent, id);
		assert.deepEqual(item?.routine.rule, { repeat: "daily", time: "08:00", until: "2099-12-31" });
		assert.equal(item?.next, Date.parse("2027-01-17T07:00:00Z"), "today at 08:00, on a new clock");
		await idle(agent, chat);

		const back = {
			title: "Back",
			prompt: "What time is it?",
			rule: ruleOf({ repeat: "daily", time: "07:30" }),
			family: false,
		};
		await me.routines.edit(id, back, "en");
		await me.routines.pause(id, true);
		await me.send(change.conversation, { text: "change the schedule", files: [] }, "routine-change-paused", "en");
		const paused = await cardOf(agent, chat, "schedule_propose", change.call.id);
		assert.match(await approveRoutine(me, paused.conversation, paused.call.id), /but it is paused/);
		await idle(agent, chat);
		await me.routines.pause(id, false);

		// The same change again changes nothing, so it is no card; a card shown before the routine changed elsewhere
		// changes nothing either.
		await me.routines.edit(id, back, "en");
		await me.send(change.conversation, { text: "change the schedule", files: [] }, "routine-change-2", "en");
		const stale = await cardOf(agent, chat, "schedule_propose", paused.call.id);
		await me.routines.edit(
			id,
			{ title: "Renamed", prompt: "What time is it?", rule: ruleOf({ repeat: "daily", time: "09:30" }), family: false },
			"en",
		);
		const missed = await approveRoutine(me, stale.conversation, stale.call.id);
		assert.match(missed, /changed since their card was shown, so it was left as it is/);
		assert.equal((await itemOf(agent, id))?.routine.rule.time, "09:30", "left as it is");
		const page = await (await createApp(agent).fetch(new Request(`http://localhost/c/${chat}`))).text();
		assert.match(page, />Changed meanwhile, so left as it is: Back</, "and the page says so");
		await idle(agent, chat);

		await me.send(change.conversation, { text: "delete the schedule", files: [] }, "routine-delete", "en");
		const deletion = await cardOf(agent, chat, "schedule_delete");
		await approveRoutine(me, deletion.conversation, deletion.call.id);
		assert.equal(await itemOf(agent, id), undefined);
		await idle(agent, chat);
	} finally {
		await agent.close();
	}
});

test("a run that says its job is done pauses its own routine, with its reason, until someone resumes it", async () => {
	const clock = fakeClock(Date.parse("2027-01-18T05:00:00Z"));
	const agent = await openAgent(clock);
	try {
		const me = agent.as(OWNER);
		const id = await approvedRoutine(agent, "done, What time is it?");
		await me.routines.runNow(id);
		await until(async () => (await runsOf(agent, id))[0]?.state === "answered", "the run");
		const item = await itemOf(agent, id);
		assert.equal(item?.routine.paused, true);
		assert.equal(item?.routine.pausedBy?.reason, "Dev: done");
		assert.equal(item?.next, undefined);
		await me.routines.pause(id, false);
		const resumed = await itemOf(agent, id);
		assert.equal(resumed?.routine.pausedBy, undefined);
		assert.equal(resumed?.next, Date.parse("2027-01-18T06:30:00Z"));
	} finally {
		await agent.close();
	}
});

test("an archived routine runs no more and leaves Mamilou's index, until it is brought back as it was", async () => {
	const clock = fakeClock(Date.parse("2027-01-19T05:00:00Z"));
	const agent = await openAgent(clock);
	try {
		const me = agent.as(OWNER);
		const id = await approvedRoutine(agent, "archived, What time is it?");
		await me.routines.archive(id, true);
		assert.equal((await itemOf(agent, id))?.next, undefined);
		await assert.rejects(me.routines.runNow(id), RoutineError);
		clock.advance(Date.parse("2027-01-19T06:30:00Z"));
		await sleep(300);
		assert.equal((await runsOf(agent, id)).length, 0, "no run while archived");
		await me.routines.archive(id, false);
		assert.equal((await itemOf(agent, id))?.next, Date.parse("2027-01-20T06:30:00Z"));
		// Its next run is the first: a run the archived routine's clock had fired late would come before it.
		// Its new clock arms as it comes back, for the first time due after then: let it, before time moves on. Too short
		// a wait fails here, never passes wrongly. The Harness then wakes it on its next round: move time on ten minutes
		// at each look, from its due time, well within the hours after which a run would be skipped instead.
		await sleep(500);
		let step = 0;
		await until(async () => {
			clock.advance(Date.parse("2027-01-20T06:30:00Z") + Math.min(step++, 30) * 10 * 60_000);
			return (await runsOf(agent, id)).length > 0;
		}, "the run once brought back");
		assert.deepEqual(
			(await runsOf(agent, id)).map((run) => run.due),
			[Date.parse("2027-01-20T06:30:00Z")],
		);
	} finally {
		await agent.close();
	}
});

test("a change card strikes out what changes, a delete card is destructive, and a decision says what became of it", async () => {
	const change = await html(
		RoutineCard({
			call: proposeCall("p3"),
			proposal: {
				...proposal,
				action: "update",
				id: 1,
				version: 5,
				before: { title: proposal.title, prompt: "Old prompt", rule: ruleOf({ repeat: "daily", time: "09:00" }) },
				rule: ruleOf({ repeat: "daily", time: "09:00", from: "2026-11-15", until: "2026-12-13" }),
			},
			draw: { post: "/c/3/schedule", web: false },
			language: "en",
			timeZone: TZ,
		}),
	);
	assert.match(change, /Mamilou wants to change a scheduled task/);
	assert.match(change, /<dd>Morning summary<\/dd>/, "an unchanged value is shown once");
	assert.match(change, /<del>Every day at 09:00<\/del> Every day at 09:00, from Sun 15 Nov to Sun 13 Dec/);
	assert.match(change, /<del>Old prompt<\/del>/);
	assert.doesNotMatch(change, /name="family"/, "whose a routine is changes on the page");
	assert.match(change, /value="refuse">Leave as is</);
	assert.match(change, /value="approve">Change</);

	const deletion = await html(
		RoutineCard({
			call: proposeCall("p4"),
			proposal: { ...proposal, action: "delete", id: 1, version: 5, next: undefined },
			draw: { post: "/c/3/schedule", web: false },
			language: "fr",
			timeZone: TZ,
		}),
	);
	assert.match(deletion, /Mamilou veut supprimer une tâche programmée/);
	assert.match(
		deletion,
		/data-variant="destructive" data-size="sm" type="submit" name="decision" value="approve">Supprimer</,
	);

	const answer = { call: "p3", action: "update" as const, approved: true, title: "Morning summary", routine: 1 };
	assert.equal(routineDecisionLine(answer, "en"), "Changed: Morning summary");
	assert.equal(
		routineDecisionLine({ ...answer, missed: "stale" }, "en"),
		"Changed meanwhile, so left as it is: Morning summary",
	);
	assert.equal(
		routineDecisionLine({ ...answer, action: "delete", approved: false }, "fr"),
		"Pas supprimée : Morning summary",
	);
});

test("a row keeps its menu beside its name, under which it says it ended, or that its run paused it; archived ones fold", async () => {
	const base = { prompt: "x", setBy: OWNER, setAt: 0, changedBy: OWNER, changedAt: 0, owner: OWNER };
	const page = await html(
		RoutinesView({
			items: [
				{
					routine: {
						...base,
						id: 1,
						title: "Billetterie ASVEL – Paris Basketball (13 décembre)",
						rule: ruleOf({ repeat: "daily", time: "09:00", from: "2026-11-15", until: "2026-12-13" }),
						paused: true,
						pausedBy: { reason: "places en vente", at: Date.parse("2026-11-18T08:00:00Z") },
					},
					runs: [],
				},
				{
					routine: {
						...base,
						id: 2,
						title: "Impôts",
						rule: ruleOf({ repeat: "once", date: "2026-05-01", time: "08:00" }),
					},
					runs: [],
				},
				{
					routine: { ...base, id: 3, title: "Old", archived: true, rule: ruleOf({ repeat: "daily", time: "07:00" }) },
					runs: [],
				},
			],
			person: OWNER,
			names: () => "Me",
			projects: [],
			language: "fr",
			timeZone: TZ,
		}),
	);
	assert.match(
		page,
		/<header class="routine-head"><h3 class="routine-title">.*<span>Billetterie ASVEL – Paris Basketball \(13 décembre\)<\/span><\/h3><div class="dropdown-menu"[^>]*>/,
	);
	assert.match(
		page,
		/du dim\. 15 nov\.( 2026)? au dim\. 13 déc\.( 2026)? · mise en pause par son exécution du mer\. 18 nov\. : places en vente/,
	);
	assert.match(page, /<p class="routine-marks"><span class="badge" data-variant="secondary">Terminée<\/span><\/p>/);
	assert.match(page, /<summary>.*Archivées \(1\)/);
	assert.match(page, /hx-post="\/scheduled\/3\/unarchive"/);
	assert.doesNotMatch(page, /hx-post="\/scheduled\/3\/run"/, "an archived one does not run");
	assert.match(page, /hx-post="\/scheduled\/1\/archive"/);
});

test("schedule_open gives a routine whole: whose, when, why it is paused, its latest runs and its prompt last", () => {
	const routine = {
		id: 4,
		title: "Billetterie",
		prompt: "Ouvre https://example.org et dis si c'est en vente.",
		rule: ruleOf({ repeat: "daily", time: "09:00", from: "2026-11-15", until: "2026-12-13" }),
		owner: OWNER,
		paused: true,
		pausedBy: { reason: "places en vente", at: Date.parse("2026-11-18T08:00:00Z") },
		setBy: OWNER,
		setAt: 0,
		changedBy: OWNER,
		changedAt: 0,
	};
	const runs = [{ due: Date.parse("2026-11-18T08:00:00Z"), at: 0, state: "answered" as const, text: "En vente !" }];
	const text = routineText(routine, runs, "Sorties", Date.parse("2026-11-19T00:00:00Z"), TZ);
	assert.match(text, /^# "Billetterie" \(#4\)\nWhose: the person's own\./);
	assert.match(text, /Runs every day at 09:00, from Sunday 2026-11-15, until Sunday 2026-12-13 included\./);
	assert.match(text, /Paused by its run on Wednesday 2026-11-18 09:00: places en vente/);
	assert.match(text, /Its runs go in the project Sorties\./);
	assert.match(text, /- Wednesday 2026-11-18 09:00 answered: En vente !/);
	assert.ok(text.endsWith("Its prompt:\nOuvre https://example.org et dis si c'est en vente."));
});

/** Runs `change` in a commit of the app's, as the commit that removes a person would. */
async function inCommit<T>(agent: Agent, change: (tx: Tx) => Promise<T>): Promise<T> {
	return (await committer(agent)).commit(change, BACKGROUND_CONTEXT);
}

/** A conversation to commit through: any of OTHER's, who asked for a routine. */
async function committer(agent: Agent) {
	const any = (await agent.as(OTHER).list("en"))[0];
	const conversation = any === undefined ? undefined : await agent.as(OTHER).get(any.id);
	assert.ok(conversation);
	return conversation;
}

test("once a person left, their own task never runs again, a restart included, and the family's they last changed runs as the heir, who hears it failed", async () => {
	const path = join(process.env.DATA_DIR ?? "", "app.sqlite");
	const clock = fakeClock(Date.parse("2027-01-20T05:00:00Z"));
	let agent = await openAgent(clock);
	let own = 0;
	let staying = 0;
	/** How the run due at `due` of the routine of the one who stays went: the proof that time passed. */
	const stayedRun = async (due: number) =>
		(await agent.as(THIRD).routines.list())
			.find((item) => item.routine.id === staying)
			?.runs.find((run) => run.due === due)?.state;
	try {
		const me = agent.as(OWNER);
		const leaver = agent.as(OTHER);
		assert.ok(await me.push.add({ endpoint: `${ENDPOINT}heir`, ...KEYS }, "en", "https://mamilou.example"));
		assert.ok(await leaver.push.add({ endpoint: `${ENDPOINT}leaver`, ...KEYS }, "en", "https://mamilou.example"));
		own = await approvedRoutine(agent, "What time is it, for the one who leaves?", false, { person: OTHER });
		const family = await approvedRoutine(agent, "family, please fail once someone left", true, { person: OTHER });
		staying = await approvedRoutine(agent, "What time is it, for the one who stays?", false, { person: THIRD });
		await leaver.routines.mute(family, true);
		// A run of their own, so its line is there to erase.
		await leaver.routines.runNow(own);
		const ownRuns = async () => (await leaver.routines.list()).find((item) => item.routine.id === own)?.runs ?? [];
		await until(async () => (await ownRuns())[0]?.state === "answered", "the leaver's own run");

		assert.deepEqual(await inCommit(agent, (tx) => routinesOf(tx, OTHER)), { own: 1, family: 1 });
		const stayed = (await agent.as(THIRD).routines.list()).find((item) => item.routine.id === staying);
		const dropped = await inCommit(agent, (tx) => removeFromRoutines(tx, OTHER, OWNER));
		assert.deepEqual(
			dropped.clocks.map((clock) => clock.routine),
			[own],
		);
		assert.deepEqual(dropped.running, []);
		assert.deepEqual(await inCommit(agent, (tx) => routinesOf(tx, OTHER)), { own: 0, family: 0 });

		// Run again, it changes nothing: not even the count of what it erased.
		const after = await inCommit(agent, async (tx) => JSON.stringify(await tx.doc(Routines)));
		assert.deepEqual(await inCommit(agent, (tx) => removeFromRoutines(tx, OTHER, OWNER)), { clocks: [], running: [] });
		assert.equal(await inCommit(agent, async (tx) => JSON.stringify(await tx.doc(Routines))), after);

		assert.equal(await itemOf(agent, own), undefined, "their own is gone");
		const kept = (await itemOf(agent, family))?.routine;
		assert.deepEqual(
			{ setBy: kept?.setBy, changedBy: kept?.changedBy, muted: kept?.muted },
			{ setBy: OTHER, changedBy: OWNER, muted: [] },
			"their name stays on what they set up, and it acts as the heir",
		);
		assert.deepEqual(
			(await agent.as(THIRD).routines.list()).find((item) => item.routine.id === staying),
			stayed,
			"another person's is untouched",
		);

		pushed.length = 0;
		const due = Date.parse("2027-01-20T06:30:00Z");
		clock.advance(due);
		const familyRun = async () => (await runsOf(agent, family)).find((run) => run.due === due);
		await until(async () => (await familyRun())?.state === "failed", "the family's failed run");
		const ran = (await familyRun())?.conversation;
		assert.equal((await me.list("en")).find((chat) => chat.id === ran)?.owner.email, OWNER, "it ran as the heir");
		await until(() => pushed.some((push) => push.tag === `c${ran}`), "the failure's notification");
		// Told on each device of the heir's, the ones earlier tests added included, and on none of the leaver's.
		const told = pushed.filter((push) => push.tag === `c${ran}`).map((push) => push.device);
		assert.ok(told.includes("heir") && !told.includes("leaver"), `told on ${told.join(", ")}`);
		// The one who stays had theirs run at that time: the leaver's would have by now.
		await until(async () => (await stayedRun(due)) === "answered", "the run of the one who stays");
		assert.ok(
			!(await leaver.list("en")).some((chat) => chat.mine && chat.lastMessageAt >= due),
			"nothing ran as the leaver",
		);
	} finally {
		await agent.close();
	}
	// No stored revision keeps their prompt, and their runs' document holds one whole value, with no line.
	const revisions = storedRevisions(path, ["routines.definitions", "routines.latest-runs"]);
	assert.ok(!revisions.some((revision) => revision.content.includes("for the one who leaves")));
	assert.deepEqual(
		revisions
			.filter((revision) => revision.kind === "routines.latest-runs" && revision.key === String(own))
			.map((revision) => [revision.revision, revision.content]),
		[["base", '{"runs":[],"erasures":1}']],
	);

	// A start arms a clock for every running routine in the document: theirs is not in it.
	agent = await openAgent(clock);
	try {
		const due = Date.parse("2027-01-21T06:30:00Z");
		clock.advance(due);
		await until(async () => (await stayedRun(due)) === "answered", "the run of the one who stays");
		assert.equal(await itemOf(agent, own), undefined);
	} finally {
		await agent.close();
	}
	assert.equal(runTasks(path).filter((task) => task.input.routine === own).length, 1, "only the run they asked for");
});

test("a run of a task deleted before its message went sends nothing, as when its person left just as it opened", async () => {
	const path = join(process.env.DATA_DIR ?? "", "app.sqlite");
	const clock = fakeClock(Date.parse("2027-01-22T05:00:00Z"));
	const agent = await openAgent(clock);
	try {
		const leaver = agent.as(OTHER);
		const own = await approvedRoutine(agent, "What time is it, for the run that never starts?", false, {
			person: OTHER,
		});
		const through = await committer(agent);
		// The removal is the very next commit after the one that opens the run: the run's task has sent nothing yet.
		const [, dropped] = await Promise.all([
			leaver.routines.runNow(own),
			through.commit((tx) => removeFromRoutines(tx, OTHER, OWNER), BACKGROUND_CONTEXT),
		]);
		assert.equal(dropped.running.length, 1, "the run under way is named, for the removal to abort");
		const [running] = dropped.running;
		const conversation = await leaver.get(running as ConversationId);
		assert.ok(conversation);
		// What the removal does next: nothing to stop yet, since nothing was sent.
		await conversation.abort(BACKGROUND_CONTEXT);
		const task = () => runTasks(path).find((candidate) => candidate.input.routine === own);
		await until(() => task()?.status === "terminal", "the run's task ended");
		const entries = (await conversation.entries({}, 50, undefined, BACKGROUND_CONTEXT)).items;
		assert.ok(!entries.some((entry) => entry.kind === ROUTINE_MESSAGE), "its message was never sent");
		assert.ok(!entries.some((entry) => (entry.model ?? []).length > 0), "and the model never asked");
	} finally {
		await agent.close();
	}
});

test("the clocks of the routines a removal dropped are stopped, and stopping them again fails nothing", async () => {
	const never = async (): Promise<never> => {
		throw new Error("no run opens in this test");
	};
	const now = () => Date.parse("2027-01-23T05:00:00Z");
	const jobs = jobClocks({ jobs: [], claim: async () => {} });
	const needs = { timeZone: TZ, now, home: jobs.home };
	const Clock = routineClocks(needs, () => ({ conversationFor: never, run: never, settle: never, notify: never }));
	const registry = createRegistry();
	registry.install(jobs.extension);
	registry.install(defineExtension({ name: "routines", tasks: Clock.tasks }));
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels(FAUX_MODELS).models, registry, now },
		BACKGROUND_CONTEXT,
	);
	try {
		await startClocks(harness, jobs, Clock);
		harness.resume();
		// Only the Harness and the clocks are used: nothing runs.
		const routines = routineChanges({ harness, clock: Clock }, needs as never);
		const fields = { title: "Morning", prompt: "What time is it?", rule: ruleOf({ repeat: "daily", time: "07:30" }) };
		await harness.commit(async (tx) => {
			const doc = await tx.doc(Routines);
			for (const person of [OTHER, THIRD]) {
				await Clock.arm(tx, addRoutine(doc, { ...fields, family: false }, person, now()));
			}
		}, BACKGROUND_CONTEXT);
		const statusOf = async (clock: number | undefined) =>
			(await harness.getTask(clock as TaskId, BACKGROUND_CONTEXT))?.state.status;
		const staying = (await harness.snapshot(Routines, BACKGROUND_CONTEXT))?.routines[1]?.clock;
		await until(async () => (await statusOf(staying)) === "sleeping", "the clocks asleep");

		const dropped = await harness.commit((tx) => removeFromRoutines(tx, OTHER, OWNER), BACKGROUND_CONTEXT);
		assert.equal(dropped.clocks.length, 1);
		await routines.stopClocks(dropped.clocks);
		await until(async () => (await statusOf(dropped.clocks[0]?.clock)) === "terminal", "the dropped one's clock ended");
		assert.equal(await statusOf(staying), "sleeping", "another person's clock sleeps on");
		await routines.stopClocks(dropped.clocks);
	} finally {
		await harness.close(BACKGROUND_CONTEXT);
	}
});
