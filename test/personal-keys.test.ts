// Each person's own key to a connector the owner made each person's: the owner names its header and the word before
// the key, and reads the server with their own key; a person's key is checked against the server, sealed for them, and
// sent only on their own calls, read again at each request; it is never offered or sent in a shared conversation; a
// connector may take a sign-in or a key, one person each way; a person with no connection to it is refused before any
// request; a sign-in whose token the server refuses and that cannot be renewed ends, so Settings offers Connect again
// and the next call is refused too; and the family's key still reaches everyone. The faux server that takes a key
// (`dev-mcp.ts`) is reached through a `fetch` that hears every request's key.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { McpOAuthState } from "@earendil-works/pi-mcp/oauth";

// The app below runs with CONNECTOR_KEY and without APP_URL: a key needs no sign-in's address.
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-personal-keys-"));
process.env.CONNECTOR_KEY = Buffer.alloc(32, 9).toString("base64");
delete process.env.APP_URL;
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { openAgent } = await import("../src/agent/agent.ts");
const { lastAnswer } = await import("./answers.ts");
const { APP, ANN, BOB, OWNER, problemOf, withConnectors } = await import("./connector-fixture.ts");
type Connectors = import("./connector-fixture.ts").Connectors;
type Whose = import("./connector-fixture.ts").Whose;
const { Catalog, CatalogError, keyPurpose, personalKeyPurpose, signInPurpose, waitsForSignIn } = await import(
	"../src/agent/catalog.ts"
);
type CatalogEntry = import("../src/agent/catalog.ts").CatalogEntry;
const { keepPersonalKey, SignInsDoc } = await import("../src/agent/connectors.ts");
const { DEV_KEY_ADDRESS, DEV_KEY_HEADER, DEV_KEY_REFUSED, DEV_SIGN_IN_ADDRESS, devKeyFetch, devSignInFetch } =
	await import("../src/agent/dev-mcp.ts");
type DevKeyRequest = import("../src/agent/dev-mcp.ts").DevKeyRequest;
const { SettingsDialog } = await import("../src/ui/settings.tsx");

/** The faux dictionary's tools, as a review keeps them. */
const TOOLS: CatalogEntry["tools"] = [
	{ name: "lookup_word", description: "Looks up a word.", inputSchema: { type: "object" }, mode: "always" },
];

/** A catalog entry at `address`, each person's or the family's as `rest` says. */
function entry(id: string, address: string, rest: Partial<CatalogEntry>): CatalogEntry {
	return { id, label: id, sentence: "Words.", address, on: true, tools: TOOLS, by: OWNER, at: 1, ...rest };
}

const PERSONAL_KEY = { header: DEV_KEY_HEADER.header, prefix: DEV_KEY_HEADER.prefix };

type Keys = Omit<Connectors, "call"> & {
	/** Every request the faux key server heard, oldest first. */
	heard: DevKeyRequest[];
	/** The catalog's clock. */
	at: { now: number };
	/**
	 * The tokens the faux server refuses, by the status it answers a request with one, once heard: 401, a token it takes
	 * no more, or 403, one short of the scope a call needs.
	 */
	refusing: Map<string, 401 | 403>;
	/**
	 * What the faux authorization server answers a request of a call's sign-in to `path` with, when set and it answers:
	 * else what it always does, new tokens at a renewal included.
	 */
	authorization: { answer?: (path: string) => Promise<Response | undefined> };
	/** Call the faux dictionary's lookup of connector `id` in `whose` conversation: its text, and whether it failed. */
	call(id: string, whose: Whose): Promise<{ text: string; isError: boolean }>;
	/** The keys the faux server heard since the last call of `fresh`, by method. */
	fresh(): (string | undefined)[];
};

/**
 * The catalog, the host and the connectors on a fresh Harness with `entries`, the faux key server reached at
 * DEV_KEY_ADDRESS, and at DEV_SIGN_IN_ADDRESS too for a connector that takes a sign-in or a key, its authorization
 * server the faux one. Without `appUrl`, nobody can sign in.
 */
