// The pages of a connector the family's or each person's: the owner's add form says whose it is and posts only the
// fields of that choice, the owner signs in first only when the review waits for it, the connectors page, a review and
// Settings say whose each connector is, and a person types their own key in Settings, kept when the server takes it
// and refused in place otherwise. No key typed is ever drawn back. Once connected, a person makes its tools stricter
// for themselves in Settings, never looser than the administrator's. The faux servers (`dev-mcp.ts`) answer: the one
// at DEV_KEY_ADDRESS takes any key but DEV_KEY_REFUSED.
import "./instance.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { ModesPage, ReviewShown } from "../src/agent/connector-modes.ts";
import type { OwnToolMode } from "../src/extensions/approvals/modes.ts";
import type { ConnectorSetting } from "../src/extensions/connectors/connector-model.ts";
import type { Language } from "../src/shared/language.ts";

process.env.CONNECTOR_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.APP_URL = "http://127.0.0.1:8765";

const { openAgent } = await import("../src/agent/agent.ts");
const { createApp } = await import("../src/server/app.tsx");
const { Catalog } = await import("../src/extensions/connectors/catalog-model.ts");
const { keyPurpose } = await import("../src/extensions/connectors/catalog-keys.ts");
const { DEV_KEY_ADDRESS, DEV_KEY_REFUSED, DEV_MCP_ADDRESS, DEV_SIGN_IN_ADDRESS, devSignInFetch } = await import(
	"../src/agent/dev-mcp.ts"
);
const { sealer } = await import("../src/shared/seal.ts");
const { APP, withConnectors } = await import("./connector-fixture.ts");
const { ReviewView } = await import("../src/ui/connector-review.tsx");
const { ConnectorsView } = await import("../src/ui/connectors.tsx");
const { SettingsDialog } = await import("../src/ui/settings.tsx");
const { t } = await import("../src/i18n.ts");

const OWNER = "me@localhost";
const ANN = "ann@family";

const html = async (node: { toString(): string | Promise<string> }) => String(await node.toString());

let agent: Awaited<ReturnType<typeof openAgent>>;
before(async () => {
	agent = await openAgent();
});
after(() => agent.close());

/** A POST of `body` from a page of the app as `person`, in `language`. */
async function post(person: string, path: string, body: Record<string, string>, language: Language = "en") {
	return createApp(agent, { identify: async () => person }).fetch(
		new Request(`http://localhost${path}`, {
			method: "POST",
			headers: { "hx-request": "true", cookie: `lang=${language}` },
			body: new URLSearchParams(body),
		}),
	);
}

/** The review the owner's add form opened, from where its answer sends the browser. */
async function reviewOf(answer: Response): Promise<ReviewShown> {
	assert.equal(answer.status, 204);
	const next = answer.headers.get("hx-redirect") ?? "";
	const id = /^\/connectors\/reviews\/([^/]+)$/.exec(next)?.[1];
	assert.ok(id !== undefined, `the review opens, not ${next}`);
	const review = await agent.as(OWNER).catalog?.review(id);
	assert.ok(review !== undefined);
	return review;
}

/** The form's words, at `address`, under a name of its own. */
const words = (label: string, address: string) => ({ label, sentence: "Looks words up.", address });

test("the add form is the family's by default, with its key, and fields of each person's choice ticked aside are left out", async () => {
	const review = await reviewOf(
		await post(OWNER, "/connectors", {
			...words("Family words", DEV_MCP_ADDRESS),
			header: "x-api-key",
			key: "family-key",
			// What the other choice holds, typed then left: none of it counts.
			signIn: "on",
			personalKey: "on",
			keyHeader: "Authorization",
			ownKey: "owner-key",
		}),
	);
	assert.equal(review.key?.header, "x-api-key");
	assert.equal(review.signIn, undefined);
	assert.equal(review.personalKey, undefined);
	assert.ok(review.tools.length > 0, "read with the family's key, at once");
	const page = await html(ReviewView({ review, language: "en" }));
	assert.match(page, /It is the family’s: what the server lists and says will be in every conversation/);
	assert.doesNotMatch(page, /family-key|owner-key/);
});

