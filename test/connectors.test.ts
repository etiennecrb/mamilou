// Connectors: a conversation has a connector by its own switch, else its person's choice, else on; its agent follows
// that before each message, keeping the library's switch and the extension of a run; Settings and the composer
// show a switch for each connector that is set up, and say when one is not.
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
	AgentDoc,
	type ConversationId,
	createRegistry,
	defineExtension,
	type Extension,
	Harness,
} from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { Agent } from "../src/agent/agent.ts";
import { buildModels } from "../src/agent/build-models.ts";
import { extensionsOf, toolLabelKey } from "../src/agent/built-in-connectors.ts";
import { assistantExtension } from "../src/agent/tools.ts";
import { FAUX_MODELS } from "../src/config.ts";
import { calendarExtension } from "../src/extensions/calendar/calendar.ts";
import type { CatalogState } from "../src/extensions/connectors/catalog-model.ts";
import {
	type ConnectorSetting,
	connectorOn,
	SignInsDoc,
	Switches,
} from "../src/extensions/connectors/connector-model.ts";
import { connectors, reselect } from "../src/extensions/connectors/connectors.ts";
import { NotYours } from "../src/extensions/conversations/conversations.ts";
import { mapExtension } from "../src/extensions/maps/map.ts";
import { offerRunTools, RUN_TOOLS } from "../src/extensions/routines/routines.ts";
import { createApp } from "../src/server/app.tsx";
import { mcpExtensionName } from "../src/shared/mcp-names.ts";
import { Composer } from "../src/ui/composer.tsx";
import { SettingsDialog } from "../src/ui/settings.tsx";
import { toolLabel } from "../src/ui/tool-name.ts";
import { BUILT_IN } from "./catalog-fixture.ts";

const html = async (node: { toString(): string | Promise<string> }) => String(await node.toString());

const web = defineExtension({ name: "mcp-exa" });
const maps = defineExtension({ name: "mcp-maps" });
const map = defineExtension({ name: "maps" });
const library = defineExtension({ name: "library" });
/** The extension of a connector the owner added. */
const dictionary = defineExtension({ name: "mcp-dictionary" });
const all = [web, maps, map, library, dictionary];
const byName = (name: string) => all.find((extension) => extension.name === name);
/** The host's default list: every one but the added connector's, which a conversation adds while it is on. */
const defaults = new Set(["mcp-exa", "mcp-maps", "maps", "library"]);

test("a conversation has a connector by its own switch, else its person's choice, else on", () => {
	const choices = { people: { "ann@family": { web: false } } };
	assert.equal(connectorOn("web", undefined, undefined, "ann@family"), true, "nobody chose: on");
	assert.equal(connectorOn("web", undefined, choices, "ann@family"), false, "the person turned it off");
	assert.equal(connectorOn("web", undefined, choices, "bob@family"), true, "another person's choice is theirs");
	assert.equal(connectorOn("web", { connectors: { web: true } }, choices, "ann@family"), true, "its own switch wins");
	assert.equal(connectorOn("maps", { connectors: { web: true } }, choices, "ann@family"), true);
	assert.equal(connectorOn("toString", undefined, choices, "ann@family"), true, "no inherited key counts as a choice");
});

/** A selection change by its extensions' names, to compare. */
function namesOf(change: ReturnType<typeof reselect>) {
	if (change === undefined || change === null) {
		return change;
	}
	const edit = change as { add?: readonly Extension[]; remove?: readonly Extension[] };
	return { add: (edit.add ?? []).map((e) => e.name), remove: (edit.remove ?? []).map((e) => e.name) };
}

test("a selection change removes a default extension when off and adds another when on, keeping every other choice", () => {
	const stored = { add: ["mcp-dictionary"], remove: ["library"] };
	assert.deepEqual(
		namesOf(reselect(stored, new Map([[web, false]]), defaults, byName)),
		{ add: ["mcp-dictionary"], remove: ["library", "mcp-exa"] },
		"the added connector's extension and the library's switch stay",
	);
	assert.equal(reselect(stored, new Map([[library, false]]), defaults, byName), undefined, "already so: no change");
	assert.equal(reselect({ remove: ["mcp-exa"] }, new Map([[web, true]]), defaults, byName), null, "nothing left");
	assert.deepEqual(
		namesOf(reselect(stored, new Map([[dictionary, false]]), defaults, byName)),
		{ add: [], remove: ["library"] },
		"the added connector turned off keeps the library's switch",
	);
});