async function withKeys(entries: CatalogEntry[], use: (keys: Keys) => Promise<void>, appUrl?: string) {
	const heard: DevKeyRequest[] = [];
	const takes = devKeyFetch((request) => heard.push(request));
	const refusing: Keys["refusing"] = new Map();
	const server = async (init?: RequestInit) => {
		const key = new Headers(init?.headers).get(DEV_KEY_HEADER.header)?.slice(`${DEV_KEY_HEADER.prefix} `.length);
		const status = key === undefined ? undefined : refusing.get(key);
		if (status === undefined) {
			return takes(DEV_KEY_ADDRESS, init);
		}
		heard.push({ key, method: undefined });
		const headers = new Headers();
		if (status === 403) {
			headers.set("www-authenticate", 'Bearer error="insufficient_scope", scope="words"');
		}
		return new Response("refused", { status, headers });
	};
	const authorization: Keys["authorization"] = {};
	const at = { now: 1_000 };
	const reach = {
		entries,
		// The connector that takes a sign-in or a key is at the faux sign-in address, whose metadata names it. What a
		// call's sign-in asks elsewhere, once refused, goes to the faux authorization server, unless `authorization`
		// answers it.
		fetchFor: (address: string) =>
			[DEV_KEY_ADDRESS, DEV_SIGN_IN_ADDRESS].includes(address)
				? async (input: string | URL, init?: RequestInit) => {
						if (String(input) === address) {
							return server(init);
						}
						const answered = await authorization.answer?.(new URL(String(input)).pathname);
						return answered ?? devSignInFetch(APP)(input, init);
					}
				: undefined,
		signInFetch: devSignInFetch(APP),
		...(appUrl === undefined ? {} : { appUrl }),
		now: () => at.now,
	};
	await withConnectors(reach, async (fixture) => {
		let seen = 0;
		await use({
			...fixture,
			heard,
			at,
			refusing,
			authorization,
			async call(id, whose) {
				const { text, isError } = await fixture.call(id, "lookup_word", whose, { word: "cat" });
				return { text, isError };
			},
			fresh() {
				const keysHeard = heard.slice(seen).map((request) => request.key);
				seen = heard.length;
				return keysHeard;
			},
		});
	});
}

test("a person's own key goes on their calls only, in the header the owner named after its word", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		await keys.owned.saveKey(ANN, "dict", "  ann-key  ");
		const read = keys.fresh();
		assert.ok(
			read.length > 0 && read.every((key) => key === "ann-key"),
			"the server is read with it before it is kept",
		);
		const doc = await keys.harness.snapshot(SignInsDoc, context);
		assert.equal(doc?.people[ANN]?.dict?.key, true);
		assert.equal(doc?.people[ANN]?.dict?.connected, true);
		assert.ok(!JSON.stringify(doc).includes("ann-key"), "it is sealed");

		const ann = await keys.call("dict", "ann");
		assert.deepEqual(ann, { text: 'Faux lookup_word: {"word":"cat"}', isError: false });
		const sent = keys.fresh();
		assert.ok(sent.length > 0 && sent.every((key) => key === "ann-key"), "as `Authorization: Bearer ann-key`");

		const bob = await keys.call("dict", "bob");
		assert.equal(bob.isError, true);
		assert.match(bob.text, /^The person is not connected to this connector right now, so the call was not made\./);
		assert.deepEqual(keys.fresh(), [], "Bob, not connected, makes no request");

		// The connectors a person's conversations have: Ann's has it, Bob's has none of its tools.
		const ids = async (person: string) =>
			(await keys.keeper.of(person).draft()).map(({ connector }) => connector.id).filter((id) => id === "dict");
		assert.deepEqual(await ids(ANN), ["dict"]);
		assert.deepEqual(await ids(BOB), []);
		const setting = async (person: string) =>
			(await keys.keeper.of(person).settings()).find(({ connector }) => connector.id === "dict")?.personal;
		assert.deepEqual(await setting(ANN), { signIn: false, key: PERSONAL_KEY, connected: "key" });
		assert.deepEqual(await setting(BOB), { signIn: false, key: PERSONAL_KEY });
	});
});

/** What a call reads, refused before any request, as a person not connected now. */
const NOT_CONNECTED = {
	text: "The person is not connected to this connector right now, so the call was not made. Tell them they can connect it in Settings, Connectors, then try again.",
	isError: true,
};

