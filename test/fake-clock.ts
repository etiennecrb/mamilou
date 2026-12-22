// A clock the tests run the app on (`openAgent`'s first argument): it starts at a time of the test's own, moves on with
// real time, and jumps when the test says so.
import type { SetTimer } from "@earendil-works/pi-durable";

/** The longest `setTimeout` waits. */
const LONGEST_MS = 2 ** 31 - 1;

/**
 * A clock that starts at `start` and moves on with real time, its timers too. `advance` jumps it: every timer is set
 * again for the time it has left, so one due by then fires at once, as the clocks' sleeps do.
 */
export function fakeClock(start: number) {
	let offset = start - Date.now();
	const now = () => Date.now() + offset;
	/** What sets each timer still to fire for the time it has left. */
	const timers = new Set<() => void>();
	const setTimer: SetTimer = (callback, delayMs) => {
		const at = now() + delayMs;
		let real: NodeJS.Timeout | undefined;
		const stop = () => {
			timers.delete(set);
			clearTimeout(real);
		};
		const set = () => {
			clearTimeout(real);
			real = setTimeout(
				() => {
					stop();
					callback();
				},
				Math.min(Math.max(0, at - now()), LONGEST_MS),
			);
			real.unref();
		};
		timers.add(set);
		set();
		return stop;
	};
	const advance = (to: number) => {
		offset = to - Date.now();
		for (const set of timers) {
			set();
		}
	};
	return { now, setTimer, advance };
}
