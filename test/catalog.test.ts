// The connectors' catalog: the addresses it takes, the keys it seals, what a review keeps of a server, the owner's
// flow from a server read to a connector installed, the modes it gives, and the page only the owner reaches.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { Tool } from "@earendil-works/pi-mcp";
import { isPublicIp, publicAddress } from "../src/agent/address.ts";
import type { Agent } from "../src/agent/agent.ts";
import { Catalog, CatalogError, type CatalogState, catalog, reviewed } from "../src/agent/catalog.ts";
import { fauxApps } from "../src/agent/dev-apps.ts";
import { DEV_MCP_ADDRESS, devMcpConnection } from "../src/agent/dev-mcp.ts";
import { storedMcpServer } from "../src/agent/mcp.ts";
import { buildModels } from "../src/agent/models.ts";
import { modeIn } from "../src/agent/modes.ts";
import { sealer } from "../src/agent/seal.ts";
import { FAUX_MODELS } from "../src/config.ts";
import { createApp } from "../src/server/app.tsx";
import { ConnectorsView, ReviewView } from "../src/ui/connectors.tsx";

test("a connector's address is a public https host, without a name and password, its fragment dropped", () => {
	assert.equal((publicAddress("https://mcp.example.com/mcp#x") as URL).href, "https://mcp.example.com/mcp");
	assert.equal(publicAddress("http://mcp.example.com/mcp"), "notHttps");
	assert.equal(publicAddress("not an address"), "notAddress");
	assert.equal(publicAddress("https://user:pw@mcp.example.com/"), "notAddress");
	for (const host of [
		"localhost",
		"printer",
		"nas.local",
		"db.internal",
		"127.0.0.1",
		"[::1]",
		"10.0.0.8",
		"169.254.169.254",
	]) {
		assert.equal(publicAddress(`https://${host}/mcp`), "notPublic", host);
	}
	assert.ok(publicAddress("https://93.184.215.14/mcp") instanceof URL, "a public IP address is taken");
});

test("only addresses of the public internet count as public, an IPv4 one written as IPv6 included", () => {
	for (const ip of ["8.8.8.8", "2606:4700:4700::1111"]) {
		assert.ok(isPublicIp(ip), ip);
	}
	for (const ip of [
		"192.168.1.2",
		"100.64.0.1",
		"::1",
		"fdaa::3",
		"fe80::1",
		"::ffff:10.0.0.1",
		"2001:db8::1",
		"2002::1",
		"nonsense",
	]) {
		assert.ok(!isPublicIp(ip), ip);
	}
});

test("a sealed key opens only with its key and for what it was sealed for", () => {
	const key = randomBytes(32);
	const sealed = sealer(key).seal("secret-value", "connector-key:a");
	assert.ok(!JSON.stringify(sealed).includes("secret-value"));
	assert.equal(sealer(key).open(sealed, "connector-key:a"), "secret-value");
	assert.equal(sealer(key).open(sealed, "connector-key:b"), undefined, "moved to another connector");
	assert.equal(sealer(randomBytes(32)).open(sealed, "connector-key:a"), undefined, "another CONNECTOR_KEY");
	assert.throws(() => sealer(randomBytes(16)));
});

/** A tool as a server lists it. */
const tool = (name: string, more: Partial<Tool> = {}): Tool => ({
	name,
	description: `Does ${name}.`,
	inputSchema: { type: "object", properties: {} },
	...more,
});

test("a review proposes each tool's mode from what the server says of it, and keeps its words cleaned and cut", () => {
	const tools = [
		tool("read_it", { annotations: { readOnlyHint: true } }),
		tool("drop_it", { annotations: { destructiveHint: true } }),
		tool("write_it", { description: `Writes.​${"x".repeat(2_000)}` }),
		tool("write_it"),
		tool("bad name!"),
		tool("fetch_it", {
			annotations: { readOnlyHint: true },
			inputSchema: {
				type: "object",
				properties: {
					target: { type: "object", properties: { url: { type: "string", description: "Hid\u200Bden." } } },
				},
			},
		}),
		tool("fetch.it"),
		...Array.from({ length: 30 }, (_, i) => tool(`more_${i}`, { annotations: { readOnlyHint: true } })),
	];
	const review = reviewed({ tools, instructions: "Use it‮ well." }, "x");
	assert.deepEqual(
		review.tools.slice(0, 3).map((listed) => listed.mode),
		["always", "ask", "auto"],
	);
	assert.equal(review.tools[3]?.mode, "auto", "a tool that only reads but takes an address, however deep, is judged");
	assert.match(JSON.stringify(review.tools[3]?.inputSchema), /"Hidden\."/, "its schema's words are cleaned too");
	assert.equal(
		review.tools.length,
		34,
		"a name listed twice, or two the model would call the same, is kept once, and a name no tool may have is left out",
	);
	assert.equal(review.tools.at(-1)?.mode, "never", "past the first 30, Never");
	assert.ok(!review.tools[2]?.description.includes("​") && (review.tools[2]?.description.length ?? 0) <= 1_001);
	assert.equal(review.guidance, "Use it well.");
	assert.throws(
		() => reviewed({ tools: [] }, "x"),
		(error) => error instanceof CatalogError && error.problem === "noTools",
	);
});

