// The accounts the app keeps in the deployment's own Cliquet (`cliquet-accounts.ts`): the family's and each person's,
// made at the first need with a login from the address, kept, in the family's group; their tokens of each scope minted
// once however many ask, kept sealed in `connectors.credentials`, and minted again only when Cliquet refuses one; who
// may build; and an account deleted in Cliquet by hand. The faux Cliquet (`dev-apps.ts`) stands in for the network.
import "./instance.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { buildModels } from "../src/agent/build-models.ts";
import { DEV_CLIQUET_URL, devCliquet, fauxCliquet } from "../src/agent/dev-apps.ts";
import { cliquetEmbed } from "../src/extensions/cliquet-apps/cliquet.ts";
import { cliquetAccounts } from "../src/extensions/cliquet-apps/cliquet-accounts.ts";
import { emailLogin, FAMILY_ACCOUNT, FAMILY_GROUP } from "../src/extensions/cliquet-apps/cliquet-login.ts";
import { CliquetPeople, moveCliquetPerson } from "../src/extensions/cliquet-apps/cliquet-people.ts";
import { tokenPurpose } from "../src/extensions/cliquet-apps/cliquet-tokens.ts";
import { CliquetTokens } from "../src/extensions/cliquet-apps/tokens-kept.ts";
import { bearerConnection } from "../src/shared/mcp-auth.ts";
import { SEAL_KEY_BYTES, sealer } from "../src/shared/seal.ts";

/**
 * A faux Cliquet, the accounts over it in a fresh Harness, the number of tokens minted so far, the path of each PUT the
 * accounts sent, answered or not, a switch that makes Cliquet unreachable to them, as when it is down, and one that
 * loses an answer.
 */
