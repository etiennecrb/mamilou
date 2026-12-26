// What the app gives the routines (`RoutinesNeeds`): whose a conversation and a project are, a run's conversation and
// what becomes of its message and its answer there, and a way to the devices of those it concerns.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, Harness, Tx } from "@earendil-works/pi-durable";
import { allowed } from "../extensions/approvals/gate.ts";
import type { Connectors } from "../extensions/connectors/connectors.ts";
import { cardAnswerOf } from "../extensions/conversations/message-model.ts";
import type { Messenger } from "../extensions/conversations/messaging.ts";
import type { modelChoices } from "../extensions/conversations/model-choice.ts";
import { audienceOf, isForgotten, readable, Thread, Title, threadState } from "../extensions/conversations/threads.ts";
import { reasonOf, turnEnd } from "../extensions/conversations/transcript.ts";
import { limitAfter } from "../extensions/conversations/withholding.ts";
import { Notes, notesFor, projectNote, readNotes } from "../extensions/notes/notes.ts";
import { type notifier, Push } from "../extensions/notifications/push.ts";
import { nameOf, People } from "../extensions/people/people.ts";
import type { RoutinesNeeds } from "../extensions/routines/routines-needs.ts";
import { entriesOf } from "../shared/scan.ts";
import { sentLine } from "../shared/zone.ts";
import type { openCards } from "./open-cards.ts";

const context = BACKGROUND_CONTEXT;

type RoutinesNeedsDeps = {
	timeZone: string;
	/** The Harness clock. */
	now: () => number;
	/** The app's own conversation (`home` in the jobs' `clocks.ts`). */
	home: (tx: Tx) => Promise<ConversationId>;
	/** What is open only once the extensions are made: nothing here is asked for before. */
	later: {
		harness(): Harness;
		models(): Pick<ReturnType<typeof modelChoices>, "check" | "pickedIn" | "picker" | "runIn">;
		connectors(): Pick<Connectors, "select">;
		messenger(): Pick<Messenger, "keptFromModel"> & Pick<RoutinesNeeds, "explainUnanswered" | "recapTurn">;
		cards(): Pick<ReturnType<typeof openCards>, "rests" | "untilRest" | "closing">;
		/** The first question a conversation's turn waits on, when it asked one. */
		questionWaiting: RoutinesNeeds["questionWaiting"];
		notifications(): Pick<Awaited<ReturnType<typeof notifier>>, "readers" | "deliver">;
	};
};

/** Inside a commit, whether the family reads conversation `id`: a project given takes its routines with it so. */
export const isShared: RoutinesNeeds["isShared"] = async (tx, id) => (await tx.doc(Thread, id)).shared === true;

export function routinesNeeds({ timeZone, now, home, later }: RoutinesNeedsDeps): RoutinesNeeds {
	const threadOf = (id: ConversationId) => threadState(later.harness(), id, context);
	return {
		timeZone,
		now,
		home,
		async placeOf(read, id, context) {
			const thread = await threadState(read, id, context);
			const { project, shared, routine } = thread;
			return { audience: audienceOf(thread), project, shared: shared === true, run: routine !== undefined };
		},
		reads: async (person, id) => readable(await threadOf(id), person),
		isShared,
		isForgotten,
		async projectsFor(read, audience, context) {
			const notes = notesFor(await readNotes(read, context), audience);
			return (id) => {
				const note = projectNote(notes, id);
				return note === undefined ? undefined : { title: note.title, family: note.owner === undefined };
			};
		},
		async isFamilyProject(read, id, context) {
			const note = projectNote(await readNotes(read, context), id);
			return note === undefined ? undefined : note.owner === undefined;
		},
		async names(read, context) {
			const people = (await read.snapshot(People, context)) ?? People.definition.initial();
			return (person) => nameOf(people, person);
		},
		checkEntry: (name) => later.models().check(name),
		pickedEntry: (tx, id) => later.models().pickedIn(tx, id),
		missingEntry: async (id) => (await later.models().picker(id)).missing,
		allowed,
		waitsOnAnswer: (id) => later.cards().rests(id),
		questionWaiting: later.questionWaiting,
		untilRest: (id, signal) => later.cards().untilRest(id, signal),
		stillRests: async (tx, id) => (await later.cards().closing(tx, id))?.rests === true,
		async answeredIn(id) {
			const conversation = await later.harness().conversation(id, context);
			const people = new Set<string>();
			for await (const entry of conversation === undefined ? [] : entriesOf(conversation, {}, context)) {
				const answer = cardAnswerOf(entry);
				if (answer !== undefined) {
					people.add(answer.by);
				}
			}
			return people;
		},
		async openConversation(tx, run) {
			const { id } = await tx.createConversation({ ownership: { kind: "ownerless" } });
			await later.models().runIn(tx, id, run.entry);
			const thread = await tx.doc(Thread, id);
			thread.owner = run.owner;
			thread.routine = run.routine;
			const project = projectNote(await tx.doc(Notes), run.project);
			if (project !== undefined) {
				thread.project = project.id;
			}
			if (run.family || (project !== undefined && project.owner === undefined)) {
				thread.shared = true;
			}
			(await tx.doc(Title, id)).title = run.title;
			// The connectors its owner has today, once it is marked shared: a family's run is offered nobody's own
			// connectors from its first turn. Its later messages follow the owner's choices as any conversation's do.
			await later.connectors().select(tx, id, new Map(), run.owner);
			return id;
		},
		isOpen: async (id) => (await threadOf(id)).visibility === "visible",
		sentLine: (at) => sentLine(at, undefined, timeZone),
		keptFromModel: (conversation, payer, message) => later.messenger().keptFromModel(conversation, payer, message),
		limitAfter,
		explainUnanswered: (...unanswered) => later.messenger().explainUnanswered(...unanswered),
		recapTurn: (...turn) => later.messenger().recapTurn(...turn),
		async turnEnd(conversation, from, to) {
			const { failed, error, line } = await turnEnd(conversation, from, to);
			return { failed, error, line };
		},
		reasonOf,
		async hideRun(tx, id) {
			const thread = await tx.doc(Thread, id);
			if (thread.quiet !== false) {
				thread.quiet = true;
			}
		},
		async notify(id, told, notice) {
			const { readers, deliver } = later.notifications();
			const thread = await threadOf(id);
			const devices = (await later.harness().snapshot(Push, context))?.devices ?? [];
			await deliver(
				devices.filter(({ person }) => readable(thread, person) && !readers.reads(person, id) && told(person)),
				(language) => {
					const { title, body, urgent } = notice(language);
					return { title, body, urgency: urgent ? "high" : "normal", path: `/c/${id}`, tag: `c${id}` };
				},
			);
		},
	};
}
