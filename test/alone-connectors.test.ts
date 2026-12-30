// The connectors on Pi Durable, with none of the app: a server someone adds is read, reviewed and kept, its tools come
// to the conversations that have it on, found by a search, and leave them when it is switched off or removed. Who
// allows a tool's calls is the app's to say: here, everyone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { defineExtension } from "@earendil-works/pi-durable";
import { catalog } from "../src/extensions/connectors/catalog.ts";
import { connectorHost } from "../src/extensions/connectors/connector-host.ts";
import { forgetSignIns } from "../src/extensions/connectors/connector-model.ts";
import { connectors } from "../src/extensions/connectors/connectors.ts";
import type { ConnectorsNeeds, ReadForReview } from "../src/extensions/connectors/connectors-needs.ts";
import { TOOL_SEARCH_TOOL, toolSearchExtension } from "../src/extensions/connectors/tool-search.ts";
import type { McpConnection } from "../src/shared/mcp-connection.ts";
import { alone, textOf } from "./alone-fixture.ts";

const ANN = "ann@family";
const PLANT = "mcp__garden__plant";
const BURN = "mcp__garden__burn";

/** A server made up here: one tool plants, the other burns. */
const garden = async (): Promise<McpConnection> => ({
	instructions: "Plant in spring.",
	listTools: async () => [
		{ name: "plant", description: "Plants a seed.", inputSchema: { type: "object" } },
		{
			name: "burn",
			description: "Burns a bed.",
			inputSchema: { type: "object" },
			annotations: { destructiveHint: true },
		},
	],
	callTool: async (name, args) => ({ content: [{ type: "text", text: `${name}: ${JSON.stringify(args)}` }] }),
	close: async () => {},
});

async function assistant() {
	const app = await alone([]);
	const { harness, registry } = app;
	/** What was proposed for each tool of a server read. */
	const proposed: ReadForReview["proposed"][] = [];
	const needs: ConnectorsNeeds = {
		builtIn: [],
		head: [],
		tail: [],
		extras: {},
		approvals: () => defineExtension({ name: "gate" }),
		readModes: async () => {},
		modeless: [],
		accounts: async () => new Map(),
		setLabel: () => {},
		nameTools: () => {},
		clientName: () => "Gardener",
		handsOutAccess: () => false,
		offered: () => true,
		turnedOff: async () => false,
		keepReview: async (read) => {
			proposed.push(read.proposed);
			await harness.commit(read.keep, context);
		},
		audienceOf: async () => ({ owner: ANN, shared: false }),
		isShared: async () => false,
		personOf: async () => ANN,
		connectionFor: () => garden,
		fetchFor: () => undefined,
		signInFetchFor: () => assert.fail("nobody signs in here"),
		tidy: async () => undefined,
	};
	const host = connectorHost({
		...needs,
		registry,
		signIns: () => assert.fail("nobody signs in here"),
		personalKeyOf: async () => undefined,
		forgetPersonalKey: async () => false,
		isConnected: async () => false,
	});
	registry.install(toolSearchExtension(() => host.state(), needs.offered));
	const owned = catalog({ ...needs, harness, context, now: () => 1, read: host.read, signIn: () => "noAppUrl" });
	const keeper = connectors({
		...needs,
		harness,
		context,
		byName: (name) => registry.snapshot().extension(name),
		defaults: () => new Set(host.defaults().map(({ name }) => name)),
		catalog: () => host.state(),
		hasKey: (id) => host.keyOf(id) !== "none",
	});
	return {
		...app,
		proposed,
		owned,
		keeper,
		/** Installs what the catalog says now, then has the conversation follow it. */
		async follow() {
			await host.refresh(harness, context);
			await keeper.sync(app.root.id);
		},
		close: async () => {
			await host.close();
			await app.close();
		},
	};
}

test("a server someone adds is reviewed, then its tools are found and called, until it is switched off or removed", async () => {
	const app = await assistant();
	const { harness, owned, root } = app;
	const review = await owned.propose(ANN, {
		label: "Garden",
		sentence: "The garden's beds.",
		address: "https://garden.example/mcp",
	});
	assert.deepEqual(app.proposed, [{ [PLANT]: "auto", [BURN]: "ask" }], "what it says of each tool is proposed on");
	await app.follow();
	assert.doesNotMatch(await app.ask(), /garden/i, "nothing of it before a yes");

	const { entry } = await harness.commit((tx) => owned.confirm(tx, ANN, review, { sentence: "yours" }), context);
	assert.equal(entry.id, "garden");
	await app.follow();
	const found: string[] = [];
	await app.send([
		({ messages }) => {
			assert.match(JSON.stringify(messages), /The garden's beds/);
			return fauxAssistantMessage(fauxToolCall(TOOL_SEARCH_TOOL, { query: "plant burn garden" }), {
				stopReason: "toolUse",
			});
		},
		({ messages }) => {
			found.push(textOf(messages.findLast((message) => message.role === "toolResult") ?? assert.fail()));
			return fauxAssistantMessage(fauxToolCall(PLANT, { seed: "bean" }), { stopReason: "toolUse" });
		},
		({ messages }) => {
			found.push(textOf(messages.findLast((message) => message.role === "toolResult") ?? assert.fail()));
			return fauxAssistantMessage("Done.");
		},
	]);
	assert.match(found[0] ?? "", new RegExp(PLANT));
	assert.equal(found[1], 'plant: {"seed":"bean"}');

	const offered = async () =>
		(await root.agent(context)).tools.map(({ name }) => name).filter((name) => name === PLANT);
	assert.deepEqual(await offered(), [PLANT]);
	const ann = app.keeper.of(ANN);
	assert.equal(await ann.toggle(root.id, "garden", false), true);
	assert.deepEqual(await offered(), [], "switched off here");
	await ann.toggle(root.id, "garden", true);
	assert.deepEqual(await offered(), [PLANT], "still found, once it is back on");

	await harness.commit(async (tx) => {
		await owned.remove(tx, "garden");
		await forgetSignIns(tx, "garden");
	}, context);
	await app.follow();
	assert.deepEqual(await offered(), []);
	assert.deepEqual((await owned.state()).retired, ["garden"], "its id is never given again");
	await app.close();
});