test("the list names each connector's extensions as the app installs them", async () => {
	const calendar = calendarExtension({
		client: () => undefined,
		timeZone: "UTC",
		allowed: async () => undefined,
	});
	assert.deepEqual(extensionsOf("web"), [mcpExtensionName("exa")]);
	assert.deepEqual(extensionsOf("maps"), [mcpExtensionName("maps"), mapExtension().name]);
	assert.deepEqual(extensionsOf("calendar"), [calendar.name]);
	assert.deepEqual(extensionsOf("nope"), []);
});

test("every built-in connector's tools keep the interface's copy in both languages", () => {
	for (const connector of BUILT_IN) {
		for (const tool of connector.tools) {
			assert.ok(toolLabelKey(tool) !== undefined, tool);
		}
	}
	assert.equal(toolLabel("en", "mcp__exa__web_search_exa"), "Searching the web");
	assert.notEqual(toolLabel("fr", "calendar_events"), toolLabel("en", "calendar_events"));
	assert.equal(toolLabelKey("current_time"), "toolCurrentTime", "the app's own tools are still named");
	assert.equal(toolLabelKey("mcp__other__tool"), undefined, "a tool nobody names is the model's to name");
});

/**
 * A Harness with `installed` (by default the web's and Maps' extensions, the library's and an added connector's),
 * conversations owned by `owners`, and the connectors' keeper.
 */
async function withConnectors(
	owners: Map<ConversationId, string>,
	use: (harness: Harness, keeper: ReturnType<typeof connectors>) => Promise<void>,
	installed: readonly Extension[] = all,
	catalogState?: CatalogState,
) {
	const registry = createRegistry();
	for (const extension of installed) {
		registry.install(extension);
	}
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels(FAUX_MODELS).models, registry, settings: { extensions: [web, maps, map, library] } },
		context,
	);
	const keeper = connectors({
		harness,
		context,
		defaults: () => defaults,
		catalog: () => catalogState,
		hasKey: (id) => id === "maps",
		builtIn: BUILT_IN,
		offered: () => true,
		turnedOff: async () => false,
		isShared: async (_tx, id) => shared.has(id),
		byName: (name) => registry.snapshot().extension(name),
		// Conversations are Ann's unless `owners` says otherwise; another reader of one not `shared` is refused, as
		// `readThread` does.
		audienceOf: async (id: ConversationId, reader?: string) => {
			const owner = owners.get(id) ?? "ann@family";
			if (reader !== undefined && reader !== owner && !shared.has(id)) {
				throw new NotYours(`conversation ${id} is not one ${reader} reads`);
			}
			return { owner, shared: shared.has(id) };
		},
	});
	try {
		await use(harness, keeper);
	} finally {
		await harness.close(context);
	}
}

/** The conversations shared with the family, which anyone reads. */
const shared = new Set<ConversationId>();

const conversation = (harness: Harness) =>
	harness.commit(async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id, context);

const removed = async (harness: Harness, id: ConversationId) => {
	const stored = (await harness.snapshot(AgentDoc, id, context))?.extensions;
	return stored === undefined || Array.isArray(stored) ? [] : [...(stored.remove ?? [])].sort();
};

test("a conversation follows its person's choice at its next message, unless it has a switch of its own", async () => {
	await withConnectors(new Map(), async (harness, keeper) => {
		const id = await conversation(harness);
		const other = await conversation(harness);
		const ann = keeper.of("ann@family");
		await keeper.sync(id);
		assert.deepEqual(await removed(harness, id), [], "every connector is on until someone chooses");

		assert.equal(await ann.choose("maps", false), true);
		assert.deepEqual(await removed(harness, id), [], "a choice waits for the conversation's next message");
		await keeper.sync(id);
		assert.deepEqual(await removed(harness, id), ["maps", "mcp-maps"], "Maps takes its map with it");

		// Its own switch: the web off here alone, and Maps back on whatever Ann chooses.
		await ann.toggle(id, "web", false);
		await ann.toggle(id, "maps", true);
		assert.deepEqual(await removed(harness, id), ["mcp-exa"], "a switch takes effect at once");
		await ann.choose("web", true);
		await ann.choose("maps", false);
		await keeper.sync(id);
		assert.deepEqual(await removed(harness, id), ["mcp-exa"], "a later choice does not undo the conversation's own");
		assert.deepEqual(await harness.snapshot(Switches, id, context), { connectors: { web: false, maps: true } });

		await keeper.sync(other);
		assert.deepEqual(await removed(harness, other), ["maps", "mcp-maps"], "the others follow the choice");
		assert.deepEqual(
			(await ann.conversation(other)).map(({ connector, on }) => [connector.id, on]),
			[
				["web", true],
				["maps", false],
			],
		);
	});
});

