// Whose account each call of the family's apps acts as, at the agent's level, with the faux Cliquet (`dev-apps.ts`) as
// the deployment's own: each person makes and uses their own apps in a private conversation, a shared conversation
// uses the family's apps as whoever started the turn and builds as the family's account, a screen acts as whoever
// taps it, a person shares their own app with the family, the owner turns building off for someone, and a restart
// of Cliquet that forgot everything is recovered from.
import "./instance.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { context, openAgent } from "../src/agent/agent.ts";
import { buildModels } from "../src/agent/build-models.ts";
import { devCliquet, fauxApps } from "../src/agent/dev-apps.ts";
import { AppsDoc } from "../src/extensions/cliquet-apps/apps-model.ts";
import { AppsError } from "../src/extensions/cliquet-apps/apps-reach.ts";
import { cliquetEmbed } from "../src/extensions/cliquet-apps/cliquet.ts";
import { FAMILY_GROUP } from "../src/extensions/cliquet-apps/cliquet-login.ts";
import { viewState } from "../src/extensions/conversations/transcript.ts";
import { createApp } from "../src/server/app.tsx";
import { until } from "./until.ts";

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

/** What conversation `id`'s model was given as its system prompt, all its turns', as JSON: never the person's words. */
async function promptsOf(me: Me, id: Awaited<ReturnType<typeof chat>>): Promise<string> {
	const conversation = await me.get(id);
	assert.ok(conversation);
	const view = await viewState(conversation, context);
	const prompts = JSON.stringify(view.value.entries.filter((entry) => entry.kind === "pi.system"));
	view.dispose();
	return prompts;
}

/** Who made each change of app `app`, newest first: the login, and the token's name. */
const whoChanged = (app: string) => fauxApps.history(app).map((change) => [change.login, change.agent]);

/** The builder's tool as the model calls it. */
const BUILD = "mcp__family_apps__build_app";

/** The id of the build call conversation `id` of `me`'s waits on a card for, once it does: at most 10 s. */
async function buildCard(me: Me, id: Awaited<ReturnType<typeof chat>>): Promise<string | undefined> {
	const conversation = await me.get(id);
	assert.ok(conversation);
	for (let tries = 0; tries < 400; tries += 1) {
		await new Promise((resolve) => setTimeout(resolve, 25));
		const call = (await conversation.entries({}, 50, undefined, context)).items
			.flatMap((entry) => entry.model ?? [])
			.flatMap((message) => (message.role === "assistant" ? message.content : []))
			.find((part) => part.type === "toolCall" && part.name === BUILD);
		if (call?.type === "toolCall" && (await me.list("en")).find((chat) => chat.id === id)?.waiting === true) {
			return call.id;
		}
	}
	return undefined;
}

/** The answer the last build call of conversation `id` of `me`'s had, as JSON. */
async function buildAnswer(me: Me, id: Awaited<ReturnType<typeof chat>>): Promise<string> {
	const answered = (await (await me.get(id))?.entries({}, 5, undefined, context))?.items
		.flatMap((entry) => entry.model ?? [])
		.find((message) => message.role === "toolResult");
	assert.equal(answered?.role === "toolResult" && answered.toolName, BUILD);
	return JSON.stringify(answered);
}

/** How many calls of the builder's reached the faux Cliquet. */
const builds = () => fauxApps.calls.filter((call) => call.tool === "build_app").length;

/** The faux Cliquet as its administrator reaches it, past Mamilou. */
const cliquet = cliquetEmbed({ url: devCliquet().url, token: fauxApps.embedToken, fetch: fauxApps.fetch });

/** The family's group as the faux Cliquet has it. */
const familyGroup = () => cliquet.getGroup(FAMILY_GROUP);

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
		assert.equal(zoeReaches.own[0]?.shared, undefined, "private until she shares it");
		assert.deepEqual(
			zoeReaches.family.map((row) => [row.app, row.owner]),
			[["family/shopping", "family"]],
			"and the family's",
		);
		const leoReaches = await leo.apps.reached();
		assert.ok(
			[...leoReaches.own, ...leoReaches.family].every((row) => row.app !== `${zoeLogin}/diary`),
			"he never reaches hers",
		);
		// Asked for it, his assistant finds none.
		await chat(leo, "add a page to the diary app", "leo-diary");
		assert.equal(fauxApps.history(`${zoeLogin}/diary`).length, 1, "nothing changed in hers");
		const kept = await agent.as(OWNER).apps.list();
		assert.ok(
			kept?.view.family.every((row) => row.app !== `${zoeLogin}/diary` && row.app !== `${leoLogin}/garden`),
			"neither is the family's",
		);
	} finally {
		await agent.close();
	}
});

