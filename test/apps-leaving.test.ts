// What removing a person does to their account in the deployment's own Cliquet and to the apps kept
// (`removeAppsPerson` and `left` in `apps-lists.ts`, `deleteLeft` in `cliquet-leaving.ts`), composed as the removal
// does: the writer in one commit, then the step after it. The account and its apps go, those the family had included;
// nothing of the leaver stays in the documents; while Cliquet has not confirmed, nothing is made for them or acts as
// them, and the deletion is tried again; back later, they get another login. The faux Cliquet (`dev-apps.ts`) stands
// in for the network.
import "./instance.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { familyApps } from "../src/agent/apps.ts";
import { removeAppsPerson } from "../src/agent/apps-lists.ts";
import { AppsDoc } from "../src/agent/apps-model.ts";
import { cliquetEmbed } from "../src/agent/cliquet.ts";
import {
	type AppsCaller,
	callerKey,
	callerOfKey,
	cliquetAccounts,
	FAMILY_CALLER,
} from "../src/agent/cliquet-accounts.ts";
import { FAMILY_ACCOUNT, FAMILY_GROUP } from "../src/agent/cliquet-login.ts";
import { CliquetPeople } from "../src/agent/cliquet-people.ts";
import { SignInsDoc } from "../src/agent/connector-model.ts";
import { DEV_CLIQUET_URL, fauxCliquet } from "../src/agent/dev-apps.ts";
import { buildModels } from "../src/agent/models.ts";
import { SEAL_KEY_BYTES, sealer } from "../src/agent/seal.ts";

/** Made-up people of the family. */
const ZOE = "zoe@example.org";
const LEO = "leo@example.org";
const MIA = "mia@example.org";

/** What the family's apps work with that nothing here reaches: no conversation calls one, and no screen is drawn. */
const UNREACHED = { conversations: {} as never, follow: async () => {}, store: {} as never };

/** Why nothing is made for a person removed, or acts as them, while their account waits to be deleted. */
const REMOVED = /a person was removed, and their account in Cliquet is still to be deleted/;

/** What stands between the app and the faux Cliquet's embed API: `send` gives a request, `METHOD /path`, its answer. */
type Through = (request: string, send: () => Promise<Response>) => Promise<Response>;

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
	let answer: { tool: string; reached: () => void; until: Promise<void> } | undefined;
	/** A call of the apps service as `as`, a caller's key, or as the family's account. */
	const call = async (name: string, args: Record<string, unknown>, as?: string) => {
		const secret = await accounts.connection(as === undefined ? FAMILY_CALLER : callerOfKey(as)).token();
		const result = await (await faux.connectionAs(secret)).callTool(name, args);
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
	const apps = familyApps({ harness, context, service: () => service, accounts, now: Date.now, ...UNREACHED });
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
		}),
	};
}

/** Zoé with a private diary and recipes the family has, Léo with an account, and the lists read, on `family`. */
async function withZoe(family: Awaited<ReturnType<typeof setUp>>) {
	const { apps, publish } = family;
	await publish(ZOE, "diary");
	await publish(ZOE, "recipes");
	await apps.share(ZOE, "zoe/recipes");
	await apps.refreshPerson(LEO);
	await apps.refresh();
}

test("removing a person deletes their account in Cliquet with their apps, those the family had included, and nothing of them stays", async () => {
	const family = await setUp();
	const { harness, accounts, apps, sent, cliquet, remove, reaches, docs } = family;
	try {
		await withZoe(family);
		// Each hid an app of the other's side: hers go with her, and her app leaves his.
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
		assert.deepEqual(await apps.leaving(ZOE), { own: 2, shared: ["zoe/recipes"] });
		assert.deepEqual(await apps.leaving(MIA), { own: 0, shared: [] }, "nothing for someone with no account");
		// Her own list out of date, as one never read since she shared: the family's list still says what it loses.
		const hers = (await apps.kept()).people[ZOE];
		await harness.commit(async (tx) => {
			delete (await tx.doc(AppsDoc)).people[ZOE];
		}, context);
		assert.deepEqual(await apps.leaving(ZOE), { own: 1, shared: ["zoe/recipes"] });
		await harness.commit(async (tx) => {
			const doc = await tx.doc(AppsDoc);
			doc.people = { ...doc.people, ...(hers === undefined ? {} : { [ZOE]: hers }) };
		}, context);
		assert.equal(sent.length, before);

		await remove(ZOE);

		assert.equal(sent.filter((request) => request === "DELETE /people/zoe").length, 1);
		assert.equal(await cliquet.getPerson("zoe"), undefined, "her account is gone in Cliquet");
		const group = await cliquet.getGroup(FAMILY_GROUP);
		assert.deepEqual(group?.members.map((member) => member.login).sort(), ["family", "leo"], "and out of the group");
		assert.deepEqual(
			group?.apps.map((share) => share.app),
			["family/shopping"],
			"her app's share with the family went with it",
		);
		assert.deepEqual(await reaches(LEO), ["family/shopping"], "he no longer reaches it");
		assert.deepEqual(
			(await apps.view(LEO)).family.map((row) => row.app),
			["family/shopping"],
			"nor lists it; the family's own app stays",
		);
		assert.deepEqual((await apps.view(LEO)).hidden, ["family/shopping"], "and it left the apps he hid");
		assert.deepEqual(await apps.refresh(), (await apps.kept()).family, "a read of the family's list says the same");

		const kept = await docs();
		assert.doesNotMatch(JSON.stringify(kept), /zoe/, "no document holds her address, her login or her apps");
		assert.equal(kept.people?.deleting, undefined, "and nothing waits to be deleted");
		assert.deepEqual(Object.keys(kept.people?.people ?? {}), [LEO]);
		assert.deepEqual(Object.keys(kept.signIns?.cliquet ?? {}).sort(), ["family", "leo"], "her tokens are forgotten");
		assert.deepEqual(await accounts.logins(), { leo: LEO });

		// Run again, as after late effects: nothing more to do, and nothing changed there.
		sent.length = 0;
		await remove(ZOE);
		assert.deepEqual(sent, ["GET /groups/family-group"], "what the family has is only read again");
		assert.deepEqual(await docs(), kept);
	} finally {
		await harness.close(context);
	}
});

