// The app's clocks on a Harness that has nothing else, closed and opened again as a deploy or a crash does: the times
// missed meanwhile, and what a run that breaks leaves on its schedule.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { awaitWithContext, BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { fakeClock } from "./fake-clock.ts";
import { until } from "./until.ts";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-clocks-"));
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { clocks } = await import("../src/agent/clocks.ts");
const { buildModels } = await import("../src/agent/models.ts");
const { addSchedule, ruleOf, ScheduleRuns, Schedules } = await import("../src/agent/schedules.ts");
const { openDatabase } = await import("../src/agent/threads.ts");

type ClockHost = Parameters<typeof clocks>[0];

const PARIS = "Europe/Paris";
const pathOf = (name: string) => join(process.env.DATA_DIR ?? "", `${name}.sqlite`);

/** The app's clocks started on the database `name`, at `at`; `host` is what the test changes of what they run. */
async function start(name: string, at: string, host: Partial<ClockHost> = {}) {
	const clock = fakeClock(Date.parse(at));
	const Clock = clocks({
		timeZone: PARIS,
		now: clock.now,
		jobs: [],
		conversationFor: async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
		run: async () => ({ state: "answered" }),
		settle: async (_tx, _input, outcome) => outcome.text,
		notify: async () => {},
		...host,
	});
	const registry = createRegistry();
	registry.install(Clock.extension);
	const { storage } = await openDatabase(pathOf(name));
	const { now, setTimer } = clock;
	const reports: string[] = [];
	const harness = await Harness.open(
		storage,
		{ models: buildModels().models, registry, now, setTimer, onReport: ({ kind }) => reports.push(kind) },
		context,
	);
	await Clock.startClocks(harness, context);
	harness.resume();
	return {
		clock,
		/** What Pi Durable reported, by kind. */
		reports,
		close: () => harness.close(context),
		/** Adds a schedule that runs every day at 07:30, as a person's approval does; its clock is asleep once done. */
		async add() {
			await harness.commit(async (tx) => {
				const rule = ruleOf({ repeat: "daily", time: "07:30" });
				const fields = { title: "Morning", prompt: "What is on today?", rule, family: false };
				await Clock.arm(tx, addSchedule(await tx.doc(Schedules), fields, "me@localhost", now()));
			}, context);
			await until(async () => {
				const { items } = await harness.commit((tx) => tx.scanTasks({ status: "sleeping" }, 1), context);
				return items.length === 1;
			}, "the clock asleep");
		},
		/** Its runs, latest first: when each was due, and how it went. */
		runs: async () =>
			((await harness.snapshot(ScheduleRuns, "1", context))?.runs ?? []).map(
				({ due, state }) => `${new Date(due).toISOString().slice(0, 16)} ${state}`,
			),
	};
}

test("after a long stop, the latest time due runs if it is not too late, and the times before are skipped", async () => {
	const daily = (days: number) => new Date(Date.parse("2027-01-11T06:30:00Z") + days * 86_400_000).toISOString();
	const line = (day: number, state: string) => `${daily(day).slice(0, 16)} ${state}`;
	for (const missed of [1, 19, 20, 45]) {
		const name = `long-stop-${missed}`;
		const before = await start(name, "2027-01-11T05:00:00Z");
		await before.add();
		await before.close();
		// Half an hour after the time due that day: every day since the first was missed.
		const after = await start(name, daily(missed).replace("06:30", "07:00"));
		try {
			await until(async () => (await after.runs())[0]?.endsWith("answered") === true, "the latest run");
			const skipped = Array.from({ length: Math.min(missed, 19) }, (_, back) => line(missed - 1 - back, "skipped"));
			assert.deepEqual(await after.runs(), [line(missed, "answered"), ...skipped]);
		} finally {
			await after.close();
		}
	}
});

test("a run whose work throws has failed, and tells whom it concerns", async (t) => {
	const logged = t.mock.method(console, "error", () => {});
	const told: string[] = [];
	const app = await start("throws", "2027-01-11T05:00:00Z", {
		run: async () => {
			throw new Error("the run broke");
		},
		notify: async (_input, outcome) => {
			told.push(outcome.state);
		},
	});
	try {
		await app.add();
		app.clock.advance(Date.parse("2027-01-11T06:30:00Z"));
		await until(() => told.length > 0, "the run's end");
		assert.deepEqual(await app.runs(), ["2027-01-11T06:30 failed"]);
		assert.deepEqual(told, ["failed"]);
		assert.match(String(logged.mock.calls[0]?.arguments[1]), /the run broke/);
	} finally {
		await app.close();
	}
});

test("a run whose end could not be kept has failed from the next start on", async () => {
	const settle: ClockHost["settle"] = async () => {
		throw new Error("the disk is full");
	};
	const first = await start("unkept", "2027-01-11T05:00:00Z", { settle });
	await first.add();
	first.clock.advance(Date.parse("2027-01-11T06:30:00Z"));
	await until(() => first.reports.includes("task_faulted"), "the end of the run's task");
	assert.deepEqual(await first.runs(), ["2027-01-11T06:30 running"]);
	await first.close();
	const second = await start("unkept", "2027-01-11T06:31:00Z");
	try {
		assert.deepEqual(await second.runs(), ["2027-01-11T06:30 failed"]);
	} finally {
		await second.close();
	}
});

test("a run the app stopped in the middle goes on at the next start, and one it stopped too often has failed", async () => {
	const begun: string[] = [];
	const host: Partial<ClockHost> = {
		run: (_input, runContext) => {
			begun.push("begun");
			return awaitWithContext(new Promise(() => {}), runContext);
		},
	};
	const first = await start("stops", "2027-01-11T05:00:00Z", host);
	await first.add();
	first.clock.advance(Date.parse("2027-01-11T06:30:00Z"));
	await until(() => begun.length === 1, "the run");
	await first.close();
	const second = await start("stops", "2027-01-11T06:31:00Z", host);
	await until(() => begun.length === 2, "the run again");
	assert.deepEqual(await second.runs(), ["2027-01-11T06:30 running"]);
	await second.close();

	// What five crashes in a row leave: Pi Durable ends such a task (`restartLimit`) rather than run it once more.
	const db = new DatabaseSync(pathOf("stops"));
	db.exec("UPDATE tasks SET record = json_set(record, '$.restarts', 5) WHERE kind = 'app.schedule-run'");
	db.close();
	const third = await start("stops", "2027-01-11T06:32:00Z", host);
	try {
		assert.deepEqual(await third.runs(), ["2027-01-11T06:30 failed"], "it says so at once, not from the next start");
		await until(() => third.reports.includes("task_faulted"), "the end of the run's task");
		assert.equal(begun.length, 2);
	} finally {
		await third.close();
	}
});
