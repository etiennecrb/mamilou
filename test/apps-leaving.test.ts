// What removing a person does to their account in the deployment's own Cliquet and to the apps kept
// (`removeAppsPerson` and `left` in `apps-lists.ts`, `deleteLeft` in `cliquet-leaving.ts`), composed as the removal
// does: the writer in one commit, then the step after it. The apps the family had go to its own account first, with
// their data; the account and its private apps then go, never while the family's group has an app of theirs; while
// Cliquet has not confirmed, nothing is made for them or acts as them, and it is all tried again; back later, they get
// another login. The faux Cliquet (`dev-apps.ts`) stands in for the network.
import "./instance.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { type ConversationId, createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { buildModels } from "../src/agent/build-models.ts";
import { DEV_CLIQUET_URL, fauxCliquet } from "../src/agent/dev-apps.ts";
import { familyApps } from "../src/extensions/cliquet-apps/apps.ts";
import { removeAppsPerson } from "../src/extensions/cliquet-apps/apps-lists.ts";
import { AppsDoc } from "../src/extensions/cliquet-apps/apps-model.ts";
import { cliquetEmbed } from "../src/extensions/cliquet-apps/cliquet.ts";
import {
	type AppsCaller,
	callerKey,
	callerOfKey,
	cliquetAccounts,
	FAMILY_CALLER,
} from "../src/extensions/cliquet-apps/cliquet-accounts.ts";
import { FAMILY_ACCOUNT, FAMILY_GROUP } from "../src/extensions/cliquet-apps/cliquet-login.ts";
import { CliquetPeople } from "../src/extensions/cliquet-apps/cliquet-people.ts";
import { CliquetTokens } from "../src/extensions/cliquet-apps/tokens-kept.ts";
import { SignInsDoc } from "../src/extensions/connectors/connector-model.ts";
import { APPS_SERVICE } from "../src/i18n.ts";
import { SEAL_KEY_BYTES, sealer } from "../src/shared/seal.ts";
import { conversationsOf, promptOf } from "./apps-fixture.ts";

/** Made-up people of the family. */
const ZOE = "zoe@example.org";
const LEO = "leo@example.org";
const MIA = "mia@example.org";

/** What else the family's apps work with: each call is Léo's turn in a shared conversation, and no screen is drawn. */
const AROUND = { serviceName: APPS_SERVICE, ...conversationsOf(LEO), follow: async () => {}, store: {} as never };

/** Why nothing is made for a person removed, or acts as them, while their account waits to be deleted. */
const REMOVED = /a person was removed, and their account in Cliquet is still to be deleted/;

/** What stands between the app and the faux Cliquet's embed API: `send` gives a request, `METHOD /path`, its answer. */
type Through = (request: string, send: () => Promise<Response>) => Promise<Response>;

/** What a Cliquet from before the move of an app answers one (`embed.py`). */
const NO_ROUTE = () =>
	Response.json(
		{ error: "There is nothing at /embed/apps: the API is under /embed/people/<login> and /embed/groups/<name>." },
		{ status: 404 },
	);
const isMove = (request: string) => /^POST \/apps\/.*\/move$/.test(request);

/**
 * A faux Cliquet, with the accounts and the family's apps over it in a fresh Harness, as the agent composes them: each
 * call of the apps service goes as its caller, with the token the accounts keep for them. `sent` lists the embed API's
 * requests so far, `setDown` makes the embed API unreachable, as when Cliquet is down, `setThrough` answers its
 * requests otherwise, and `hold` holds a PUT.
 */
async function setUp() {
	const faux = fauxCliquet({ seeded: true });
	const sent: string[] = [];
	let down = false;
	let held: { match: RegExp; reached: () => void; until: Promise<void> } | undefined;
	let through: Through = (_request, send) => send();
	const reach: typeof fetch = async (input, init) => {
		if (down) {
			throw new TypeError("fetch failed");
		}
		const path = new URL(String(input)).pathname.replace(/^.*\/embed/, "");
		sent.push(`${init?.method ?? "GET"} ${path}`);
		if (init?.method === "PUT" && held?.match.test(path)) {
			const { reached, until } = held;
			held = undefined;
			reached();
			await until;
		}
		return through(`${init?.method ?? "GET"} ${path}`, () => faux.fetch(input, init));
	};
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	const embed = cliquetEmbed({ url: DEV_CLIQUET_URL, token: faux.embedToken, fetch: reach });
	const accounts = cliquetAccounts({
		harness,
		context,
		url: DEV_CLIQUET_URL,
		embed,
		sealer: sealer(randomBytes(SEAL_KEY_BYTES)),
	});
	let listed = (row: Record<string, unknown>) => row;
	let failing: string | undefined;
	let answer: { tool: string; reached: () => void; until: Promise<void> } | undefined;
	/** A call of the apps service as `as`, a caller's key, or as the family's account. */
	const call = async (name: string, args: Record<string, unknown>, as?: string) => {
		if (name === failing) {
			throw new TypeError("fetch failed");
		}
		const secret = await accounts.connection(as === undefined ? FAMILY_CALLER : callerOfKey(as)).token();
		const result = await (await faux.connectionAs(secret)).callTool(name, args);
		if (name === "list_apps") {
			const { apps: rows, ...data } = result.structuredContent as { apps: Record<string, unknown>[] };
			result.structuredContent = { ...data, apps: rows.map((row) => listed(row)) };
		}
		if (answer?.tool === name) {
			const { reached, until } = answer;
			answer = undefined;
			reached();
			await until;
		}
		return result;
	};
	/** A hold that is `reached` once what it waits for got there, and lasts until it is released. */
	const holding = () => {
		let release = () => {};
		let reached = () => {};
		const reaching = new Promise<void>((resolve) => {
			reached = resolve;
		});
		const until = new Promise<void>((resolve) => {
			release = resolve;
		});
		return { reached: () => reached(), until, handle: { reached: reaching, release: () => release() } };
	};
	const service = { direct: { call, read: async () => ({ contents: [] }), list: async () => [] }, tools: [] };
	const apps = familyApps({ harness, context, service: () => service, accounts, now: Date.now, ...AROUND });
	const own = (person: string): AppsCaller => ({ person, scope: "own" });
	return {
		faux,
		harness,
		accounts,
		apps,
		sent,
		/** What Cliquet has, read past the switch: an account, and the family's group. */
		cliquet: cliquetEmbed({ url: DEV_CLIQUET_URL, token: faux.embedToken, fetch: faux.fetch }),
		setDown: (on: boolean) => {
			down = on;
		},
		setThrough: (next: Through = (_request, send) => send()) => {
			through = next;
		},
		/** Make the calls of tool `tool` of the apps service fail, or none. */
		setFailing: (tool?: string) => {
			failing = tool;
		},
		/** Change each row of the answers of `list_apps`. */
		setListed: (change: typeof listed = (row) => row) => {
			listed = change;
		},
		/** Hold the next PUT whose path matches `match`, once it is `reached`, until it is released. */
		hold: (match: RegExp) => {
			const { handle, ...hold } = holding();
			held = { match, ...hold };
			return handle;
		},
		/** Hold the answer of the next call of tool `tool` of the apps service, as Cliquet gave it, on its way back. */
		holdAnswer: (tool: string) => {
			const { handle, ...hold } = holding();
			answer = { tool, ...hold };
			return handle;
		},
		/** Person `person` publishes an app of their own, named `name`, as the builder does. */
		publish: async (person: string, name: string) => {
			const built = await call("build_app", { app: name, code: 'builder.publish("made")' }, callerKey(own(person)));
			assert.notEqual(built.isError, true, JSON.stringify(built.content));
		},
		/** Run program `code` over app `app` as person `person`: what it answered. */
		run: async (person: string, app: string, code: string) => {
			const ran = await call("execute", { app, code }, callerKey(own(person)));
			const text = ran.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
			assert.notEqual(ran.isError, true, text);
			return text;
		},
		/** The apps person `person` reaches in Cliquet now, with their own token, by id. */
		reaches: async (person: string) => {
			const listed = await call("list_apps", {}, callerKey(own(person)));
			return (listed.structuredContent as { apps: { app: string }[] }).apps.map((row) => row.app);
		},
		/** Remove person `person` as the removal does: the writer in one commit, then the step after it. */
		remove: async (person: string, through = apps) => {
			await harness.commit((tx) => removeAppsPerson(tx, person), context);
			await through.left(person);
		},
		/** The three documents that keep something of a person's account and apps, as stored now. */
		docs: async () => ({
			people: await harness.snapshot(CliquetPeople, context),
			apps: await harness.snapshot(AppsDoc, context),
			signIns: await harness.snapshot(SignInsDoc, context),
			tokens: await harness.snapshot(CliquetTokens, context),
		}),
	};
}