test("a connector the owner added is added to a conversation while on, and starts as the catalog's default", async () => {
	const dict = defineExtension({ name: "mcp-dict" });
	const entry = {
		id: "dict",
		label: "Dictionary",
		sentence: "Words.",
		address: "https://dict.example/mcp",
		on: false,
		tools: [],
		by: "me@localhost",
		at: 1,
	};
	const state: CatalogState = { entries: { dict: entry }, builtIn: { maps: { on: false } }, reviews: {} };
	await withConnectors(
		new Map(),
		async (harness, keeper) => {
			const id = await conversation(harness);
			const ann = keeper.of("ann@family");
			await keeper.sync(id);
			assert.deepEqual(await removed(harness, id), ["maps", "mcp-maps"], "the owner's default for Maps is off");
			assert.deepEqual(
				(await ann.settings()).map(({ connector, on }) => [connector.id, connector.builtIn, on]),
				[
					["web", true, true],
					["maps", true, false],
					["calendar", true, true],
					["dict", false, false],
				],
			);
			await ann.choose("dict", true);
			await keeper.sync(id);
			const stored = await harness.snapshot(AgentDoc, id, context);
			assert.deepEqual(
				Array.isArray(stored?.extensions) ? undefined : stored?.extensions?.add,
				["mcp-dict"],
				"outside the default list, it is added",
			);
		},
		[...all, dict],
		state,
	);
});

test("a connector each person signs in to is in their private conversations once they connected, never a shared one", async () => {
	const app = defineExtension({ name: "mcp-app" });
	const entry = {
		id: "app",
		label: "App",
		sentence: "An app.",
		address: "https://app.example/mcp",
		signIn: {},
		on: true,
		tools: [],
		by: "me@localhost",
		at: 1,
	};
	const state: CatalogState = { entries: { app: entry }, builtIn: {}, reviews: {} };
	await withConnectors(
		new Map(),
		async (harness, keeper) => {
			const mine = await conversation(harness);
			const family = await conversation(harness);
			shared.add(family);
			const added = async (id: ConversationId) => {
				const stored = (await harness.snapshot(AgentDoc, id, context))?.extensions;
				return stored === undefined || Array.isArray(stored) ? [] : [...(stored.add ?? [])];
			};
			await keeper.sync(mine);
			assert.deepEqual(await added(mine), [], "not before they connected");
			assert.deepEqual(
				(await keeper.of("ann@family").settings()).find(({ connector }) => connector.id === "app")?.personal,
				{ signIn: true },
			);
			await harness.commit(async (tx) => {
				(await tx.doc(SignInsDoc)).people = {
					"ann@family": { app: { sealed: { iv: "", tag: "", data: "" }, connected: true } },
				};
			}, context);
			await keeper.sync(mine);
			await keeper.sync(family);
			assert.deepEqual(await added(mine), ["mcp-app"]);
			assert.deepEqual(await added(family), [], "nobody's sign-in goes in a shared conversation");
			assert.deepEqual(
				(await keeper.of("ann@family").settings()).find(({ connector }) => connector.id === "app")?.personal,
				{ signIn: true, connected: "signIn" },
			);
			assert.deepEqual(
				(await keeper.of("ann@family").conversation(family)).map(({ connector }) => connector.id),
				["web", "maps"],
			);
		},
		[...all, app],
		state,
	);
});

test("a shared conversation follows its owner's choices, and anyone who writes there may switch one", async () => {
	await withConnectors(new Map(), async (harness, keeper) => {
		const id = await conversation(harness);
		await assert.rejects(keeper.of("bob@family").toggle(id, "web", false), NotYours, "not while it is Ann's alone");
		await assert.rejects(keeper.of("bob@family").conversation(id), NotYours);
		shared.add(id);
		await keeper.of("ann@family").choose("web", false);
		await keeper.of("bob@family").choose("maps", false);
		await keeper.sync(id);
		assert.deepEqual(await removed(harness, id), ["mcp-exa"], "the owner's choices, not the writer's");
		await keeper.of("bob@family").toggle(id, "web", true);
		assert.deepEqual(await removed(harness, id), []);
	});
});

