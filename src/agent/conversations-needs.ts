// What the app gives the conversations (`ConversationsNeeds`), but for the messages and the cards (`messages.ts`).

import type { ConversationsNeeds } from "../extensions/conversations/conversations-needs.ts";
import { ROUTINE_RUN_TASK } from "../extensions/routines/routines.ts";
import { chatSource } from "./forget.ts";
import { collectIntoProject } from "./library-needs.ts";

/** The task of a routine's run (`RunInput` in `routine-clock.ts`), for the purge. */
export const runTask: ConversationsNeeds["runTask"] = {
	kind: ROUTINE_RUN_TASK,
	conversation: "conversation",
	erased: ["conversation", "title", "prompt", "by", "changedBy", "owner"],
};

/** The project's library keeps what its conversations are sent. */
export const keepInProject: ConversationsNeeds["keepInProject"] = async (tx, id, files, sent, language) => {
	// Without the conversation once it was deleted, as when this commits just after the deletion.
	await collectIntoProject(tx, id, files, await chatSource(tx, id, sent), language);
};
