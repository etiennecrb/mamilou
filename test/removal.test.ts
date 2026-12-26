// Removing a person who left the family, as the administrator does it (`removal.ts`): what the dialog reads first; one
// commit, after which nothing of theirs shows, is listed or starts again, while everyone else keeps everything; what
// was under way for them stopped, never as the administrator; what it made meanwhile taken out by the passes after it,
// a restart included; the removals refused; and the same address, back later, as a new person. The faux model, the faux
// Cliquet and the faux authorization server stand in for the network, and FAMILY names one person.
import "./instance.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fauxAssistantMessage, fauxText, fauxThinking } from "@earendil-works/pi-ai/providers/faux";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { type ConversationId, Harness, LiveDoc, type Tx } from "@earendil-works/pi-durable";
import type { McpFetch } from "@earendil-works/pi-mcp";
import type { Voices } from "../src/shared/voice.ts";
import { lastAnswer } from "./answers.ts";
import { fakeClock } from "./fake-clock.ts";
import { ENDPOINT, KEYS, pushService } from "./push-service.ts";
import { runTasks, storedRevisions } from "./revisions.ts";
import { approveRoutine } from "./routine-card.ts";

/** The administrator, and Léo, whom FAMILY lets in: both stay. Each other person of these tests is made up in one. */
const OWNER = "me@localhost";
const LEO = "leo@localhost";
const APP = "http://127.0.0.1:8765";

process.env.TZ = "Europe/Paris";
process.env.CONNECTOR_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.APP_URL = APP;
process.env.OWNER_EMAIL = OWNER;
process.env.SIGN_IN = "header";
process.env.IDENTITY_HEADER = "Remote-Email";
process.env.TRUSTED_PROXIES = "127.0.0.1";
process.env.FAMILY = LEO;
/** What the devices are told, in the network's place. */
const push = pushService();
after(() => push.restore());

const { context, openAgent } = await import("../src/agent/agent.ts");
const { AppsDoc, objectOf } = await import("../src/extensions/cliquet-apps/apps-model.ts");
const { FAMILY_ACCOUNT } = await import("../src/extensions/cliquet-apps/cliquet-login.ts");
const { costlyModels } = await import("./costly-model.ts");
const { cliquetEmbed } = await import("../src/extensions/cliquet-apps/cliquet.ts");
const { Modes } = await import("../src/extensions/approvals/modes.ts");
const { CliquetTokens } = await import("../src/extensions/cliquet-apps/tokens-kept.ts");
const { CliquetPeople } = await import("../src/extensions/cliquet-apps/cliquet-people.ts");
const { Connections, SignInsDoc } = await import("../src/extensions/connectors/connector-model.ts");
const { devCliquet, fauxApps } = await import("../src/agent/dev-apps.ts");
const { DEV_SIGN_IN_ADDRESS, devSignInFetch } = await import("../src/agent/dev-mcp.ts");
const { Notes } = await import("../src/extensions/notes/notes.ts");
const { People } = await import("../src/extensions/people/people.ts");
const { Push } = await import("../src/extensions/notifications/push.ts");
const { RECAP, RECAP_PROMPT } = await import("../src/extensions/conversations/recap.ts");
const { RemovalRefused } = await import("../src/agent/removal.ts");
const { Removals } = await import("../src/extensions/people/removals.ts");
const { ROUTINE_MESSAGE, Routines } = await import("../src/extensions/routines/routines.ts");
const { forEachThread, Thread } = await import("../src/extensions/conversations/threads.ts");
const { UsageLimits } = await import("../src/extensions/usage/usage-limits.ts");
const { UsageMonth } = await import("../src/extensions/usage/usage-model.ts");
const { TRANSCRIPTION_TIMEOUT_MS } = await import("../src/shared/voice.ts");

const DATABASE = join(process.env.DATA_DIR ?? "", "app.sqlite");
/** The first bytes of a PNG, which is all that says a file is one. */
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

type Agent = Awaited<ReturnType<typeof openAgent>>;
type Me = ReturnType<Agent["as"]>;

type Clock = ReturnType<typeof fakeClock>;

/** The tokens the authorization server was asked to revoke. */
const revoked: string[] = [];
/** The faux authorization server, which also revokes a token, as its metadata says. */
const signInServer: McpFetch = async (input, init) => {
	const url = new URL(String(input));
	if (url.pathname === "/revoke") {
		revoked.push(new URLSearchParams(String(init?.body)).get("token") ?? "");
		return new Response(null, { status: 200 });
	}
	const response = await devSignInFetch(APP)(input, init);
	return url.pathname.startsWith("/.well-known/oauth-authorization-server")
		? Response.json({ ...(await response.json()), revocation_endpoint: "https://faux.invalid/revoke" })
		: response;
};

/** Whether the deployment's Cliquet cannot be asked about its accounts now. */
let cliquetDown = false;
/** The priced model of these tests, whose agents are open one at a time. */
const model = costlyModels();
/** The agent on `clock`, on the priced model, with the faux Cliquet as the deployment's own unless `apps` is false. */
function open(clock: Clock, { apps = true, voices }: { apps?: boolean; voices?: Voices } = {}): Promise<Agent> {
	const faux = devCliquet();
	const reach: typeof fetch = async (input, init) => {
		if (cliquetDown) {
			throw new TypeError("fetch failed");
		}
		return fauxApps.fetch(input, init);
	};
	return openAgent(clock, model, voices, apps ? { ...faux, fetch: reach } : undefined, signInServer);
}

/** Wait until `check` holds, at most 10 s. */
async function until(check: () => Promise<boolean> | boolean, what: string) {
	const deadline = Date.now() + 10_000;
	while (!(await check())) {
		assert.ok(Date.now() < deadline, `${what} within 10 s`);
		await sleep(25);
	}
}

/** What `read` reads in a commit of a conversation the administrator has, copied out of it. */
async function inCommit<T>(agent: Agent, read: (tx: Tx) => Promise<T>): Promise<T> {
	const me = agent.as(OWNER);
	const any = (await me.list("en"))[0];
	const conversation = any === undefined ? undefined : await me.get(any.id);
	assert.ok(conversation, "the administrator has a conversation");
	return conversation.commit(async (tx) => JSON.parse(JSON.stringify((await read(tx)) ?? null)) as T, context);
}