/** What a call reads when the server refused it though the person's sign-in still holds. */
const HELD = {
	text: "The server refused this call though the person's sign-in still holds, so the call was not made. Try again in a moment; if it keeps failing, tell them to disconnect the connector in Settings, Connectors, and connect it again.",
	isError: true,
};

/** Keep `tokens` as `person`'s sign-in to connector `signed`, Ann's by default, connected, as a finished one would. */
async function signedIn(
	keys: Keys,
	tokens: { access_token: string; refresh_token?: string },
	person = ANN,
): Promise<void> {
	const state = { serverUrl: DEV_SIGN_IN_ADDRESS, tokens: { token_type: "Bearer", ...tokens } };
	await keys.harness.commit(async (tx) => {
		(await tx.doc(SignInsDoc)).people[person] = {
			signed: { sealed: keys.seal.seal(JSON.stringify(state), signInPurpose("signed", person)), connected: true },
		};
	}, context);
}

/** Ann's sign-in to connector `signed`: whether it is connected, and what it keeps, opened. */
async function annsSignIn(keys: Keys) {
	const kept = (await keys.harness.snapshot(SignInsDoc, context))?.people[ANN]?.signed;
	const opened = kept === undefined ? undefined : keys.seal.open(kept.sealed, signInPurpose("signed", ANN));
	return {
		connected: kept?.connected,
		state: opened === undefined ? undefined : (JSON.parse(opened) as McpOAuthState),
	};
}

/**
 * Ann's sign-in to connector `signed` ended during her call: it keeps its client and the server's metadata, but no
 * token, nor a state or verifier the call left; Settings offers her Connect again; and her next call is refused before
 * any request, though her connection may still be open.
 */
async function assertEnded(keys: Keys): Promise<void> {
	const { connected, state } = await annsSignIn(keys);
	assert.equal(connected, false, "her sign-in is not connected");
	assert.deepEqual(Object.keys(state ?? {}).sort(), ["clientInformation", "discovery", "serverUrl"]);
	const settings = String(
		await SettingsDialog({
			next: "/",
			language: "en",
			theme: "system",
			viewer: { email: ANN, name: "Ann", connectors: await keys.keeper.of(ANN).settings() },
		}).toString(),
	);
	assert.match(settings, /hx-post="\/settings\/connectors\/signed\/connect"/, "Settings offers Connect again");
	assert.doesNotMatch(settings, /\/settings\/connectors\/signed\/disconnect/);
	assert.deepEqual(await keys.call("signed", "ann"), NOT_CONNECTED);
	assert.deepEqual(keys.fresh(), [], "nothing reaches the server");
}

