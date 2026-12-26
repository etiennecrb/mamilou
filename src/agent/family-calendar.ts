// The family calendar as one of the connectors: built from a service account's key and the calendar it opens, the ones
// the owner typed on the connectors' page or the deployment's, and reached without MCP (`google-calendar.ts`).

import type { Extension } from "@earendil-works/pi-durable";
import { type config, serviceAccountKeyOf } from "../config.ts";
import { calendarExtension } from "../extensions/calendar/calendar.ts";
import { type CalendarClient, googleCalendar } from "../extensions/calendar/google-calendar.ts";
import type { TypedAccount } from "../extensions/connectors/connectors-needs.ts";

type FamilyCalendarDeps = Pick<Parameters<typeof calendarExtension>[0], "timeZone" | "allowed"> & {
	/** The deployment's own, when it has one. */
	deployed: typeof config.googleCalendar;
};

export function familyCalendar({ deployed, timeZone, allowed }: FamilyCalendarDeps) {
	let built: { client: CalendarClient; extension: Extension; fingerprint: string } | undefined;
	const client = () => built?.client;

	return {
		/** The calendar's client now, when it is connected. */
		client,
		/** Whether `value` is a service account's key. */
		isAccount: (value: string) => serviceAccountKeyOf(value) !== undefined,
		/** The calendar's extension, with what the owner `typed` when it is an account, else with the deployment's. */
		build(typed: TypedAccount | undefined): Extension | undefined {
			const parsed = typed === undefined ? undefined : serviceAccountKeyOf(typed.value);
			const key = typed === undefined || parsed === undefined ? deployed : { ...parsed, calendarId: typed.opens };
			const fingerprint = key === undefined ? "" : JSON.stringify(key);
			if ((built?.fingerprint ?? "") !== fingerprint) {
				built =
					key === undefined
						? undefined
						: {
								client: googleCalendar({ key, calendarId: key.calendarId, timeZone }),
								extension: calendarExtension({ client, timeZone, allowed }),
								fingerprint,
							};
			}
			return built?.extension;
		},
	};
}

export type FamilyCalendar = ReturnType<typeof familyCalendar>;