/** `person`'s new chat with `text`, answered: its id. */
async function chat(agent: Agent, person: string, text: string, project?: number): Promise<ConversationId> {
	const me = agent.as(person);
	const id = await me.start({ text, files: [] }, `removal-${crypto.randomUUID()}`, "en", { project });
	await (await me.get(id))?.waitForIdle(context);
	return id;
}

/** Send `text` in conversation `id` as `person`, without waiting for its answer. */
async function send(agent: Agent, person: string, id: ConversationId, text: string) {
	const conversation = await agent.as(person).get(id);
	assert.ok(conversation, `${person} reads conversation ${id}`);
	await agent.as(person).send(conversation, { text, files: [] }, `removal-${crypto.randomUUID()}`, "en");
	return conversation;
}

/** Conversation `id` as `person`'s list has it. */
const listed = async (agent: Agent, person: string, id: ConversationId) =>
	(await agent.as(person).list("en")).find((row) => row.id === id);

/** Asks the dev model for a routine of `prompt` and approves its card as `person`, for the family or not: its id. */
async function approvedRoutine(agent: Agent, person: string, prompt: string, family: boolean): Promise<number> {
	const me = agent.as(person);
	const id = await me.start({ text: `schedule: ${prompt}`, files: [] }, `routine-${prompt}`, "en");
	await until(async () => (await listed(agent, person, id))?.waiting === true, "the card");
	const conversation = await me.get(id);
	assert.ok(conversation);
	const call = (await conversation.entries({}, 50, undefined, context)).items
		.flatMap((entry) => entry.model ?? [])
		.flatMap((message) => (message.role === "assistant" ? message.content : []))
		.find((part) => part.type === "toolCall" && part.name === "schedule_propose");
	assert.ok(call?.type === "toolCall");
	await approveRoutine(me, conversation, call.id, family === undefined ? {} : { family });
	await conversation.waitForIdle(context);
	const made = (await me.routines.list()).find((item) => item.routine.prompt === prompt);
	assert.ok(made, "the routine is written");
	return made.routine.id;
}

/** Routine `id` as `person` lists it. */
const routineOf = async (me: Me, id: number) => (await me.routines.list()).find((item) => item.routine.id === id);

/**
 * Delete routine `id`, the administrator's since its person was removed: the agent a later test opens on the same
 * data, weeks on, would run the latest time it missed.
 */
const endRoutine = (agent: Agent, id: number) => agent.as(OWNER).routines.remove(id);

/** What the administrator does to remove someone. */
function removalBy(agent: Agent) {
	const { removal } = agent.as(OWNER);
	assert.ok(removal);
	return removal;
}

/** Whether no request to the model is under way or about to be, as a title is once a run ends. */
async function modelIdle(): Promise<boolean> {
	for (let quiet = 0; quiet < 4; quiet += 1) {
		if (model.asking() > 0) {
			return false;
		}
		await sleep(25);
	}
	return true;
}

/**
 * What `work` gives, moving `clock` by `ms` at a time meanwhile, past what it waits for. The clock waits with a request
 * to the model, which in the app ends sooner than what the removal waits for.
 */
async function moving<T>(clock: Clock, ms: number, work: Promise<T>): Promise<T> {
	let done = false;
	const settled = work.finally(() => {
		done = true;
	});
	const deadline = Date.now() + 20_000;
	while (!done) {
		assert.ok(Date.now() < deadline, "it settles within 20 s");
		if (await modelIdle()) {
			clock.advance(clock.now() + ms);
		} else {
			await sleep(25);
		}
	}
	return settled;
}

/** Waits until no removal goes on in the background, moving `clock` past what each waits for. */
async function over(agent: Agent, clock: Clock) {
	await moving(clock, 30_000, agent.removalsOver());
	assert.deepEqual(await pending(agent), []);
}

/** The addresses whose removal is not over. */
const pending = (agent: Agent) => inCommit(agent, async (tx) => Object.keys((await tx.doc(Removals)).people));

/** Moves `clock` past what each removal waits for until that of `person`, which something else starts, is over. */
async function overFor(agent: Agent, clock: Clock, person: string) {
	await until(async () => {
		if (await modelIdle()) {
			clock.advance(clock.now() + 30_000);
		}
		return !(await pending(agent)).includes(person);
	}, `the end of the removal of ${person}`);
}

/** The agent on `clock`, and `failing`, which makes each commit that would end the removal of `person` throw. */
async function openFailing(clock: Clock) {
	const opening = mock.method(Harness, "open");
	const agent = await open(clock);
	const harness = await opening.mock.calls[0]?.result;
	opening.mock.restore();
	assert.ok(harness);
	const commit = harness.commit.bind(harness);
	const failing = (person: string, times = Number.POSITIVE_INFINITY) => {
		const state = { failures: 0, stop: () => method.mock.restore() };
		const method = mock.method(harness, "commit", ((change, within) =>
			commit(async (tx) => {
				const result = await change(tx);
				if (state.failures < times && (await tx.doc(Removals)).people[person] === undefined) {
					state.failures += 1;
					throw new Error("the disk is full");
				}
				return result;
			}, within)) as typeof harness.commit);
		return state;
	};
	return { agent, failing };
}

/** Who called tool `tool` of the apps service so far, by login. */
const callersOf = (tool: string) => fauxApps.callers.filter((call) => call.tool === tool).map((call) => call.login);

/** Person `email`'s login in Cliquet, their account made now if it was not. */
async function loginOf(agent: Agent, email: string): Promise<string> {
	const me = agent.as(email);
	await me.apps.reached();
	const login = Object.entries(await me.apps.logins()).find(([, address]) => address === email)?.[0];
	assert.ok(login, `${email} has a login`);
	return login;
}

/** The accounts of the faux Cliquet, asked past the switch. */
const embed = cliquetEmbed({ url: devCliquet().url, token: fauxApps.embedToken, fetch: fauxApps.fetch });