test("each person's by their own key names its header and word, and is read with the owner's own key", async () => {
	const review = await reviewOf(
		await post(OWNER, "/connectors", {
			...words("Key words", DEV_KEY_ADDRESS),
			whose: "person",
			personalKey: "on",
			keyHeader: "Authorization",
			prefix: "Bearer",
			ownKey: "owner-key",
			// The family's key, typed then left: it does not count.
			header: "x-api-key",
			key: "family-key",
		}),
	);
	assert.deepEqual(review.personalKey, { header: "Authorization", prefix: "Bearer" });
	assert.equal(review.key, undefined);
	assert.equal(review.signIn, undefined);
	assert.ok(review.tools.length > 0, "the faux server took the owner's key");
	for (const language of ["en", "fr"] as const) {
		const page = await html(ReviewView({ review, language }));
		assert.doesNotMatch(page, /owner-key|family-key/);
		assert.match(
			page,
			language === "en"
				? /It is each person’s: what the server lists and says will be in their private conversations and their own scheduled tasks[\s\S]*Each person types their own key \(Authorization: Bearer …\)\./
				: /Il est à chacun : [\s\S]*Chacun saisit sa propre clé \(Authorization: Bearer …\)\./,
		);
	}
});

test("the owner signs in first only when the review waits for it: not when they typed their own key", async () => {
	const both = { whose: "person", signIn: "on", personalKey: "on", keyHeader: "Authorization", prefix: "Bearer" };
	const typed = await reviewOf(
		await post(OWNER, "/connectors", { ...words("Either words", DEV_SIGN_IN_ADDRESS), ...both, ownKey: "owner-key" }),
	);
	assert.ok(typed.signIn !== undefined && typed.personalKey !== undefined);
	assert.ok(typed.tools.length > 0, "read with the owner's key, as each person's sign-in or key");
	assert.match(
		await html(ReviewView({ review: typed, language: "en" })),
		/Each person signs in with their own account, or types their own key \(Authorization: Bearer …\)\./,
	);

	for (const form of [
		{ ...words("Either words, signed in", DEV_SIGN_IN_ADDRESS), ...both },
		{ ...words("Signed-in words", DEV_SIGN_IN_ADDRESS), whose: "person", signIn: "on" },
	]) {
		const answer = await post(OWNER, "/connectors", form);
		assert.equal(answer.status, 204);
		const next = new URL(answer.headers.get("hx-redirect") ?? "", "http://localhost");
		assert.ok(!next.pathname.startsWith("/connectors/reviews/"), `${form.label}: the owner signs in first`);
		assert.equal(next.searchParams.get("redirect_uri"), "http://127.0.0.1:8765/settings/connectors/callback");
	}
});

test("a review confirmed while it waits for the owner's sign-in says to sign in on it, in their language, not in Settings", async () => {
	const catalog = agent.as(OWNER).catalog;
	assert.ok(catalog);
	const id = await catalog.propose(OWNER, { ...words("Unread words", DEV_SIGN_IN_ADDRESS), signIn: true });
	for (const language of ["en", "fr"] as const) {
		const answer = await post(OWNER, `/connectors/reviews/${id}`, { sentence: "yours" }, language);
		assert.equal(answer.status, 200);
		const page = await answer.text();
		const said = t(language, "catalogNotSignedIn");
		const button = t(language, "reviewSignIn");
		assert.ok(said.includes(button), "it names the review's own button");
		assert.ok(page.includes(`role="alert"><section>${said}</section>`), "said on the review itself");
		assert.ok(page.includes(`hx-post="/connectors/reviews/${id}/sign-in">${button}</button>`), "above its button");
		assert.ok(!page.includes(t(language, "catalogNotConnected")), "not sent to Settings");
	}
	assert.ok((await catalog.state()).reviews[id] !== undefined, "the review still waits");
	await catalog.cancel(id);
});

test("a change to a connector, or a review, that is gone is refused with why alone, in the owner's language", async () => {
	for (const [path, body] of [
		["/connectors/none", words("New name", DEV_MCP_ADDRESS)],
		["/connectors/none/key", { header: "x-api-key", key: "family-key" }],
		["/connectors/none/read", {}],
		["/connectors/reviews/none", { sentence: "yours" }],
		["/connectors/reviews/none/sign-in", {}],
	] as const) {
		for (const language of ["en", "fr"] as const) {
			const answer = await post(OWNER, path, body, language);
			assert.deepEqual(
				[answer.status, answer.headers.get("app-reason"), await answer.text()],
				[409, "1", t(language, "catalogGone")],
				path,
			);
		}
	}
});

