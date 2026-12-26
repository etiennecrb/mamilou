// The app's own jobs on Pi Durable alone, without the app: each runs when it is next due, once, and a start arms only
// those that have no clock yet.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import { jobClocks } from "../src/extensions/jobs/clocks.ts";
import { alone } from "./alone-fixture.ts";
import { fakeClock } from "./fake-clock.ts";
import { until } from "./until.ts";

const HOUR = 3_600_000;

test("on their own, the app's jobs run at their time, from one conversation the app claims", async () => {
	const clock = fakeClock(10 * HOUR);
	const ran: number[] = [];
	const claimed: ConversationId[] = [];
	const jobs = jobClocks({
		jobs: [
			{
				name: "hourly",
				next: (after) => (Math.floor(after / HOUR) + 1) * HOUR,
				run: async (_tx, now) => {
					ran.push(Math.floor(now / HOUR));
				},
			},
		],
		claim: async (_tx, id) => {
			claimed.push(id);
		},
	});
	const { harness, close } = await alone([jobs.extension], { now: clock.now, setTimer: clock.setTimer });
	const tasks = async (conversationId: ConversationId) =>
		(await harness.commit((tx) => tx.scanTasks({ conversationId }, 10), context)).items;
	/** What a start does: the home, then a clock for each job without one. */
	const start = async () => {
		const home = await jobs.openHome(harness, context);
		await harness.commit(async (tx) => {
			const starting = jobs.starting();
			for (const task of (await tx.scanTasks({ conversationId: home }, 10)).items) {
				starting.see(task);
			}
			await starting.arm(tx);
		}, context);
		return home;
	};
	try {
		const home = await start();
		harness.resume();
		const asleep = async () => (await tasks(home))[0]?.state.status === "sleeping";
		await until(asleep, "the job's clock asleep");
		assert.equal(await start(), home);
		assert.deepEqual(claimed, [home], "made and claimed once");
		assert.equal((await tasks(home)).length, 1, "a job with a clock gets no second one");
		assert.deepEqual(ran, []);
		for (const hour of [11, 14]) {
			clock.advance(hour * HOUR);
			await until(async () => ran.at(-1) === hour && (await asleep()), `the run of ${hour}:00`);
		}
		assert.deepEqual(ran, [11, 14], "the hours it slept through are not caught up");
	} finally {
		await close();
	}
});
