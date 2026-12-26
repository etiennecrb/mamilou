// The search of the tools of the connectors the owner added: they are in no request until the assistant looks for
// them, found tools stay found, a tool on Never, the owner's or its person's, is found by no search, and a call to a
// tool not found yet is answered with where to search. Through the app, with the faux model, which searches before it
// uses the faux MCP server's tools (`dev-mcp.ts`), and on a fresh Harness for what Pi Durable alone would do.
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { contentText, type Message } from "@earendil-works/pi-ai";
import { AgentDoc, CompactionEntry, type Conversation, type ToolExecutionApi } from "@earendil-works/pi-durable";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import type { Mode } from "../src/extensions/approvals/approvals-needs.ts";
import type { EntryWithModes } from "./catalog-fixture.ts";
import type { Connectors } from "./connector-fixture.ts";

// The app below runs with CONNECTOR_KEY and without APP_URL: each person types a key of their own.
process.env.CONNECTOR_KEY = Buffer.alloc(32, 5).toString("base64");

const { settable } = await import("../src/agent/connector-modes.ts");
const { openAgent } = await import("../src/agent/agent.ts");
const { lastAnswer } = await import("./answers.ts");
const { ANN, OWNER, withConnectors } = await import("./connector-fixture.ts");
const { DEV_KEY_ADDRESS, DEV_KEY_HEADER, DEV_MCP_ADDRESS, devKeyFetch } = await import("../src/agent/dev-mcp.ts");
const { ownModes } = await import("../src/extensions/approvals/modes.ts");
const { routinesExtension } = await import("../src/extensions/routines/routine-tools.ts");
const { RUN_TOOLS } = await import("../src/extensions/routines/routines.ts");
const { TOOL_SEARCH_TOOL, toolSearchExtension } = await import("../src/extensions/connectors/tool-search.ts");

type Agent = Awaited<ReturnType<typeof openAgent>>;

/** The faux model, which a conversation on a bare Harness is told to answer with. */
const FAUX = { provider: "faux", modelId: "faux-1" };
/** What the faux server says of itself, by which the faux model knows its connector. */
const GUIDANCE = "The faux dictionary: use lookup_word for what a word means.";

/**
 * The owner adds the faux dictionary under `label`, the family's or each person's, with `modes` for its tools: its id.
 */
async function addDictionary(
	agent: Agent,
	{
		label = "Dictionary",
		personal = false,
		modes = {},
	}: { label?: string; personal?: boolean; modes?: Record<string, Mode> },
): Promise<string> {
	const catalogOf = agent.as(OWNER).catalog;
	assert.ok(catalogOf);
	const review = await catalogOf.propose(OWNER, {
		label,
		sentence: "Words and what they mean.",
		...(personal
			? { address: DEV_KEY_ADDRESS, personalKey: true, ...DEV_KEY_HEADER, key: "owner-key" }
			: { address: DEV_MCP_ADDRESS }),
	});
	return catalogOf.confirm(OWNER, review, { modes, sentence: "yours" });
}

/** Every catalog connector removed, so the next test's has the id its label gives. */
async function removeAll(agent: Agent): Promise<void> {
	const catalogOf = agent.as(OWNER).catalog;
	assert.ok(catalogOf);
	for (const id of Object.keys((await catalogOf.state()).entries)) {
		await catalogOf.remove(id);
	}
}

/** What conversation `conversation`'s next request holds: the names of the tools offered, and the prompt's sections. */
async function requestOf(conversation: Conversation): Promise<{ tools: string[]; sections: Record<string, string> }> {
	const { messages } = await conversation.context(context);
	const tools = new Set<string>();
	const sections: Record<string, string> = {};
	for (const message of messages as Message[]) {
		if (message.role !== "system") {
			continue;
		}
		for (const tool of message.toolsAdded ?? []) {
			tools.add(tool.name);
		}
		for (const tool of message.toolsRemoved ?? []) {
			tools.delete(tool.name);
		}
		for (const [key, text] of Object.entries(message.sections ?? {})) {
			if (text === null) {
				delete sections[key];
			} else {
				sections[key] = text;
			}
		}
	}
	return { tools: [...tools], sections };
}