type Family = Awaited<ReturnType<typeof setUp>>;

/** Zoé with a private diary and recipes the family has, Léo with an account, and the lists read, on `family`. */
async function withZoe(family: Family) {
	const { apps, publish } = family;
	await publish(ZOE, "diary");
	await publish(ZOE, "recipes");
	await apps.share(ZOE, "zoe/recipes");
	await apps.refreshPerson(LEO);
	await apps.refresh();
}

/** What is stored as text, but for what a sealed value holds: random letters, which spell any short name some day. */
const textOf = (stored: object) =>
	JSON.stringify(stored, (_key, value) => (typeof value?.iv === "string" ? "sealed" : value));

/** The documents as text, but for the old ids of the apps the family kept, which lead to their new ones. */
const without = ({ apps, ...docs }: Awaited<ReturnType<Family["docs"]>>) =>
	textOf({ ...docs, apps: { ...apps, moved: undefined, hidden: undefined } });

test("removing a person moves the apps the family had to its account, with their data, and deletes theirs with their private apps", async () => {
	const family = await setUp();
	const { faux, harness, accounts, apps, sent, cliquet, remove, reaches, run, docs } = family;
	try {
		await withZoe(family);
		await run(ZOE, "zoe/recipes", 'app.add_item(item="fish soup")');
		const history = faux.history("zoe/recipes");
		assert.equal(history.length, 2);
		// Each hid an app of the other's side: hers go with her, and he goes on hiding her app.
		await apps.hide(ZOE, "family/shopping", true);
		await apps.hide(LEO, "zoe/recipes", true);
		await apps.hide(LEO, "family/shopping", true);
		assert.deepEqual(
			(await apps.view(LEO)).family.map((row) => row.app),
			["family/shopping", "zoe/recipes"],
			"he has her shared app, with the family's own",
		);

		// What the dialog names, read from what is kept: no call of Cliquet.
		const before = sent.length;
		assert.deepEqual(await apps.leaving(ZOE), { own: 1, shared: ["zoe/recipes"] });
		assert.deepEqual(await apps.leaving(MIA), { own: 0, shared: [] }, "nothing for someone with no account");
		// Her own list out of date, as one never read since she shared: the family's list still says what it keeps.
		const hers = (await apps.kept()).people[ZOE];
		await harness.commit(async (tx) => {
			delete (await tx.doc(AppsDoc)).people[ZOE];
		}, context);
		assert.deepEqual(await apps.leaving(ZOE), { own: 0, shared: ["zoe/recipes"] });
		await harness.commit(async (tx) => {
			const doc = await tx.doc(AppsDoc);
			doc.people = { ...doc.people, ...(hers === undefined ? {} : { [ZOE]: hers }) };
		}, context);
		assert.equal(sent.length, before);

		sent.length = 0;
		await remove(ZOE);

		assert.deepEqual(
			sent,
			[
				"GET /groups/family-group",
				"POST /apps/zoe/recipes/move",
				"GET /groups/family-group",
				"DELETE /people/zoe",
				"GET /groups/family-group",
			],
			"the account goes right after a read of the family's group that shows no app of hers; then the list is read",
		);
		assert.equal(await cliquet.getPerson("zoe"), undefined, "her account is gone in Cliquet");
		const group = await cliquet.getGroup(FAMILY_GROUP);
		assert.deepEqual(group?.members.map((member) => member.login).sort(), ["family", "leo"], "and out of the group");
		assert.deepEqual(
			group?.apps.map((share) => share.app),
			["family/recipes", "family/shopping"],
			"the app the family had is still shared with it",
		);
		assert.deepEqual(await reaches(LEO), ["family/shopping", "family/recipes"], "he reaches it");
		assert.match(await run(LEO, "family/recipes", "app.items()"), /fish soup/, "with its data");
		assert.deepEqual(faux.history("family/recipes").slice(-2), history, "and its history, which names her");
		assert.deepEqual(faux.history("zoe/diary"), [], "her private app is gone");
		const seen = await apps.view(LEO);
		assert.deepEqual(
			seen.family.map((row) => [row.app, row.owner]),
			[
				["family/shopping", "family"],
				["family/recipes", "family"],
			],
			"and lists it, the family's own like the other",
		);
		assert.deepEqual(seen.hidden, ["family/recipes", "family/shopping"], "still hidden, as he left it");
		assert.ok((await apps.deletable(LEO)).has("family/recipes"), "whoever may build may delete it now");
		assert.deepEqual(await apps.refresh(), (await apps.kept()).family, "a read of the family's list says the same");

		const kept = await docs();
		assert.doesNotMatch(without(kept), /zoe/, "no document holds her address, her login or her private apps");
		assert.doesNotMatch(JSON.stringify(kept.apps), /zoe@|diary/);
		assert.deepEqual(kept.apps?.moved, { "zoe/recipes": { to: "family/recipes", aside: [] } });
		assert.equal(kept.people?.deleting, undefined, "and nothing waits to be deleted");
		assert.deepEqual(Object.keys(kept.people?.people ?? {}), [LEO]);
		assert.deepEqual(Object.keys(kept.tokens?.logins ?? {}).sort(), ["family", "leo"], "her tokens are forgotten");
		assert.deepEqual(await accounts.logins(), { leo: LEO });

		// Run again, as after late effects: nothing more to do, and nothing changed there.
		sent.length = 0;
		await remove(ZOE);
		assert.deepEqual(sent, ["GET /groups/family-group"], "what the family has is only read again");
		assert.deepEqual(await docs(), kept);

		// He shows it again, by the id his page has now, or by the one it had when it was opened.
		await apps.hide(LEO, "family/recipes", false);
		assert.deepEqual((await apps.view(LEO)).hidden, ["family/shopping"]);
		await apps.hide(LEO, "zoe/recipes", true);
		await apps.hide(LEO, "zoe/recipes", false);
		assert.deepEqual((await apps.view(LEO)).hidden, ["family/shopping"]);
	} finally {
		await harness.close(context);
	}
});

