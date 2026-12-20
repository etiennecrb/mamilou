// An outside Cliquet, one that is not the deployment's own, added as any connector (#7): as the family's, with one API
// token; or as each person's, by their own sign-in through the provider its endpoint names on a host of its own (with
// the client ID the owner typed where the provider registers none), by a Cliquet API token a person types as their
// own key, or either way. Its tools that hand out access are proposed Never, its screens are never drawn, and its apps
// never show on the Apps page or in the prompt's apps. A faux Cliquet (`dev-apps.ts`) answers behind a `fetch` that
// speaks MCP and hears every request's Authorization header, beside a faux sign-in provider on another host. A sign-in
// leaves through `publicFetch`, as in production, to hosts answered on this machine (`loopback.ts`): nothing reaches
// the network.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { AgentDoc, type ConversationId, createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { CallToolResult, McpFetch } from "@earendil-works/pi-mcp";
import { overLoopback, type Serve } from "./loopback.ts";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-outside-cliquet-"));
for (const name of [
	"APP_URL",
	"CLIQUET_URL",
	"MODELS",
	"EXA_API_KEY",
	"GOOGLE_MAPS_API_KEY",
	"GOOGLE_CALENDAR_KEY",
	"SPRITES_TOKEN",
	"DOCKER_SOCKET",
	"SIGN_IN",
	"ACCESS_TEAM",
	"ACCESS_AUD",
	"IDENTITY_HEADER",
	"TRUSTED_PROXIES",
	"FAMILY",
]) {
	delete process.env[name];
}
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { publicFetch } = await import("../src/agent/address.ts");
const { openAgent } = await import("../src/agent/agent.ts");
const { lastAnswer } = await import("./answers.ts");
const { CatalogError, catalog, waitsForSignIn } = await import("../src/agent/catalog.ts");
type Review = import("../src/agent/catalog.ts").Review;
const { connectorHost } = await import("../src/agent/connector-host.ts");
const { connectedIn, connectors, personalKeyIn, SignInsDoc } = await import("../src/agent/connectors.ts");
const { DEV_APPS_ENDPOINT, devCliquet, fauxApps, fauxCliquet } = await import("../src/agent/dev-apps.ts");
type FauxCliquet = import("../src/agent/dev-apps.ts").FauxCliquet;
const { mcpToolName } = await import("../src/agent/mcp.ts");
type McpConnection = import("../src/agent/mcp.ts").McpConnection;
const { buildModels } = await import("../src/agent/models.ts");
const { sealer } = await import("../src/agent/seal.ts");
const { signIns } = await import("../src/agent/signin.ts");
const { viewState } = await import("../src/agent/transcript.ts");
const { FAUX_MODELS } = await import("../src/config.ts");

const APP = "http://127.0.0.1:8765";
const CALLBACK = `${APP}/settings/connectors/callback`;
const OWNER = "me@localhost";
const ANN = "ann@family";
const BOB = "bob@family";

/** The outside Cliquet's person's endpoint, and the sign-in provider it names: each on a host of its own. */
const CLIQUET = "https://cliquet.faux.invalid/me/mcp";
const PROVIDER = "https://auth.faux.invalid";
/** Where the endpoint's protected resource's metadata is, which names the provider. */
const METADATA = "https://cliquet.faux.invalid/.well-known/oauth-protected-resource/me/mcp";
/** What the owner types for it on their page, besides how it is reached. */
const FORM = { label: "Cliquet", sentence: "The Smiths' apps.", address: CLIQUET };
/** The connector's id, from the label the owner gives it. */
const ID = "cliquet";