/** The tool calls conversation `conversation` made, oldest first, each with what the model read of its result. */
async function callsOf(conversation: Conversation): Promise<{ name: string; result: string }[]> {
	const entries = (await conversation.entries({ order: "ascending" }, 200, undefined, context)).items;
	const messages = entries.flatMap((entry) => entry.model ?? []);
	return messages.flatMap((message) =>
		message.role === "assistant"
			? message.content.flatMap((part) => {
					if (part.type !== "toolCall") {
						return [];
					}
					const result = messages.find((other) => other.role === "toolResult" && other.toolCallId === part.id);
					return [{ name: part.name, result: result?.role === "toolResult" ? contentText(result.content) : "" }];
				})
			: [],
	);
}

/** `person` asks `text` in a new conversation, and it is answered: the conversation, and the answer. */
async function ask(
	agent: Agent,
	person: string,
	text: string,
): Promise<{ conversation: Conversation; answer: string }> {
	const id = await agent.as(person).start({ text, files: [] }, `ask-${crypto.randomUUID()}`, "en");
	const answer = await lastAnswer(agent, person, id);
	const conversation = await agent.as(person).get(id);
	assert.ok(conversation);
	return { conversation, answer };
}

/** `person` says `text` in `conversation`, and it is answered: the answer. */
async function say(agent: Agent, person: string, conversation: Conversation, text: string): Promise<string> {
	await agent.as(person).send(conversation, { text, files: [] }, `say-${crypto.randomUUID()}`, "en");
	return lastAnswer(agent, person, conversation.id);
}

const names = (calls: { name: string }[]) => calls.map((call) => call.name);
const ofDictionary = (tools: readonly string[]) => tools.filter((name) => name.startsWith("mcp__"));

