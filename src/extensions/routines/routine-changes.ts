// What a person does with the routines (`routines.ts`): their decision on a routine's card, and what they change on
// the Scheduled page.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Conversation, ConversationId, Harness, TaskId, Tx } from "@earendil-works/pi-durable";
import type { Language } from "../../shared/language.ts";
import type { Messenger } from "../conversations/messaging.ts";
import type { modelChoices } from "../conversations/model-choice.ts";
import { isForgotten, readable, Thread, type ThreadState } from "../conversations/threads.ts";
import { oneDecisionAtATime, openProposals, sentBefore } from "../conversations/transcript.ts";
import type { NotesData } from "../notes/note-model.ts";
import { projectNote, readNotes } from "../notes/notes.ts";
import type { routineClocks } from "./routine-clock.ts";
import { routineDecisionText } from "./routine-prompt.ts";
import { nextDue, RoutineError } from "./routine-rules.ts";
import {
	actionOf,
	addRoutine,
	checkedFields,
	currentRuns,
	type DroppedRoutines,
	ROUTINE_DECISION,
	ROUTINE_PROPOSAL_TOOLS,
	type Routine,
	type RoutineDecisionData,
	type RoutineFields,
	type RoutineProposal,
	RoutineRuns,
	Routines,
	type Run,
	reachable,
	readRoutines,
	routineProposalOf,
	running,
} from "./routines.ts";

const context = BACKGROUND_CONTEXT;

/** A routine as the Scheduled page lists it: with its latest runs, and when it next runs while it runs. */
export type RoutineItem = { routine: Routine; runs: Run[]; next?: number };

/** What these changes work with: the open Harness and its clocks, and what the agent knows of a conversation. */
type RoutineChangesDeps = {
	harness: Harness;
	clock: ReturnType<typeof routineClocks>;
	/** The Harness clock. */
	now(): number;
	timeZone: string;
	/** The entries of MODELS (`model-choice.ts`): a name checked, and a conversation's picked one. */
	models: Pick<ReturnType<typeof modelChoices>, "check" | "pickedIn">;
	conversations: {
		threadOf(id: ConversationId): Promise<ThreadState>;
	} & Pick<Messenger, "waitsOnAnswer" | "sendDecision" | "withheld">;
};

/**
 * Make `routine` the family's, inside a commit. Everyone reads its runs' lines from then on: one keeps how the run
 * went, and what it said only when the family reads its conversation, not when that was its owner's own. One a run
 * paused stays paused, without the reason that run gave.
 */
async function giveToFamily(tx: Tx, routine: Routine): Promise<void> {
	delete routine.owner;
	delete routine.pausedBy;
	const { runs } = await tx.doc(RoutineRuns, String(routine.id), null);
	for (const run of runs) {
		if (run.conversation === undefined || (await tx.doc(Thread, run.conversation)).shared !== true) {
			delete run.text;
		}
	}
}

/** Project `project`'s routines follow it to the family, inside the commit that gives it with its conversations. */
export async function giveRoutinesOf(tx: Tx, project: number): Promise<void> {
	for (const routine of (await tx.doc(Routines)).routines) {
		if (routine.project === project && routine.owner !== undefined) {
			await giveToFamily(tx, routine);
		}
	}
}

