// Each person's own modes on the tools of a connector each person's: stricter than the owner's only, the stricter of
// the two applying at each call, as the person the conversation acts as set it. Their Ask holds the call on a card,
// their Auto asks the guard, their Never refuses the call and leaves the tool out of what their conversations offer the
// model; another person, a shared conversation and a family connector are unchanged. Through the app, the card shows
// in their private conversation and in their own scheduled run, their modes outlast a Disconnect, and go with the
// connector. The faux server that takes a key (`dev-mcp.ts`) is reached through a `fetch` that hears every request.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
	AgentDoc,
	type ConversationId,
	createRegistry,
	Harness,
	type ToolExecutionApi,
	type ToolRegistration,
} from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";

// The app below runs with CONNECTOR_KEY and without APP_URL: each person types a key of their own.
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-person-modes-"));
process.env.CONNECTOR_KEY = Buffer.alloc(32, 5).toString("base64");
delete process.env.APP_URL;
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { openAgent } = await import("../src/agent/agent.ts");
const { lastAnswer } = await import("./answers.ts");
const { isApprovalRequest } = await import("../src/agent/ask.ts");
const { Catalog, catalog, keyPurpose } = await import("../src/agent/catalog.ts");
type CatalogEntry = import("../src/agent/catalog.ts").CatalogEntry;
type Mode = import("../src/agent/catalog.ts").Mode;
const { connectorHost } = await import("../src/agent/connector-host.ts");
const { Connections, connectedIn, connectors, forgetPersonalKey, personalKeyIn, SignInsDoc } = await import(
	"../src/agent/connectors.ts"
);
const { DEV_KEY_ADDRESS, DEV_KEY_HEADER, devKeyFetch } = await import("../src/agent/dev-mcp.ts");
type Verdict = import("../src/agent/guard.ts").Verdict;
type GuardCall = import("../src/agent/guard.ts").GuardCall;
const { buildModels } = await import("../src/agent/models.ts");
const { allow, modeIn, OwnModeError, ownModes } = await import("../src/agent/modes.ts");
const { sealer } = await import("../src/agent/seal.ts");
const { FAUX_MODELS } = await import("../src/config.ts");

const OWNER = "me@localhost";
const ANN = "ann@family";
const BOB = "bob@family";
const CAROL = "carol@family";

const LOOKUP = "mcp__dict__lookup_word";
const SAVE = "mcp__dict__save_word";

/** The faux dictionary's tools as the owner reviewed them: a look-up on Always, a save on Ask. */
const TOOLS: CatalogEntry["tools"] = [
	{
		name: "lookup_word",
		title: "Look up",
		description: "Looks up a word.",
		inputSchema: { type: "object" },
		mode: "always",
	},
	{ name: "save_word", description: "Saves a word.", inputSchema: { type: "object" }, mode: "ask" },
];

/** A catalog entry at the faux key server, each person's or the family's as `rest` says. */
function entry(id: string, rest: Partial<CatalogEntry>): CatalogEntry {
	return {
		id,
		label: id,
		sentence: "Words.",
		address: DEV_KEY_ADDRESS,
		on: true,
		tools: TOOLS,
		by: OWNER,
		at: 1,
		...rest,
	};
}

/** Whose a conversation is: Ann's, Bob's, or shared with the family. */
type Whose = "ann" | "bob" | "shared";

/** What a call of a tool gave: its text, whether it failed, and whether it waits on a card. */
type Called = { text: string; isError: boolean; card: boolean };

type Fixture = {
	harness: Harness;
	owned: ReturnType<typeof catalog>;
	/** What each person sees and sets of their own modes. */
	modesOf: ReturnType<typeof ownModes>;
	/** The calls the guard judged, and the verdict it gives. */
	judged: GuardCall[];
	verdict: { now: Verdict | undefined };
	/** Call tool `name` in `whose` conversation, as the approvals wrap it, as the model's call `callId`. */
	call(whose: Whose, name?: string, callId?: string): Promise<Called>;
	/** The requests the faux server heard since the last call of `fresh`. */
	fresh(): number;
	/** The tools `whose` conversation leaves out of what it offers the model, once its connectors were synced. */
	hidden(whose: Whose): Promise<string[]>;
	/** The approvals extension installed now. */
	approvals(): unknown;
	conversations: Record<Whose, ConversationId>;
};

/**
 * The catalog with a connector each person types a key for (`dict`) and one with a key of the family's (`fam`), the
 * host, the connectors and each person's modes on a fresh Harness. Ann and Bob each typed their key.
 */
