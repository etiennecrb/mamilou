// Each person's own key to a connector the owner made each person's: the owner names its header and the word before
// the key, and reads the server with their own key; a person's key is checked against the server, sealed for them, and
// sent only on their own calls, read again at each request; it is never offered or sent in a shared conversation; a
// connector may take a sign-in or a key, one person each way; a person with no connection to it is refused before any
// request; a sign-in whose token the server refuses and that cannot be renewed ends, so Settings offers Connect again
// and the next call is refused too; a key the server refuses with a 401 during a call, and again on a connection of its
// own, is forgotten the same way, so Settings offers its field again, but not a key typed, one the server takes on a
// connection of its own or that check cannot tell, then begun again on a new session, one refused with a 403 or at a
// session's close, or one replaced meanwhile; and the family's key still reaches everyone. The faux server that takes
// a key (`dev-mcp.ts`) is reached through a `fetch` that hears every request's key.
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
const { Catalog, CatalogError, waitsForSignIn } = await import("../src/agent/catalog-model.ts");
const { keyPurpose, personalKeyPurpose, signInPurpose } = await import("../src/agent/catalog-keys.ts");
type CatalogEntry = import("../src/agent/catalog-model.ts").CatalogEntry;
const { keepPersonalKey, SignInsDoc } = await import("../src/agent/connectors.ts");
const { DEV_KEY_ADDRESS, DEV_KEY_HEADER, DEV_KEY_REFUSED, DEV_SIGN_IN_ADDRESS, devKeyFetch, devSignInFetch } =
	await import("../src/agent/dev-mcp.ts");
type DevKeyRequest = import("../src/agent/dev-mcp.ts").DevKeyRequest;
const { keyedFetch, PersonalKeyError } = await import("../src/agent/mcp.ts");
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

/** How the faux server refuses a token (`Keys["refusing"]`). */
type Refusal = 401 | 403 | "403 bare" | { method: string; status: 401 | 403; challenge?: string };

type Keys = Omit<Connectors, "call"> & {
	/** Every request the faux key server heard, oldest first. */
	heard: DevKeyRequest[];
	/** The catalog's clock. */
	at: { now: number };
	/**
	 * The tokens the faux server refuses, by how it answers a request with one, once heard: 401, a token it takes no
	 * more; 403, one short of the scope a call needs, which its challenge says; `"403 bare"`, a 403 that says no more;
	 * or only the requests of JSON-RPC method `method`, with `status` and `challenge`, as a call short of a scope.
	 */
	refusing: Map<string, Refusal>;
	/**
	 * The JSON-RPC methods whose requests fail whatever their key: answered with a 503, or with a 403 as a firewall does,
	 * or not reaching the faux server.
	 */
	failing: Map<string, 403 | 503 | "unreachable">;
	/**
	 * What the faux authorization server answers a request of a call's sign-in to `path` with, when set and it answers:
	 * else what it always does, new tokens at a renewal included.
	 */
	authorization: { answer?: (path: string, init: RequestInit) => Promise<Response | undefined> };
	/**
	 * What happens once, when set, after the faux server heard a request and before it answers: one of JSON-RPC method
	 * `method` when given, else one it refuses.
	 */
	meanwhile: { run?: () => Promise<void>; method?: string };
	/**
	 * Whether the faux server gives each session an id at its start, and refuses with a 401 a request of that session
	 * with another key, as a server that ties its sessions to their key does; and `lose`, which makes it forget the
	 * sessions it began, as one restarted does, so that a request of one is refused with a 401 too.
	 */
	sessions: { tied: boolean; lose(): void };
	/** The keys the sessions' closes carried, oldest first. */
	closes: (string | undefined)[];
	/** Call the faux dictionary's lookup of connector `id` in `whose` conversation: its text, and whether it failed. */
	call(id: string, whose: Whose): Promise<{ text: string; isError: boolean }>;
	/** The keys the faux server heard since the last call of `fresh`, by method. */
	fresh(): (string | undefined)[];
};

/** How the faux server answers a request of JSON-RPC method `method` with a token `refusing` names, if it refuses it. */
function refusalOf(
	refused: Refusal | undefined,
	method: string | undefined,
): { status: number; challenge?: string } | undefined {
	if (refused === 401) {
		return { status: 401 };
	}
	if (refused === 403) {
		return { status: 403, challenge: 'Bearer error="insufficient_scope", scope="words"' };
	}
	if (refused === "403 bare") {
		return { status: 403 };
	}
	return refused?.method === method ? refused : undefined;
}

/**
 * The catalog, the host and the connectors on a fresh Harness with `entries`, the faux key server reached at
 * DEV_KEY_ADDRESS, and at DEV_SIGN_IN_ADDRESS too for a connector that takes a sign-in or a key, its authorization
 * server the faux one. Without `appUrl`, nobody can sign in. With `keyCheckMs`, checking a refused key may take that.
 */