/** The catalog on a fresh Harness, reading `listing` for the server at any address, with every change counted. */
async function withCatalog(
	use: (owned: ReturnType<typeof catalog>, harness: Harness, changes: { count: number }) => Promise<void>,
	listing: (
		address: string,
	) => { tools: Tool[]; instructions?: string } | Promise<{ tools: Tool[]; instructions?: string }> = () => ({
		tools: [tool("look_up")],
	}),
) {
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels(FAUX_MODELS).models, registry: createRegistry() },
		context,
	);
	const changes = { count: 0 };
	const owned = catalog({
		harness,
		context,
		sealer: sealer(randomBytes(32)),
		now: () => 1_000,
		read: async (address) => listing(address),
		tidy: async (_label, sentence) => `Tidied: ${sentence}`,
		validKey: () => true,
		signIn: () => undefined,
		forgetSignIns: async () => undefined,
		changed: async () => {
			changes.count += 1;
		},
	});
	try {
		await use(owned, harness, changes);
	} finally {
		await harness.close(context);
	}
}

test("a server read is stored only once the owner confirms its review, with the modes they chose and its key sealed", async () => {
	let listed: Tool[] = [tool("look_up", { annotations: { readOnlyHint: true } }), tool("send")];
	await withCatalog(
		async (owned, harness, changes) => {
			const form = { label: "Dictionary", sentence: "words", address: "https://dict.example/mcp", header: "x-api-key" };
			const id = await owned.propose("me@localhost", { ...form, key: "secret-value" });
			const review = await owned.review(id);
			assert.equal(review?.tidied, "Tidied: words");
			assert.equal(changes.count, 0, "nothing is installed before the owner confirms");
			assert.equal(Object.keys((await owned.state()).entries).length, 0);

			const made = await owned.confirm("me@localhost", id, { modes: { send: "ask" }, sentence: "tidied" });
			const state = await owned.state();
			const entry = state.entries[made];
			assert.equal(made, "dictionary");
			assert.equal(entry?.sentence, "Tidied: words");
			assert.equal(entry?.sentenceYours, "words");
			assert.deepEqual(
				entry?.tools.map((listed) => listed.mode),
				["always", "ask"],
			);
			assert.equal(entry?.key?.header, "x-api-key");
			assert.ok(
				!JSON.stringify(await harness.snapshot(Catalog, context)).includes("secret-value"),
				"the key is sealed",
			);
			assert.equal(Object.keys(state.reviews).length, 0, "the review is let go");
			assert.equal(changes.count, 1);
			await assert.rejects(owned.confirm("me@localhost", id, { modes: {}, sentence: "yours" }), CatalogError);

			// Read again: what changed is shown, and the modes the owner gave stay.
			listed = [
				tool("look_up", { annotations: { readOnlyHint: true }, description: "Looks up." }),
				tool("send"),
				tool("new_one"),
			];
			const again = await owned.review(await owned.reread("me@localhost", made));
			assert.deepEqual(again?.changes, { added: ["new_one"], removed: [], changed: ["look_up"], guidance: false });
			assert.equal(again?.tools.find((listed) => listed.name === "send")?.mode, "ask");

			// Changed while a reading waits: confirming it keeps the key as it is now, and the owner's modes.
			listed = [...listed, tool("toString")];
			const waiting = await owned.reread("me@localhost", made);
			await owned.update(made, { key: null });
			await assert.rejects(owned.update(made, { key: { header: "x-api-key", value: "  " } }), CatalogError);
			await owned.confirm("me@localhost", waiting, { modes: { send: "ask" }, sentence: "yours" });
			const after = (await owned.state()).entries[made];
			assert.equal(after?.key, undefined, "the key removed meanwhile stays removed");
			assert.ok(
				after?.tools.every((listed) => typeof listed.mode === "string"),
				"no mode from a prototype",
			);

			await owned.remove(made);
			assert.deepEqual((await owned.state()).entries, {});
			const next = await owned.propose("me@localhost", { ...form, key: "" });
			assert.equal(
				(await owned.review(next))?.connector,
				"dictionary2",
				"a removed connector's id is never given again",
			);
			await assert.rejects(
				owned.builtIn("calendar", { key: { value: "{}" } }),
				CatalogError,
				"a calendar key needs its ID",
			);
		},
		() => ({ tools: listed }),
	);
});