test("each person's prompt names their own apps, saying whether the family has them; no one else's, shared or in a routine's run, names one", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const me = agent.as(OWNER);
		const zoe = agent.as(ZOE);
		const leo = agent.as(LEO);
		const hers = await chat(zoe, "build the diary app", "prompt-zoe-diary");
		const diary = `${await loginOf(agent, ZOE)}/diary`;
		await say(zoe, hers, "hello", "prompt-zoe-again");
		assert.ok(
			(await promptsOf(zoe, hers)).includes(`- ${diary} (theirs alone): The diary list.`),
			"her next turn names it as hers alone",
		);
		assert.match(await promptsOf(zoe, hers), /- family\/shopping: The shopping list/, "and the family's");

		const his = await chat(leo, "hello", "prompt-leo");
		assert.doesNotMatch(await promptsOf(leo, his), /diary/, "his never names it");
		assert.match(await promptsOf(leo, his), /- family\/shopping: The shopping list/);
		const shared = await chat(me, "hello", "prompt-shared");
		await me.share(shared, true);
		await say(zoe, shared, "hello", "prompt-shared-zoe");
		assert.doesNotMatch(await promptsOf(zoe, shared), /diary/, "nor does a shared conversation, though she speaks");
		assert.match(await promptsOf(zoe, shared), /- family\/shopping: The shopping list/);

		// The run of a family's routine is the family's: it names the family's apps alone.
		const proposing = await me.start({ text: "schedule: hello", files: [] }, "prompt-routine", "en");
		await until(async () => (await me.list("en")).find((listed) => listed.id === proposing)?.waiting === true, "card");
		const card = await me.get(proposing);
		assert.ok(card);
		const call = (await card.entries({}, 50, undefined, context)).items
			.flatMap((entry) => entry.model ?? [])
			.flatMap((message) => (message.role === "assistant" ? message.content : []))
			.find((part) => part.type === "toolCall" && part.name === "schedule_propose");
		assert.ok(call?.type === "toolCall");
		assert.equal(await me.decideRoutine(card, call.id, true, true, "en"), "sent");
		await until(async () => (await me.routines.list()).length === 1, "the routine");
		const [routine] = await me.routines.list();
		assert.ok(routine);
		await zoe.routines.runNow(routine.routine.id);
		const ran = async () => (await zoe.routines.list()).find((item) => item.routine.id === routine.routine.id);
		await until(async () => (await ran())?.runs[0]?.state === "answered", "the family's run");
		const run = (await ran())?.runs[0]?.conversation;
		assert.ok(run !== undefined);
		assert.doesNotMatch(await promptsOf(zoe, run as never), /diary/, "the family's run names no one's own app");
		assert.match(await promptsOf(zoe, run as never), /- family\/shopping: The shopping list/);

		// Shared, it is the family's: in his prompt from then on, and marked so in hers.
		await zoe.apps.share(diary);
		await say(leo, his, "hello again", "prompt-leo-again");
		assert.ok((await promptsOf(leo, his)).includes(`- ${diary}: The diary list.`), "now one of the family's");
		await say(zoe, hers, "hello again", "prompt-zoe-shared");
		assert.ok((await promptsOf(zoe, hers)).includes(`- ${diary} (shared with the family): The diary list.`));
	} finally {
		await agent.close();
	}
});

test("a person's search and kept list find their own app, never another's private one, and hiding is theirs alone", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const zoe = agent.as(ZOE);
		const leo = agent.as(LEO);
		await chat(zoe, "build the diary app", "search-zoe-diary");
		const diary = `${await loginOf(agent, ZOE)}/diary`;
		await leo.apps.list();
		const hrefs = async (who: Me) =>
			(await who.search("diary", "en")).groups.flatMap((group) => group.results.map((result) => result.href));
		assert.ok((await hrefs(zoe)).includes(`/apps/${diary}`), "she finds hers");
		assert.ok(!(await hrefs(leo)).some((href) => href?.includes("diary")), "he never finds it");
		assert.deepEqual(
			(await zoe.apps.kept()).own.map((row) => [row.app, row.shared]),
			[[diary, undefined]],
			"kept as hers, not shared",
		);
		const his = await leo.apps.kept();
		assert.ok(
			[...his.own, ...his.family].every((row) => row.app !== diary),
			"nothing of it kept for him",
		);

		// Each hides apps from their own assistant: no one else's list changes.
		await zoe.apps.hide("family/shopping", true);
		assert.deepEqual((await zoe.apps.kept()).hidden, ["family/shopping"]);
		assert.deepEqual((await leo.apps.kept()).hidden, []);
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
		const card = await buildCard(leo, shared);
		assert.ok(card, "a new version of an app that holds data asks first");
		assert.equal(await leo.approve(conversation, card, BUILD, "once", "en"), "sent");
		await conversation.waitForIdle(context);
		// Allowed once, the next call publishes: the development model makes it when asked again.
		await say(leo, shared, "build the groceries app", "family-change-again");
		await until(() => whoChanged("family/groceries").length === 3, "the new version");
		assert.deepEqual(whoChanged("family/groceries")[0], ["family", "embed: Mamilou"], "a new version, the family's");
	} finally {
		await agent.close();
	}
});

