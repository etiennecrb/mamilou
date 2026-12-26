// What the app gives the conversations (`ConversationsNeeds`): what each of the others does with a conversation, in the
// commits the conversations open. The kinds of messages and of cards are in `messages.ts`, which the pages read too.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { ConversationsNeeds } from "../extensions/conversations/conversations-needs.ts";
import { changedNotes } from "../extensions/notes/note-changed.ts";
import { nameOf, People, pictureOf } from "../extensions/people/people.ts";
import { Removals } from "../extensions/people/removals.ts";
import { ROUTINE_RUN_TASK } from "../extensions/routines/routines.ts";
import type { Ledger } from "../extensions/usage/usage.ts";
import { chatSource } from "./forget.ts";
import { collectIntoProject } from "./library-needs.ts";
import { calls, messages } from "./messages.ts";
import { notesNeeds } from "./notes-needs.ts";
import { CURRENT_TIME_TOOL } from "./tools.ts";

const context = BACKGROUND_CONTEXT;

/** The task of a routine's run (`RunInput` in `routine-clock.ts`), for the purge. */
export const runTask: ConversationsNeeds["runTask"] = {
	kind: ROUTINE_RUN_TASK,
	conversation: "conversation",
	erased: ["conversation", "title", "prompt", "by", "changedBy", "owner"],
};

/** What people are called and their pictures, as `harness` has them. */
export const peopleOf = (harness: Pick<Harness, "snapshot">): ConversationsNeeds["people"] => {
	return async () => {
		const people = await harness.snapshot(People, context);
		return (person) => ({ name: nameOf(people, person), picture: pictureOf(people, person) });
	};
};

type ConversationsNeedsDeps = {
	harness: Harness;
	/** The Harness clock. */
	now: () => number;
	/** The owner's address. */
	owner: string;
	costs: Pick<Ledger, "charge" | "refusalIn" | "flush">;
};

/** All of it but the watch on each answer (`answer-watch.ts`), which itself needs the recaps. */
export function conversationsNeeds({
	harness,
	now,
	owner,
	costs,
}: ConversationsNeedsDeps): Omit<ConversationsNeeds, "watchAnswer"> {
	return {
		messages,
		calls,
		owner,
		people: peopleOf(harness),
		leaving: async (person) => (await harness.snapshot(Removals, context))?.people[person] !== undefined,
		limits: { refusalIn: costs.refusalIn, recorded: costs.flush },
		chargeTitle: (conversation) => costs.charge("title", { conversation }),
		chargeRecap: (conversation, entry) => costs.charge("recap", { conversation, entry }),
		clockTool: CURRENT_TIME_TOOL,
		changedNotes: changedNotes({ ...notesNeeds, harness, now }),
		runTask,
		keepInProject: async (tx, id, files, sent, language) => {
			// Without the conversation once it was deleted, as when this commits just after the deletion.
			await collectIntoProject(tx, id, files, await chatSource(tx, id, sent), language);
		},
	};
}