test("switching a connector keeps the library's switch and the tools of a routine's run", async () => {
	await withConnectors(new Map(), async (harness, keeper) => {
		const id = await conversation(harness);
		await harness.commit((tx) => offerRunTools(tx, id, true), context);
		await harness.commit((tx) => keeper.select(tx, id, new Map([[library, false]])), context);
		await keeper.of("ann@family").toggle(id, "web", false);
		assert.deepEqual(await removed(harness, id), ["library", "mcp-exa"]);
		assert.deepEqual((await harness.snapshot(AgentDoc, id, context))?.modelTools, { add: [...RUN_TOOLS] });
	});
});

test("a routine's run starts with what its owner has that day, and its end takes its tools alone", async () => {
	await withConnectors(new Map(), async (harness, keeper) => {
		await keeper.of("ann@family").choose("web", false);
		// As `runConversation` does, in the commit that makes it.
		const id = await harness.commit(async (tx) => {
			const record = await tx.createConversation({ ownership: { kind: "ownerless" } });
			await keeper.select(tx, record.id, new Map(), "ann@family");
			await offerRunTools(tx, record.id, true);
			return record.id;
		}, context);
		assert.deepEqual(await removed(harness, id), ["mcp-exa"]);
		assert.deepEqual((await harness.snapshot(AgentDoc, id, context))?.modelTools, { add: [...RUN_TOOLS] });
		// As `settleRun` does: the run's tools go, Ann's choice stays.
		await harness.commit((tx) => offerRunTools(tx, id, false), context);
		assert.deepEqual(await removed(harness, id), ["mcp-exa"]);
		assert.equal((await harness.snapshot(AgentDoc, id, context))?.modelTools, undefined);
	});
});

test("a draft's switches that differ from the person's choices become the new conversation's own", async () => {
	await withConnectors(new Map(), async (harness, keeper) => {
		const ann = keeper.of("ann@family");
		await ann.choose("web", false);
		const id = await conversation(harness);
		await ann.start(id, { web: false, maps: false });
		assert.deepEqual(await harness.snapshot(Switches, id, context), { connectors: { maps: false } });
		await keeper.sync(id);
		assert.deepEqual(await removed(harness, id), ["maps", "mcp-exa", "mcp-maps"]);
		await ann.choose("web", true);
		await keeper.sync(id);
		assert.deepEqual(await removed(harness, id), ["maps", "mcp-maps"], "the web followed Ann's choice, as drafted");
	});
});

test("a connector that is not set up shows as unavailable and takes no choice or switch", async () => {
	await withConnectors(
		new Map(),
		async (harness, keeper) => {
			const ann = keeper.of("ann@family");
			const settings = await ann.settings();
			assert.deepEqual(
				settings.map(({ connector, available }) => [connector.id, available]),
				[
					["web", true],
					["maps", false],
					["calendar", false],
				],
			);
			assert.equal(await ann.choose("maps", false), false);
			const id = await conversation(harness);
			assert.equal(await ann.toggle(id, "calendar", false), false);
			assert.equal(await ann.toggle(id, "nope", false), false);
			assert.deepEqual(
				(await ann.draft()).map(({ connector }) => connector.id),
				["web"],
				"the composer has a switch only for what is set up",
			);
		},
		[web, library],
	);
});

const setting = (id: string, available: boolean, on: boolean, unset?: true): ConnectorSetting => ({
	connector: { id, builtIn: true },
	available,
	on,
	...(unset === undefined ? {} : { unset }),
});