test("a person who may build changes one of the family's apps from a private conversation, as the family's account, once a card allowed the new version", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const zoe = agent.as(ZOE);
		const zoeLogin = await loginOf(agent, ZOE);
		await chat(zoe, "add pears to the shopping app", "private-family-use");
		assert.deepEqual(whoChanged("family/shopping"), [[zoeLogin, "embed: Mamilou"]], "she uses it as herself");

		const own = await zoe.start({ text: "build the family/shopping app", files: [] }, "private-family-change", "en");
		const conversation = await zoe.get(own);
		assert.ok(conversation);
		const card = await buildCard(zoe, own);
		assert.ok(card, "a new version of the family's app that holds data asks first");
		assert.equal(whoChanged("family/shopping").length, 1, "nothing published before she allowed it");
		assert.equal(await zoe.approve(conversation, card, BUILD, "once", "en"), "sent");
		await conversation.waitForIdle(context);
		// Allowed once, the next call publishes: the development model makes it when asked again.
		await say(zoe, own, "build the family/shopping app", "private-family-change-again");
		await until(() => whoChanged("family/shopping").length === 2, "the new version");
		assert.deepEqual(
			whoChanged("family/shopping")[0],
			["family", "embed: Mamilou"],
			"the family's account published it, with its token for everywhere",
		);
		assert.deepEqual(fauxApps.history(`${zoeLogin}/shopping`), [], "and no app of her own was made in its place");
		assert.ok(
			(await zoe.apps.kept()).family.some((row) => row.app === "family/shopping"),
			"it stays the family's",
		);
	} finally {
		await agent.close();
	}
});

test("a yes about a person's own app never publishes the family's of the same name, whenever the conversation is shared", async () => {
	fauxApps.reset();
	const setup = devCliquet();
	/** Run once, while the service is first asked which apps are published, as the approval of a publish asks. */
	let meanwhile: (() => Promise<unknown>) | undefined;
	const agent = await openAgent(undefined, undefined, undefined, {
		...setup,
		connect: async (url, headers) => {
			const connection = await setup.connect?.(url, headers);
			assert.ok(connection);
			return {
				...connection,
				callTool: async (name, args) => {
					const now = name === "list_apps" ? meanwhile : undefined;
					if (now !== undefined) {
						meanwhile = undefined;
						await now();
					}
					return connection.callTool(name, args);
				},
			};
		},
	});
	try {
		const zoe = agent.as(ZOE);
		const zoeLogin = await loginOf(agent, ZOE);
		const published = () => [whoChanged(`${zoeLogin}/shopping`).length, whoChanged("family/shopping").length];

		// Their first version, which asks nobody: the conversation is shared while the app looks whether it is one.
		const first = await chat(zoe, "hello", "yes-first");
		meanwhile = () => zoe.share(first, true);
		await say(zoe, first, "build the shopping app", "yes-first-build");
		assert.deepEqual(published(), [1, 0], "it goes as it was asked about, theirs");

		// Their second version waits on a card: the conversation is shared before they allow it.
		const second = await chat(zoe, "hello", "yes-second");
		await zoe.send((await zoe.get(second)) as never, { text: "build the shopping app", files: [] }, "yes-build", "en");
		const card = await buildCard(zoe, second);
		assert.ok(card, "a new version of an app that holds data asks first");
		await zoe.share(second, true);
		const conversation = await zoe.get(second);
		assert.ok(conversation);
		assert.equal(await zoe.approve(conversation, card, BUILD, "once", "en"), "sent");
		await conversation.waitForIdle(context);
		await say(zoe, second, "build the shopping app", "yes-build-again");
		assert.deepEqual(published(), [1, 0], "the same call would now make the family's: the yes was not for it");
		assert.equal((await zoe.list("en")).find((chat) => chat.id === second)?.waiting, true, "so it asks again");
	} finally {
		await agent.close();
	}
});

