// The connectors' catalog: the addresses it takes, the keys it seals, what a review keeps of a server, the owner's
// flow from a server read to a connector installed, the modes it gives, and the page only the owner reaches.
import "./instance.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createRegistry, defineDoc, Harness, type JsonObject } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { Tool } from "@earendil-works/pi-mcp";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import type { Agent } from "../src/agent/agent.ts";
import { buildModels } from "../src/agent/build-models.ts";
import { DEV_MCP_ADDRESS, devMcpConnection } from "../src/agent/dev-mcp.ts";
import { FAUX_MODELS } from "../src/config.ts";
import { modeIn } from "../src/extensions/approvals/modes.ts";
import { catalog } from "../src/extensions/connectors/catalog.ts";
import { reviewed } from "../src/extensions/connectors/catalog-listing.ts";
import { Catalog, CatalogError, type CatalogState } from "../src/extensions/connectors/catalog-model.ts";
import { createApp } from "../src/server/app.tsx";
import { isPublicIp, publicAddress, publicFetch } from "../src/shared/address.ts";
import { storedMcpServer } from "../src/shared/mcp.ts";
import { sealer } from "../src/shared/seal.ts";
import { ReviewView } from "../src/ui/connector-review.tsx";
import { ConnectorsView } from "../src/ui/connectors.tsx";
import { problemOf } from "./connector-fixture.ts";
import { overLoopback, type Sent } from "./loopback.ts";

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

test("a form goes to a connector's host as its text under the type its caller set, and a body of another kind is refused", async () => {
	const heard: (Sent & { url: string })[] = [];
	await overLoopback(
		(url, sent) => {
			heard.push({ url: url.href, ...sent });
			return Response.json({ access_token: "a-token", token_type: "Bearer" });
		},
		async () => {
			// A sign-in's token request, as pi-mcp sends it.
			const answered = await publicFetch(new URL("https://auth.example.com/token"), {
				method: "POST",
				headers: { Accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({ grant_type: "authorization_code", code: "a b&c=d" }),
			});
			assert.equal(answered.status, 200);
			assert.deepEqual(await answered.json(), { access_token: "a-token", token_type: "Bearer" });
			assert.equal(heard.length, 1);
			const [form] = heard;
			assert.equal(form?.url, "https://auth.example.com/token");
			assert.equal(form?.method, "POST");
			assert.equal(form?.headers.get("content-type"), "application/x-www-form-urlencoded");
			assert.equal(form?.body, "grant_type=authorization_code&code=a+b%26c%3Dd");

			await assert.rejects(
				async () => publicFetch("https://auth.example.com/token", { method: "POST", body: new Blob(["code"]) }),
				TypeError,
			);
			assert.equal(heard.length, 1, "nothing was sent");
		},
	);
});

test("an answer no response can hold fails the request, and nothing else", async () => {
	const lines = ["999 Request Denied", "600 Odd", "101 Switching Protocols", "200 Odd\x01words"];
	await overLoopback(
		(url) => `HTTP/1.1 ${lines[Number(url.pathname.slice(1))]}\r\ncontent-length: 2\r\nconnection: close\r\n\r\nno`,
		async () => {
			for (const [index, line] of lines.entries()) {
				await assert.rejects(publicFetch(`https://mcp.example.com/${index}`), TypeError, line);
			}
		},
	);
});

test("a sealed key opens only with its key and for what it was sealed for", () => {
	const key = randomBytes(32);
	const sealed = sealer(key).seal("secret-value", "connector-key:a");
	assert.ok(!JSON.stringify(sealed).includes("secret-value"));
	assert.equal(sealer(key).open(sealed, "connector-key:a"), "secret-value");
	assert.equal(sealer(key).open(sealed, "connector-key:b"), undefined, "moved to another connector");
	assert.equal(sealer(randomBytes(32)).open(sealed, "connector-key:a"), undefined, "another CONNECTOR_KEY");
	const cutTag = Buffer.from(sealed.tag, "base64").subarray(0, 4).toString("base64");
	assert.equal(sealer(key).open({ ...sealed, tag: cutTag }, "connector-key:a"), undefined, "a tag cut to guess it");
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
		tool("create_token", { annotations: { readOnlyHint: true } }),
		tool("screen_call", { annotations: { readOnlyHint: true }, _meta: { ui: { visibility: ["app"] } } }),
		tool("both_call", { annotations: { readOnlyHint: true }, _meta: { ui: { visibility: ["model", "app"] } } }),
		tool("odd_call", { annotations: { readOnlyHint: true }, _meta: { ui: { visibility: "app" } } }),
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
		review.tools.find((listed) => listed.name === "create_token")?.mode,
		"never",
		"a tool that hands out access, as an added Cliquet's, is never the model's, whatever it says of itself",
	);
	const modeOf = (name: string) => review.tools.find((listed) => listed.name === name)?.mode;
	assert.equal(modeOf("screen_call"), "never", "a tool only a screen may call is never the model's");
	assert.equal(modeOf("both_call"), "always", "one the model may call too is proposed as any other");
	assert.equal(modeOf("odd_call"), "always", "a visibility that is not a list says nothing");
	assert.equal(
		review.tools.length,
		38,
		"a name listed twice, or two the model would call the same, is kept once, and a name no tool may have is left out",
	);
	assert.equal(review.tools.at(-1)?.mode, "always", "none is on Never for its place in the list");
	assert.ok(!review.tools[2]?.description.includes("​") && (review.tools[2]?.description.length ?? 0) <= 1_001);
	assert.equal(review.guidance, "Use it well.");
	assert.throws(
		() => reviewed({ tools: [] }, "x"),
		(error) => error instanceof CatalogError && error.problem === "noTools",
	);
});