test("each person's with no way to connect, or a key the server refused, comes back said, with what was typed but no key", async () => {
	const none = await post(OWNER, "/connectors", { ...words("No way", DEV_KEY_ADDRESS), whose: "person" }, "fr");
	assert.equal(none.status, 200);
	const said = await none.text();
	assert.match(said, /Choisis comment chacun se connecte : sa propre connexion, sa propre clé, ou les deux\./);
	assert.match(said, /<input type="radio" name="whose" value="person" checked=""\/>/, "still each person's");

	const refused = await post(OWNER, "/connectors", {
		...words("Refused", DEV_KEY_ADDRESS),
		whose: "person",
		personalKey: "on",
		keyHeader: "Authorization",
		prefix: "Bearer",
		ownKey: DEV_KEY_REFUSED,
		clientSecret: "typed-secret",
	});
	const back = await refused.text();
	assert.match(back, /The server refused that key: check it, and type it again\./);
	assert.match(back, /name="personalKey" value="on" checked=""/);
	assert.match(back, /name="keyHeader" value="Authorization"/);
	assert.match(back, /name="prefix" value="Bearer"/);
	assert.doesNotMatch(back, new RegExp(`${DEV_KEY_REFUSED}|typed-secret`), "no key or secret is drawn back");
	const titles = Object.values((await agent.as(OWNER).catalog?.state())?.reviews ?? {}).map(({ label }) => label);
	assert.ok(!titles.includes("No way") && !titles.includes("Refused"), "nothing kept");
});

test("a server that refuses the family's key, or wants one, is said to refuse, not to be away, added or read again", async ({
	mock,
}) => {
	mock.method(console, "error", () => undefined);
	const keyed = (key: string) => ({ header: "Authorization", key: `Bearer ${key}` });
	const ofKey = "The server refused that key: check it, and type it again.";
	for (const [language, key, none] of [
		["en", ofKey, "The server refused: it may want a key, or each person’s own sign-in."],
		[
			"fr",
			"Le serveur a refusé cette clé : vérifie-la, puis saisis-la de nouveau.",
			"Le serveur a refusé : il demande peut-être une clé, ou que chacun se connecte.",
		],
	] as const) {
		const said = async (typed: Record<string, string>) => {
			const form = { ...words("Refusing", DEV_KEY_ADDRESS), ...typed };
			const page = await (await post(OWNER, "/connectors", form, language)).text();
			return /role="alert"><section>([^<]*)</.exec(page)?.[1];
		};
		assert.equal(await said(keyed(DEV_KEY_REFUSED)), key);
		assert.equal(await said({}), none);
	}

	const catalog = agent.as(OWNER).catalog;
	const form = { ...words("Family words, refused later", DEV_KEY_ADDRESS), ...keyed("family-key") };
	const review = await reviewOf(await post(OWNER, "/connectors", form));
	const id = await catalog?.confirm(OWNER, review.id, { modes: {}, sentence: "yours" });
	await post(OWNER, `/connectors/${id}/key`, keyed(DEV_KEY_REFUSED));
	const again = await post(OWNER, `/connectors/${id}/read`, {});
	assert.deepEqual([again.status, await again.text()], [409, ofKey]);
	await post(OWNER, `/connectors/${id}/remove`, {});
});

/** An added connector's row on the owner's page, each person's as `rest` says. */
const added = (id: string, rest: Partial<ModesPage["added"][number]>): ModesPage["added"][number] => ({
	id,
	label: id,
	sentence: "Words.",
	address: `https://${id}.example/mcp`,
	on: true,
	tools: [],
	by: OWNER,
	at: 1,
	...rest,
});

test("the connectors page says whose each connector is, and how each person connects one that is theirs", async () => {
	const page = {
		sealing: true,
		builtIn: [],
		added: [
			added("keyed", { header: "x-api-key" }),
			added("open", {}),
			added("signs", { personal: { signIn: true } }),
			added("types", { personal: { signIn: false, key: { header: "x-api-key" } } }),
			added("either", { personal: { signIn: true, key: { header: "Authorization", prefix: "Bearer" } } }),
		],
		own: [],
	};
	const card = (out: string, id: string) => new RegExp(`id="connector-${id}"[\\s\\S]*?</li>`).exec(out)?.[0] ?? "";
	const en = await html(ConnectorsView({ page, language: "en" }));
	assert.match(card(en, "keyed"), /The family’s\.<\/span> Uses the key typed here\./);
	assert.match(card(en, "open"), /The family’s\.<\/span><\/p>/);
	assert.match(card(en, "signs"), /Each person’s\.<\/span> Each person signs in with their own account\./);
	assert.match(card(en, "types"), /Each person’s\.<\/span> Each person types their own key \(x-api-key: …\)\./);
	assert.match(
		card(en, "either"),
		/Each person signs in with their own account, or types their own key \(Authorization: Bearer …\)\./,
	);
	for (const id of ["signs", "types", "either"]) {
		assert.doesNotMatch(card(en, id), /Change the key/, "no key of the family's for one each person's");
	}
	const fr = await html(ConnectorsView({ page, language: "fr" }));
	assert.match(card(fr, "keyed"), /À la famille\.<\/span> Utilise la clé saisie ici\./);
	assert.match(card(fr, "types"), /À chacun\.<\/span> Chacun saisit sa propre clé \(x-api-key: …\)\./);
});