async function withModes(use: (fixture: Fixture) => Promise<void>) {
	const registry = createRegistry();
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels(FAUX_MODELS).models, registry },
		context,
	);
	const open = () =>
		harness.commit(async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id, context);
	const conversations: Record<Whose, ConversationId> = { ann: await open(), bob: await open(), shared: await open() };
	// Whose key a call carries, and whose modes it goes by: nobody's in a shared conversation.
	const people = new Map([
		[conversations.ann, ANN],
		[conversations.bob, BOB],
	]);
	const personOf = async (id: ConversationId) => people.get(id);
	const seal = sealer(randomBytes(32));
	let heard = 0;
	const server = devKeyFetch(() => {
		heard += 1;
	});
	const judged: GuardCall[] = [];
	const verdict: { now: Verdict | undefined } = { now: undefined };
	const host = connectorHost({
		registry,
		head: [],
		tail: [],
		extras: {},
		guard: async (call) => {
			judged.push(call);
			return verdict.now;
		},
		sealer: seal,
		fetchFor: (address) => (address === DEV_KEY_ADDRESS ? server : undefined),
		signIns: () => {
			throw new Error("nobody signs in here");
		},
		personalKeyOf: async (person, connector) =>
			personalKeyIn(await harness.snapshot(SignInsDoc, context), person, connector),
		forgetPersonalKey: (person, connector, sealed) =>
			harness.commit((tx) => forgetPersonalKey(tx, person, connector, sealed), context),
		isConnected: async (person, connector) =>
			connectedIn(await harness.snapshot(SignInsDoc, context), person, connector),
		personOf,
		calendar: () => {
			throw new Error("no calendar here");
		},
		labels: {},
		name: () => undefined,
	});
	const sealed = seal.seal("Bearer family-key", keyPurpose("fam"));
	await harness.commit(async (tx) => {
		const doc = await tx.doc(Catalog);
		doc.entries.dict = entry("dict", { personalKey: DEV_KEY_HEADER });
		doc.entries.fam = entry("fam", { key: { header: DEV_KEY_HEADER.header, sealed } });
	}, context);
	await host.refresh(harness, context);
	const owned = catalog({
		harness,
		context,
		sealer: seal,
		now: () => 1_000,
		read: (address, as, id) => host.read(address, as, id),
		tidy: async () => undefined,
		validKey: () => true,
		signIn: () => "noAppUrl",
		changed: () => host.refresh(harness, context),
		forgetSignIns: async () => undefined,
	});
	await owned.saveKey(ANN, "dict", "ann-key");
	await owned.saveKey(BOB, "dict", "bob-key");
	const keeper = connectors({
		harness,
		context,
		byName: (name) => registry.snapshot().extension(name),
		defaults: () => new Set(host.defaults().map((extension) => extension.name)),
		catalog: () => host.state(),
		mode: (name) => modeIn(host.state(), name),
		isShared: async (_tx, id) => id === conversations.shared,
		audienceOf: async (id) => ({ owner: (await personOf(id)) ?? ANN, shared: id === conversations.shared }),
	});
	let calls = 0;
	const fixture: Fixture = {
		harness,
		owned,
		modesOf: ownModes({ harness, context }),
		judged,
		verdict,
		conversations,
		async call(whose, name = LOOKUP, callId = `call-${++calls}`) {
			const snapshot = registry.snapshot();
			const extension = name.startsWith("mcp__fam__") ? "mcp-fam" : "mcp-dict";
			const registered = snapshot.extension(extension)?.tools?.find((listed) => listed.name === name);
			assert.ok(registered, `${name} is installed`);
			const wrap = snapshot.extension("approvals")?.wraps?.find((listed) => "tool" in listed && listed.tool === name);
			const tool: ToolRegistration = wrap !== undefined && "tool" in wrap ? wrap.wrap(registered) : registered;
			const api = {
				conversationId: conversations[whose],
				callId,
				commit: (fn: Parameters<Harness["commit"]>[0], ctx: typeof context) => harness.commit(fn, ctx),
			} as unknown as ToolExecutionApi;
			// biome-ignore lint/suspicious/noExplicitAny: a test calls the registration as the Harness does.
			const result = (await tool.execute({ word: "cat" } as any, api, context)) as {
				output: { text?: string }[];
				isError?: boolean;
				details?: unknown;
			};
			return {
				text: result.output.map((part) => part.text ?? "").join(""),
				isError: result.isError === true,
				card: isApprovalRequest(result.details),
			};
		},
		fresh() {
			const count = heard;
			heard = 0;
			return count;
		},
		async hidden(whose) {
			const id = conversations[whose];
			await keeper.sync(id);
			const stored = (await harness.snapshot(AgentDoc, id, context))?.modelTools;
			return stored === null || stored === undefined || Array.isArray(stored) ? [] : [...(stored.remove ?? [])];
		},
		approvals: () => registry.snapshot().extension("approvals"),
	};
	fixture.fresh();
	try {
		await use(fixture);
	} finally {
		await host.close();
		await harness.close(context);
	}
}