test("an app made in a private conversation stays the person's, even named like a family app by its name alone, and a family name that is no app is refused", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const zoe = agent.as(ZOE);
		const zoeLogin = await loginOf(agent, ZOE);
		const own = await chat(zoe, "build the shopping app", "private-name-alone");
		assert.deepEqual(whoChanged(`${zoeLogin}/shopping`), [[zoeLogin, "embed: Mamilou"]], "hers, made as her");
		assert.deepEqual(whoChanged("family/shopping"), [], "the family's is untouched");
		assert.notEqual((await zoe.list("en")).find((chat) => chat.id === own)?.waiting, true, "a new app asks nobody");
		assert.deepEqual(
			(await zoe.apps.reached()).own.map((row) => [row.app, row.shared]),
			[[`${zoeLogin}/shopping`, undefined]],
			"theirs alone, until she shares it",
		);

		const before = builds();
		await say(zoe, own, "build the family/nothing app", "private-family-missing");
		assert.equal(builds(), before, "the call never reaches the apps");
		assert.deepEqual(fauxApps.history("family/nothing"), []);
		const answered = await buildAnswer(zoe, own);
		assert.match(
			answered,
			/The family has no app family\/nothing to change, as the family's apps read now, so nothing was done\./,
		);
		assert.match(answered, /name it alone, with no \\"family\/\\" before it/);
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
		assert.equal((await zoe.apps.reached()).own[0]?.shared, true);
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
			(await agent.as(OWNER).apps.kept()).family.some((row) => row.app === diary),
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

test("an app the assistant made is shared from the start though Cliquet could not share it, or the answer was lost, at its publish", async () => {
	fauxApps.reset();
	const setup = devCliquet();
	/** While on: Cliquet's embed API shares nothing with a group. */
	let sharesNothing = false;
	/** While on: a build goes, and its answer never comes. */
	let losesAnswers = false;
	const agent = await openAgent(undefined, undefined, undefined, {
		...setup,
		fetch: async (input, init) =>
			sharesNothing && init?.method === "PUT" && /\/groups\/[^/]+\/apps\//.test(String(input))
				? new Response("starting", { status: 503 })
				: fauxApps.fetch(input, init),
		connect: async (url, headers) => {
			const connection = await setup.connect?.(url, headers);
			assert.ok(connection);
			return {
				...connection,
				callTool: async (name, args) => {
					const result = await connection.callTool(name, args);
					if (losesAnswers && name === "build_app") {
						throw new Error("the connection was lost");
					}
					return result;
				},
			};
		},
	});
	try {
		const zoe = agent.as(ZOE);
		const zoeLogin = await loginOf(agent, ZOE);
		const shared = async () =>
			((await familyGroup())?.apps ?? []).map(({ app }) => app).filter((app) => /^zoe/.test(app));
		await zoe.apps.setSharesMade(true);

		sharesNothing = true;
		await chat(zoe, "build the diary app", "late-diary");
		assert.equal(whoChanged(`${zoeLogin}/diary`).length, 1, "published");
		assert.deepEqual(await shared(), []);
		sharesNothing = false;
		await zoe.apps.list();
		assert.deepEqual(await shared(), [`${zoeLogin}/diary`], "the next read of her apps shares it");
		const kept = await zoe.apps.kept();
		assert.ok(
			kept.own.some((row) => row.app === `${zoeLogin}/diary` && row.shared === true),
			"which her page says at once",
		);
		assert.ok(
			(await agent.as(LEO).apps.kept()).family.some((row) => row.app === `${zoeLogin}/diary`),
			"and the family's list has it",
		);

		losesAnswers = true;
		await chat(zoe, "build the garden app", "late-garden");
		losesAnswers = false;
		assert.equal(whoChanged(`${zoeLogin}/garden`).length, 1, "published, though nothing said so");
		await zoe.apps.list();
		assert.deepEqual((await shared()).sort(), [`${zoeLogin}/diary`, `${zoeLogin}/garden`]);

		// She changed her mind before it could be shared: it stays hers.
		sharesNothing = true;
		await chat(zoe, "build the recipes app", "late-recipes");
		await zoe.apps.setSharesMade(false);
		sharesNothing = false;
		await zoe.apps.list();
		await zoe.apps.setSharesMade(true);
		await zoe.apps.list();
		assert.equal(whoChanged(`${zoeLogin}/recipes`).length, 1, "published");
		assert.equal((await shared()).includes(`${zoeLogin}/recipes`), false);
	} finally {
		await agent.close();
	}
});

test("no app is shared for its person when the assistant published none: a build of someone else's app, refused, that only checked its draft, or lost on its way", async () => {
	fauxApps.reset();
	const setup = devCliquet();
	/** What becomes of a build: as Cliquet answers it, or nothing published, whatever is said of it. */
	let build: "as asked" | "refused" | "only checked" | "lost" = "as asked";
	const answer = (text: string, isError: boolean) => ({ content: [{ type: "text" as const, text }], isError });
	const agent = await openAgent(undefined, undefined, undefined, {
		...setup,
		connect: async (url, headers) => {
			const connection = await setup.connect?.(url, headers);
			assert.ok(connection);
			return {
				...connection,
				callTool: async (name, args) => {
					if (name !== "build_app" || build === "as asked") {
						return connection.callTool(name, args);
					}
					if (build === "lost") {
						throw new Error("the connection was lost");
					}
					return answer("The draft has 2 problems: nothing was published.", build === "refused");
				},
			};
		},
	});
	try {
		const zoe = agent.as(ZOE);
		const [zoeLogin, leoLogin] = [await loginOf(agent, ZOE), await loginOf(agent, LEO)];
		const shared = async () =>
			((await familyGroup())?.apps ?? []).map(({ app }) => app).filter((app) => /^zoe/.test(app));
		/** Zoe publishes an app outside Mamilou, for herself, and opens the Apps page. */
		const publishes = async (name: string) => {
			fauxApps.add(`${zoeLogin}/${name}`, { description: "Hers alone.", roles: [], items: [] });
			await zoe.apps.list();
		};
		await zoe.apps.setSharesMade(true);

		await publishes("diary");
		await chat(zoe, `build the ${leoLogin}/diary app`, "none-diary");
		await zoe.apps.list();
		assert.deepEqual(await shared(), [], "nor is hers of the same name as someone else's");

		for (const [how, name] of [
			["refused", "garden"],
			["only checked", "recipes"],
			["lost", "chores"],
		] as const) {
			build = how;
			await chat(zoe, `build the ${name} app`, `none-${name}`);
			if (how === "lost") {
				// Nothing said whether it was published: the next read of her apps does.
				await zoe.apps.list();
			}
			await publishes(name);
			assert.deepEqual(await shared(), [], how);
		}
	} finally {
		await agent.close();
	}
});

test("an app of the family's account is shared with the family's group under each of its roles, a person's own under one", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const me = agent.as(OWNER);
		const zoe = agent.as(ZOE);
		const rolesShared = async (app: string) =>
			((await familyGroup())?.apps ?? [])
				.filter((one) => one.app === app)
				.map((one) => one.role)
				.sort();
		fauxApps.add("family/allowance", { description: "Pocket money.", roles: ["parent", "child"], items: [] });
		await me.apps.list();
		assert.deepEqual(await rolesShared("family/allowance"), ["child", "parent"], "under every role it declares");
		assert.deepEqual(await rolesShared("family/shopping"), ["member"], "one role: shared once");
		await me.apps.list();
		assert.deepEqual(await rolesShared("family/allowance"), ["child", "parent"], "read again, the same");
		assert.deepEqual(
			(await zoe.apps.reached()).family.find((row) => row.app === "family/allowance")?.roles.sort(),
			["child", "parent"],
			"anyone in the family holds every role of it, as the family's account does",
		);

		// Her own app of several roles goes to the family under one: the role Cliquet's apps give everyone.
		const chores = `${await loginOf(agent, ZOE)}/chores`;
		fauxApps.add(chores, { description: "Chores.", roles: ["boss", "member", "helper"], items: [] });
		await zoe.apps.share(chores);
		assert.deepEqual(await rolesShared(chores), ["member"]);
	} finally {
		await agent.close();
	}
});

