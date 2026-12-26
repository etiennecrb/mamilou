// The calendar on Pi Durable, with the approvals and none of the app, as another assistant would put them together: a
// change waits for the person, writes what they saw and picked, once, and without the approvals writes nothing. The
// account it opens the family calendar with is its own: the one typed, sealed, else the deployment's.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { contentText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import type { Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { AskedCalls } from "../src/extensions/approvals/cards.ts";
import { allowed } from "../src/extensions/approvals/gate.ts";
import { calendarExtension } from "../src/extensions/calendar/calendar.ts";
import { CalendarAccount, calendarAccount } from "../src/extensions/calendar/calendar-account.ts";
import { calendarApprovals } from "../src/extensions/calendar/calendar-changes.ts";
import {
	ACCOUNT_KEY_MAX,
	CALENDAR_CREATE_TOOL,
	CALENDAR_DELETE_TOOL,
	CALENDAR_ID_MAX,
	CALENDAR_LIST_TOOL,
	outcomeOf,
} from "../src/extensions/calendar/calendar-model.ts";
import { type CalendarClient, CalendarError } from "../src/extensions/calendar/google-calendar.ts";
import { sealer } from "../src/shared/seal.ts";
import { alone } from "./alone-fixture.ts";
import { asking } from "./asking-fixture.ts";
import { until } from "./until.ts";

const SWIMMING = { title: "Swimming", start: "2030-05-06T18:00", end: "2030-05-06T19:00" };
const FAIR = { title: "Fair", start: "2030-05-11" };

/** A calendar kept here: what was written there, and a hold on the write of an event by its title. */
function fakeCalendar(hold: Record<string, Promise<void>> = {}) {
	const written: string[] = [];
	const client: CalendarClient = {
		list: async () => ({ events: [], more: false }),
		get: async (id) => {
			if (id !== "dentist") {
				throw new CalendarError("Not Found (HTTP 404)", 404);
			}
			const day = { date: "2030-05-07" };
			return { id, etag: '"1"', summary: "Dentist", start: day, end: { date: "2030-05-08" } };
		},
		insert: async ({ summary = "" }) => {
			written.push(`+ ${summary}`);
			await hold[summary];
			return { id: `made-${written.length}` };
		},
		patch: async (id) => ({ id }),
		remove: async (id, etag) => {
			written.push(`- ${id} ${etag}`);
		},
	};
	return { client, written };
}

/**
 * The calendar on `client`, its changes held by the approvals unless `gate` is false, and the cards. `disconnect` ends
 * the calendar's connection, and `uninstall` removes its tools, as the app does after it.
 */
async function family(client: CalendarClient, storage?: Storage, gate = true) {
	let connected: CalendarClient | undefined = client;
	const needs = { client: () => connected, timeZone: "Europe/Paris", allowed };
	const extension = calendarExtension(needs);
	const app = await asking([extension], calendarApprovals(needs), {
		gate,
		...(storage === undefined ? {} : { storage }),
	});
	return {
		...app,
		disconnect: () => {
			connected = undefined;
		},
		uninstall: () => app.registry.uninstall(extension),
	};
}

test("a change waits for a yes, then writes the events picked on its card alone, and the model hears the rest", async () => {
	const { client, written } = fakeCalendar();
	const app = await family(client);
	const shown = await app.card(CALENDAR_CREATE_TOOL, { events: [SWIMMING, FAIR] });
	assert.deepEqual(shown, { proposal: { action: "create", events: [SWIMMING, { ...FAIR, end: FAIR.start }] } });
	assert.deepEqual(written, []);
	// An event the card did not show is none.
	assert.equal(await app.decide(CALENDAR_CREATE_TOOL, "once", [1, 1, 7, -1]), "sent");
	assert.equal(await app.decide(CALENDAR_CREATE_TOOL, "once", [0]), "sent", "a second tap");
	const { text, details } = await app.result();
	assert.deepEqual(written, ["+ Fair"]);
	assert.equal(
		text,
		[
			"The person approved your proposal.",
			'The person did not approve adding "Swimming": leave it out.',
			'"Fair" is in the family calendar (id made-1).',
		].join("\n"),
	);
	assert.deepEqual(outcomeOf(details, [1], true)?.events, [
		{ title: "Swimming", result: "refused" },
		{ title: "Fair", result: "done", eventId: "made-1" },
	]);
	await app.close();
});

