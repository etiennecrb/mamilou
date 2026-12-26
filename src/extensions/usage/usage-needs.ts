// What the ledger and its limits need of the app they are in.

import type { Tx } from "@earendil-works/pi-durable";
import type { Language } from "../../shared/language.ts";

/** What the family's people are called: `named`, the addresses of those who gave a name, and `nameOf` anyone's. */
export type PeopleNamed = { named: readonly string[]; nameOf: (person: string) => string };

/** A notification: what it says, the page it opens, and the tag under which a later one takes its place. */
export type OwnerNotice = { title: string; body: string; path: string; tag: string };

/** What the app gives for the ledger, the limits and the owner's page. People are known by their address. */
export type UsageNeeds = {
	/** The family's time zone: its days and months. */
	timeZone: string;
	/** The people as they are named now. */
	people: () => Promise<PeopleNamed>;
	/** Inside a commit, the addresses of those who gave a name, as that commit reads them. */
	namedIn: (tx: Tx) => Promise<readonly string[]>;
	/**
	 * Notify the owner on each of their devices, in the device's language. False when it should be tried again later:
	 * no device got it, and one may still. True when they have none.
	 */
	notifyOwner: (notice: (language: Language) => OwnerNotice) => Promise<boolean>;
};