test("a key typed for a built-in connector that no longer opens is not said to be the one in use", async () => {
	const reach = { fetchFor: () => undefined, signInFetch: devSignInFetch(APP), now: Date.now };
	await withConnectors(reach, async ({ harness, host }) => {
		// Typed before CONNECTOR_KEY changed: the deployment's key would be used, and there is none here.
		const key = sealer(randomBytes(32)).seal("typed-key", keyPurpose("web"));
		await harness.commit(async (tx) => {
			(await tx.doc(Catalog)).builtIn.web = { key };
		}, context);
		await host.refresh(harness, context);
		assert.equal(host.keyOf("web"), "none");
	});
});

test("a built-in connector says that its server refused its key or is out, and is ready once its server answers", async (t) => {
	/** What the web's own server answers now: nothing at all, a refusal, no tool, or its tools. */
	let now: "down" | "refuses" | "refuses as Google" | "empty" | "answers" = "down";
	const sent: (string | null)[] = [];
	const elsewhere = globalThis.fetch;
	t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : input);
		if (url.host !== "mcp.exa.ai") {
			return elsewhere(input, init);
		}
		sent.push(new Headers(init?.headers).get("x-api-key"));
		if (now === "down") {
			throw new TypeError("fetch failed");
		}
		if (now === "refuses") {
			return new Response("Invalid API key", { status: 401 });
		}
		if (now === "refuses as Google") {
			const reason = { reason: "API_KEY_INVALID", domain: "googleapis.com" };
			const error = { code: 400, message: "API key not valid. Please pass a valid API key.", details: [reason] };
			return Response.json({ error }, { status: 400 });
		}
		const body = typeof init?.body === "string" ? (JSON.parse(init.body) as { id?: number; method?: string }) : {};
		if (body.id === undefined) {
			return new Response(null, { status: 202 });
		}
		const result =
			body.method === "initialize"
				? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "exa", version: "1" } }
				: { tools: now === "empty" ? [] : [{ name: "web_search_exa", inputSchema: { type: "object" } }] };
		return Response.json({ jsonrpc: "2.0", id: body.id, result });
	});
	t.mock.method(console, "error", () => undefined);
	const card = (main: string) =>
		/<li class="connector" id="connector-web">[\s\S]*?<\/li>/.exec(main)?.[0] ?? assert.fail();
	const says = (main: string) => ({
		badge: /<span class="status-badge"[^>]*>([^<]*)</.exec(card(main))?.[1],
		why: /role="alert">([^<]*)</.exec(card(main))?.[1],
	});
	const settings = async () =>
		(await agent.as(ANN).connectors.settings())
			.filter(({ connector }) => connector.id === "web")
			.map(({ available, unset }) => ({ available, unset: unset === true }));
	const typed = async (key: string) => says(await (await post(OWNER, "/connectors/built-in/web/key", { key })).text());

	assert.deepEqual(await settings(), [{ available: false, unset: true }], "no key yet");
	const tries = "Mamilou tries again at each change on this page.";
	assert.deepEqual(await typed("a-key"), {
		badge: "Not connected",
		why: `Mamilou could not reach the server, or it did not answer as an MCP server. ${tries}`,
	});
	assert.deepEqual(await settings(), [{ available: false, unset: false }], "it has one, and is out");
	for (const how of ["refuses", "refuses as Google"] as const) {
		now = how;
		assert.deepEqual(
			await typed("wrong-key"),
			{ badge: "Not connected", why: "The server refused that key: check it, and type it again." },
			how,
		);
	}
	const removed = await post(OWNER, "/connectors/built-in/web/key/remove", {});
	assert.deepEqual(says(await removed.text()), { badge: "Needs a key", why: undefined }, "what it refused is gone");
	now = "empty";
	assert.deepEqual(await typed("a-key"), { badge: "Not connected", why: `The server lists no tool. ${tries}` });

	// Any change tries again, as the page says, with the key typed last.
	now = "answers";
	sent.length = 0;
	assert.equal((await post(OWNER, "/connectors/built-in/maps/on", { on: "on" })).status, 204);
	assert.deepEqual([...new Set(sent)], ["a-key"]);
	const main = async () => (await createApp(agent).fetch(new Request("http://localhost/connectors/main"))).text();
	assert.deepEqual(says(await main()), { badge: "Ready", why: undefined });
	assert.deepEqual(await settings(), [{ available: true, unset: false }]);

	const without = await post(OWNER, "/connectors/built-in/web/key/remove", {});
	assert.deepEqual(says(await without.text()), { badge: "Needs a key", why: undefined });
});

