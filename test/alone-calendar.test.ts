// The calendar on Pi Durable, with the approvals and none of the app, as another assistant would put them together: a
// change waits for the person, writes what they saw and picked, once, and without the approvals writes nothing.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { contentText, type JsonObject } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { AskedCalls } from "../src/extensions/approvals/cards.ts";
import { type Decisions, decisions } from "../src/extensions/approvals/decisions.ts";
import { allowed, approvalGate } from "../src/extensions/approvals/gate.ts";
import { calendarExtension } from "../src/extensions/calendar/calendar.ts";
import { calendarApprovals } from "../src/extensions/calendar/calendar-changes.ts";
import {
	CALENDAR_CREATE_TOOL,
	CALENDAR_DELETE_TOOL,
	CALENDAR_LIST_TOOL,
	outcomeOf,
} from "../src/extensions/calendar/calendar-model.ts";
import { type CalendarClient, CalendarError } from "../src/extensions/calendar/google-calendar.ts";
import { alone } from "./alone-fixture.ts";
import { until } from "./until.ts";

const ANN = "ann@family";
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

/** The calendar on `client`, its changes held by the approvals unless `gate` is false, and the cards. */
async function family(client: CalendarClient, storage?: Storage, gate = true) {
	const needs = { client: () => client, timeZone: "Europe/Paris", allowed };
	const extension = calendarExtension(needs);
	const rules = calendarApprovals(needs);
	let cards: Decisions;
	const approvals = approvalGate({
		tools: extension.tools ?? [],
		rules,
		mode: () => "always",
		asksWhen: () => undefined,
		ownMode: () => undefined,
		allowedHere: async () => false,
		judge: async () => undefined,
		asked: (call) => cards.asked(call),
	});
	const app = await alone(gate ? [extension, approvals] : [extension], storage === undefined ? {} : { storage });
	cards = decisions({
		harness: app.harness,
		now: () => 7,
		rules,
		withheld: async () => false,
		allowTool: async () => {},
		answered: () => {},
	});
	return {
		...app,
		/** The card of the call `ask` makes, once it is open: what it shows. */
		async card(tool: string, args: JsonObject): Promise<JsonObject | undefined> {
			app
				.send([
					fauxAssistantMessage(fauxToolCall(tool, args, { id: "change" }), { stopReason: "toolUse" }),
					fauxAssistantMessage("Done."),
				])
				.catch(() => {});
			await until(async () => (await cards.open(app.root.id)).has("change"), "the card");
			return (await app.harness.snapshot(AskedCalls, app.root.id, context))?.calls.change?.details;
		},
		decide: (tool: string, answer: "once" | "refuse", choice?: JsonValue) =>
			cards.decide(app.root, "change", tool, answer, choice, ANN),
		/** What the call gave, once the turn is over. */
		async result() {
			await app.root.waitForIdle(context);
			const { items } = await app.root.entries({ order: "ascending" }, 50, undefined, context);
			const [result] = items.flatMap(({ model }) => model ?? []).filter((message) => message.role === "toolResult");
			assert.ok(result?.role === "toolResult");
			return { text: contentText(result.content), isError: result.isError, details: result.details };
		},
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