test("a deletion goes at the version its card showed, and a no, or a yes to none of it, changes nothing", async () => {
	for (const [answer, choice, gone] of [
		["once", [0], ['- dentist "1"']],
		["once", [], []],
		["once", undefined, []],
		["refuse", undefined, []],
	] as const) {
		const { client, written } = fakeCalendar();
		const app = await family(client);
		await app.card(CALENDAR_DELETE_TOOL, { eventId: "dentist" });
		assert.equal(
			await app.decide(CALENDAR_DELETE_TOOL, answer, choice === undefined ? undefined : [...choice]),
			"sent",
		);
		assert.equal((await app.result()).isError, gone.length === 0);
		assert.deepEqual(written, gone);
		await app.close();
	}
});

test("a wrong change is refused with its reason, and nobody is asked", async () => {
	const { client } = fakeCalendar();
	const app = await family(client);
	const { result } = await app.call(CALENDAR_DELETE_TOOL, { eventId: "gone" });
	assert.equal(result.isError, true);
	assert.equal(
		contentText(result.content),
		`The family calendar has no event gone: ${CALENDAR_LIST_TOOL} gives the ids.`,
	);
	assert.equal(await app.harness.snapshot(AskedCalls, app.root.id, context), undefined);
	await app.close();
});

test("without the approvals, a change writes nothing", async () => {
	const { client, written } = fakeCalendar();
	const app = await family(client, undefined, false);
	const { result } = await app.call(CALENDAR_CREATE_TOOL, { events: [FAIR] });
	assert.equal(result.isError, true);
	assert.match(contentText(result.content), /Nobody approved this change/);
	assert.deepEqual(written, []);
	await app.close();
});

test("a yes once the calendar is not connected any more changes nothing, and the card says so", async () => {
	const { client, written } = fakeCalendar();
	const app = await family(client);
	await app.card(CALENDAR_CREATE_TOOL, { events: [SWIMMING, FAIR] });
	app.disconnect();
	assert.equal(await app.decide(CALENDAR_CREATE_TOOL, "once", [1]), "sent");
	const { text, isError, details } = await app.result();
	assert.equal(isError, true);
	assert.equal(
		text,
		"The person approved your proposal, but the family calendar is not connected any more: nothing was changed.",
	);
	assert.deepEqual(outcomeOf(details, [1], true)?.events, [
		{ title: "Swimming", result: "refused" },
		{ title: "Fair", result: "failed", error: "the family calendar is not connected any more" },
	]);
	assert.deepEqual(written, []);
	await app.close();
});

test("a yes once the calendar's tools are gone changes nothing, and the card says so", async () => {
	const { client, written } = fakeCalendar();
	const app = await family(client);
	await app.card(CALENDAR_CREATE_TOOL, { events: [SWIMMING, FAIR] });
	app.uninstall();
	assert.equal(await app.decide(CALENDAR_CREATE_TOOL, "once", [1]), "sent");
	const { isError, details } = await app.result();
	assert.equal(isError, true);
	assert.deepEqual(outcomeOf(details, [1], true)?.events, [
		{ title: "Swimming", result: "refused" },
		{ title: "Fair", result: "failed" },
	]);
	assert.deepEqual(written, []);
	await app.close();
});