test("a family app whose new version declares other roles, or none, stays open to the family, page and taps", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const me = agent.as(OWNER);
		const leo = agent.as(LEO);
		const rolesShared = async (app: string) =>
			((await familyGroup())?.apps ?? []).filter((one) => one.app === app).map((one) => one.role);
		const tick = { kind: "action", name: "tick_item", arguments: { item: "beds" } };
		for (const [name, before, after, shared] of [
			["none", ["parent", "child"], [], ["parent", "child", null]],
			["other", ["parent", "child"], ["cook"], ["parent", "child", "cook"]],
			["one", [], ["cook"], [null, "cook"]],
			["renamed", ["parent"], ["cook"], ["parent", "cook"]],
			["back", ["parent", "child"], ["child"], ["parent", "child"]],
		] as const) {
			const app = `family/${name}`;
			const version = (roles: readonly string[]) =>
				fauxApps.add(app, { description: name, roles: [...roles], items: [{ item: "beds", done: false }] });
			const opens = async (shared: boolean) => {
				const call = { app, ...(shared ? { shared } : {}) };
				const screen = await leo.apps.screen(call);
				assert.ok("renderer" in screen, `${name}: ${JSON.stringify(screen)}`);
				assert.notEqual((await leo.apps.click(call, "screen_call", { app, ...tick })).isError, true, name);
			};
			version(before);
			await me.apps.list();
			version(after);
			// The roles a screen's viewer holds are read once a minute; a share starts them anew.
			await me.apps.list();
			assert.deepEqual(await rolesShared(app), shared, name);
			await opens(false);
			await opens(true);
			await me.apps.list();
			assert.deepEqual(await rolesShared(app), shared, `${name}: read again, the same`);
		}
	} finally {
		await agent.close();
	}
});

