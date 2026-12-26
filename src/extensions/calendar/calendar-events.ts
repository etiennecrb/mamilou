// An event of the family calendar between Google's shape and the card's, and the model's arguments checked into one.
//
// Times are the family's local time throughout: `YYYY-MM-DD` for an all-day event, whose end is its last day, and
// `YYYY-MM-DDTHH:MM` otherwise. Google gets them with the zone, and counts an all-day event's end the day after.

import { visible } from "../../shared/text.ts";
import { DAY, DAY_MS, dayMs, instantOfWall } from "../../shared/zone.ts";
import type { EventView } from "./calendar-model.ts";
import type { EventWrite, GoogleEvent, GoogleTime, TimeWrite } from "./google-calendar.ts";

const TITLE_MAX = 300;
const LOCATION_MAX = 500;
const DESCRIPTION_MAX = 4000;
export const RECURRENCE_MAX = 10;

/** The model's mistake in a proposal or a listing: an error result it can correct, not a failure of the app. */
export class CalendarInputError extends Error {}

// --- Times ------------------------------------------------------------------------------------------------------

const TIME = /^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;

/** Whether `value` is a day, `YYYY-MM-DD`, rather than a time. */
export const isDay = (value: string) => DAY.test(value);

/** A local day or time as the milliseconds of the same wall clock in UTC, for arithmetic; `undefined` when not one. */
export function wallClock(value: string): number | undefined {
	const time = TIME.exec(value);
	const day = dayMs(time === null ? value : value.slice(0, 10));
	if (day === undefined || time === null) {
		return day;
	}
	const [hour, minute] = time.slice(1).map(Number);
	return (hour ?? 24) < 24 && (minute ?? 60) < 60 ? day + ((hour ?? 0) * 60 + (minute ?? 0)) * 60_000 : undefined;
}

/** A wall clock back as the local form: a day, or a time to the minute. */
function formatWall(ms: number, day: boolean): string {
	const text = new Date(ms).toISOString();
	return day ? text.slice(0, 10) : text.slice(0, 16);
}

/** A day or time the model gave, in the local form; throws what to write instead. */
export function whenOf(value: string, what: string): string {
	const text = value.trim();
	const ms = wallClock(text);
	if (ms === undefined) {
		throw new CalendarInputError(
			`The ${what} "${value}" is not a day (YYYY-MM-DD) or a local time (YYYY-MM-DDTHH:MM, without a time zone).`,
		);
	}
	return formatWall(ms, isDay(text));
}

/** The instant a local day or time names in `timeZone`, as RFC 3339: the first when it is shown twice. */
export function instantOf(local: string, timeZone: string): string {
	return new Date(instantOfWall(wallClock(local) ?? 0, timeZone)).toISOString();
}

/** A local day or time from Google's: the day, or the time to the minute as Google wrote it in the family's zone. */
function localOf(time: GoogleTime | undefined): string | undefined {
	if (time?.date !== undefined) {
		return time.date;
	}
	return time?.dateTime?.slice(0, 16);
}

/** The day `days` days after `day`. */
export const addDays = (day: string, days: number) => formatWall((wallClock(day) ?? 0) + days * DAY_MS, true);

// --- Events -------------------------------------------------------------------------------------------------------

/** An event from Google as the card shows it; an all-day event's end is its last day. */
export function viewOf(event: GoogleEvent): EventView {
	// Every member's conversations read the shared calendar: an event's text loses what a reader of it cannot see.
	const title = visible(event.summary ?? "").trim();
	const location = visible(event.location ?? "").trim();
	const description = visible(event.description ?? "").trim();
	const start = localOf(event.start) ?? "";
	const rawEnd = localOf(event.end) ?? start;
	const end = isDay(rawEnd) ? addDays(rawEnd, -1) : rawEnd;
	return {
		title: title || "(untitled)",
		start,
		// A day compared with a day, a time with a time: their text sorts as they do.
		end: end.localeCompare(start) < 0 ? start : end,
		...(location === "" ? {} : { location }),
		...(description === "" ? {} : { description }),
		...(event.recurrence !== undefined && event.recurrence.length > 0 ? { recurrence: event.recurrence } : {}),
		...(event.recurringEventId === undefined ? {} : { series: event.recurringEventId }),
	};
}

/** Google's start or end of a local day or time, in the family's zone; an all-day end is the day after the last. */
function googleTime(local: string, timeZone: string, end: boolean): GoogleTime {
	if (isDay(local)) {
		return { date: end ? addDays(local, 1) : local };
	}
	return { dateTime: `${local}:00`, timeZone };
}

/** What creating `event` writes. */
export function writeOf(event: EventView, timeZone: string): EventWrite {
	return {
		summary: event.title,
		start: googleTime(event.start, timeZone, false),
		end: googleTime(event.end, timeZone, true),
		...(event.location === undefined ? {} : { location: event.location }),
		...(event.description === undefined ? {} : { description: event.description }),
		...(event.recurrence === undefined ? {} : { recurrence: event.recurrence }),
	};
}

/**
 * What clears a start or end of the other kind when an event goes from all day (`before` a day) to a time (`after`), or
 * back: Google refuses one that has both.
 */
function clearedBetween(before: string, after: string): TimeWrite {
	if (isDay(before) === isDay(after)) {
		return {};
	}
	return isDay(after) ? { dateTime: null, timeZone: null } : { date: null };
}