test("an open connectors page is told of a change once it is kept, and again once it is in use", async () => {
	const catalog = agent.as(OWNER).catalog;
	let told = 0;
	const stop = agent.subscribeCatalog(() => {
		told += 1;
	});
	await catalog?.builtIn("maps", { on: false });
	assert.equal(told, 2);
	stop();
	await catalog?.builtIn("maps", { on: true });
	assert.equal(told, 2);
});

test("the connectors page's forms are always there, so a live update waits only while one holds something unsaved", async () => {
	const answer = await post(OWNER, "/connectors", words("Dictionary", DEV_MCP_ADDRESS));
	const review = await reviewOf(answer);
	const page = async (path: string) => (await createApp(agent).fetch(new Request(`http://localhost${path}`))).text();
	assert.match(await page(`/connectors/reviews/${review.id}`), /id="connector-review"[^>]* data-note-form/);
	assert.equal((await post(OWNER, `/connectors/reviews/${review.id}`, { sentence: "yours" })).status, 204);
	const main = await page("/connectors/main");
	assert.match(main, /Dictionary/);
	const forms = [...main.matchAll(/<form[^>]*>/g)].map(([form]) => form);
	assert.ok(forms.length >= 3, "a key, a connector's words and the add form at least");
	for (const form of forms) {
		assert.match(form, / data-live-form/);
		assert.doesNotMatch(form, /data-note-form/);
	}
});

test("the add form asks whose it is, the family's by default, once keys can be typed", async () => {
	const page = { sealing: true, builtIn: [], added: [], own: [] };
	const form = /<form[^>]*id="connector-add"[\s\S]*?<\/form>/.exec(
		await html(ConnectorsView({ page, language: "fr" })),
	);
	const out = form?.[0] ?? "";
	assert.match(out, /<legend class="choice-chips-label">À qui il est<\/legend>/);
	assert.match(out, /value="family" checked=""\/>À la famille<\/label>/);
	assert.match(out, /value="person"\/>À chacun<\/label>/);
	assert.match(out, />Sa propre connexion<span/);
	assert.match(out, />Sa propre clé<span/);
	assert.match(out, /Mot avant la clé[\s\S]*Par exemple Bearer\. Laisse-le vide pour envoyer la clé seule\./);
	for (const name of ["key", "ownKey", "clientSecret"]) {
		assert.match(out, new RegExp(`name="${name}" type="password"[^>]*autocomplete="off"`), name);
	}
	const choices = out.slice(out.indexOf('<fieldset class="choice-chips">'));
	assert.doesNotMatch(choices, /required/, "no field that may hide is required");

	const unsealed = await html(ConnectorsView({ page: { ...page, sealing: false }, language: "en" }));
	assert.doesNotMatch(unsealed, /name="whose"/, "without CONNECTOR_KEY, only the family's, with no key");
});

/** A catalog connector's setting in Settings, each person's as `personal` says. */
const setting = (id: string, personal?: ConnectorSetting["personal"]): ConnectorSetting => ({
	connector: { id, builtIn: false, label: id, about: "Words." },
	available: true,
	on: true,
	...(personal === undefined ? {} : { personal }),
});

/** The row of connector `id` in Settings `out`. */
const row = (out: string, id: string) =>
	new RegExp(
		`<div class="settings-row" id="settings-connector-${id}-row">[\\s\\S]*?(?=<div class="settings-row" |</div><p class="settings-note")`,
	).exec(out)?.[0] ?? "";

