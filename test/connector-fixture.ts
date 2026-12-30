// The connectors' catalog, its host and the connectors' switches on a fresh Harness, as the tests of a connector each
// person's build them: three conversations, Ann's, Bob's and one shared with the family, whose calls carry nobody's
// sign-in or key; a call of a catalog connector's tool in one of them; and what a catalog's refusal names. It imports
// the app's modules, which read their settings as they load: a test that sets some imports it after, with `await
// import`.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
	AgentDoc,
	type ConversationId,
	createRegistry,
	Harness,
	type Registry,
	type ToolRegistration,
} from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { McpFetch } from "@earendil-works/pi-mcp";
import { buildModels } from "../src/agent/build-models.ts";
import { FAUX_MODELS } from "../src/config.ts";
import { approvalExtension } from "../src/extensions/approvals/modes.ts";
import { CatalogError } from "../src/extensions/connectors/catalog-model.ts";
import { connectorHost } from "../src/extensions/connectors/connector-host.ts";
import {
	connectedIn,
	forgetPersonalKey,
	personalKeyIn,
	SignInsDoc,
} from "../src/extensions/connectors/connector-model.ts";
import { connectors } from "../src/extensions/connectors/connectors.ts";
import { signIns } from "../src/extensions/connectors/signin.ts";
import { mcpToolName } from "../src/shared/mcp-names.ts";
import { sealer } from "../src/shared/seal.ts";
import {
	addEntries,
	connectorNeeds,
	type EntryWithModes,
	modesOf,
	type OwnedCatalog,
	ownedCatalog,
} from "./catalog-fixture.ts";
import { gatedCalls } from "./gated-calls.ts";

/** The app's address, where a sign-in comes back. */
export const APP = "http://127.0.0.1:8765";
export const OWNER = "me@localhost";
export const ANN = "ann@family";
export const BOB = "bob@family";

/** Whose a conversation is: Ann's, Bob's, or shared with the family. */
export type Whose = "ann" | "bob" | "shared";

/** How the servers are reached, and the clock of the catalog and the sign-ins. */
type Reach = {
	/** The catalog's entries from the start. */
	entries?: EntryWithModes[];
	/** How requests to a catalog address leave instead of `publicFetch`. */
	fetchFor(address: string): McpFetch | undefined;
	/** How a sign-in's requests leave. */
	signInFetch: McpFetch;
	/** APP_URL: without it, nobody can sign in. */
	appUrl?: string;
	now(): number;
	/** How long checking a person's key that its server refused may take, when not the host's own default. */
	keyCheckMs?: number;
};

export type Connectors = {
	harness: Harness;
	registry: Registry<ToolRegistration>;
	host: ReturnType<typeof connectorHost>;
	owned: OwnedCatalog;
	/** Whether the owner lets the model call tool `name` (`offered` in `connectors-needs.ts`). */
	offered(name: string): boolean;
	signing: ReturnType<typeof signIns>;
	keeper: ReturnType<typeof connectors>;
	seal: ReturnType<typeof sealer>;
	/** The three conversations: Ann's, Bob's and the shared one. */
	conversations: Record<Whose, ConversationId>;
	/**
	 * Call tool `tool` of connector `id` with `args` in `whose` conversation: its text, whether it failed, its details.
	 */
	call(
		id: string,
		tool: string,
		whose: Whose,
		args?: Record<string, unknown>,
	): Promise<{ text: string; isError: boolean; details: unknown }>;
	/** The extensions `whose` conversation adds to the host's, once its connectors were synced. */
	added(whose: Whose): Promise<string[]>;
};