test("a connector whose server is down is out for now in Settings, not one that was never set up", async () => {
	await withConnectors(
		new Map(),
		async (_harness, keeper) => {
			const settings = await keeper.of("ann@family").settings();
			const states = settings.map(({ connector, available, unset }) => [connector.id, available, unset === true]);
			// Maps has its key here (`hasKey`), and no server.
			assert.deepEqual(states, [
				["web", true, false],
				["maps", false, false],
				["calendar", false, true],
			]);
			for (const [language, out, unset] of [
				["en", "Not available right now.", "Not set up yet."],
				["fr", "Indisponible pour l’instant.", "Pas encore configuré."],
			] as const) {
				const viewer = { email: "ann@family", name: "Ann", connectors: settings };
				const shown = await html(SettingsDialog({ language, theme: "system", viewer }));
				const about = (id: string) =>
					new RegExp(`id="settings-connector-${id}-about"[\\s\\S]*?</div>`).exec(shown)?.[0] ?? assert.fail(id);
				assert.ok(about("maps").includes(`<p>${out}</p>`), about("maps"));
				assert.ok(about("calendar").includes(`<p>${unset}</p>`), about("calendar"));
				assert.ok(![out, unset].some((words) => about("web").includes(words)));
			}
		},
		[web, library],
	);
});

test("Settings lists the connectors, a switch for each, off and greyed out for one not set up, in both languages", async () => {
	const viewer = {
		email: "ann@family",
		name: "Ann",
		connectors: [setting("web", true, false), setting("maps", true, true), setting("calendar", false, true)],
	};
	const out = await html(SettingsDialog({ language: "en", theme: "system", viewer }));
	assert.match(out, /<h3 id="settings-connectors"[^>]*>Connectors<\/h3>/);
	assert.match(
		out,
		/<input id="settings-connector-web" class="input" type="checkbox" role="switch" name="on"(?![^>]*checked)/,
	);
	assert.match(out, /<input id="settings-connector-maps"[^>]*checked[^>]*hx-post="\/settings\/connectors\/maps"/);
	const calendar = /<input id="settings-connector-calendar"[^>]*>/.exec(out)?.[0] ?? "";
	assert.match(calendar, /disabled/, "what is not set up has its switch greyed out");
	assert.doesNotMatch(calendar, /checked/, "off, whatever the person chose");

	const fr = await html(SettingsDialog({ language: "fr", theme: "system", viewer }));
	assert.match(fr, />Connecteurs<\/h3>/);
	assert.match(fr, /Calendrier familial/);

	const anonymous = await html(SettingsDialog({ language: "en", theme: "system" }));
	assert.doesNotMatch(anonymous, /settings-connectors/, "no one signed in, no choices to show");
});

test("the composer's + switches each connector, with the draft's sent with its first message and a conversation's posted", async () => {
	const switches = [
		{ connector: setting("web", true, false).connector, on: false },
		{ connector: setting("maps", true, true).connector, on: true },
	];
	const draft = await html(Composer({ post: "/new/messages", language: "en", connectors: { switches } }));
	assert.match(draft, /<input type="hidden" name="connector-web" value="off" disabled=""\/>/);
	assert.match(draft, /<input type="hidden" name="connector-maps" value="on" disabled=""\/>/, "sent once flipped");
	assert.match(draft, /role="menuitemcheckbox" aria-checked="false" data-composer-switch="connector-web"/);
	assert.match(draft, /role="menuitemcheckbox" aria-checked="true" data-composer-switch="connector-maps"/);
	const plus = /<button class="btn composer-attach"[^>]*>(.*?)<\/button>/.exec(draft)?.[1] ?? "";
	assert.match(plus, /^<svg[^>]*>.*<\/svg>$/, "the + is its glyph alone, with no count of the switches on");
	assert.doesNotMatch(draft, /aria-describedby/);

	const open = await html(
		Composer({ post: "/c/4/messages", language: "fr", connectors: { switches, post: "/c/4/connectors" } }),
	);
	assert.doesNotMatch(open, /name="connector-web"/, "a conversation's switch posts at once instead");
	assert.match(open, /data-composer-switch="connector-maps" data-post="\/c\/4\/connectors\/maps"/);
	assert.match(open, /Google Maps/);

	const four = await html(
		Composer({
			post: "/new/messages",
			language: "fr",
			library: { on: true },
			connectors: {
				switches: [
					...["wiki", "recipes"].map((id) => ({
						connector: { id, builtIn: false as const, label: id, about: "." },
						on: true,
					})),
					{ connector: { id: "family-apps", builtIn: true as const }, on: true },
				],
			},
		}),
	);
	const itemOf = (id: string) =>
		new RegExp(`data-composer-switch="connector-${id}">(.*?)</button>`).exec(four)?.[1] ?? "";
	assert.match(itemOf("family-apps"), /<rect width="7"/, "the menu keeps each switch's icon: the apps' grid");
	assert.match(itemOf("family-apps"), /Apps de la famille/);
	assert.doesNotMatch(itemOf("wiki"), /<rect/, "another connector's plug");
	assert.equal(four.match(/aria-checked="true"/g)?.length, 4, "the library ticks as a connector does");

	const bare = await html(Composer({ post: "/new/messages", language: "en" }));
	assert.doesNotMatch(bare, /menuitemcheckbox/, "no switch, only Attach files");
});

