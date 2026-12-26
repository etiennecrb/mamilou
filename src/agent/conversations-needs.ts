// What the app gives the conversations (`ConversationsNeeds`): what each of the others does with a conversation, in the
// commits the conversations open. The kinds of messages and of cards are in `messages.ts`, which the pages read too.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { copyAllowances, forgetAllowances } from "../extensions/approvals/allowances.ts";
import { copyBuilder } from "../extensions/cliquet-apps/apps-builder.ts";
import { copySwitches } from "../extensions/connectors/connector-model.ts";
import type { Connectors } from "../extensions/connectors/connectors.ts";
import type { ConversationsNeeds } from "../extensions/conversations/conversations-needs.ts";
import { joinsTurn } from "../extensions/conversations/own-turn.ts";
import { changedNotes } from "../extensions/notes/note-changed.ts";
import { NOTE_EDIT_TOOL } from "../extensions/notes/note-model.ts";
import { NotesSeen, notesChangedBy, notesFor, projectNote, readNotes } from "../extensions/notes/notes.ts";
import { nameOf, People, pictureOf } from "../extensions/people/people.ts";
import { Removals } from "../extensions/people/removals.ts";
import {
	NOTHING_TO_REPORT_TOOL,
	offerRunTools,
	offersRunTools,
	ROUTINE_RUN_TASK,
	SCHEDULE_PAUSE_TOOL,
} from "../extensions/routines/routines.ts";
import { conversationDir } from "../extensions/sandbox/sandbox.ts";
import { ARTIFACT_TOOL } from "../extensions/sandbox/workspace.ts";
import type { Ledger } from "../extensions/usage/usage.ts";
import { carrySpend } from "../extensions/usage/usage-model.ts";
import { t } from "../i18n.ts";
import type { JoinsTurn } from "../shared/waiting-calls.ts";
import { toolLabelKey } from "./built-in-connectors.ts";
import { chatSource, deleteThreads } from "./forget.ts";
import { collectIntoProject, dropOtherProjects } from "./library-needs.ts";
import { calls, messages } from "./messages.ts";
import { notesNeeds } from "./notes-needs.ts";
import { detailsOf, type openCards } from "./open-cards.ts";
import { CURRENT_TIME_TOOL } from "./tools.ts";

const context = BACKGROUND_CONTEXT;

/** The task of a routine's run (`RunInput` in `routine-clock.ts`), for the purge. */
export const runTask: ConversationsNeeds["runTask"] = {
	kind: ROUTINE_RUN_TASK,
	conversation: "conversation",
	erased: ["conversation", "title", "prompt", "by", "changedBy", "owner"],
};

/** Which messages a conversation's turn under way reads, for the calls that ask. */
export const ownTurn: JoinsTurn = (tx, id) => joinsTurn(tx, id, messages);

/** What people are called and their pictures, as `harness` has them. */
export const peopleOf = (harness: Pick<Harness, "snapshot">): ConversationsNeeds["people"] => {
	return async () => {
		const people = await harness.snapshot(People, context);
		return (person) => ({ name: nameOf(people, person), picture: pictureOf(people, person) });
	};
};

export const untitled: ConversationsNeeds["untitled"] = (language) => t(language, "newConversation");

/**
 * The app's tools that change something beyond their conversation: an answer that called one is not asked again, which
 * would do it twice. The app's other tools, and the built-in connectors', read, wait for a person's yes, after which
 * nothing is asked again, or write in the conversation's own workspace, of which a version gets nothing the
 * answers it replaces made; any other tool, an added connector's, counts as a change, since nothing says it is not one.
 */
const CHANGING_TOOLS = new Set<string>([NOTE_EDIT_TOOL, NOTHING_TO_REPORT_TOOL, SCHEDULE_PAUSE_TOOL]);

/** What the app names a tool for the model. */
const stepLabel = (name: string): string | undefined => {
	const key = toolLabelKey(name);
	return key && t("en", key);
};

/** How the assistant hands a file over (`workspace.ts`), from the directory each conversation has (`sandbox.ts`). */
export const fileHandOver: ConversationsNeeds["handOver"] = { tool: ARTIFACT_TOOL, dirOf: conversationDir };

type ConversationsNeedsDeps = {
	harness: Harness;
	/** The Harness clock. */
	now: () => number;
	/** The owner's address. */
	owner: string;
	costs: Pick<Ledger, "charge" | "refusalIn" | "flush">;
	connectors: Pick<Connectors, "of" | "sync" | "inherit">;
	cards: Pick<ReturnType<typeof openCards>, "rests" | "asked" | "closing" | "wake">;
};

/** All of it but two parts made from the rest: the watch on each answer (`answer-watch.ts`), and giving the library. */
export function conversationsNeeds({
	harness,
	now,
	owner,
	costs,
	connectors,
	cards,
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
		syncConnectors: connectors.sync,
		cards: {
			rests: cards.rests,
			waiting: async (id) => detailsOf(await cards.asked(id)),
			open: cards.closing,
			closed: cards.wake,
		},
		fork: {
			// What it was given beside its messages, each kept by its own extension: Pi Durable copies them in a fork.
			copyGiven: async (tx, from, to) => {
				await copySwitches(tx, from, to);
				await copyAllowances(tx, from, to);
				await copyBuilder(tx, from, to);
			},
			copySpend: carrySpend,
			forgetAllowed: forgetAllowances,
			forgetNotes: async (tx, id) => {
				await tx.retireDoc(NotesSeen, id);
			},
			inherit: connectors.inherit,
			endRun: (tx, id) => offerRunTools(tx, id, false),
		},
		offersRunTools,
		stepLabel,
		changesElsewhere: (name) => stepLabel(name) === undefined || CHANGING_TOOLS.has(name),
		handOver: fileHandOver,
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