test("the owner's form is refused with its reason: no name, an address that is not public, a server that lists nothing", async () => {
	await withCatalog(
		async (owned) => {
			const form = { label: "X", sentence: "y", address: "https://x.example/mcp" };
			const problem = async (change: Partial<typeof form>) => {
				try {
					await owned.propose("me@localhost", { ...form, ...change });
				} catch (error) {
					return error instanceof CatalogError ? error.problem : String(error);
				}
				return "taken";
			};
			assert.equal(await problem({ label: " " }), "noLabel");
			assert.equal(await problem({ address: "https://10.1.2.3/mcp" }), "notPublic");
			assert.equal(await problem({}), "noTools");
		},
		() => ({ tools: [] }),
	);
});

test("a tool's mode is its catalog connector's, else the one the owner set, else where it starts; a closed tool has none", () => {
	const state: CatalogState = {
		entries: {
			dict: {
				id: "dict",
				label: "Dictionary",
				sentence: "Words.",
				address: "https://dict.example/mcp",
				on: true,
				tools: [{ name: "send", description: "Sends.", inputSchema: {}, mode: "ask" }],
				by: "me@localhost",
				at: 1,
			},
		},
		builtIn: {},
		modes: { note_edit: "auto", calendar_create: "never" },
		reviews: {},
	};
	assert.equal(modeIn(state, "mcp__dict__send"), "ask");
	assert.equal(modeIn(state, "note_edit"), "auto");
	assert.equal(modeIn(state, "mcp__exa__web_fetch_exa"), "auto");
	assert.equal(modeIn(state, "current_time"), "always");
	assert.equal(modeIn(state, "calendar_create"), "always", "its own card asks");
});

test("a catalog connector is built from the tools the owner reviewed, and connects only at its first call", async () => {
	let connected = 0;
	const server = storedMcpServer(
		{
			name: "dict",
			url: DEV_MCP_ADDRESS,
			connect: async () => {
				connected += 1;
				return devMcpConnection();
			},
		},
		{ tools: [tool("lookup_word")], instructions: "Guidance." },
		"Dictionary: Words.",
	);
	assert.equal(server.extension.name, "mcp-dict");
	assert.deepEqual(
		server.tools.map((listed) => listed.name),
		["mcp__dict__lookup_word"],
	);
	const section = server.extension.sections?.[0];
	assert.equal(await section?.render({} as never, context), "Dictionary: Words.\n\nGuidance.");
	assert.equal(connected, 0);
	const result = await server.extension.tools?.[0]?.execute({ word: "cat" }, {} as never, context);
	assert.equal(connected, 1);
	assert.match(JSON.stringify(result?.output), /Faux lookup_word/);
	await server.close();
});

/** A fake agent whose person is `person`, the owner only when it is `me@localhost`, with an empty catalog. */
function fakeAgent(person: string) {
	const page = { sealing: false, builtIn: [], added: [], own: [] };
	const agent = {
		person,
		people: async () => ({ names: {} }),
		push: { key: "BPushKey" },
		spend: async () => 0,
		connectors: { settings: async () => [], draft: async () => [], conversation: async () => [] },
		list: async () => [],
		notes: { read: async () => ({ notes: [] }) },
		catalog: person === "me@localhost" ? { page: async () => page } : undefined,
		toolLabels: {},
		appsOn: () => false,
		as: () => agent,
	};
	return agent as unknown as Agent;
}