test("a call as a person not connected now sends nothing, and a sign-in whose token is refused during a call, with nothing to renew it, ends", async () => {
	await withKeys(
		[entry("signed", DEV_SIGN_IN_ADDRESS, { signIn: {} })],
		async (keys) => {
			assert.deepEqual(await keys.call("signed", "bob"), NOT_CONNECTED, "Bob never connected it");
			assert.deepEqual(keys.fresh(), [], "nothing reaches the server, not even without a token");

			// A sign-in begun and never finished holds no token: still nothing is sent.
			await keys.signing.begin({ person: BOB, connector: "signed" });
			assert.equal((await keys.harness.snapshot(SignInsDoc, context))?.people[BOB]?.signed?.connected, false);
			assert.deepEqual(await keys.call("signed", "bob"), NOT_CONNECTED, "Bob's sign-in is not finished");
			assert.deepEqual(keys.fresh(), []);

			// Ann's sign-in holds a token the server takes, and nothing to renew it with: her connection opens with it.
			await signedIn(keys, { access_token: "ann-token" });
			assert.equal((await keys.call("signed", "ann")).isError, false);
			keys.fresh();

			// The server takes it no more: her sign-in ends during her call.
			keys.refusing.set("ann-token", 401);
			const ann = await keys.call("signed", "ann");
			assert.equal(ann.isError, true);
			assert.match(ann.text, /^This connector's sign-in has ended, so the call was not made\./);
			const sent = keys.fresh();
			assert.ok(sent.length > 0 && sent.every((key) => key === "ann-token"), "her token went, and was refused");
			await assertEnded(keys);
		},
		APP,
	);
});

test("a sign-in whose renewal the server refuses ends the same way, with no state or verifier the call left", async () => {
	await withKeys(
		[entry("signed", DEV_SIGN_IN_ADDRESS, { signIn: {} })],
		async (keys) => {
			let renewals = 0;
			keys.authorization.answer = async (path) => {
				if (path !== "/token") {
					return undefined;
				}
				renewals += 1;
				return Response.json({ error: "invalid_grant" }, { status: 400 });
			};
			await signedIn(keys, { access_token: "ann-token", refresh_token: "ann-refresh" });
			keys.refusing.set("ann-token", 401);
			assert.match((await keys.call("signed", "ann")).text, /^This connector's sign-in has ended/);
			assert.equal(renewals, 1, "its renewal was asked, and refused");
			assert.deepEqual(keys.fresh(), ["ann-token"], "her token went, and was refused");
			await assertEnded(keys);
		},
		APP,
	);
});

test("a sign-in whose renewal fails for now stays connected, and its next call asks for the renewal again", async () => {
	const failures: [string, () => Promise<Response>][] = [
		["server_error", async () => Response.json({ error: "server_error" }, { status: 400 })],
		["a 503 without JSON", async () => new Response("try again later", { status: 503 })],
		[
			"a network error",
			async () => {
				throw new TypeError("fetch failed");
			},
		],
	];
	for (const [failure, fail] of failures) {
		await withKeys(
			[entry("signed", DEV_SIGN_IN_ADDRESS, { signIn: {} })],
			async (keys) => {
				let renewals = 0;
				let failing = true;
				keys.authorization.answer = async (path) => {
					if (path !== "/token") {
						return undefined;
					}
					renewals += 1;
					return failing ? fail() : undefined;
				};
				await signedIn(keys, { access_token: "ann-token", refresh_token: "ann-refresh" });
				keys.refusing.set("ann-token", 401);
				assert.deepEqual(await keys.call("signed", "ann"), HELD, failure);
				assert.equal(renewals, 1, `${failure}: its renewal was asked`);
				const { connected, state } = await annsSignIn(keys);
				assert.equal(connected, true, `${failure}: her sign-in stays`);
				assert.deepEqual(state?.tokens, {
					token_type: "Bearer",
					access_token: "ann-token",
					refresh_token: "ann-refresh",
				});

				// The authorization server answers again: her next call renews her token, and goes with the new one.
				failing = false;
				keys.fresh();
				assert.equal((await keys.call("signed", "ann")).isError, false, failure);
				assert.equal(renewals, 2, `${failure}: her next call asked for the renewal again`);
				const [refused, ...renewed] = keys.fresh();
				assert.equal(refused, "ann-token");
				assert.ok(renewed.length > 0 && renewed.every((key) => key === "faux-token"), failure);
			},
			APP,
		);
	}
});

test("a sign-in made again while a refused one is being ended keeps its new token, and the next call goes with it", async () => {
	await withKeys(
		[entry("signed", DEV_SIGN_IN_ADDRESS, { signIn: {} })],
		async (keys) => {
			await signedIn(keys, { access_token: "ann-token" });
			keys.refusing.set("ann-token", 401);
			// While her call's sign-in, with nothing to renew it, asks the authorization server, Ann signs in again, at a
			// server that gives no refresh token either.
			let again = false;
			keys.authorization.answer = async () => {
				if (!again) {
					again = true;
					await signedIn(keys, { access_token: "ann-new-token" });
				}
				return undefined;
			};
			assert.deepEqual(await keys.call("signed", "ann"), HELD, "that call failed, her new sign-in held");
			assert.ok(again);
			const { connected, state } = await annsSignIn(keys);
			assert.equal(connected, true, "her new sign-in stays");
			assert.equal(state?.tokens?.access_token, "ann-new-token");
			keys.fresh();
			assert.equal((await keys.call("signed", "ann")).isError, false);
			const sent = keys.fresh();
			assert.ok(
				sent.length > 0 && sent.every((key) => key === "ann-new-token"),
				"her next call goes with her new token",
			);
		},
		APP,
	);
});

test("the owner reading a connector again with a sign-in that still holds is told the server refused it, not to connect it", async () => {
	await withKeys(
		[entry("signed", DEV_SIGN_IN_ADDRESS, { signIn: {} })],
		async (keys) => {
			let renewal = "server_error";
			keys.authorization.answer = async (path) =>
				path === "/token" ? Response.json({ error: renewal }, { status: 400 }) : undefined;
			await signedIn(keys, { access_token: "owner-token", refresh_token: "owner-refresh" }, OWNER);
			keys.refusing.set("owner-token", 401);
			const connected = async () =>
				(await keys.harness.snapshot(SignInsDoc, context))?.people[OWNER]?.signed?.connected;

			// Its renewal fails for now: their sign-in holds, and they try again later.
			assert.equal(await problemOf(keys.owned.reread(OWNER, "signed")), "signInRefused");
			assert.equal(await connected(), true);

			// The server refuses its renewal for good: their sign-in ends, and they connect it again in Settings.
			renewal = "invalid_grant";
			assert.equal(await problemOf(keys.owned.reread(OWNER, "signed")), "notConnected");
			assert.equal(await connected(), false);
		},
		APP,
	);
});

test("a call whose sign-in could not be ended for an error still reads that it ended, and nothing is ended", async () => {
	await withKeys(
		[entry("signed", DEV_SIGN_IN_ADDRESS, { signIn: {} })],
		async (keys) => {
			await signedIn(keys, { access_token: "ann-token" });
			keys.refusing.set("ann-token", 401);
			// Sealing what the ended sign-in keeps, the only state without a token here, fails.
			const seal = keys.seal.seal.bind(keys.seal);
			const sealing = mock.method(keys.seal, "seal", (value: string, purpose: string) => {
				if (!value.includes('"tokens"')) {
					throw new Error("sealing failed");
				}
				return seal(value, purpose);
			});
			try {
				assert.match((await keys.call("signed", "ann")).text, /^This connector's sign-in has ended/);
			} finally {
				sealing.mock.restore();
			}
			assert.equal((await annsSignIn(keys)).connected, true);
		},
		APP,
	);
});

test("a token short of the scope a call needs keeps its sign-in, and its next call goes with it", async () => {
	await withKeys(
		[entry("signed", DEV_SIGN_IN_ADDRESS, { signIn: {} })],
		async (keys) => {
			await signedIn(keys, { access_token: "ann-token" });
			keys.refusing.set("ann-token", 403);
			assert.deepEqual(await keys.call("signed", "ann"), HELD);
			assert.deepEqual(keys.fresh(), ["ann-token"]);
			const { connected, state } = await annsSignIn(keys);
			assert.equal(connected, true, "her sign-in stays");
			assert.equal(state?.tokens?.access_token, "ann-token");

			// A call the token is enough for still goes with it.
			keys.refusing.delete("ann-token");
			assert.equal((await keys.call("signed", "ann")).isError, false);
			const sent = keys.fresh();
			assert.ok(sent.length > 0 && sent.every((key) => key === "ann-token"));
		},
		APP,
	);
});

test("a connector each person types a key for is neither offered in a shared conversation nor called there", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		keys.fresh();
		assert.ok((await keys.added("ann")).includes("mcp-dict"));
		assert.ok(!(await keys.added("shared")).includes("mcp-dict"), "not offered where the family reads");
		const shared = await keys.call("dict", "shared");
		assert.equal(shared.isError, true);
		assert.match(shared.text, /not used in a shared conversation/);
		assert.deepEqual(keys.fresh(), [], "and its call sends nothing");
	});
});

