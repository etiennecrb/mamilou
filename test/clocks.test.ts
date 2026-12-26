// The routines' clocks, beside the app's own jobs, on a Harness that has nothing else, closed and opened again as a
// deploy or a crash does: the times missed meanwhile, a change of time zone, and what a run that breaks leaves on its
// routine.

import "./instance.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { awaitWithContext, BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, Harness } from "@earendil-works/pi-durable";
import { buildModels } from "../src/agent/build-models.ts";
import { startClocks } from "../src/agent/startup.ts";
import { openDatabase } from "../src/extensions/conversations/threads.ts";
import { jobClocks } from "../src/extensions/jobs/clocks.ts";
import { type RunWork, routineClocks } from "../src/extensions/routines/routine-clock.ts";
import { ruleOf } from "../src/extensions/routines/routine-rules.ts";
import { addRoutine, RoutineRuns, Routines } from "../src/extensions/routines/routines.ts";
import { fakeClock } from "./fake-clock.ts";
import { until } from "./until.ts";

const PARIS = "Europe/Paris";
const pathOf = (name: string) => join(process.env.DATA_DIR ?? "", `${name}.sqlite`);

/** The clocks started on the database `name`, at `at`, in `timeZone`; `work` is what the test changes of what they do of a run. */
async function start(
	name: string,
	at: string,
	{ timeZone = PARIS, ...work }: Partial<RunWork> & { timeZone?: string } = {},
) {
	const clock = fakeClock(Date.parse(at));
	const jobs = jobClocks({ jobs: [], claim: async () => {} });
	const Clock = routineClocks({ timeZone, now: clock.now, home: jobs.home }, () => ({
		conversationFor: async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
		run: async () => ({ state: "answered" }),
		settle: async (_tx, _input, { text }) => (text === undefined ? {} : { text }),
		notify: async () => {},
		...work,
	}));
	const registry = createRegistry();
	registry.install(jobs.extension);
	registry.install(defineExtension({ name: "routines", tasks: Clock.tasks }));
	const { storage } = await openDatabase(pathOf(name));
	const { now, setTimer } = clock;
	const reports: string[] = [];
	const harness = await Harness.open(
		storage,
		{ models: buildModels().models, registry, now, setTimer, onReport: ({ kind }) => reports.push(kind) },
		context,
	);
	await startClocks(harness, jobs, Clock);
	harness.resume();
	/** Waits until the routine's own clock sleeps until a time to come, and returns that time. */
	async function asleep(): Promise<number> {
		let due = 0;
		await until(async () => {
			const own = (await harness.snapshot(Routines, context))?.routines[0]?.clock;
			const { items } = await harness.commit((tx) => tx.scanTasks({ status: "sleeping" }, 10), context);
			const task = items.find((candidate) => candidate.id === own);
			due = (task?.state.status === "sleeping" ? task.state.until : undefined) ?? 0;
			return due > now();
		}, "the routine's clock asleep");
		return due;
	}
	return {
		clock,
		/** What Pi Durable reported, by kind. */
		reports,
		close: () => harness.close(context),
		/** Adds a routine, every day at 07:30 unless said, as a person's approval does; its clock is asleep once done. */
		async add(rule = ruleOf({ repeat: "daily", time: "07:30" })) {
			await harness.commit(async (tx) => {
				const fields = { title: "Morning", prompt: "What is on today?", rule, family: false };
				await Clock.arm(tx, addRoutine(await tx.doc(Routines), fields, "me@localhost", now()));
			}, context);
			await asleep();
		},
		asleep,
		/** Its runs, latest first: when each was due, and how it went. */
		runs: async () =>
			((await harness.snapshot(RoutineRuns, "1", context))?.runs ?? []).map(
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

test("a routine keeps its hour in the family's new time zone after a change of TZ", async () => {
	const before = await start("moved", "2027-01-11T10:00:00Z");
	await before.add();
	await before.close();
	const after = await start("moved", "2027-01-11T10:01:00Z", { timeZone: "America/New_York" });
	try {
		// 07:30 in Paris is no time of the routine's any more, 07:30 in New York is: its new clock, beside the old one.
		assert.equal(await after.asleep(), Date.parse("2027-01-11T12:30:00Z"));
		after.clock.advance(Date.parse("2027-01-11T12:30:00Z"));
		await until(async () => (await after.runs()).length > 0, "the first run");
		after.clock.advance(Date.parse("2027-01-12T06:30:00Z"));
		await sleep(100);
		after.clock.advance(Date.parse("2027-01-12T12:30:00Z"));
		await until(async () => (await after.runs())[0]?.startsWith("2027-01-12T12:30") === true, "the next run");
		await until(async () => (await after.runs())[0]?.endsWith("answered") === true, "its end");
		assert.deepEqual(await after.runs(), ["2027-01-12T12:30 answered", "2027-01-11T12:30 answered"]);
	} finally {
		await after.close();
	}
});

test("a run whose time is past in the new time zone is not lost to a change of TZ: it runs when it would have, or late", async () => {
	// Every day at 07:30, 06:30 UTC in Paris. The app stops at 06:00 UTC, then starts again in the new zone.
	const starts = [
		// 07:30 was 05:30 UTC in Helsinki: today's run is still to come, or a quarter of an hour late, or far too late.
		["Europe/Helsinki", "06:01", ["2027-01-13T05:30 answered", "2027-01-12T06:30 answered"]],
		["Europe/Helsinki", "06:45", ["2027-01-13T05:30 answered", "2027-01-12T06:30 answered"]],
		["Europe/Helsinki", "13:00", ["2027-01-13T05:30 answered", "2027-01-12T06:30 skipped"]],
		// It is 07:30 UTC in London: today's run waits for it, once.
		["Europe/London", "06:45", ["2027-01-13T07:30 answered", "2027-01-12T07:30 answered"]],
	] as const;
	for (const [index, [timeZone, at, runs]] of starts.entries()) {
		const before = await start(`moved-late-${index}`, "2027-01-12T06:00:00Z");
		await before.add();
		await before.close();
		const after = await start(`moved-late-${index}`, `2027-01-12T${at}:00Z`, { timeZone });
		try {
			// Its clock goes from one run to the next, until today's and tomorrow's are there.
			let due = await after.asleep();
			while ((await after.runs()).length < 2) {
				after.clock.advance(due);
				due = await after.asleep();
			}
			await until(async () => (await after.runs()).every((run) => !run.endsWith("running")), "their end");
			assert.deepEqual(await after.runs(), runs, `${timeZone} at ${at}`);
		} finally {
			await after.close();
		}
	}
});

test("a routine for once whose time a change of TZ leaves behind still runs, when it would have", async () => {
	const before = await start("once", "2027-01-11T10:00:00Z");
	await before.add(ruleOf({ repeat: "once", date: "2027-01-12", time: "08:00" }));
	await before.close();
	// 08:00 on the 12th was an hour ago in Auckland, and is eleven hours away in Paris.
	const after = await start("once", "2027-01-11T20:00:00Z", { timeZone: "Pacific/Auckland" });
	try {
		after.clock.advance(Date.parse("2027-01-12T07:00:00Z"));
		await until(async () => (await after.runs())[0]?.endsWith("answered") === true, "the run");
		assert.deepEqual(await after.runs(), ["2027-01-12T07:00 answered"]);
	} finally {
		await after.close();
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
	const settle: RunWork["settle"] = async () => {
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
	const host: Partial<RunWork> = {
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
	db.exec("UPDATE tasks SET record = json_set(record, '$.restarts', 5) WHERE kind = 'routines.run'");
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
