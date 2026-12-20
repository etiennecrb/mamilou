// Signing in as a person to a connector the owner added: a state bound to its person, used once and only while recent,
// what the sign-in keeps sealed, a disconnect and the token it revokes, the connectors a person's conversations then
// have, and a call that carries nobody's sign-in in a shared conversation. The authorization server is the faux one,
// with a revocation endpoint added where a test says so.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { McpFetch } from "@earendil-works/pi-mcp";
import { Catalog, CatalogError } from "../src/agent/catalog.ts";
import { SignInsDoc } from "../src/agent/connectors.ts";
import { DEV_SIGN_IN_ADDRESS, devMcpConnection, devSignInFetch } from "../src/agent/dev-mcp.ts";
import { personalMcpServer } from "../src/agent/mcp.ts";
import { buildModels } from "../src/agent/models.ts";
import { sealer } from "../src/agent/seal.ts";
import { signIns } from "../src/agent/signin.ts";
import { FAUX_MODELS } from "../src/config.ts";

const APP = "http://127.0.0.1:8765";

/**
 * A Harness with a catalog entry `app` that each person signs in to, and the sign-ins on a clock `at` moves; their
 * requests leave through `fetch`, the faux authorization server's unless a test gives another.
 */
async function withSignIns(
	use: (sign: ReturnType<typeof signIns>, harness: Harness, at: { now: number }) => Promise<void>,
	fetch: McpFetch = devSignInFetch(APP),
) {
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels(FAUX_MODELS).models, registry: createRegistry() },
		context,
	);
	await harness.commit(async (tx) => {
		(await tx.doc(Catalog)).entries.app = {
			id: "app",
			label: "App",
			sentence: "An app.",
			address: DEV_SIGN_IN_ADDRESS,
			signIn: {},
			on: true,
			tools: [],
			by: "me@localhost",
			at: 1,
		};
	}, context);
	const at = { now: Date.now() };
	const sign = signIns({
		harness,
		context,
		sealer: sealer(randomBytes(32)),
		appUrl: APP,
		now: () => at.now,
		fetchFor: () => fetch,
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
		const sign = signIns({ harness, context, now: Date.now, fetchFor: () => devSignInFetch(APP) });
		assert.equal(sign.problem(), "noConnectorKey");
		await assert.rejects(
			sign.begin({ person: "ann@family", connector: "app" }),
			(error) => error instanceof CatalogError && error.problem === "noConnectorKey",
		);
	} finally {
		await harness.close(context);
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