test("while Cliquet is down the account waits to be deleted: nothing acts as the leaver, the family keeps their app, and the next round finishes", async () => {
	const family = await setUp();
	const { harness, accounts, apps, sent, cliquet, setDown, remove, docs } = family;
	try {
		await withZoe(family);
		setDown(true);
		await remove(ZOE);

		const waiting = await docs();
		assert.deepEqual(
			waiting.people?.deleting,
			{ zoe: { address: ZOE, email: ZOE, made: true } },
			"her login is marked to delete",
		);
		assert.deepEqual(Object.keys(waiting.people?.people ?? {}), [LEO], "and nothing else is kept of her");
		assert.deepEqual(Object.keys(waiting.apps?.people ?? {}), [LEO]);
		assert.deepEqual(Object.keys(waiting.tokens?.logins ?? {}).sort(), ["family", "leo"]);
		assert.deepEqual(
			waiting.apps?.family.map((row) => row.app),
			["family/shopping", "zoe/recipes"],
			"the family's list still has her shared app",
		);
		assert.ok(await cliquet.getPerson("zoe"), "Cliquet still has her account");

		// Nothing makes or finds an account for her, mints a token, or keeps anything of her again.
		await assert.rejects(accounts.accountOf(ZOE), REMOVED);
		await assert.rejects(accounts.connection({ person: ZOE, scope: "own" }).token(), REMOVED);
		await assert.rejects(accounts.connection({ person: ZOE, scope: "family" }).token(), REMOVED);
		await assert.rejects(accounts.secret({ login: "zoe", email: ZOE, rights: ["build"] }, "own"), REMOVED);
		assert.equal(await apps.refreshPerson(ZOE), undefined);
		await apps.refreshPeople();
		assert.deepEqual(await docs(), waiting, "the documents are as the removal left them");

		// Cliquet answers again, before anything is tried again: the family uses her app where it was.
		setDown(false);
		sent.length = 0;
		assert.deepEqual(
			(await apps.refresh())?.map((row) => row.app),
			["family/shopping", "zoe/recipes"],
		);
		assert.match(await family.run(LEO, "zoe/recipes", "app.items()"), /\[\]/);
		assert.deepEqual(
			sent.filter((request) => /zoe/.test(request)),
			[],
			"no request names her",
		);

		// The start's and the night's round.
		await accounts.retell();
		assert.deepEqual(
			sent.filter((request) => /zoe/.test(request)),
			["POST /apps/zoe/recipes/move", "DELETE /people/zoe"],
		);
		assert.equal(await cliquet.getPerson("zoe"), undefined);
		await apps.refresh();
		assert.doesNotMatch(without(await docs()), /zoe/);
		await accounts.retell();
		assert.equal(sent.filter((request) => request.startsWith("DELETE")).length, 1, "once Cliquet confirmed, no more");
	} finally {
		await harness.close(context);
	}
});

/** Zoé with two apps the family has, one with a line in it, and Léo in the family. */
async function withTwoShared(family: Family) {
	await withZoe(family);
	await family.publish(ZOE, "garden");
	await family.apps.share(ZOE, "zoe/garden");
	await family.run(ZOE, "zoe/garden", 'app.add_item(item="tulips")');
}

/** Her account and every app of the family's in Cliquet, those of hers with their lines, and what waits. */
async function nothingLost(family: Family, garden: string) {
	const { cliquet, run, sent, docs } = family;
	assert.deepEqual(
		sent.filter((request) => request.startsWith("DELETE")),
		[],
		"no deletion was asked",
	);
	assert.ok(await cliquet.getPerson("zoe"), "her account is there");
	assert.match(await run(LEO, garden, "app.items()"), /tulips/, "the family uses her app, with its data");
	assert.deepEqual((await docs()).people?.deleting, { zoe: { address: ZOE, email: ZOE, made: true } }, "it waits");
}

/** A later round, once Cliquet answers as it should: every app is the family's, and her account gone. */
async function finishes(family: Family, recipes = "family/recipes") {
	const { accounts, apps, cliquet, run, setThrough, faux, docs } = family;
	setThrough();
	await accounts.retell();
	assert.equal(await cliquet.getPerson("zoe"), undefined);
	assert.equal((await docs()).people?.deleting, undefined);
	assert.deepEqual((await apps.refresh())?.map((row) => row.app).sort(), ["family/garden", recipes, "family/shopping"]);
	assert.match(await run(LEO, "family/garden", "app.items()"), /tulips/);
	assert.equal(faux.history("family/garden").at(-1)?.login, "zoe", "its history names who made it");
}

test("on a Cliquet from before the move the account and its apps stay, the family goes on using them, the log says why, and an update finishes", async (t) => {
	const family = await setUp();
	const { harness, accounts, apps, remove, setThrough } = family;
	const logged = t.mock.method(console, "error", () => {});
	try {
		await withTwoShared(family);
		setThrough(async (request, send) => (isMove(request) ? NO_ROUTE() : send()));
		await remove(ZOE);
		await accounts.retell();
		await nothingLost(family, "zoe/garden");
		assert.match(String(logged.mock.calls.at(-1)?.arguments[1]), /this Cliquet is older than .*: update it/);
		assert.doesNotMatch(String(logged.mock.calls.at(-1)?.arguments[1]), /zoe/, "it names nobody");
		assert.deepEqual(
			(await apps.view(LEO)).family.map((row) => row.app),
			["family/shopping", "zoe/recipes", "zoe/garden"],
		);
		await finishes(family);
	} finally {
		await harness.close(context);
	}
});

test("a move that fails after another worked leaves the account, and a later round moves the rest", async (t) => {
	const family = await setUp();
	const { harness, apps, remove, setThrough } = family;
	t.mock.method(console, "error", () => {});
	try {
		await withTwoShared(family);
		setThrough(async (request, send) =>
			request === "POST /apps/zoe/garden/move" ? Response.json({ error: "try again" }, { status: 500 }) : send(),
		);
		await remove(ZOE);
		await nothingLost(family, "zoe/garden");
		assert.deepEqual(
			(await apps.kept()).family.map((row) => row.app),
			["family/shopping", "zoe/garden", "family/recipes"],
			"the family has both, each where it is",
		);
		await finishes(family);
	} finally {
		await harness.close(context);
	}
});

/** What says nothing of what the family has: Cliquet's 404 for a group it lost, and a proxy's while it restarts. */
const noGroup = () => Response.json({ error: `There is no group ${FAMILY_GROUP} here.` }, { status: 404 });
const proxys = () => new Response("404 page not found\n", { status: 404 });

