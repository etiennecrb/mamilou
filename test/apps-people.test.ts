// Whose account each call of the family's apps acts as, at the agent's level, with the faux Cliquet (`dev-apps.ts`) as
// the deployment's own: each person makes and uses their own apps in a private conversation, a shared conversation
// uses the family's apps as whoever started the turn and builds as the family's account, a screen acts as whoever
// taps it, a person shares their own app with the family, the owner turns building off for someone, and a restart
// of Cliquet that forgot everything is recovered from.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-apps-people-"));
delete process.env.MODELS;
delete process.env.CLIQUET_URL;
for (const name of ["SIGN_IN", "ACCESS_TEAM", "ACCESS_AUD", "IDENTITY_HEADER", "TRUSTED_PROXIES", "FAMILY"]) {
	delete process.env[name];
}
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { devCliquet, fauxApps } = await import("../src/agent/dev-apps.ts");
const { cliquetEmbed } = await import("../src/agent/cliquet.ts");
const { FAMILY_GROUP } = await import("../src/agent/cliquet-accounts.ts");
const { AppsError } = await import("../src/agent/apps.ts");

const OWNER = "me@localhost";
/** Made-up people of the family, besides the owner. */
const ZOE = "zoe@localhost";
const LEO = "leo@localhost";

type Agent = Awaited<ReturnType<typeof openAgent>>;
type Me = ReturnType<Agent["as"]>;

/** The agent with the faux Cliquet as the deployment's own, as the development server opens it. */
const openApps = () => openAgent(undefined, undefined, undefined, devCliquet());

/** Person `email`'s login in Cliquet, their account made now if it was not. */
async function loginOf(agent: Agent, email: string): Promise<string> {
	const me = agent.as(email);
	await me.apps.reached();
	const login = Object.entries(await me.apps.logins()).find(([, address]) => address === email)?.[0];
	assert.ok(login, `${email} has a login`);
	return login;
}

/** Start a conversation of `me`'s with `text`, and wait for its answer: its id. */
async function chat(me: Me, text: string, key: string) {
	const id = await me.start({ text, files: [] }, key, "en");
	await (await me.get(id))?.waitForIdle(context);
	return id;
}

/** Send `text` in conversation `id`, which `me` reads, and wait for its answer. */
async function say(me: Me, id: Awaited<ReturnType<typeof chat>>, text: string, key: string) {
	const conversation = await me.get(id);
	assert.ok(conversation);
	await me.send(conversation, { text, files: [] }, key, "en");
	await conversation.waitForIdle(context);
}

/** Who made each change of app `app`, newest first: the login, and the token's name. */
const whoChanged = (app: string) => fauxApps.history(app).map((change) => [change.login, change.agent]);

/** Wait until `check` holds, at most 10 s. */
async function until(check: () => Promise<boolean> | boolean, what: string) {
	const deadline = Date.now() + 10_000;
	while (!(await check())) {
		assert.ok(Date.now() < deadline, `${what} within 10 s`);
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

/** The family's group as the faux Cliquet has it. */
const familyGroup = () =>
	cliquetEmbed({ url: devCliquet().url, token: fauxApps.embedToken, fetch: fauxApps.fetch }).getGroup(FAMILY_GROUP);

test("two people each make an app in a private conversation, as themselves, and neither reaches the other's", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const zoe = agent.as(ZOE);
		const leo = agent.as(LEO);
		await chat(zoe, "build the diary app", "zoe-diary");
		await chat(leo, "build the garden app", "leo-garden");
		const [zoeLogin, leoLogin] = [await loginOf(agent, ZOE), await loginOf(agent, LEO)];
		assert.deepEqual(whoChanged(`${zoeLogin}/diary`), [[zoeLogin, "embed: Mamilou"]], "hers, published as her");
		assert.deepEqual(whoChanged(`${leoLogin}/garden`), [[leoLogin, "embed: Mamilou"]]);

		const zoeReaches = await zoe.apps.reached();
		assert.deepEqual(
			zoeReaches.own.map((row) => row.app),
			[`${zoeLogin}/diary`],
		);
		assert.deepEqual(zoeReaches.own[0]?.groups, [], "private until she shares it");
		assert.deepEqual(
			zoeReaches.family.map((row) => [row.app, row.owner]),
			[["family/shopping", "family"]],
			"and the family's",
		);
		const leoReaches = await leo.apps.reached();
		assert.ok(
			[...leoReaches.own, ...leoReaches.family, ...leoReaches.others].every((row) => row.app !== `${zoeLogin}/diary`),
			"he never reaches hers",
		);
		// Asked for it, his assistant finds none.
		await chat(leo, "add a page to the diary app", "leo-diary");
		assert.equal(fauxApps.history(`${zoeLogin}/diary`).length, 1, "nothing changed in hers");
		const kept = await agent.as(OWNER).apps.list();
		assert.ok(
			kept?.data.apps.every((row) => row.app !== `${zoeLogin}/diary` && row.app !== `${leoLogin}/garden`),
			"neither is the family's",
		);
	} finally {
		await agent.close();
	}
});

