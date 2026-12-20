// The pages of a connector the family's or each person's: the owner's add form says whose it is and posts only the
// fields of that choice, the owner signs in first only when the review waits for it, the connectors page, a review and
// Settings say whose each connector is, and a person types their own key in Settings, kept when the server takes it
// and refused in place otherwise. No key typed is ever drawn back. The faux servers (`dev-mcp.ts`) answer: the one at
// DEV_KEY_ADDRESS takes any key but DEV_KEY_REFUSED.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-connector-pages-"));
process.env.CONNECTOR_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.APP_URL = "http://127.0.0.1:8765";
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { openAgent } = await import("../src/agent/agent.ts");
const { createApp } = await import("../src/server/app.tsx");
const { DEV_KEY_ADDRESS, DEV_KEY_REFUSED, DEV_MCP_ADDRESS, DEV_SIGN_IN_ADDRESS } = await import(
	"../src/agent/dev-mcp.ts"
);
const { ConnectorsView, ReviewView } = await import("../src/ui/connectors.tsx");
const { SettingsDialog } = await import("../src/ui/settings.tsx");
type ConnectorSetting = import("../src/agent/connectors.ts").ConnectorSetting;
type AddedRow = import("../src/agent/catalog.ts").AddedRow;
type Review = import("../src/agent/catalog.ts").Review;
type Language = import("../src/i18n.ts").Language;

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
async function reviewOf(answer: Response): Promise<Review> {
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

/** An added connector's row on the owner's page, each person's as `rest` says. */
const added = (id: string, rest: Partial<AddedRow>): AddedRow => ({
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

test("the add form asks whose it is, the family's by default, once keys can be typed", async () => {
	const page = { sealing: true, builtIn: [], added: [], own: [] };
	const form = /<form[^>]*id="connector-add"[\s\S]*?<\/form>/.exec(
		await html(ConnectorsView({ page, language: "fr" })),
	);
	const out = form?.[0] ?? "";
	assert.match(out, /<legend class="schedule-chips-label">À qui il est<\/legend>/);
	assert.match(out, /value="family" checked=""\/>À la famille<\/label>/);
	assert.match(out, /value="person"\/>À chacun<\/label>/);
	assert.match(out, />Sa propre connexion<span/);
	assert.match(out, />Sa propre clé<span/);
	assert.match(out, /Mot avant la clé[\s\S]*Par exemple Bearer\. Laisse-le vide pour envoyer la clé seule\./);
	for (const name of ["key", "ownKey", "clientSecret"]) {
		assert.match(out, new RegExp(`name="${name}" type="password"[^>]*autocomplete="off"`), name);
	}
	const choices = out.slice(out.indexOf('<fieldset class="schedule-chips">'));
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
	const en = await html(SettingsDialog({ next: "/", language: "en", theme: "system", viewer }));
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

	const fr = await html(SettingsDialog({ next: "/", language: "fr", theme: "system", viewer }));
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
			next: "/",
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

	const saved = await post(ANN, `/settings/connectors/${id}/key`, { key: "ann-key" });
	assert.equal(saved.status, 200);
	const out = await saved.text();
	assert.match(out, /<p>Connected with your own key\.<\/p>/);
	assert.match(out, new RegExp(`hx-post="/settings/connectors/${id}/disconnect"`));
	assert.match(out, /role="switch"/);
	assert.doesNotMatch(out, /ann-key|role="alert"/);
	assert.equal(await connected(), "key");

	const disconnected = await post(ANN, `/settings/connectors/${id}/disconnect`, {});
	assert.equal(disconnected.status, 204);
	assert.equal(disconnected.headers.get("hx-refresh"), "true");
	assert.equal(await connected(), undefined, "Disconnect forgot the key");
});