test("the account is deleted only right after a read of the family's group that shows no app of theirs", async (t) => {
	t.mock.method(console, "error", () => {});
	/** What the group's reads answer, in order, once both apps moved: the first read is the real one. */
	const unread: Record<string, (family: Family) => Promise<Response>> = {
		"a read that fails": async () => Response.json({ error: "try again" }, { status: 503 }),
		"a read cut off": async () => {
			throw new TypeError("fetch failed");
		},
		"a proxy's 404": async () => proxys(),
		"no such group": async () => noGroup(),
		"an app of theirs shared again meanwhile": async ({ faux, cliquet }) => {
			faux.add("zoe/late", { description: "Late.", roles: [], items: [] });
			await cliquet.shareWithGroup(FAMILY_GROUP, "zoe", "late");
			return Response.json(await cliquet.getGroup(FAMILY_GROUP));
		},
	};
	for (const [what, answer] of Object.entries(unread)) {
		const family = await setUp();
		const { harness, remove, setThrough, faux, accounts, cliquet } = family;
		try {
			await withTwoShared(family);
			let reads = 0;
			setThrough(async (request, send) => {
				reads += request === "GET /groups/family-group" ? 1 : 0;
				return request === "GET /groups/family-group" && reads === 2 ? answer(family) : send();
			});
			await remove(ZOE);
			await nothingLost(family, "family/garden");
			if (what.startsWith("an app")) {
				setThrough();
				await accounts.retell();
				assert.equal(await cliquet.getPerson("zoe"), undefined);
				assert.equal(faux.history("family/late").length, 0);
				assert.ok((await cliquet.getGroup(FAMILY_GROUP))?.apps.some((share) => share.app === "family/late"));
			} else {
				await finishes(family);
			}
		} catch (error) {
			throw new Error(what, { cause: error });
		} finally {
			await harness.close(context);
		}
	}
	// Nor when the first read fails: nothing is known of what the family has.
	for (const answer of [() => Response.json({ error: "try again" }, { status: 500 }), proxys, noGroup]) {
		const family = await setUp();
		try {
			await withTwoShared(family);
			family.setThrough(async (request, send) => (request.endsWith(" /groups/family-group") ? answer() : send()));
			await family.remove(ZOE);
			assert.deepEqual(family.sent.filter(isMove), []);
			await nothingLost(family, "zoe/garden");
			await finishes(family);
		} finally {
			await family.harness.close(context);
		}
	}
});

test("a move whose answer was lost, done in Cliquet or not, is sent again under the same name", async (t) => {
	t.mock.method(console, "error", () => {});
	for (const done of [true, false]) {
		const family = await setUp();
		const { harness, remove, setThrough, docs } = family;
		try {
			await withTwoShared(family);
			setThrough(async (request, send) => {
				if (request !== "POST /apps/zoe/garden/move") {
					return send();
				}
				if (done) {
					await send();
				}
				throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
			});
			await remove(ZOE);
			await nothingLost(family, done ? "family/garden" : "zoe/garden");
			assert.equal((await docs()).apps?.moved?.["zoe/garden"]?.to, "family/garden", "kept before it was sent");
			await finishes(family);
		} finally {
			await harness.close(context);
		}
	}
});

test("an app whose name the family has already, listed or not, moves under the next one", async () => {
	const family = await setUp();
	const { faux, harness, apps, cliquet, publish, remove, run, docs } = family;
	const long = "a".repeat(40);
	try {
		await withZoe(family);
		// Listed as the family's; a draft of its account's, which no list has; and a name as long as one may be.
		for (const name of ["shopping", "chores", long]) {
			await publish(ZOE, name);
			await run(ZOE, `zoe/${name}`, `app.add_item(item="hers in ${name.slice(0, 8)}")`);
			await apps.share(ZOE, `zoe/${name}`);
		}
		faux.add(`family/${long}`, { description: "The family's.", roles: [], items: [] });
		await remove(ZOE);

		assert.equal(await cliquet.getPerson("zoe"), undefined);
		const moved = (await docs()).apps?.moved ?? {};
		assert.deepEqual(
			Object.entries(moved).map(([from, { to }]) => [from, to]),
			[
				["zoe/recipes", "family/recipes"],
				["zoe/shopping", "family/shopping-2"],
				["zoe/chores", "family/chores-2"],
				[`zoe/${long}`, `family/${"a".repeat(38)}-2`],
			],
		);
		assert.match(await run(LEO, "family/shopping-2", "app.items()"), /hers in shopping/);
		assert.match(await run(LEO, "family/shopping", "app.items()"), /bread/, "the family's own is as it was");
		assert.match(await run(LEO, "family/chores-2", "app.items()"), /hers in chores/);
	} finally {
		await harness.close(context);
	}
});

test("names that Cliquet goes on refusing are tried a few times only, and the account stays", async (t) => {
	const family = await setUp();
	const { harness, remove, sent, setThrough } = family;
	t.mock.method(console, "error", () => {});
	try {
		await withTwoShared(family);
		setThrough(async (request, send) =>
			isMove(request) ? Response.json({ error: "family already has an app named that" }, { status: 409 }) : send(),
		);
		await remove(ZOE);
		assert.equal(sent.filter(isMove).length, 6);
		await nothingLost(family, "zoe/garden");
		await finishes(family, "family/recipes-6");
	} finally {
		await harness.close(context);
	}
});

test("an app that moved is forgotten with its old id once it is deleted, from the Apps page or by the assistant", async () => {
	for (const from of ["page", "assistant"]) {
		const family = await setUp();
		const { harness, apps, remove, docs } = family;
		try {
			await withZoe(family);
			await apps.hide(LEO, "zoe/recipes", true);
			await harness.commit(async (tx) => {
				(await tx.doc(AppsDoc)).hiddenBefore = ["zoe/recipes"];
			}, context);
			await remove(ZOE);
			assert.doesNotMatch(promptOf((await docs()).apps), /recipes/, "still out of shared conversations' prompts");
			await apps.hide(LEO, "zoe/recipes", false);
			assert.deepEqual((await docs()).apps?.hidden[LEO], [], "shown again under the id an open page has");
			await apps.hide(LEO, "zoe/recipes", true);
			assert.deepEqual((await docs()).apps?.hidden[LEO], ["family/recipes"]);
			assert.ok((await docs()).apps?.moved?.["zoe/recipes"]);
			if (from === "page") {
				await apps.remove(LEO, "family/recipes", "recipes");
			} else {
				// Deleted by then in Cliquet, and out of the family's list if someone read it just before.
				await harness.commit(async (tx) => {
					const doc = await tx.doc(AppsDoc);
					doc.family = doc.family.filter((row) => row.app !== "family/recipes");
				}, context);
				await apps.hooks().settled?.("delete_app", { app: "recipes" }, { content: [] }, 1 as ConversationId);
			}
			const kept = (await docs()).apps;
			assert.deepEqual([kept?.moved, kept?.hidden, kept?.hiddenBefore], [{}, { [LEO]: [] }, []], from);
		} finally {
			await harness.close(context);
		}
	}
});

test("an app gone from Cliquet before it moved, with its account deleted there by hand, leaves its name to the next one", async (t) => {
	const family = await setUp();
	const { faux, harness, accounts, apps, cliquet, remove, setThrough, docs } = family;
	t.mock.method(console, "error", () => {});
	try {
		await withZoe(family);
		setThrough(async (request, send) => (isMove(request) ? NO_ROUTE() : send()));
		await remove(ZOE);
		await cliquet.deletePerson("zoe");
		await apps.refresh();
		assert.deepEqual((await docs()).apps?.moved, { "zoe/recipes": { to: "family/recipes" } }, "it may still move");
		await accounts.retell();
		await apps.refresh();
		assert.deepEqual((await docs()).apps?.moved, {});
		faux.add("family/recipes", { description: "Our own.", roles: ["parent", "member"], items: [] });
		await apps.refresh();
		assert.deepEqual(
			(await cliquet.getGroup(FAMILY_GROUP))?.apps.filter((share) => share.app === "family/recipes"),
			["parent", "member"].map((role) => ({ app: "family/recipes", owner: "family", role })),
			"the family's under every role, as any it makes",
		);
	} finally {
		await harness.close(context);
	}
});