async function setUp(sealed = true) {
	const faux = fauxCliquet({ seeded: true });
	let mints = 0;
	const puts: string[] = [];
	let down = false;
	let held: { match: RegExp; reached: () => void; until: Promise<void> } | undefined;
	let lost: RegExp | undefined;
	const counting: typeof fetch = async (input, init) => {
		if (init?.method === "PUT") {
			puts.push(new URL(String(input)).pathname);
		}
		if (down) {
			throw new TypeError("fetch failed");
		}
		if (init?.method === "PUT" && held?.match.test(String(input))) {
			const { reached, until } = held;
			held = undefined;
			reached();
			await until;
		}
		if (init?.method === "POST" && String(input).endsWith("/tokens")) {
			mints += 1;
		}
		const answer = await faux.fetch(input, init);
		if (init?.method === "PUT" && lost?.test(String(input))) {
			lost = undefined;
			throw new TypeError("terminated");
		}
		return answer;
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
	return {
		faux,
		harness,
		seal,
		open,
		mints: () => mints,
		puts,
		setDown: (on: boolean) => {
			down = on;
		},
		/** Lose the answer of the next PUT whose address matches `match`, once Cliquet did what it asks. */
		lose: (match: RegExp) => {
			lost = match;
		},
		/** Hold the next PUT whose address matches `match`, once it is `reached`, until it is released. */
		hold: (match: RegExp) => {
			let release = () => {};
			let reached = () => {};
			const reaching = new Promise<void>((resolve) => {
				reached = resolve;
			});
			held = {
				match,
				reached: () => reached(),
				until: new Promise((resolve) => {
					release = resolve;
				}),
			};
			return { reached: reaching, release: () => release() };
		},
	};
}

test("the family's account is made at the first need, its token minted once however many ask, and kept sealed for that account alone", async () => {
	const { harness, seal, open, mints } = await setUp();
	try {
		const accounts = open();
		const secrets = await Promise.all([1, 2, 3].map(() => accounts.secret(FAMILY_ACCOUNT, "own")));
		assert.equal(new Set(secrets).size, 1, "every asker gets the same token");
		assert.equal(mints(), 1, "minted once: a second mint would revoke the first");
		const kept = (await harness.snapshot(CliquetTokens, context))?.logins.family?.own;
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
		assert.equal((await harness.snapshot(CliquetTokens, context))?.logins, undefined, "nothing stored");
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

/** Person `login`'s tokens in faux Cliquet `faux`, newest first: each one's name and group. */
async function tokensOf(faux: ReturnType<typeof fauxCliquet>, login: string) {
	const response = await faux.fetch(`${DEV_CLIQUET_URL}/embed/people/${login}/tokens`, {
		headers: { Authorization: `Bearer ${faux.embedToken}` },
	});
	const { tokens } = (await response.json()) as { tokens: { name: string; group: string | null }[] };
	return tokens.map(({ name, group }) => ({ name, group }));
}

test("a login reads an address's local part as Cliquet does, and is none of Cliquet's own names", () => {
	assert.equal(emailLogin("Sam.Smith+tea@example.com"), "sam-smith");
	assert.equal(emailLogin("søren.ørsted@example.com"), "soren-orsted");
	assert.equal(emailLogin("Zoé@example.com"), "zoe");
	assert.equal(emailLogin("me@localhost"), undefined, "a name of Cliquet's own reads as none");
	assert.equal(emailLogin("+@example.com"), undefined);
	assert.equal(emailLogin(`${"a".repeat(60)}@example.com`)?.length, 35, "with room for a key");
});

test("each person's account is made at their first need with a login from their address, kept, and in the family's group", async () => {
	const { faux, harness, open } = await setUp();
	try {
		const accounts = open();
		// Two people whose addresses read as the same login, at once: one gets it, the other the same with a key.
		const [first, second] = await Promise.all([
			accounts.loginOf("ana@example.com"),
			accounts.loginOf("ana@example.org"),
		]);
		assert.deepEqual([first, second].sort().at(0), "ana");
		assert.match([first, second].sort().at(1) ?? "", /^ana-[a-z2-9]{3}$/);
		// A dev address Cliquet would refuse goes on a reserved domain; a login of the family's is never a person's.
		const dev = await accounts.accountOf("family@localhost");
		assert.equal(dev.email, "family@localhost.invalid");
		assert.match(dev.login, /^family-[a-z2-9]{3}$/);
		assert.equal(await accounts.loginOf("family@localhost"), dev.login, "asked again, the same");

		await accounts.secret(dev, "own");
		const group = await cliquetEmbed({ url: DEV_CLIQUET_URL, token: faux.embedToken, fetch: faux.fetch }).getGroup(
			FAMILY_GROUP,
		);
		assert.deepEqual(
			group?.members.map((member) => member.login),
			["family", dev.login],
			"the family's account first, then each person as their token is minted",
		);

		// The login is kept, never worked out again: after a restart that forgot everything, the same one is made again.
		faux.reset();
		const kept = (await harness.snapshot(CliquetPeople, context))?.people["family@localhost"]?.account?.login;
		assert.equal(kept, dev.login);
		assert.equal(await open().loginOf("family@localhost"), dev.login);
	} finally {
		await harness.close(context);
	}
});

test("a login is kept before Cliquet is asked for it, so an account whose answer was lost is the same at the next need", async () => {
	const { faux, harness, open, lose } = await setUp();
	try {
		const embed = cliquetEmbed({ url: DEV_CLIQUET_URL, token: faux.embedToken, fetch: faux.fetch });
		// `ana` is someone else's, so hers has a key, which no one could work out again.
		await embed.putPerson("ana", { email: "ana@elsewhere.example", rights: [] });
		lose(/people\/ana-/);
		await assert.rejects(open().accountOf("ana@example.com"));
		const kept = (await harness.snapshot(CliquetPeople, context))?.people["ana@example.com"]?.account;
		assert.match(kept?.login ?? "", /^ana-[a-z2-9]{3}$/);
		assert.equal(kept?.made, undefined, "not made, as far as Mamilou knows");
		assert.equal((await open().accountOf("ana@example.com")).login, kept?.login);
	} finally {
		await harness.close(context);
	}
});

test("a person whose address Cliquet has under another login, as after a restore from an older backup, gets that account back, and one it cannot find is refused at once", async () => {
	const { faux, harness, open, puts } = await setUp();
	try {
		const embed = cliquetEmbed({ url: DEV_CLIQUET_URL, token: faux.embedToken, fetch: faux.fetch });
		// `ana` is someone else's in Cliquet, so Ana's account was made under a login with a key, then got a token.
		await embed.putPerson("ana", { email: "ana@elsewhere.example", rights: [] });
		const first = await open().accountOf("ana@example.com");
		assert.match(first.login, /^ana-[a-z0-9]{3}$/);
		await open().secret(first, "own");
		// Mamilou's data restored from before her account was made: Cliquet still has it.
		await harness.commit(async (tx) => {
			delete (await tx.doc(CliquetPeople)).people["ana@example.com"];
		}, context);
		const tried = puts.length;
		const again = await open().accountOf("ana@example.com");
		assert.equal(again.login, first.login, "her account, found again in the family's group");
		assert.ok(puts.length - tried <= 3, "`ana`, perhaps one key, then hers");
		assert.equal((await harness.snapshot(CliquetPeople, context))?.people["ana@example.com"]?.account?.made, true);
		assert.deepEqual((await embed.getPerson(first.login))?.rights, ["build"]);

		// An address an account outside the family's group has: refused at once, no other login tried, nor named.
		await embed.putPerson("bobby", { email: "bob@example.com", rights: [] });
		const before = puts.length;
		await assert.rejects(open().accountOf("bob@example.com"), (error: Error) => {
			assert.match(error.message, /another account in Cliquet has a person's address/);
			assert.doesNotMatch(error.message, /bob/);
			return true;
		});
		assert.equal(puts.length - before, 1, "one login tried");
		await assert.rejects(open().accountOf("bob@example.com"));
		assert.equal(puts.length - before, 2, "and the same one at the next need");
	} finally {
		await harness.close(context);
	}
});

test("an address whose account another address keeps, as the owner's old one after their address changed, never gets that account", async () => {
	const { faux, harness, open } = await setUp();
	try {
		const embed = cliquetEmbed({ url: DEV_CLIQUET_URL, token: faux.embedToken, fetch: faux.fetch });
		const accounts = open();
		const account = await accounts.accountOf("ana@example.com");
		await accounts.secret(account, "own");
		// Her address changed, as OWNER_EMAIL's does: her account, and its address in Cliquet, are the new one's.
		await harness.commit((tx) => moveCliquetPerson(tx, "ana@example.com", "ana@new.example"), context);
		await assert.rejects(open().accountOf("ana@example.com"), /none Mamilou may give them/);
		const people = (await harness.snapshot(CliquetPeople, context))?.people ?? {};
		assert.notEqual(people["ana@example.com"]?.account?.login, account.login, "not hers to share");
		assert.equal(people["ana@example.com"]?.account?.made, undefined);
		assert.equal(await open().loginOf("ana@new.example"), account.login);
		assert.equal((await embed.getPerson(account.login))?.email, "ana@example.com");
	} finally {
		await harness.close(context);
	}
});

test("an account follows its person's new address though settings are kept for that address already, which stay as set", async () => {
	for (const choose of [
		(accounts: ReturnType<typeof cliquetAccounts>) => accounts.setSharesMade("ana@new.example", true),
		async (accounts: ReturnType<typeof cliquetAccounts>) => {
			await accounts.setMayBuild("ana@new.example", false);
			await accounts.setMayBuild("ana@new.example", true);
		},
	]) {
		const { harness, open } = await setUp();
		try {
			const accounts = open();
			const login = await accounts.loginOf("ana@example.com");
			await accounts.setSharesMade("ana@example.com", true);
			await choose(accounts);
			await harness.commit((tx) => moveCliquetPerson(tx, "ana@example.com", "ana@new.example"), context);
			assert.deepEqual(await accounts.logins(), { [login]: "ana@new.example" });
			assert.equal(await accounts.loginOf("ana@new.example"), login, "the same account, never a new one");
			assert.equal(await accounts.mayBuild("ana@new.example"), true);
			assert.equal(await accounts.sharesMade("ana@new.example"), true);
		} finally {
			await harness.close(context);
		}
	}
	// One who has an account under the new address already keeps it.
	const { harness, open } = await setUp();
	try {
		const accounts = open();
		const [before, after] = [await accounts.loginOf("ana@example.com"), await accounts.loginOf("ana@new.example")];
		await harness.commit((tx) => moveCliquetPerson(tx, "ana@example.com", "ana@new.example"), context);
		assert.deepEqual(await accounts.logins(), { [before]: "ana@example.com", [after]: "ana@new.example" });
	} finally {
		await harness.close(context);
	}
});

test("a person whose account was deleted in Cliquet gets another at the call it refuses, with what was chosen for them", async () => {
	const { faux, harness, open, mints } = await setUp();
	try {
		const embed = cliquetEmbed({ url: DEV_CLIQUET_URL, token: faux.embedToken, fetch: faux.fetch });
		const accounts = open();
		await accounts.setMayBuild("ana@example.com", false);
		await accounts.setSharesMade("ana@example.com", true);
		const connection = accounts.connection({ person: "ana@example.com", scope: "own" });
		const reach = devCliquet(faux).connect;
		assert.ok(reach);
		const opened = await bearerConnection(connection, (headers) => reach(connection.url, headers))();
		assert.equal(await accounts.loginOf("ana@example.com"), "ana");

		// By hand, as `cliquet-server delete-account` does.
		await embed.deletePerson("ana");
		const listed = await opened.callTool("list_apps", {});
		assert.notEqual(listed.isError, true, "the call refused is asked again, as her new account");
		await opened.close();
		const { account, ...chosen } =
			(await harness.snapshot(CliquetPeople, context))?.people["ana@example.com"] ?? assert.fail("nothing kept of her");
		const login = account?.login ?? "";
		assert.match(login, /^ana-[a-z2-9]{3}$/, "Cliquet keeps a deleted login for ever");
		assert.deepEqual(chosen, { build: false, sharesMade: true });
		assert.deepEqual((await embed.getPerson(login))?.rights, [], "told with the account");
		assert.deepEqual(
			(await embed.getGroup(FAMILY_GROUP))?.members.map((member) => member.login),
			["family", login],
		);
		assert.deepEqual(
			Object.keys((await harness.snapshot(CliquetTokens, context))?.logins ?? {}),
			[login],
			"the tokens of the one deleted are forgotten",
		);

		// The next start keeps to the new one, and mints nothing.
		const minted = mints();
		const next = open();
		assert.equal(await next.loginOf("ana@example.com"), login);
		assert.equal(await next.connection({ person: "ana@example.com", scope: "own" }).token(), await connection.token());
		assert.equal(mints(), minted);
	} finally {
		await harness.close(context);
	}
});

test("an account deleted in Cliquet is let go at whatever Mamilou tells it next, and another made at its person's next need", async () => {
	const { faux, harness, open, setDown } = await setUp();
	try {
		const embed = cliquetEmbed({ url: DEV_CLIQUET_URL, token: faux.embedToken, fetch: faux.fetch });
		const accounts = open();
		const kept = async (email: string) => (await harness.snapshot(CliquetPeople, context))?.people[email];
		const names = ["ana", "bob", "carl", "dora"];
		for (const name of names) {
			assert.equal(await accounts.loginOf(`${name}@example.com`), name);
		}
		// Whether Dora may build changed while Cliquet was down, so it is still to be told.
		setDown(true);
		await assert.rejects(accounts.setMayBuild("dora@example.com", false));
		await assert.rejects(accounts.setMayBuild("carl@example.com", false));
		setDown(false);
		for (const name of names) {
			await embed.deletePerson(name);
		}

		// A first token of hers.
		assert.ok(await accounts.connection({ person: "ana@example.com", scope: "family" }).token());
		assert.match((await kept("ana@example.com"))?.account?.login ?? "", /^ana-[a-z2-9]{3}$/);
		// The owner's switch, kept for the next one.
		await accounts.setMayBuild("bob@example.com", false);
		assert.deepEqual(await kept("bob@example.com"), { build: false, untold: true });
		assert.deepEqual((await accounts.accountOf("bob@example.com")).rights, []);
		assert.equal((await kept("bob@example.com"))?.untold, undefined, "told with the account");
		// The need of someone whose rights were still to be told.
		assert.match(await accounts.loginOf("carl@example.com"), /^carl-[a-z2-9]{3}$/);
		// The start-up's and each night's round, which makes nobody an account.
		await accounts.retell();
		assert.equal((await kept("dora@example.com"))?.account, undefined);
		assert.match(await accounts.loginOf("dora@example.com"), /^dora-[a-z2-9]{3}$/);
	} finally {
		await harness.close(context);
	}
});

test("a person's token for everywhere and their token limited to the family's group never revoke each other", async () => {
	const { faux, harness, open, mints } = await setUp();
	try {
		const accounts = open();
		const account = await accounts.accountOf("leo@example.com");
		const own = await accounts.secret(account, "own");
		const family = await accounts.secret(account, "family");
		assert.notEqual(own, family);
		assert.equal(mints(), 2);
		assert.deepEqual(await tokensOf(faux, account.login), [
			{ name: "embed: Mamilou, family", group: FAMILY_GROUP },
			{ name: "embed: Mamilou", group: null },
		]);
		assert.equal(await accounts.secret(account, "own"), own, "both kept");
	} finally {
		await harness.close(context);
	}
});

test("who may build is kept for each person and set again on their account, a token minted again included", async () => {
	const { faux, harness, open } = await setUp();
	try {
		const accounts = open();
		const embed = cliquetEmbed({ url: DEV_CLIQUET_URL, token: faux.embedToken, fetch: faux.fetch });
		assert.equal(await accounts.mayBuild("leo@example.com"), true, "everyone builds by default");
		const login = await accounts.loginOf("leo@example.com");
		assert.deepEqual((await embed.getPerson(login))?.rights, ["build"]);

		await accounts.setMayBuild("leo@example.com", false);
		assert.equal(await accounts.mayBuild("leo@example.com"), false);
		assert.deepEqual((await embed.getPerson(login))?.rights, [], "set again in Cliquet at once");
		// A token minted again makes the account again: with the rights kept, never build by default.
		const account = await accounts.accountOf("leo@example.com");
		const own = await accounts.secret(account, "own");
		await accounts.refused(account, "own", own);
		assert.deepEqual((await embed.getPerson(login))?.rights, []);

		// Set before the account is made, it is made with it.
		await accounts.setMayBuild("mia@example.com", false);
		assert.deepEqual((await embed.getPerson(await accounts.loginOf("mia@example.com")))?.rights, []);
		await accounts.setMayBuild("mia@example.com", true);
		assert.equal(await accounts.mayBuild("mia@example.com"), true);
		assert.equal(await accounts.sharesMade("mia@example.com"), false, "nothing is shared from the start by default");
		await accounts.setSharesMade("mia@example.com", true);
		assert.equal(await accounts.sharesMade("mia@example.com"), true);
	} finally {
		await harness.close(context);
	}
});

test("who may build, changed while Cliquet cannot be reached, is kept, marked untold, and told at the next reach", async () => {
	const { faux, harness, open, puts, setDown } = await setUp();
	try {
		const embed = cliquetEmbed({ url: DEV_CLIQUET_URL, token: faux.embedToken, fetch: faux.fetch });
		const untold = async (email: string) =>
			(await harness.snapshot(CliquetPeople, context))?.people[email]?.untold === true;
		let accounts = open();
		const login = await accounts.loginOf("leo@example.com");
		const path = new URL(`${DEV_CLIQUET_URL}/embed/people/${login}`).pathname;
		const rights = async () => (await embed.getPerson(login))?.rights;
		await accounts.setMayBuild("leo@example.com", false);
		assert.deepEqual(await rights(), []);
		assert.equal(await untold("leo@example.com"), false, "told at once while Cliquet answers");

		// Turned back on while Cliquet is down: kept, the page told so, and Cliquet still refuses.
		setDown(true);
		await assert.rejects(accounts.setMayBuild("leo@example.com", true), /fetch failed/);
		assert.equal(await accounts.mayBuild("leo@example.com"), true, "the choice is kept");
		assert.equal(await untold("leo@example.com"), true);
		const account = await accounts.accountOf("leo@example.com");
		assert.deepEqual(account.login, login, "a call as them, still down, goes on");
		const sent = puts.length;
		await assert.rejects(accounts.connection({ person: "leo@example.com", scope: "own" }).token(), /fetch failed/);
		assert.equal(puts.length - sent, 2, "told before the call, and at its token's mint: each may wait for an answer");
		assert.deepEqual(await rights(), []);

		// Cliquet back, after a restart: the next call as them tells it first, once.
		setDown(false);
		accounts = open();
		const before = puts.filter((one) => one === path).length;
		await Promise.all([accounts.accountOf("leo@example.com"), accounts.loginOf("leo@example.com")]);
		assert.deepEqual(await rights(), ["build"]);
		assert.equal(await untold("leo@example.com"), false);
		await accounts.accountOf("leo@example.com");
		assert.equal(puts.filter((one) => one === path).length - before, 1, "told once, then not again");

		// Turned off while Cliquet is down, then the round at start-up or at night tells it.
		setDown(true);
		await assert.rejects(accounts.setMayBuild("leo@example.com", false));
		await accounts.retell();
		assert.equal(await untold("leo@example.com"), true, "a round while Cliquet is down never throws");
		setDown(false);
		assert.deepEqual(await rights(), ["build"]);
		await open().retell();
		assert.deepEqual(await rights(), []);
		assert.equal(await untold("leo@example.com"), false);
		assert.equal(await accounts.mayBuild("leo@example.com"), false);
	} finally {
		await harness.close(context);
	}
});

test("who may build, changed while a refused token is minted again, ends in Cliquet as last kept, either way", async () => {
	const { faux, harness, open, hold } = await setUp();
	try {
		const embed = cliquetEmbed({ url: DEV_CLIQUET_URL, token: faux.embedToken, fetch: faux.fetch });
		const accounts = open();
		const email = "ana@example.com";
		await accounts.setMayBuild(email, false);
		/** Her token refused, with the account as read before, while the owner lets her build (`allowed`) or not. */
		const changedWhileMinting = async (allowed: boolean) => {
			const account = await accounts.accountOf(email);
			const refusedToken = await accounts.secret(account, "own");
			const put = hold(new RegExp(`/embed/people/${account.login}$`));
			const minting = accounts.refused(account, "own", refusedToken);
			await put.reached;
			const setting = accounts.setMayBuild(email, allowed);
			// Its own PUT goes first when it is not behind the mint's.
			await Promise.race([setting, new Promise((resolve) => setTimeout(resolve, 100))]);
			put.release();
			await Promise.all([minting, setting]);
			assert.notEqual(await accounts.secret(account, "own"), refusedToken, "minted again");
			return (await embed.getPerson(account.login))?.rights;
		};
		assert.deepEqual(await changedWhileMinting(true), ["build"], "a person let build again is not refused for good");
		assert.deepEqual(await changedWhileMinting(false), [], "nor does a barred person build");
		assert.equal((await harness.snapshot(CliquetPeople, context))?.people[email]?.untold, undefined, "told");
	} finally {
		await harness.close(context);
	}
});

test("who may build, changed while a person's account is made or told, ends in Cliquet as last kept", async () => {
	const { faux, harness, open, hold } = await setUp();
	try {
		const embed = cliquetEmbed({ url: DEV_CLIQUET_URL, token: faux.embedToken, fetch: faux.fetch });
		const accounts = open();
		const untold = async () =>
			(await harness.snapshot(CliquetPeople, context))?.people["mia@example.com"]?.untold === true;
		// Turned off while the account is made with the rights read before: marked, and told at the next reach.
		const put = hold(/\/embed\/people\/mia$/);
		const made = accounts.accountOf("mia@example.com");
		await put.reached;
		await accounts.setMayBuild("mia@example.com", false);
		put.release();
		const { login } = await made;
		const rights = async () => (await embed.getPerson(login))?.rights;
		assert.deepEqual(await rights(), ["build"], "made with the rights read before");
		assert.equal(await untold(), true);
		await accounts.accountOf("mia@example.com");
		assert.deepEqual(await rights(), []);
		assert.equal(await untold(), false);
		// Then back and forth at once, with a call as them: Cliquet ends with the last choice.
		await Promise.all([
			accounts.setMayBuild("mia@example.com", true),
			accounts.setMayBuild("mia@example.com", false),
			accounts.accountOf("mia@example.com"),
		]);
		await accounts.accountOf("mia@example.com");
		assert.equal(await accounts.mayBuild("mia@example.com"), false);
		assert.deepEqual(await rights(), []);
		assert.equal(await untold(), false, "told");
	} finally {
		await harness.close(context);
	}
});
