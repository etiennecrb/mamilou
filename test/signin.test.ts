// Signing in as a person to a connector the owner added: a state bound to its person, used once and only while recent,
// what the sign-in keeps sealed, a disconnect and the token it revokes, the connectors a person's conversations then
// have, a call that carries nobody's sign-in in a shared conversation, and what is left of a person who left: nothing,
// their sign-ins revoked. The authorization server is the faux one, with a revocation endpoint added where a test
// says so.
import "./instance.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createRegistry, Harness, type Storage } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { McpFetch } from "@earendil-works/pi-mcp";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import { buildModels } from "../src/agent/build-models.ts";
import { DEV_SIGN_IN_ADDRESS, devMcpConnection, devSignInFetch } from "../src/agent/dev-mcp.ts";
import { FAUX_MODELS } from "../src/config.ts";
import { personalKeyPurpose, signInPurpose } from "../src/extensions/connectors/catalog-keys.ts";
import { Catalog, CatalogError } from "../src/extensions/connectors/catalog-model.ts";
import {
	Connections,
	forgetConnectionsOf,
	forgetSignIns,
	keepPersonalKey,
	SignInsDoc,
} from "../src/extensions/connectors/connector-model.ts";
import { signIns } from "../src/extensions/connectors/signin.ts";
import { openDatabase } from "../src/extensions/conversations/threads.ts";
import { personalMcpServer } from "../src/shared/mcp.ts";
import { sealer } from "../src/shared/seal.ts";
import { problemOf } from "./connector-fixture.ts";
import { notWhole, storedRevisions } from "./revisions.ts";

const APP = "http://127.0.0.1:8765";

/** The key the sign-ins of these tests are sealed with. */
const seal = sealer(randomBytes(32));

/**
 * A Harness with two catalog entries, `app` and `mail`, that each person signs in to, and the sign-ins on a clock `at`
 * moves; their requests leave through `fetch`, the faux authorization server's unless a test gives another. It is
 * kept in memory, unless a test gives a storage to read afterwards.
 */
async function withSignIns(
	use: (sign: ReturnType<typeof signIns>, harness: Harness, at: { now: number }) => Promise<void>,
	fetch: McpFetch = devSignInFetch(APP),
	storage: Storage = new MemoryStorage(),
) {
	const harness = await Harness.open(
		storage,
		{ models: buildModels(FAUX_MODELS).models, registry: createRegistry() },
		context,
	);
	await harness.commit(async (tx) => {
		const entries = (await tx.doc(Catalog)).entries;
		for (const id of ["app", "mail"]) {
			entries[id] = {
				id,
				label: "App",
				sentence: "An app.",
				address: DEV_SIGN_IN_ADDRESS,
				signIn: {},
				on: true,
				tools: [],
				by: "me@localhost",
				at: 1,
			};
		}
	}, context);
	const at = { now: Date.now() };
	const sign = signIns({
		harness,
		context,
		sealer: seal,
		appUrl: APP,
		now: () => at.now,
		clientName: () => "Mamilou",
		signInFetchFor: () => fetch,
	});
	try {
		await use(sign, harness, at);
	} finally {
		await harness.close(context);
	}
}