/** What changing `before` into `after` writes: the fields that differ, start and end together, an empty one cleared. */
export function changesOf(before: EventView, after: EventView, timeZone: string): EventWrite {
	const changes: EventWrite = {};
	if (after.title !== before.title) {
		changes.summary = after.title;
	}
	if (after.start !== before.start || after.end !== before.end) {
		const cleared = clearedBetween(before.start, after.start);
		changes.start = { ...cleared, ...googleTime(after.start, timeZone, false) };
		changes.end = { ...cleared, ...googleTime(after.end, timeZone, true) };
	}
	if (after.location !== before.location) {
		changes.location = after.location ?? "";
	}
	if (after.description !== before.description) {
		changes.description = after.description ?? "";
	}
	if (JSON.stringify(after.recurrence ?? []) !== JSON.stringify(before.recurrence ?? [])) {
		changes.recurrence = after.recurrence ?? [];
	}
	return changes;
}

function textOf(value: string | undefined, what: string, max: number): string | undefined {
	if (value === undefined) {
		return undefined;
	}
	// What the card shows is what the calendar keeps: nothing a reader cannot see.
	const text = visible(value).trim();
	if (text.length > max) {
		throw new CalendarInputError(`The ${what} is longer than ${max} characters.`);
	}
	return text;
}

function recurrenceOf(lines: readonly string[] | undefined): string[] | undefined {
	if (lines === undefined) {
		return undefined;
	}
	if (lines.length > RECURRENCE_MAX) {
		throw new CalendarInputError(`A repeating event has at most ${RECURRENCE_MAX} recurrence lines.`);
	}
	return lines.map((line) => {
		const text = line.trim();
		if (!/^(RRULE|EXRULE|RDATE|EXDATE)[:;]/.test(text) || text.length > 500 || /[\r\n]/.test(text)) {
			throw new CalendarInputError(`"${line}" is not an RFC 5545 RRULE, EXDATE or RDATE line.`);
		}
		return text;
	});
}

/** A start and an end checked together: both days or both times, the end not before the start. */
function spanOf(start: string, end: string): { start: string; end: string } {
	if (isDay(start) !== isDay(end)) {
		throw new CalendarInputError("Give the start and the end both as days (all day) or both as times.");
	}
	if (end < start) {
		throw new CalendarInputError(`The end (${end}) is before the start (${start}).`);
	}
	return { start, end };
}

export type EventArgs = {
	title?: string;
	start?: string;
	end?: string;
	location?: string;
	description?: string;
	recurrence?: string[];
};

/** A new event from the model's arguments. */
export function newEvent(args: EventArgs): EventView {
	const title = textOf(args.title, "title", TITLE_MAX);
	if (title === undefined || title === "") {
		throw new CalendarInputError("An event needs a title.");
	}
	if (args.start === undefined) {
		throw new CalendarInputError(`"${title}" needs a start.`);
	}
	const start = whenOf(args.start, "start");
	if (args.end === undefined && !isDay(start)) {
		throw new CalendarInputError(`"${title}" needs an end: an event at a time lasts until one.`);
	}
	const span = spanOf(start, args.end === undefined ? start : whenOf(args.end, "end"));
	const location = textOf(args.location, "place", LOCATION_MAX);
	const description = textOf(args.description, "notes", DESCRIPTION_MAX);
	const recurrence = recurrenceOf(args.recurrence);
	return {
		title,
		...span,
		...(location ? { location } : {}),
		...(description ? { description } : {}),
		...(recurrence !== undefined && recurrence.length > 0 ? { recurrence } : {}),
	};
}

/** When `before` is with the model's changes: a new start without an end keeps the event's length. */
function changedSpan(before: EventView, args: EventArgs): Pick<EventView, "start" | "end"> {
	const start = args.start === undefined ? before.start : whenOf(args.start, "start");
	if (args.end === undefined) {
		if (isDay(start) !== isDay(before.start)) {
			throw new CalendarInputError("Give an end too when an event changes between all day and a time.");
		}
		const length = (wallClock(before.end) ?? 0) - (wallClock(before.start) ?? 0);
		return spanOf(start, formatWall((wallClock(start) ?? 0) + length, isDay(start)));
	}
	const end = whenOf(args.end, "end");
	if (args.start === undefined && isDay(end) !== isDay(before.start)) {
		throw new CalendarInputError("Give a start too when an event changes between all day and a time.");
	}
	return spanOf(start, end);
}

/** `before` with the model's changes: only the fields it gave, an empty place or notes clearing them. */
export function changedEvent(before: EventView, args: EventArgs): EventView {
	const title = textOf(args.title, "title", TITLE_MAX);
	if (title === "") {
		throw new CalendarInputError("An event keeps a title: give a new one, or leave it out.");
	}
	const span = changedSpan(before, args);
	const location = textOf(args.location, "place", LOCATION_MAX);
	const description = textOf(args.description, "notes", DESCRIPTION_MAX);
	const recurrence = recurrenceOf(args.recurrence);
	if (recurrence !== undefined && before.series !== undefined) {
		throw new CalendarInputError(
			`This is one occurrence of a repeating event: change how it repeats on the series, ${before.series}.`,
		);
	}
	const place = location ?? before.location;
	const notes = description ?? before.description;
	const repeats = recurrence ?? before.recurrence;
	return {
		title: title ?? before.title,
		...span,
		...(place ? { location: place } : {}),
		...(notes ? { description: notes } : {}),
		...(repeats !== undefined && repeats.length > 0 ? { recurrence: repeats } : {}),
		...(before.series === undefined ? {} : { series: before.series }),
	};
}