test("a connection still open sends no key once its person disconnected, and their new key at the next call", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		assert.equal((await keys.call("dict", "ann")).isError, false, "the connection is open");
		keys.fresh();

		// Forgotten, but the connection not closed yet: she has no connection now, so her call is refused before it.
		await keys.signing.disconnect(ANN, "dict");
		assert.equal((await keys.harness.snapshot(SignInsDoc, context))?.people[ANN]?.dict, undefined, "it is forgotten");
		const gone = await keys.call("dict", "ann");
		assert.equal(gone.isError, true);
		assert.match(gone.text, /is not connected to this connector right now[\s\S]*connect it in Settings/);
		assert.deepEqual(keys.fresh(), [], "nothing is sent with the old key");

		// A key kept that no longer opens, as one sealed for someone else: the key is read again at each request, and
		// none goes.
		await keys.harness.commit(
			(tx) => keepPersonalKey(tx, ANN, "dict", keys.seal.seal("bob-key", personalKeyPurpose("dict", BOB))),
			context,
		);
		const unopened = await keys.call("dict", "ann");
		assert.equal(unopened.isError, true);
		assert.match(unopened.text, /not connected for the person any more[\s\S]*connect it again in Settings/);
		assert.deepEqual(keys.fresh(), [], "nothing is sent without a key");

		await keys.owned.saveKey(ANN, "dict", "ann-new-key");
		keys.fresh();
		assert.equal((await keys.call("dict", "ann")).isError, false);
		assert.deepEqual(new Set(keys.fresh()), new Set(["ann-new-key"]), "on the same connection, the new key");

		// Closed once theirs changed, as the app does: the next call opens a new one, with the key kept now.
		await keys.owned.saveKey(ANN, "dict", "ann-third-key");
		await keys.host.drop("dict", ANN);
		keys.fresh();
		assert.equal((await keys.call("dict", "ann")).isError, false);
		const reopened = keys.fresh();
		assert.ok(reopened.length > 1 && reopened.every((key) => key === "ann-third-key"), "a new session, its key only");
	});
});

