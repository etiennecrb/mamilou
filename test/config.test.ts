// Configuration: where the database lives, which port and interface the app listens on.
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const appDir = fileURLToPath(new URL("..", import.meta.url));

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

test("conversations think at max unless THINKING_LEVEL says otherwise", async () => {
	assert.equal((await configWith({ THINKING_LEVEL: undefined })).thinkingLevel, "max");
	assert.equal((await configWith({ THINKING_LEVEL: "low" })).thinkingLevel, "low");
});

test("the app listens on loopback unless HOST says otherwise", async () => {
	assert.equal((await configWith({ HOST: undefined })).host, "127.0.0.1");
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

test("the owner's address is how Wikimedia reaches whoever runs the app, and anything but one stops the start", async () => {
	const none = { OWNER_EMAIL: undefined, ACCESS_TEAM: undefined, ACCESS_AUD: undefined };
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

test("Cloudflare Access is checked with both its team and AUD tag, behind an owner the policy lets in", async () => {
	const none = { ACCESS_TEAM: undefined, ACCESS_AUD: undefined, OWNER_EMAIL: undefined };
	const local = await configWith(none);
	assert.equal(local.access, undefined);
	assert.equal(local.ownerEmail, "me@localhost", "locally, without Access, every request is the owner's");
	const behind = await configWith({ ACCESS_TEAM: "family", ACCESS_AUD: "tag", OWNER_EMAIL: "Etienne@Example.org" });
	assert.deepEqual(behind.access, { team: "family", aud: "tag" });
	assert.equal(behind.ownerEmail, "etienne@example.org", "as Access gives it, in lower case");
	await assert.rejects(configWith({ ...none, ACCESS_TEAM: "family" }), /ACCESS_TEAM and ACCESS_AUD go together/);
	await assert.rejects(configWith({ ...none, ACCESS_AUD: "tag" }), /ACCESS_TEAM and ACCESS_AUD go together/);
	await assert.rejects(configWith({ ACCESS_TEAM: "family", ACCESS_AUD: "tag", OWNER_EMAIL: undefined }), /OWNER_EMAIL/);
	await assert.rejects(
		configWith({ ...none, ACCESS_TEAM: "family.cloudflareaccess.com", ACCESS_AUD: "tag" }),
		/team's name/,
	);
	await assert.rejects(configWith({ ...none, OWNER_EMAIL: "etienne" }), /OWNER_EMAIL must be an email address/);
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
