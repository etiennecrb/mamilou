// What a person does with the schedules (`schedules.ts`): their decision on a schedule's card, and what they change on
// the Scheduled page.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Conversation, ConversationId, Harness, TaskId, Tx } from "@earendil-works/pi-durable";
import type { Language } from "../i18n.ts";
import type { clocks } from "./clocks.ts";
import type { Messenger } from "./messaging.ts";
import type { modelChoices } from "./model-choice.ts";
import type { NotesData } from "./note-model.ts";
import { projectNote, readNotes } from "./notes.ts";
import { schedulingText } from "./schedule-prompt.ts";
import { nextDue, ScheduleError } from "./schedule-rules.ts";
import {
	actionOf,
	addSchedule,
	checkedFields,
	currentRuns,
	type DroppedSchedules,
	type Run,
	reachable,
	readSchedules,
	running,
	SCHEDULE_PROPOSAL_TOOLS,
	SCHEDULING,
	type Schedule,
	type ScheduleFields,
	type ScheduleProposal,
	ScheduleRuns,
	Schedules,
	type SchedulingData,
	scheduleProposalOf,
} from "./schedules.ts";
import { isForgotten, readable, Thread, type ThreadState } from "./threads.ts";
import { oneDecisionAtATime, openProposals, sentBefore } from "./transcript.ts";

const context = BACKGROUND_CONTEXT;

/** A schedule as the Scheduled page lists it: with its latest runs, and when it next runs while it runs. */
export type ScheduleItem = { schedule: Schedule; runs: Run[]; next?: number };

