// What the calendar needs of the app it is in: the account it opens the family calendar with, how its key is kept, and
// who allows a change.

import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import type { Sealer } from "../../shared/seal.ts";
import type { ServiceAccountKey } from "./google-calendar.ts";

/** What the app gives the calendar. */
export type CalendarNeeds = {
	/** The deployment's own account and the calendar it opens, used while the owner typed none; `undefined` without. */
	deployed: (ServiceAccountKey & { calendarId: string }) | undefined;
	/** Seals the key the owner types, and opens it; `undefined` when the app has none: no key can then be typed. */
	sealer: Sealer | undefined;
	/** The zone the family's times are in. */
	timeZone: string;
	/**
	 * Who said yes to the call that `api` is, and what it then does: what the tool's rule of `calendarApprovals` made of
	 * their choice (`choose`). `undefined` when nobody did, whatever the reason: the call then changes nothing.
	 */
	allowed: (
		api: Pick<ToolExecutionApi, "memo">,
		context: Context,
	) => Promise<{ by: string; runs: JsonValue } | undefined>;
};