/** The catalog with `reach`'s entries, the host and the connectors on a fresh Harness, for `use`. */
export async function withConnectors(reach: Reach, use: (fixture: Connectors) => Promise<void>): Promise<void> {
	const registry = createRegistry();
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels(FAUX_MODELS).models, registry },
		context,
	);
	const open = () =>
		harness.commit(async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id, context);
	const conversations: Record<Whose, ConversationId> = { ann: await open(), bob: await open(), shared: await open() };
	// Whose sign-in or key a call carries: nobody's in a shared conversation.
	const people = new Map([
		[conversations.ann, ANN],
		[conversations.bob, BOB],
	]);
	const personOf = async (id: ConversationId) => people.get(id);
	const seal = sealer(randomBytes(32));
	const calling = gatedCalls(() => harness);
	const modes = modesOf();
	const needs = connectorNeeds(() => harness, modes, {
		approvals: (tools, setByEach) =>
			approvalExtension({
				tools,
				rules: {},
				mode: modes.mode,
				asksWhen: () => undefined,
				personOf,
				setByEach,
				judge: async () => undefined,
				asked: calling.asked,
			}),
		personOf,
		isShared: async (_tx, id) => id === conversations.shared,
		audienceOf: async (id) => ({ owner: (await personOf(id)) ?? ANN, shared: id === conversations.shared }),
		fetchFor: reach.fetchFor,
		signInFetchFor: () => reach.signInFetch,
	});
	const signing = signIns({
		...needs,
		harness,
		context,
		sealer: seal,
		...(reach.appUrl === undefined ? {} : { appUrl: reach.appUrl }),
		now: reach.now,
	});
	const host = connectorHost({
		...needs,
		registry,
		sealer: seal,
		signIns: () => signing,
		personalKeyOf: async (person, connector) =>
			personalKeyIn(await harness.snapshot(SignInsDoc, context), person, connector),
		forgetPersonalKey: (person, connector, sealed) =>
			harness.commit((tx) => forgetPersonalKey(tx, person, connector, sealed), context),
		...(reach.keyCheckMs === undefined ? {} : { keyCheckMs: reach.keyCheckMs }),
		isConnected: async (person, connector) =>
			connectedIn(await harness.snapshot(SignInsDoc, context), person, connector),
	});
	await harness.commit((tx) => addEntries(tx, reach.entries ?? []), context);
	await host.refresh(harness, context);
	const owned = ownedCatalog({
		needs,
		harness,
		sealer: seal,
		now: reach.now,
		read: (address, as, id) => host.read(address, as, id),
		signIn: () => signing.problem(),
		changed: () => host.refresh(harness, context),
	});
	const keeper = connectors({
		...needs,
		harness,
		context,
		byName: (name) => registry.snapshot().extension(name),
		defaults: () => new Set(host.defaults().map((extension) => extension.name)),
		catalog: () => host.state(),
		hasKey: (id) => host.keyOf(id) !== "none",
	});
	try {
		await use({
			harness,
			registry,
			host,
			owned,
			offered: needs.offered,
			signing,
			keeper,
			seal,
			conversations,
			async call(id, tool, whose, args = {}) {
				const registered = registry
					.snapshot()
					.extension(`mcp-${id}`)
					?.tools?.find((listed) => listed.name === mcpToolName(id, tool));
				assert.ok(registered, `the ${tool} tool of the ${id} connector is installed`);
				const result = await registered.execute(args, { conversationId: conversations[whose] } as never, context);
				const text = (result.output as { text?: string }[]).map((part) => part.text ?? "").join("");
				return { text, isError: result.isError === true, details: result.details };
			},
			async added(whose) {
				const id = conversations[whose];
				await keeper.sync(id);
				const stored = (await harness.snapshot(AgentDoc, id, context))?.extensions;
				return stored === null || stored === undefined || Array.isArray(stored) ? [] : [...(stored.add ?? [])];
			},
		});
	} finally {
		await host.close();
		await harness.close(context);
	}
}

/** The problem a CatalogError rejection names. */
export async function problemOf(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
	} catch (error) {
		return error instanceof CatalogError ? error.problem : String(error);
	}
	return "kept";
}
