// Configuration: where the database lives, which port and interface the app listens on, and which models it runs.
import "./instance.ts";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { buildModels } from "../src/agent/build-models.ts";

const appDir = fileURLToPath(new URL("..", import.meta.url));
const text = (name: string) => readFileSync(join(appDir, name), "utf8");

let loads = 0;
/** A fresh copy of the module, read with these variables set (or unset, for `undefined`). */
async function configWith(values: Record<string, string | undefined>) {
	const saved = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
	const apply = (next: Record<string, string | undefined>) => {
		for (const [name, value] of Object.entries(next)) {
			if (value === undefined) {
				delete process.env[name];
			} else {
				process.env[name] = value;
			}
		}
	};
	apply(values);
	try {
		loads += 1;
		return (await import(`../src/config.ts?load=${loads}`)).config;
	} finally {
		apply(saved);
	}
}

test("without DATA_DIR the database lives in the app's own data folder", async () => {
	const config = await configWith({ DATA_DIR: undefined });
	assert.equal(config.dataDir, join(appDir, "data"));
	assert.equal(config.databasePath, join(appDir, "data", "app.sqlite"));
	assert.equal((await configWith({ DATA_DIR: " " })).dataDir, join(appDir, "data"), "set to nothing is not set");
});

test("a relative DATA_DIR is read from the current directory, an absolute one as given", async () => {
	assert.equal((await configWith({ DATA_DIR: "tmp/mamilou-data" })).dataDir, resolve("tmp/mamilou-data"));
	assert.equal((await configWith({ DATA_DIR: "/srv/mamilou" })).dataDir, "/srv/mamilou");
});

test("PORT is a whole number from 0 to 65535, and anything else stops the start", async () => {
	assert.equal((await configWith({ PORT: undefined })).port, 8080);
	assert.equal((await configWith({ PORT: "0" })).port, 0);
	assert.equal((await configWith({ PORT: "3000" })).port, 3000);
	for (const value of ["", "abc", "80.5", "-1", "65536"]) {
		await assert.rejects(configWith({ PORT: value }), /PORT must be a whole number/, value);
	}
});

test("TZ is an IANA time zone, Europe/Paris unless set, and a misspelt one stops the start", async () => {
	assert.equal((await configWith({})).timeZone, "Europe/Paris");
	assert.equal((await configWith({ TZ: "America/Montreal" })).timeZone, "America/Montreal");
	assert.equal((await configWith({ TZ: " " })).timeZone, "Europe/Paris");
	await assert.rejects(configWith({ TZ: "Europe/Pariss" }), /TZ must be an IANA time zone/);
});

test("MODELS parses into named entries and the entry of each role, guard and light falling back to default", async () => {
	const models = {
		cheap: { model: "fireworks/<cheap>", thinking: "low" },
		precise: { model: "anthropic/<precise>", thinking: "high" },
		frontier: { model: "openai/<frontier>" },
	};
	const full = await configWith({
		MODELS: JSON.stringify({ models, default: "precise", guard: "frontier", light: "cheap" }),
	});
	assert.deepEqual(
		{ ...full.models, models: { ...full.models.models } },
		{
			models: { ...models, frontier: { model: "openai/<frontier>", thinking: "max" } },
			default: "precise",
			guard: "frontier",
			light: "cheap",
		},
	);
	const fallback = await configWith({ MODELS: JSON.stringify({ models, default: "precise" }) });
	assert.equal(fallback.models.guard, "precise");
	assert.equal(fallback.models.light, "precise");
});

test("without MODELS the faux model is every role, thinking at max", async () => {
	for (const value of [undefined, " "]) {
		assert.deepEqual((await configWith({ MODELS: value })).models, {
			models: { faux: { model: "faux/faux-1", thinking: "max" } },
			default: "faux",
			guard: "faux",
			light: "faux",
		});
	}
});