/** The problem an OwnModeError rejection names, or "set" when it was kept. */
async function problemOf(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
	} catch (error) {
		return error instanceof OwnModeError ? error.problem : String(error);
	}
	return "set";
}

test("a person's Ask on a tool the owner set Always holds their call on a card, while another person's runs", async () => {
	await withModes(async (fixture) => {
		await fixture.modesOf(ANN).setMode("dict", LOOKUP, "ask");
		const held = await fixture.call("ann", LOOKUP, "a1");
		assert.ok(held.card, "a card in Ann's conversation");
		assert.match(held.text, /asks the person first/);
		assert.equal(fixture.fresh(), 0, "nothing reached the server");

		const bob = await fixture.call("bob");
		assert.deepEqual(bob, { text: 'Faux lookup_word: {"word":"cat"}', isError: false, card: false });
		assert.ok(fixture.fresh() > 0);

		// Allowed for the rest of the conversation, as an owner's Ask is: her next calls go.
		await fixture.harness.commit(
			(tx) => allow(tx, fixture.conversations.ann, "a1", "always", { by: ANN, at: 1 }),
			context,
		);
		assert.equal((await fixture.call("ann")).isError, false);
		assert.equal((await fixture.call("ann")).card, false);
	});
});

test("a person's Never refuses their call with a sentence the model reads, and leaves the tool out of their conversations", async () => {
	await withModes(async (fixture) => {
		// Allowed in her conversation before she turned it off: off wins.
		await fixture.modesOf(ANN).setMode("dict", LOOKUP, "ask");
		await fixture.call("ann", LOOKUP, "a1");
		await fixture.harness.commit(
			(tx) => allow(tx, fixture.conversations.ann, "a1", "always", { by: ANN, at: 1 }),
			context,
		);
		await fixture.modesOf(ANN).setMode("dict", LOOKUP, "never");
		fixture.fresh();
		const refused = await fixture.call("ann");
		assert.equal(refused.isError, true);
		assert.match(refused.text, /turned this tool off for themselves/);
		assert.match(refused.text, /Do not call it again/);
		assert.equal(fixture.fresh(), 0, "nothing reached the server");
		assert.equal((await fixture.call("bob")).isError, false, "Bob's goes");

		assert.deepEqual(await fixture.hidden("ann"), [LOOKUP], "not offered to the model in her conversation");
		assert.deepEqual(await fixture.hidden("bob"), []);
		assert.deepEqual(await fixture.hidden("shared"), []);
		await fixture.modesOf(ANN).setMode("dict", LOOKUP, undefined);
		assert.deepEqual(await fixture.hidden("ann"), [], "offered again once she goes back to the owner's");
		assert.equal((await fixture.call("ann")).isError, false);
	});
});

test("a person's Auto asks the guard about their calls only", async () => {
	await withModes(async (fixture) => {
		await fixture.modesOf(ANN).setMode("dict", LOOKUP, "auto");
		fixture.verdict.now = { decision: "allow" };
		assert.equal((await fixture.call("ann")).isError, false);
		assert.deepEqual(fixture.judged, [
			{ conversationId: fixture.conversations.ann, tool: LOOKUP, arguments: { word: "cat" } },
		]);
		fixture.verdict.now = { decision: "block", reason: "It names the lease" };
		assert.match((await fixture.call("ann")).text, /Auto mode blocked this call: It names the lease/);
		assert.equal((await fixture.call("bob")).isError, false);
		assert.equal(fixture.judged.length, 2, "Bob's call is not judged");
	});
});