test("Settings says whose each connector is, and offers what each person's takes until they connected it", async () => {
	const viewer = {
		email: ANN,
		name: "Ann",
		connectors: [
			setting("family"),
			setting("signs", { signIn: true }),
			setting("types", { signIn: false, key: { header: "x-api-key" } }),
			setting("either", { signIn: true, key: { header: "x-api-key" } }),
			setting("keyed", { signIn: true, key: { header: "x-api-key" }, connected: "key" }),
			setting("signed", { signIn: true, connected: "signIn" }),
		],
	};
	const en = await html(SettingsDialog({ language: "en", theme: "system", viewer }));
	const connect = /hx-post="\/settings\/connectors\/[^/]+\/connect"/;
	const keyForm = /hx-post="\/settings\/connectors\/[^/]+\/key"/;

	assert.match(row(en, "family"), /<p>The family’s\.<\/p>/);
	assert.match(row(en, "family"), /role="switch"/);
	assert.doesNotMatch(row(en, "family"), keyForm);

	assert.match(row(en, "signs"), /<p>Each person’s\.<\/p><p>Sign in with your own account to use it/);
	assert.match(row(en, "signs"), connect);
	assert.doesNotMatch(row(en, "signs"), keyForm);

	assert.match(row(en, "types"), /<p>Type your own key to use it in your private conversations/);
	assert.doesNotMatch(row(en, "types"), connect, "no Connect for one that takes a key alone");
	assert.doesNotMatch(row(en, "types"), /role="switch"/, "no switch until connected");
	assert.match(row(en, "types"), /<label class="sr-only" for="settings-connector-types-key">Your key<\/label>/);
	assert.match(row(en, "types"), /type="password" name="key" required="" maxlength="8000" autocomplete="off"/);

	assert.match(row(en, "either"), /Sign in with your own account, or type your own key, to use it/);
	assert.match(row(en, "either"), connect);
	assert.match(row(en, "either"), keyForm);

	assert.match(row(en, "keyed"), /<p>Connected with your own key\.<\/p>/);
	assert.match(row(en, "keyed"), /hx-post="\/settings\/connectors\/keyed\/disconnect"/);
	assert.match(row(en, "keyed"), /role="switch"/);
	assert.doesNotMatch(row(en, "keyed"), keyForm);
	assert.match(row(en, "signed"), /<p>Connected with your own account\.<\/p>/);

	const fr = await html(SettingsDialog({ language: "fr", theme: "system", viewer }));
	assert.match(row(fr, "family"), /<p>À la famille\.<\/p>/);
	assert.match(row(fr, "types"), /<p>À chacun\.<\/p><p>Saisis ta propre clé pour t’en servir/);
	assert.match(row(fr, "types"), />Ta clé<\/label>/);
	assert.match(row(fr, "keyed"), /<p>Connecté avec ta propre clé\.<\/p>/);
});

test("a person saves their own key in Settings: a refused one is said in place in their language, a kept one connects, and Disconnect forgets it", async () => {
	const me = agent.as(OWNER);
	const ann = agent.as(ANN);
	assert.ok(me.catalog);
	const review = await reviewOf(
		await post(OWNER, "/connectors", {
			...words("Ann's words", DEV_KEY_ADDRESS),
			whose: "person",
			personalKey: "on",
			keyHeader: "Authorization",
			prefix: "Bearer",
			ownKey: "owner-key",
		}),
	);
	const id = await me.catalog.confirm(OWNER, review.id, { modes: {}, sentence: "yours" });
	const connected = async () =>
		(await ann.connectors.settings()).find(({ connector }) => connector.id === id)?.personal?.connected;
	assert.equal(await connected(), undefined, "the owner's key is theirs alone");
	const own = await html(
		SettingsDialog({
			language: "en",
			theme: "system",
			viewer: { email: ANN, name: "Ann", connectors: await ann.connectors.settings() },
		}),
	);
	assert.doesNotMatch(row(own, id), /\/connect"/, "no Connect: it takes no sign-in");
	assert.match(
		row(own, id),
		new RegExp(
			`hx-post="/settings/connectors/${id}/key" hx-target="#settings-connector-${id}-row" hx-swap="outerHTML"`,
		),
	);

	for (const [language, said] of [
		["en", /The server refused that key: check it, and type it again\./],
		["fr", /Le serveur a refusé cette clé : vérifie-la, puis saisis-la de nouveau\./],
	] as const) {
		const answer = await post(ANN, `/settings/connectors/${id}/key`, { key: DEV_KEY_REFUSED }, language);
		assert.equal(answer.status, 200, "said in place, not a failure");
		const out = await answer.text();
		assert.match(out, new RegExp(`^<div class="settings-row" id="settings-connector-${id}-row">`));
		assert.match(out, /<p class="w-full text-xs text-destructive" id="[^"]+-refused" role="alert">/);
		assert.match(out, said);
		assert.match(out, /aria-invalid="true"/);
		assert.doesNotMatch(out, new RegExp(DEV_KEY_REFUSED), "the key typed is not drawn back");
		assert.equal(await connected(), undefined, "nothing kept");
	}

	// One no header can carry: the form has the key alone, so its words name no header.
	const unfit = await post(ANN, `/settings/connectors/${id}/key`, { key: "ann…" });
	assert.match(await unfit.text(), />That key cannot be used: check it, and type it again\.<\/p>/);

	const saved = await post(ANN, `/settings/connectors/${id}/key`, { key: "ann-key" });
	assert.equal(saved.status, 200);
	const out = await saved.text();
	assert.match(out, /<p>Connected with your own key\.<\/p>/);
	assert.match(out, new RegExp(`hx-post="/settings/connectors/${id}/disconnect"`));
	assert.match(out, /role="switch"/);
	assert.doesNotMatch(out, /ann-key|role="alert"/);
	assert.match(
		out,
		new RegExp(`<details id="settings-connector-${id}-modes" class="notes-fold w-full">`),
		"their modes",
	);
	assert.equal(await connected(), "key");

	const disconnected = await post(ANN, `/settings/connectors/${id}/disconnect`, {});
	assert.equal(disconnected.status, 204);
	assert.equal(disconnected.headers.get("hx-refresh"), "true");
	assert.equal(await connected(), undefined, "Disconnect forgot the key");
});

/** The select of tool `tool`'s own mode on connector `id` in `out`, with its options. */
const modeSelect = (out: string, id: string, tool: string) =>
	new RegExp(`<select id="settings-connector-${id}-mode-${tool}"[\\s\\S]*?</select>`).exec(out)?.[0] ?? "";

/** The options of a select, as `value:label`, the selected one marked `*`. */
const options = (select: string) =>
	[...select.matchAll(/<option value="([^"]+)"( selected="")?>([^<]*)<\/option>/g)].map(
		([, value, selected, label]) => `${selected === undefined ? "" : "*"}${value}:${label}`,
	);

