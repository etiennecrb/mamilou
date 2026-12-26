// What the conversations ask of the rest of the app, whoever brings it (`ConversationsNeeds`).

import type { Conversation, ConversationId, EntryId, Submission, Tx } from "@earendil-works/pi-durable";
import type { Charge } from "../../shared/complete.ts";
import type { Language } from "../../shared/language.ts";
import type { StoredFile } from "./files.ts";
import type { MessageKinds } from "./message-kinds.ts";
import type { NoteChangeShown } from "./message-model.ts";
import type { CallKinds, Limit } from "./steps.ts";

export type ConversationsNeeds = {
	/** What reads the messages of every kind the extensions put in a conversation. */
	messages: MessageKinds;
	/** Which calls show as a card, and which show their result in the answer. */
	calls: CallKinds;
	/** The owner's address: theirs are the threads from before people, and a limit's notice to them says where to raise it. */
	owner: string;
	/** What each person, by address, is called, and their picture, by its hash, as they are now. */
	people: () => Promise<(person: string) => { name: string; picture: string | undefined }>;
	/** Whether `person` was removed from the family and their removal is not over: nothing more is made for them. */
	leaving: (person: string) => Promise<boolean>;
	/** The family's limits. */
	limits: {
		/**
		 * Inside a commit, what keeps an input `person` pays for (the family, without one) in conversation `id` from the
		 * model, when something does.
		 */
		refusalIn: (tx: Tx, id: ConversationId, person: string | undefined) => Promise<Limit | undefined>;
		/** Settles once every response stored so far is counted: awaited before a limit is asked for. */
		recorded: () => Promise<void>;
	};
	/** What the request that names conversation `id` is charged with. */
	chargeTitle: (id: ConversationId) => Charge;
	/** What a recap in conversation `id` is charged with: who wrote `message`, which its turn answers, pays for it. */
	chargeRecap: (id: ConversationId, message: EntryId) => Charge;
	/** The tool that reads the clock, which a recap leaves out beside others. */
	clockTool: string;
	/**
	 * What changed, since `conversation` last saw them, in the notes it saw: `lines` tell the model, before the person's
	 * words, none when nothing did, and `shown` the transcript. `saw` records that it was told, inside the commit that
	 * places the message that tells it, whether anything changed or not.
	 */
	changedNotes: (conversation: Conversation) => Promise<{
		lines: readonly string[];
		shown: NoteChangeShown[];
		saw: (tx: Tx) => Promise<void>;
	}>;
	/**
	 * Watch for the answer to input `submission` of `conversation`, until it ends: `person`, who sent it, hears how it
	 * ended, in `language`, and one that gets no answer leaves a notice, which may quote `text`, what the input says. It
	 * returns at once.
	 */
	watchAnswer: (
		conversation: Conversation,
		submission: Submission,
		text: string,
		language: Language,
		person: string,
	) => void;
	/**
	 * The task a routine's run is, by its kind, and what its input names: the conversation it runs in, by field, and the
	 * fields `erased` from it once the run is over and that conversation is erased.
	 */
	runTask: { kind: string; conversation: string; erased: readonly string[] };
	/**
	 * Inside the commit that lists `files`, which `person` sent at `at`, in conversation `id`, before its first table
	 * write: keep them for the other conversations of its project, when it is in one. `language` is the person's.
	 */
	keepInProject: (
		tx: Tx,
		id: ConversationId,
		files: readonly StoredFile[],
		sent: { at: number; person: string },
		language: Language,
	) => Promise<void>;
};