async function withKeys(
	entries: CatalogEntry[],
	use: (keys: Keys) => Promise<void>,
	appUrl?: string,
	keyCheckMs?: number,
) {
	const heard: DevKeyRequest[] = [];
	const takes = devKeyFetch((request) => heard.push(request));
	const refusing: Keys["refusing"] = new Map();
	const failing: Keys["failing"] = new Map();
	const meanwhile: Keys["meanwhile"] = {};
	// The key each session the faux server started began with, by its id.
	const began = new Map<string, string | undefined>();
	const sessions: Keys["sessions"] = { tied: false, lose: () => began.clear() };
	const closes: Keys["closes"] = [];
	const server = async (init?: RequestInit) => {
		const headers = new Headers(init?.headers);
		const key = headers.get(DEV_KEY_HEADER.header)?.slice(`${DEV_KEY_HEADER.prefix} `.length);
		if (init?.method === "DELETE") {
			closes.push(key);
		}
		const method = typeof init?.body === "string" ? (JSON.parse(init.body) as { method?: string }).method : undefined;
		const failure = failing.get(method ?? "");
		if (failure === "unreachable") {
			throw new TypeError("fetch failed");
		}
		if (failure !== undefined) {
			return new Response("unavailable", { status: failure });
		}
		// A request of a session begun with another key, or lost, which only a tied session has.
		const session = headers.get("mcp-session-id");
		const notItsKey = session !== null && began.get(session) !== key;
		const refusal = notItsKey ? { status: 401 } : refusalOf(refusing.get(key ?? ""), method);
		const run = meanwhile.run;
		if (run !== undefined && (meanwhile.method === undefined ? refusal !== undefined : meanwhile.method === method)) {
			meanwhile.run = undefined;
			await run();
		}
		if (refusal === undefined) {
			const answer = await takes(DEV_KEY_ADDRESS, init);
			if (sessions.tied && method === "initialize" && answer.ok) {
				const id = crypto.randomUUID();
				began.set(id, key);
				answer.headers.set("mcp-session-id", id);
			}
			return answer;
		}
		heard.push({ key, method });
		const challenge = new Headers();
		if (refusal.challenge !== undefined) {
			challenge.set("www-authenticate", refusal.challenge);
		}
		return new Response("refused", { status: refusal.status, headers: challenge });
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
						const answered = await authorization.answer?.(new URL(String(input)).pathname, init ?? {});
						return answered ?? devSignInFetch(APP)(input, init);
					}
				: undefined,
		signInFetch: devSignInFetch(APP),
		...(appUrl === undefined ? {} : { appUrl }),
		now: () => at.now,
		...(keyCheckMs === undefined ? {} : { keyCheckMs }),
	};
	await withConnectors(reach, async (fixture) => {
		let seen = 0;
		await use({
			...fixture,
			heard,
			at,
			refusing,
			failing,
			authorization,
			meanwhile,
			sessions,
			closes,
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

/** What a call reads when the server refused the person's key, which is forgotten. */
const KEY_REFUSED = {
	text: "The server refused the person's key, so the call was not made. Tell them to type their key again in Settings, Connectors, then try again.",
	isError: true,
};

/** What a call reads when the server refused it with the person's key, which is kept. */
const KEY_HELD = {
	text: "The server refused this call with the person's key, which is still kept, so the call was not made. Try again in a moment; if it keeps failing, tell them to disconnect the connector in Settings, Connectors, and connect it again with a key that allows it.",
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

/** Ann's Settings, drawn. */
async function annsSettings(keys: Keys): Promise<string> {
	return String(
		await SettingsDialog({
			next: "/",
			language: "en",
			theme: "system",
			viewer: { email: ANN, name: "Ann", connectors: await keys.keeper.of(ANN).settings() },
		}).toString(),
	);
}

/** How Settings shows Ann connected to connector `id`: with her key, her sign-in, or not. */
async function annsSetting(keys: Keys, id: string) {
	return (await keys.keeper.of(ANN).settings()).find(({ connector }) => connector.id === id)?.personal?.connected;
}

/** Ann's key to connector `id`, opened: none when her connection to it is not a key. */
async function annsKey(keys: Keys, id: string): Promise<string | undefined> {
	const kept = (await keys.harness.snapshot(SignInsDoc, context))?.people[ANN]?.[id];
	return kept?.key === true ? keys.seal.open(kept.sealed, personalKeyPurpose(id, ANN)) : undefined;
}

/** The JSON-RPC methods of the requests the faux server heard from the `from`th on: none for a session's close. */
function asked(keys: Keys, from: number): (string | undefined)[] {
	return keys.heard.slice(from).map((request) => request.method);
}

/**
 * Ann's key to connector `id` ended during her call: it is forgotten; Settings offers her its field again, and Connect
 * too when the connector takes a sign-in, but no Disconnect; and her next call is refused before any request, though
 * her connection may still be open.
 */
async function assertKeyEnded(keys: Keys, id: string, signIn: boolean): Promise<void> {
	assert.equal(
		(await keys.harness.snapshot(SignInsDoc, context))?.people[ANN]?.[id],
		undefined,
		"her key is forgotten",
	);
	const settings = await annsSettings(keys);
	assert.match(settings, new RegExp(`hx-post="/settings/connectors/${id}/key"`), "Settings offers its field again");
	assert.equal(new RegExp(`hx-post="/settings/connectors/${id}/connect"`).test(settings), signIn, "and Connect");
	assert.doesNotMatch(settings, new RegExp(`/settings/connectors/${id}/disconnect`));
	assert.deepEqual(await keys.call(id, "ann"), NOT_CONNECTED);
	assert.deepEqual(keys.fresh(), [], "nothing reaches the server");
}

/**
 * Ann's sign-in to connector `signed` ended during her call: it keeps what is `left`, its client and the server's
 * metadata, but no token, nor a state or verifier the call left; Settings offers her Connect again; and her next call
 * is refused before any request, though her connection may still be open.
 */
async function assertEnded(keys: Keys, left = ["clientInformation", "discovery", "serverUrl"]): Promise<void> {
	const { connected, state } = await annsSignIn(keys);
	assert.equal(connected, false, "her sign-in is not connected");
	assert.deepEqual(Object.keys(state ?? {}).sort(), left);
	const settings = await annsSettings(keys);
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

test("a sign-in whose server forgot the app's client, and registers it no more, ends too", async () => {
	await withKeys(
		[entry("signed", DEV_SIGN_IN_ADDRESS, { signIn: {} })],
		async (keys) => {
			let registrations = 0;
			keys.authorization.answer = async (path) => {
				if (path === "/token") {
					return Response.json({ error: "invalid_client" }, { status: 401 });
				}
				registrations += path === "/register" ? 1 : 0;
				return path === "/register" && registrations > 1 ? new Response("closed", { status: 403 }) : undefined;
			};
			await signedIn(keys, { access_token: "ann-token", refresh_token: "ann-refresh" });
			keys.refusing.set("ann-token", 401);
			await assert.rejects(keys.call("signed", "ann"), /client registration failed with status 403/);
			assert.equal(registrations, 2, "a new client was asked for, once the server had forgotten the first");
			keys.fresh();
			await assertEnded(keys, ["discovery", "serverUrl"]);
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

test("a renewal answered after Ann disconnected or signed in again leaves what she has now as it is", async () => {
	const renewed = async () =>
		Response.json({ access_token: "ann-renewed", token_type: "Bearer", refresh_token: "ann-renewed-refresh" });
	const refused = async () => Response.json({ error: "invalid_grant" }, { status: 400 });
	const other = { access_token: "other-token", refresh_token: "other-refresh" };
	const meanwhile: [string, () => Promise<Response>, (keys: Keys) => Promise<void>, string | undefined][] = [
		["signed in again, the old sign-in's renewal refused", refused, (keys) => signedIn(keys, other), "other-token"],
		["signed in as another account", renewed, (keys) => signedIn(keys, other), "other-token"],
		["disconnected", renewed, (keys) => keys.signing.disconnect(ANN, "signed"), undefined],
		[
			"disconnected, and left the sign-in page open",
			renewed,
			async (keys) => {
				await keys.signing.disconnect(ANN, "signed");
				await keys.signing.begin({ person: ANN, connector: "signed" });
			},
			undefined,
		],
	];
	for (const [what, answer, does, token] of meanwhile) {
		await withKeys(
			[entry("signed", DEV_SIGN_IN_ADDRESS, { signIn: {} })],
			async (keys) => {
				keys.authorization.answer = async (path) => {
					if (path !== "/token") {
						return undefined;
					}
					await does(keys);
					return answer();
				};
				await signedIn(keys, { access_token: "ann-token", refresh_token: "ann-refresh" });
				keys.refusing.set("ann-token", 401);
				await keys.call("signed", "ann").catch(() => undefined);
				const { connected, state } = await annsSignIn(keys);
				assert.equal(state?.tokens?.access_token, token, what);
				assert.equal(connected ?? false, token !== undefined, what);
				keys.fresh();
				const next = await keys.call("signed", "ann");
				assert.equal(next.isError, token === undefined, what);
				assert.ok(
					keys.fresh().every((key) => key === token),
					`${what}: her next call goes with what she has now, or not at all`,
				);
			},
			APP,
		);
	}
});

test("two connections whose token is refused at once wait for one renewal, a refresh token being good once", async () => {
	await withKeys(
		[entry("signed", DEV_SIGN_IN_ADDRESS, { signIn: {} })],
		async (keys) => {
			const asked: (string | null)[] = [];
			keys.authorization.answer = async (path, init) => {
				if (path !== "/token") {
					return undefined;
				}
				asked.push(new URLSearchParams(String(init.body)).get("refresh_token"));
				return asked.length === 1
					? Response.json({ access_token: "renewed", token_type: "Bearer", refresh_token: "next-refresh" })
					: Response.json({ error: "invalid_grant" }, { status: 400 });
			};
			await signedIn(keys, { access_token: "ann-token", refresh_token: "ann-refresh" });
			keys.refusing.set("ann-token", 401);
			// Her call's connection, and the one that reads the connector again as her.
			const [call, review] = await Promise.all([keys.call("signed", "ann"), keys.owned.reread(ANN, "signed")]);
			assert.equal(call.isError, false);
			assert.ok(await keys.owned.review(review));
			assert.deepEqual(asked, ["ann-refresh"]);
			const { connected, state } = await annsSignIn(keys);
			assert.equal(connected, true);
			assert.equal(state?.tokens?.refresh_token, "next-refresh");
		},
		APP,
	);
});

test("a renewal the authorization server never answers is given up, and the next call asks again", async () => {
	await withKeys(
		[entry("signed", DEV_SIGN_IN_ADDRESS, { signIn: {} })],
		async (keys) => {
			let answering = false;
			const signals: RequestInit["signal"][] = [];
			keys.authorization.answer = async (path, init) => {
				if (path !== "/token" || answering) {
					return undefined;
				}
				signals.push(init.signal);
				// Settles only when the request is given up, as fetch does.
				return new Promise((_resolve, reject) => {
					const giveUp = () => reject(new TypeError("fetch failed"));
					return init.signal ? init.signal.addEventListener("abort", giveUp) : giveUp();
				});
			};
			await signedIn(keys, { access_token: "ann-token", refresh_token: "ann-refresh" });
			keys.refusing.set("ann-token", 401);
			const soon = mock.method(AbortSignal, "timeout", () => {
				const controller = new AbortController();
				setImmediate(() => controller.abort());
				return controller.signal;
			});
			try {
				assert.deepEqual(await keys.call("signed", "ann"), HELD);
			} finally {
				soon.mock.restore();
			}
			assert.equal(signals.length, 1);
			assert.ok(signals[0], "the request is one that can be given up");
			answering = true;
			assert.equal((await keys.call("signed", "ann")).isError, false);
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

test("a key the server refuses is kept nowhere and says so, and one it refuses during a call is forgotten", async () => {
	await withKeys(
		[entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY }), entry("plain", DEV_KEY_ADDRESS, {})],
		async (keys) => {
			assert.equal(keys.signing.problem(), "noAppUrl", "nobody can sign in here");
			assert.equal(await problemOf(keys.owned.saveKey(ANN, "dict", DEV_KEY_REFUSED)), "keyRefused");
			assert.equal(await problemOf(keys.owned.saveKey(ANN, "dict", "two\nlines")), "badKey");
			assert.equal(await problemOf(keys.owned.saveKey(ANN, "dict", " ")), "badKey");
			assert.equal(await problemOf(keys.owned.saveKey(ANN, "plain", "ann-key")), "gone", "the family's takes none");
			assert.equal((await keys.harness.snapshot(SignInsDoc, context))?.people[ANN], undefined, "nothing kept");

			// A key the server takes no more, refused in the middle of her calls, and again on a connection of its own, as
			// it would be if she typed it again: the model reads that she types it again.
			await keys.owned.saveKey(ANN, "dict", "ann-key");
			assert.equal((await keys.call("dict", "ann")).isError, false, "her connection is open");
			keys.fresh();
			keys.refusing.set("ann-key", 401);
			const from = keys.heard.length;
			assert.deepEqual(await keys.call("dict", "ann"), KEY_REFUSED);
			assert.deepEqual(asked(keys, from), ["tools/call", "initialize"], "her call, then a check's own handshake");
			assert.deepEqual(keys.fresh(), ["ann-key", "ann-key"]);
			await assertKeyEnded(keys, "dict", false);
		},
	);
});

test("a key refused during a call to a connector that takes a sign-in too is forgotten, and Settings offers both ways", async () => {
	await withKeys(
		[entry("both", DEV_SIGN_IN_ADDRESS, { signIn: {}, personalKey: PERSONAL_KEY })],
		async (keys) => {
			await keys.owned.saveKey(ANN, "both", "ann-key");
			assert.equal((await keys.call("both", "ann")).isError, false);
			keys.fresh();
			keys.refusing.set("ann-key", 401);
			assert.deepEqual(await keys.call("both", "ann"), KEY_REFUSED);
			assert.deepEqual(keys.fresh(), ["ann-key", "ann-key"], "refused at her call and at the check");
			await assertKeyEnded(keys, "both", true);
		},
		APP,
	);
});

test("a key disconnected while the server refused it reads, as Settings offers, that the person types it again", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		assert.equal((await keys.call("dict", "ann")).isError, false);
		keys.fresh();
		keys.refusing.set("ann-key", 401);
		keys.meanwhile.run = () => keys.signing.disconnect(ANN, "dict");
		assert.deepEqual(await keys.call("dict", "ann"), KEY_REFUSED);
		assert.deepEqual(keys.fresh(), ["ann-key"], "refused at her call, and no check sends a key she removed");
		await assertKeyEnded(keys, "dict", false);
	});
});

test("a key the server refuses a call with a 403 is kept, and the next call goes with it", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		assert.equal((await keys.call("dict", "ann")).isError, false);
		keys.fresh();
		keys.refusing.set("ann-key", "403 bare");
		assert.deepEqual(await keys.call("dict", "ann"), KEY_HELD);
		assert.deepEqual(keys.fresh(), ["ann-key"]);
		assert.equal(await annsKey(keys, "dict"), "ann-key", "her key stays");
		assert.equal(await annsSetting(keys, "dict"), "key", "Settings still shows it connected");

		// A call the key allows still goes with it.
		keys.refusing.delete("ann-key");
		assert.equal((await keys.call("dict", "ann")).isError, false);
		assert.deepEqual(keys.fresh(), ["ann-key"]);
	});
});

test("a key typed while the server refused the one before stays, and the next call goes with it", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		assert.equal((await keys.call("dict", "ann")).isError, false);
		keys.refusing.set("ann-key", 401);
		keys.meanwhile.run = () => keys.owned.saveKey(ANN, "dict", "ann-new-key");
		assert.deepEqual(await keys.call("dict", "ann"), KEY_HELD);
		assert.equal(await annsKey(keys, "dict"), "ann-new-key", "the key she typed stays, though the check refused hers");

		keys.fresh();
		assert.equal((await keys.call("dict", "ann")).isError, false);
		const sent = keys.fresh();
		assert.ok(sent.length > 0 && sent.every((key) => key === "ann-new-key"));
	});
});

test("a sign-in made while the server refused the key before stays, and the next call goes with it", async () => {
	await withKeys(
		[entry("both", DEV_SIGN_IN_ADDRESS, { signIn: {}, personalKey: PERSONAL_KEY })],
		async (keys) => {
			await keys.owned.saveKey(ANN, "both", "ann-key");
			assert.equal((await keys.call("both", "ann")).isError, false);
			keys.refusing.set("ann-key", 401);
			// She disconnects her key and signs in instead, as Settings lets her.
			keys.meanwhile.run = async () => {
				await keys.signing.disconnect(ANN, "both");
				const state = (await keys.signing.begin({ person: ANN, connector: "both" })).searchParams.get("state") ?? "";
				await keys.signing.finish(ANN, { state, code: "faux-code" });
			};
			assert.deepEqual(await keys.call("both", "ann"), KEY_HELD);
			assert.equal(await annsSetting(keys, "both"), "signIn", "her sign-in stays");

			// Closed once she signed in, as the app does: her next call goes with her sign-in.
			await keys.host.drop("both", ANN);
			keys.fresh();
			assert.equal((await keys.call("both", "ann")).isError, false);
			const sent = keys.fresh();
			assert.ok(sent.length > 0 && sent.every((key) => key === "faux-token"));
		},
		APP,
	);
});

test("a key typed that the server refuses leaves the connection the person has alone", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		assert.equal((await keys.call("dict", "ann")).isError, false);
		keys.refusing.set("ann-other-key", 403);
		for (const typed of [DEV_KEY_REFUSED, "ann-other-key"]) {
			assert.equal(await problemOf(keys.owned.saveKey(ANN, "dict", typed)), "keyRefused");
		}
		assert.equal(await annsKey(keys, "dict"), "ann-key", "her key stays");

		keys.fresh();
		assert.equal((await keys.call("dict", "ann")).isError, false);
		assert.deepEqual(keys.fresh(), ["ann-key"]);
	});
});