test("two people removed at once with an app of the same name each keep it for the family", async () => {
	const family = await setUp();
	const { harness, apps, publish, run, docs } = family;
	try {
		await withZoe(family);
		await publish(LEO, "recipes");
		await run(LEO, "leo/recipes", 'app.add_item(item="pancakes")');
		await apps.share(LEO, "leo/recipes");
		await harness.commit(async (tx) => {
			await removeAppsPerson(tx, ZOE);
			await removeAppsPerson(tx, LEO);
		}, context);
		await Promise.all([apps.left(ZOE), apps.left(LEO)]);
		const { moved } = (await docs()).apps ?? {};
		assert.deepEqual(
			Object.values(moved ?? {})
				.map(({ to }) => to)
				.sort(),
			["family/recipes", "family/recipes-2"],
		);
		assert.match(await run(MIA, moved?.["leo/recipes"]?.to ?? "", "app.items()"), /pancakes/);
		assert.deepEqual((await docs()).people?.deleting, undefined);
	} finally {
		await harness.close(context);
	}
});

test("the family keeps the role it had in an app that moved, gets no other, and gets those declared later", async () => {
	const family = await setUp();
	const { faux, harness, apps, accounts, cliquet, setThrough, reaches } = family;
	const roles = async (app: string) =>
		(await cliquet.getGroup(FAMILY_GROUP))?.apps.filter((share) => share.app === app).map((share) => share.role);
	const ledger = (id: string, declared: string[]) =>
		faux.add(id, { description: "Pocket money.", roles: declared, items: [] });
	try {
		await withZoe(family);
		ledger("zoe/ledger", ["parent", "member"]);
		await apps.share(ZOE, "zoe/ledger");
		assert.deepEqual(await roles("zoe/ledger"), ["member"]);
		await harness.commit((tx) => removeAppsPerson(tx, ZOE), context);

		// The family's list read while Cliquet's answer to the move is on its way: the app is the family's already.
		setThrough(async (request, send) => {
			const answer = await send();
			if (request === "POST /apps/zoe/ledger/move") {
				await apps.refresh();
			}
			return answer;
		});
		await apps.left(ZOE);
		await apps.refresh();
		assert.deepEqual(await roles("family/ledger"), ["member"], "what only she saw is not shown to all");
		assert.deepEqual((await apps.kept()).moved?.["zoe/ledger"], { to: "family/ledger", aside: ["parent"] });

		ledger("family/ledger", ["parent", "member", "child"]);
		await apps.refresh();
		assert.deepEqual(await roles("family/ledger"), ["member", "child"]);

		// One role when it moved, a second one later: shared as for any app of the family's.
		ledger("family/recipes", ["member", "cook"]);
		await apps.refresh();
		assert.deepEqual(await roles("family/recipes"), ["member", "cook"]);
		assert.ok((await reaches(LEO)).includes("family/ledger"));
		assert.equal(await accounts.mayBuild(LEO), true);
	} finally {
		await harness.close(context);
	}
});

test("nothing of an app that moved is shared before its roles and the family's in it are read", async (t) => {
	const family = await setUp();
	const { faux, harness, apps, accounts, cliquet, setListed, setThrough } = family;
	t.mock.method(console, "error", () => {});
	const roles = async () =>
		(await cliquet.getGroup(FAMILY_GROUP))?.apps
			.filter((share) => share.app === "family/ledger")
			.map((share) => share.role);
	try {
		await withZoe(family);
		faux.add("zoe/ledger", { description: "Pocket money.", roles: ["parent", "member"], items: [] });
		await apps.share(ZOE, "zoe/ledger");
		await harness.commit((tx) => removeAppsPerson(tx, ZOE), context);
		await accounts.deleteLeft(ZOE);
		const unknown = async (what: string) => {
			await apps.refresh();
			assert.deepEqual(await roles(), ["member"], what);
			assert.deepEqual((await apps.kept()).moved?.["zoe/ledger"], { to: "family/ledger" }, `${what}: nothing is kept`);
		};

		// As Cliquet lists an app it is still starting: a problem, and no role.
		setListed((row) => (row.app === "family/ledger" ? { ...row, roles: null, problem: "It isn't ready yet." } : row));
		await unknown("the app's roles not known yet");
		setListed();
		setThrough(async (request, send) =>
			request === "GET /groups/family-group" ? Response.json({ name: FAMILY_GROUP, members: [], apps: [] }) : send(),
		);
		await unknown("the group said to have nothing");
		setThrough(async (request, send) =>
			request === "GET /groups/family-group" ? Response.json({ error: "try again" }, { status: 503 }) : send(),
		);
		await unknown("the group not read");

		setThrough();
		for (let reads = 0; reads < 2; reads += 1) {
			await apps.refresh();
			assert.deepEqual(await roles(), ["member"]);
			assert.deepEqual((await apps.kept()).moved?.["zoe/ledger"], { to: "family/ledger", aside: ["parent"] });
		}
	} finally {
		await harness.close(context);
	}
});

test("an app that moved whose roles are none the family had stays closed, unless the family saw all of it, until a new version declares one for it", async (t) => {
	t.mock.method(console, "error", () => {});
	for (const [before, after, given] of [
		[[], ["parent", "member"], "member"],
		[[], ["parent", "child"], "child"],
		[["member"], ["parent", "child"], undefined],
		[["keeper", "member"], ["keeper", "admin"], undefined],
		[[], ["cook"], "cook"],
		[["member"], ["cook"], undefined],
		[["keeper", "member"], ["keeper"], undefined],
		[["member"], [], undefined],
	] as const) {
		const family = await setUp();
		const { faux, harness, apps, cliquet, run, sent, setFailing } = family;
		const version = (id: string, roles: readonly string[]) =>
			faux.add(id, { description: "Pocket money.", roles: [...roles], items: [] });
		const roles = async () =>
			(await cliquet.getGroup(FAMILY_GROUP))?.apps
				.filter((share) => share.app === "family/ledger")
				.map((share) => share.role);
		const moved = async () => (await apps.kept()).moved?.["zoe/ledger"];
		const held = before.at(-1) ?? null;
		const now = given === undefined ? [held] : [held, given];
		const opens = async () => {
			const opened = run(LEO, "family/ledger", "app.items()");
			await (given === undefined ? assert.rejects(opened, /You hold no role in family\/ledger/) : opened);
		};
		try {
			await withZoe(family);
			version("zoe/ledger", before);
			await apps.share(ZOE, "zoe/ledger");
			version("zoe/ledger", after);
			// The least of several, which only their descriptions tell.
			const least = given === "child";
			setFailing(least ? "describe_app" : undefined);
			await family.remove(ZOE);
			if (least) {
				assert.deepEqual(await roles(), [held], "which one can't be told now: none is shared");
				assert.deepEqual(await moved(), { to: "family/ledger" });
				setFailing();
				await apps.refresh();
			}
			const declared: readonly (string | null)[] = after.length === 0 ? [null] : after;
			const aside = declared.filter((role) => role !== given);
			assert.deepEqual(await roles(), now);
			assert.deepEqual(await moved(), { to: "family/ledger", aside });
			await opens();
			sent.length = 0;
			await apps.refresh();
			assert.deepEqual(await roles(), now, "and no other later");
			assert.ok(!sent.some((request) => request.startsWith("PUT")), "nor the same again");

			// A later version with nothing but what was set aside stays closed; a role it never had, beside those, opens it.
			const kept = aside.filter((role) => role !== null);
			if (kept.length > 0) {
				version("family/ledger", kept);
				await apps.refresh();
				assert.deepEqual(await roles(), now);
				await assert.rejects(run(LEO, "family/ledger", "app.items()"), /You hold no role in family\/ledger/);
			}
			assert.deepEqual(await moved(), { to: "family/ledger", aside });
			version("family/ledger", [...kept, "guest"]);
			await apps.refresh();
			assert.deepEqual(await roles(), [...now, "guest"], "the leaver's own still not shared");
			await run(LEO, "family/ledger", "app.items()");
			// So does the one the family had.
			if (held !== null) {
				version("family/ledger", [...kept, held]);
				await apps.refresh();
				assert.deepEqual(await roles(), [...now, "guest"]);
				await run(LEO, "family/ledger", "app.items()");
			}
		} finally {
			await harness.close(context);
		}
	}
});