test("a sign-in comes back only to its own person, once, while recent, and keeps its token sealed", async () => {
	await withSignIns(async (sign, harness, at) => {
		const address = await sign.begin({ person: "ann@family", connector: "app" });
		assert.equal(address.origin + address.pathname, `${APP}/settings/connectors/callback`);
		assert.equal(address.searchParams.get("redirect_uri"), `${APP}/settings/connectors/callback`);
		const state = address.searchParams.get("state") ?? "";
		assert.ok(state.length >= 32);

		await assert.rejects(
			sign.finish("bob@family", { state, code: "x" }),
			CatalogError,
			"another person's state is refused, and used up",
		);
		await assert.rejects(sign.finish("ann@family", { state, code: "x" }), CatalogError, "used once");

		const again = (await sign.begin({ person: "ann@family", connector: "app" })).searchParams.get("state");
		assert.notEqual(again, state, "each sign-in has a new state");
		at.now += 11 * 60_000;
		await assert.rejects(sign.finish("ann@family", { state: again ?? "", code: "x" }), CatalogError, "too old");

		const fresh = (await sign.begin({ person: "ann@family", connector: "app" })).searchParams.get("state");
		assert.deepEqual(await sign.finish("ann@family", { state: fresh ?? "", code: "faux-code" }), {
			person: "ann@family",
			connector: "app",
		});
		const kept = await harness.snapshot(SignInsDoc, context);
		assert.equal(kept?.people["ann@family"]?.app?.connected, true);
		assert.ok(!JSON.stringify(kept).includes("faux-token"), "the token is sealed");
		assert.deepEqual(kept?.pending, {}, "no sign-in left under way");

		await sign.disconnect("ann@family", "app");
		assert.equal((await harness.snapshot(SignInsDoc, context))?.people["ann@family"]?.app, undefined);
	});
});

test("without APP_URL or CONNECTOR_KEY nobody signs in", async () => {
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels(FAUX_MODELS).models, registry: createRegistry() },
		context,
	);
	try {
		const sign = signIns({
			harness,
			context,
			now: Date.now,
			clientName: () => "Mamilou",
			signInFetchFor: () => devSignInFetch(APP),
		});
		assert.equal(sign.problem(), "noConnectorKey");
		await assert.rejects(
			sign.begin({ person: "ann@family", connector: "app" }),
			(error) => error instanceof CatalogError && error.problem === "noConnectorKey",
		);
	} finally {
		await harness.close(context);
	}
});

test("a sign-in whose server registers no client, or has no sign-in, wants the client ID, and one that fails may be tried again", async ({
	mock,
}) => {
	mock.method(console, "error", () => undefined);
	const faux = devSignInFetch(APP);
	const registering =
		(status: number): McpFetch =>
		async (input, init) =>
			String(input).endsWith("/register") ? new Response("no", { status }) : faux(input, init);
	const nothing: McpFetch = async () => new Response("not found", { status: 404 });
	const away: McpFetch = async () => {
		throw new TypeError("fetch failed");
	};
	for (const [fetch, problem, what] of [
		[registering(403), "notRegistered", "it registers nobody"],
		[nothing, "notRegistered", "it has no sign-in"],
		[registering(429), "signInRefused", "it takes no more for now"],
		[registering(500), "signInRefused", "it fails"],
		[away, "signInRefused", "it is away"],
	] as const) {
		await withSignIns(async (sign) => {
			assert.equal(await problemOf(sign.begin({ person: "ann@family", connector: "app" })), problem, what);
		}, fetch);
	}
});

test("a connector each person signs in to calls as the conversation's person, and as nobody in a shared one", async () => {
	const asked: string[] = [];
	const server = personalMcpServer(
		"app",
		{ tools: [{ name: "lookup_word", inputSchema: { type: "object" } }] },
		"App: an app.",
		{
			personOf: async (id) => (id === 1 ? "ann@family" : { refused: "Not in a shared conversation." }),
			optionsFor: async (person) => {
				asked.push(person);
				return { name: "app", url: DEV_SIGN_IN_ADDRESS, connect: async () => devMcpConnection() };
			},
		},
	);
	const call = (conversationId: number) =>
		server.extension.tools?.[0]?.execute({ word: "cat" }, { conversationId } as never, context);
	assert.match(JSON.stringify((await call(1))?.output), /Faux lookup_word/);
	const shared = await call(2);
	assert.equal(shared?.isError, true);
	assert.match(JSON.stringify(shared?.output), /shared conversation/);
	await call(1);
	assert.deepEqual(asked, ["ann@family"], "one connection per person, kept between calls");
	await server.close();
});

test("a sign-in finishes with its own verifier, though another was started meanwhile", async () => {
	await withSignIns(async (sign, harness) => {
		const first = (await sign.begin({ person: "ann@family", connector: "app" })).searchParams.get("state") ?? "";
		const second = (await sign.begin({ person: "ann@family", connector: "app" })).searchParams.get("state") ?? "";
		const kept = await harness.snapshot(SignInsDoc, context);
		assert.notDeepEqual(kept?.pending[first]?.verifier, kept?.pending[second]?.verifier);
		await sign.finish("ann@family", { state: first, code: "faux-code" });
		assert.equal((await harness.snapshot(SignInsDoc, context))?.people["ann@family"]?.app?.connected, true);
	});
});