test("a key typed while a session begun with the one before is open stays, though the server refuses that session's close with it", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		keys.sessions.tied = true;
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		assert.equal((await keys.call("dict", "ann")).isError, false, "a session begun with her key");
		await keys.owned.saveKey(ANN, "dict", "ann-new-key");

		// Closed once her key changed, as the app does: the session's close goes with the key kept now, which the server
		// refuses for a session begun with another.
		keys.fresh();
		const closed = keys.closes.length;
		await keys.host.drop("dict", ANN);
		assert.deepEqual(keys.closes.slice(closed), ["ann-new-key"]);
		assert.deepEqual(keys.fresh(), ["ann-new-key"], "and refused");
		assert.equal(await annsKey(keys, "dict"), "ann-new-key", "the key she typed stays");

		assert.equal((await keys.call("dict", "ann")).isError, false, "a new session, begun with her new key");
		const sent = keys.fresh();
		assert.ok(sent.length > 0 && sent.every((key) => key === "ann-new-key"));
	});
});

test("a key the server refuses at its own session's close stays, and the next call says it is refused", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		keys.sessions.tied = true;
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		assert.equal((await keys.call("dict", "ann")).isError, false, "a session begun with her key");
		keys.fresh();
		keys.refusing.set("ann-key", 401);
		const closed = keys.closes.length;
		await keys.host.drop("dict", ANN);
		assert.deepEqual(keys.closes.slice(closed), ["ann-key"]);
		assert.deepEqual(keys.fresh(), ["ann-key"], "refused, and not checked");
		assert.equal(await annsKey(keys, "dict"), "ann-key", "no one's call: her key stays");

		assert.deepEqual(await keys.call("dict", "ann"), KEY_REFUSED);
		assert.deepEqual(keys.fresh(), ["ann-key", "ann-key"], "her next call finds it refused, and so does the check");
		await assertKeyEnded(keys, "dict", false);
	});
});

