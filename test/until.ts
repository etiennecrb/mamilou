// How the tests wait for what the app does on its own: a turn answered, a clock woken, a notification sent.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

/** Waits for `check` to hold, for at most ten seconds; `what` names it in the failure. */
export async function until(check: () => Promise<boolean> | boolean, what: string): Promise<void> {
	const deadline = Date.now() + 10_000;
	while (!(await check())) {
		assert.ok(Date.now() < deadline, `${what} within 10 s`);
		await sleep(25);
	}
}
