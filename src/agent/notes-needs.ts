// What the app gives the notes (`NotesNeeds`): how they read a conversation, what people are called, and the tools the
// prompt names beside theirs.

import { config } from "../config.ts";
import { CONVERSATION_SEARCH_TOOL } from "../extensions/conversations/conversation-search.ts";
import { audienceOf, isForgotten, Thread, type ThreadState, threadState } from "../extensions/conversations/threads.ts";
import type { NotesNeeds, NotesPlace } from "../extensions/notes/notes-needs.ts";
import { addressName, nameOf, People } from "../extensions/people/people.ts";
import { SCHEDULE_PROPOSE_TOOL } from "../extensions/routines/routines.ts";

/**
 * A conversation's notes: its owner's while it is private, the family's once it is shared (`audienceOf`). One without
 * its thread document is the owner's, as one from before people is.
 */
const placeOf = (thread: ThreadState): NotesPlace => ({ audience: audienceOf(thread), project: thread.project });

export const notesNeeds: NotesNeeds = {
	firstOwner: { address: config.ownerEmail, name: addressName(config.ownerEmail) },
	tools: { pastSearch: CONVERSATION_SEARCH_TOOL, reminder: SCHEDULE_PROPOSE_TOOL },
	placeOf: async (read, id, context) => placeOf(await threadState(read, id, context)),
	placeIn: async (tx, id) => placeOf(await tx.doc(Thread, id)),
	isForgotten,
	hasPage: async (tx, id) => !(await isForgotten(tx, id)) && (await tx.doc(Thread, id)).visibility === "visible",
	names: async (read, context) => {
		const people = await read.snapshot(People, context);
		return (person) => nameOf(people, person);
	},
};