test("a key the server refuses a call with a 401 for a missing scope is kept, whatever its challenge, and the next call goes with it", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		assert.equal((await keys.call("dict", "ann")).isError, false);
		// Refused at her call only: a check on a connection of its own lists the tools with it.
		for (const challenge of [
			'Bearer error="insufficient_scope", scope="words"',
			'ApiKey error="insufficient_scope"',
			'Basic realm="words", Bearer error="insufficient_scope"',
		]) {
			keys.refusing.set("ann-key", { method: "tools/call", status: 401, challenge });
			const from = keys.heard.length;
			assert.deepEqual(await keys.call("dict", "ann"), KEY_HELD, challenge);
			// Her call, on a new session after the first refusal, then the check.
			const heard = asked(keys, from);
			assert.deepEqual(heard.slice(heard.indexOf("tools/call")), [
				"tools/call",
				"initialize",
				"notifications/initialized",
				"tools/list",
			]);
			assert.equal(await annsKey(keys, "dict"), "ann-key", "her key stays");
		}
		assert.equal(await annsSetting(keys, "dict"), "key", "Settings still shows it connected");

		keys.refusing.delete("ann-key");
		keys.fresh();
		assert.equal((await keys.call("dict", "ann")).isError, false);
		const sent = keys.fresh();
		assert.ok(sent.length > 0 && sent.every((key) => key === "ann-key"));
	});
});