/** What a revocation endpoint was sent: the form's fields, and whether the request can be timed out. */
type Revocation = { fields: Record<string, string>; timed: boolean };

/**
 * The faux authorization server, hearing in `heard` what is sent to `/revoke`, which answers as `answer` says. With
 * `offered`, its metadata names that endpoint, as a server that revokes tokens does.
 */
function revoking(
	heard: Revocation[],
	{
		offered = true,
		answer = () => new Response(null, { status: 200 }),
	}: { offered?: boolean; answer?: () => Response } = {},
): McpFetch {
	const faux = devSignInFetch(APP);
	return async (input, init) => {
		const url = new URL(String(input));
		if (url.pathname === "/revoke") {
			const fields = Object.fromEntries(new URLSearchParams(String(init?.body)));
			heard.push({ fields, timed: init?.signal instanceof AbortSignal });
			return answer();
		}
		const response = await faux(input, init);
		return offered && url.pathname.startsWith("/.well-known/oauth-authorization-server")
			? Response.json({ ...(await response.json()), revocation_endpoint: "https://faux.invalid/revoke" })
			: response;
	};
}

/** Signs `person` in to `connector`, through the faux server. */
async function signedIn(sign: ReturnType<typeof signIns>, person: string, connector: string) {
	const state = (await sign.begin({ person, connector })).searchParams.get("state") ?? "";
	await sign.finish(person, { state, code: "faux-code" });
}

test("a disconnect revokes the sign-in's refresh token at a server that offers it, and asks nothing of one that does not", async () => {
	const heard: Revocation[] = [];
	await withSignIns(async (sign, harness) => {
		await signedIn(sign, "ann@family", "app");
		await sign.disconnect("ann@family", "app");
		assert.deepEqual(heard, [{ fields: { token: "faux-refresh", client_id: "faux-client" }, timed: true }]);
		assert.equal((await harness.snapshot(SignInsDoc, context))?.people["ann@family"]?.app, undefined);
		// Nothing is left to forget or revoke.
		await sign.disconnect("ann@family", "app");
		assert.equal(heard.length, 1);
	}, revoking(heard));

	const unasked: Revocation[] = [];
	await withSignIns(
		async (sign, harness) => {
			await signedIn(sign, "ann@family", "app");
			await sign.disconnect("ann@family", "app");
			assert.equal((await harness.snapshot(SignInsDoc, context))?.people["ann@family"]?.app, undefined);
			assert.deepEqual(unasked, []);
		},
		revoking(unasked, { offered: false }),
	);
});

test("a sign-in made with the client the owner typed is revoked as that client, with its secret when it has one", async () => {
	for (const secret of [undefined, "typed-secret"]) {
		const heard: Revocation[] = [];
		await withSignIns(async (sign, harness) => {
			await harness.commit(async (tx) => {
				const entry = (await tx.doc(Catalog)).entries.app;
				assert.ok(entry);
				entry.signIn = {
					clientId: "typed-client",
					...(secret === undefined ? {} : { clientSecret: seal.seal(secret, signInPurpose("app")) }),
				};
			}, context);
			const fields = {
				token: "faux-refresh",
				client_id: "typed-client",
				...(secret === undefined ? {} : { client_secret: secret }),
			};
			await signedIn(sign, "ann@family", "app");
			await sign.disconnect("ann@family", "app");
			assert.deepEqual(heard, [{ fields, timed: true }], "at a disconnect");
			await signedIn(sign, "ann@family", "app");
			await sign.revokeForgotten(
				"ann@family",
				await harness.commit((tx) => forgetConnectionsOf(tx, "ann@family"), context),
			);
			assert.deepEqual(heard[1], { fields, timed: true }, "and once they left");
		}, revoking(heard));
	}
});