test("a shared conversation uses the family's apps as whoever started the turn, and reaches no private app", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const me = agent.as(OWNER);
		const zoe = agent.as(ZOE);
		await chat(zoe, "build the diary app", "shared-zoe-diary");
		const shared = await chat(me, "hello", "shared-hello");
		await me.share(shared, true);

		await say(zoe, shared, "add pears to the shopping app", "shared-pears");
		const zoeLogin = await loginOf(agent, ZOE);
		assert.deepEqual(whoChanged("family/shopping")[0], [zoeLogin, "embed: Mamilou, family"], "named in the history");

		// Her own app is not the family's: the shared conversation's token does not reach it, hers included.
		const before = whoChanged(`${zoeLogin}/diary`).length;
		await say(zoe, shared, "add a page to the diary app", "shared-diary");
		assert.equal(whoChanged(`${zoeLogin}/diary`).length, before, "nothing changed in it");
		assert.deepEqual(
			fauxApps.callers.findLast((call) => call.tool === "execute"),
			{ tool: "execute", login: zoeLogin, token: "embed: Mamilou, family" },
			"the call was made with the token limited to the family's group",
		);
	} finally {
		await agent.close();
	}
});

test("an app built in a shared conversation is the family's, in the family's group, and anyone changes it there", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const me = agent.as(OWNER);
		const zoe = agent.as(ZOE);
		const leo = agent.as(LEO);
		const shared = await chat(me, "hello", "family-build-hello");
		await me.share(shared, true);
		await say(zoe, shared, "build the groceries app", "family-build");
		assert.deepEqual(whoChanged("family/groceries"), [["family", "embed: Mamilou"]], "the family's account built it");
		await me.apps.list();
		assert.ok(
			(await familyGroup())?.apps.some((app) => app.app === "family/groceries"),
			"and it is shared with the family's group",
		);

		// Leo uses it as himself, then changes it, as the family's account, once a person allowed the new version.
		await say(leo, shared, "add milk to the groceries app", "family-use");
		assert.deepEqual(whoChanged("family/groceries")[0], [await loginOf(agent, LEO), "embed: Mamilou, family"]);
		const conversation = await leo.get(shared);
		assert.ok(conversation);
		await leo.send(conversation, { text: "build the groceries app", files: [] }, "family-change", "en");
		let card: string | undefined;
		for (let tries = 0; card === undefined && tries < 400; tries += 1) {
			await new Promise((resolve) => setTimeout(resolve, 25));
			const call = (await conversation.entries({}, 50, undefined, context)).items
				.flatMap((entry) => entry.model ?? [])
				.flatMap((message) => (message.role === "assistant" ? message.content : []))
				.find((part) => part.type === "toolCall" && part.name === "mcp__family_apps__build_app");
			card = call?.type === "toolCall" ? call.id : undefined;
			if (card !== undefined && (await leo.list("en")).find((chat) => chat.id === shared)?.waiting !== true) {
				card = undefined;
			}
		}
		assert.ok(card, "a new version of an app that holds data asks first");
		assert.equal(await leo.approve(conversation, card, "mcp__family_apps__build_app", "once", "en"), "sent");
		await conversation.waitForIdle(context);
		// Allowed once, the next call publishes: the development model makes it when asked again.
		await say(leo, shared, "build the groceries app", "family-change-again");
		await until(() => whoChanged("family/groceries").length === 3, "the new version");
		assert.deepEqual(whoChanged("family/groceries")[0], ["family", "embed: Mamilou"], "a new version, the family's");
	} finally {
		await agent.close();
	}
});

test("a screen acts as whoever taps it: limited to the family's group in a shared conversation, as them on the Apps page", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const me = agent.as(OWNER);
		const leo = agent.as(LEO);
		const zoe = agent.as(ZOE);
		const shared = await chat(me, "show the shopping app", "screen-show");
		await me.share(shared, true);
		const conversation = await leo.get(shared);
		assert.ok(conversation);
		const call = (await conversation.entries({}, 50, undefined, context)).items
			.flatMap((entry) => entry.model ?? [])
			.flatMap((message) => (message.role === "assistant" ? message.content : []))
			.find((part) => part.type === "toolCall" && part.name === "mcp__family_apps__show_app");
		assert.ok(call?.type === "toolCall");
		const screen = await leo.apps.shown(shared, call.id);
		assert.equal(screen?.shared, true, "the conversation says it is shared, never the page");
		assert.ok(screen);
		const tick = { app: "family/shopping", kind: "action", name: "tick_item", arguments: { item: "bread" } };
		await leo.apps.click(screen, "screen_call", tick);
		assert.deepEqual(whoChanged("family/shopping")[0], [await loginOf(agent, LEO), "embed: Mamilou, family"]);

		await zoe.apps.click({ app: "family/shopping" }, "screen_call", tick);
		const zoeLogin = await loginOf(agent, ZOE);
		assert.deepEqual(whoChanged("family/shopping")[0], [zoeLogin, "embed: Mamilou"]);

		// A tap on her private app's screen, from his page, reaches nothing of hers.
		await chat(zoe, "build the diary app", "screen-diary");
		const diary = `${zoeLogin}/diary`;
		const result = await leo.apps
			.click({ app: diary }, "screen_call", { app: diary, kind: "action", name: "tick_item", arguments: { item: "x" } })
			.catch((error: unknown) => error);
		assert.ok(result instanceof Error || (result as { isError?: boolean }).isError === true, "refused");
		assert.equal(whoChanged(diary).length, 1, "nothing changed in hers");
	} finally {
		await agent.close();
	}
});