test("who removes a person, and who is not removed: each refusal says why and changes nothing", async () => {
	const clock = fakeClock(Date.parse("2030-01-08T10:00:00Z"));
	let agent = await open(clock);
	try {
		await chat(agent, OWNER, "hello");
		await chat(agent, LEO, "hello from Léo");
		assert.equal(agent.as(LEO).removal, undefined, "only the administrator has it");
		const removal = removalBy(agent);
		assert.deepEqual(
			(await removal.people()).map((person) => person.email),
			[LEO],
			"whom FAMILY lets in is listed, and the administrator is not",
		);
		/** All that a removal changes first, as stored. */
		const stored = () =>
			inCommit(agent, async (tx) => {
				const threads: unknown[] = [];
				await forEachThread(tx, (thread) => {
					threads.push(thread);
				});
				const month = await tx.doc(UsageMonth, "2030-01", null);
				return JSON.stringify([threads, await tx.doc(People), await tx.doc(CliquetPeople), await tx.doc(Notes), month]);
			});
		await agent.usageRecorded();
		const before = await stored();
		for (const [email, reason] of [
			[OWNER, "owner"],
			[FAMILY_ACCOUNT.email, "appsAccount"],
			[LEO, "family"],
			["loe@localhost", "unknown"],
		] as const) {
			await assert.rejects(
				removal.remove(email),
				(error) => error instanceof RemovalRefused && error.reason === reason,
				email,
			);
			assert.deepEqual(await removal.of(email), { refused: reason });
		}
		assert.equal(await stored(), before);
		assert.deepEqual(await pending(agent), []);

		// A removal a stopped process left, of someone let in again since, or who is the administrator now, is dropped.
		await inCommit(agent, async (tx) => {
			(await tx.doc(Removals)).people = { [LEO]: { at: 1 }, [OWNER]: { at: 1 } };
		});
		const lists = async () =>
			[await agent.as(LEO).list("en"), await agent.as(OWNER).list("en")].map((rows) => rows.length);
		const had = await lists();
		await agent.close();
		agent = await open(clock);
		await agent.removalsOver();
		assert.deepEqual(await pending(agent), []);
		assert.deepEqual(await lists(), had);
	} finally {
		await agent.close();
	}
});