test("a stop while it writes keeps what was written, says the rest may be, and writes no more", async () => {
	const held = Promise.withResolvers<void>();
	const { client, written } = fakeCalendar({ Fair: held.promise });
	const app = await family(client);
	await app.card(CALENDAR_CREATE_TOOL, { events: [SWIMMING, FAIR, { ...FAIR, title: "Party" }] });
	await app.decide(CALENDAR_CREATE_TOOL, "once", [0, 1, 2]);
	await until(() => written.length === 2, "the second write");
	const stopped = app.root.abort(context);
	held.resolve();
	await stopped;
	const { details } = await app.result();
	assert.deepEqual(
		outcomeOf(details, [0, 1, 2], true)?.events.map(({ result }) => result),
		["done", "unknown", "unknown"],
	);
	assert.deepEqual(written, ["+ Swimming", "+ Fair"]);
	await app.close();
});

test("an app stopped while it writes never writes again, and the model reads that it may have written", async () => {
	const folder = mkdtempSync(join(tmpdir(), "alone-calendar-"));
	const stored = join(folder, "before");
	mkdirSync(stored);
	const held = Promise.withResolvers<void>();
	const { client, written } = fakeCalendar({ Fair: held.promise });
	try {
		const before = await family(client, await openNodeSqliteStorage(join(stored, "db.sqlite")));
		await before.card(CALENDAR_CREATE_TOOL, { events: [SWIMMING, FAIR] });
		await before.decide(CALENDAR_CREATE_TOOL, "once", [0, 1]);
		await until(() => written.length === 2, "the second write");
		cpSync(stored, join(folder, "after"), { recursive: true });

		const after = await family(client, await openNodeSqliteStorage(join(folder, "after", "db.sqlite")));
		after.answers([fauxAssistantMessage("Done.")]);
		after.harness.resume();
		const { text, details } = await after.result();
		assert.match(text, /interrupted and may have partially run/);
		assert.equal(outcomeOf(details, [0, 1], true)?.events[1]?.result, "unknown");
		assert.deepEqual(written, ["+ Swimming", "+ Fair"], "nothing is written again");
		held.resolve();
		await before.root.waitForIdle(context);
		await Promise.all([before.close(), after.close()]);
	} finally {
		rmSync(folder, { recursive: true });
	}
});

