// The accounts the app keeps in the deployment's own Cliquet (`cliquet-accounts.ts`): the family's made and its token
// minted at the first need, once however many ask, kept sealed in `app.sign-ins`, and minted again only when Cliquet
// refuses it. The faux Cliquet (`dev-apps.ts`) stands in for the network.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { cliquetEmbed } from "../src/agent/cliquet.ts";
import { cliquetAccounts, FAMILY_ACCOUNT, tokenPurpose } from "../src/agent/cliquet-accounts.ts";
import { SignInsDoc } from "../src/agent/connectors.ts";
import { DEV_CLIQUET_URL, devCliquet, fauxCliquet } from "../src/agent/dev-apps.ts";
import { bearerConnection } from "../src/agent/mcp.ts";
import { buildModels } from "../src/agent/models.ts";
import { SEAL_KEY_BYTES, sealer } from "../src/agent/seal.ts";

/** A faux Cliquet, the accounts over it in a fresh Harness, and the number of tokens minted so far. */
async function setUp(sealed = true) {
	const faux = fauxCliquet({ seeded: true });
	let mints = 0;
	const counting: typeof fetch = async (input, init) => {
		if (init?.method === "POST" && String(input).endsWith("/tokens")) {
			mints += 1;
		}
		return faux.fetch(input, init);
	};
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	const seal = sealer(randomBytes(SEAL_KEY_BYTES));
	const open = () =>
		cliquetAccounts({
			harness,
			context,
			url: DEV_CLIQUET_URL,
			embed: cliquetEmbed({ url: DEV_CLIQUET_URL, token: faux.embedToken, fetch: counting }),
			...(sealed ? { sealer: seal } : {}),
		});
	return { faux, harness, seal, open, mints: () => mints };
}

test("the family's account is made at the first need, its token minted once however many ask, and kept sealed for that account alone", async () => {
	const { harness, seal, open, mints } = await setUp();
	try {
		const accounts = open();
		const secrets = await Promise.all([1, 2, 3].map(() => accounts.secret(FAMILY_ACCOUNT, "own")));
		assert.equal(new Set(secrets).size, 1, "every asker gets the same token");
		assert.equal(mints(), 1, "minted once: a second mint would revoke the first");
		const kept = (await harness.snapshot(SignInsDoc, context))?.cliquet?.family?.own;
		assert.ok(kept);
		assert.doesNotMatch(JSON.stringify(kept), new RegExp(secrets[0] ?? "-"), "never in the clear");
		assert.equal(seal.open(kept, tokenPurpose("family", "own")), secrets[0]);
		assert.equal(seal.open(kept, tokenPurpose("marie", "own")), undefined, "it opens for no other account");

		// The next start opens the one kept, and mints none.
		assert.equal(await open().secret(FAMILY_ACCOUNT, "own"), secrets[0]);
		assert.equal(mints(), 1);
	} finally {
		await harness.close(context);
	}
});

test("a token Cliquet refuses is minted again once, and a refusal of one already replaced mints none", async () => {
	const { harness, open, mints } = await setUp();
	try {
		const accounts = open();
		const first = await accounts.secret(FAMILY_ACCOUNT, "own");
		await Promise.all([accounts.refused(FAMILY_ACCOUNT, "own", first), accounts.refused(FAMILY_ACCOUNT, "own", first)]);
		const second = await accounts.secret(FAMILY_ACCOUNT, "own");
		assert.notEqual(second, first);
		assert.equal(mints(), 2, "two calls refused at once mint one token");
		await accounts.refused(FAMILY_ACCOUNT, "own", first);
		assert.equal(mints(), 2, "a late refusal of the old token mints none");
		assert.equal(await open().secret(FAMILY_ACCOUNT, "own"), second, "the new one is kept");
	} finally {
		await harness.close(context);
	}
});

test("without CONNECTOR_KEY the token is kept in memory alone", async () => {
	const { harness, open, mints } = await setUp(false);
	try {
		const accounts = open();
		const secret = await accounts.secret(FAMILY_ACCOUNT, "own");
		assert.equal(await accounts.secret(FAMILY_ACCOUNT, "own"), secret);
		assert.equal((await harness.snapshot(SignInsDoc, context))?.cliquet, undefined, "nothing stored");
		assert.equal(mints(), 1);
	} finally {
		await harness.close(context);
	}
});

test("a connection as the family's account opens again with a new token when Cliquet forgot the one it carried", async () => {
	const { faux, harness, open, mints } = await setUp();
	try {
		const connection = open().connection();
		assert.equal(connection.url, `${DEV_CLIQUET_URL}/me/mcp`);
		const reach = devCliquet(faux).connect;
		assert.ok(reach);
		const connect = bearerConnection(connection, (headers) => reach(connection.url, headers));
		const opened = await connect();
		assert.ok((await opened.listTools()).some((tool) => tool.name === "list_apps"));
		// As after a dev restart: the faux Cliquet forgot every token.
		faux.reset();
		const listed = await opened.callTool("list_apps", {});
		assert.notEqual(listed.isError, true, "the call refused is asked again with the new token");
		assert.equal(mints(), 2);
		await opened.close();
	} finally {
		await harness.close(context);
	}
});