test("a person who left loses everything of theirs at once, the administrator has what they shared, and nobody else loses a thing, a restart included", async () => {
	const ZOE = "zoe@localhost";
	fauxApps.reset();
	// A month they spent in, before.
	let agent = await open(fakeClock(Date.parse("2030-01-15T10:00:00Z")));
	await chat(agent, ZOE, "hello from January");
	await agent.usageRecorded();
	await agent.close();

	const clock = fakeClock(Date.parse("2030-02-12T10:00:00Z"));
	agent = await open(clock);
	const me = agent.as(OWNER);
	const zoe = agent.as(ZOE);
	const leo = agent.as(LEO);
	await zoe.setName("Zoé");
	assert.ok(await zoe.setPicture([PNG]));
	const secret = await chat(agent, ZOE, "a private word");
	const project = await zoe.projects.create("Moving out", "Boxes and vans.");
	const boxes = await chat(agent, ZOE, "how many boxes?", project);
	const shared = await chat(agent, ZOE, "what shall we cook?");
	await zoe.share(shared, true);
	await (await send(agent, LEO, shared, "something with fish")).waitForIdle(context);
	const mine = (await zoe.notes.edit({ note: "Diary", create: true, summary: "Days", append: "- a secret line" })).note
		.id;
	const given = (await zoe.notes.edit({ note: "Recipes", create: true, summary: "Dishes", append: "- fish soup" })).note
		.id;
	await zoe.notes.share(given);
	const own = await approvedRoutine(agent, ZOE, "What time is it, for Zoé?", false);
	const family = await approvedRoutine(agent, ZOE, "What time is it, for the family?", true);
	// The connector each person signs in to, which Léo uses too.
	assert.ok(me.catalog);
	const review = await me.catalog.propose(OWNER, {
		label: "Dictionary",
		sentence: "Words.",
		address: DEV_SIGN_IN_ADDRESS,
		signIn: true,
	});
	const signedIn = async (who: Me, address: URL) =>
		who.connectors.signedIn({ state: address.searchParams.get("state") ?? "", code: "faux-code" });
	await signedIn(me, await me.catalog.signInFor(review));
	const dictionary = await me.catalog.confirm(OWNER, review, { modes: {}, sentence: "yours" });
	await signedIn(zoe, await zoe.connectors.connect(dictionary));
	await signedIn(leo, await leo.connectors.connect(dictionary));
	const login = await loginOf(agent, ZOE);
	await chat(agent, ZOE, "build the diary app");
	await chat(agent, ZOE, "build the recipes app");
	await chat(agent, ZOE, "add fish soup to the recipes app");
	await zoe.apps.share(`${login}/recipes`);
	assert.ok((await leo.apps.kept()).family.some((row) => row.app === `${login}/recipes`));
	assert.ok(await zoe.push.add({ endpoint: `${ENDPOINT}zoe`, ...KEYS }, "fr", "https://mamilou.example"));
	assert.ok(await leo.push.add({ endpoint: `${ENDPOINT}leo`, ...KEYS }, "fr", "https://mamilou.example"));
	assert.ok(me.usage);
	await me.usage.setLimits({ personCaps: { [ZOE]: 50, [LEO]: 60 } });
	await until(modelIdle, "every title");
	await agent.usageRecorded();
	const totals = [(await me.usage.report("2030-01")).total, (await me.usage.report()).total];
	const leos = await leo.list("en");
	const months = { zoe: await zoe.spend(), leo: await leo.spend() };
	assert.ok(months.zoe > 0);
	revoked.length = 0;

	const removal = removalBy(agent);
	const zoesChats = (await zoe.list("en")).filter((row) => row.mine);
	assert.deepEqual(await removal.of(ZOE), {
		name: "Zoé",
		conversations: { private: zoesChats.filter((row) => !row.shared).length, shared: 1 },
		notes: 1,
		projects: 1,
		routines: { own: 1, family: 1 },
		apps: { own: 1, shared: [`${login}/recipes`] },
	});
	assert.ok((await removal.people()).some((person) => person.email === ZOE && person.name === "Zoé"));
	assert.deepEqual(await removal.remove(ZOE), { stopping: false, appsPending: false }, "Cliquet answered at once");
	assert.equal(await embed.getPerson(login), undefined, "her account is deleted by then, with her private app");
	assert.ok(!(await removal.people()).some((person) => person.email === ZOE), "not while her removal goes on");

	/** What holds as soon as the request is answered, and from then on; `over`, once the rest is done too. */
	const removed = async ({ over }: { over: boolean }) => {
		const now = await inCommit(agent, async (tx) => ({
			people: await tx.doc(People),
			notes: (await tx.doc(Notes)).notes.map((note) => note.id),
			routines: (await tx.doc(Routines)).routines.map((routine) => [routine.id, routine.changedBy]),
			signIns: await tx.doc(SignInsDoc),
			tokens: await tx.doc(CliquetTokens),
			modes: await tx.doc(Modes),
			connections: await tx.doc(Connections),
			devices: (await tx.doc(Push)).devices.map((device) => device.person),
			caps: (await tx.doc(UsageLimits)).personCaps,
			spent: [
				...Object.keys((await tx.doc(UsageMonth, "2030-01", null)).people),
				...Object.keys((await tx.doc(UsageMonth, "2030-02", null)).people),
			],
			apps: await tx.doc(AppsDoc),
			accounts: (await tx.doc(CliquetPeople)).people,
			sharedBy: (await tx.doc(Thread, shared)).owner,
		}));
		assert.equal(now.people.names[ZOE], undefined);
		assert.equal(now.people.pictures?.[ZOE], undefined);
		assert.ok(now.notes.includes(given) && !now.notes.includes(mine) && !now.notes.includes(project));
		assert.ok(now.routines.some(([id, by]) => id === family && by === OWNER));
		assert.ok(!now.routines.some(([id]) => id === own));
		assert.equal(now.signIns.people[ZOE], undefined);
		assert.ok(!Object.values(now.signIns.pending).some((under) => under.person === ZOE));
		assert.equal(now.tokens.logins[login], undefined);
		assert.deepEqual([now.connections.people[ZOE], now.modes.people[ZOE]], [undefined, undefined]);
		assert.ok(now.devices.includes(LEO) && !now.devices.includes(ZOE));
		assert.deepEqual(now.caps, { [LEO]: 60 });
		assert.ok(now.spent.includes(LEO));
		assert.deepEqual([now.apps.people[ZOE], now.accounts[ZOE]], [undefined, undefined]);
		assert.deepEqual(
			now.apps.family.map((row) => row.app),
			["family/shopping", "family/recipes"],
			"the family has the app she shared, as its own",
		);
		assert.equal(now.sharedBy, OWNER);
		assert.equal(await agent.as(ZOE).get(secret), undefined);
		assert.equal(await agent.as(ZOE).get(boxes), undefined);
		// A title asked for before may be charged to her until then.
		if (over) {
			assert.ok(!now.spent.includes(ZOE));
			assert.ok(!(await agent.as(OWNER).usage?.people())?.some((person) => person.email === ZOE));
			assert.ok(!(await removalBy(agent).people()).some((person) => person.email === ZOE));
		}
	};
	/** What everyone else had, which they still have. */
	const kept = async () => {
		assert.deepEqual(
			(await agent.as(LEO).list("en")).map((row) => [row.id, row.shared ? row.owner.name : LEO]),
			leos.map((row) => [row.id, row.shared ? "Me" : LEO]),
			"Léo's list is what it was, with what she shared the administrator's",
		);
		assert.equal(await agent.as(LEO).spend(), months.leo);
		const usage = agent.as(OWNER).usage;
		assert.deepEqual([(await usage?.report("2030-01"))?.total, (await usage?.report())?.total], totals);
		const settings = await agent.as(LEO).connectors.settings();
		assert.ok(settings.find(({ connector }) => connector.id === dictionary)?.personal?.connected);
		const texts = JSON.stringify(
			(await (await agent.as(LEO).get(shared))?.entries({}, 100, undefined, context))?.items ?? [],
		);
		assert.match(texts, /what shall we cook/);
		assert.match(texts, /something with fish/);
		// The app she had shared, opened from a conversation that names it as it was, and a tap on that screen.
		const old = { app: `${login}/recipes`, shared: true } as const;
		const { apps } = agent.as(LEO);
		const screen = await apps.screen(old);
		assert.ok("renderer" in screen, JSON.stringify(screen));
		assert.equal(objectOf(screen.result.structuredContent)?.app, "recipes");
		const tick = { kind: "action", name: "tick_item", arguments: { item: "fish soup" } };
		for (const app of [`${login}/recipes`, "family/recipes"]) {
			assert.notEqual((await apps.click(old, "screen_call", { app, ...tick })).isError, true);
		}
		assert.equal(await apps.holds(old, "member"), true);
		assert.ok("renderer" in (await apps.screen({ app: `${login}/recipes` })), "from the Apps page's address too");
	};
	await removed({ over: false });
	push.pushed.length = 0;
	await over(agent, clock);
	await removed({ over: true });
	await kept();
	assert.deepEqual(revoked, ["faux-refresh"], "her sign-in alone is revoked");
	assert.ok(await embed.getPerson(await loginOf(agent, LEO)));
	await assert.rejects(removal.remove(ZOE), (error) => error instanceof RemovalRefused && error.reason === "unknown");
	await agent.close();

	// The next day, on the same data: the start erased what was deleted, and only the family's routine runs.
	const later = fakeClock(Date.parse("2030-02-13T05:00:00Z"));
	agent = await open(later);
	try {
		later.advance(Date.parse("2030-02-13T06:30:01Z"));
		const ran = async () => (await routineOf(agent.as(LEO), family))?.runs[0];
		await until(async () => (await ran())?.state === "answered", "the family's run");
		const conversation = (await ran())?.conversation;
		assert.ok(conversation);
		assert.equal((await listed(agent, OWNER, conversation))?.owner.email, OWNER, "it ran as the administrator");
		await until(() => push.pushed.some((sent) => sent.device === "leo"), "Léo hears of it");
		assert.ok(!push.pushed.some((sent) => sent.device === "zoe"));
		assert.equal(runTasks(DATABASE).filter((task) => task.input.routine === own).length, 0, "hers never did");
		await until(modelIdle, "the run's recap");
		await agent.usageRecorded();
		totals[1] = (await agent.as(OWNER).usage?.report())?.total ?? 0;
		leos.unshift(...(await agent.as(LEO).list("en")).filter((row) => row.id === conversation));
		await removed({ over: true });
		await kept();
		assert.deepEqual(
			await inCommit(agent, async (tx) => [
				(await tx.conversation(secret)) === undefined,
				(await tx.conversation(boxes)) === undefined,
			]),
			[true, true],
			"erased",
		);
		const texts = storedRevisions(DATABASE, [
			"notes.notebook",
			"notes.versions",
			"routines.definitions",
			"routines.latest-runs",
		]);
		assert.ok(!texts.some((revision) => /a secret line|for Zoé/.test(revision.content)));
		const usage = storedRevisions(DATABASE, ["usage.month", "usage.day"]);
		assert.ok(usage.some((revision) => revision.content.includes(LEO)));
		assert.ok(!usage.some((revision) => revision.content.includes(ZOE)), "no month or day names her");

		// Back with the same address, she is new: her old name shows on what she shared until she gives another.
		const back = agent.as(ZOE);
		assert.deepEqual(
			(await back.list("en")).filter((row) => row.mine),
			[],
		);
		assert.ok((await back.notes.read()).notes.every((note) => note.owner === undefined));
		const names = () => inCommit(agent, (tx) => tx.doc(People));
		assert.deepEqual([(await names()).names[ZOE], (await names()).left?.[ZOE]], [undefined, "Zoé"]);
		assert.notEqual(await loginOf(agent, ZOE), login, "with another account in Cliquet");
		await back.setName("Zoé B.");
		const fresh = await chat(agent, ZOE, "hello again");
		assert.deepEqual([(await names()).names[ZOE], (await names()).left?.[ZOE]], ["Zoé B.", undefined]);
		assert.equal((await listed(agent, ZOE, fresh))?.mine, true);
	} finally {
		await agent.close();
	}
	// Nothing of the removal is left to take what she has since.
	agent = await open(fakeClock(Date.parse("2030-02-14T10:00:00Z")));
	try {
		await agent.removalsOver();
		assert.equal((await agent.as(ZOE).list("en")).filter((row) => row.mine).length, 1);
	} finally {
		await agent.close();
	}
});

