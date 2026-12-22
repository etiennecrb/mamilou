// A person's connection to a connector that takes a sign-in or a key, through the app with APP_URL set: the owner
// adds it by signing in, a person connects with a key, then a sign-in, then a key again, and each call after a change
// goes with what they hold now, never on the connection opened with the other. The faux server behind the faux
// sign-in address (`dev-mcp.ts`) answers only a request that carries a key or a sign-in's token.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-personal-connections-"));
process.env.CONNECTOR_KEY = Buffer.alloc(32, 5).toString("base64");
process.env.APP_URL = "http://127.0.0.1:8765";
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { openAgent } = await import("../src/agent/agent.ts");
const { lastAnswer } = await import("./answers.ts");
const { waitsForSignIn } = await import("../src/agent/catalog-model.ts");
const { DEV_KEY_HEADER, DEV_SIGN_IN_ADDRESS } = await import("../src/agent/dev-mcp.ts");

const OWNER = "me@localhost";
const ANN = "ann@family";

type Agent = Awaited<ReturnType<typeof openAgent>>;

/** The text of the answer to `text`, asked in a new chat of `person`'s, once its run is over. */
async function ask(agent: Agent, person: string, text: string): Promise<string> {
	const id = await agent.as(person).start({ text, files: [] }, `ask-${crypto.randomUUID()}`, "en");
	return lastAnswer(agent, person, id);
}

/** `person` finishes the sign-in begun at `address` with the faux authorization server: the review it was for, if any. */
async function signIn(agent: Agent, person: string, address: URL): Promise<{ review?: string }> {
	const state = address.searchParams.get("state") ?? "";
	return agent.as(person).connectors.signedIn({ state, code: "faux-code" });
}

test("a person who switches between a key and a sign-in is called with what they hold now, never the other", async () => {
	const agent = await openAgent();
	try {
		const me = agent.as(OWNER);
		const ann = agent.as(ANN);
		assert.ok(me.catalog);
		// A key is saved by its person alone: the owner's catalog has no way to save anyone's, in its type or at run time.
		const typed: "saveKey" extends keyof typeof me.catalog ? never : true = true;
		assert.ok(typed);
		assert.equal("saveKey" in me.catalog, false);
		// The owner adds it as each person's, by sign-in or key, and reads it by signing in: they typed no key.
		const review = await me.catalog.propose(OWNER, {
			label: "Dictionary",
			sentence: "Words.",
			address: DEV_SIGN_IN_ADDRESS,
			signIn: true,
			personalKey: true,
			...DEV_KEY_HEADER,
		});
		const waiting = await me.catalog.review(review);
		assert.ok(waiting !== undefined && waitsForSignIn(waiting));
		assert.deepEqual(await signIn(agent, OWNER, await me.catalog.signInFor(review)), { review });
		const id = await me.catalog.confirm(OWNER, review, { modes: {}, sentence: "yours" });
		const entry = (await me.catalog.state()).entries[id];
		assert.ok(entry?.signIn !== undefined);
		assert.deepEqual(entry?.personalKey, DEV_KEY_HEADER);

		const connected = async () =>
			(await ann.connectors.settings()).find(({ connector }) => connector.id === id)?.personal?.connected;
		const works = /The dictionary says: Faux lookup_word/;

		await ann.connectors.saveKey(id, "ann-key");
		assert.equal(await connected(), "key");
		assert.match(await ask(agent, ANN, "look up cat"), works);

		// A sign-in in place of the key: the connection opened with the key is not used again.
		await signIn(agent, ANN, await ann.connectors.connect(id));
		assert.equal(await connected(), "signIn");
		assert.match(await ask(agent, ANN, "look up dog"), works);

		// A key in place of the sign-in: nor is the one opened with the sign-in.
		await ann.connectors.saveKey(id, "ann-new-key");
		assert.equal(await connected(), "key");
		assert.match(await ask(agent, ANN, "look up bird"), works);

		await ann.connectors.disconnect(id);
		assert.equal(await connected(), undefined);
		assert.doesNotMatch(await ask(agent, ANN, "look up fish"), /dictionary/, "no longer offered");
	} finally {
		await agent.close();
	}
});
