// What the ledger and its limits need of the app they are in.

import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, DocumentReader, EntryRecord, SubmissionId, Tx } from "@earendil-works/pi-durable";
import type { Language } from "../../shared/language.ts";
import type { Limit } from "./usage-limits.ts";

/** What the app gives for the ledger, the limits and the owner's page. People are known by their address. */
export type UsageNeeds = {
	/** The owner's address: they alone can raise a limit, and a notice says so to them. */
	owner: string;
	/** The family's time zone: its days and months. */
	timeZone: string;
	/** The people as they are named now: the addresses of those who gave a name, and what anyone is called. */
	people: () => Promise<{ named: readonly string[]; nameOf: (person: string) => string }>;
	/** Inside a commit, the addresses of those who gave a name, as that commit reads them. */
	namedIn: (tx: Tx) => Promise<readonly string[]>;
	/**
	 * Notify the owner on each of their devices, in the device's language: what it says, the page it opens, and the tag
	 * under which a later one takes its place. False when it should be tried again later:
	 * no device got it, and one may still. True when they have none.
	 */
	notifyOwner: (
		notice: (language: Language) => { title: string; body: string; path: string; tag: string },
	) => Promise<boolean>;
	/**
	 * Who has the run that input `entry` starts, as the entry says: the person who wrote it or, for a routine's, its
	 * conversation's owner or the family. `undefined` when it names nobody.
	 */
	startedBy: (
		entry: Pick<EntryRecord, "kind" | "data">,
	) => { person: string } | { routine: "owner" | "family" } | undefined;
	/** Inside a commit, whose conversation `id` is, who pays when nothing else says, as that commit reads it. */
	ownerOf: (tx: Tx, id: ConversationId) => Promise<string>;
	/** The same outside a commit, as `read` has it. */
	ownerNow: (read: Pick<DocumentReader, "snapshot">, id: ConversationId, context: Context) => Promise<string>;
	/**
	 * Whether a round of tool calls ends its run by itself, so that queued inputs would come next: `round` holds the
	 * answer that made the calls, then their results, in conversation `id` as `read` has it.
	 */
	endsRun: (
		round: readonly EntryRecord[],
		read: Pick<DocumentReader, "snapshot">,
		id: ConversationId,
		context: Context,
	) => Promise<boolean>;
	/**
	 * Inside a commit, take out of conversation `id`'s queue each input `judge` names a limit for, and settle it: the
	 * transcript keeps it where the model never reads it, with a notice of that limit under it, worded for its payer
	 * when they are the owner. The others stay queued. `at` is the time to write.
	 */
	withdrawQueued: (
		tx: Tx,
		id: ConversationId,
		judge: (
			id: SubmissionId,
			entry: Pick<EntryRecord, "kind" | "data"> | undefined,
		) => { limit: Limit; owner: boolean } | undefined,
		at: number,
	) => Promise<void>;
	/**
	 * Inside a commit, write in conversation `id` that its run stops there, its ceiling reached; `owner` when the run's
	 * payer is the owner.
	 */
	noteCeiling: (tx: Tx, id: ConversationId, owner: boolean) => Promise<void>;
};