test("a key the server refuses is kept nowhere and says so, and one refused later tells the model to type it again", async () => {
	await withKeys(
		[entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY }), entry("plain", DEV_KEY_ADDRESS, {})],
		async (keys) => {
			assert.equal(keys.signing.problem(), "noAppUrl", "nobody can sign in here");
			assert.equal(await problemOf(keys.owned.saveKey(ANN, "dict", DEV_KEY_REFUSED)), "keyRefused");
			assert.equal(await problemOf(keys.owned.saveKey(ANN, "dict", "two\nlines")), "badKey");
			assert.equal(await problemOf(keys.owned.saveKey(ANN, "dict", " ")), "badKey");
			assert.equal(await problemOf(keys.owned.saveKey(ANN, "plain", "ann-key")), "gone", "the family's takes none");
			assert.equal((await keys.harness.snapshot(SignInsDoc, context))?.people[ANN], undefined, "nothing kept");

			// A key the server takes no more: the model reads that the person types it again, and nothing is kept.
			await keys.harness.commit(
				(tx) => keepPersonalKey(tx, ANN, "dict", keys.seal.seal(DEV_KEY_REFUSED, personalKeyPurpose("dict", ANN))),
				context,
			);
			const refused = await keys.call("dict", "ann");
			assert.equal(refused.isError, true);
			assert.match(refused.text, /refused the person's key/);
			assert.match(refused.text, /type their key again in Settings/);
		},
	);
});

test("a connector with a key of the family's still reaches every conversation, a shared one included", async () => {
	await withKeys([], async (keys) => {
		const sealed = keys.seal.seal("Bearer family-key", keyPurpose("fam"));
		await keys.harness.commit(async (tx) => {
			(await tx.doc(Catalog)).entries.fam = entry("fam", DEV_KEY_ADDRESS, {
				key: { header: DEV_KEY_HEADER.header, sealed },
			});
		}, context);
		await keys.host.refresh(keys.harness, context);
		assert.ok((await keys.added("shared")).includes("mcp-fam"));
		for (const whose of ["shared", "bob"] as const) {
			assert.equal((await keys.call("fam", whose)).isError, false);
		}
		const sent = keys.fresh();
		assert.ok(sent.length > 0 && sent.every((key) => key === "family-key"));
		assert.equal(await problemOf(keys.owned.saveKey(ANN, "fam", "ann-key")), "gone", "it takes no one's own key");
	});
});