test("a person's shared app whose new version takes away the family's role stays closed to it, but opens again when it had none", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const zoe = agent.as(ZOE);
		const leo = agent.as(LEO);
		const login = await loginOf(agent, ZOE);
		const tick = { kind: "action", name: "tick_item", arguments: { item: "beds" } };
		for (const [name, before, after, given] of [
			["least", [], ["parent", "child"], "child"],
			["named", [], ["parent", "member"], "member"],
			["first", [], ["cook"], "cook"],
			["several", ["keeper", "member"], ["parent", "child"], undefined],
			["admin", ["keeper", "member"], ["keeper", "admin"], undefined],
			["alone", ["keeper", "member"], ["keeper"], undefined],
			["other", ["member"], ["cook"], undefined],
			["none", ["keeper", "member"], [], undefined],
			["same", ["keeper", "member"], ["member", "cook"], undefined],
		] as const) {
			const app = `${login}/${name}`;
			const version = (roles: readonly string[]) =>
				fauxApps.add(app, { description: name, roles: [...roles], items: [{ item: "beds", done: false }] });
			const roles = async () =>
				((await familyGroup())?.apps ?? []).filter((one) => one.app === app).map((one) => one.role);
			version(before);
			await zoe.apps.share(app);
			const had = before.length === 0 ? null : "member";
			assert.deepEqual(await roles(), [had]);
			version(after);
			await zoe.apps.list();
			const now = given === undefined ? [had] : [had, given];
			assert.deepEqual(await roles(), now, name);
			await zoe.apps.list();
			assert.deepEqual(await roles(), now, `${name}: read again, the same`);
			for (const shared of [false, true]) {
				const call = { app, ...(shared ? { shared } : {}) };
				const opens = given !== undefined || name === "same";
				assert.equal("renderer" in (await leo.apps.screen(call)), opens, name);
				const tapped = await leo.apps.click(call, "screen_call", { app, ...tick });
				assert.equal(tapped.isError !== true, opens, name);
				assert.ok("renderer" in (await zoe.apps.screen({ app })), "hers all the while");
			}
			// Had under no role once, then under one that showed less, it is not given what that one did not show.
			if (name === "named") {
				version(["parent"]);
				await zoe.apps.list();
				assert.deepEqual(await roles(), now);
			}
			await zoe.apps.unshare(app);
			version(["guest", "member"]);
			await zoe.apps.list();
			assert.deepEqual(await roles(), [], "nothing once she stopped sharing it");
		}
	} finally {
		await agent.close();
	}
});