test("Settings offers a person their own modes once they connected one each person's, from the administrator's to stricter", async () => {
	const tools = (id: string): OwnToolMode[] => [
		{ name: `mcp__${id}__lookup_word`, label: "Look up a word", owner: "always", applies: "always" },
		{ name: `mcp__${id}__save_word`, label: "Save a word", owner: "ask", own: "never", applies: "never" },
		// The administrator made it stricter since than theirs: theirs no longer applies.
		{ name: `mcp__${id}__send_postcard`, label: "Send a postcard", owner: "ask", own: "auto", applies: "ask" },
	];
	const viewer = {
		email: ANN,
		name: "Ann",
		connectors: [
			setting("family"),
			setting("types", { signIn: false, key: { header: "x-api-key" } }),
			setting("keyed", { signIn: false, key: { header: "x-api-key" }, connected: "key" }),
		],
		modes: { family: tools("family"), types: tools("types"), keyed: tools("keyed") },
	};
	const en = await html(SettingsDialog({ language: "en", theme: "system", viewer }));
	assert.doesNotMatch(row(en, "family"), /-modes"/, "a family connector's modes are the administrator's alone");
	assert.doesNotMatch(row(en, "types"), /-modes"/, "not before they connected it");
	assert.match(
		row(en, "keyed"),
		/<details id="settings-connector-keyed-modes" class="notes-fold w-full">[\s\S]*?<span>Your modes<\/span>[\s\S]*?Make its tools stricter for you alone: the stricter of your mode and the administrator’s applies\./,
	);
	const lookup = modeSelect(en, "keyed", "mcp__keyed__lookup_word");
	assert.deepEqual(options(lookup), [
		"*administrator:The administrator’s (Always)",
		"auto:Auto",
		"ask:Ask",
		"never:Never",
	]);
	assert.match(lookup, /aria-label="Mode of Look up a word"/);
	assert.match(
		lookup,
		/hx-post="\/settings\/connectors\/keyed\/modes" hx-vals="\{&quot;tool&quot;:&quot;mcp__keyed__lookup_word&quot;\}"/,
	);
	assert.match(lookup, /hx-target="closest li" hx-swap="outerHTML"/);
	assert.deepEqual(options(modeSelect(en, "keyed", "mcp__keyed__save_word")), [
		"administrator:The administrator’s (Ask)",
		"ask:Ask",
		"*never:Never",
	]);
	assert.deepEqual(options(modeSelect(en, "keyed", "mcp__keyed__send_postcard")), [
		"*administrator:The administrator’s (Ask)",
		"ask:Ask",
		"never:Never",
	]);

	const fr = await html(SettingsDialog({ language: "fr", theme: "system", viewer }));
	assert.match(
		row(fr, "keyed"),
		/<span>Tes modes<\/span>[\s\S]*?le plus strict de ton mode et de celui de l’administrateur s’applique\./,
	);
	assert.deepEqual(options(modeSelect(fr, "keyed", "mcp__keyed__lookup_word")), [
		"*administrator:Celui de l’administrateur (Toujours)",
		"auto:Auto",
		"ask:Demander",
		"never:Jamais",
	]);
});

test("a person makes a tool stricter for themselves in Settings: its line answers in place, and a looser mode or a family connector is refused and said in their language", async () => {
	const me = agent.as(OWNER);
	const ann = agent.as(ANN);
	assert.ok(me.catalog);
	const review = await reviewOf(
		await post(OWNER, "/connectors", {
			...words("Mode words", DEV_KEY_ADDRESS),
			whose: "person",
			personalKey: "on",
			keyHeader: "Authorization",
			prefix: "Bearer",
			ownKey: "owner-key",
		}),
	);
	const id = await me.catalog.confirm(OWNER, review.id, { modes: {}, sentence: "yours" });
	const lookup = `mcp__${id}__lookup_word`;
	const save = `mcp__${id}__save_word`;
	await me.catalog.setMode(lookup, "always");
	await me.catalog.setMode(save, "ask");
	const theirs = async (tool: string) => (await ann.connectors.modes(id)).find(({ name }) => name === tool);
	const line = async (body: Record<string, string>, language: Language = "en") => {
		const answer = await post(ANN, `/settings/connectors/${id}/modes`, body, language);
		assert.equal(answer.status, 200, "said in place, not a failure");
		return answer.text();
	};

	// Connected, their Settings has their modes.
	assert.equal((await post(ANN, `/settings/connectors/${id}/key`, { key: "ann-key" })).status, 200);
	const page = await createApp(agent, { identify: async () => ANN }).fetch(new Request("http://localhost/"));
	assert.match(await page.text(), new RegExp(`<details id="settings-connector-${id}-modes"`), "in the page's Settings");

	const asked = await line({ tool: lookup, mode: "ask" });
	assert.match(asked, /^<li class="connector-tool flex-wrap">/);
	assert.deepEqual(options(asked), [
		"administrator:The administrator’s (Always)",
		"auto:Auto",
		"*ask:Ask",
		"never:Never",
	]);
	assert.doesNotMatch(asked, /role="alert"/);
	assert.deepEqual(await theirs(lookup), {
		name: lookup,
		label: "Look up a word",
		owner: "always",
		own: "ask",
		applies: "ask",
	});
	assert.deepEqual(options(await line({ tool: lookup, mode: "administrator" })).slice(0, 1), [
		"*administrator:The administrator’s (Always)",
	]);
	assert.equal((await theirs(lookup))?.own, undefined, "back to the administrator's");

	// A select of before the administrator made it Ask, or no mode at all: refused, with what is offered now.
	const looser: Record<string, string>[] = [
		{ tool: save, mode: "auto" },
		{ tool: save },
		{ tool: save, mode: "sometimes" },
	];
	for (const [language, said] of [
		["en", "Choose a mode at least as strict as the administrator’s."],
		["fr", "Choisis un mode au moins aussi strict que celui de l’administrateur."],
	] as const) {
		for (const body of looser) {
			const refused = await line(body, language);
			assert.match(
				refused,
				new RegExp(`<p class="w-full text-xs text-destructive" id="[^"]+-refused" role="alert">${said}</p>`),
			);
			assert.match(refused, /aria-invalid="true"/);
			assert.deepEqual(
				options(refused).map((option) => option.split(":")[0]),
				["*administrator", "ask", "never"],
			);
			assert.equal((await theirs(save))?.own, undefined, "nothing kept");
		}
	}
	const gone = await line({ tool: `mcp__${id}__no_such_tool`, mode: "never" });
	assert.match(
		gone,
		/^<li class="connector-tool"><p [^>]*role="alert">This tool is no longer one of the connector’s\.<\/p><\/li>$/,
	);

	// The family's own words, whose modes are the administrator's alone.
	const family = await me.catalog.confirm(
		OWNER,
		(await reviewOf(await post(OWNER, "/connectors", words("Family mode words", DEV_MCP_ADDRESS)))).id,
		{ modes: {}, sentence: "yours" },
	);
	for (const [language, said] of [
		["en", "This connector is the family’s: its tools’ modes are the administrator’s alone."],
		["fr", "Ce connecteur est à la famille : les modes de ses outils sont ceux de l’administrateur seulement."],
	] as const) {
		const answer = await post(
			ANN,
			`/settings/connectors/${family}/modes`,
			{ tool: `mcp__${family}__lookup_word`, mode: "never" },
			language,
		);
		assert.equal(answer.status, 200);
		const refused = await answer.text();
		assert.match(refused, new RegExp(`role="alert">${said}</p></li>$`));
		assert.doesNotMatch(refused, /<select/);
	}
});