test("a key refused with a 401 on a session the server lost is kept, and the next call begins a new session while one under way ends on the old", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		keys.sessions.tied = true;
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		assert.equal((await keys.call("dict", "ann")).isError, false, "a session begun with her key");
		// While a call of hers is under way on that session, the server restarts and loses it: her next call on it is
		// refused, but a check begins a session of its own with her key, lists the tools and closes it.
		let refused: unknown;
		let checked: (string | undefined)[] = [];
		let closed: (string | undefined)[] = [];
		keys.meanwhile.method = "tools/call";
		keys.meanwhile.run = async () => {
			keys.sessions.lose();
			const from = keys.heard.length;
			const closing = keys.closes.length;
			refused = await keys.call("dict", "ann");
			checked = asked(keys, from);
			closed = keys.closes.slice(closing);
		};
		assert.equal((await keys.call("dict", "ann")).isError, false, "the call under way ends on its session");
		assert.deepEqual(refused, KEY_HELD);
		assert.deepEqual(checked, ["tools/call", "initialize", "notifications/initialized", "tools/list", undefined]);
		assert.deepEqual(closed, ["ann-key"], "the check closes its own session");
		assert.equal(await annsKey(keys, "dict"), "ann-key", "her key stays");
		assert.equal(await annsSetting(keys, "dict"), "key");

		const from = keys.heard.length;
		assert.equal((await keys.call("dict", "ann")).isError, false, "her next call goes");
		assert.ok(asked(keys, from).includes("initialize"), "on a new session");
		assert.ok(keys.fresh().every((key) => key === "ann-key"));
	});
});

