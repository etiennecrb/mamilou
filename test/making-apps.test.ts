// Who may have the assistant make apps: the owner's switch for each person on the usage page, which nobody else
// reaches, saved with the limits and kept when Cliquet cannot be told; and each person's switch in Settings to share
// what it makes for them with the family, for someone who may. Both are there only with the deployment's own Cliquet.
// Through the routes, on the agent with the faux Cliquet (`dev-apps.ts`) as the deployment's own.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-making-apps-"));
delete process.env.MODELS;
delete process.env.CLIQUET_URL;
for (const name of ["SIGN_IN", "ACCESS_TEAM", "ACCESS_AUD", "IDENTITY_HEADER", "TRUSTED_PROXIES", "FAMILY"]) {
	delete process.env[name];
}
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { openAgent } = await import("../src/agent/agent.ts");
const { devCliquet, fauxApps } = await import("../src/agent/dev-apps.ts");
const { cliquetEmbed } = await import("../src/agent/cliquet.ts");
const { createApp } = await import("../src/server/app.tsx");

type Agent = Awaited<ReturnType<typeof openAgent>>;

const OWNER = "me@localhost";
/** Made-up people of the family, besides the owner. */
const ZOE = "zoe@localhost";
const LEO = "leo@localhost";

/** The agent with the faux Cliquet as the deployment's own, as the development server opens it, which `fetch` reaches. */
async function openApps(fetch: typeof globalThis.fetch = fauxApps.fetch) {
	fauxApps.reset();
	const agent = await openAgent(undefined, undefined, undefined, { ...devCliquet(), fetch });
	// Named, so the usage page lists them before they spend anything.
	await agent.as(ZOE).setName("Zoé");
	await agent.as(LEO).setName("Léo");
	return agent;
}

/** The app as `person` sees it, the agent standing for theirs whoever signs in. */
function appAs(agent: Agent, person: string) {
	return createApp({ ...agent, as: () => agent.as(person) } as Agent);
}

/** GET `path` from `app`, in `language`. */
const get = (app: ReturnType<typeof createApp>, path: string, language = "en") =>
	app.fetch(new Request(`http://localhost${path}`, { headers: { cookie: `lang=${language}` } }));

/** POST `fields` to the limits' form, as htmx does: each pair in order, a name twice for a switch and its hidden off. */
const post = (app: ReturnType<typeof createApp>, fields: [string, string][], language = "en") =>
	app.fetch(
		new Request("http://localhost/usage/limits", {
			method: "POST",
			headers: { "hx-request": "true", cookie: `lang=${language}` },
			body: new URLSearchParams(fields),
		}),
	);

/** POST `fields` to Settings' switch of what the assistant makes, as htmx does. */
const share = (app: ReturnType<typeof createApp>, fields: Record<string, string>) =>
	app.fetch(
		new Request("http://localhost/settings/apps/shares-made", {
			method: "POST",
			headers: { "hx-request": "true" },
			body: new URLSearchParams(fields),
		}),
	);

/** Person `email`'s switch as the form sends it: its hidden off, then `on` when ticked. */
const switched = (email: string, on: boolean): [string, string][] => [
	[`build:${email}`, "off"],
	...(on ? [[`build:${email}`, "on"] as [string, string]] : []),
];

/** Person `email`'s switch in `page`: whether it is ticked, `undefined` when there is none. */
function ticked(page: string, email: string): boolean | undefined {
	const input = new RegExp(`<input [^>]*name="build:${email}" value="on"[^>]*>`).exec(page)?.[0];
	return input === undefined ? undefined : / checked=""/.test(input);
}

/** Person `email`'s rights in the faux Cliquet, by their login. */
async function rightsOf(agent: Agent, email: string): Promise<string[] | undefined> {
	const login = Object.entries(await agent.as(email).apps.logins()).find(([, address]) => address === email)?.[0];
	assert.ok(login, `${email} has an account`);
	const embed = cliquetEmbed({ url: devCliquet().url, token: fauxApps.embedToken, fetch: fauxApps.fetch });
	return (await embed.getPerson(login))?.rights;
}