/** What the scheduler works with: the open Harness and its clocks, and what the agent knows of a conversation. */
type SchedulerDeps = {
	harness: Harness;
	clock: ReturnType<typeof clocks>;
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
 * Make `schedule` the family's, inside a commit. Everyone reads its runs' lines from then on: one keeps how the run
 * went, and what it said only when the family reads its conversation, not when that was its owner's own. One a run
 * paused stays paused, without the reason that run gave.
 */
async function giveToFamily(tx: Tx, schedule: Schedule): Promise<void> {
	delete schedule.owner;
	delete schedule.pausedBy;
	const { runs } = await tx.doc(ScheduleRuns, String(schedule.id), null);
	for (const run of runs) {
		if (run.conversation === undefined || (await tx.doc(Thread, run.conversation)).shared !== true) {
			delete run.text;
		}
	}
}

/** Project `project`'s schedules follow it to the family, inside the commit that gives it with its conversations. */
export async function giveSchedulesOf(tx: Tx, project: number): Promise<void> {
	for (const schedule of (await tx.doc(Schedules)).schedules) {
		if (schedule.project === project && schedule.owner !== undefined) {
			await giveToFamily(tx, schedule);
		}
	}
}

export function scheduler(deps: SchedulerDeps) {
	const { harness, clock: Clock, now, timeZone, models } = deps;
	const { threadOf, waitsOnAnswer, sendDecision, withheld } = deps.conversations;
	/** A schedule card's decision, one at a time. */
	const onlyOnce = oneDecisionAtATime();

	/**
	 * Decide on a proposed schedule. Approved, the app makes the card's change itself: a new schedule is theirs or the
	 * family's as they chose on the card, or its project's, with its clock armed, and on the entry of MODELS the card
	 * posted (`entry`): a name, `null` to follow `default`, or, from a card that offered none, the one picked for the
	 * conversation now. A change or a deletion applies only to the schedule as the card showed it (its version), one they
	 * reach, and keeps its entry. Then their decision is their next message, which the model reads as text. Only an open
	 * card takes one, once: the request ID is the call's, and a new schedule keeps the call it came from. A name that is
	 * no entry, unless it is the conversation's own that MODELS no longer has, is refused with UnknownEntry, the card
	 * left open.
	 */
	async function decideSchedule(
		conversation: Conversation,
		call: string,
		approved: boolean,
		family: boolean | undefined,
		language: Language,
		person: string,
		entry?: string | null,
	): Promise<"sent" | "closed"> {
		const requestId = `scheduling:${call}`;
		if (await sentBefore(harness, conversation.id, requestId)) {
			return "sent";
		}
		return onlyOnce(call, async () => {
			const open = await openProposals(conversation, SCHEDULE_PROPOSAL_TOOLS);
			const proposal = scheduleProposalOf(open.find((candidate) => candidate.call === call)?.details);
			if (proposal === undefined) {
				return "closed";
			}
			// Nothing changes while a limit keeps the decision from the model: the card waits for it to be raised.
			if (await withheld(conversation, person, requestId)) {
				return "sent";
			}
			const action = actionOf(proposal);
			// A project's schedule is its project's, which may have been given since its card was shown: the card offers no
			// choice then.
			const project = projectNote(await readNotes(harness, context), proposal.project?.id);
			const whose = project === undefined ? (family ?? proposal.family) : project.owner === undefined;
			const making = approved && action === "create";
			const schedule = making
				? await makeProposed(conversation, call, proposal, { family: whose, entry }, language, person)
				: proposal.id;
			const changed = approved && !making ? await changeProposed(proposal, language, person) : {};
			const data: SchedulingData = {
				call,
				action,
				approved,
				title: proposal.title,
				by: person,
				...(making ? { family: whose } : {}),
				...(schedule === undefined ? {} : { schedule }),
				...changed,
			};
			return sendDecision(conversation, person, language, {
				requestId,
				text: schedulingText(data, proposal, now(), timeZone),
				entry: { kind: SCHEDULING, data },
			});
		});
	}

	/**
	 * Make the new schedule `proposal` says, inside one commit: the family's or `person`'s, on the entry of MODELS its
	 * card posted, its clock armed. Its id; `undefined` when its time passed since the card was shown.
	 */
	async function makeProposed(
		conversation: Conversation,
		call: string,
		proposal: ScheduleProposal,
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
			const doc = await tx.doc(Schedules);
			const made = addSchedule(doc, fields, person, now(), { from, call, language });
			if (made.clock === undefined) {
				await Clock.arm(tx, made);
			}
			return made.id;
		}, context);
	}

	/**
	 * Make the change or the deletion `proposal` says, inside one commit, to the schedule as its card showed it. What the
	 * decision tells of it: that the schedule is paused, or why nothing was done (`missed`).
	 */
	async function changeProposed(
		proposal: ScheduleProposal,
		language: Language,
		person: string,
	): Promise<Pick<SchedulingData, "paused" | "missed">> {
		type Applied = Pick<SchedulingData, "paused" | "missed"> & { clock?: number };
		const { clock, ...told } = await harness.commit(async (tx): Promise<Applied> => {
			const found = (await tx.doc(Schedules)).schedules.find((candidate) => candidate.id === proposal.id);
			if (found === undefined || !reachable(found, person) || found.archived === true) {
				return { missed: "gone" };
			}
			if (found.changedAt !== proposal.version) {
				return { missed: "stale" };
			}
			if (actionOf(proposal) === "delete") {
				return { clock: await dropSchedule(tx, found.id) };
			}
			const old = rewrite(found, proposal, person, language) ? await Clock.arm(tx, found) : undefined;
			return { clock: old, ...(found.paused === true ? { paused: true } : {}) };
		}, context);
		await stopClock(clock, proposal.id);
		return told;
	}

	/**
	 * Take schedule `id` out of the schedules, with its runs, inside a commit. Its runs' conversations stay. Returns its
	 * clock, which the caller stops once the commit is done (`stopClock`).
	 */
	async function dropSchedule(tx: Tx, id: number): Promise<number | undefined> {
		const doc = await tx.doc(Schedules);
		const clock = doc.schedules.find((candidate) => candidate.id === id)?.clock;
		doc.schedules = doc.schedules.filter((kept) => kept.id !== id).map((kept) => ({ ...kept }));
		(await tx.doc(ScheduleRuns, String(id), null)).runs = [];
		return clock;
	}

	/**
	 * Abort a schedule's clock the commit just took off it, so it does not sleep on; a failure is only logged, since a
	 * clock that wakes to find another named, or none, stops by itself.
	 */
	async function stopClock(clock: number | undefined, schedule: number | undefined): Promise<void> {
		if (clock === undefined) {
			return;
		}
		await harness.abortTask(clock as TaskId, context).catch((error) => {
			console.error(`stopping an old clock of schedule ${schedule} failed; it stops itself when it wakes`, error);
		});
	}

	/** Schedule `id` of `doc`, when `person` reaches it; a ScheduleError otherwise. */
	function reached(doc: { schedules: Schedule[] }, id: number, person: string): Schedule {
		const schedule = doc.schedules.find((candidate) => candidate.id === id);
		if (schedule === undefined || !reachable(schedule, person)) {
			throw new ScheduleError("There is no such schedule.");
		}
		return schedule;
	}

	/**
	 * Gives `schedule` the title, prompt and rule `fields` say, changed by `person` now, in `language`: whether its rule
	 * changed, which gives it a new clock.
	 */
	function rewrite(
		schedule: Schedule,
		fields: Pick<Schedule, "title" | "prompt" | "rule">,
		person: string,
		language: Language,
	): boolean {
		const rearm = JSON.stringify(schedule.rule) !== JSON.stringify(fields.rule);
		schedule.title = fields.title;
		schedule.prompt = fields.prompt;
		schedule.rule = fields.rule;
		schedule.changedBy = person;
		schedule.changedAt = now();
		schedule.language = language;
		return rearm;
	}

	/**
	 * Change schedule `id` as `person`, inside one commit: `change` edits the draft, and the schedule gets a new clock
	 * when `rearm` says so; the old clock is aborted once the commit is in, and finds another named should it wake first.
	 * A ScheduleError when they do not reach it.
	 */
	async function changeSchedule(
		id: number,
		person: string,
		change: (schedule: Schedule, tx: Tx) => Promise<boolean> | boolean,
	): Promise<void> {
		const old = await harness.commit(async (tx) => {
			const schedule = reached(await tx.doc(Schedules), id, person);
			const rearm = await change(schedule, tx);
			return rearm ? await Clock.arm(tx, schedule) : undefined;
		}, context);
		await stopClock(old, id);
	}

	return {
		decide: decideSchedule,
		/**
		 * Stop the clocks of the schedules a commit dropped (`removeFromSchedules`), once it is stored, as deleting one
		 * does: a person's removal calls it (`removal.ts`). It never throws: a clock left asleep stops itself when it wakes.
		 */
		stopClocks: async (dropped: DroppedSchedules["clocks"]): Promise<void> => {
			await Promise.all(dropped.map(({ clock, schedule }) => stopClock(clock, schedule)));
		},
		/**
		 * What `person` does with schedules: theirs and the family's. Mamilou proposes them and they approve; on the
		 * Scheduled page they run one now, pause, archive or mute it, change it or delete it. Each change throws a
		 * ScheduleError, with the reason to show, when it cannot be made, as for a schedule they do not reach.
		 * `visibleNotes` are the notes they read, which name the projects a schedule can be in.
		 */
		of(person: string, visibleNotes: () => Promise<NotesData>) {
			return {
				/**
				 * Theirs and the family's, with their latest runs and when each next runs. A run's conversation they no
				 * longer read, deleted since, is not named.
				 */
				async list(): Promise<ScheduleItem[]> {
					const items: ScheduleItem[] = [];
					for (const schedule of (await readSchedules(harness, context)).schedules) {
						if (!reachable(schedule, person)) {
							continue;
						}
						const kept = (await harness.snapshot(ScheduleRuns, String(schedule.id), context))?.runs ?? [];
						const runs: Run[] = [];
						for (const run of await currentRuns(kept, waitsOnAnswer)) {
							const { conversation, ...rest } = run;
							runs.push(conversation === undefined || readable(await threadOf(conversation), person) ? run : rest);
						}
						const next = running(schedule) ? nextDue(schedule.rule, now(), timeZone) : undefined;
						items.push({ schedule, runs, ...(next === undefined ? {} : { next }) });
					}
					return items;
				},
				/** Run schedule `id` now, for them alone to hear of, unless a run of it is under way. */
				async runNow(id: number): Promise<void> {
					await harness.commit(async (tx) => {
						const schedule = reached(await tx.doc(Schedules), id, person);
						if (schedule.archived === true) {
							throw new ScheduleError("It is archived: bring it back first.");
						}
						const runs = (await tx.doc(ScheduleRuns, String(id), null)).runs;
						if (runs.some((run) => run.state === "running")) {
							throw new ScheduleError("A run of it is under way.");
						}
						const at = now();
						await Clock.openRun(tx, schedule, at, at, person);
					}, context);
				},
				/** Pause schedule `id`, or let it run again; either way, its run's reason for a pause no longer stands. */
				pause: (id: number, paused: boolean) =>
					changeSchedule(id, person, (schedule) => {
						if ((schedule.paused === true) === paused) {
							return false;
						}
						if (paused) {
							schedule.paused = true;
						} else {
							delete schedule.paused;
						}
						delete schedule.pausedBy;
						return true;
					}),
				/**
				 * Archive schedule `id`: it runs no more, and leaves the page's lists and the model's index, until they bring
				 * it back as it was, paused or not.
				 */
				archive: (id: number, archived: boolean) =>
					changeSchedule(id, person, (schedule) => {
						if ((schedule.archived === true) === archived) {
							return false;
						}
						if (archived) {
							schedule.archived = true;
						} else {
							delete schedule.archived;
						}
						return true;
					}),
				/** Turn a family schedule's notifications off for themselves, or on again. */
				mute: (id: number, muted: boolean) =>
					changeSchedule(id, person, (schedule) => {
						if (schedule.owner !== undefined) {
							throw new ScheduleError("Only the family's schedules are muted.");
						}
						const others = (schedule.muted ?? []).filter((email) => email !== person);
						schedule.muted = muted ? [...others, person] : others;
						return false;
					}),
				/**
				 * Change schedule `id`: its name, prompt and rule, whose it is and its project, which decides whose it is, and
				 * its entry of MODELS when `fields` names one (UnknownEntry for a name that is none). A change of rule, or of
				 * a single run's day, gives it a new clock.
				 */
				async edit(id: number, fields: ScheduleFields, language: Language): Promise<void> {
					if (fields.entry !== undefined) {
						models.check(fields.entry);
					}
					const project = fields.project === undefined ? undefined : projectNote(await visibleNotes(), fields.project);
					if (fields.project !== undefined && project === undefined) {
						throw new ScheduleError("There is no such project.");
					}
					const checked = checkedFields(
						{ ...fields, family: project === undefined ? fields.family : project.owner === undefined },
						now(),
						timeZone,
					);
					await changeSchedule(id, person, async (schedule, tx) => {
						const rearm = rewrite(schedule, checked, person, language);
						if (checked.family && schedule.owner !== undefined) {
							await giveToFamily(tx, schedule);
						} else if (!checked.family) {
							schedule.owner = person;
							delete schedule.muted;
						}
						if (project === undefined) {
							delete schedule.project;
						} else {
							schedule.project = project.id;
						}
						if (checked.entry !== undefined) {
							schedule.entry = checked.entry;
						}
						return rearm;
					});
				},
				/** Delete schedule `id`, and its clock. Its runs' conversations stay. */
				async remove(id: number): Promise<void> {
					let clock: number | undefined;
					await harness.commit(async (tx) => {
						reached(await tx.doc(Schedules), id, person);
						clock = await dropSchedule(tx, id);
					}, context);
					await stopClock(clock, id);
				},
			};
		},
	};
}

export type Scheduler = ReturnType<typeof scheduler>;