test("a run under way in their private conversation stops, never as the administrator, and what is made as them meanwhile goes too", async () => {
	const MIA = "mia@localhost";
	fauxApps.reset();
	const clock = fakeClock(Date.parse("2030-03-12T10:00:00Z"));
	const agent = await open(clock);
	const release = fauxApps.hold("execute");
	try {
		await chat(agent, OWNER, "hello");
		const mia = agent.as(MIA);
		await mia.setName("Mia");
		const login = await loginOf(agent, MIA);
		const id = await mia.start({ text: "add pears to the shopping app", files: [] }, "mia-pears", "en");
		await until(() => callersOf("execute").length === 1, "the call under way");

		// The call ignores the abort, as a slow server's does: the request answers all the same.
		assert.equal((await moving(clock, 5_000, removalBy(agent).remove(MIA))).stopping, true);
		assert.equal(await mia.get(id), undefined);
		// Her page is still open: what it makes now is a removed person's, as what the run made would be.
		const note = (await mia.notes.edit({ note: "Late", create: true, summary: "Late", append: "- too late" })).note.id;
		const late = await mia.start({ text: "one more word", files: [] }, "mia-late", "en");
		await mia.setName("Mia again");
		assert.ok(await mia.push.add({ endpoint: `${ENDPOINT}mia`, ...KEYS }, "en", "https://mamilou.example"));
		release();
		await over(agent, clock);
		assert.deepEqual(callersOf("execute"), [login], "the call was hers, and none came after");
		assert.equal(await mia.get(late), undefined);
		const left = await inCommit(agent, async (tx) => ({
			notes: (await tx.doc(Notes)).notes.map((kept) => kept.id),
			people: (await tx.doc(UsageMonth, "2030-03", null)).people,
			accounts: await tx.doc(CliquetPeople),
			names: (await tx.doc(People)).names,
			devices: (await tx.doc(Push)).devices.map((device) => device.person),
		}));
		assert.equal(left.names[MIA], undefined);
		assert.ok(!left.devices.includes(MIA));
		assert.ok(!left.notes.includes(note));
		assert.deepEqual(Object.keys(left.people), [OWNER], "what it cost is under no name");
		assert.deepEqual([left.accounts.people[MIA], left.accounts.deleting], [undefined, undefined]);
	} finally {
		release();
		await agent.close();
	}
});

test("a routine's run in a conversation they own acts as them until it is over, and only then is the conversation the administrator's", async () => {
	const NINA = "nina@localhost";
	fauxApps.reset();
	const clock = fakeClock(Date.parse("2030-04-09T10:00:00Z"));
	const agent = await open(clock);
	const release = fauxApps.hold("execute");
	try {
		const nina = agent.as(NINA);
		await chat(agent, OWNER, "hello");
		await nina.setName("Nina");
		const login = await loginOf(agent, NINA);
		const family = await approvedRoutine(agent, NINA, "add pears to the shopping app", true);
		await nina.routines.runNow(family);
		await until(() => callersOf("execute").length === 1, "the run's call");
		const run = (await routineOf(nina, family))?.runs[0]?.conversation;
		assert.ok(run);
		assert.equal((await listed(agent, OWNER, run))?.owner.email, NINA);
		const asked = removalBy(agent).remove(NINA);
		await until(async () => (await pending(agent)).includes(NINA), "the removal's commit");
		assert.equal((await routineOf(agent.as(OWNER), family))?.routine.changedBy, OWNER);
		// Its tools ask whose turn it is at each call, and it is the conversation's owner's.
		const held = await listed(agent, OWNER, run);
		assert.deepEqual([held?.owner.email, held?.running], [NINA, true]);
		release();
		await asked;
		await over(agent, clock);
		assert.equal((await listed(agent, OWNER, run))?.owner.email, OWNER);
		assert.deepEqual(callersOf("execute"), [login], "nothing was called as the administrator");
		await endRoutine(agent, family);
	} finally {
		release();
		await agent.close();
	}
});