test("while the family's group can't be read no role of an app that moved is shared, and none is set aside for another app of its new name", async (t) => {
	const family = await setUp();
	const { faux, harness, apps, cliquet, setThrough } = family;
	t.mock.method(console, "error", () => {});
	const roles = async (app: string) =>
		(await cliquet.getGroup(FAMILY_GROUP))?.apps.filter((share) => share.app === app).map((share) => share.role);
	try {
		await withZoe(family);
		const ledger = { description: "Pocket money.", roles: ["parent", "member"], items: [] };
		faux.add("zoe/ledger", ledger);
		await apps.share(ZOE, "zoe/ledger");
		// Its name was kept, and the move never reached Cliquet; the family then made an app of that name.
		setThrough(async (request, send) => (isMove(request) ? NO_ROUTE() : send()));
		await family.remove(ZOE);
		await harness.commit(async (tx) => {
			(await tx.doc(AppsDoc)).moved = { "zoe/ledger": { to: "family/ledger" } };
		}, context);
		faux.add("family/ledger", { ...ledger });
		await apps.refresh();
		assert.deepEqual(await roles("family/ledger"), ["parent", "member"], "an app of its own, under every role");
		assert.deepEqual((await apps.kept()).moved, { "zoe/ledger": { to: "family/ledger" } });
		await apps.hide(LEO, "zoe/ledger", true);
		assert.deepEqual((await apps.view(LEO)).hidden, ["zoe/ledger"], "the old id is still her app's");

		// It then moves under another name, and the group can't be read when the family's list is.
		let moved = false;
		setThrough(async (request, send) => {
			if (moved && request === "GET /groups/family-group") {
				return Response.json({ error: "try again" }, { status: 503 });
			}
			moved ||= request === "POST /apps/zoe/ledger/move";
			return send();
		});
		await family.accounts.retell();
		await apps.refresh();
		assert.deepEqual(await roles("family/ledger-2"), ["member"]);
		assert.deepEqual((await apps.kept()).moved?.["zoe/ledger"], { to: "family/ledger-2" }, "nothing is known yet");
		setThrough();
		await apps.refresh();
		assert.deepEqual((await apps.kept()).moved?.["zoe/ledger"], { to: "family/ledger-2", aside: ["parent"] });
		assert.deepEqual(await roles("family/ledger-2"), ["member"]);
	} finally {
		await harness.close(context);
	}
});

test("a proxy that answers 404 while Cliquet restarts deletes nothing: the lists kept stay, and so does the account's mark", async (t) => {
	const family = await setUp();
	const { harness, accounts, apps, cliquet, setThrough, remove, docs } = family;
	t.mock.method(console, "error", () => {});
	try {
		await withZoe(family);
		const before = await docs();
		setThrough(async () => proxys());
		await apps.refresh();
		assert.equal(await apps.refreshPerson(ZOE), undefined);
		assert.deepEqual(await docs(), before);

		setThrough((request, send) => (request === "DELETE /people/zoe" ? Promise.resolve(proxys()) : send()));
		await remove(ZOE);
		assert.ok(await cliquet.getPerson("zoe"));
		assert.deepEqual((await docs()).people?.deleting, { zoe: { address: ZOE, email: ZOE, made: true } });
		setThrough();
		await accounts.retell();
		assert.equal(await cliquet.getPerson("zoe"), undefined, "the next round deletes it");
		assert.equal((await docs()).people?.deleting, undefined);
	} finally {
		await harness.close(context);
	}
});

test("a proxy's 404 on the family's group never has it made again, with nobody but the family's account in it", async (t) => {
	const family = await setUp();
	const { harness, accounts, sent, cliquet, setThrough } = family;
	t.mock.method(console, "error", () => {});
	try {
		await withZoe(family);
		const before = await cliquet.getGroup(FAMILY_GROUP);
		assert.deepEqual(before?.members.map((member) => member.login).sort(), ["family", "leo", "zoe"]);
		sent.length = 0;
		setThrough(async (request, send) =>
			request === "GET /groups/family-group" ? new Response("404 page not found\n", { status: 404 }) : send(),
		);
		await accounts
			.connection({ person: MIA, scope: "own" })
			.token()
			.catch(() => {});
		assert.ok(sent.includes("GET /groups/family-group"));
		assert.ok(!sent.includes("PUT /groups/family-group"));
		assert.deepEqual(await cliquet.getGroup(FAMILY_GROUP), before, "everyone is in it, with the apps they shared");
	} finally {
		await harness.close(context);
	}
});

test("an account Cliquet no longer has is taken as deleted", async () => {
	const family = await setUp();
	const { faux, harness, accounts, sent, setDown, remove, docs } = family;
	try {
		await withZoe(family);
		setDown(true);
		await remove(ZOE);
		// Deleted there meanwhile, as an answer lost on its way back, or `cliquet-server delete-account`.
		const deleted = await faux.fetch(`${DEV_CLIQUET_URL}/embed/people/zoe`, {
			method: "DELETE",
			headers: { authorization: `Bearer ${faux.embedToken}` },
		});
		assert.equal(deleted.status, 204);
		setDown(false);
		sent.length = 0;
		await accounts.retell();
		assert.deepEqual(
			sent,
			["GET /groups/family-group", "DELETE /people/zoe"],
			"the family has nothing of hers: asked once, and answered 404",
		);
		assert.equal((await docs()).people?.deleting, undefined, "so nothing waits any more");
	} finally {
		await harness.close(context);
	}
});

test("a person who comes back after their account was deleted gets a new one, under another login", async () => {
	const family = await setUp();
	const { harness, accounts, apps, sent, cliquet, remove, reaches, docs } = family;
	try {
		await withZoe(family);
		await remove(ZOE);
		sent.length = 0;

		const back = await accounts.accountOf(ZOE);
		assert.match(back.login, /^zoe-[a-z0-9]{3}$/, "Cliquet keeps a deleted login for ever");
		assert.equal(back.email, ZOE, "her address is free again");
		assert.deepEqual(
			sent.filter((request) => request.startsWith("PUT")),
			["PUT /people/zoe", `PUT /people/${back.login}`],
			"the old login is refused, the next one made",
		);
		assert.deepEqual(await cliquet.getPerson(back.login), { login: back.login, email: ZOE, rights: ["build"] });
		assert.deepEqual((await docs()).people?.people[ZOE], {
			account: { login: back.login, email: ZOE, made: true },
		});
		assert.deepEqual(
			await reaches(ZOE),
			["family/shopping", "family/recipes"],
			"she starts afresh, with the family's apps",
		);
		assert.deepEqual((await apps.reached(ZOE)).own, []);
	} finally {
		await harness.close(context);
	}
});