test("the Apps page deletes a person's own app as them and the family's account's as it; another's they can only hide", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const zoe = agent.as(ZOE);
		const leo = agent.as(LEO);
		await chat(zoe, "build the diary app", "delete-diary");
		const zoeLogin = await loginOf(agent, ZOE);
		const diary = `${zoeLogin}/diary`;
		await zoe.apps.share(diary);
		await leo.apps.list();
		assert.ok(
			(await leo.apps.kept()).family.some((row) => row.app === diary),
			"he sees it, the family's now",
		);
		assert.deepEqual([...(await leo.apps.deletable())], ["family/shopping"], "but may delete only the family's own");
		assert.deepEqual([...(await zoe.apps.deletable())].sort(), [diary, "family/shopping"].sort());

		const deletes = () => fauxApps.callers.filter((call) => call.tool === "delete_app");
		await assert.rejects(
			leo.apps.remove(diary, "diary"),
			(error) => error instanceof AppsError && error.reason === "notOwn",
			"hers is hers to delete",
		);
		await assert.rejects(leo.apps.remove("marie/films", "films"), AppsError, "nor anyone else's");
		assert.deepEqual(deletes(), [], "nothing was asked of Cliquet");

		await zoe.apps.remove(diary, "diary");
		assert.deepEqual(deletes().at(-1), { tool: "delete_app", login: zoeLogin, token: "embed: Mamilou" }, "as her");
		await leo.apps.remove("family/shopping", "shopping");
		assert.deepEqual(deletes().at(-1)?.login, "family", "the family's, as the family's account");
		for (const who of [zoe, leo]) {
			const view = await who.apps.kept();
			assert.ok(
				[...view.own, ...view.family].every((row) => row.app !== diary && row.app !== "family/shopping"),
				"gone from every list",
			);
		}
	} finally {
		await agent.close();
	}
});

test("an app deleted is hidden no more, those hidden for everyone before each person hid their own included, so a new one of its name shows", async () => {
	fauxApps.reset();
	// As a version 1 list left it: the family's shopping app hidden for everyone.
	const harness = await Harness.open(
		await openNodeSqliteStorage(join(process.env.DATA_DIR ?? "", "app.sqlite")),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	try {
		await harness.commit(async (tx) => {
			const doc = await tx.doc(AppsDoc);
			doc.hidden = {};
			doc.hiddenBefore = ["family/shopping"];
		}, context);
	} finally {
		await harness.close(context);
	}
	const agent = await openApps();
	try {
		const leo = agent.as(LEO);
		assert.deepEqual((await leo.apps.kept()).hidden, ["family/shopping"]);
		await leo.apps.remove("family/shopping", "shopping");
		assert.deepEqual((await leo.apps.kept()).hidden, [], "a new shopping app would show");
	} finally {
		await agent.close();
	}
});

test("the apps of an account deleted in Cliquet by hand leave every list with it, however Mamilou learns of it", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const zoe = agent.as(ZOE);
		const leo = agent.as(LEO);
		/** The apps of `login`'s which the lists kept name: Zoe's, Leo's, the family's, and those either hid. */
		const named = async (login: string) =>
			(await Promise.all([zoe.apps.kept(), leo.apps.kept()]))
				.flatMap((view) => [...[...view.own, ...view.family].map((row) => row.app), ...view.hidden])
				.filter((app) => app.startsWith(`${login}/`));
		/** Two apps of `me`'s own, one the family has, which `other` hid. */
		const withApps = async (me: Me, other: Me, login: string) => {
			for (const name of ["chores", "diary"]) {
				fauxApps.add(`${login}/${name}`, { description: "Theirs.", roles: ["member"], items: [] });
			}
			await me.apps.share(`${login}/chores`);
			await other.apps.hide(`${login}/chores`, true);
			assert.ok((await named(login)).length > 0);
		};
		const [hers, his] = [await loginOf(agent, ZOE), await loginOf(agent, LEO)];
		await withApps(zoe, leo, hers);
		await withApps(leo, zoe, his);

		await cliquet.deletePerson(hers);
		assert.deepEqual((await zoe.apps.list())?.view.own, [], "the page that learns of it shows none");
		assert.deepEqual(await named(hers), []);

		await cliquet.deletePerson(his);
		const { usage } = agent.as(OWNER);
		await usage?.setMayBuild(LEO, false);
		assert.deepEqual(await named(his), [], "with no list read again");
		await usage?.setMayBuild(LEO, true);
	} finally {
		await agent.close();
	}
});