test("a call refused on a connection already set aside leaves the person's new one alone", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		keys.sessions.tied = true;
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		assert.equal((await keys.call("dict", "ann")).isError, false, "a session begun with her key");
		// The server loses her session while a call is on it, then refuses that call only once another call set the
		// connection aside and the next began a new session.
		keys.sessions.lose();
		const meanwhile: unknown[] = [];
		keys.meanwhile.method = "tools/call";
		keys.meanwhile.run = async () => {
			meanwhile.push(await keys.call("dict", "ann"));
			meanwhile.push(await keys.call("dict", "ann"));
		};
		assert.deepEqual(await keys.call("dict", "ann"), KEY_HELD, "refused last");
		assert.deepEqual(meanwhile, [KEY_HELD, { text: 'Faux lookup_word: {"word":"cat"}', isError: false }]);

		const from = keys.heard.length;
		assert.equal((await keys.call("dict", "ann")).isError, false);
		assert.ok(!asked(keys, from).includes("initialize"), "on the new session still");
		assert.equal(await annsKey(keys, "dict"), "ann-key", "her key stays");
	});
});

test("a connection set aside leaves the person's new one open for its own idle time", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		keys.sessions.tied = true;
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		mock.timers.enable({ apis: ["setTimeout"] });
		try {
			assert.equal((await keys.call("dict", "ann")).isError, false, "a session begun with her key");
			keys.sessions.lose();
			assert.deepEqual(await keys.call("dict", "ann"), KEY_HELD, "its connection set aside");
			mock.timers.tick(60_000);
			assert.equal((await keys.call("dict", "ann")).isError, false, "a new session, a minute later");
			// Ten minutes (IDLE_MS) after the refused call, the connection set aside would have closed for being idle.
			mock.timers.tick(9 * 60_000);
			const from = keys.heard.length;
			assert.equal((await keys.call("dict", "ann")).isError, false);
			assert.ok(!asked(keys, from).includes("initialize"), "on the new session still");
		} finally {
			mock.timers.reset();
		}
	});
});

