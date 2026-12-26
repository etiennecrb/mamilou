// How the interface writes dates and times, on every page alike: in the reader's language, English the British way
// (13 Nov 2026), on a 24-hour clock.

import { type Language, locale } from "../shared/language.ts";

// A formatter takes far longer to make than to use, and a long conversation's page writes hundreds of times: each is made
// once.
const formats = new Map<string, Intl.DateTimeFormat>();

/** A formatter in the reader's language, on a 24-hour clock whenever it writes the time. */
export function dateFormat(language: Language, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
	const key = JSON.stringify([language, options]);
	let format = formats.get(key);
	if (format === undefined) {
		const time = options.hour !== undefined || options.timeStyle !== undefined;
		format = new Intl.DateTimeFormat(locale(language), time ? { hourCycle: "h23", ...options } : options);
		formats.set(key, format);
	}
	return format;
}

/** A day, as a note's versions or a document's history date it: 13 Nov 2026. */
export function dayOf(time: number, language: Language, timeZone: string): string {
	return dateFormat(language, { timeZone, dateStyle: "medium" }).format(time);
}

/** A moment: 13 Nov 2026, 16:05. */
export function momentOf(time: number, language: Language, timeZone: string): string {
	return dateFormat(language, { timeZone, dateStyle: "medium", timeStyle: "short" }).format(time);
}

/**
 * A local day, or the day of a local time (`YYYY-MM-DD`, `YYYY-MM-DDTHH:MM`), as a routine or an event writes it:
 * "Tue 12 Jan 2027". One that is not a day is written as given.
 */
export function wallDay(local: string, language: Language): string {
	const date = new Date(`${local.slice(0, 10)}T00:00:00Z`);
	return Number.isNaN(date.getTime())
		? local
		: dateFormat(language, {
				weekday: "short",
				day: "numeric",
				month: "short",
				year: "numeric",
				timeZone: "UTC",
			}).format(date);
}

/** A weekday's name by its number, 1 for Monday to 7 for Sunday: "Monday", or "Mon" when short. */
export function weekdayName(day: number, language: Language, width: "long" | "short"): string {
	// 4 January 2021 was a Monday.
	return dateFormat(language, { weekday: width, timeZone: "UTC" }).format(new Date(Date.UTC(2021, 0, 3 + day)));
}