test("a server's words that are no text count as none", () => {
	const odd = { description: 5, title: ["x"], annotations: { title: {} } } as unknown as Partial<Tool>;
	const bare = { description: null, title: null, annotations: null } as unknown as Partial<Tool>;
	const listed = [tool("look_up", odd), tool("add_word", bare)];
	const { tools } = reviewed({ tools: listed, instructions: {} as unknown as string }, "x");
	assert.deepEqual(
		tools.map(({ name, title, description }) => ({ name, title, description })),
		[
			{ name: "look_up", title: undefined, description: "look_up" },
			{ name: "add_word", title: undefined, description: "add_word" },
		],
	);
});

test("a review of a server that lists 40 tools proposes each one's mode from its kind, none on Never for its place", () => {
	const kinds: Partial<Tool>[] = [
		{ annotations: { readOnlyHint: true } },
		{ annotations: { destructiveHint: true } },
		{},
	];
	const listed = Array.from({ length: 40 }, (_, i) => tool(`tool_${i}`, kinds[i % 3]));
	const review = reviewed({ tools: listed }, "x");
	assert.equal(review.tools.length, 40);
	assert.deepEqual(
		review.tools.map((one) => one.mode),
		Array.from({ length: 40 }, (_, i) => (["always", "ask", "auto"] as const)[i % 3]),
	);
	// A listing too large to review is refused all the same.
	const many = Array.from({ length: 201 }, (_, i) => tool(`tool_${i}`));
	assert.throws(
		() => reviewed({ tools: many }, "x"),
		(error) => error instanceof CatalogError && error.problem === "tooLarge",
	);
	assert.equal(reviewed({ tools: many.slice(0, 200) }, "x").tools.length, 200);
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

test("a connector's name never gives it an id that the pages' addresses or every object already use", async () => {
	await withCatalog(async (owned) => {
		const made = async (label: string) => {
			const id = await owned.propose("me@localhost", { label, sentence: "x", address: "https://x.example/mcp" });
			return owned.confirm("me@localhost", id, { modes: {}, sentence: "yours" });
		};
		const ids = ["Reviews", "Modes", "Add", "Constructor", "Calendar"];
		assert.deepEqual(await Promise.all(ids.map(made)), ["reviews2", "modes2", "add2", "constructor2", "calendar2"]);
		for (const id of ["constructor", "__proto__"]) {
			assert.equal(await problemOf(owned.update(id, { label: "Changed" })), "gone", id);
			assert.equal(await problemOf(owned.reread("me@localhost", id)), "gone", id);
			assert.equal(await problemOf(owned.saveKey("me@localhost", id, "key")), "gone", id);
		}
		assert.equal(({} as { label?: string }).label, undefined, "no object gained a field");
	});
});

test("two servers proposed at once under one name are two connectors", async () => {
	await withCatalog(async (owned) => {
		const form = { label: "Dictionary", sentence: "words", address: "https://dict.example/mcp" };
		const reviews = await Promise.all([owned.propose("me@localhost", form), owned.propose("me@localhost", form)]);
		const made = [];
		for (const id of reviews) {
			made.push(await owned.confirm("me@localhost", id, { modes: {}, sentence: "yours" }));
		}
		assert.deepEqual(made.sort(), ["dictionary", "dictionary2"]);
	});
});

test("a key no header can carry is refused, since the error that sending it gives repeats it", async () => {
	await withCatalog(async (owned) => {
		const form = { label: "X", sentence: "x", address: "https://x.example/mcp", header: "x-api-key" };
		const made = await owned.confirm("me@localhost", await owned.propose("me@localhost", { ...form, key: "k" }), {
			modes: {},
			sentence: "yours",
		});
		for (const value of ["secret\u0000x", "secret\nx", "secret\u2026"]) {
			assert.equal(await problemOf(owned.propose("me@localhost", { ...form, key: value })), "badKey");
			assert.equal(await problemOf(owned.update(made, { key: { header: "x-api-key", value } })), "badKey");
			assert.equal(await problemOf(owned.builtIn("web", { key: { value } })), "badKey");
		}
		await owned.builtIn("web", { key: { value: " a-key " } });
		// A service account's key is a JSON file, sent in no header.
		await owned.builtIn("calendar", { key: { value: '{\n  "private_key": "x"\n}', calendarId: "family@example.com" } });
		assert.deepEqual(Object.keys((await owned.state()).builtIn).sort(), ["calendar", "web"]);
	});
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

test("a review that waits for the owner's sign-in sends them to sign in on it, and only a confirmed connector to Settings", async () => {
	let refused = false;
	await withCatalog(
		async (owned) => {
			const form = { label: "Signed", sentence: "y", address: "https://signed.example/mcp", signIn: true };
			const id = await owned.propose("me@localhost", form);
			assert.equal(
				await problemOf(owned.confirm("me@localhost", id, { modes: {}, sentence: "yours" })),
				"notSignedIn",
				"confirmed before the owner signed in to read it",
			);

			// The sign-in made for it, which the server refuses all the same: the review still waits for one.
			refused = true;
			assert.equal(await problemOf(owned.readSignedIn(id)), "signInRefused");
			refused = false;
			await owned.readSignedIn(id);
			const made = await owned.confirm("me@localhost", id, { modes: {}, sentence: "yours" });

			// Read again as the owner's own connection, which they no longer have: they connect it in Settings.
			refused = true;
			assert.equal(await problemOf(owned.reread("me@localhost", made)), "notConnected");
		},
		() => {
			if (refused) {
				throw new McpOAuthAuthorizationRequiredError();
			}
			return { tools: [tool("look_up")] };
		},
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
		modes: { note_edit: "auto", schedule_propose: "never" },
		reviews: {},
	};
	assert.equal(modeIn(state, "mcp__dict__send"), "ask");
	assert.equal(modeIn(state, "note_edit"), "auto");
	assert.equal(modeIn(state, "mcp__exa__web_fetch_exa"), "auto");
	assert.equal(modeIn(state, "current_time"), "always");
	assert.equal(modeIn(state, "schedule_propose"), "always", "its own card asks");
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

test("a tool that now says it destroys something is a change to review, though its mode stays the owner's", async () => {
	let listed: Tool[] = [tool("purge", { annotations: { readOnlyHint: true } })];
	await withCatalog(
		async (owned) => {
			const form = { label: "Files", sentence: "files", address: "https://files.example/mcp" };
			const made = await owned.confirm("me@localhost", await owned.propose("me@localhost", form), {
				modes: {},
				sentence: "yours",
			});
			const same = await owned.review(await owned.reread("me@localhost", made));
			assert.deepEqual(same?.changes?.changed, []);
			listed = [tool("purge", { annotations: { destructiveHint: true } })];
			const turned = await owned.review(await owned.reread("me@localhost", made));
			assert.deepEqual(turned?.changes?.changed, ["purge"]);
			assert.equal(turned?.tools[0]?.mode, "always");
		},
		() => ({ tools: listed }),
	);
});

test("a stored catalog with an entry marked as the family's apps service migrates: the entry is a plain connector with its id and its builder's tools Never, and the owner's modes go to the built-in's tools", async () => {
	const tools = (modes: Record<string, string>) =>
		Object.entries(modes).map(([name, mode]) => ({ name, description: name, inputSchema: { type: "object" }, mode }));
	const entry = (id: string, modes: Record<string, string>, extra: Record<string, unknown> = {}) => ({
		id,
		label: id,
		sentence: "s",
		address: `https://${id}.example/me/mcp`,
		on: true,
		tools: tools(modes),
		by: "me@localhost",
		at: 1,
		...extra,
	});
	// As version 1 stored it: the marked entry followed its service, and kept the owner's mode of a tool it dropped.
	const old = {
		entries: {
			cliquet: entry(
				"cliquet",
				{
					list_apps: "always",
					execute: "ask",
					build_app: "always",
					delete_app: "ask",
					upload_app_file: "auto",
					create_token: "never",
					grant_access: "always",
				},
				{
					followed: { at: 5, changes: { added: [], removed: ["docs"], changed: [], guidance: false } },
					modesKept: { docs: "never" },
				},
			),
			dict: entry("dict", { look_up: "ask" }),
		},
		builtIn: {},
		modes: { mcp__exa__web_fetch_exa: "always", mcp__family_apps__build_app: "ask" },
		reviews: {},
		appsService: "cliquet",
	};
	const migrated = Catalog.definition.migrate?.(structuredClone(old), 1);
	assert.ok(migrated);
	assert.equal("appsService" in migrated, false, "nothing is marked any more");
	assert.deepEqual(Object.keys(migrated.entries), ["cliquet", "dict"], "each entry keeps its id");
	// Its builder's tools go to every conversation now, where a publish over an app's data would not ask: Never.
	assert.deepEqual(
		migrated.entries.cliquet,
		entry("cliquet", {
			list_apps: "always",
			execute: "ask",
			build_app: "never",
			delete_app: "never",
			upload_app_file: "never",
			create_token: "never",
			grant_access: "always",
		}),
		"the marked one is a plain connector, its tools as they were, its builder's Never",
	);
	assert.equal(modeIn(migrated, "mcp__cliquet__build_app"), "never");
	assert.equal(modeIn(migrated, "mcp__cliquet__execute"), "ask", "the rest keep their modes");
	assert.deepEqual(migrated.entries.dict, old.entries.dict, "an entry never marked is as it was");
	assert.deepEqual(migrated.modes, {
		mcp__exa__web_fetch_exa: "always",
		// A mode the owner set for the built-in's tool already stands.
		mcp__family_apps__build_app: "ask",
		// The owner's modes carry over, as they were, but those the service's table gives the tool anyway.
		mcp__family_apps__execute: "ask",
		mcp__family_apps__delete_app: "ask",
		mcp__family_apps__upload_app_file: "auto",
		mcp__family_apps__grant_access: "always",
		mcp__family_apps__docs: "never",
	});
	for (const [name, mode] of Object.entries(migrated.modes)) {
		assert.equal(modeIn(migrated, name), mode);
	}
	assert.equal(modeIn(migrated, "mcp__family_apps__list_apps"), "always", "the table's own");
	assert.equal(modeIn(migrated, "mcp__family_apps__create_token"), "never");

	// And as the Harness opens a catalog version 1 stored.
	const dir = mkdtempSync(join(tmpdir(), "mamilou-catalog-"));
	const first = await Harness.open(
		await openNodeSqliteStorage(join(dir, "app.sqlite")),
		{ models: buildModels(FAUX_MODELS).models, registry: createRegistry() },
		context,
	);
	const CatalogV1 = defineDoc<JsonObject>({
		kind: "connectors.catalog",
		version: 1,
		scope: "session",
		initial: () => ({}),
		checkpointWhen: () => true,
	});
	await first.commit(async (tx) => {
		Object.assign(await tx.doc(CatalogV1), structuredClone(old));
	}, context);
	await first.close(context);
	const second = await Harness.open(
		await openNodeSqliteStorage(join(dir, "app.sqlite")),
		{ models: buildModels(FAUX_MODELS).models, registry: createRegistry() },
		context,
	);
	try {
		assert.deepEqual(await second.snapshot(Catalog, context), migrated);
	} finally {
		await second.close(context);
		rmSync(dir, { recursive: true, force: true });
	}
});

test("each built-in connector says in a badge whether it is ready, and where its key comes from only when it has one", async () => {
	const row = (id: string, available: boolean, key: "typed" | "deployment" | "none") => ({
		connector: { id, builtIn: true as const, label: "connectorWeb" as const, about: "connectorWebAbout" as const },
		available,
		on: true,
		keyed: true,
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
