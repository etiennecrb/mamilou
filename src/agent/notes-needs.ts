// What the app gives the notes (`NotesNeeds`): how they read a conversation, what people are called, and the tools the
// prompt names beside theirs.

import { config } from "../config.ts";
import { CONVERSATION_SEARCH_TOOL } from "../extensions/conversations/conversation-search.ts";
import { isForgotten, isVisible, placeIn, placeOf } from "../extensions/conversations/threads.ts";
import type { NotesNeeds } from "../extensions/notes/notes-needs.ts";
import { addressName, readNames } from "../extensions/people/people.ts";
import { SCHEDULE_PROPOSE_TOOL } from "../extensions/routines/routines.ts";

export const notesNeeds: NotesNeeds = {
	firstOwner: { address: config.ownerEmail, name: addressName(config.ownerEmail) },
	tools: { pastSearch: CONVERSATION_SEARCH_TOOL, reminder: SCHEDULE_PROPOSE_TOOL },
	placeOf,
	placeIn,
	isForgotten,
	hasPage: isVisible,
	names: readNames,
};
