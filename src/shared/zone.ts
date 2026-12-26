// The family's time zone and its days: how far its clocks are from UTC, which instant they show a given time at,
// across its changes of clocks, and which day an instant falls on. Routines, the calendar, the model's clock and the
// sidebar's days all count in it, so all convert through here. It imports nothing, so the interface may use it too.

export const DAY_MS = 24 * 60 * 60 * 1000;

/** A local day, `YYYY-MM-DD`. */
export const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A local day as the milliseconds of its midnight on a UTC clock, for arithmetic; `undefined` when not a day. */
export function dayMs(day: string): number | undefined {
	const match = DAY.exec(day);
	if (match === null) {
		return undefined;
	}
	const [year, month, date] = match.slice(1).map(Number);
	const ms = Date.UTC(year ?? 0, (month ?? 1) - 1, date ?? 1);
	const back = new Date(ms);
	// 2026-02-31 is not a day.
	return back.getUTCDate() === date && back.getUTCMonth() + 1 === month ? ms : undefined;
}

/** The day of a UTC clock's milliseconds, `YYYY-MM-DD`. */
export const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The local day at instant `at` in `timeZone`. */
export function localDay(at: number, timeZone: string): string {
	return isoDay(at + offsetAt(at, timeZone));
}

/** The local day of `at` in `timeZone` as a count of days, so two days subtract to the days between them. */
export function dayNumber(at: number, timeZone: string): number {
	return Math.floor((at + offsetAt(at, timeZone)) / DAY_MS);
}

/** The wall clock of each zone asked for so far: making one takes twenty times as long as reading it. */
const wallClocks = new Map<string, Intl.DateTimeFormat>();

function wallClock(timeZone: string): Intl.DateTimeFormat {
	let clock = wallClocks.get(timeZone);
	if (clock === undefined) {
		clock = new Intl.DateTimeFormat("en-US", {
			timeZone,
			hourCycle: "h23",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		});
		wallClocks.set(timeZone, clock);
	}
	return clock;
}

/** How far the wall clock of `timeZone` is ahead of UTC at instant `ms`. */
export function offsetAt(ms: number, timeZone: string): number {
	const parts = wallClock(timeZone).formatToParts(new Date(ms));
	const part = (type: string) => Number(parts.find((candidate) => candidate.type === type)?.value ?? 0);
	const wall = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
	return wall - Math.floor(ms / 1000) * 1000;
}

/** A time as the model reads it, in `timeZone`: "Sunday 1 November 2026 at 11:10". */
export function timeText(at: number, timeZone: string): string {
	return new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeStyle: "short", timeZone }).format(at);
}

const HOUR_MS = 60 * 60 * 1000;

/**
 * When a message was sent, as the model reads it before the message: its time, and after an hour or more, how long
 * after the conversation's `previous` message, saying so when the day has turned. A conversation can last days, and a
 * model that read the time once takes it for the time ever after.
 */
export function sentLine(at: number, previous: number | undefined, timeZone: string): string {
	const sent = `Sent ${timeText(at, timeZone)}`;
	if (previous === undefined || at - previous < HOUR_MS) {
		return `${sent}.`;
	}
	const hours = Math.round((at - previous) / HOUR_MS);
	const days = dayNumber(at, timeZone) - dayNumber(previous, timeZone);
	const after = hours === 1 ? "1 hour" : `${hours} hours`;
	if (days >= 2) {
		return `${sent}: ${days} days after the previous message.`;
	}
	return days === 1
		? `${sent}: the next day, ${after} after the previous message.`
		: `${sent}: ${after} after the previous message.`;
}

/**
 * The instant the clocks of `timeZone` show `wall` (that local time, as the milliseconds of the same wall clock in
 * UTC): the first, when they show it twice; the first that exists after it, when they skip it.
 */
export function instantOfWall(wall: number, timeZone: string): number {
	// The offsets either side of any change of clocks near that time, and of none.
	const offsets = [
		...new Set([offsetAt(wall - DAY_MS, timeZone), offsetAt(wall, timeZone), offsetAt(wall + DAY_MS, timeZone)]),
	];
	const shown = offsets.map((offset) => wall - offset).filter((at) => at + offsetAt(at, timeZone) === wall);
	if (shown.length > 0) {
		return Math.min(...shown);
	}
	// Skipped: the change of clocks lies between the instant before it and the one after, found to the minute.
	let low = wall - Math.max(...offsets);
	let high = wall - Math.min(...offsets);
	const before = offsetAt(low, timeZone);
	while (high - low > 60_000) {
		const middle = low + Math.floor((high - low) / 120_000) * 60_000;
		if (offsetAt(middle, timeZone) === before) {
			low = middle;
		} else {
			high = middle;
		}
	}
	return high;
}