test("the owner adds a connector each person types a key for with their own key, kept as theirs until its review lapses", async () => {
	await withKeys([], async (keys) => {
		const form = {
			label: "Dictionary",
			sentence: "Words.",
			address: DEV_KEY_ADDRESS,
			personalKey: true,
			header: DEV_KEY_HEADER.header,
			prefix: ` ${DEV_KEY_HEADER.prefix} `,
		};
		assert.equal(await problemOf(keys.owned.propose(OWNER, form)), "badKey", "the owner reads it with a key");
		assert.equal(await problemOf(keys.owned.propose(OWNER, { ...form, key: DEV_KEY_REFUSED })), "keyRefused");
		assert.equal(await problemOf(keys.owned.propose(OWNER, { ...form, prefix: "Be arer", key: "k" })), "badKey");
		assert.deepEqual((await keys.harness.snapshot(SignInsDoc, context))?.people ?? {}, {}, "nothing kept");
		keys.fresh();

		const id = await keys.owned.propose(OWNER, { ...form, key: "owner-key" });
		const read = keys.fresh();
		assert.ok(read.length > 0 && read.every((key) => key === "owner-key"), "read with the owner's own key");
		const review = await keys.owned.review(id);
		assert.deepEqual(review?.personalKey, PERSONAL_KEY);
		assert.equal(review?.key, undefined, "no key of the family's");
		assert.deepEqual(
			review?.tools.map((tool) => tool.name),
			["lookup_word", "save_word", "send_postcard"],
		);
		const kept = async () => (await keys.harness.snapshot(SignInsDoc, context))?.people[OWNER]?.dictionary;
		assert.equal((await kept())?.key, true, "the owner's key is their connection, from the start");
		assert.ok(!JSON.stringify(await keys.harness.snapshot(SignInsDoc, context)).includes("owner-key"));

		const made = await keys.owned.confirm(OWNER, id, { modes: {}, sentence: "yours" });
		assert.equal(made, "dictionary");
		assert.deepEqual((await keys.owned.state()).entries.dictionary?.personalKey, PERSONAL_KEY);
		assert.equal(
			await problemOf(keys.owned.update(made, { key: { header: "x-api-key", value: "family" } })),
			"badKey",
			"never a key of the family's",
		);
		// Read again, as the owner's own connection: with their key.
		keys.fresh();
		await keys.owned.reread(OWNER, made);
		const again = keys.fresh();
		assert.ok(again.length > 0 && again.every((key) => key === "owner-key"));

		// One never confirmed: the owner's key goes with it, once it lapses or is let go.
		const lapsing = await keys.owned.propose(OWNER, { ...form, label: "Lapsing", key: "owner-key" });
		const cancelled = await keys.owned.propose(OWNER, { ...form, label: "Cancelled", key: "owner-key" });
		const people = async () => Object.keys((await keys.harness.snapshot(SignInsDoc, context))?.people[OWNER] ?? {});
		assert.deepEqual((await people()).sort(), ["cancelled", "dictionary", "lapsing"]);
		await keys.owned.cancel(cancelled);
		keys.at.now += 61 * 60_000;
		await keys.owned.propose(OWNER, { ...form, label: "Later", key: "owner-key" });
		assert.equal(await keys.owned.review(lapsing), undefined);
		assert.deepEqual((await people()).sort(), ["dictionary", "later"]);
	});
});

test("a connector that takes a sign-in or a key calls one person with their sign-in and another with their key", async () => {
	await withKeys(
		[entry("both", DEV_SIGN_IN_ADDRESS, { signIn: {}, personalKey: PERSONAL_KEY })],
		async (keys) => {
			// Ann signs in, through the faux authorization server, whose token the faux server takes as a key.
			const state = (await keys.signing.begin({ person: ANN, connector: "both" })).searchParams.get("state") ?? "";
			await keys.signing.finish(ANN, { state, code: "faux-code" });
			await keys.owned.saveKey(BOB, "both", "bob-key");
			keys.fresh();
			assert.equal((await keys.call("both", "ann")).isError, false);
			const ann = keys.fresh();
			assert.ok(ann.length > 0 && ann.every((key) => key === "faux-token"), "Ann's calls carry her sign-in's token");
			assert.equal((await keys.call("both", "bob")).isError, false);
			const bob = keys.fresh();
			assert.ok(bob.length > 0 && bob.every((key) => key === "bob-key"), "Bob's, his key");
			const setting = async (person: string) =>
				(await keys.keeper.of(person).settings()).find(({ connector }) => connector.id === "both")?.personal?.connected;
			assert.equal(await setting(ANN), "signIn");
			assert.equal(await setting(BOB), "key");

			// A key replaces Ann's sign-in: her next connection carries it alone.
			await keys.owned.saveKey(ANN, "both", "ann-key");
			await keys.host.drop("both", ANN);
			keys.fresh();
			assert.equal((await keys.call("both", "ann")).isError, false);
			const keyed = keys.fresh();
			assert.ok(keyed.length > 0 && keyed.every((key) => key === "ann-key"));

			// And a sign-in begun replaces Bob's key: until it is finished, he is not connected.
			await keys.signing.begin({ person: BOB, connector: "both" });
			const bobs = (await keys.harness.snapshot(SignInsDoc, context))?.people[BOB]?.both;
			assert.equal(bobs?.key, undefined);
			assert.equal(bobs?.connected, false);
			assert.equal(await setting(BOB), undefined, "Settings offers to connect it again");
		},
		APP,
	);
});