test("a key refused with a 401 whose check fails or does not answer in time is kept, and forgotten once the check is refused", async () => {
	await withKeys(
		[entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })],
		async (keys) => {
			for (const failure of [403, 503, "unreachable", "slow"] as const) {
				keys.refusing.delete("ann-key");
				await keys.owned.saveKey(ANN, "dict", "ann-key");
				await keys.host.drop("dict", ANN);
				assert.equal((await keys.call("dict", "ann")).isError, false, "her connection is open");
				// Refused everywhere now, but the check's handshake, the only one, fails, or is held past its time.
				keys.refusing.set("ann-key", 401);
				let release = () => {};
				if (failure === "slow") {
					keys.meanwhile.method = "initialize";
					keys.meanwhile.run = () =>
						new Promise<void>((resolve) => {
							release = resolve;
							// Answered at last, the check finds the key refused: too late to forget it.
							setTimeout(resolve, 5_000).unref();
						});
				} else {
					keys.failing.set("initialize", failure);
				}
				assert.deepEqual(await keys.call("dict", "ann"), KEY_HELD, `a check ${failure}`);
				release();
				keys.failing.clear();
				assert.equal(await annsKey(keys, "dict"), "ann-key", "her key stays");
			}

			// Once the check is answered, refused: her next call, on a new session, finds the key forgotten.
			keys.fresh();
			assert.deepEqual(await keys.call("dict", "ann"), KEY_REFUSED);
			assert.deepEqual(keys.fresh(), ["ann-key", "ann-key"], "her handshake, then the check's");
			await assertKeyEnded(keys, "dict", false);
		},
		undefined,
		1_000,
	);
});

test("the check of a refused key sends it no more once it is over, or once its person types another or disconnects", async () => {
	await withKeys(
		[entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })],
		async (keys) => {
			for (const ends of ["past its time", "at another key", "at a Disconnect"] as const) {
				keys.refusing.delete("ann-key");
				await keys.owned.saveKey(ANN, "dict", "ann-key");
				await keys.host.drop("dict", ANN);
				assert.equal((await keys.call("dict", "ann")).isError, false, "her connection is open");
				// The server takes the key at the check, whose handshake it answers late, or once her connection changed.
				keys.refusing.set("ann-key", { method: "tools/call", status: 401 });
				let release = () => {};
				const meanwhile = {
					"past its time": () => new Promise<void>((resolve) => (release = resolve)),
					"at another key": () => keys.owned.saveKey(ANN, "dict", "ann-new"),
					"at a Disconnect": () => keys.signing.disconnect(ANN, "dict"),
				};
				keys.meanwhile.method = "initialize";
				keys.meanwhile.run = meanwhile[ends];
				const from = keys.heard.length;
				const answer = await keys.call("dict", "ann");
				assert.deepEqual(answer, ends === "at a Disconnect" ? KEY_REFUSED : KEY_HELD, ends);
				release();
				for (let turn = 0; turn < 100; turn++) {
					await new Promise((resolve) => setImmediate(resolve));
				}
				const sent = keys.heard.slice(from).flatMap(({ key, method }) => (key === "ann-key" ? [method] : []));
				assert.deepEqual(sent, ["tools/call", "initialize"], `${ends}: nothing after its handshake`);
			}
		},
		undefined,
		1_000,
	);
});

test("calls refused at the same time share one check of the key", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		assert.equal((await keys.call("dict", "ann")).isError, false, "her connection is open");
		keys.refusing.set("ann-key", { method: "tools/call", status: 401 });
		const from = keys.heard.length;
		// The check's handshake waits until both calls were refused.
		const refused = () => asked(keys, from).filter((method) => method === "tools/call").length;
		keys.meanwhile.method = "initialize";
		keys.meanwhile.run = async () => {
			for (let turn = 0; turn < 1_000 && refused() < 2; turn++) {
				await new Promise((resolve) => setImmediate(resolve));
			}
		};
		const both = await Promise.all([keys.call("dict", "ann"), keys.call("dict", "ann")]);
		assert.deepEqual(both, [KEY_HELD, KEY_HELD]);
		assert.deepEqual(
			asked(keys, from).filter((method) => method === "initialize"),
			["initialize"],
			"one check",
		);
		assert.equal(await annsKey(keys, "dict"), "ann-key", "her key stays");
	});
});

test("a key refused at a session's close or at a stream taken up again is not checked, and stays", async () => {
	let checks = 0;
	const send = async () => new Response("refused", { status: 401 });
	const sending = keyedFetch(send, "authorization", async () => ({
		value: "Bearer ann-key",
		forget: async () => {
			checks += 1;
			return false;
		},
	}));
	for (const method of ["DELETE", "GET"]) {
		await assert.rejects(sending(DEV_KEY_ADDRESS, { method }), (error: unknown) => {
			assert.ok(error instanceof PersonalKeyError);
			assert.equal(error.outcome, "held");
			return true;
		});
	}
	assert.equal(checks, 0, "neither is checked");
	await assert.rejects(sending(DEV_KEY_ADDRESS, { method: "POST" }), (error: unknown) => {
		assert.ok(error instanceof PersonalKeyError);
		assert.equal(error.outcome, "refused");
		return true;
	});
	assert.equal(checks, 1, "a request of a call is");
});

