// The account the family calendar is opened with: a Google service account's key and the calendar's ID, the ones the
// owner typed, else the deployment's. The owner's are kept here, the key sealed, and only this module opens it. The
// calendar's extension is built from the account, and built again once it changes.

import type { Context } from "@earendil-works/chord/context";
import { defineDoc, type Extension, type Harness, type Tx } from "@earendil-works/pi-durable";
import type { Sealed } from "../../shared/seal.ts";
import { calendarExtension } from "./calendar.ts";
import { ACCOUNT_KEY_MAX, CALENDAR_ID_MAX } from "./calendar-model.ts";
import type { CalendarNeeds } from "./calendar-needs.ts";
import { type CalendarClient, googleCalendar } from "./google-calendar.ts";
import { serviceAccountKeyOf } from "./service-account.ts";

/** The account the owner typed: its key, sealed, and the calendar it opens, kept and forgotten together. */
type StoredAccount = { key?: Sealed; calendarId?: string };

/** Changed only on the owner's page. Stored whole at every change, so no older revision keeps a key. */
export const CalendarAccount = defineDoc<StoredAccount>({
	kind: "calendar.account",
	version: 1,
	scope: "session",
	initial: () => ({}),
	checkpointWhen: () => true,
});

/** The kinds of the documents that say which account the calendar is read with. */
export const ACCOUNT_KEPT_IN: readonly string[] = [CalendarAccount.definition.kind];

/** What the key is sealed for: a key sealed for anything else does not open here. Fixed, since the ones kept say it. */
const KEY_PURPOSE = "connector-key:calendar";

/** Why a typed account is refused: it is none, or there is nothing to seal its key with. */
export type AccountProblem = "badKey" | "noConnectorKey";

export function calendarAccount({ deployed, sealer, timeZone, allowed }: CalendarNeeds) {
	/** The account the owner typed, as last read. */
	let typed: StoredAccount = {};
	let built: { client: CalendarClient; extension: Extension; fingerprint: string } | undefined;
	const client = () => built?.client;

	/** The account to open the calendar with: the one typed when its key opens and is one, else the deployment's. */
	function current(): CalendarNeeds["deployed"] {
		const { key, calendarId } = typed;
		if (key === undefined) {
			return deployed;
		}
		const opened = sealer?.open(key, KEY_PURPOSE);
		if (opened === undefined) {
			console.error("the key typed for the calendar connector does not open with CONNECTOR_KEY; it is left out");
		}
		const account = opened === undefined ? undefined : serviceAccountKeyOf(opened);
		return account === undefined || calendarId === undefined ? deployed : { ...account, calendarId };
	}

	return {
		/** The calendar's client now, when it is connected. */
		client,
		/** Read the account kept, and return the calendar's extension with it: the same one while the account is. */
		async connect(read: Pick<Harness, "snapshot">, context: Context): Promise<Extension | undefined> {
			typed = (await read.snapshot(CalendarAccount, context)) ?? {};
			const account = current();
			const fingerprint = account === undefined ? "" : JSON.stringify(account);
			if ((built?.fingerprint ?? "") !== fingerprint) {
				built =
					account === undefined
						? undefined
						: {
								client: googleCalendar({ key: account, calendarId: account.calendarId, timeZone }),
								extension: calendarExtension({ client, timeZone, allowed }),
								fingerprint,
							};
			}
			return built?.extension;
		},
		/**
		 * What the owner's page says of the account, never its key: whose key it goes with, as last read, the typed one
		 * only while it opens; and the calendar the owner named.
		 */
		async shown(
			read: Pick<Harness, "snapshot">,
			context: Context,
		): Promise<{ key: "typed" | "deployment" | "none"; calendarId: string | undefined }> {
			const opens = typed.key !== undefined && sealer?.open(typed.key, KEY_PURPOSE) !== undefined;
			const without = deployed === undefined ? "none" : "deployment";
			return {
				key: opens ? "typed" : without,
				calendarId: (await read.snapshot(CalendarAccount, context))?.calendarId,
			};
		},
		/**
		 * Inside `tx`, keep the account the owner typed, its key sealed, in place of the one before; `null` forgets it, and
		 * the deployment's is used again. Says why when it is refused, and changes nothing.
		 */
		async keep(tx: Tx, account: { value: string; calendarId?: string } | null): Promise<AccountProblem | undefined> {
			let next: StoredAccount = {};
			if (account !== null) {
				const value = account.value.trim();
				const calendarId = account.calendarId?.trim() ?? "";
				const usable = value.length <= ACCOUNT_KEY_MAX && serviceAccountKeyOf(value) !== undefined;
				if (!usable || calendarId === "" || calendarId.length > CALENDAR_ID_MAX) {
					return "badKey";
				}
				if (sealer === undefined) {
					return "noConnectorKey";
				}
				next = { key: sealer.seal(value, KEY_PURPOSE), calendarId };
			}
			const doc = await tx.doc(CalendarAccount);
			delete doc.key;
			delete doc.calendarId;
			Object.assign(doc, next);
			return undefined;
		},
	};
}

export type FamilyCalendar = ReturnType<typeof calendarAccount>;