test("removing someone Cliquet never had an account for changes nothing in it", async () => {
	const family = await setUp();
	const { harness, accounts, sent, remove, docs } = family;
	try {
		await withZoe(family);
		// Nothing kept at all, then only the administrator's choice that she may not build.
		await remove(MIA);
		await accounts.setMayBuild(MIA, false);
		assert.deepEqual((await docs()).people?.people[MIA], { build: false, untold: true });
		sent.length = 0;
		await remove(MIA);
		assert.deepEqual(sent, ["GET /groups/family-group"], "what the family has is only read again");
		const kept = await docs();
		assert.doesNotMatch(JSON.stringify(kept), /mia/);
		assert.equal(kept.people?.deleting, undefined);
		assert.equal(await accounts.mayBuild(MIA), true, "her choice went with her");
	} finally {
		await harness.close(context);
	}
});

test("the family's account is never removed, nor deleted in Cliquet", async () => {
	const family = await setUp();
	const { harness, accounts, apps, sent, cliquet, reaches, docs } = family;
	try {
		await withZoe(family);
		const before = await docs();
		await assert.rejects(
			harness.commit((tx) => removeAppsPerson(tx, FAMILY_ACCOUNT.email), context),
			/the family's account in Cliquet is never deleted/,
		);
		// A person kept under the family's login, which nothing here does: refused all the same.
		await harness.commit(async (tx) => {
			(await tx.doc(CliquetPeople)).people[MIA] = { account: { login: "family", email: MIA, made: true } };
		}, context);
		await assert.rejects(
			harness.commit((tx) => removeAppsPerson(tx, MIA), context),
			/never deleted/,
		);
		assert.deepEqual((await docs()).apps, before.apps);
		assert.deepEqual((await docs()).signIns, before.signIns);
		assert.deepEqual((await docs()).tokens, before.tokens);

		// And a mark for it, which nothing here writes, deletes nothing and bars no call as the family.
		await harness.commit(async (tx) => {
			const doc = await tx.doc(CliquetPeople);
			delete doc.people[MIA];
			doc.deleting = { family: { address: MIA, email: FAMILY_ACCOUNT.email, made: true } };
		}, context);
		sent.length = 0;
		await accounts.retell();
		assert.deepEqual(sent, []);
		assert.ok(await cliquet.getPerson("family"));
		assert.deepEqual(
			(await apps.refresh())?.map((row) => row.app),
			["family/shopping", "zoe/recipes"],
			"the family's apps stay in its list",
		);
		const refused = await accounts.secret(FAMILY_ACCOUNT, "own");
		await accounts.refused(FAMILY_ACCOUNT, "own", refused);
		assert.notEqual(await accounts.secret(FAMILY_ACCOUNT, "own"), refused, "a token of the family's is still minted");
		assert.deepEqual(await reaches(LEO), ["family/shopping", "zoe/recipes"]);
	} finally {
		await harness.close(context);
	}
});

test("an account being made when its person is removed is not kept, and is deleted once Cliquet made it", async () => {
	const family = await setUp();
	const { harness, accounts, apps, sent, cliquet, hold, docs } = family;
	try {
		// The family's group is there from the first token minted, as the family's account's.
		await apps.refresh();
		const held = hold(/^\/people\/zoe$/);
		const asking = accounts.accountOf(ZOE);
		asking.catch(() => undefined);
		await held.reached;
		assert.deepEqual((await docs()).people?.people[ZOE], { account: { login: "zoe", email: ZOE } }, "kept, not made");

		await harness.commit((tx) => removeAppsPerson(tx, ZOE), context);
		const leaving = apps.left(ZOE);
		// The deletion waits for the account under way: sent first, it would be answered that Cliquet has none.
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(sent.includes("DELETE /people/zoe"), false);
		held.release();
		await assert.rejects(asking, REMOVED, "whoever asked is refused: nothing is kept of her again");
		await leaving;

		assert.deepEqual(
			sent.filter((request) => /zoe/.test(request)),
			["PUT /people/zoe", "GET /people/zoe", "DELETE /people/zoe"],
			"Cliquet had it with her address, so it is hers to delete",
		);
		assert.equal(await cliquet.getPerson("zoe"), undefined);
		assert.doesNotMatch(textOf(await docs()), /zoe/);
	} finally {
		await harness.close(context);
	}
});

test("a token being minted when its person is removed is not kept", async () => {
	const family = await setUp();
	const { harness, accounts, apps, cliquet, hold, docs } = family;
	try {
		const account = await accounts.accountOf(ZOE);
		// A mint sends the account again first: held there.
		const held = hold(/^\/people\/zoe$/);
		const minting = accounts.secret(account, "family");
		minting.catch(() => undefined);
		await held.reached;

		await harness.commit((tx) => removeAppsPerson(tx, ZOE), context);
		const leaving = apps.left(ZOE);
		held.release();
		await assert.rejects(minting, REMOVED);
		await leaving;

		assert.equal(await cliquet.getPerson("zoe"), undefined);
		assert.doesNotMatch(textOf(await docs()), /zoe/, "no token of hers is kept");
		await assert.rejects(accounts.secret(account, "family"), /./, "and none is minted for the login that went");
		assert.doesNotMatch(textOf(await docs()), /"zoe"/);
	} finally {
		await harness.close(context);
	}
});

test("a list read from Cliquet before it moved the leaver's apps and deleted their account, and back after, is read again", async () => {
	const family = await setUp();
	const { harness, apps, cliquet, holdAnswer, docs } = family;
	try {
		await withZoe(family);
		// Her own list changes in Cliquet, and its read is held on its way back, until her account is deleted.
		await family.publish(ZOE, "garden");
		let held = holdAnswer("list_apps");
		const hers = apps.refreshPerson(ZOE);
		await held.reached;
		await harness.commit((tx) => removeAppsPerson(tx, ZOE), context);
		await apps.left(ZOE);
		assert.equal(await cliquet.getPerson("zoe"), undefined);
		held.release();
		await hers;
		assert.doesNotMatch(without(await docs()), /zoe/, "the list read for her is dropped");

		// The same for the family's list, read while Léo's app is moved: it ends under its new id.
		await family.publish(LEO, "garden");
		await apps.share(LEO, "leo/garden");
		held = holdAnswer("list_apps");
		const theirs = apps.refresh();
		await held.reached;
		await harness.commit((tx) => removeAppsPerson(tx, LEO), context);
		const leaving = apps.left(LEO);
		while ((await cliquet.getPerson("leo")) !== undefined) {
			await new Promise((resolve) => setTimeout(resolve, 1));
		}
		held.release();
		await Promise.all([theirs, leaving]);
		assert.deepEqual(
			(await apps.kept()).family.map((row) => row.app),
			["family/shopping", "family/recipes", "family/garden"],
			"read again after the read under way",
		);
		assert.doesNotMatch(without(await docs()), /leo/);
	} finally {
		await harness.close(context);
	}
});

