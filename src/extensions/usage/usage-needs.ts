// What the ledger and its limits need of the app they are in.

import type { Context } from "@earendil-works/chord/context";
import type {
	ConversationId,
	DocumentReader,
	EntryRecord,
	InputEntry,
	SubmissionId,
	Tx,
} from "@earendil-works/pi-durable";
import type { Language } from "../../shared/language.ts";
import type { Limit } from "./usage-limits.ts";

/** What the family's people are called: `named`, the addresses of those who gave a name, and `nameOf` anyone's. */
export type PeopleNamed = { named: readonly string[]; nameOf: (person: string) => string };

/** A notification: what it says, the page it opens, and the tag under which a later one takes its place. */
export type OwnerNotice = { title: string; body: string; path: string; tag: string };

/** What an input is stored as: its kind and data. */
export type InputData = Readonly<{ kind: string; data?: unknown }>;

/** What the app gives for the ledger, the limits and the owner's page. People are known by their address. */
export type UsageNeeds = {
	/** The owner's address: they alone can raise a limit, and a notice says so to them. */
	owner: string;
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
	/**
	 * Who has the run that input `entry` starts, as the entry says: the person who wrote it or, for a routine's, its
	 * conversation's owner or the family. `undefined` when it names nobody.
	 */
	startedBy: (entry: InputData) => { person: string } | { routine: "owner" | "family" } | undefined;
	/** Inside a commit, whose conversation `id` is, who pays when nothing else says, as that commit reads it. */
	ownerOf: (tx: Tx, id: ConversationId) => Promise<string>;
	/** The same outside a commit, as `read` has it. */
	ownerNow: (read: Pick<DocumentReader, "snapshot">, id: ConversationId, context: Context) => Promise<string>;
	/**
	 * Whether a round of tool calls ends its run by itself, so that queued inputs would come next: `round` holds the
	 * answer that made the calls, then their results.
	 */
	endsRun: (round: readonly EntryRecord[]) => boolean;
	/**
	 * Inside a commit, take out of conversation `id`'s queue each input `judge` names a limit for, and settle it: the
	 * transcript keeps it where the model never reads it, with a notice of that limit under it, worded for its payer
	 * when they are the owner. The others stay queued. `at` is the time to write.
	 */
	withdrawQueued: (
		tx: Tx,
		id: ConversationId,
		judge: (input: { id: SubmissionId; entry?: InputEntry }) => { limit: Limit; owner: boolean } | undefined,
		at: number,
	) => Promise<void>;
	/**
	 * Inside a commit, write in conversation `id` that its run stops there, its ceiling reached; `owner` when the run's
	 * payer is the owner.
	 */
	noteCeiling: (tx: Tx, id: ConversationId, owner: boolean) => Promise<void>;
};