/** A Cliquet API token of `login`'s named `name`, their account made first, as a person makes one in Cliquet. */
async function mint(faux: FauxCliquet, login: string, name: string): Promise<string> {
	const send = (method: string, path: string, body: unknown) =>
		faux.fetch(`https://cliquet.faux.invalid/embed/people/${path}`, {
			method,
			headers: { authorization: `Bearer ${faux.embedToken}`, "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	await send("PUT", login, { email: `${login}@outside.test`, rights: ["build"] });
	return ((await (await send("POST", `${login}/tokens`, { name })).json()) as { token: string }).token;
}

/**
 * A request the outside Cliquet's endpoint heard: its Authorization header, its JSON-RPC method and params, and what a
 * tool's call answered.
 */
type Heard = {
	authorization: string | null;
	method?: string;
	params: Record<string, unknown>;
	result?: CallToolResult;
};

/**
 * Faux Cliquet `faux` at CLIQUET over HTTP, as Mamilou reaches any server the owner adds: its protected resource's
 * metadata names PROVIDER, and its endpoint speaks MCP over plain JSON as the person whose Cliquet token the request
 * carries, answering a request with no token it takes with a 401. Each request to the endpoint goes in `heard`.
 */
function cliquetFetch(faux: FauxCliquet, heard: Heard[]): McpFetch {
	return async (input, init) => {
		const url = new URL(String(input));
		if (url.href === METADATA) {
			return Response.json({ resource: CLIQUET, authorization_servers: [PROVIDER] });
		}
		if (url.href !== CLIQUET) {
			return new Response("not found", { status: 404 });
		}
		const authorization = new Headers(init?.headers).get("authorization");
		const message = (typeof init?.body === "string" ? JSON.parse(init.body) : {}) as {
			id?: number | string;
			method?: string;
			params?: Record<string, unknown>;
		};
		const params = message.params ?? {};
		const request: Heard = { authorization, method: message.method, params };
		heard.push(request);
		const connection: McpConnection | undefined = await faux
			.connectionAs(/^Bearer (.+)$/.exec(authorization ?? "")?.[1] ?? "")
			.catch(() => undefined);
		if (connection === undefined) {
			return new Response("a Cliquet token is needed", {
				status: 401,
				headers: { "www-authenticate": `Bearer resource_metadata="${METADATA}"` },
			});
		}
		if (message.id === undefined) {
			return new Response(null, { status: 202 });
		}
		const answer = (result: unknown) => Response.json({ jsonrpc: "2.0", id: message.id, result });
		switch (message.method) {
			case "initialize":
				return answer({
					protocolVersion: "2025-06-18",
					capabilities: { tools: {} },
					serverInfo: { name: "cliquet", version: "1" },
					instructions: connection.instructions,
				});
			case "tools/list":
				return answer({ tools: await connection.listTools() });
			case "tools/call":
				request.result = await connection.callTool(String(params.name), params.arguments as Record<string, unknown>);
				return answer(request.result);
			default:
				return Response.json({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
		}
	};
}

/** A client the owner typed for a provider that registers none, with its secret. */
type Client = { id: string; secret: string };

type Provider = {
	/** What it answers to a request, as the request reached it. */
	serve: Serve;
	/** The clients Mamilou registered itself as. */
	registered: string[];
	/** Each code exchanged for a token: who signed in, as which client. */
	exchanged: { login: string; client: string }[];
	/** The token given to each login that signed in. */
	given: Record<string, string>;
	/** The browser at sign-in page `address`: `login` signs in, allows Mamilou, and comes back with a code. */
	consent(address: URL, login: string): { state: string; code: string };
};

/**
 * A faux sign-in provider at PROVIDER, as an outside Cliquet names it: OAuth with PKCE, each code bound to its client,
 * challenge and the Cliquet it is for, and exchanged for a token the faux Cliquet takes as that login's. It registers
 * any client Mamilou asks for or, with `typed`, none: it knows only the client the owner typed.
 */
function fauxProvider(faux: FauxCliquet, typed?: Client): Provider {
	const clients = new Map<string, string | undefined>(typed === undefined ? [] : [[typed.id, typed.secret]]);
	const codes = new Map<string, { login: string; client: string; challenge: string }>();
	const provider: Provider = {
		registered: [],
		exchanged: [],
		given: {},
		consent(address, login) {
			assert.equal(`${address.origin}${address.pathname}`, `${PROVIDER}/authorize`, "the provider's sign-in page");
			const asked = address.searchParams;
			const client = asked.get("client_id") ?? "";
			assert.ok(clients.has(client), `${client} is a client the provider knows`);
			assert.equal(asked.get("redirect_uri"), CALLBACK);
			assert.equal(asked.get("resource"), CLIQUET, "for the outside Cliquet");
			const code = `code-${codes.size + 1}`;
			codes.set(code, { login, client, challenge: asked.get("code_challenge") ?? "" });
			return { state: asked.get("state") ?? "", code };
		},
		async serve(url, sent) {
			if (url.pathname === "/.well-known/oauth-authorization-server") {
				return Response.json({
					issuer: PROVIDER,
					authorization_endpoint: `${PROVIDER}/authorize`,
					token_endpoint: `${PROVIDER}/token`,
					...(typed === undefined ? { registration_endpoint: `${PROVIDER}/register` } : {}),
					response_types_supported: ["code"],
					code_challenge_methods_supported: ["S256"],
					token_endpoint_auth_methods_supported: ["client_secret_post", "none"],
				});
			}
			if (url.pathname === "/register" && typed === undefined) {
				const id = `registered-${provider.registered.length + 1}`;
				provider.registered.push(id);
				clients.set(id, undefined);
				return Response.json({ client_id: id, redirect_uris: [CALLBACK] }, { status: 201 });
			}
			if (url.pathname === "/token") {
				const form = new URLSearchParams(sent.body);
				const code = codes.get(form.get("code") ?? "");
				codes.delete(form.get("code") ?? "");
				const client = form.get("client_id") ?? "";
				const proof = createHash("sha256")
					.update(form.get("code_verifier") ?? "")
					.digest("base64url");
				if (
					code === undefined ||
					code.client !== client ||
					clients.get(client) !== (form.get("client_secret") ?? undefined) ||
					code.challenge !== proof ||
					form.get("redirect_uri") !== CALLBACK ||
					form.get("resource") !== CLIQUET
				) {
					return Response.json({ error: "invalid_request" }, { status: 400 });
				}
				const token = await mint(faux, code.login, "sign-in");
				provider.given[code.login] = token;
				provider.exchanged.push({ login: code.login, client });
				return Response.json({ access_token: token, token_type: "Bearer", expires_in: 3600 });
			}
			return new Response("not found", { status: 404 });
		},
	};
	return provider;
}

/** Whose a conversation is: Ann's, Bob's, or shared with the family. */
type Whose = "ann" | "bob" | "shared";

type Outside = {
	owned: ReturnType<typeof catalog>;
	faux: FauxCliquet;
	provider: Provider;
	/** Every request the outside Cliquet's endpoint heard, oldest first. */
	heard: Heard[];
	/** What it heard since the last call: each request's Authorization header, and whom each tool's call acted as. */
	fresh(): { bearers: Set<string | null>; logins: Set<string> };
	/** Call the outside Cliquet's tool `tool` in `whose` conversation. */
	call(
		tool: string,
		whose: Whose,
		args?: Record<string, unknown>,
	): Promise<{ text: string; isError: boolean; details: unknown }>;
	/** The extensions `whose` conversation adds to the host's, once its connectors were synced. */
	added(whose: Whose): Promise<string[]>;
	/**
	 * `person` signs in at the provider as `login`, to the connector, or to read review `review`'s server, as the app's
	 * callback does: the sign-in page their browser went to.
	 */
	signIn(person: string, login: string, review?: string): Promise<URL>;
	/** The owner adds the outside Cliquet with `form`, signing in as `owner` when its review waits for it: its review. */
	add(
		form: Omit<Parameters<ReturnType<typeof catalog>["propose"]>[1], "label" | "sentence" | "address">,
	): Promise<Review>;
};

/**
 * The catalog, the host and the connectors on a fresh Harness, with a fresh faux Cliquet at CLIQUET and its provider at
 * PROVIDER, which knows only the client `typed` when one is given. The host reaches the faux Cliquet directly, and a
 * sign-in both hosts through `publicFetch`, answered here.
 */
async function withOutside(typed: Client | undefined, use: (outside: Outside) => Promise<void>) {
	const registry = createRegistry();
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels(FAUX_MODELS).models, registry },
		context,
	);
	const open = () =>
		harness.commit(async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id, context);
	const conversations: Record<Whose, ConversationId> = { ann: await open(), bob: await open(), shared: await open() };
	const people = new Map([
		[conversations.ann, ANN],
		[conversations.bob, BOB],
	]);
	const personOf = async (id: ConversationId) => people.get(id);
	const seal = sealer(randomBytes(32));
	const faux = fauxCliquet();
	const provider = fauxProvider(faux, typed);
	const heard: Heard[] = [];
	const cliquet = cliquetFetch(faux, heard);
	const signing = signIns({ harness, context, sealer: seal, appUrl: APP, now: Date.now, fetchFor: () => publicFetch });
	const host = connectorHost({
		registry,
		head: [],
		tail: [],
		extras: {},
		guard: async () => undefined,
		sealer: seal,
		fetchFor: (address) => (address === CLIQUET ? cliquet : undefined),
		signIns: () => signing,
		personalKeyOf: async (person, connector) =>
			personalKeyIn(await harness.snapshot(SignInsDoc, context), person, connector),
		isConnected: async (person, connector) =>
			connectedIn(await harness.snapshot(SignInsDoc, context), person, connector),
		personOf,
		calendar: () => {
			throw new Error("no calendar here");
		},
		labels: {},
		name: () => undefined,
	});
	await host.refresh(harness, context);
	const owned = catalog({
		harness,
		context,
		sealer: seal,
		now: Date.now,
		read: (address, as, id) => host.read(address, as, id),
		tidy: async () => undefined,
		validKey: () => true,
		signIn: () => signing.problem(),
		changed: () => host.refresh(harness, context),
		forgetSignIns: (tx, id) => signing.forget(tx, id),
	});
	const keeper = connectors({
		harness,
		context,
		byName: (name) => registry.snapshot().extension(name),
		defaults: () => new Set(host.defaults().map((extension) => extension.name)),
		catalog: () => host.state(),
		isShared: async (_tx, id) => id === conversations.shared,
		audienceOf: async (id) => ({ owner: (await personOf(id)) ?? ANN, shared: id === conversations.shared }),
	});
	let seen = 0;
	let called = 0;
	const outside: Outside = {
		owned,
		faux,
		provider,
		heard,
		fresh() {
			const bearers = new Set(heard.slice(seen).map((request) => request.authorization));
			const logins = new Set(faux.callers.slice(called).map((caller) => caller.login));
			seen = heard.length;
			called = faux.callers.length;
			return { bearers, logins };
		},
		async call(tool, whose, args = {}) {
			const registered = registry
				.snapshot()
				.extension(`mcp-${ID}`)
				?.tools?.find((listed) => listed.name === mcpToolName(ID, tool));
			assert.ok(registered, `the outside Cliquet's ${tool} is installed`);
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
		async signIn(person, login, review) {
			const address = await signing.begin({ person, connector: ID, ...(review === undefined ? {} : { review }) });
			const target = await signing.finish(person, provider.consent(address, login));
			await host.drop(ID, person);
			if (review !== undefined) {
				await owned.readSignedIn(review, await signing.registeredOf(target));
			}
			return address;
		},
		async add(form) {
			const id = await owned.propose(OWNER, { ...FORM, ...form });
			const waiting = await owned.review(id);
			if (waiting !== undefined && waitsForSignIn(waiting)) {
				await outside.signIn(OWNER, "owner", id);
			}
			const review = await owned.review(id);
			assert.ok(review);
			assert.equal(await owned.confirm(OWNER, id, { modes: {}, sentence: "yours" }), ID);
			return review;
		},
	};
	const answer: Serve = (url, sent) => (url.origin === PROVIDER ? provider.serve(url, sent) : cliquet(url, sent));
	try {
		await overLoopback(answer, () => use(outside));
	} finally {
		await host.close();
		await harness.close(context);
	}
}

/** The problem a CatalogError rejection names. */
async function problemOf(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
	} catch (error) {
		return error instanceof CatalogError ? error.problem : String(error);
	}
	return "kept";
}

test("an outside Cliquet added as the family's carries its one token from every conversation, never offers its access tools and draws no screen", async () => {
	await withOutside(undefined, async (outside) => {
		const token = await mint(outside.faux, "smiths", "family");
		outside.faux.add("smiths/shopping", { description: "The Smiths' shopping list.", roles: ["member"], items: [] });
		const review = await outside.add({ header: "Authorization", key: `Bearer ${token}` });
		assert.deepEqual(outside.fresh().bearers, new Set([`Bearer ${token}`]), "read with the family's token");
		// What hands out access to the account is Never, as for the family's apps, and what only a screen may call; the
		// rest is as Cliquet marks it.
		assert.deepEqual(Object.fromEntries(review.tools.map((tool) => [tool.name, tool.mode])), {
			list_apps: "always",
			describe_app: "always",
			execute: "ask",
			show_app: "always",
			screen_call: "never",
			ask_for_app_file: "always",
			upload_app_file: "never",
			accept_share: "auto",
			decline_share: "ask",
			docs: "always",
			build_app: "ask",
			delete_app: "ask",
			create_token: "never",
			leave_group: "ask",
			share_app: "never",
			revoke_share: "never",
		});

		for (const whose of ["ann", "bob", "shared"] as const) {
			assert.ok((await outside.added(whose)).includes(`mcp-${ID}`), `offered in ${whose}'s conversation`);
			assert.equal((await outside.call("list_apps", whose)).isError, false);
		}
		assert.deepEqual(
			outside.fresh(),
			{ bearers: new Set([`Bearer ${token}`]), logins: new Set(["smiths"]) },
			"every call carries `Authorization: Bearer <token>`, and acts as its account",
		);

		// Its show_app names a page for its screens, and the server sends a screen's data: none is drawn all the same.
		const kept = (await outside.owned.state()).entries[ID]?.tools.find((tool) => tool.name === "show_app");
		assert.match(kept?.resourceUri ?? "", /^ui:\/\//);
		const shown = await outside.call("show_app", "ann", { app: "smiths/shopping" });
		assert.equal(shown.isError, false);
		const answered = outside.heard.find((request) => request.params?.name === "show_app")?.result;
		assert.ok(answered?.structuredContent !== undefined, "the server sent a screen's data");
		assert.deepEqual(shown.details, { server: ID, tool: "show_app" }, "the call showed no screen");
		const starts = outside.heard.filter((request) => request.method === "initialize");
		assert.ok(starts.length > 0);
		for (const start of starts) {
			assert.doesNotMatch(
				JSON.stringify(start.params?.capabilities ?? {}),
				/io\.modelcontextprotocol\/ui/,
				"Mamilou never says it draws MCP Apps",
			);
		}
		assert.ok(!outside.heard.some((request) => request.method === "resources/read"), "nor reads a page of them");
	});
});

test("each person signs in to an outside Cliquet through the provider its endpoint names on another host, and only their own calls carry their token", async () => {
	await withOutside(undefined, async (outside) => {
		const { owned, provider } = outside;
		const review = await owned.propose(OWNER, { ...FORM, signIn: true });
		// The endpoint names the provider as its authorization server: the owner's browser goes to its host, then back.
		const address = await outside.signIn(OWNER, "owner", review);
		assert.equal(`${address.origin}${address.pathname}`, `${PROVIDER}/authorize`);
		assert.equal(address.searchParams.get("redirect_uri"), CALLBACK);
		assert.deepEqual(provider.registered, ["registered-1"], "Mamilou registered itself with the provider");
		assert.deepEqual(outside.fresh().bearers, new Set([`Bearer ${provider.given.owner}`]), "read as the owner");
		assert.equal(await owned.confirm(OWNER, review, { modes: {}, sentence: "yours" }), ID);

		await outside.signIn(ANN, "ann");
		assert.deepEqual(provider.exchanged, [
			{ login: "owner", client: "registered-1" },
			{ login: "ann", client: "registered-1" },
		]);
		assert.deepEqual(provider.registered, ["registered-1"], "the client registered for the review is everyone's");
		assert.ok((await outside.added("ann")).includes(`mcp-${ID}`));
		assert.equal((await outside.call("list_apps", "ann")).isError, false);
		assert.deepEqual(outside.fresh(), { bearers: new Set([`Bearer ${provider.given.ann}`]), logins: new Set(["ann"]) });

		// Bob never signed in: his conversations have none of its tools, and a call reaches nothing.
		assert.ok(!(await outside.added("bob")).includes(`mcp-${ID}`));
		const bob = await outside.call("list_apps", "bob");
		assert.equal(bob.isError, true);
		assert.match(bob.text, /is not connected to this connector right now[\s\S]*connect it in Settings/);
		assert.deepEqual(outside.fresh(), { bearers: new Set(), logins: new Set() }, "Cliquet heard nothing from him");

		assert.ok(!(await outside.added("shared")).includes(`mcp-${ID}`));
		const shared = await outside.call("list_apps", "shared");
		assert.equal(shared.isError, true);
		assert.match(shared.text, /not used in a shared conversation/);
		assert.deepEqual(outside.fresh(), { bearers: new Set(), logins: new Set() }, "nothing is sent from there");
	});
});

test("the owner types a client ID for an outside Cliquet whose provider registers none, and each person signs in as that client", async () => {
	const typed = { id: "mamilou-smiths", secret: "smiths-client-secret" };
	await withOutside(typed, async (outside) => {
		const { owned, provider } = outside;
		const waiting = await owned.propose(OWNER, { ...FORM, signIn: true });
		assert.equal(
			await problemOf(outside.signIn(OWNER, "owner", waiting)),
			"signInRefused",
			"without a client ID nobody can sign in: Mamilou cannot register one",
		);
		await owned.cancel(waiting);

		await outside.add({ signIn: true, clientId: typed.id, clientSecret: typed.secret });
		assert.ok(!JSON.stringify(await owned.state()).includes(typed.secret), "its secret is sealed");
		await outside.signIn(ANN, "ann");
		// The provider checked the client's secret with each code.
		assert.deepEqual(provider.exchanged, [
			{ login: "owner", client: typed.id },
			{ login: "ann", client: typed.id },
		]);
		assert.deepEqual(provider.registered, []);
		outside.fresh();
		assert.equal((await outside.call("list_apps", "ann")).isError, false);
		assert.deepEqual(outside.fresh(), { bearers: new Set([`Bearer ${provider.given.ann}`]), logins: new Set(["ann"]) });
	});
});

test("a person types a Cliquet API token as their own key, and their calls carry it after Bearer", async () => {
	await withOutside(undefined, async (outside) => {
		const { faux, owned } = outside;
		await outside.add({
			personalKey: true,
			header: "Authorization",
			prefix: "Bearer",
			key: await mint(faux, "owner", "own key"),
		});
		assert.deepEqual((await owned.state()).entries[ID]?.personalKey, { header: "Authorization", prefix: "Bearer" });
		assert.equal(await problemOf(owned.saveKey(ANN, ID, "cliquet_unknown")), "keyRefused", "one Cliquet refuses");

		const token = await mint(faux, "ann", "own key");
		outside.fresh();
		await owned.saveKey(ANN, ID, token);
		assert.equal((await outside.call("list_apps", "ann")).isError, false);
		assert.deepEqual(
			outside.fresh(),
			{ bearers: new Set([`Bearer ${token}`]), logins: new Set(["ann"]) },
			"checked with it when saved, then called with it",
		);
	});
});

test("an outside Cliquet that takes a sign-in or a token calls one person with their sign-in's token and another with the one he typed", async () => {
	await withOutside(undefined, async (outside) => {
		await outside.add({ signIn: true, personalKey: true, header: "Authorization", prefix: "Bearer" });
		await outside.signIn(ANN, "ann");
		const bob = await mint(outside.faux, "bob", "own key");
		await outside.owned.saveKey(BOB, ID, bob);
		outside.fresh();
		assert.equal((await outside.call("list_apps", "ann")).isError, false);
		assert.deepEqual(outside.fresh(), {
			bearers: new Set([`Bearer ${outside.provider.given.ann}`]),
			logins: new Set(["ann"]),
		});
		assert.equal((await outside.call("list_apps", "bob")).isError, false);
		assert.deepEqual(outside.fresh(), { bearers: new Set([`Bearer ${bob}`]), logins: new Set(["bob"]) });
	});
});

type Agent = Awaited<ReturnType<typeof openAgent>>;

/** The system prompt `person`'s conversation `id` was given, as JSON. */
async function promptOf(agent: Agent, person: string, id: ConversationId): Promise<string> {
	const conversation = await agent.as(person).get(id);
	assert.ok(conversation);
	const view = await viewState(conversation, context);
	const system = JSON.stringify(view.value.entries.filter((entry) => entry.kind === "pi.system"));
	view.dispose();
	return system;
}

test("an outside Cliquet's apps never show on the Apps page or in the prompt's apps, with or without the deployment's own, and its screens are not drawn", async () => {
	const { createApp } = await import("../src/server/app.tsx");
	const appsPage = async (agent: Agent) =>
		createApp(agent, { identify: async () => OWNER }).fetch(new Request("http://localhost/apps"));
	// The outside one is the process's faux Cliquet, reached at the catalog's faux address: only it keeps the beehives.
	fauxApps.reset();
	fauxApps.add("family/beehives", { description: "The hives and their honey.", roles: ["member"], items: [] });

	// Without a Cliquet of the deployment's, there are no family apps: the outside one is a connector like any other.
	let agent = await openAgent();
	try {
		const me = agent.as(OWNER);
		assert.ok(me.catalog);
		const review = await me.catalog.propose(OWNER, { ...FORM, address: DEV_APPS_ENDPOINT });
		assert.equal(await me.catalog.confirm(OWNER, review, { modes: {}, sentence: "yours" }), ID);
		assert.equal(agent.appsOn(), false);
		assert.equal(await me.apps.list(), undefined);
		assert.equal((await appsPage(agent)).status, 404, "no Apps page");

		const chat = await me.start({ text: "show the beehives app", files: [] }, "outside-show", "en");
		assert.match(await lastAnswer(agent, OWNER, chat), /Done in the app: The person now sees the screen/);
		const result = (await (await me.get(chat))?.entries({}, 20, undefined, context))?.items
			.flatMap((entry) => entry.model ?? [])
			.find((message) => message.role === "toolResult");
		assert.ok(result?.role === "toolResult");
		assert.equal(result.toolName, mcpToolName(ID, "show_app"));
		assert.deepEqual(result.details, { server: ID, tool: "show_app" }, "no screen to open again");
		assert.doesNotMatch(await promptOf(agent, OWNER, chat), /beehives/);
	} finally {
		await agent.close();
	}

	// With the deployment's own, its apps are the family's: the outside one's are still nobody's.
	agent = await openAgent(undefined, undefined, undefined, devCliquet(fauxCliquet({ seeded: true })));
	try {
		const me = agent.as(OWNER);
		assert.equal(agent.appsOn(), true);
		const listed = await me.apps.list();
		assert.deepEqual(
			listed?.view.family.map((row) => row.app),
			["family/shopping"],
		);
		assert.doesNotMatch(JSON.stringify(listed), /beehives/);
		const page = await (await appsPage(agent)).text();
		assert.match(page, /class="app-tile-address">family\/shopping</);
		assert.doesNotMatch(page, /family\/beehives|The hives and their honey/, "the Apps page");

		const chat = await me.start({ text: "hello", files: [] }, "outside-hello", "en");
		await lastAnswer(agent, OWNER, chat);
		const prompt = await promptOf(agent, OWNER, chat);
		assert.match(prompt, /family\/shopping: The shopping list/);
		assert.doesNotMatch(prompt, /beehives/, "the prompt's apps");
		assert.ok(
			(await me.connectors.conversation(chat)).some(({ connector, on }) => connector.id === ID && on),
			"the outside one is still a connector there",
		);
		assert.ok(!fauxApps.calls.some((call) => call.tool === "list_apps"), "nothing asks it for its apps");
	} finally {
		await agent.close();
	}
});