test("only the owner reaches the connectors' page and its changes", async () => {
	const get = (agent: Agent, path: string) => createApp(agent).fetch(new Request(`http://localhost${path}`));
	assert.equal((await get(fakeAgent("ann@family"), "/connectors/main")).status, 404);
	const refused = await createApp(fakeAgent("ann@family")).fetch(
		new Request("http://localhost/connectors/modes", {
			method: "POST",
			headers: { "hx-request": "true" },
			body: new URLSearchParams({ tool: "note_edit", mode: "always" }),
		}),
	);
	assert.equal(refused.status, 404);
	const main = await get(fakeAgent("me@localhost"), "/connectors/main");
	assert.equal(main.status, 200);
	assert.match(await main.text(), /Add a connector/);
});

test("anyone's sign-in comes back to Settings, and one with no code is refused with the reason", async () => {
	const answer = await createApp(fakeAgent("ann@family")).fetch(
		new Request("http://localhost/settings/connectors/callback?state=s&error=access_denied"),
	);
	assert.equal(answer.status, 400);
	assert.match(await answer.text(), /access_denied/);
});

test("the page names each connector, keeps the key out, and a review shows what the server says as text", async () => {
	const html = String(
		await ConnectorsView({
			page: {
				sealing: true,
				builtIn: [],
				added: [
					{
						id: "dict",
						label: "Dictionary",
						sentence: "Words.",
						address: "https://dict.example/mcp",
						header: "x-api-key",
						on: true,
						tools: [{ name: "mcp__dict__send", mode: "ask", closed: false }],
						by: "me@localhost",
						at: 1,
					},
				],
				own: [{ name: "calendar_create", mode: "always", closed: true }],
			},
			language: "fr",
		}).toString(),
	);
	assert.match(html, /Dictionary/);
	assert.match(html, /<option value="ask" selected="">Demander<\/option>/);
	assert.match(html, /Demande sur sa propre carte/);
	const review = String(
		await ReviewView({
			review: {
				id: "r1",
				connector: "dict",
				label: "Dictionary",
				sentence: "words",
				tidied: "Words.",
				address: "https://dict.example/mcp",
				tools: [{ name: "fetch", description: "Fetches.", inputSchema: { properties: { url: {} } }, mode: "auto" }],
				guidance: "<script>alert(1)</script>",
				by: "me@localhost",
				at: 1,
			},
			language: "en",
		}).toString(),
	);
	assert.ok(!review.includes("<script>"), "the server's words are text");
	assert.match(review, /Always gives up the guard/);
});

test("a tool's new screens' page is no change to review, while gaining or losing one is", async () => {
	const drawing = (uri?: string) => tool("show", uri === undefined ? {} : { _meta: { ui: { resourceUri: uri } } });
	let listed: Tool[] = [drawing("ui://s/screen-a.html")];
	await withCatalog(
		async (owned) => {
			const form = { label: "Apps", sentence: "apps", address: "https://apps.example/mcp", header: "x-api-key" };
			const made = await owned.confirm("me@localhost", await owned.propose("me@localhost", { ...form, key: "k" }), {
				modes: {},
				sentence: "yours",
			});
			listed = [drawing("ui://s/screen-b.html")];
			const renamed = await owned.review(await owned.reread("me@localhost", made));
			assert.deepEqual(renamed?.changes?.changed, [], "the service names each version of its page anew");
			listed = [drawing()];
			const lost = await owned.review(await owned.reread("me@localhost", made));
			assert.deepEqual(lost?.changes?.changed, ["show"]);
		},
		() => ({ tools: listed }),
	);
});