test("the owner who types a key to add a connector that takes a sign-in or a key reads it with that key, not a sign-in", async () => {
	await withKeys(
		[],
		async (keys) => {
			const form = {
				label: "Both",
				sentence: "Words.",
				address: DEV_SIGN_IN_ADDRESS,
				signIn: true,
				personalKey: true,
				...DEV_KEY_HEADER,
			};
			keys.fresh();
			const id = await keys.owned.propose(OWNER, { ...form, key: "owner-key" });
			const read = keys.fresh();
			assert.ok(read.length > 0 && read.every((key) => key === "owner-key"), "read with the owner's key");
			const review = await keys.owned.review(id);
			assert.ok(review !== undefined && !waitsForSignIn(review), "its tools listed already");
			assert.deepEqual(review.personalKey, PERSONAL_KEY);
			assert.ok(review.signIn !== undefined, "each person may still sign in");
			const kept = (await keys.harness.snapshot(SignInsDoc, context))?.people[OWNER]?.both;
			assert.equal(kept?.key, true, "the owner's key is their connection");
			const made = await keys.owned.confirm(OWNER, id, { modes: {}, sentence: "yours" });
			const listed = (await keys.owned.state()).entries[made];
			assert.ok(listed?.signIn !== undefined);
			assert.deepEqual(listed?.personalKey, PERSONAL_KEY);

			// With no key typed, it waits for the owner's sign-in instead, and reads nothing yet.
			const waiting = await keys.owned.review(await keys.owned.propose(OWNER, { ...form, label: "Later" }));
			assert.ok(waiting !== undefined && waitsForSignIn(waiting));
			assert.deepEqual(keys.fresh(), []);
		},
		APP,
	);
});

test("the owner adds a connector each person types a key for, and a person connects it in Settings without APP_URL", async () => {
	const agent = await openAgent();
	try {
		const me = agent.as(OWNER);
		const you = agent.as(ANN);
		assert.ok(me.catalog);
		const review = await me.catalog.propose(OWNER, {
			label: "Dictionary",
			sentence: "Words.",
			address: DEV_KEY_ADDRESS,
			personalKey: true,
			...DEV_KEY_HEADER,
			key: "owner-key",
		});
		const id = await me.catalog.confirm(OWNER, review, { modes: {}, sentence: "yours" });
		const setting = async () =>
			(await you.connectors.settings()).find(({ connector }) => connector.id === id)?.personal;
		assert.deepEqual(await setting(), { signIn: false, key: PERSONAL_KEY });
		assert.equal(
			(await me.connectors.settings()).find(({ connector }) => connector.id === id)?.personal?.connected,
			"key",
		);

		await assert.rejects(
			you.connectors.saveKey(id, DEV_KEY_REFUSED),
			(error) => error instanceof CatalogError && error.problem === "keyRefused",
		);
		assert.equal((await setting())?.connected, undefined, "a refused key is not kept");
		await you.connectors.saveKey(id, "ann-key");
		assert.equal((await setting())?.connected, "key");

		const chat = await you.start({ text: "look up cat", files: [] }, "look-up-cat", "en");
		assert.match(await lastAnswer(agent, ANN, chat), /The dictionary says: Faux lookup_word/);
		await you.share(chat, true);
		assert.ok(
			!(await you.connectors.conversation(chat)).some(({ connector }) => connector.id === id),
			"not once it is shared",
		);

		await you.connectors.disconnect(id);
		assert.equal((await setting())?.connected, undefined);
		const later = await you.start({ text: "look up dog", files: [] }, "look-up-dog", "en");
		assert.doesNotMatch(await lastAnswer(agent, ANN, later), /dictionary/, "no longer offered");
	} finally {
		await agent.close();
	}
});