test("nothing is kept of a person who left, their sign-ins are revoked, and one they had under way cannot be finished", async () => {
	const heard: Revocation[] = [];
	await withSignIns(async (sign, harness) => {
		await signedIn(sign, "ann@family", "app");
		await signedIn(sign, "ann@family", "mail");
		await signedIn(sign, "bob@family", "app");
		const under = (await sign.begin({ person: "ann@family", connector: "app" })).searchParams.get("state") ?? "";
		const bobs = (await sign.begin({ person: "bob@family", connector: "mail" })).searchParams.get("state") ?? "";
		await harness.commit(async (tx) => {
			// A key Ann typed for another connector, and what each of them chose in Settings.
			const typed = seal.seal("ann-key", personalKeyPurpose("notes", "ann@family"));
			await keepPersonalKey(tx, "ann@family", "notes", typed);
			const choices = await tx.doc(Connections);
			choices.people = { "ann@family": { app: false }, "bob@family": { app: true } };
		}, context);

		const forgotten = await harness.commit((tx) => forgetConnectionsOf(tx, "ann@family"), context);
		assert.deepEqual(Object.keys(forgotten).sort(), ["app", "mail", "notes"]);
		const kept = await harness.snapshot(SignInsDoc, context);
		assert.deepEqual(Object.keys(kept?.people ?? {}), ["bob@family"]);
		assert.deepEqual(Object.keys(kept?.pending ?? {}), [bobs]);
		assert.deepEqual(await harness.snapshot(Connections, context), { people: { "bob@family": { app: true } } });
		assert.equal(heard.length, 0, "nothing is revoked before the commit is stored");

		await sign.revokeForgotten("ann@family", forgotten);
		assert.deepEqual(
			heard.map((revocation) => revocation.fields),
			[
				{ token: "faux-refresh", client_id: "faux-client" },
				{ token: "faux-refresh", client_id: "faux-client" },
			],
			"each sign-in, and not the key they typed",
		);

		await assert.rejects(sign.finish("ann@family", { state: under, code: "faux-code" }), CatalogError);
		assert.equal((await harness.snapshot(SignInsDoc, context))?.people["ann@family"], undefined);

		// Run again, it finds nothing and changes nothing.
		assert.deepEqual(await harness.commit((tx) => forgetConnectionsOf(tx, "ann@family"), context), {});
		assert.deepEqual(await harness.snapshot(SignInsDoc, context), kept);
		await sign.finish("bob@family", { state: bobs, code: "faux-code" });
		assert.equal((await harness.snapshot(SignInsDoc, context))?.people["bob@family"]?.mail?.connected, true);
	}, revoking(heard));
});

test("a sign-in that ended holds no token: it is forgotten with the rest, nothing is revoked, and a late call brings nothing back", async () => {
	const heard: Revocation[] = [];
	const faux = revoking(heard);
	let renewing = true;
	const fetch: McpFetch = async (input, init) =>
		!renewing && new URL(String(input)).pathname === "/token"
			? Response.json({ error: "invalid_grant" }, { status: 400 })
			: faux(input, init);
	await withSignIns(async (sign, harness) => {
		const ann = { person: "ann@family", connector: "app" };
		await signedIn(sign, ann.person, ann.connector);
		// A call the server refuses, as the transport tells its auth: the token it carried, and the 401.
		const refuse = async () =>
			(await sign.authProvider(ann)).onUnauthorized?.({
				response: new Response(null, { status: 401 }),
				serverUrl: new URL(DEV_SIGN_IN_ADDRESS),
				fetch,
				token: "faux-token",
			});
		// The server refuses its renewal for good: her sign-in ends, and holds no token.
		renewing = false;
		await assert.rejects(refuse(), McpOAuthAuthorizationRequiredError);
		assert.equal((await harness.snapshot(SignInsDoc, context))?.people[ann.person]?.app?.connected, false);

		const forgotten = await harness.commit((tx) => forgetConnectionsOf(tx, ann.person), context);
		assert.deepEqual(Object.keys(forgotten), ["app"]);
		const kept = await harness.snapshot(SignInsDoc, context);
		assert.equal(kept?.people[ann.person], undefined);
		await sign.revokeForgotten(ann.person, forgotten);
		assert.equal(heard.length, 0, "its server names where to revoke, and there is no token to send");

		// A call of hers still under way is refused once she is gone: ending its sign-in writes nothing.
		await assert.rejects(refuse(), McpOAuthAuthorizationRequiredError);
		assert.deepEqual(await harness.snapshot(SignInsDoc, context), kept);
	}, fetch);
});