test("a person shares their own app with the family and takes it back, and only theirs", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const zoe = agent.as(ZOE);
		const leo = agent.as(LEO);
		await chat(zoe, "build the diary app", "share-diary");
		const diary = `${await loginOf(agent, ZOE)}/diary`;
		await assert.rejects(leo.apps.share(diary), (error) => error instanceof AppsError && error.reason === "notOwn");
		await assert.rejects(leo.apps.share("family/shopping"), AppsError, "nor the family's");

		await zoe.apps.share(diary);
		assert.deepEqual((await zoe.apps.reached()).own[0]?.groups, [FAMILY_GROUP]);
		const his = await leo.apps.reached();
		assert.deepEqual(
			his.family.map((row) => [row.app, row.owner]).sort(),
			[
				[diary, diary.split("/")[0]],
				["family/shopping", "family"],
			].sort(),
			"he reaches it as one of the family's, made by her",
		);
		assert.ok(
			(await agent.as(OWNER).apps.kept()).apps.some((row) => row.app === diary),
			"in the family's list",
		);

		await zoe.apps.unshare(diary);
		assert.ok((await leo.apps.reached()).family.every((row) => row.app !== diary));

		// Shared from the start, as she asked: the next app the assistant makes for her is the family's to use at once.
		await zoe.apps.setSharesMade(true);
		await chat(zoe, "build the recipes app", "share-recipes");
		const recipes = `${await loginOf(agent, ZOE)}/recipes`;
		assert.ok((await leo.apps.reached()).family.some((row) => row.app === recipes));
	} finally {
		await agent.close();
	}
});

test("a person the owner turned building off for is never offered the builder, nor builds in a shared conversation", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const me = agent.as(OWNER);
		const leo = agent.as(LEO);
		const zoe = agent.as(ZOE);
		assert.equal(await leo.apps.mayBuild(), true, "everyone may by default");
		await me.usage?.setMayBuild(LEO, false);
		assert.equal(await leo.apps.mayBuild(), false);
		assert.equal(await me.usage?.mayBuild(LEO), false);

		const builds = () => fauxApps.calls.filter((call) => call.tool === "build_app").length;
		const before = builds();
		const own = await chat(leo, "build the garden app", "barred-own");
		const said = JSON.stringify((await (await leo.get(own))?.entries({}, 50, undefined, context))?.items ?? []);
		assert.match(said, /turned building apps off for the person asking/);
		assert.doesNotMatch(said, /"name":"mcp__family_apps__build_app"/, "the builder is never offered");

		// In a shared conversation where Zoe brought the builder, Leo's turn may not use it.
		const shared = await chat(me, "hello", "barred-hello");
		await me.share(shared, true);
		await say(zoe, shared, "build the chores app", "barred-zoe");
		const afterZoe = builds();
		assert.equal(afterZoe, before + 1);
		await say(leo, shared, "build the weeds app", "barred-leo");
		assert.equal(builds(), afterZoe, "his turn's call never reaches Cliquet");
		assert.deepEqual(fauxApps.history("family/weeds"), []);
		assert.notEqual((await leo.list("en")).find((chat) => chat.id === shared)?.waiting, true, "nor asks anyone first");
		const answered = (await (await leo.get(shared))?.entries({}, 5, undefined, context))?.items
			.flatMap((entry) => entry.model ?? [])
			.find((message) => message.role === "toolResult");
		assert.equal(answered?.role === "toolResult" && answered.toolName, "mcp__family_apps__build_app");
		assert.match(JSON.stringify(answered), /turned building apps off for the person asking/);
	} finally {
		await agent.close();
	}
});

test("after Cliquet forgot everything, as a dev restart does, the accounts, the group and its apps come back", async () => {
	fauxApps.reset();
	let agent = await openApps();
	const zoeLogin = await loginOf(agent, ZOE);
	await chat(agent.as(ZOE), "add eggs to the shopping app", "restart-before");
	await agent.close();

	fauxApps.reset();
	agent = await openApps();
	try {
		const zoe = agent.as(ZOE);
		await zoe.apps.list();
		await chat(zoe, "add jam to the shopping app", "restart-after");
		assert.deepEqual(whoChanged("family/shopping"), [[zoeLogin, "embed: Mamilou"]], "the same login, made again");
		const group = await familyGroup();
		assert.deepEqual(
			group?.members.map((member) => member.login),
			["family", zoeLogin],
		);
		assert.deepEqual(
			group?.apps.map((app) => [app.app, app.role]),
			[["family/shopping", "member"]],
			"the family's apps shared with it again",
		);
	} finally {
		await agent.close();
	}
});
