// What the notes need of the app they are in.

import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, DocumentReader, Tx } from "@earendil-works/pi-durable";
import type { Audience } from "./note-readers.ts";

/** What a conversation has of the notes: who its notes are for, and the note of the project it is in. */
export type NotesPlace = { audience: Audience; project: number | undefined };

/** What the app gives for the notes. People are known by their address. */
export type NotesNeeds = {
	/**
	 * Whose the notes kept before there were people are, all but Family: the owner, by their address and by the name made
	 * of it (not one they gave since), which the note once called You goes under.
	 */
	firstOwner: { address: string; name: string };
	/**
	 * The tools of others the prompt tells to use beside the notes, by name, or `undefined` for one there is none of,
	 * which the prompt then says nothing of: the search of past conversations, and the tool that proposes a reminder.
	 */
	tools: { pastSearch: string | undefined; reminder: string | undefined };
	/** What conversation `id` has of the notes, as `read` has it: whoever reads the conversation reads those notes. */
	placeOf: (read: Pick<DocumentReader, "snapshot">, id: ConversationId, context: Context) => Promise<NotesPlace>;
	/** The same inside a commit, as that commit reads it: a conversation shared meanwhile is the family's. */
	placeIn: (tx: Tx, id: ConversationId) => Promise<NotesPlace>;
	/**
	 * Inside a commit, before its first table write, whether conversation `id` is deleted, or lives off one that is: a
	 * change made there then doesn't name it.
	 */
	isForgotten: (tx: Tx, id: ConversationId) => Promise<boolean>;
	/** Inside a commit, before its first table write, whether conversation `id` has a page a note may link. */
	hasPage: (tx: Tx, id: ConversationId) => Promise<boolean>;
	/** What each person is called, as `read` has it. */
	names: (read: Pick<DocumentReader, "snapshot">, context: Context) => Promise<(person: string) => string>;
};