test("the stricter of the owner's mode and the person's applies, whichever of them changes, from the next call", async () => {
	await withModes(async (fixture) => {
		const approvals = fixture.approvals();
		await fixture.modesOf(ANN).setMode("dict", LOOKUP, "auto");
		fixture.verdict.now = { decision: "allow" };
		assert.equal((await fixture.call("ann")).isError, false);
		assert.equal(fixture.judged.length, 1);
		assert.equal(fixture.approvals(), approvals, "nothing installed again for a person's mode");

		// The owner makes it stricter than hers: theirs applies, to everyone.
		await fixture.owned.update("dict", { modes: { lookup_word: "ask" } });
		assert.ok((await fixture.call("ann")).card);
		assert.ok((await fixture.call("bob")).card);
		assert.equal(fixture.judged.length, 1, "the owner's Ask, not her Auto");
		const row = (await fixture.modesOf(ANN).modes("dict")).find((listed) => listed.name === LOOKUP);
		assert.deepEqual(row, { name: LOOKUP, label: "Look up", owner: "ask", own: "auto", applies: "ask" });

		// The owner loosens it again: hers still applies.
		await fixture.owned.update("dict", { modes: { lookup_word: "always" } });
		assert.equal((await fixture.call("ann")).isError, false);
		assert.equal(fixture.judged.length, 2, "her Auto again");
		assert.equal((await fixture.call("bob")).card, false);
	});
});

test("a mode looser than the owner's, a tool not of the connector and a family connector are refused", async () => {
	await withModes(async (fixture) => {
		const ann = fixture.modesOf(ANN);
		assert.equal(await problemOf(ann.setMode("dict", SAVE, "auto")), "looser", "the owner set it on Ask");
		assert.equal(await problemOf(ann.setMode("dict", SAVE, "always")), "looser");
		assert.equal(await problemOf(ann.setMode("dict", SAVE, "sometimes" as Mode)), "looser", "no mode at all");
		assert.equal(await problemOf(ann.setMode("dict", SAVE, "ask")), "set", "the owner's own is no looser");
		assert.equal(await problemOf(ann.setMode("dict", SAVE, "never")), "set");
		assert.equal(await problemOf(ann.setMode("dict", "mcp__fam__lookup_word", "ask")), "noTool");
		assert.equal(await problemOf(ann.setMode("dict", "lookup_word", "ask")), "noTool", "by the model's name");
		assert.equal(await problemOf(ann.setMode("fam", "mcp__fam__lookup_word", "ask")), "family");
		assert.equal(await problemOf(ann.modes("fam")), "family");
		assert.equal(await problemOf(ann.modes("web")), "gone", "a built-in connector is no catalog's");
		assert.equal(await problemOf(ann.modes("nope")), "gone");
		assert.equal(await problemOf(ann.setMode("nope", LOOKUP, "ask")), "gone");

		// The family connector's tools go by the owner's mode alone: it is not even wrapped.
		const fam = await fixture.call("bob", "mcp__fam__lookup_word");
		assert.equal(fam.isError, false);

		// Carol never connected it, and sets her own all the same.
		assert.equal(await problemOf(fixture.modesOf(CAROL).setMode("dict", LOOKUP, "ask")), "set");
		assert.deepEqual(await ann.modes("dict"), [
			{ name: LOOKUP, label: "Look up", owner: "always", applies: "always" },
			{ name: SAVE, label: "save_word", owner: "ask", own: "never", applies: "never" },
		]);
	});
});

test("in a shared conversation a connector each person's is refused as before, whatever anyone set", async () => {
	await withModes(async (fixture) => {
		await fixture.modesOf(ANN).setMode("dict", LOOKUP, "never");
		const shared = await fixture.call("shared");
		assert.equal(shared.isError, true);
		assert.match(shared.text, /not used in a shared conversation/);
		assert.equal(fixture.fresh(), 0);
	});
});

/** Waits up to ten seconds for `check` to hold. */
async function until(check: () => Promise<boolean> | boolean, what: string) {
	const deadline = Date.now() + 10_000;
	while (!(await check())) {
		assert.ok(Date.now() < deadline, `${what} within 10 s`);
		await sleep(25);
	}
}

type Agent = Awaited<ReturnType<typeof openAgent>>;

/** The owner adds the faux dictionary as each person's, with their own key: its id. */
async function addDictionary(agent: Agent): Promise<string> {
	const catalogOf = agent.as(OWNER).catalog;
	assert.ok(catalogOf);
	const review = await catalogOf.propose(OWNER, {
		label: "Dictionary",
		sentence: "Words.",
		address: DEV_KEY_ADDRESS,
		personalKey: true,
		...DEV_KEY_HEADER,
		key: "owner-key",
	});
	return catalogOf.confirm(OWNER, review, { modes: {}, sentence: "yours" });
}