test("with an added connector on, a conversation's first request holds none of its tools: it holds the search, and the prompt names the connector with its word", async () => {
	const agent = await openAgent();
	try {
		const id = await addDictionary(agent, { label: "Dictionnaire d’Ann" });
		assert.equal(id, "dictionnairedann", "the label squashed into one word");
		const { conversation } = await ask(agent, OWNER, "hello");
		const { tools, sections } = await requestOf(conversation);
		assert.deepEqual(ofDictionary(tools), [], "none of the connector's tools");
		assert.ok(tools.includes(TOOL_SEARCH_TOOL), "the search tool");
		const section = sections["tool-search"] ?? "";
		assert.match(section, /^- Dictionnaire d’Ann \(word: dictionnairedann\): Words and what they mean\.$/m);
		assert.match(section, /search with its word and a few words for what you want to do/);
		assert.match(section, /usually in English, whatever language the person writes in/);
		assert.match(section, /search again with other words/);
		assert.match(section, /Search before you say something can't be done/);
		assert.match(sections[`mcp-${id}`] ?? "", /The faux dictionary/, "the server's own guidance stays");
	} finally {
		await removeAll(agent);
		await agent.close();
	}
});

test("the assistant searches, the found tool is offered from its next step, and its call goes as its mode says", async () => {
	const agent = await openAgent();
	try {
		const id = await addDictionary(agent, {});
		const lookup = `mcp__${id}__lookup_word`;
		const first = await ask(agent, OWNER, "look up cat");
		assert.match(first.answer, /The dictionary says: Faux lookup_word: \{"word":"cat"\}/);
		const calls = await callsOf(first.conversation);
		assert.deepEqual(names(calls), [TOOL_SEARCH_TOOL, lookup], "a search, then the tool it found");
		assert.match(calls[0]?.result ?? "", new RegExp(`- ${lookup}: Looks up a word`));
		const request = await requestOf(first.conversation);
		assert.ok(request.tools.includes(lookup), "offered from the next step");
		// Finding a tool changes no section: the prompt's cache holds.
		const context1 = (await first.conversation.context(context)).messages as Message[];
		const sent = context1.filter((message) => message.role === "system" && "tool-search" in (message.sections ?? {}));
		assert.equal(sent.length, 1, "the section is sent once");

		// On Ask, the found tool's call waits on its card.
		const catalogOf = agent.as(OWNER).catalog;
		assert.ok(catalogOf);
		await catalogOf.update(id, { modes: { lookup_word: "ask" } });
		const asked = await ask(agent, OWNER, "look up dog");
		assert.deepEqual(names(await callsOf(asked.conversation)), [TOOL_SEARCH_TOOL, lookup]);
		const listed = (await agent.as(OWNER).list("en")).find((chat) => chat.id === asked.conversation.id);
		assert.equal(listed?.waiting, true, "a card waits for the person");

		// On Never, no search finds it, and its call reads the Harness's plain refusal.
		await catalogOf.update(id, { modes: { lookup_word: "never" } });
		const never = await ask(agent, OWNER, "look up bird");
		const tried = await callsOf(never.conversation);
		assert.deepEqual(names(tried), [TOOL_SEARCH_TOOL, lookup]);
		assert.doesNotMatch(tried[0]?.result ?? "", /lookup_word/, "not found");
		assert.match(tried[0]?.result ?? "", /save_word/, "the others are");
		assert.match(tried[1]?.result ?? "", /is not available/);
		assert.doesNotMatch(tried[1]?.result ?? "", new RegExp(TOOL_SEARCH_TOOL), "nothing sends the model to the search");
	} finally {
		await removeAll(agent);
		await agent.close();
	}
});

test("a call to an added connector's tool not found yet is answered with where to search, and the assistant's next step is the search", async () => {
	const agent = await openAgent();
	try {
		const id = await addDictionary(agent, {});
		const lookup = `mcp__${id}__lookup_word`;
		const { conversation, answer } = await ask(agent, OWNER, "look up cat without searching");
		const calls = await callsOf(conversation);
		assert.deepEqual(names(calls), [lookup, TOOL_SEARCH_TOOL, lookup]);
		assert.match(
			calls[0]?.result ?? "",
			new RegExp(`call ${TOOL_SEARCH_TOOL} with the query "${lookup}", then call it again`),
		);
		assert.match(calls[0]?.result ?? "", /a search you made in this same step found it, call it again now/);
		assert.match(calls[0]?.result ?? "", /is not available/, "the Harness's own line stays");
		assert.match(calls[1]?.result ?? "", new RegExp(`- ${lookup}:`));
		assert.match(answer, /The dictionary says: Faux lookup_word: \{"word":"cat"\}/);
	} finally {
		await removeAll(agent);
		await agent.close();
	}
});

test("a run a restart cut off goes on with the search, though it began without one", async () => {
	let agent = await openAgent();
	try {
		// The connector is added, then the app closed, while the dev model works through its plan. Pi Durable sends the
		// request the close cut off again as it was: the plan's next steps are the ones that have the search.
		const id = await agent.as(OWNER).start({ text: "make a plan", files: [] }, "search-restart", "en");
		await addDictionary(agent, {});
		const begun = await agent.as(OWNER).get(id);
		assert.ok(begun);
		assert.ok(!(await requestOf(begun)).tools.includes(TOOL_SEARCH_TOOL), "it began without the search");
		const chat = (await agent.as(OWNER).list("en")).find((other) => other.id === id);
		assert.equal(chat?.running, true, "its run is still under way");
		await agent.close();

		agent = await openAgent();
		const resumed = await agent.as(OWNER).get(id);
		assert.ok(resumed);
		await lastAnswer(agent, OWNER, id);
		const { tools, sections } = await requestOf(resumed);
		assert.ok(tools.includes(TOOL_SEARCH_TOOL), "its next steps have the search, without a new message");
		assert.match(sections["tool-search"] ?? "", /\(word: dictionary\d*\)/);
	} finally {
		await removeAll(agent);
		await agent.close();
	}
});

test("a found tool is still offered after a compaction, and in a branch that starts after the search", async () => {
	const agent = await openAgent();
	try {
		const id = await addDictionary(agent, {});
		const lookup = `mcp__${id}__lookup_word`;
		const me = agent.as(OWNER);
		const { conversation } = await ask(agent, OWNER, "look up cat");
		await say(agent, OWNER, conversation, "hello again");
		const entries = (await conversation.entries({ order: "ascending" }, 200, undefined, context)).items;
		const again = entries.find((entry) => (entry.data as { text?: string } | undefined)?.text === "hello again");
		const found = entries.findLast((entry) => entry.kind === "pi.assistant" && entry.id < (again?.id ?? 0));
		assert.ok(again && found);

		// A branch from the answer that followed the search: the tool is there with no new search.
		const branch = await me.get(await me.branch(conversation, found.id));
		assert.ok(branch);
		assert.match(
			await say(agent, OWNER, branch, "look up bird"),
			/The dictionary says: Faux lookup_word: \{"word":"bird"\}/,
		);
		assert.deepEqual(names(await callsOf(branch)), [TOOL_SEARCH_TOOL, lookup, lookup], "the branch searched no more");

		// The search and its result are summarized away: the tool is still offered.
		await conversation.commit(
			(tx) =>
				tx.appendEntry(CompactionEntry, conversation.id, {
					model: [{ role: "user", content: "Summary: a word was looked up.", timestamp: Date.now() }],
					head: again.id,
					data: { reason: "manual" },
				}),
			context,
		);
		assert.match(
			await say(agent, OWNER, conversation, "look up dog"),
			/The dictionary says: Faux lookup_word: \{"word":"dog"\}/,
		);
		assert.deepEqual(names(await callsOf(conversation)), [TOOL_SEARCH_TOOL, lookup, lookup], "no new search");
		assert.ok((await requestOf(conversation)).tools.includes(lookup));
	} finally {
		await removeAll(agent);
		await agent.close();
	}
});

test("switching a connector off takes its tools away, and the search with them when no other is on; back on, the tools already found are back", async () => {
	const agent = await openAgent();
	try {
		const id = await addDictionary(agent, {});
		const other = await addDictionary(agent, { label: "Lexicon" });
		const lookup = `mcp__${id}__lookup_word`;
		const me = agent.as(OWNER);
		const { conversation } = await ask(agent, OWNER, "look up cat");
		const listed = async () =>
			[...((await requestOf(conversation)).sections["tool-search"] ?? "").matchAll(/\(word: ([a-z0-9]+)\)/g)].map(
				(match) => match[1],
			);
		assert.deepEqual(await listed(), [id, other]);

		// The search found the other connector's tools that match too.
		const of = (connector: string, tools: readonly string[]) =>
			tools.filter((name) => name.startsWith(`mcp__${connector}__`));
		let request = await requestOf(conversation);
		assert.equal(of(id, request.tools).length, 3);
		assert.ok(of(other, request.tools).length > 0);

		// Off: its tools leave, the found ones too; the search stays for the other connector, which alone is listed.
		assert.equal(await me.connectors.toggle(conversation.id, id, false), true);
		await say(agent, OWNER, conversation, "hello");
		request = await requestOf(conversation);
		assert.deepEqual(of(id, request.tools), []);
		assert.ok(of(other, request.tools).length > 0);
		assert.ok(request.tools.includes(TOOL_SEARCH_TOOL));
		assert.deepEqual(await listed(), [other]);

		// The other off too: no search tool, and no section.
		await me.connectors.toggle(conversation.id, other, false);
		await say(agent, OWNER, conversation, "hello");
		request = await requestOf(conversation);
		assert.deepEqual(ofDictionary(request.tools), []);
		assert.ok(!request.tools.includes(TOOL_SEARCH_TOOL), "the search tool goes with the last added connector");
		assert.equal(request.sections["tool-search"], undefined);

		// Back on: the tool found before is offered again, with no new search.
		await me.connectors.toggle(conversation.id, id, true);
		assert.match(
			await say(agent, OWNER, conversation, "look up dog"),
			/The dictionary says: Faux lookup_word: \{"word":"dog"\}/,
		);
		assert.deepEqual(names(await callsOf(conversation)), [TOOL_SEARCH_TOOL, lookup, lookup], "found once");
		request = await requestOf(conversation);
		assert.ok(request.tools.includes(TOOL_SEARCH_TOOL) && request.tools.includes(lookup));
		assert.deepEqual(of(other, request.tools), [], "the other is still off");

		// The connectors removed: the search they left in the conversation goes at its next message.
		await removeAll(agent);
		await say(agent, OWNER, conversation, "hello");
		assert.ok(!(await requestOf(conversation)).tools.includes(TOOL_SEARCH_TOOL));
	} finally {
		await removeAll(agent);
		await agent.close();
	}
});

test("a conversation with no added connector on has no search tool and no such section", async () => {
	const agent = await openAgent();
	try {
		const stored = async (conversation: Conversation) =>
			conversation.commit(async (tx) => JSON.parse(JSON.stringify(await tx.doc(AgentDoc, conversation.id))), context);
		const without = async (conversation: Conversation, what: string) => {
			const request = await requestOf(conversation);
			assert.ok(!request.tools.includes(TOOL_SEARCH_TOOL), `no search tool ${what}`);
			assert.equal(request.sections["tool-search"], undefined, `no section ${what}`);
			assert.deepEqual(ofDictionary(request.tools), []);
		};

		// No connector at all: the conversation's agent is what it was, with nothing selected or filtered.
		const bare = await ask(agent, OWNER, "hello");
		await without(bare.conversation, "with no connector");
		const agentOf = await stored(bare.conversation);
		assert.equal(agentOf.extensions, undefined);
		assert.equal(agentOf.modelTools, undefined);

		// A connector its person has off.
		const id = await addDictionary(agent, {});
		await agent.as(OWNER).connectors.choose(id, false);
		await without((await ask(agent, OWNER, "hello")).conversation, "with the connector off");

		// A connector on, with every tool on the owner's Never: there is nothing to find.
		await agent.as(OWNER).connectors.choose(id, true);
		const catalogOf = agent.as(OWNER).catalog;
		assert.ok(catalogOf);
		await catalogOf.update(id, { modes: { lookup_word: "never", save_word: "never", send_postcard: "never" } });
		await without((await ask(agent, OWNER, "hello")).conversation, "with every tool on Never");
	} finally {
		await removeAll(agent);
		await agent.close();
	}
});

test("a tool a search found stays offered when its person turns another one off for themselves", async () => {
	const agent = await openAgent();
	try {
		const id = await addDictionary(agent, { personal: true });
		const [lookup, save, postcard] = ["lookup_word", "save_word", "send_postcard"].map((tool) => `mcp__${id}__${tool}`);
		assert.ok(lookup && save && postcard);
		const ann = agent.as(ANN);
		await ann.connectors.saveKey(id, "ann-key");
		const { conversation, answer } = await ask(agent, ANN, "look up cat");
		assert.match(answer, /The dictionary says/);
		const filter = async () =>
			conversation.commit(
				async (tx) => JSON.parse(JSON.stringify((await tx.doc(AgentDoc, conversation.id)).modelTools ?? null)),
				context,
			);
		const offered = async () =>
			(await conversation.agent(context)).tools.map((tool) => tool.name).filter((name) => name.startsWith("mcp__"));
		assert.deepEqual(await filter(), { add: [lookup, save, postcard] }, "the search loaded all three");

		await ann.connectors.setMode(id, save, "never");
		assert.match(
			await say(agent, ANN, conversation, "look up dog"),
			/The dictionary says: Faux lookup_word: \{"word":"dog"\}/,
		);
		assert.deepEqual(await filter(), { remove: [save], add: [lookup, save, postcard] }, "the found tools are kept");
		assert.deepEqual(await offered(), [lookup, postcard], "all but the one she turned off");
		assert.deepEqual(names(await callsOf(conversation)), [TOOL_SEARCH_TOOL, lookup, lookup], "no new search");

		// Back to the owner's mode: it is offered again, found as it was.
		await ann.connectors.setMode(id, save, undefined);
		await say(agent, ANN, conversation, "hello");
		assert.deepEqual(await filter(), { add: [lookup, save, postcard] });
		assert.deepEqual(await offered(), [lookup, save, postcard]);
	} finally {
		await removeAll(agent);
		await agent.close();
	}
});

/** A reviewed tool of the faux dictionary. */
const reviewedTool = (name: string, mode: Mode, description = `Does ${name}.`): EntryWithModes["tools"][number] => ({
	name,
	description,
	inputSchema: { type: "object", properties: { word: { type: "string" } } },
	mode,
});

/** A catalog entry at the faux key server with `tools`, each person's or the family's as `rest` says. */
function entry(id: string, tools: EntryWithModes["tools"], rest: Partial<EntryWithModes>): EntryWithModes {
	return {
		id,
		label: id,
		sentence: "Words.",
		address: DEV_KEY_ADDRESS,
		on: true,
		tools,
		guidance: GUIDANCE,
		by: OWNER,
		at: 1,
		...rest,
	};
}

/** The catalog with `entries` at the faux key server, the host and the connectors on a fresh Harness, for `use`. */
async function withDictionary(entries: EntryWithModes[], use: (fixture: Connectors) => Promise<void>): Promise<void> {
	const server = devKeyFetch();
	const reach = {
		entries,
		fetchFor: (address: string) => (address === DEV_KEY_ADDRESS ? server : undefined),
		signInFetch: server,
		now: () => 1_000,
	};
	await withConnectors(reach, use);
}

/** Ann's conversation on the fixture's Harness. */
async function annsConversation(fixture: Connectors): Promise<Conversation> {
	const conversation = await fixture.harness.conversation(fixture.conversations.ann, context);
	assert.ok(conversation);
	return conversation;
}

test("a catalog connector's tools are deferred, the family's and each person's, under the approvals too; one on the owner's Never is in no search", async () => {
	const tools = [
		reviewedTool("lookup_word", "always"),
		reviewedTool("save_word", "ask"),
		reviewedTool("drop_word", "never"),
	];
	const entries = [entry("dict", tools, { personalKey: DEV_KEY_HEADER }), entry("fam", tools, {})];
	await withDictionary(entries, async (fixture) => {
		const installed = fixture.registry.snapshot();
		for (const id of ["dict", "fam"]) {
			const registered = installed.extension(`mcp-${id}`)?.tools ?? [];
			assert.equal(registered.length, 3);
			assert.ok(
				registered.every((tool) => tool.deferred === true),
				`every tool of ${id} is deferred`,
			);
		}
		const agent = await (await annsConversation(fixture)).agent(context);
		assert.deepEqual(
			agent.tools.map((tool) => tool.name),
			[],
			"none is offered before a search",
		);
		assert.deepEqual(
			agent.deferred.map((tool) => tool.name),
			["mcp__dict__lookup_word", "mcp__dict__save_word", "mcp__fam__lookup_word", "mcp__fam__save_word"],
			"a search may find the ones the model may call: the approvals' wrap keeps them deferred, and leaves out Never",
		);
	});
});

test("Pi Durable's own search would load a tool its person turned off and take it out of the filter; the app's does neither", async () => {
	const lookup = "mcp__dict__lookup_word";
	const save = "mcp__dict__save_word";
	const tools = [
		reviewedTool("lookup_word", "always", "Looks up a word."),
		reviewedTool("save_word", "always", "Saves a word."),
	];
	const filterAfter = async (fixture: Connectors) => {
		await fixture.owned.saveKey(ANN, "dict", "ann-key");
		await ownModes({ harness: fixture.harness, context, settable })(ANN).setMode("dict", lookup, "never");
		await fixture.keeper.sync(fixture.conversations.ann);
		const conversation = await annsConversation(fixture);
		assert.deepEqual((await fixture.harness.snapshot(AgentDoc, conversation.id, context))?.modelTools, {
			remove: [lookup],
		});
		// The Harness lists it among the tools a search loads, though its conversation leaves it out.
		const agent = await conversation.agent(context);
		assert.ok(agent.deferred.some((tool) => tool.name === lookup));
		assert.ok(!agent.tools.some((tool) => tool.name === lookup));
		await conversation.configure({ model: FAUX }, context);
		const submission = await conversation.submit({ type: "input", content: "look up cat" }, context);
		await submission.wait(context);
		const calls = await callsOf(conversation);
		return { filter: (await fixture.harness.snapshot(AgentDoc, conversation.id, context))?.modelTools, calls };
	};

	await withDictionary([entry("dict", tools, { personalKey: DEV_KEY_HEADER })], async (fixture) => {
		fixture.registry.install(createToolSearchExtension());
		const { filter, calls } = await filterAfter(fixture);
		assert.deepEqual(filter, { add: [lookup, save] }, "loaded, and no longer left out");
		assert.match(calls[0]?.result ?? "", new RegExp(`- ${lookup}:`));
		assert.match(calls[1]?.result ?? "", /turned this tool off for themselves/, "only its call still refuses it");
	});

	await withDictionary([entry("dict", tools, { personalKey: DEV_KEY_HEADER })], async (fixture) => {
		fixture.registry.install(toolSearchExtension(() => fixture.host.state(), fixture.offered));
		const { filter, calls } = await filterAfter(fixture);
		assert.deepEqual(filter, { remove: [lookup], add: [save] }, "still left out, and not loaded");
		assert.deepEqual(names(calls), [TOOL_SEARCH_TOOL, lookup]);
		assert.doesNotMatch(calls[0]?.result ?? "", new RegExp(lookup), "the search does not name it");
		assert.match(calls[1]?.result ?? "", /is not available/);
		assert.doesNotMatch(calls[1]?.result ?? "", new RegExp(TOOL_SEARCH_TOOL), "its call is not sent to the search");
	});
});

test("a search gives as many tools as asked for, past the ones its person turned off", async () => {
	const tools = Array.from({ length: 12 }, (_, i) => reviewedTool(`tool_${i}`, "always", "Does a thing."));
	await withDictionary([entry("dict", tools, { personalKey: DEV_KEY_HEADER })], async (fixture) => {
		await fixture.owned.saveKey(ANN, "dict", "ann-key");
		const own = ownModes({ harness: fixture.harness, context, settable })(ANN);
		for (const hidden of [0, 1, 2]) {
			await own.setMode("dict", `mcp__dict__tool_${hidden}`, "never");
		}
		await fixture.keeper.sync(fixture.conversations.ann);
		const conversation = await annsConversation(fixture);
		const search = toolSearchExtension(() => fixture.host.state(), fixture.offered).tools?.[0];
		assert.ok(search);
		assert.equal(search.name, TOOL_SEARCH_TOOL);
		assert.doesNotMatch(search.description, /BM25|MCP|deferred/, "in plain words");
		const api = {
			conversationId: conversation.id,
			agent: () => conversation.agent(context),
			snapshot: fixture.harness.snapshot.bind(fixture.harness),
		} as unknown as ToolExecutionApi;
		const loaded = async (args: { query: string; limit?: number }) => {
			const result = await search.execute(args as never, api, context);
			assert.ok(!("kind" in result && result.kind !== undefined));
			return { loaded: (result.details as { loaded: string[] }).loaded, add: result.control?.addTools };
		};
		// The connector's word alone ties across its tools: the first eight in the list's order, the hidden ones skipped.
		const eight = await loaded({ query: "dict" });
		const expected = Array.from({ length: 8 }, (_, i) => `mcp__dict__tool_${i + 3}`);
		assert.deepEqual(eight.loaded, expected);
		assert.deepEqual(eight.add, expected);
		assert.deepEqual((await loaded({ query: "dict", limit: 2 })).loaded, expected.slice(0, 2));
		// A hidden tool's own name finds nothing of it.
		assert.ok(!(await loaded({ query: "mcp__dict__tool_1" })).loaded.includes("mcp__dict__tool_1"));
		// Any other's whole name finds it alone, though every tool's name shares words with it.
		assert.deepEqual(await loaded({ query: " mcp__dict__tool_9 " }), {
			loaded: ["mcp__dict__tool_9"],
			add: ["mcp__dict__tool_9"],
		});
		// Found already, its name loads nothing else, and the answer says to call it.
		await fixture.harness.commit(async (tx) => {
			const stored = await tx.doc(AgentDoc, conversation.id);
			const filter = stored.modelTools;
			assert.ok(filter !== undefined && !Array.isArray(filter));
			filter.add = ["mcp__dict__tool_9"];
		}, context);
		const again = await search.execute({ query: "mcp__dict__tool_9" } as never, api, context);
		assert.ok(!("kind" in again && again.kind !== undefined));
		assert.equal(again.control, undefined, "nothing loaded");
		assert.equal(contentText(again.output ?? []), "You have mcp__dict__tool_9 already: call it.");
	});
});

test("the app's search never finds the tools of a routine's run, though they wait to be loaded as a connector's do", async () => {
	const routines = routinesExtension(
		{
			timeZone: "UTC",
			now: Date.now,
			placeOf: async () => ({ audience: { family: true }, project: undefined, shared: true, run: false }),
			projectsFor: async () => () => undefined,
			waitsOnAnswer: async () => false,
			allowed: async () => undefined,
		},
		{ tasks: [], carryOut: async () => ({}) },
	);
	const runTools = (routines.tools ?? []).filter((tool) => tool.deferred === true);
	assert.deepEqual(names(runTools), RUN_TOOLS);
	await withDictionary([entry("dict", [reviewedTool("lookup_word", "always")], {})], async (fixture) => {
		const conversation = await annsConversation(fixture);
		const agent = await conversation.agent(context);
		const search = toolSearchExtension(() => fixture.host.state(), fixture.offered).tools?.[0];
		assert.ok(search);
		const api = {
			conversationId: conversation.id,
			agent: async () => ({ ...agent, deferred: [...runTools, ...agent.deferred] }),
			snapshot: fixture.harness.snapshot.bind(fixture.harness),
		} as unknown as ToolExecutionApi;
		for (const [query, found] of [
			["schedule_pause", []],
			["nothing_to_report", []],
			["this scheduled run, nothing to report", []],
			["lookup_word", ["mcp__dict__lookup_word"]],
		] as const) {
			const result = await search.execute({ query } as never, api, context);
			assert.ok(!("kind" in result && result.kind !== undefined));
			assert.deepEqual(result.control?.addTools ?? [], found, query);
		}
	});
});