test("a login Cliquet never made for the leaver is deleted only if Cliquet has it with their address", async () => {
	const family = await setUp();
	const { harness, sent, cliquet, remove, docs } = family;
	try {
		// Another account has the login, as one `cliquet-server import` made: Cliquet refused it to Mia, and the app
		// stopped before it tried the next one.
		await cliquet.putPerson("max", { email: "max@example.org", rights: ["build"] });
		await harness.commit(async (tx) => {
			(await tx.doc(CliquetPeople)).people[MIA] = { account: { login: "max", email: MIA } };
		}, context);
		sent.length = 0;
		await remove(MIA);
		assert.deepEqual(
			sent.filter((request) => /max/.test(request)),
			["GET /people/max"],
			"asked whose it is, and left alone",
		);
		assert.deepEqual(await cliquet.getPerson("max"), { login: "max", email: "max@example.org", rights: ["build"] });
		const kept = await docs();
		assert.doesNotMatch(JSON.stringify(kept), /mia/);
		assert.equal(kept.people?.deleting, undefined);

		// The same with a login that waits to be deleted for someone else: its mark stays that person's.
		await family.accounts.accountOf(ZOE);
		family.setDown(true);
		await remove(ZOE);
		const waiting = { zoe: { address: ZOE, email: ZOE, made: true } };
		assert.deepEqual((await docs()).people?.deleting, waiting);
		await harness.commit(async (tx) => {
			(await tx.doc(CliquetPeople)).people[MIA] = { account: { login: "zoe", email: MIA } };
		}, context);
		await remove(MIA);
		assert.deepEqual(
			(await docs()).people,
			{ people: {}, deleting: waiting },
			"Zoé's account is still the one to delete",
		);
	} finally {
		await harness.close(context);
	}
});

test("a list or an account kept again for the leaver, as by a build from before, makes them no account and goes with the deletion", async () => {
	const family = await setUp();
	const { harness, accounts, apps, sent, cliquet, setDown, remove, docs } = family;
	try {
		await withZoe(family);
		setDown(true);
		await remove(ZOE);
		// A build that knows no removal kept her again while her account waited: it found the account Cliquet still has.
		await harness.commit(async (tx) => {
			(await tx.doc(CliquetPeople)).people[ZOE] = { account: { login: "zoe", email: ZOE, made: true } };
			const tokens = await tx.doc(CliquetTokens);
			tokens.logins = { ...tokens.logins, zoe: {} };
		}, context);
		setDown(false);
		await accounts.retell();
		assert.equal(await cliquet.getPerson("zoe"), undefined, "the deletion the administrator asked for goes through");
		await apps.refresh();
		assert.doesNotMatch(without(await docs()), /zoe/, "and no entry is left on a login that is gone");

		// A list left for her alone: the night reads no list for someone who has no account, so makes none.
		await harness.commit(async (tx) => {
			const doc = await tx.doc(AppsDoc);
			doc.people = { ...doc.people, [ZOE]: { own: [] } };
		}, context);
		sent.length = 0;
		await apps.refreshPeople();
		assert.deepEqual(
			sent.filter((request) => request.startsWith("PUT")),
			[],
			"no account is made",
		);
		assert.equal((await docs()).people?.people[ZOE], undefined);
		assert.ok((await docs()).people?.people[LEO], "the others' lists are read as before");
	} finally {
		await harness.close(context);
	}
});

test("with the apps off the documents are cleaned all the same, and the account is deleted once Cliquet is configured again", async () => {
	const family = await setUp();
	const { harness, accounts, apps, sent, cliquet, remove, docs } = family;
	try {
		await withZoe(family);
		// The family's apps as an instance with no Cliquet has them: no service, no accounts.
		const off = familyApps({ harness, context, service: () => undefined, now: Date.now, ...AROUND });
		sent.length = 0;
		await remove(ZOE, off);
		assert.deepEqual(sent, [], "nothing is sent");
		const waiting = await docs();
		assert.deepEqual(waiting.people?.deleting, { zoe: { address: ZOE, email: ZOE, made: true } });
		assert.deepEqual(Object.keys(waiting.apps?.people ?? {}), [LEO]);
		assert.equal(waiting.tokens?.logins.zoe, undefined);

		await accounts.retell();
		assert.equal(await cliquet.getPerson("zoe"), undefined);
		await apps.refresh();
		assert.doesNotMatch(without(await docs()), /zoe/);
	} finally {
		await harness.close(context);
	}
});

test("a setting saved for someone back while their old account waits to be deleted is kept, makes them no account, and holds for the new one", async () => {
	const family = await setUp();
	const { harness, accounts, sent, cliquet, remove, setDown, docs } = family;
	try {
		await withZoe(family);
		setDown(true);
		await remove(ZOE);
		const before = sent.length;
		await accounts.setMayBuild(ZOE, false);
		await accounts.setSharesMade(ZOE, true);
		assert.deepEqual([await accounts.mayBuild(ZOE), await accounts.sharesMade(ZOE)], [false, true]);
		// Nothing else is: no account is made for them, nor their old one theirs again.
		await assert.rejects(accounts.loginOf(ZOE), REMOVED);
		setDown(false);
		await assert.rejects(accounts.loginOf(ZOE), REMOVED);
		await assert.rejects(accounts.connection({ person: ZOE, scope: "own" }).token(), REMOVED);
		assert.equal(sent.length, before, "nothing is sent for them");
		const waiting = (await docs()).people;
		assert.equal(waiting?.people[ZOE]?.account, undefined);
		assert.deepEqual(Object.keys(waiting?.deleting ?? {}), ["zoe"], "it still waits");

		await accounts.retell();
		assert.equal(await cliquet.getPerson("zoe"), undefined, "deleted all the same");
		assert.equal((await docs()).people?.deleting, undefined);
		const login = await accounts.loginOf(ZOE);
		assert.match(login, /^zoe-/, "a new login, not the old one");
		assert.deepEqual((await cliquet.getPerson(login))?.rights, [], "made without the right to build");
		assert.equal(await accounts.sharesMade(ZOE), true);

		// Removed again with only a setting kept: it goes too.
		setDown(true);
		await remove(ZOE);
		await accounts.setMayBuild(ZOE, false);
		await remove(ZOE);
		assert.equal((await docs()).people?.people[ZOE], undefined);
		assert.deepEqual(Object.keys((await docs()).people?.deleting ?? {}), [login]);
	} finally {
		await harness.close(context);
	}
});

test("a login that waits to be deleted is given to nobody: another person whose address reads the same gets another", async () => {
	const family = await setUp();
	const { harness, accounts, cliquet, remove, setDown, docs } = family;
	const OTHER = "zoe@elsewhere.example";
	try {
		// Kept for Zoé before it was sent, and never made: Cliquet would give it to anyone.
		setDown(true);
		await assert.rejects(accounts.loginOf(ZOE));
		await remove(ZOE);
		assert.deepEqual(Object.keys((await docs()).people?.deleting ?? {}), ["zoe"]);
		setDown(false);
		const login = await accounts.loginOf(OTHER);
		assert.match(login, /^zoe-/);
		assert.ok(await accounts.connection({ person: OTHER, scope: "own" }).token(), "they have a token");
		await accounts.retell();
		assert.equal((await docs()).people?.deleting, undefined);
		assert.equal((await cliquet.getPerson(login))?.email, OTHER, "the deletion leaves their account");
		assert.equal(await accounts.loginOf(OTHER), login);
	} finally {
		await harness.close(context);
	}
});

test("an account that waits to be deleted is not taken over by another person whose address Cliquet has it under", async () => {
	const family = await setUp();
	const { harness, accounts, remove, setDown, docs } = family;
	// Another address to Mamilou, the same one to Cliquet, which has it in lower case.
	const OTHER = "Zoe@example.org";
	try {
		await withZoe(family);
		setDown(true);
		await remove(ZOE);
		setDown(false);
		await assert.rejects(accounts.loginOf(OTHER), /none Mamilou may give them/);
		assert.notEqual((await docs()).people?.people[OTHER]?.account?.login, "zoe");
		await accounts.retell();
		assert.match(await accounts.loginOf(OTHER), /^zoe-/, "their own, once it is gone");
	} finally {
		await harness.close(context);
	}
});
