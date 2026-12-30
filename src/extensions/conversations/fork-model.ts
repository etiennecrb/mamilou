// What the page shows of a conversation's forks, which the interface reads: the view it draws, with what the reader
// may fork there, and why a fork was refused. No configuration is reached from here.

import type { ConversationId, ConversationView } from "@earendil-works/pi-durable";
import { Refusal } from "../../shared/refusal.ts";

/**
 * Where a message stands among the versions of a thread that differ from it on: the `index`th of `count`, counted from
 * 1, and the conversations that show the one before and the one after.
 */
export type VersionSlot = { index: number; count: number; previous?: ConversationId; next?: ConversationId };

/**
 * What the reader may do to fork the conversation the page shows, and the versions beside its messages. Nothing forks
 * while an answer is being written: Retry is then left out, and the page hides the others itself (`data-at-rest`).
 */
export type ForkMarks = {
	/** Whether they may make a branch from an answer: it is their own, and no routine's run is under way in it. */
	branch: boolean;
	/** Whether they may edit their own messages: no routine's run is under way in it. */
	edit?: boolean;
	/** Their last message, when they may ask it again (Retry): it is the entry it is. */
	retry?: number;
	/** The messages that have other versions, by the entry each is: where it stands among them. */
	versions?: Readonly<Record<number, VersionSlot>>;
};

/** A conversation's view as its page draws it: the whole transcript (`wholeView`), and what the reader may fork. */
export type PageView = ConversationView & { forks?: ForkMarks };

/** Why a fork a page offers cannot be made. */
export type ForkProblem = "forkBusy" | "forkEmpty" | "forkTooLate";

/** A fork refused, and why: a run under way, or an entry that is not one to fork at. */
export class ForkError extends Refusal<ForkProblem> {}