test("a key the server ties its session to, refused with a 401 on that session, is still forgotten", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		keys.sessions.tied = true;
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		assert.equal((await keys.call("dict", "ann")).isError, false, "a session begun with her key");
		keys.fresh();
		keys.refusing.set("ann-key", 401);
		assert.deepEqual(await keys.call("dict", "ann"), KEY_REFUSED);
		assert.deepEqual(keys.fresh(), ["ann-key", "ann-key"], "refused on her session, and on the check's");
		await assertKeyEnded(keys, "dict", false);
	});
});

test("a key typed while a session begun with the one before shakes hands stays, though the server refuses the handshake's end with it", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		keys.sessions.tied = true;
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		// While her first call's session begins with her key, she disconnects it and types another, as Settings lets her:
		// the app drops her connection, which is not open yet, so the handshake goes on with the key kept now.
		keys.meanwhile.method = "initialize";
		keys.meanwhile.run = async () => {
			await keys.signing.disconnect(ANN, "dict");
			await keys.host.drop("dict", ANN);
			await keys.owned.saveKey(ANN, "dict", "ann-new-key");
			await keys.host.drop("dict", ANN);
			keys.fresh();
		};
		assert.deepEqual(await keys.call("dict", "ann"), KEY_HELD);
		assert.ok(keys.fresh().includes("ann-new-key"), "the handshake's end went with her new key");
		assert.equal(await annsKey(keys, "dict"), "ann-new-key", "the key she typed stays");

		assert.equal((await keys.call("dict", "ann")).isError, false, "a new session, begun with her new key");
		const sent = keys.fresh();
		assert.ok(sent.length > 0 && sent.every((key) => key === "ann-new-key"));
	});
});

test("a key typed while a session begun with the one before is open stays, though the server refuses a call on that session with it", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		keys.sessions.tied = true;
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		assert.equal((await keys.call("dict", "ann")).isError, false, "a session begun with her key");
		// Kept, and her connection not dropped yet: a call on the session open goes with her new key.
		await keys.owned.saveKey(ANN, "dict", "ann-new-key");
		keys.fresh();
		const from = keys.heard.length;
		assert.deepEqual(await keys.call("dict", "ann"), KEY_HELD);
		assert.deepEqual(asked(keys, from).slice(0, 2), ["tools/call", "initialize"], "refused, then checked");
		assert.ok(keys.fresh().every((key) => key === "ann-new-key"));
		assert.equal(await annsKey(keys, "dict"), "ann-new-key", "the key she typed stays");

		await keys.host.drop("dict", ANN);
		keys.fresh();
		assert.equal((await keys.call("dict", "ann")).isError, false, "a new session, begun with her new key");
		const sent = keys.fresh();
		assert.ok(sent.length > 0 && sent.every((key) => key === "ann-new-key"));
	});
});

test("a call whose refused key could not be forgotten for an error reads that it is kept, and the log has no key", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		await keys.owned.saveKey(ANN, "dict", "ann-key");
		assert.equal((await keys.call("dict", "ann")).isError, false);
		keys.refusing.set("ann-key", 401);
		const committing = mock.method(keys.harness, "commit", async () => {
			throw new Error("committing failed");
		});
		const logged = mock.method(console, "error", () => undefined);
		try {
			assert.deepEqual(await keys.call("dict", "ann"), KEY_HELD);
		} finally {
			committing.mock.restore();
			logged.mock.restore();
		}
		const log = logged.mock.calls.map((call) => call.arguments.map(String).join(" ")).join("\n");
		assert.match(log, /committing failed/);
		assert.doesNotMatch(log, /ann-key/);
		assert.equal(await annsKey(keys, "dict"), "ann-key", "her key stays");
	});
});

test("the owner reading a connector again with their own key is told to try again while it is kept, and to type it again once it is forgotten", async () => {
	await withKeys([entry("dict", DEV_KEY_ADDRESS, { personalKey: PERSONAL_KEY })], async (keys) => {
		await keys.owned.saveKey(OWNER, "dict", "owner-key");
		const kept = async () => (await keys.harness.snapshot(SignInsDoc, context))?.people[OWNER]?.dict?.key;

		// Refused with a 403, which may concern this read only: their key stays.
		keys.refusing.set("owner-key", 403);
		assert.equal(await problemOf(keys.owned.reread(OWNER, "dict")), "keyHeld");
		assert.equal(await kept(), true);

		// Refused with a 401: their key is forgotten, and Settings offers its field again.
		keys.refusing.set("owner-key", 401);
		assert.equal(await problemOf(keys.owned.reread(OWNER, "dict")), "keyRefused");
		assert.equal(await kept(), undefined);
		assert.equal(await problemOf(keys.owned.reread(OWNER, "dict")), "notConnected");
	});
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