export function routineChanges(deps: RoutineChangesDeps) {
	const { harness, clock: Clock, now, timeZone, models } = deps;
	const { threadOf, waitsOnAnswer, sendDecision, withheld } = deps.conversations;
	/** A routine card's decision, one at a time. */
	const onlyOnce = oneDecisionAtATime();

	/**
	 * Decide on a proposed routine. Approved, the app makes the card's change itself: a new routine is theirs or the
	 * family's as they chose on the card, or its project's, with its clock armed, and on the entry of MODELS the card
	 * posted (`entry`): a name, `null` to follow `default`, or, from a card that offered none, the one picked for the
	 * conversation now. A change or a deletion applies only to the routine as the card showed it (its version), one they
	 * reach, and keeps its entry. Then their decision is their next message, which the model reads as text. Only an open
	 * card takes one, once: the request ID is the call's, and a new routine keeps the call it came from. A name that is
	 * no entry, unless it is the conversation's own that MODELS no longer has, is refused with UnknownEntry, the card
	 * left open.
	 */
	async function decideRoutine(
		conversation: Conversation,
		call: string,
		approved: boolean,
		family: boolean | undefined,
		language: Language,
		person: string,
		entry?: string | null,
	): Promise<"sent" | "closed"> {
		const requestId = `routine:${call}`;
		if (await sentBefore(harness, conversation.id, requestId)) {
			return "sent";
		}
		return onlyOnce(call, async () => {
			const open = await openProposals(conversation, ROUTINE_PROPOSAL_TOOLS);
			const proposal = routineProposalOf(open.find((candidate) => candidate.call === call)?.details);
			if (proposal === undefined) {
				return "closed";
			}
			// Nothing changes while a limit keeps the decision from the model: the card waits for it to be raised.
			if (await withheld(conversation, person, requestId)) {
				return "sent";
			}
			const action = actionOf(proposal);
			// A project's routine is its project's, which may have been given since its card was shown: the card offers no
			// choice then.
			const project = projectNote(await readNotes(harness, context), proposal.project?.id);
			const whose = project === undefined ? (family ?? proposal.family) : project.owner === undefined;
			const making = approved && action === "create";
			const routine = making
				? await makeProposed(conversation, call, proposal, { family: whose, entry }, language, person)
				: proposal.id;
			const changed = approved && !making ? await changeProposed(proposal, language, person) : {};
			const data: RoutineDecisionData = {
				call,
				action,
				approved,
				title: proposal.title,
				by: person,
				...(making ? { family: whose } : {}),
				...(routine === undefined ? {} : { routine }),
				...changed,
			};
			return sendDecision(conversation, person, language, {
				requestId,
				text: routineDecisionText(data, proposal, now(), timeZone),
				entry: { kind: ROUTINE_DECISION, data },
			});
		});
	}

	/**
	 * Make the new routine `proposal` says, inside one commit: the family's or `person`'s, on the entry of MODELS its
	 * card posted, its clock armed. Its id; `undefined` when its time passed since the card was shown.
	 */
	async function makeProposed(
		conversation: Conversation,
		call: string,
		proposal: RoutineProposal,
		{ family, entry }: { family: boolean; entry: string | null | undefined },
		language: Language,
		person: string,
	): Promise<number | undefined> {
		return harness.commit(async (tx) => {
			const picked = await models.pickedIn(tx, conversation.id);
			if (typeof entry === "string" && entry !== picked) {
				models.check(entry);
			}
			const fields = {
				...proposal,
				family,
				project: proposal.project?.id,
				entry: entry === undefined ? picked : (entry ?? undefined),
			};
			if (nextDue(fields.rule, now(), timeZone) === undefined) {
				return undefined;
			}
			// A decision that commits just after its conversation was deleted doesn't name it (`isForgotten`).
			const from = (await isForgotten(tx, conversation.id)) ? undefined : conversation.id;
			const doc = await tx.doc(Routines);
			const made = addRoutine(doc, fields, person, now(), { from, call, language });
			if (made.clock === undefined) {
				await Clock.arm(tx, made);
			}
			return made.id;
		}, context);
	}

	/**
	 * Make the change or the deletion `proposal` says, inside one commit, to the routine as its card showed it. What the
	 * decision tells of it: that the routine is paused, or why nothing was done (`missed`).
	 */
	async function changeProposed(
		proposal: RoutineProposal,
		language: Language,
		person: string,
	): Promise<Pick<RoutineDecisionData, "paused" | "missed">> {
		type Applied = Pick<RoutineDecisionData, "paused" | "missed"> & { clock?: number };
		const { clock, ...told } = await harness.commit(async (tx): Promise<Applied> => {
			const found = (await tx.doc(Routines)).routines.find((candidate) => candidate.id === proposal.id);
			if (found === undefined || !reachable(found, person) || found.archived === true) {
				return { missed: "gone" };
			}
			if (found.changedAt !== proposal.version) {
				return { missed: "stale" };
			}
			if (actionOf(proposal) === "delete") {
				return { clock: await dropRoutine(tx, found.id) };
			}
			const old = rewrite(found, proposal, person, language) ? await Clock.arm(tx, found) : undefined;
			return { clock: old, ...(found.paused === true ? { paused: true } : {}) };
		}, context);
		await stopClock(clock, proposal.id);
		return told;
	}

	/**
	 * Take routine `id` out of the routines, with its runs, inside a commit. Its runs' conversations stay. Returns its
	 * clock, which the caller stops once the commit is done (`stopClock`).
	 */
	async function dropRoutine(tx: Tx, id: number): Promise<number | undefined> {
		const doc = await tx.doc(Routines);
		const clock = doc.routines.find((candidate) => candidate.id === id)?.clock;
		doc.routines = doc.routines.filter((kept) => kept.id !== id).map((kept) => ({ ...kept }));
		(await tx.doc(RoutineRuns, String(id), null)).runs = [];
		return clock;
	}

	/**
	 * Abort a routine's clock the commit just took off it, so it does not sleep on; a failure is only logged, since a
	 * clock that wakes to find another named, or none, stops by itself.
	 */
	async function stopClock(clock: number | undefined, routine: number | undefined): Promise<void> {
		if (clock === undefined) {
			return;
		}
		await harness.abortTask(clock as TaskId, context).catch((error) => {
			console.error(`stopping an old clock of schedule ${routine} failed; it stops itself when it wakes`, error);
		});
	}

	/** Routine `id` of `doc`, when `person` reaches it; a RoutineError otherwise. */
	function reached(doc: { routines: Routine[] }, id: number, person: string): Routine {
		const routine = doc.routines.find((candidate) => candidate.id === id);
		if (routine === undefined || !reachable(routine, person)) {
			throw new RoutineError("There is no such schedule.");
		}
		return routine;
	}

	/**
	 * Gives `routine` the title, prompt and rule `fields` say, changed by `person` now, in `language`: whether its rule
	 * changed, which gives it a new clock.
	 */
	function rewrite(
		routine: Routine,
		fields: Pick<Routine, "title" | "prompt" | "rule">,
		person: string,
		language: Language,
	): boolean {
		const rearm = JSON.stringify(routine.rule) !== JSON.stringify(fields.rule);
		routine.title = fields.title;
		routine.prompt = fields.prompt;
		routine.rule = fields.rule;
		routine.changedBy = person;
		routine.changedAt = now();
		routine.language = language;
		return rearm;
	}

	/**
	 * Change routine `id` as `person`, inside one commit: `change` edits the draft, and the routine gets a new clock
	 * when `rearm` says so; the old clock is aborted once the commit is in, and finds another named should it wake first.
	 * A RoutineError when they do not reach it.
	 */
	async function changeRoutine(
		id: number,
		person: string,
		change: (routine: Routine, tx: Tx) => Promise<boolean> | boolean,
	): Promise<void> {
		const old = await harness.commit(async (tx) => {
			const routine = reached(await tx.doc(Routines), id, person);
			const rearm = await change(routine, tx);
			return rearm ? await Clock.arm(tx, routine) : undefined;
		}, context);
		await stopClock(old, id);
	}

	return {
		decide: decideRoutine,
		/**
		 * Stop the clocks of the routines a commit dropped (`removeFromRoutines`), once it is stored, as deleting one
		 * does: a person's removal calls it (`removal.ts`). It never throws: a clock left asleep stops itself when it wakes.
		 */
		stopClocks: async (dropped: DroppedRoutines["clocks"]): Promise<void> => {
			await Promise.all(dropped.map(({ clock, routine }) => stopClock(clock, routine)));
		},
		/**
		 * What `person` does with routines: theirs and the family's. Mamilou proposes them and they approve; on the
		 * Scheduled page they run one now, pause, archive or mute it, change it or delete it. Each change throws a
		 * RoutineError, with the reason to show, when it cannot be made, as for a routine they do not reach.
		 * `visibleNotes` are the notes they read, which name the projects a routine can be in.
		 */
		of(person: string, visibleNotes: () => Promise<NotesData>) {
			return {
				/**
				 * Theirs and the family's, with their latest runs and when each next runs. A run's conversation they no
				 * longer read, deleted since, is not named.
				 */
				async list(): Promise<RoutineItem[]> {
					const items: RoutineItem[] = [];
					for (const routine of (await readRoutines(harness, context)).routines) {
						if (!reachable(routine, person)) {
							continue;
						}
						const kept = (await harness.snapshot(RoutineRuns, String(routine.id), context))?.runs ?? [];
						const runs: Run[] = [];
						for (const run of await currentRuns(kept, waitsOnAnswer)) {
							const { conversation, ...rest } = run;
							runs.push(conversation === undefined || readable(await threadOf(conversation), person) ? run : rest);
						}
						const next = running(routine) ? nextDue(routine.rule, now(), timeZone) : undefined;
						items.push({ routine, runs, ...(next === undefined ? {} : { next }) });
					}
					return items;
				},
				/** Run routine `id` now, for them alone to hear of, unless a run of it is under way. */
				async runNow(id: number): Promise<void> {
					await harness.commit(async (tx) => {
						const routine = reached(await tx.doc(Routines), id, person);
						if (routine.archived === true) {
							throw new RoutineError("It is archived: bring it back first.");
						}
						const runs = (await tx.doc(RoutineRuns, String(id), null)).runs;
						if (runs.some((run) => run.state === "running")) {
							throw new RoutineError("A run of it is under way.");
						}
						const at = now();
						await Clock.openRun(tx, routine, at, at, person);
					}, context);
				},
				/** Pause routine `id`, or let it run again; either way, its run's reason for a pause no longer stands. */
				pause: (id: number, paused: boolean) =>
					changeRoutine(id, person, (routine) => {
						if ((routine.paused === true) === paused) {
							return false;
						}
						if (paused) {
							routine.paused = true;
						} else {
							delete routine.paused;
						}
						delete routine.pausedBy;
						return true;
					}),
				/**
				 * Archive routine `id`: it runs no more, and leaves the page's lists and the model's index, until they bring
				 * it back as it was, paused or not.
				 */
				archive: (id: number, archived: boolean) =>
					changeRoutine(id, person, (routine) => {
						if ((routine.archived === true) === archived) {
							return false;
						}
						if (archived) {
							routine.archived = true;
						} else {
							delete routine.archived;
						}
						return true;
					}),
				/** Turn a family routine's notifications off for themselves, or on again. */
				mute: (id: number, muted: boolean) =>
					changeRoutine(id, person, (routine) => {
						if (routine.owner !== undefined) {
							throw new RoutineError("Only the family's schedules are muted.");
						}
						const others = (routine.muted ?? []).filter((email) => email !== person);
						routine.muted = muted ? [...others, person] : others;
						return false;
					}),
				/**
				 * Change routine `id`: its name, prompt and rule, whose it is and its project, which decides whose it is, and
				 * its entry of MODELS when `fields` names one (UnknownEntry for a name that is none). A change of rule, or of
				 * a single run's day, gives it a new clock.
				 */
				async edit(id: number, fields: RoutineFields, language: Language): Promise<void> {
					if (fields.entry !== undefined) {
						models.check(fields.entry);
					}
					const project = fields.project === undefined ? undefined : projectNote(await visibleNotes(), fields.project);
					if (fields.project !== undefined && project === undefined) {
						throw new RoutineError("There is no such project.");
					}
					const checked = checkedFields(
						{ ...fields, family: project === undefined ? fields.family : project.owner === undefined },
						now(),
						timeZone,
					);
					await changeRoutine(id, person, async (routine, tx) => {
						const rearm = rewrite(routine, checked, person, language);
						if (checked.family && routine.owner !== undefined) {
							await giveToFamily(tx, routine);
						} else if (!checked.family) {
							routine.owner = person;
							delete routine.muted;
						}
						if (project === undefined) {
							delete routine.project;
						} else {
							routine.project = project.id;
						}
						if (checked.entry !== undefined) {
							routine.entry = checked.entry;
						}
						return rearm;
					});
				},
				/** Delete routine `id`, and its clock. Its runs' conversations stay. */
				async remove(id: number): Promise<void> {
					let clock: number | undefined;
					await harness.commit(async (tx) => {
						reached(await tx.doc(Routines), id, person);
						clock = await dropRoutine(tx, id);
					}, context);
					await stopClock(clock, id);
				},
			};
		},
	};
}

export type RoutineChanges = ReturnType<typeof routineChanges>;