test("a routine's message waiting in a conversation they own goes, the run it waits behind goes on, and the conversation is then the administrator's", async () => {
	const PIA = "pia@localhost";
	fauxApps.reset();
	const clock = fakeClock(Date.parse("2030-05-14T10:00:00Z"));
	const agent = await open(clock);
	const release = fauxApps.hold("execute");
	try {
		const pia = agent.as(PIA);
		await chat(agent, OWNER, "hello");
		await pia.setName("Pia");
		const login = await loginOf(agent, LEO);
		const shared = await chat(agent, PIA, "what shall we plant?");
		await pia.share(shared, true);
		const conversation = await send(agent, LEO, shared, "add pears to the shopping app");
		await until(() => callersOf("execute").length === 1, "Léo's call");
		const waiting = await conversation.submit(
			{
				type: "input",
				content: "add plums to the shopping app",
				requestId: "removal-waiting",
				entry: {
					kind: ROUTINE_MESSAGE,
					data: {
						routine: 99,
						title: "Plums",
						prompt: "add plums to the shopping app",
						rule: { repeat: "daily", time: "08:00" },
						due: clock.now(),
						family: false,
					},
				},
			},
			context,
		);

		assert.equal((await removalBy(agent).remove(PIA)).stopping, false, "Léo's run is not hers to stop");
		const settled = await waiting.wait(context);
		assert.deepEqual([settled.status, settled.status === "unanswered" && settled.reason], ["unanswered", "aborted"]);
		await until(async () => (await listed(agent, LEO, shared))?.owner.email === OWNER, "the conversation handed on");
		assert.equal((await listed(agent, LEO, shared))?.running, true);
		release();
		await conversation.waitForIdle(context);
		await over(agent, clock);
		assert.deepEqual(callersOf("execute"), [login], "Léo's call, and never the waiting message's");
		assert.equal(await lastAnswer(agent, LEO, shared).then((text) => text.startsWith("Done in the app")), true);
	} finally {
		release();
		await agent.close();
	}
});

test("a removal the app stopped in the middle of is finished at the next start, its runs stopped and its conversation handed on", async () => {
	const UMA = "uma@localhost";
	fauxApps.reset();
	const clock = fakeClock(Date.parse("2030-06-11T10:00:00Z"));
	let agent = await open(clock);
	const release = fauxApps.hold("execute");
	let family: number | undefined;
	let run: ConversationId | undefined;
	let source: ConversationId | undefined;
	try {
		const uma = agent.as(UMA);
		await chat(agent, OWNER, "hello");
		await uma.setName("Uma");
		family = await approvedRoutine(agent, UMA, "add leeks to the shopping app", true);
		await uma.routines.runNow(family);
		await until(() => callersOf("execute").length === 1, "the run's call");
		run = (await routineOf(uma, family))?.runs[0]?.conversation;
		assert.ok(run);
		// A private conversation a branch the family has reads through: it stays, hidden, with a run under way.
		source = await chat(agent, UMA, "a private word");
		const conversation = await uma.get(source);
		assert.ok(conversation);
		const answer = (await conversation.entries({}, 20, undefined, context)).items.find((entry) =>
			entry.model?.some((message) => message.role === "assistant"),
		);
		assert.ok(answer);
		await uma.share(await uma.branch(conversation, answer.id), true);
		await send(agent, UMA, source, "add beans to the shopping app");
		await until(() => callersOf("execute").length === 2, "its call");
		const asked = removalBy(agent).remove(UMA);
		await until(async () => (await pending(agent)).includes(UMA), "the removal's commit");
		const closed = agent.close();
		release();
		await Promise.all([asked.catch(() => undefined), closed]);
	} finally {
		release();
		await agent.close();
	}

	agent = await open(clock);
	try {
		assert.deepEqual(await pending(agent), [UMA], "left to finish");
		await over(agent, clock);
		assert.ok(family !== undefined && run !== undefined);
		const row = await listed(agent, OWNER, run);
		assert.deepEqual([row?.owner.email, row?.running], [OWNER, false]);
		const hidden = await inCommit(agent, async (tx) => {
			assert.ok(source);
			return [(await tx.doc(Thread, source)).visibility, (await tx.doc(LiveDoc, source)).run ?? "over"];
		});
		assert.deepEqual(hidden, ["tombstone", "over"]);
		assert.ok(!(await agent.as(OWNER).list("en")).some((chat) => chat.owner.email === UMA));
		const login = await loginOf(agent, OWNER);
		assert.ok(!callersOf("execute").includes(login), "nothing was called as the administrator");
		await endRoutine(agent, family);
	} finally {
		await agent.close();
	}
});

test("with Cliquet down the request answers and nothing acts as them; the next round deletes their account", async () => {
	const TOM = "tom@localhost";
	fauxApps.reset();
	const clock = fakeClock(Date.parse("2030-07-09T10:00:00Z"));
	let agent = await open(clock);
	let login: string;
	try {
		const tom = agent.as(TOM);
		await chat(agent, OWNER, "hello");
		await chat(agent, TOM, "build the garden app");
		login = await loginOf(agent, TOM);
		cliquetDown = true;
		assert.deepEqual(await removalBy(agent).remove(TOM), { stopping: false, appsPending: true });
		const calls = fauxApps.callers.length;
		await assert.rejects(tom.apps.reached());
		await chat(agent, TOM, "add tulips to the garden app");
		assert.equal(fauxApps.callers.slice(calls).filter((call) => call.login === login).length, 0, "no call as them");
		await over(agent, clock);
		assert.ok(await embed.getPerson(login), "still there");
	} finally {
		cliquetDown = false;
		await agent.close();
	}
	agent = await open(clock);
	try {
		await until(async () => (await embed.getPerson(login)) === undefined, "the deletion at the next start");
	} finally {
		await agent.close();
	}
});

test("without a Cliquet a person is removed all the same, and what was kept of their apps goes", async () => {
	const IDA = "ida@localhost";
	fauxApps.reset();
	const clock = fakeClock(Date.parse("2030-08-13T10:00:00Z"));
	let agent = await open(clock);
	await chat(agent, OWNER, "hello");
	await chat(agent, IDA, "build the garden app");
	await agent.as(IDA).apps.list();
	const login = await loginOf(agent, IDA);
	await agent.close();
	agent = await open(clock, { apps: false });
	try {
		const kept = () =>
			inCommit(agent, async (tx) => ({ apps: await tx.doc(AppsDoc), all: await tx.doc(CliquetPeople) }));
		assert.ok((await kept()).apps.people[IDA]);
		assert.deepEqual(await removalBy(agent).remove(IDA), { stopping: false, appsPending: false });
		await over(agent, clock);
		const { apps, all } = await kept();
		assert.deepEqual([apps.people[IDA], all.people[IDA]], [undefined, undefined]);
		assert.ok(all.deleting?.[login], "their account is deleted once Cliquet is set up again");
	} finally {
		await agent.close();
	}
});