/** A service account's key, made up for these tests. */
const { privateKey } = generateKeyPairSync("rsa", {
	modulusLength: 2048,
	publicKeyEncoding: { type: "spki", format: "pem" },
	privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const keyOf = (email: string) =>
	JSON.stringify({ type: "service_account", client_email: email, private_key: privateKey });

const DEPLOYED = { clientEmail: "deployed@example.com", privateKey, calendarId: "deployed@example.com" };

/** The calendar's account on Pi Durable alone, its database at `path`, with what an owner does. */
async function accounts(
	path: string,
	{ deployed, key }: { deployed?: typeof DEPLOYED; key?: Uint8Array | undefined } = {},
) {
	const { harness } = await alone([], { storage: await openNodeSqliteStorage(path) });
	const sealing = key === undefined ? undefined : sealer(key);
	const account = calendarAccount({ deployed, sealer: sealing, timeZone: "Europe/Paris", allowed });
	return {
		account,
		keep: (typed: Parameters<typeof account.keep>[1]) => harness.commit((tx) => account.keep(tx, typed), context),
		connect: () => account.connect(harness, context),
		shown: () => account.shown(harness, context),
		stored: () => harness.snapshot(CalendarAccount, context),
		close: () => harness.close(context),
	};
}

/** The path of a new database, removed after the test. */
function newDatabase(t: { after(fn: () => void): void }): string {
	const dir = mkdtempSync(join(tmpdir(), "mamilou-calendar-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return join(dir, "app.sqlite");
}

test("the account typed opens the calendar, a new one replaces it, and without one the deployment's does", async (t) => {
	const path = newDatabase(t);
	const app = await accounts(path, { deployed: DEPLOYED, key: randomBytes(32) });
	const first = await app.connect();
	assert.ok(first);
	assert.deepEqual(await app.shown(), { key: "deployment", calendarId: undefined });
	assert.equal(await app.connect(), first, "the same extension while the account is the same");

	assert.equal(await app.keep({ value: ` ${keyOf("one@example.com")}\n`, calendarId: " one@example.com " }), undefined);
	const typed = await app.connect();
	assert.notEqual(typed, first);
	assert.deepEqual(await app.shown(), { key: "typed", calendarId: "one@example.com" });
	const one = (await app.stored())?.key?.data ?? "";
	assert.ok(one.length > 0 && !one.includes("PRIVATE KEY"));

	assert.equal(await app.keep({ value: keyOf("two@example.com"), calendarId: "two@example.com" }), undefined);
	assert.notEqual(await app.connect(), typed);
	assert.deepEqual(await app.shown(), { key: "typed", calendarId: "two@example.com" });
	const two = (await app.stored())?.key?.data ?? "";

	assert.equal(await app.keep(null), undefined);
	assert.ok(await app.connect());
	assert.deepEqual(await app.shown(), { key: "deployment", calendarId: undefined });
	await app.close();
	const db = new DatabaseSync(path, { readOnly: true });
	const revisions = db.prepare("SELECT content FROM document_revisions").all() as { content: string }[];
	db.close();
	assert.ok(revisions.length > 0);
	// A replaced key and a removed one are in none of them.
	assert.ok(!revisions.some(({ content }) => content.includes(one) || content.includes(two)));
});

test("without an account there is no calendar, and the one typed is still there after a restart, while its key opens", async (t) => {
	const path = newDatabase(t);
	const key = randomBytes(32);
	const app = await accounts(path, { key });
	assert.equal(await app.connect(), undefined);
	assert.equal(app.account.client(), undefined);
	assert.deepEqual(await app.shown(), { key: "none", calendarId: undefined });
	await app.keep({ value: keyOf("one@example.com"), calendarId: "one@example.com" });
	assert.equal(app.account.client(), undefined, "connected once the app says so");
	assert.ok(await app.connect());
	assert.ok(app.account.client());
	await app.close();

	const again = await accounts(path, { key });
	assert.ok(await again.connect());
	assert.deepEqual(await again.shown(), { key: "typed", calendarId: "one@example.com" });
	await again.close();

	// Another key to seal with, or none: the account typed opens no more, and the deployment's, if any, is used.
	const said = t.mock.method(console, "error", () => {});
	for (const [other, deployed] of [
		[randomBytes(32), DEPLOYED],
		[undefined, DEPLOYED],
		[randomBytes(32), undefined],
	] as const) {
		const app = await accounts(path, { ...(deployed && { deployed }), key: other });
		assert.equal((await app.connect()) !== undefined, deployed !== undefined);
		assert.deepEqual(await app.shown(), {
			key: deployed === undefined ? "none" : "deployment",
			calendarId: "one@example.com",
		});
		await app.close();
	}
	assert.equal(said.mock.callCount(), 3);
});

test("what is no account is refused and leaves the one before, as is any account with nothing to seal it", async (t) => {
	const path = newDatabase(t);
	const app = await accounts(path, { key: randomBytes(32) });
	await app.keep({ value: keyOf("one@example.com"), calendarId: "one@example.com" });
	const before = await app.stored();
	const good = keyOf("two@example.com");
	for (const typed of [
		{ value: "", calendarId: "two@example.com" },
		{ value: "not a key", calendarId: "two@example.com" },
		{ value: '{"client_email":"two@example.com"}', calendarId: "two@example.com" },
		{ value: good + " ".repeat(10) + "x".repeat(ACCOUNT_KEY_MAX), calendarId: "two@example.com" },
		{ value: good },
		{ value: good, calendarId: "  " },
		{ value: good, calendarId: "x".repeat(CALENDAR_ID_MAX + 1) },
	]) {
		assert.equal(await app.keep(typed), "badKey");
	}
	assert.deepEqual(await app.stored(), before);
	await app.close();

	const unsealed = await accounts(newDatabase(t));
	assert.equal(await unsealed.keep({ value: "not a key", calendarId: "two@example.com" }), "badKey");
	assert.equal(await unsealed.keep({ value: good, calendarId: "two@example.com" }), "noConnectorKey");
	assert.equal(await unsealed.keep(null), undefined);
	await unsealed.close();
});