test("a revocation the server refuses, fails or never answers throws nothing, and its token is never logged", async (t) => {
	const logged = t.mock.method(console, "error", () => undefined);
	const failures: (() => Response)[] = [
		() => new Response("no", { status: 500 }),
		() => {
			throw new TypeError("fetch failed");
		},
		// What the request's own timeout does to it.
		() => {
			throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
		},
	];
	for (const answer of failures) {
		const heard: Revocation[] = [];
		await withSignIns(
			async (sign, harness) => {
				await signedIn(sign, "ann@family", "app");
				const forgotten = await harness.commit((tx) => forgetConnectionsOf(tx, "ann@family"), context);
				await sign.revokeForgotten("ann@family", forgotten);
				assert.deepEqual(heard, [{ fields: { token: "faux-refresh", client_id: "faux-client" }, timed: true }]);
			},
			revoking(heard, { answer }),
		);
	}
	assert.equal(logged.mock.callCount(), failures.length, "each failure is logged");
	const lines = logged.mock.calls.map((call) => call.arguments.map(String).join(" "));
	assert.ok(lines.every((line) => /revoking a sign-in to the app connector failed/.test(line)));
	assert.ok(!lines.some((line) => /faux-(refresh|token)/.test(line)));
});

test("no stored revision of the sign-ins or the switches keeps anything of a person who left", async () => {
	const directory = mkdtempSync(join(tmpdir(), "mamilou-signin-"));
	const path = join(directory, "app.sqlite");
	try {
		const { storage } = await openDatabase(path);
		await withSignIns(
			async (sign, harness) => {
				await signedIn(sign, "ann@family", "app");
				await signedIn(sign, "bob@family", "app");
				await sign.begin({ person: "ann@family", connector: "mail" });
				await harness.commit(async (tx) => {
					const choices = await tx.doc(Connections);
					choices.people = { "ann@family": { app: false }, "bob@family": { app: true } };
				}, context);
				await harness.commit((tx) => forgetConnectionsOf(tx, "ann@family"), context);
			},
			undefined,
			storage,
		);
		const revisions = storedRevisions(path, ["connectors.credentials", "connectors.choices"]);
		assert.deepEqual(revisions.map((revision) => revision.kind).sort(), [
			"connectors.choices",
			"connectors.credentials",
		]);
		assert.deepEqual(notWhole(revisions), [], "each is one whole value");
		assert.ok(revisions.every((revision) => revision.content.includes("bob@family")));
		assert.ok(!revisions.some((revision) => revision.content.includes("ann@family")));
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("a sign-in finished after its connector was removed is kept nowhere", async () => {
	/** What happens while the authorization server exchanges a code. */
	let exchanging: () => Promise<void> = async () => undefined;
	await withSignIns(
		async (sign, harness) => {
			const state = (await sign.begin({ person: "ann@family", connector: "app" })).searchParams.get("state") ?? "";
			// As `remove` does, in one commit.
			exchanging = () =>
				harness.commit(async (tx) => {
					delete (await tx.doc(Catalog)).entries.app;
					await forgetSignIns(tx, "app");
				}, context);
			await assert.rejects(
				sign.finish("ann@family", { state, code: "faux-code" }),
				(error) => error instanceof CatalogError && error.problem === "gone",
			);
			assert.deepEqual((await harness.snapshot(SignInsDoc, context))?.people["ann@family"], {});
		},
		async (input, init) => {
			if (new URL(String(input)).pathname === "/token") {
				await exchanging();
			}
			return devSignInFetch(APP)(input, init);
		},
	);
});