/** A fake agent whose every person is `me@localhost`, recording what the connector routes ask of it. */
function fakeAgent(calls: unknown[]) {
	const agent = {
		person: "me@localhost",
		people: async () => ({ names: {} }),
		push: { key: "BPushKey" },
		get: async (id: number) => (id === 4 ? { id } : undefined),
		start: async (_message: unknown, _requestId: string, _language: string, options: unknown) => {
			calls.push(["start", options]);
			return 7;
		},
		connectors: {
			choose: async (id: string, on: boolean) => {
				calls.push(["choose", id, on]);
				return id === "web";
			},
			toggle: async (conversation: number, id: string, on: boolean) => {
				calls.push(["toggle", conversation, id, on]);
				return id !== "nope";
			},
		},
		as: () => agent,
	};
	return agent as unknown as Agent;
}

const post = (path: string, body: Record<string, string>) =>
	new Request(`http://localhost${path}`, {
		method: "POST",
		headers: { "hx-request": "true" },
		body: new URLSearchParams(body),
	});

test("the switches' posts reach the person's choices, a conversation's own, and a new chat's start", async () => {
	const calls: unknown[] = [];
	const app = createApp(fakeAgent(calls));
	assert.equal((await app.fetch(post("/settings/connectors/web", { on: "on" }))).status, 204);
	assert.equal(
		(await app.fetch(post("/settings/connectors/web", {}))).status,
		204,
		"an unticked switch sends no value",
	);
	assert.equal((await app.fetch(post("/settings/connectors/maps", { on: "on" }))).status, 404);
	assert.equal((await app.fetch(post("/c/4/connectors/maps", { "connector-maps": "off" }))).status, 204);
	assert.equal((await app.fetch(post("/c/4/connectors/web", { "connector-web": "on" }))).status, 204);
	assert.equal((await app.fetch(post("/c/4/connectors/nope", { "connector-nope": "off" }))).status, 404);
	assert.equal(
		(await app.fetch(post("/c/5/connectors/web", { "connector-web": "off" }))).status,
		404,
		"not theirs to read",
	);
	const started = await app.fetch(
		post("/new/messages", {
			text: "hi",
			requestId: "connectors-test",
			"connector-web": "off",
			"connector-x": "on",
			"connector-../bad": "on",
		}),
	);
	assert.equal(started.status, 204);
	assert.deepEqual(calls, [
		["choose", "web", true],
		["choose", "web", false],
		["choose", "maps", true],
		["toggle", 4, "maps", false],
		["toggle", 4, "web", true],
		["toggle", 4, "nope", false],
		// A switch of any connector's id goes through, one the catalog added included; the start ignores one not set up.
		["start", { project: undefined, library: true, connectors: { web: false, x: true }, model: undefined }],
	]);
});

test("the prompt promises the calendar and maps only to a conversation that has them", async () => {
	const app = async (...names: string[]) => {
		const connectors = names.length > 0;
		const sections =
			assistantExtension({ timeZone: "UTC", computer: false, connectors: () => connectors }).sections ?? [];
		// The map's tool comes with its extension.
		const tools = names.includes("maps") ? [{ name: "show_map" }] : [];
		const input = { agent: { extensions: names.map((name) => ({ name })), tools } } as never;
		return String(await sections.find((section) => section.key === "app")?.render(input, {} as never));
	};
	const all = await app("calendar", "maps");
	assert.match(all, /The family calendar you read freely/);
	assert.match(all, /show_images and show_map show/);
	assert.match(all, /connectors/, "the model knows a conversation may have none of them");
	const none = await app();
	assert.doesNotMatch(none, /family calendar you read|show_map/);
	assert.doesNotMatch(none, /connectors/, "with none set up, no switch to send the person to");
});