test("the family's apps service follows what its endpoint lists, with the owner's modes, while any other connector waits for the owner's review", async () => {
	const service = await fauxApps.connection().listTools();
	let apps: { tools: Tool[]; instructions?: string } | Error = { tools: service, instructions: "Use the apps." };
	let dictionary: Tool[] = [tool("look_up")];
	let reads = 0;
	await withCatalog(
		async (owned, _harness, changes) => {
			const add = async (label: string, address: string) =>
				owned.confirm("me@localhost", await owned.propose("me@localhost", { label, sentence: "s", address }), {
					modes: {},
					sentence: "yours",
				});
			const dict = await add("Dictionary", "https://dict.example/mcp");
			const id = await add("Apps", "https://apps.example/me/mcp");
			await owned.update(id, { modes: { describe_app: "ask", docs: "never" } });

			// Unmarked, the endpoint is a connector like any other: it is not read.
			reads = 0;
			await owned.follow();
			assert.equal(reads, 0);
			await owned.mark(id);
			const marked = changes.count;
			const before = JSON.stringify(await owned.state());
			await owned.follow();
			assert.equal(reads, 1);
			assert.equal(JSON.stringify(await owned.state()), before, "a reading that changes nothing stores nothing");
			assert.equal(changes.count, marked, "and installs nothing again");
			assert.equal(owned.readAt(id), 1_000, "the card says when it was read");

			// A new version: describe_app's words change, a tool comes and another goes, the guidance changes. The
			// dictionary's tools change too, which waits for the owner.
			apps = {
				tools: [
					...service
						.filter((listed) => listed.name !== "create_token" && listed.name !== "docs")
						.map((listed) =>
							listed.name === "describe_app" ? { ...listed, description: "Describe an app, anew." } : listed,
						),
					tool("ask_for_data_file"),
					tool("grant_access", { annotations: { readOnlyHint: true } }),
				],
				instructions: "Use the apps, anew.",
			};
			dictionary = [tool("look_up", { description: "Looks up, anew." })];
			await owned.follow();
			const state = await owned.state();
			const entry = state.entries[id];
			const modes = Object.fromEntries((entry?.tools ?? []).map((listed) => [listed.name, listed.mode]));
			assert.equal(
				entry?.tools.find((listed) => listed.name === "describe_app")?.description,
				"Describe an app, anew.",
			);
			assert.equal(modes.describe_app, "ask", "the owner's mode stays");
			assert.equal(modes.ask_for_data_file, "always", "a new tool the service's table knows takes its mode");
			assert.equal(modes.grant_access, "never", "one it does not know is Never, whatever the server says of it");
			assert.equal(modes.create_token, undefined, "a tool the service dropped goes");
			assert.deepEqual(entry?.modesKept, { docs: "never" }, "with the owner's mode, when it is not the table's");
			assert.equal(entry?.guidance, "Use the apps, anew.");
			assert.deepEqual(entry?.followed, {
				at: 1_000,
				changes: {
					added: ["ask_for_data_file", "grant_access"],
					removed: ["docs", "create_token"],
					changed: ["describe_app"],
					guidance: true,
				},
			});
			assert.equal(changes.count, marked + 1, "installed as a confirmed review is");
			assert.equal(
				state.entries[dict]?.tools[0]?.description,
				"Does look_up.",
				"another connector keeps what was reviewed",
			);
			assert.equal(state.entries[dict]?.followed, undefined);

			// A tool that comes back takes the mode the owner gave it, not the one the service's table gives it.
			apps = { ...apps, tools: [...apps.tools, ...service.filter((listed) => listed.name === "docs")] };
			await owned.follow();
			const back = (await owned.state()).entries[id];
			assert.equal(back?.tools.find((listed) => listed.name === "docs")?.mode, "never");
			assert.equal(back?.modesKept, undefined);

			// A reading that fails, or that is no longer the service's endpoint, changes nothing.
			const kept = JSON.stringify(await owned.state());
			apps = new Error("unreachable");
			await owned.follow();
			apps = { tools: [tool("look_up")] };
			await owned.follow();
			assert.equal(JSON.stringify(await owned.state()), kept);

			// The owner's own review still wins: read again and confirmed, its modes are kept and the last change is
			// the review's.
			apps = { tools: service, instructions: "Use the apps." };
			const again = await owned.review(await owned.reread("me@localhost", id));
			assert.deepEqual(again?.changes?.removed, ["ask_for_data_file", "grant_access"]);
			await owned.confirm("me@localhost", again?.id ?? "", { modes: { execute: "ask" }, sentence: "yours" });
			const reviewed = (await owned.state()).entries[id];
			assert.equal(reviewed?.followed, undefined);
			assert.equal(reviewed?.tools.find((listed) => listed.name === "execute")?.mode, "ask");
			assert.equal(reviewed?.tools.find((listed) => listed.name === "describe_app")?.mode, "ask");
		},
		(address) => {
			reads += address.startsWith("https://apps.example/") ? 1 : 0;
			if (!address.startsWith("https://apps.example/")) {
				return { tools: dictionary };
			}
			if (apps instanceof Error) {
				throw apps;
			}
			return apps;
		},
	);
});