test("MODELS that is not JSON of its shape, or whose roles name no entry, stops the start", async () => {
	const main = { main: { model: "anthropic/<model-id>" } };
	const refusals: [unknown, RegExp][] = [
		["{models:", /MODELS must be JSON/],
		[[], /MODELS must be an object whose "models" maps a name to each model/],
		[{ default: "main" }, /MODELS must be an object whose "models"/],
		[{ models: main, default: "main", fallback: "main" }, /MODELS has "fallback", which is none of models/],
		[{ models: { main: "anthropic/<model-id>" }, default: "main" }, /MODELS entry "main" must be \{"model"/],
		[{ models: { main: { model: "anthropic/<model-id>", thinking: 3 } }, default: "main" }, /entry "main" must be/],
		[{ models: { main: { model: "anthropic/<model-id>", temperature: 0 } }, default: "main" }, /entry "main" must/],
		[{ models: main }, /MODELS must name its "default" entry/],
		[{ models: main, default: "other" }, /MODELS "default" must name an entry of "models", got "other"/],
		[{ models: main, default: "main", guard: "judge" }, /MODELS "guard" must name an entry of "models", got "judge"/],
		[{ models: main, default: "main", light: "toString" }, /MODELS "light" must name an entry/],
	];
	for (const [value, message] of refusals) {
		const text = typeof value === "string" ? value : JSON.stringify(value);
		await assert.rejects(configWith({ MODELS: text }), message, text);
	}
});

test("an entry may be named __proto__ like any other", async () => {
	const parsed = await configWith({ MODELS: '{"models":{"__proto__":{"model":"faux/faux-1"}},"default":"__proto__"}' });
	assert.deepEqual(Object.entries(parsed.models.models), [["__proto__", { model: "faux/faux-1", thinking: "max" }]]);
	assert.equal(parsed.models.light, "__proto__");
});

/** No voice setting, and no key for one, but those given. */
const noVoice = { TRANSCRIPTION: undefined, SPEECH: undefined, VOICE_TEST_KEY: undefined };
const FIREWORKS = "https://audio-prod.us-virginia-1.direct.fireworks.ai/v1";
const transcriptionOf = (setting: Record<string, unknown>) => JSON.stringify(setting);

test("TRANSCRIPTION and SPEECH parse with the key their keyVariable names, and unset there is neither", async () => {
	const none = await configWith(noVoice);
	assert.equal(none.transcription, undefined);
	assert.equal(none.speech, undefined);
	assert.equal((await configWith({ ...noVoice, TRANSCRIPTION: " ", SPEECH: "" })).transcription, undefined);
	const set = await configWith({
		...noVoice,
		VOICE_TEST_KEY: " test-key ",
		TRANSCRIPTION: transcriptionOf({
			baseUrl: `${FIREWORKS}/`,
			model: "whisper-v3",
			keyVariable: "VOICE_TEST_KEY",
			pricePerMinute: 0.0015,
		}),
		SPEECH: JSON.stringify({
			baseUrl: "https://api.openai.com/v1",
			model: "tts-1",
			voice: "alloy",
			keyVariable: "VOICE_TEST_KEY",
			pricePerMillionCharacters: 15,
		}),
	});
	assert.deepEqual(set.transcription, {
		baseUrl: FIREWORKS,
		model: "whisper-v3",
		keyVariable: "VOICE_TEST_KEY",
		key: "test-key",
		pricePerMinute: 0.0015,
	});
	assert.deepEqual(set.speech, {
		baseUrl: "https://api.openai.com/v1",
		model: "tts-1",
		voice: "alloy",
		keyVariable: "VOICE_TEST_KEY",
		key: "test-key",
		pricePerMillionCharacters: 15,
	});
	const selfHosted = await configWith({
		...noVoice,
		TRANSCRIPTION: transcriptionOf({ baseUrl: "http://whisper:8000/v1", model: "whisper", pricePerMinute: 0 }),
	});
	assert.deepEqual(selfHosted.transcription, {
		baseUrl: "http://whisper:8000/v1",
		model: "whisper",
		pricePerMinute: 0,
	});
});

test("a voice setting's baseUrl is https, or http only to a loopback or private host", async () => {
	const at = (baseUrl: string) =>
		configWith({ ...noVoice, TRANSCRIPTION: transcriptionOf({ baseUrl, model: "whisper-1", pricePerMinute: 0.006 }) });
	for (const baseUrl of [
		"http://whisper:8000/v1",
		"http://localhost:8000/v1",
		"http://127.0.0.1:9000",
		"http://10.0.0.5/v1",
		"http://192.168.1.20:8000/v1",
		"http://[::1]:8000/v1",
		"http://whisper.internal/v1",
	]) {
		assert.equal((await at(baseUrl)).transcription?.baseUrl, baseUrl.replace(/\/$/, ""), baseUrl);
	}
	for (const [baseUrl, message] of [
		["http://api.openai.com/v1", /TRANSCRIPTION "baseUrl" must be https, or http only to a loopback or private host/],
		["http://8.8.8.8/v1", /must be https, or http only to a loopback or private host, got http to "8.8.8.8"$/],
		["ftp://files.example.org/v1", /TRANSCRIPTION "baseUrl" must be an absolute https URL/],
		["api.openai.com/v1", /must be an absolute https URL/],
		["https://user:pass@api.example.org/v1", /must have no user name, password, query or fragment/],
		["https://api.example.org/v1?key=k", /must have no user name, password, query or fragment/],
	] as const) {
		await assert.rejects(at(baseUrl), message, baseUrl);
	}
});

test("a voice setting that is not JSON of its shape, or whose key variable is unset, stops the start", async () => {
	const transcription = { baseUrl: FIREWORKS, model: "whisper-v3", pricePerMinute: 0.0015 };
	const speech = {
		baseUrl: "https://api.openai.com/v1",
		model: "tts-1",
		voice: "alloy",
		pricePerMillionCharacters: 15,
	};
	const refusals: [string, unknown, RegExp][] = [
		["TRANSCRIPTION", "{baseUrl:", /: TRANSCRIPTION must be JSON$/],
		["TRANSCRIPTION", [], /TRANSCRIPTION must be a JSON object of baseUrl, model, keyVariable, pricePerMinute/],
		["TRANSCRIPTION", { ...transcription, language: "fr" }, /TRANSCRIPTION has "language", which is none of/],
		["TRANSCRIPTION", { ...transcription, model: undefined }, /TRANSCRIPTION "model" must be a text$/],
		["TRANSCRIPTION", { ...transcription, model: " " }, /TRANSCRIPTION "model" must be a text$/],
		["TRANSCRIPTION", { ...transcription, baseUrl: 3 }, /TRANSCRIPTION "baseUrl" must be a text$/],
		[
			"TRANSCRIPTION",
			{ ...transcription, pricePerMinute: undefined },
			/"pricePerMinute" must be a price in US dollars/,
		],
		["TRANSCRIPTION", { ...transcription, pricePerMinute: "0.006" }, /"pricePerMinute" must be a price/],
		["TRANSCRIPTION", { ...transcription, pricePerMinute: -1 }, /"pricePerMinute" must be a price/],
		["TRANSCRIPTION", { ...transcription, keyVariable: 1 }, /"keyVariable" must be a text, or left out/],
		["TRANSCRIPTION", { ...transcription, keyVariable: "fireworks_key" }, /"keyVariable" must be the name of the/],
		["TRANSCRIPTION", { ...transcription, keyVariable: "VOICE_TEST_KEY" }, /names VOICE_TEST_KEY, which is not set/],
		["SPEECH", { ...speech, voice: undefined }, /SPEECH "voice" must be a text$/],
		["SPEECH", { ...speech, pricePerMinute: 15 }, /SPEECH has "pricePerMinute", which is none of/],
		["SPEECH", { ...speech, pricePerMillionCharacters: null }, /SPEECH "pricePerMillionCharacters" must be a price/],
		["SPEECH", { ...speech, keyVariable: "VOICE_TEST_KEY" }, /SPEECH "keyVariable" names VOICE_TEST_KEY/],
	];
	for (const [name, value, message] of refusals) {
		const text = typeof value === "string" ? value : JSON.stringify(value);
		await assert.rejects(configWith({ ...noVoice, VOICE_TEST_KEY: " ", [name]: text }), message, text);
	}
});

test("no voice setting's error quotes a key, wherever it was pasted", async () => {
	// Shaped as OpenAI's and Fireworks's keys are; a key in capitals alone would pass for a variable's name.
	const secrets = ["sk-proj-Abc123secret", "fw_3ZsecretKey9"];
	const base = { baseUrl: FIREWORKS, model: "whisper-v3", pricePerMinute: 0.0015 };
	for (const secret of secrets) {
		const mistakes = [
			secret,
			`{"baseUrl": "${FIREWORKS}", "key": ${secret}}`,
			JSON.stringify({ ...base, keyVariable: secret }),
			JSON.stringify({ ...base, baseUrl: `https://key:${secret}@api.example.org/v1` }),
			JSON.stringify({ ...base, baseUrl: `https://api.example.org/v1?key=${secret}` }),
			JSON.stringify({ ...base, baseUrl: `http://api.example.org/v1#${secret}` }),
			JSON.stringify({ ...base, baseUrl: `http://api.example.org/${secret}/v1` }),
			JSON.stringify({ ...base, baseUrl: secret }),
			JSON.stringify({ ...base, model: secret, pricePerMinute: undefined }),
		];
		for (const mistake of mistakes) {
			await assert.rejects(
				configWith({ ...noVoice, VOICE_TEST_KEY: secret, TRANSCRIPTION: mistake }),
				(error: Error) => !error.message.includes(secret),
				mistake,
			);
		}
	}
});

test("the app listens on loopback unless HOST says otherwise", async () => {
	assert.equal((await configWith({ HOST: undefined })).host, "127.0.0.1");
	assert.equal((await configWith({ HOST: "" })).host, "127.0.0.1", "Node listens on every interface for an empty one");
	assert.equal((await configWith({ HOST: "0.0.0.0" })).host, "0.0.0.0");
});

/** No sandbox variable set, but those given. */
const noSandbox = {
	SPRITES_TOKEN: undefined,
	SPRITE_NAME: undefined,
	DOCKER_SOCKET: undefined,
	SANDBOX_IMAGE: undefined,
	SANDBOX_NAME: undefined,
};

test("a Sprites token needs the name of this database's own Sprite, and without a token or a socket there is no sandbox", async () => {
	assert.equal((await configWith({ ...noSandbox, SPRITE_NAME: "mamilou" })).sandbox, undefined);
	assert.equal((await configWith({ ...noSandbox, SPRITES_TOKEN: " " })).sandbox, undefined);
	assert.equal((await configWith({ ...noSandbox, SANDBOX_NAME: "mamilou" })).sandbox, undefined);
	assert.deepEqual((await configWith({ ...noSandbox, SPRITES_TOKEN: " token ", SPRITE_NAME: " mamilou " })).sandbox, {
		kind: "sprite",
		token: "token",
		name: "mamilou",
	});
	await assert.rejects(configWith({ ...noSandbox, SPRITES_TOKEN: "token" }), /SPRITE_NAME must name/);
});

test("Docker's socket picks the local sandbox, with its image and name, and the Sprite and Docker together stop the start", async () => {
	assert.deepEqual((await configWith({ ...noSandbox, DOCKER_SOCKET: " /var/run/docker.sock " })).sandbox, {
		kind: "docker",
		socket: "/var/run/docker.sock",
		image: "mamilou-sandbox:latest",
		name: "mamilou",
	});
	assert.deepEqual(
		(
			await configWith({
				...noSandbox,
				DOCKER_SOCKET: "/run/user/1000/docker.sock",
				SANDBOX_IMAGE: "registry.example/sandbox:1",
				SANDBOX_NAME: "mamilou-dev",
			})
		).sandbox,
		{ kind: "docker", socket: "/run/user/1000/docker.sock", image: "registry.example/sandbox:1", name: "mamilou-dev" },
	);
	await assert.rejects(
		configWith({ ...noSandbox, SPRITES_TOKEN: "token", SPRITE_NAME: "mamilou", DOCKER_SOCKET: "/var/run/docker.sock" }),
		/SPRITES_TOKEN and DOCKER_SOCKET each pick where commands run: set one/,
	);
	await assert.rejects(
		configWith({ ...noSandbox, DOCKER_SOCKET: "unix:///var/run/docker.sock" }),
		/DOCKER_SOCKET is the path of Docker's unix socket/,
	);
	for (const name of ["-mamilou", "mamilou dev", "x".repeat(41)]) {
		await assert.rejects(
			configWith({ ...noSandbox, DOCKER_SOCKET: "/var/run/docker.sock", SANDBOX_NAME: name }),
			/SANDBOX_NAME must be/,
			name,
		);
	}
});

/** No sign-in variable set: a local instance. */
const noSignIn = {
	SIGN_IN: undefined,
	ACCESS_TEAM: undefined,
	ACCESS_AUD: undefined,
	IDENTITY_HEADER: undefined,
	TRUSTED_PROXIES: undefined,
	FAMILY: undefined,
	OWNER_EMAIL: undefined,
};

test("the owner's address is how Wikimedia reaches whoever runs the app, and anything but one stops the start", async () => {
	const none = noSignIn;
	assert.equal((await configWith(none)).wikimediaContact, undefined, "the local owner's address reaches nobody");
	assert.equal((await configWith({ ...none, OWNER_EMAIL: " " })).wikimediaContact, undefined);
	const set = await configWith({ ...none, OWNER_EMAIL: " Family@Example.org " });
	assert.equal(set.wikimediaContact, "family@example.org");
	assert.equal(set.ownerEmail, "family@example.org");
	for (const value of [
		"Famille Martin",
		"family@example.org\r\nX-Other: 1",
		"(family@example.org)",
		"élise@example.org",
		"https://example.org/mamilou",
		"a@b@example.org",
	]) {
		await assert.rejects(configWith({ ...none, OWNER_EMAIL: value }), /OWNER_EMAIL must be an email address/, value);
	}
});

test("a calendar key needs the calendar's ID and must be a service account's key, which an error never quotes", async () => {
	const key = JSON.stringify({
		client_email: "c@p.iam.gserviceaccount.com",
		private_key: "-----BEGIN PRIVATE KEY-----\nx",
	});
	const calendar = (
		await configWith({ GOOGLE_CALENDAR_KEY: key, GOOGLE_CALENDAR_ID: " family@group.calendar.google.com " })
	).googleCalendar;
	assert.deepEqual(calendar, {
		calendarId: "family@group.calendar.google.com",
		clientEmail: "c@p.iam.gserviceaccount.com",
		privateKey: "-----BEGIN PRIVATE KEY-----\nx",
	});
	assert.equal(
		(await configWith({ GOOGLE_CALENDAR_KEY: undefined, GOOGLE_CALENDAR_ID: "x" })).googleCalendar,
		undefined,
	);
	await assert.rejects(configWith({ GOOGLE_CALENDAR_KEY: key, GOOGLE_CALENDAR_ID: undefined }), /GOOGLE_CALENDAR_ID/);
	await assert.rejects(
		configWith({ GOOGLE_CALENDAR_KEY: "secret-not-json", GOOGLE_CALENDAR_ID: "x" }),
		(error: Error) => /service account's JSON key/.test(error.message) && !error.message.includes("secret-not-json"),
	);
});

test("SIGN_IN=access checks Cloudflare Access with both its team and AUD tag, behind an owner the policy lets in", async () => {
	const none = noSignIn;
	const local = await configWith(none);
	assert.deepEqual(local.signIn, { mode: "local" });
	assert.equal(local.ownerEmail, "me@localhost", "locally every request is the owner's");
	const access = { ...none, SIGN_IN: "access", ACCESS_TEAM: "family", ACCESS_AUD: "tag" };
	const behind = await configWith({ ...access, OWNER_EMAIL: "Etienne@Example.org" });
	assert.deepEqual(behind.signIn, { mode: "access", team: "family", aud: "tag" });
	assert.equal(behind.ownerEmail, "etienne@example.org", "as Access gives it, in lower case");
	await assert.rejects(
		configWith({ ...access, ACCESS_AUD: undefined }),
		/SIGN_IN=access needs ACCESS_TEAM and ACCESS_AUD/,
	);
	await assert.rejects(
		configWith({ ...access, ACCESS_TEAM: undefined }),
		/SIGN_IN=access needs ACCESS_TEAM and ACCESS_AUD/,
	);
	await assert.rejects(configWith(access), /OWNER_EMAIL must name the owner's address/);
	await assert.rejects(
		configWith({ ...access, ACCESS_TEAM: "family.cloudflareaccess.com", OWNER_EMAIL: "e@example.org" }),
		/team's name/,
	);
	await assert.rejects(configWith({ ...none, OWNER_EMAIL: "etienne" }), /OWNER_EMAIL must be an email address/);
});

test("Access's variables without SIGN_IN stop the start rather than being guessed or ignored", async () => {
	for (const name of ["ACCESS_TEAM", "ACCESS_AUD"]) {
		await assert.rejects(
			configWith({ ...noSignIn, [name]: "family", OWNER_EMAIL: "e@example.org" }),
			new RegExp(`${name} goes with SIGN_IN=access: set SIGN_IN=access`),
		);
	}
	await assert.rejects(
		configWith({ ...noSignIn, ACCESS_TEAM: "family", ACCESS_AUD: "tag", OWNER_EMAIL: "e@example.org" }),
		/set SIGN_IN=access/,
	);
});

/** A header sign-in, complete. */
const header = {
	...noSignIn,
	SIGN_IN: "header",
	IDENTITY_HEADER: "Remote-Email",
	TRUSTED_PROXIES: "127.0.0.1, ::1, 10.0.0.0/8, fd7a:115c:a1e0::/48",
	OWNER_EMAIL: "Owner@Example.org",
};

test("SIGN_IN=header names its header, the proxies it trusts and the family, in lower case", async () => {
	const { signIn, ownerEmail } = await configWith({ ...header, FAMILY: " Alex@Example.org ,sam@example.org" });
	assert.equal(signIn.mode, "header");
	assert.equal(signIn.header, "Remote-Email");
	assert.deepEqual([...signIn.family], ["alex@example.org", "sam@example.org"]);
	assert.equal(ownerEmail, "owner@example.org");
	assert.equal(signIn.trustedProxies.check("127.0.0.1", "ipv4"), true);
	assert.equal(signIn.trustedProxies.check("10.20.30.40", "ipv4"), true);
	assert.equal(signIn.trustedProxies.check("fd7a:115c:a1e0::1", "ipv6"), true);
	assert.equal(signIn.trustedProxies.check("192.168.1.1", "ipv4"), false);
	assert.deepEqual([...(await configWith(header)).signIn.family], [], "the owner alone");
});

test("a sign-in missing one of its own variables stops the start", async () => {
	await assert.rejects(configWith({ ...header, IDENTITY_HEADER: undefined }), /SIGN_IN=header needs IDENTITY_HEADER/);
	await assert.rejects(configWith({ ...header, TRUSTED_PROXIES: " " }), /SIGN_IN=header needs IDENTITY_HEADER/);
	await assert.rejects(configWith({ ...header, OWNER_EMAIL: undefined }), /OWNER_EMAIL must name the owner's address/);
});

test("two sign-ins' variables together stop the start", async () => {
	await assert.rejects(
		configWith({ ...header, ACCESS_TEAM: "family" }),
		/ACCESS_TEAM goes with SIGN_IN=access, not SIGN_IN=header/,
	);
	await assert.rejects(
		configWith({ ...header, ACCESS_AUD: "tag" }),
		/ACCESS_AUD goes with SIGN_IN=access, not SIGN_IN=header/,
	);
	const access = {
		...noSignIn,
		SIGN_IN: "access",
		ACCESS_TEAM: "family",
		ACCESS_AUD: "tag",
		OWNER_EMAIL: "e@example.org",
	};
	for (const name of ["IDENTITY_HEADER", "TRUSTED_PROXIES"]) {
		await assert.rejects(
			configWith({ ...access, [name]: "x" }),
			new RegExp(`${name} goes with SIGN_IN=header, not SIGN_IN=access`),
		);
		await assert.rejects(
			configWith({ ...noSignIn, [name]: "x" }),
			new RegExp(`${name} goes with SIGN_IN=header: set SIGN_IN=header`),
		);
	}
});

test("FAMILY is header mode's alone, and stops the start beside Access or locally", async () => {
	const access = {
		...noSignIn,
		SIGN_IN: "access",
		ACCESS_TEAM: "family",
		ACCESS_AUD: "tag",
		OWNER_EMAIL: "e@example.org",
	};
	await assert.rejects(
		configWith({ ...access, FAMILY: "alex@example.org" }),
		/FAMILY goes with SIGN_IN=header, not SIGN_IN=access/,
	);
	await assert.rejects(configWith({ ...noSignIn, FAMILY: "alex@example.org" }), /FAMILY goes with SIGN_IN=header: set/);
});

test("a TRUSTED_PROXIES entry that is not an address or a CIDR range stops the start", async () => {
	for (const value of [
		"proxy.local",
		"10.0.0.0/33",
		"::/129",
		"10.0.0.0/8/1",
		"/8",
		"10.0.0.1,",
		"10.0.0.0/x",
		"10.0.0.0/-1",
	]) {
		await assert.rejects(
			configWith({ ...header, TRUSTED_PROXIES: value }),
			/TRUSTED_PROXIES must be addresses or CIDR ranges/,
			value,
		);
	}
});

test("a TRUSTED_PROXIES range of every address stops the start", async () => {
	for (const value of ["0.0.0.0/0", "::/0", "127.0.0.1,0.0.0.0/0"]) {
		await assert.rejects(configWith({ ...header, TRUSTED_PROXIES: value }), /not every address/, value);
	}
});

test("a FAMILY entry that is not an email address stops the start", async () => {
	for (const value of [
		"alex",
		"alex@example.org,,sam@example.org",
		"alex@example.org sam@example.org",
		"(alex)@example.org",
	]) {
		await assert.rejects(configWith({ ...header, FAMILY: value }), /FAMILY must be email addresses/, value);
	}
});

test("an IDENTITY_HEADER that is not a header's name stops the start", async () => {
	for (const value of ["Remote Email", "Remote-Email:", "Rémote"]) {
		await assert.rejects(
			configWith({ ...header, IDENTITY_HEADER: value }),
			/IDENTITY_HEADER must be a header's name/,
			value,
		);
	}
});

test("an unknown SIGN_IN stops the start", async () => {
	for (const value of ["oidc", "Access", "local"]) {
		await assert.rejects(configWith({ ...noSignIn, SIGN_IN: value }), /SIGN_IN must be access or header/, value);
	}
});

test("APP_URL is the app's https origin, http only on the loopback, and anything else stops the start", async () => {
	assert.equal((await configWith({ APP_URL: undefined })).appUrl, undefined);
	assert.equal((await configWith({ APP_URL: "https://mamilou.example.com/" })).appUrl, "https://mamilou.example.com");
	assert.equal((await configWith({ APP_URL: "http://127.0.0.1:8765" })).appUrl, "http://127.0.0.1:8765");
	for (const value of ["http://mamilou.example.com", "https://mamilou.example.com/app", "not a url"]) {
		await assert.rejects(configWith({ APP_URL: value }), /APP_URL must be/, value);
	}
});

test("CONNECTOR_KEY is 32 bytes in base64, and anything else stops the start", async () => {
	assert.equal((await configWith({ CONNECTOR_KEY: Buffer.alloc(32, 1).toString("base64") })).connectorKey?.length, 32);
	await assert.rejects(configWith({ CONNECTOR_KEY: Buffer.alloc(16).toString("base64") }), /CONNECTOR_KEY must be/);
});

const CONNECTOR_KEY = Buffer.alloc(32, 1).toString("base64");
const EMBED_TOKEN = "cliquet-embed-0123456789abcdef0123456789";

test("CLIQUET_URL with its embed token reaches the deployment's Cliquet, and without it there is none", async () => {
	const cliquet = { CLIQUET_URL: "http://cliquet:8080/", CLIQUET_EMBED_TOKEN: EMBED_TOKEN, CONNECTOR_KEY };
	assert.deepEqual((await configWith(cliquet)).cliquet, { url: "http://cliquet:8080", embedToken: EMBED_TOKEN });
	assert.equal(
		(await configWith({ ...cliquet, CLIQUET_URL: "https://cliquet.example.org" })).cliquet?.url,
		"https://cliquet.example.org",
	);
	// Leaving Cliquet out takes emptying its address alone: the token may stay in the compose file's .env.
	assert.equal((await configWith({ ...cliquet, CLIQUET_URL: "" })).cliquet, undefined);
	assert.equal((await configWith({ ...cliquet, CLIQUET_URL: undefined, CONNECTOR_KEY: undefined })).cliquet, undefined);
});

test("CLIQUET_URL is https, or http only to a private host, and needs its embed token and CONNECTOR_KEY", async () => {
	const cliquet = { CLIQUET_URL: "http://cliquet:8080", CLIQUET_EMBED_TOKEN: EMBED_TOKEN, CONNECTOR_KEY };
	for (const [values, message] of [
		[{ CLIQUET_URL: "http://cliquet.example.org" }, /CLIQUET_URL must be https, or http only to a loopback or private/],
		[{ CLIQUET_URL: "cliquet:8080" }, /CLIQUET_URL must be an absolute https URL/],
		[{ CLIQUET_URL: `http://x:${EMBED_TOKEN}@cliquet:8080` }, /CLIQUET_URL must have no user name, password/],
		[{ CLIQUET_EMBED_TOKEN: undefined }, /CLIQUET_EMBED_TOKEN must be set with CLIQUET_URL/],
		[{ CLIQUET_EMBED_TOKEN: "too-short" }, /CLIQUET_EMBED_TOKEN must be at least 32 characters/],
		[{ CLIQUET_EMBED_TOKEN: `${EMBED_TOKEN} with spaces` }, /CLIQUET_EMBED_TOKEN must be at least 32 characters/],
		[{ CONNECTOR_KEY: undefined }, /CONNECTOR_KEY must be set with CLIQUET_URL/],
	] as const) {
		await assert.rejects(
			configWith({ ...cliquet, ...values }),
			(error: Error) => message.test(error.message) && !error.message.includes(EMBED_TOKEN),
			JSON.stringify(values),
		);
	}
});

test("the assistant keeps the software's name unless ASSISTANT_NAME names her otherwise, and a name that is not one stops the start", async () => {
	assert.equal((await configWith({ ASSISTANT_NAME: undefined })).assistantName, undefined);
	assert.equal((await configWith({ ASSISTANT_NAME: " Claudine " })).assistantName, "Claudine");
	assert.equal((await configWith({ ASSISTANT_NAME: "Mamie Lou" })).assistantName, "Mamie Lou");
	for (const value of ["{assistant}", "x".repeat(41), "Ann<b>", " -dash"]) {
		await assert.rejects(configWith({ ASSISTANT_NAME: value }), /ASSISTANT_NAME must be a name/);
	}
});

test("the database is app.sqlite in DATA_DIR, whatever the assistant is called", async () => {
	const loaded = await configWith({ DATA_DIR: "/srv/data", ASSISTANT_NAME: "Claudine" });
	assert.equal(loaded.databasePath, "/srv/data/app.sqlite");
});

test(".env.example has a line for every setting compose.yaml reads", () => {
	const read = new Set([...text("compose.yaml").matchAll(/\$\{([A-Z_]+)/g)].map(([, name = ""]) => name));
	// Compose sets this one itself.
	read.delete("COMPOSE_PROJECT_NAME");
	const listed = new Set([...text(".env.example").matchAll(/^([A-Z_]+)=/gm)].map(([, name = ""]) => name));
	assert.ok(read.size > 20);
	assert.deepEqual([...read].filter((name) => !listed.has(name)).sort(), []);
});

test("on a tailnet, the app listens where Serve connects, and never on 127.0.0.1", () => {
	const host = parse(text("compose.yaml"), { merge: true }).services["app-tailscale"].environment.HOST;
	const serve = JSON.parse(text("docker/tailscale-serve.json"));
	assert.deepEqual(Object.values(serve.Web), [{ Handlers: { "/": { Proxy: `http://${host}:8080` } } }]);
	// A device that connects to the app's port on the tailnet's address comes out there, with a header of its own.
	assert.match(host, /^127\./);
	assert.notEqual(host, "127.0.0.1");
});

test("on a tailnet, the app and Tailscale share the network of a container that does nothing else", () => {
	const { services } = parse(text("compose.yaml"), { merge: true });
	const { "app-tailscale": app, tailscale, "tailscale-network": holder } = services;
	// On the network of Tailscale's own container, the app would lose it each time that one restarts.
	assert.equal(app.network_mode, "service:tailscale-network");
	assert.equal(tailscale.network_mode, "service:tailscale-network");
	assert.equal(holder.network_mode, undefined);
	assert.deepEqual(holder.command, ["sleep", "infinity"]);
	// Docker refuses a hostname on a container that joins another's network, so the holder has the machine's.
	assert.equal(holder.hostname, tailscale.environment.TS_HOSTNAME);
	assert.deepEqual([app.hostname, tailscale.hostname], [undefined, undefined]);
});

test("the models and the voices the site's guide says to copy are ones the app takes", async () => {
	const docs = join(appDir, "website", "docs");
	const keys = { MISTRAL_API_KEY: "a-key", OPENAI_API_KEY: "a-key" };
	const found = { MODELS: 0, TRANSCRIPTION: 0, SPEECH: 0 };
	for (const page of readdirSync(docs).filter((name) => name.endsWith(".md"))) {
		const lines = readFileSync(join(docs, page), "utf8").matchAll(/^\s*(MODELS|TRANSCRIPTION|SPEECH)='(.*)'$/gm);
		for (const [line, name = "", value] of lines) {
			const config = await configWith({ ...keys, [name]: value });
			found[name as keyof typeof found] += 1;
			// A model the pinned catalog doesn't have, or a level it doesn't think at, throws here.
			assert.doesNotThrow(() => buildModels(config.models), `${page}: ${line.trim()}`);
		}
	}
	assert.ok(found.MODELS >= 8 && found.TRANSCRIPTION >= 2 && found.SPEECH >= 2, JSON.stringify(found));
});