test("the owner turns app building off for a person on the usage page, saved with the limits, and nobody else can", async () => {
	const agent = await openApps();
	try {
		const owner = appAs(agent, OWNER);
		const usage = agent.as(OWNER).usage;
		// Zoé's account is made, so Cliquet is told too.
		await agent.as(ZOE).apps.reached();

		const page = await (await get(owner, "/usage")).text();
		assert.match(page, /<legend[^>]*>Making apps<\/legend>/);
		assert.match(
			page,
			/When it’s off, Mamilou won’t make apps for that person \(a child, say\)\. They can still use the apps they have\./,
		);
		assert.match(
			page,
			/<label[^>]*>.*?Zoé can have Mamilou make apps<\/label><p class="ps-10 text-xs text-muted-foreground">zoe@localhost<\/p>/s,
		);
		for (const email of [OWNER, ZOE, LEO]) {
			assert.equal(ticked(page, email), true, `${email} may build by default`);
		}
		const french = await (await get(owner, "/usage", "fr")).text();
		assert.match(french, /<legend[^>]*>Création d’apps<\/legend>/);
		assert.match(french, /Zoé peut demander des apps à Mamilou/);

		// Nobody else reaches the switch: the usage page's gate answers not found, and nothing changes.
		const other = appAs(agent, ZOE);
		assert.equal((await post(other, switched(LEO, false))).status, 404);
		assert.equal(await usage?.mayBuild(LEO), true);

		// Off for Zoé: kept, her account's rights in Cliquet follow, and the page shows it.
		const off = await post(owner, [...switched(ZOE, false), ...switched(LEO, true)]);
		assert.equal(off.status, 200);
		const answered = await off.text();
		assert.equal(ticked(answered, ZOE), false);
		assert.equal(ticked(answered, LEO), true);
		assert.doesNotMatch(answered, /role="status"><section>Saved/, "Cliquet was told");
		assert.equal(await usage?.mayBuild(ZOE), false);
		assert.equal(await agent.as(ZOE).apps.mayBuild(), false);
		assert.deepEqual(await rightsOf(agent, ZOE), []);
		assert.equal(ticked(await (await get(owner, "/usage/main")).text(), ZOE), false);

		// A Save without the switches, as an older page sends, changes none of them.
		assert.equal((await post(owner, [["budget", "5"]])).status, 200);
		assert.equal(await usage?.mayBuild(ZOE), false);
		// A refused limit changes no switch either, and the form shows what was ticked again.
		const refused = await (await post(owner, [["budget", "lots"], ...switched(ZOE, true)])).text();
		assert.match(refused, /The budget must be an amount in dollars/);
		assert.equal(ticked(refused, ZOE), true);
		assert.equal(await usage?.mayBuild(ZOE), false);
		// A switch that is neither on nor off is refused whole, and so is the rest of the form.
		assert.equal(
			(
				await post(owner, [
					["budget", "7"],
					[`build:${ZOE}`, "yes"],
				])
			).status,
			400,
		);
		assert.equal(await usage?.mayBuild(ZOE), false);
		assert.equal((await usage?.limits())?.budget, 5);
		// Someone the page does not list has no switch to change.
		assert.equal((await post(owner, switched("ada@localhost", false))).status, 200);
		assert.equal(await usage?.mayBuild("ada@localhost"), true);

		// On again: the assistant may make apps for her, and Cliquet lets her build.
		assert.equal((await post(owner, switched(ZOE, true))).status, 200);
		assert.equal(await usage?.mayBuild(ZOE), true);
		assert.deepEqual(await rightsOf(agent, ZOE), ["build"]);
	} finally {
		await agent.close();
	}
});