test("a person the owner turned building off for may delete no app, the family's account's included, nor upload to a draft, until it is on again", async () => {
	fauxApps.reset();
	const agent = await openApps();
	const page = createApp(agent, { identify: async () => LEO });
	const post = async (path: string, body: Record<string, string>) =>
		(
			await page.fetch(
				new Request(`http://localhost${path}`, {
					method: "POST",
					headers: { "hx-request": "true" },
					body: new URLSearchParams(body),
				}),
			)
		).text();
	try {
		const me = agent.as(OWNER);
		const leo = agent.as(LEO);
		await chat(leo, "build the diary app", "barred-delete-diary");
		const diary = `${await loginOf(agent, LEO)}/diary`;
		await leo.apps.list();
		assert.deepEqual([...(await leo.apps.deletable())].sort(), [diary, "family/shopping"].sort());

		await me.usage?.setMayBuild(LEO, false);
		assert.deepEqual([...(await leo.apps.deletable())], [], "the page offers him no Delete");
		const shown = await (await page.fetch(new Request("http://localhost/apps"))).text();
		assert.match(
			shown,
			/The administrator turned off making apps for you\. Mamilou still uses your apps and the family’s\./,
		);
		assert.doesNotMatch(shown, /data-app-delete=/);
		assert.match(shown, /hx-post="\/apps\/share"/, "he still shares his own");
		const deletes = () => fauxApps.callers.filter((call) => call.tool === "delete_app").length;
		const before = deletes();
		for (const [app, name] of [
			["family/shopping", "shopping"],
			[diary, "diary"],
		] as const) {
			await assert.rejects(
				leo.apps.remove(app, name),
				(error) => error instanceof AppsError && error.reason === "barred",
				`${app} is refused, the family's account deleting nothing for him`,
			);
		}
		const refused = await post("/apps/delete", { app: "family/shopping", confirm: "shopping" });
		assert.match(
			refused,
			/Making apps is turned off for you, and deleting them with it: hide one you don’t want to see instead\./,
		);
		assert.match(refused, /href="\/apps\/family\/shopping"/, "still there");
		assert.equal(deletes(), before, "nothing was asked of Cliquet");
		const upload = {
			app: diary,
			panel: {
				tool: "ask_for_data_file",
				input: {},
				kept: { page: "ui://cliquet/upload.html", result: { app: diary, path: "data/days.csv" } },
			},
		};
		const uploads = () => fauxApps.calls.filter((call) => call.tool === "upload_file").length;
		const sent = uploads();
		await assert.rejects(
			leo.apps.click(upload, "upload_file", { app: diary, path: "data/days.csv", size: 1, offset: 0, data: "" }),
			(error) => error instanceof AppsError && error.reason === "barred" && error.text === undefined,
			"a draft's upload panel takes nothing from him, and the page words why in his language",
		);
		assert.equal(uploads(), sent);

		await me.usage?.setMayBuild(LEO, true);
		assert.deepEqual([...(await leo.apps.deletable())].sort(), [diary, "family/shopping"].sort());
		await post("/apps/delete", { app: "family/shopping", confirm: "shopping" });
		assert.equal(fauxApps.callers.findLast((call) => call.tool === "delete_app")?.login, "family");
	} finally {
		await agent.close();
	}
});

test("a person the owner turned building off for is never offered the builder, nor builds in a shared conversation, nor changes a family app from a private one", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const me = agent.as(OWNER);
		const leo = agent.as(LEO);
		const zoe = agent.as(ZOE);
		assert.equal(await leo.apps.mayBuild(), true, "everyone may by default");
		// A private conversation of his that has the builder already, from before.
		const brought = await chat(leo, "build the diary app", "barred-brought");
		await me.usage?.setMayBuild(LEO, false);
		assert.equal(await leo.apps.mayBuild(), false);
		assert.equal(await me.usage?.mayBuild(LEO), false);

		const before = builds();
		const own = await chat(leo, "build the garden app", "barred-own");
		const said = JSON.stringify((await (await leo.get(own))?.entries({}, 50, undefined, context))?.items ?? []);
		assert.match(
			said,
			/The administrator turned building apps off for the person asking, so no app can be made or changed for them: tell them the administrator can turn it back on\./,
		);
		assert.doesNotMatch(said, /\bowner\b/i, "the administrator, never the owner");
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
		assert.match(await buildAnswer(leo, shared), /turned building apps off for the person asking/);

		// Nor, in his private conversation that has the builder, one of the family's apps.
		const shopping = fauxApps.history("family/shopping").length;
		await say(leo, brought, "build the family/shopping app", "barred-family");
		assert.equal(builds(), afterZoe, "his call never reaches Cliquet, as the family's account or as him");
		assert.equal(fauxApps.history("family/shopping").length, shopping);
		assert.notEqual((await leo.list("en")).find((chat) => chat.id === brought)?.waiting, true, "nor asks first");
		assert.match(await buildAnswer(leo, brought), /turned building apps off for the person asking/);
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