test("anyone something is kept for can be removed, whatever it is, and is then listed no more; who only wrote in someone else's conversation is not", async () => {
	const [NED, OLGA, PAVEL, RITA] = ["ned@localhost", "olga@localhost", "pavel@localhost", "rita@localhost"];
	fauxApps.reset();
	// Months before, none of them gave a name: a private conversation, a note, spend, and words in Léo's conversation.
	let agent = await open(fakeClock(Date.parse("2030-09-10T10:00:00Z")));
	await chat(agent, OWNER, "hello");
	const old = await chat(agent, NED, "an old private word");
	await agent.as(OLGA).notes.edit({ note: "Bulbs", create: true, summary: "To plant", append: "- tulips" });
	const shared = await chat(agent, LEO, "who comes on Sunday?");
	await agent.as(LEO).share(shared, true);
	await (await send(agent, PAVEL, shared, "I do")).waitForIdle(context);
	await (await send(agent, RITA, shared, "me too")).waitForIdle(context);
	await until(modelIdle, "every title");
	await agent.usageRecorded();
	// So that one thing alone is kept for each: Ned's conversation, and of Rita nothing but her words.
	await inCommit(agent, async (tx) => {
		const { people } = await tx.doc(UsageMonth, "2030-09", null);
		delete people[NED];
		delete people[RITA];
	});
	await agent.close();

	const later = fakeClock(Date.parse("2030-12-10T10:00:00Z"));
	agent = await open(later);
	try {
		const removal = removalBy(agent);
		// The tests before left others, who came back.
		const ours = [LEO, NED, OLGA, PAVEL, RITA];
		const people = async () =>
			(await removal.people()).map((person) => person.email).filter((email) => ours.includes(email));
		assert.deepEqual(await people(), [LEO, NED, OLGA, PAVEL]);
		const listed = (await agent.as(OWNER).usage?.people())?.map((person) => person.email);
		assert.ok(![NED, OLGA, PAVEL].some((email) => listed?.includes(email)), "though the limits form lists none");
		assert.deepEqual(await removal.of(RITA), { refused: "unknown" });
		await assert.rejects(
			removal.remove(RITA),
			(error) => error instanceof RemovalRefused && error.reason === "unknown",
		);
		for (const email of [NED, OLGA, PAVEL]) {
			assert.equal((await removal.of(email)).refused, undefined);
			assert.equal((await removal.remove(email)).stopping, false);
		}
		assert.deepEqual(await people(), [LEO], "listed no more while their removals go on");
		await over(agent, later);
		assert.deepEqual(await people(), [LEO], "nor once they are over, Ned's conversation still to be erased");
		assert.ok(await inCommit(agent, async (tx) => (await tx.conversation(old)) !== undefined));
	} finally {
		await agent.close();
	}
});

test("a removal a failure interrupted is tried again within minutes, and what the person makes once back stays", async (t) => {
	const WALT = "walt@localhost";
	fauxApps.reset();
	const clock = fakeClock(Date.parse("2030-11-12T10:00:00Z"));
	const { agent, failing } = await openFailing(clock);
	const logged = t.mock.method(console, "error", () => undefined);
	try {
		await chat(agent, OWNER, "hello");
		await chat(agent, WALT, "a private word");
		await removalBy(agent).remove(WALT);
		const failed = failing(WALT, 1);
		await over(agent, clock);
		failed.stop();
		assert.equal(failed.failures, 1);
		assert.ok(logged.mock.calls.some((call) => /tried again in 1 min/.test(String(call.arguments[0]))));
		assert.ok(clock.now() < Date.parse("2030-11-12T10:15:00Z"), "long before the night");
		const fresh = await chat(agent, WALT, "hello again");
		clock.advance(Date.parse("2030-11-13T03:00:05Z"));
		await sleep(300);
		await over(agent, clock);
		assert.ok(await agent.as(WALT).get(fresh));
	} finally {
		await agent.close();
	}
});

test("a removal that keeps failing is left to the night, which finishes it without a restart", async (t) => {
	const VERA = "vera@localhost";
	fauxApps.reset();
	const clock = fakeClock(Date.parse("2031-01-14T10:00:00Z"));
	const { agent, failing } = await openFailing(clock);
	const logged = t.mock.method(console, "error", () => undefined);
	try {
		await chat(agent, OWNER, "hello");
		await chat(agent, VERA, "a private word");
		await removalBy(agent).remove(VERA);
		const failed = failing(VERA);
		await moving(clock, 120_000, agent.removalsOver());
		failed.stop();
		assert.equal(failed.failures, 4, "once, then three more times");
		assert.ok(logged.mock.calls.some((call) => /the next night or start finishes it/.test(String(call.arguments[0]))));
		assert.deepEqual(await pending(agent), [VERA], "left to finish");

		const late = await chat(agent, VERA, "still signed in");
		await until(modelIdle, "its title");
		clock.advance(Date.parse("2031-01-15T03:00:05Z"));
		await overFor(agent, clock, VERA);
		await over(agent, clock);
		assert.equal(await agent.as(VERA).get(late), undefined);
		assert.ok(!(await removalBy(agent).people()).some((person) => person.email === VERA));
	} finally {
		await agent.close();
	}
});

test("the app closes at once while a failed removal waits to be tried again, and the next start finishes it", async (t) => {
	const XENA = "xena@localhost";
	fauxApps.reset();
	const clock = fakeClock(Date.parse("2031-03-11T10:00:00Z"));
	const { agent, failing } = await openFailing(clock);
	const logged = t.mock.method(console, "error", () => undefined);
	await chat(agent, OWNER, "hello");
	await chat(agent, XENA, "a private word");
	await removalBy(agent).remove(XENA);
	const failed = failing(XENA);
	await until(async () => {
		if (failed.failures === 0 && (await modelIdle())) {
			clock.advance(clock.now() + 30_000);
		}
		return logged.mock.calls.some((call) => /tried again in/.test(String(call.arguments[0])));
	}, "the failure");
	failed.stop();
	const closing = Date.now();
	await agent.close();
	assert.ok(Date.now() - closing < 5_000, "it does not wait for the next try");
	const again = await open(clock);
	try {
		assert.deepEqual(await pending(again), [XENA]);
		await over(again, clock);
	} finally {
		await again.close();
	}
});