test("when Cliquet cannot be told, the owner's choice is kept, the page says the apps are told once they answer, and they are", async () => {
	let down = false;
	const agent = await openApps((input, init) =>
		down ? Promise.reject(new TypeError("fetch failed")) : fauxApps.fetch(input, init),
	);
	try {
		const owner = appAs(agent, OWNER);
		await agent.as(LEO).apps.reached();
		down = true;
		const response = await post(owner, switched(LEO, false));
		assert.equal(response.status, 200);
		const page = await response.text();
		assert.match(
			page,
			/<div class="alert" role="status"><section>Saved: Mamilou follows it from now on, and the apps are told as soon as they answer\.<\/section><\/div>/,
		);
		assert.equal(ticked(page, LEO), false);
		assert.equal(await agent.as(OWNER).usage?.mayBuild(LEO), false);
		assert.equal(await agent.as(LEO).apps.mayBuild(), false, "the assistant follows it at once");
		// The page's next content says nothing more of it.
		down = false;
		assert.doesNotMatch(await (await get(owner, "/usage/main")).text(), /role="status"><section>Saved/);
		assert.deepEqual(await rightsOf(agent, LEO), ["build"], "Cliquet not told yet");
		// His next call tells Cliquet first.
		await agent.as(LEO).apps.list();
		assert.deepEqual(await rightsOf(agent, LEO), [], "told at the next reach");
	} finally {
		await agent.close();
	}
});

test("a person shares what the assistant makes for them from Settings, off by default, the card fetched once seen", async () => {
	const agent = await openApps();
	try {
		const zoe = appAs(agent, ZOE);
		// Every page has the card's slot in You, which asks for it once seen.
		assert.match(
			await (await get(zoe, "/")).text(),
			/<div id="settings-apps" hx-get="\/settings\/apps" hx-trigger="intersect once" hx-swap="outerHTML"><\/div>/,
		);
		const card = await (await get(zoe, "/settings/apps")).text();
		assert.match(
			card,
			/^<div id="settings-apps" class="settings-card">.*<label class="settings-row-label" for="settings-shares-made">Share the apps Mamilou makes for me<\/label><div class="settings-row-hint" id="settings-shares-made-hint">An app Mamilou makes for you in a conversation of your own is shared with the family when it is first published\./s,
		);
		assert.match(
			card,
			/<input id="settings-shares-made" [^>]*role="switch" name="on" aria-describedby="settings-shares-made-hint" hx-post="\/settings\/apps\/shares-made" hx-trigger="change" hx-swap="none"\/>/,
		);
		assert.doesNotMatch(card, /checked/, "off by default");
		assert.match(await (await get(zoe, "/settings/apps", "fr")).text(), /Partager les apps que Mamilou crée pour moi/);

		assert.equal((await share(zoe, { on: "on" })).status, 204);
		assert.equal(await agent.as(ZOE).apps.sharesMade(), true);
		assert.match(await (await get(zoe, "/settings/apps")).text(), /<input id="settings-shares-made" [^>]*checked=""/);
		assert.equal(await agent.as(LEO).apps.sharesMade(), false, "hers alone");
		assert.equal((await share(zoe, {})).status, 204);
		assert.equal(await agent.as(ZOE).apps.sharesMade(), false);

		// Someone the owner turned building off for has no card, and their switch is not found.
		await agent.as(OWNER).usage?.setMayBuild(LEO, false);
		const leo = appAs(agent, LEO);
		const none = await get(leo, "/settings/apps");
		assert.equal(none.status, 200);
		assert.equal(await none.text(), "", "nothing, which takes the slot away");
		assert.equal((await share(leo, { on: "on" })).status, 404);
		assert.equal(await agent.as(LEO).apps.sharesMade(), false);
	} finally {
		await agent.close();
	}
});

test("without the deployment's own Cliquet, neither the usage page nor Settings has a switch for apps", async () => {
	const agent = await openAgent();
	try {
		await agent.as(ZOE).setName("Zoé");
		const owner = appAs(agent, OWNER);
		const page = await (await get(owner, "/usage")).text();
		assert.match(page, /Each person’s monthly cap/);
		assert.doesNotMatch(page, /Making apps|name="build:/);
		assert.equal((await post(owner, [["budget", "3"], ...switched(ZOE, false)])).status, 200);
		assert.equal((await agent.as(OWNER).usage?.limits())?.budget, 3);

		const zoe = appAs(agent, ZOE);
		assert.equal(await (await get(zoe, "/settings/apps")).text(), "");
		assert.equal((await share(zoe, { on: "on" })).status, 404);
	} finally {
		await agent.close();
	}
});