test("through the app, a person's own Ask shows the card in their conversation, outlasts a Disconnect and goes with the connector", async () => {
	const agent = await openAgent();
	try {
		const id = await addDictionary(agent);
		const lookup = `mcp__${id}__lookup_word`;
		const ann = agent.as(ANN);
		const bob = agent.as(BOB);
		await ann.connectors.saveKey(id, "ann-key");
		await bob.connectors.saveKey(id, "bob-key");
		await ann.connectors.setMode(id, lookup, "ask");

		const asked = await ann.start({ text: "look up cat", files: [] }, "look-up-cat", "en");
		await until(async () => (await ann.list("en")).find((chat) => chat.id === asked)?.waiting === true, "Ann's card");
		const answered = await bob.start({ text: "look up cat", files: [] }, "look-up-cat-bob", "en");
		assert.match(await lastAnswer(agent, BOB, answered), /The dictionary says: Faux lookup_word/);

		await ann.connectors.setMode(id, lookup, "never");
		const off = await ann.start({ text: "look up dog", files: [] }, "look-up-dog", "en");
		// The faux model searches, then calls it all the same: the search finds the connector's other tools, never this
		// one, and the Harness refuses what it does not offer, with nothing that sends the model back to the search.
		const refused = await lastAnswer(agent, ANN, off);
		assert.match(refused, /That didn't work: [\s\S]*is not available/);
		assert.doesNotMatch(refused, /tool_search/);
		const conversation = await ann.get(off);
		assert.ok(conversation);
		const offered = await conversation.commit(
			async (tx) => JSON.parse(JSON.stringify((await tx.doc(AgentDoc, off)).modelTools)),
			context,
		);
		assert.deepEqual(offered.remove, [lookup], "not offered to the model");
		assert.deepEqual(
			offered.add,
			[`mcp__${id}__save_word`, `mcp__${id}__send_postcard`],
			"the search loaded the tools she left on, not the one she turned off",
		);

		await ann.connectors.disconnect(id);
		const kept = (await ann.connectors.modes(id)).find((row) => row.name === lookup);
		assert.equal(kept?.own, "never", "kept across a Disconnect");

		await agent.as(OWNER).catalog?.remove(id);
		await assert.rejects(
			ann.connectors.modes(id),
			(error) => error instanceof OwnModeError && error.problem === "gone",
		);
		const stored = await conversation.commit(
			async (tx) => JSON.parse(JSON.stringify((await tx.doc(Connections)).modes)),
			context,
		);
		assert.deepEqual(stored, { [ANN]: {} }, "forgotten with the connector");
	} finally {
		await agent.close();
	}
});

test("a person's own scheduled run goes by the mode they set for themselves", async () => {
	const agent = await openAgent();
	try {
		const id = await addDictionary(agent);
		const lookup = `mcp__${id}__lookup_word`;
		const me = agent.as(OWNER);
		// The owner, as a person, makes the look-up ask them first, then schedules one.
		await me.connectors.setMode(id, lookup, "ask");
		const asking = await me.start({ text: "schedule: look up cat", files: [] }, "schedule-look-up", "en");
		await until(async () => (await me.list("en")).find((chat) => chat.id === asking)?.waiting === true, "the card");
		const conversation = await me.get(asking);
		assert.ok(conversation);
		const entries = (await conversation.entries({}, 50, undefined, context)).items;
		const call = entries
			.flatMap((listed) => listed.model ?? [])
			.flatMap((message) => (message.role === "assistant" ? message.content : []))
			.find((part) => part.type === "toolCall" && part.name === "schedule_propose");
		assert.ok(call?.type === "toolCall");
		assert.equal(await me.decideSchedule(conversation, call.id, true, false, "en"), "sent");
		await until(async () => (await me.schedules.list()).length === 1, "the schedule");
		const schedule = (await me.schedules.list())[0]?.schedule.id;
		assert.ok(schedule !== undefined);
		const runs = async () => (await me.schedules.list())[0]?.runs ?? [];

		await me.schedules.runNow(schedule);
		await until(async () => ["waiting", "answered"].includes((await runs())[0]?.state ?? ""), "the run");
		assert.equal((await runs())[0]?.state, "waiting", "its call waits on their card, as an Ask does in a run");

		await me.connectors.setMode(id, lookup, undefined);
		await me.schedules.runNow(schedule);
		await until(async () => (await runs()).length === 2 && (await runs())[0]?.state !== "running", "the next run");
		assert.equal((await runs())[0]?.state, "answered", "the owner's Always again");
	} finally {
		await agent.close();
	}
});
