import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fakeClock } from "./fake-clock.ts";

const START = Date.parse("2027-01-11T05:00:00Z");
const DUE = Date.parse("2027-01-11T06:30:00Z");

test("a jump of the clock fires what falls due, and a timer set a moment late still fires a moment after", async () => {
	const clock = fakeClock(START);
	const fired: string[] = [];
	const background = { background: true };
	clock.setTimer(() => fired.push("due"), DUE - clock.now() - 1, background);
	// The Harness reads the time, then sets the timer: a millisecond may pass between the two.
	clock.setTimer(() => fired.push("a moment late"), DUE - clock.now() + 1, background);
	clock.setTimer(() => fired.push("an hour later"), DUE - clock.now() + 3_600_000, background);
	const stopped = clock.setTimer(() => fired.push("stopped"), DUE - clock.now() - 1, background);
	stopped?.();
	await sleep(20);
	assert.deepEqual(fired, []);

	clock.advance(DUE);
	assert.ok(clock.now() >= DUE && clock.now() < DUE + 1000);
	await sleep(50);
	assert.deepEqual(fired, ["due", "a moment late"]);

	clock.advance(DUE + 3_600_000);
	await sleep(50);
	assert.deepEqual(fired, ["due", "a moment late", "an hour later"]);
});
