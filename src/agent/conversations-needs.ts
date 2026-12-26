// What the app gives the conversations (`ConversationsNeeds`): what each of the others does with a conversation, in the
// commits the conversations open. The kinds of messages and of cards are in `messages.ts`, which the pages read too.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { Connectors } from "../extensions/connectors/connectors.ts";
import type { ConversationsNeeds } from "../extensions/conversations/conversations-needs.ts";
import { changedNotes } from "../extensions/notes/note-changed.ts";
import { notesChangedBy, notesFor, projectNote, readNotes } from "../extensions/notes/notes.ts";
import { nameOf, People, pictureOf } from "../extensions/people/people.ts";
import { Removals } from "../extensions/people/removals.ts";
import { ROUTINE_RUN_TASK } from "../extensions/routines/routines.ts";
import type { Ledger } from "../extensions/usage/usage.ts";
import { t } from "../i18n.ts";
import { chatSource, deleteThreads } from "./forget.ts";
import { collectIntoProject, dropOtherProjects } from "./library-needs.ts";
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

export const untitled: ConversationsNeeds["untitled"] = (language) => t(language, "newConversation");

type ConversationsNeedsDeps = {
	harness: Harness;
	/** The Harness clock. */
	now: () => number;
	/** The owner's address. */
	owner: string;
	costs: Pick<Ledger, "charge" | "refusalIn" | "flush">;
	connectors: Pick<Connectors, "of">;
};

/** All of it but two parts made from the rest: the watch on each answer (`answer-watch.ts`), and giving the library. */
export function conversationsNeeds({
	harness,
	now,
	owner,
	costs,
	connectors,
}: ConversationsNeedsDeps): Omit<ConversationsNeeds, "watchAnswer" | "giveLibrary"> {
	return {
		messages,
		calls,
		owner,
		people: peopleOf(harness),
		untitled,
		async notesOf(person, language) {
			const notes = notesFor(await readNotes(harness, context), { person });
			const changedBy = notesChangedBy(notes);
			return {
				project: (id) => {
					const note = projectNote(notes, id);
					return note && { id: note.id, title: note.title, family: note.owner === undefined };
				},
				changedIn: (id) =>
					(changedBy.get(id) ?? []).map((note) =>
						note.special === undefined ? note.title : t(language, "noteFamily"),
					),
			};
		},
		async familyProjects() {
			const notes = await readNotes(harness, context);
			return (id) => {
				const note = projectNote(notes, id);
				return note && note.owner === undefined;
			};
		},
		leaveProject: (tx, id) => dropOtherProjects(tx, id, undefined),
		deleteThreads,
		startConnectors: (person, id, switches) => connectors.of(person).start(id, switches),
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