test("while Cliquet is down the account waits to be deleted: nothing acts as the leaver or lists their apps, and the next round deletes it", async () => {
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
		assert.deepEqual(Object.keys(waiting.signIns?.cliquet ?? {}).sort(), ["family", "leo"]);
		assert.deepEqual(
			waiting.apps?.family.map((row) => row.app),
			["family/shopping"],
			"her shared app left the family's list in the commit",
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

		// Cliquet answers again, but for deleting: the family's list, read from it, still leaves her app out.
		setDown(false);
		sent.length = 0;
		assert.deepEqual(
			(await apps.refresh())?.map((row) => row.app),
			["family/shopping"],
		);
		assert.deepEqual(
			(await cliquet.getGroup(FAMILY_GROUP))?.apps.map((share) => share.app).sort(),
			["family/shopping", "zoe/recipes"],
			"though Cliquet still shares it",
		);
		assert.deepEqual(
			sent.filter((request) => /zoe/.test(request)),
			[],
			"no request names her",
		);

		// The start's and the night's round.
		await accounts.retell();
		assert.deepEqual(
			sent.filter((request) => /zoe/.test(request)),
			["DELETE /people/zoe"],
		);
		assert.equal(await cliquet.getPerson("zoe"), undefined);
		assert.doesNotMatch(JSON.stringify(await docs()), /zoe/);
		await accounts.retell();
		assert.equal(sent.filter((request) => request.startsWith("DELETE")).length, 1, "once Cliquet confirmed, no more");
	} finally {
		await harness.close(context);
	}
});

test("a proxy that answers 404 while Cliquet restarts deletes nothing: the lists kept stay, and so does the account's mark", async (t) => {
	const family = await setUp();
	const { harness, accounts, apps, cliquet, setThrough, remove, docs } = family;
	t.mock.method(console, "error", () => {});
	const proxys = async () => new Response("404 page not found\n", { status: 404 });
	try {
		await withZoe(family);
		const before = await docs();
		setThrough(proxys);
		await apps.refresh();
		assert.equal(await apps.refreshPerson(ZOE), undefined);
		assert.deepEqual(await docs(), before);

		setThrough((request, send) => (request === "DELETE /people/zoe" ? proxys() : send()));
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
		assert.deepEqual(sent, ["DELETE /people/zoe"], "asked once, and answered 404");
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
		assert.deepEqual(await reaches(ZOE), ["family/shopping"], "she starts afresh: none of her old apps");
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
		assert.doesNotMatch(JSON.stringify(await docs()), /zoe/);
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
		assert.doesNotMatch(JSON.stringify(await docs()), /zoe/, "no token of hers is kept");
		await assert.rejects(accounts.secret(account, "family"), /./, "and none is minted for the login that went");
		assert.doesNotMatch(JSON.stringify(await docs()), /"zoe"/);
	} finally {
		await harness.close(context);
	}
});

test("a list read from Cliquet before it deleted the leaver's account, and back after, keeps nothing of theirs", async () => {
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
		assert.doesNotMatch(JSON.stringify(await docs()), /zoe/, "the list read for her is dropped");

		// The same for the family's list, read while Léo's account is deleted: his shared app is not listed again.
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
			["family/shopping"],
			"read again after the read under way",
		);
		assert.doesNotMatch(JSON.stringify(await docs()), /leo/);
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
			const signIns = await tx.doc(SignInsDoc);
			signIns.cliquet = { ...signIns.cliquet, zoe: {} };
		}, context);
		setDown(false);
		await accounts.retell();
		assert.equal(await cliquet.getPerson("zoe"), undefined, "the deletion the administrator asked for goes through");
		assert.doesNotMatch(JSON.stringify(await docs()), /zoe/, "and no entry is left on a login that is gone");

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
	const { harness, accounts, sent, cliquet, remove, docs } = family;
	try {
		await withZoe(family);
		// The family's apps as an instance with no Cliquet has them: no service, no accounts.
		const off = familyApps({ harness, context, service: () => undefined, now: Date.now, ...UNREACHED });
		sent.length = 0;
		await remove(ZOE, off);
		assert.deepEqual(sent, [], "nothing is sent");
		const waiting = await docs();
		assert.deepEqual(waiting.people?.deleting, { zoe: { address: ZOE, email: ZOE, made: true } });
		assert.doesNotMatch(JSON.stringify({ ...waiting, people: waiting.people?.people }), /zoe/);

		await accounts.retell();
		assert.equal(await cliquet.getPerson("zoe"), undefined);
		assert.doesNotMatch(JSON.stringify(await docs()), /zoe/);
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