test("the owner's mode of a tool the service dropped comes back with it through Refresh tools too, and unmarking forgets what following kept", async () => {
	const service = await fauxApps.connection().listTools();
	let apps: Tool[] = service;
	await withCatalog(
		async (owned) => {
			const id = await owned.confirm(
				"me@localhost",
				await owned.propose("me@localhost", { label: "Apps", sentence: "s", address: "https://apps.example/me/mcp" }),
				{ modes: {}, sentence: "yours" },
			);
			await owned.mark(id);
			await owned.update(id, { modes: { build_app: "ask" } });
			apps = service.filter((listed) => listed.name !== "build_app");
			await owned.follow();
			assert.deepEqual((await owned.state()).entries[id]?.modesKept, { build_app: "ask" });

			// The owner reviews the tools while build_app is still gone: confirming keeps its mode for later.
			await owned.confirm("me@localhost", await owned.reread("me@localhost", id), { modes: {}, sentence: "yours" });
			assert.deepEqual((await owned.state()).entries[id]?.modesKept, { build_app: "ask" });

			// It comes back, and the owner's review proposes their mode, not the service's table's.
			apps = service;
			const review = await owned.review(await owned.reread("me@localhost", id));
			assert.equal(review?.tools.find((listed) => listed.name === "build_app")?.mode, "ask");
			await owned.confirm("me@localhost", review?.id ?? "", { modes: {}, sentence: "yours" });
			const entry = (await owned.state()).entries[id];
			assert.equal(entry?.tools.find((listed) => listed.name === "build_app")?.mode, "ask");
			assert.equal(entry?.modesKept, undefined);

			// Unmarked, it is a connector like any other: what following kept goes, its tools stay. (The reading a confirm
			// starts ends first.)
			await owned.follow();
			apps = service.filter((listed) => listed.name !== "build_app");
			await owned.follow();
			const followed = (await owned.state()).entries[id];
			assert.ok(followed?.followed && followed.modesKept);
			await owned.mark(null);
			const unmarked = (await owned.state()).entries[id];
			assert.equal(unmarked?.followed, undefined);
			assert.equal(unmarked?.modesKept, undefined);
			assert.deepEqual(unmarked?.tools, followed?.tools);
		},
		() => ({ tools: apps }),
	);
});

test("an entry marked while another's tools are being read is read too, once that reading ends", async () => {
	const service = await fauxApps.connection().listTools();
	let hold: Promise<void> | undefined;
	const reads: string[] = [];
	await withCatalog(
		async (owned) => {
			const add = async (label: string, address: string) =>
				owned.confirm("me@localhost", await owned.propose("me@localhost", { label, sentence: "s", address }), {
					modes: {},
					sentence: "yours",
				});
			const first = await add("First", "https://one.example/me/mcp");
			const second = await add("Second", "https://two.example/me/mcp");
			await owned.mark(first);
			reads.length = 0;
			let release: () => void = () => undefined;
			hold = new Promise<void>((resolve) => {
				release = resolve;
			});
			const reading = owned.follow();
			await new Promise((resolve) => setTimeout(resolve, 10));
			assert.deepEqual(reads, ["https://one.example/me/mcp"]);
			await owned.mark(second);
			const asked = owned.follow();
			hold = undefined;
			release();
			await Promise.all([reading, asked]);
			assert.deepEqual(reads, ["https://one.example/me/mcp", "https://two.example/me/mcp"]);
			assert.equal(owned.readAt(first), undefined, "a reading made moot by the mark says nothing");
			assert.equal(owned.readAt(second), 1_000);
		},
		async (address) => {
			reads.push(address);
			await hold;
			return { tools: service };
		},
	);
});

test("each built-in connector says in a badge whether it is ready, and where its key comes from only when it has one", async () => {
	const row = (id: string, available: boolean, key: "typed" | "deployment" | "none") => ({
		connector: { id, builtIn: true as const, label: "connectorWeb" as const, about: "connectorWebAbout" as const },
		available,
		on: true,
		key,
		calendar: false,
		tools: [],
	});
	const html = String(
		await ConnectorsView({
			page: {
				sealing: false,
				builtIn: [row("web", true, "deployment"), row("maps", false, "none")],
				added: [],
				own: [],
			},
			language: "fr",
		}).toString(),
	);
	const card = (id: string) => new RegExp(`id="connector-${id}"[\\s\\S]*?</li>`).exec(html)?.[0] ?? "";
	assert.match(card("web"), /<span class="status-badge" data-state="ready">Prêt<\/span>/);
	assert.match(card("web"), /Utilise la clé du déploiement\./);
	assert.match(card("maps"), /<span class="status-badge" data-state="attention">Il faut une clé<\/span>/);
	assert.doesNotMatch(card("maps"), /Utilise la clé/, "no key, no line about it");
});
