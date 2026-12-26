// What the conversations ask of the rest of the app, whoever brings it (`ConversationsNeeds`).

import type { ConversationId, Tx } from "@earendil-works/pi-durable";
import type { Language } from "../../shared/language.ts";
import type { StoredFile } from "./files.ts";
import type { MessageKinds } from "./message-kinds.ts";
import type { CallKinds } from "./steps.ts";

export type ConversationsNeeds = {
	/** What reads the messages of every kind the extensions put in a conversation. */
	messages: MessageKinds;
	/** Which calls show as a card, and which show their result in the answer. */
	calls: CallKinds;
	/** The owner's address: theirs are the threads from before people, and a limit's notice to them says where to raise it. */
	owner: string;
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