test("a dictation under way when its person is removed, and answered at the last moment, brings nothing of theirs back", async () => {
	const YVES = "yves@localhost";
	fauxApps.reset();
	const clock = fakeClock(Date.parse("2031-04-08T10:00:00Z"));
	let asked = false;
	let answer = () => {};
	const held = new Promise<void>((resolve) => {
		answer = resolve;
	});
	const agent = await open(clock, {
		voices: {
			transcription: { baseUrl: "https://voice.invalid/v1", model: "whisper", pricePerMinute: 1 },
			speech: undefined,
			fetch: async () => {
				asked = true;
				await held;
				return Response.json({ text: "buy leeks", duration: 60 });
			},
		},
	});
	try {
		await chat(agent, OWNER, "hello");
		await agent.as(YVES).setName("Yves");
		const dictated = agent.as(YVES).transcribe?.({ bytes: new Uint8Array([1]), type: "audio/webm" });
		await until(() => asked, "the dictation under way");
		assert.equal((await removalBy(agent).remove(YVES)).stopping, false);
		// The removal is past its first passes, and time goes on until just before the dictation is given up.
		await sleep(500);
		for (let gone = 0; gone < TRANSCRIPTION_TIMEOUT_MS - 1_000; gone += 1_000) {
			clock.advance(clock.now() + 1_000);
			await sleep(10);
		}
		answer();
		assert.equal((await dictated)?.status, "done");
		await agent.usageRecorded();
		await over(agent, clock);
		const month = await inCommit(agent, (tx) => tx.doc(UsageMonth, "2031-04", null));
		assert.equal(month.people[YVES], undefined);
		assert.ok((month.left ?? 0) >= 1, "what it cost is under no name");
		assert.ok(!(await removalBy(agent).people()).some((person) => person.email === YVES));
		assert.ok(!(await agent.as(OWNER).usage?.people())?.some((person) => person.email === YVES));
	} finally {
		answer();
		await agent.close();
	}
});

test("the night leaves a removal going on alone, and nothing is erased once that one is over", async () => {
	const [HUGO, IRIS] = ["hugo@localhost", "iris@localhost"];
	fauxApps.reset();
	const clock = fakeClock(Date.parse("2031-05-13T10:00:00Z"));
	const agent = await open(clock);
	const release = fauxApps.hold("execute");
	try {
		await chat(agent, OWNER, "hello");
		await agent.as(HUGO).start({ text: "add figs to the shopping app", files: [] }, "hugo-figs", "en");
		await until(() => callersOf("execute").length === 1, "the call under way");
		assert.equal((await moving(clock, 5_000, removalBy(agent).remove(HUGO))).stopping, true);
		// The removal of Iris, a failure interrupted: once it is over, the night has passed.
		await inCommit(agent, async (tx) => {
			(await tx.doc(Removals)).people[IRIS] = { at: clock.now() };
		});
		clock.advance(Date.parse("2031-05-14T03:00:05Z"));
		await overFor(agent, clock, IRIS);
		assert.deepEqual(await pending(agent), [HUGO], "his call still goes on");
		release();
		await overFor(agent, clock, HUGO);
		// The address is a new person's from here on.
		const fresh = await chat(agent, HUGO, "hello");
		const { note } = await agent.as(HUGO).notes.edit({ note: "New", create: true, summary: "New", append: "- new" });
		await over(agent, clock);
		clock.advance(clock.now() + 60_000);
		await over(agent, clock);
		assert.ok(await agent.as(HUGO).get(fresh));
		assert.ok((await agent.as(HUGO).notes.read()).notes.some((kept) => kept.id === note.id));
	} finally {
		release();
		await agent.close();
	}
});

test("a long turn's recaps stop once its writer is being removed, so none is charged to them after the removal", async (t) => {
	const KIM = "kim@localhost";
	fauxApps.reset();
	const clock = fakeClock(Date.parse("2031-06-17T10:00:00Z"));
	const agent = await open(clock);
	/** Lets each recap asked for go, in the order they were asked for. */
	const recaps: (() => void)[] = [];
	let holding = false;
	const { models } = model;
	const stream = models.streamSimple.bind(models);
	const complete = models.completeSimple.bind(models);
	// An answer in two parts, each after steps of its own, which are two groups to recap.
	t.mock.method(models, "streamSimple", ((asked, transcript, options) => {
		if (!JSON.stringify(transcript.messages.findLast(({ role }) => role === "user")).includes("in two parts")) {
			return stream(asked, transcript, options);
		}
		const part = (name: string) => [
			fauxThinking(`${name}.`),
			fauxThinking(`${name}, again.`),
			fauxText(`${name}: done.`),
		];
		const message = {
			...fauxAssistantMessage([...part("First"), ...part("Second")]),
			api: asked.api,
			provider: asked.provider,
			model: asked.id,
		};
		const events = createAssistantMessageEventStream();
		events.push({ type: "done", reason: "stop", message });
		return events;
	}) as typeof models.streamSimple);
	t.mock.method(models, "completeSimple", (async (asked, transcript, options) => {
		if (holding && transcript.systemPrompt === RECAP_PROMPT) {
			await new Promise<void>((resolve) => recaps.push(resolve));
		}
		return complete(asked, transcript, options);
	}) as typeof models.completeSimple);
	try {
		const shared = await chat(agent, LEO, "what shall we read?");
		await agent.as(LEO).share(shared, true);
		const recapped = async () =>
			((await (await agent.as(LEO).get(shared))?.entries({}, 100, undefined, context))?.items ?? []).filter(
				(entry) => entry.kind === RECAP,
			).length;
		await send(agent, KIM, shared, "tell me, in two parts");
		await until(async () => (await recapped()) === 2, "both recaps of a turn");

		holding = true;
		await send(agent, KIM, shared, "once more, in two parts");
		await until(() => recaps.length === 1, "the first recap under way");
		assert.equal((await removalBy(agent).remove(KIM)).stopping, false);
		recaps[0]?.();
		await until(async () => (await recapped()) === 3, "the recap that was under way");
		await over(agent, clock);
		// A second one would be answered now, long after the removal's last look.
		recaps[1]?.();
		await until(modelIdle, "every request");
		await agent.usageRecorded();
		const month = await inCommit(agent, (tx) => tx.doc(UsageMonth, "2031-06", null));
		assert.equal(month.people[KIM], undefined);
		assert.equal(recaps.length, 1, "no other was asked for");
	} finally {
		for (const answer of recaps) {
			answer();
		}
		await agent.close();
	}
});
