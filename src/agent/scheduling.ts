// What the app does with schedules beyond storing them (`schedules.ts`) and keeping their time (`clocks.ts`): a run's
// conversation, message and answer, what the conversation keeps of it and who hears of it; the decision on a
// schedule's card; and what a person changes on the Scheduled page.
import type { Context } from "@earendil-works/chord/context";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Conversation, ConversationId, Extension, Harness, TaskId, Tx } from "@earendil-works/pi-durable";
import { type Language, type MessageKey, t } from "../i18n.ts";
import { limitAfter } from "./caps.ts";
import type { clocks, RunInput, RunOutcome } from "./clocks.ts";
import type { Connectors } from "./connectors.ts";
import type { Messenger } from "./messaging.ts";
import type { modelChoices } from "./model-choice.ts";
import type { NotesData } from "./note-model.ts";
import { Notes, projectNote, readNotes } from "./notes.ts";
import { nameOf, type PeopleData } from "./people.ts";
import { type notifier, Push } from "./push.ts";
import {
	actionOf,
	addSchedule,
	checkedFields,
	currentRuns,
	type DroppedSchedules,
	NOTHING_TO_REPORT_TOOL,
	nextDue,
	notifies,
	type Run,
	reachable,
	running,
	SCHEDULE_PAUSE_TOOL,
	SCHEDULE_PROPOSAL_TOOLS,
	SCHEDULED,
	SCHEDULING,
	type Schedule,
	type ScheduledData,
	ScheduleError,
	type ScheduleFields,
	ScheduleRuns,
	Schedules,
	type SchedulesData,
	type SchedulingData,
	scheduledText,
	scheduleProposalOf,
	schedulingText,
} from "./schedules.ts";
import { oneLine, PREVIEW_MAX, visible } from "./text.ts";
import { isForgotten, readable, Thread, type ThreadState, Title } from "./threads.ts";
import { sentLine } from "./tools.ts";
import { oneDecisionAtATime, openProposals, reasonOf, sentBefore, turnEnd } from "./transcript.ts";
import type { Limit } from "./usage.ts";

const context = BACKGROUND_CONTEXT;

/** A schedule as the Scheduled page lists it: with its latest runs, and when it next runs while it runs. */
export type ScheduleItem = { schedule: Schedule; runs: Run[]; next?: number };

/** What the scheduler works with: the open Harness and its clocks, and what the agent does in any conversation. */
type SchedulerDeps = {
	harness: Harness;
	clock: ReturnType<typeof clocks>;
	/** The Harness clock. */
	now(): number;
	timeZone: string;
	/**
	 * The entries of MODELS (`model-choice.ts`): a name checked, a conversation's picked one, and a run's conversation
	 * set on its task's.
	 */
	models: Pick<ReturnType<typeof modelChoices>, "check" | "pickedIn" | "runIn">;
	/** `nothing_to_report`'s extension, which a run offers until it ends. */
	extensions: { run: Extension };
	/** Selects a run's conversation's extensions: its own, and its connectors as its owner has them. */
	connectors: Pick<Connectors, "select">;
	notifications: Pick<Awaited<ReturnType<typeof notifier>>, "readers" | "deliver">;
	conversations: {
		threadOf(id: ConversationId): Promise<ThreadState>;
		peopleNow(): Promise<PeopleData>;
	} & Pick<
		Messenger,
		| "explainUnanswered"
		| "recapTurn"
		| "waitsOnAnswer"
		| "questionWaiting"
		| "sendDecision"
		| "withheld"
		| "keptFromModel"
	>;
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
	const { harness, clock: Clock, now, timeZone, models, extensions, connectors } = deps;
	const { readers, deliver } = deps.notifications;
	const {
		threadOf,
		peopleNow,
		explainUnanswered,
		recapTurn,
		waitsOnAnswer,
		questionWaiting,
		sendDecision,
		withheld,
		keptFromModel,
	} = deps.conversations;
	/** A schedule card's decision, one at a time. */
	const onlyOnce = oneDecisionAtATime();

	/** Every schedule. */
	async function schedulesNow(): Promise<SchedulesData> {
		return (await harness.snapshot(Schedules, context)) ?? Schedules.definition.initial();
	}

	/**
	 * The conversation of `schedule`'s run due at `due`, made inside the commit that opens it: its owner's, or for the
	 * family's, shared, and owned by who ran it now or last changed it; in its project while that note is one, shared
	 * when the family's; on its entry of MODELS; named after it, and offered `nothing_to_report` until the run ends
	 * (`settleRun`).
	 */
	async function runConversation(tx: Tx, schedule: Schedule, by: string | undefined): Promise<ConversationId> {
		const record = await tx.createConversation({ ownership: { kind: "ownerless" } });
		const owner = schedule.owner ?? by ?? schedule.changedBy;
		await models.runIn(tx, record.id, schedule.entry);
		const thread = await tx.doc(Thread, record.id);
		thread.owner = owner;
		thread.schedule = schedule.id;
		const project = projectNote(await tx.doc(Notes), schedule.project);
		if (project !== undefined) {
			thread.project = project.id;
		}
		if (schedule.owner === undefined || (project !== undefined && project.owner === undefined)) {
			thread.shared = true;
		}
		(await tx.doc(Title, record.id)).title = schedule.title;
		// `nothing_to_report`, and the connectors its owner has today, once it is marked shared: a family's run is offered
		// nobody's own connectors from its first turn. Its later messages follow the owner's choices as any conversation's
		// do.
		await connectors.select(tx, record.id, new Map([[extensions.run, true]]), owner);
		return record.id;
	}

	/**
	 * A run's work: its message sent, which a retry after a restart finds by its request ID, and its answer waited for;
	 * then the turn recapped, and how it went. A conversation deleted meanwhile, a schedule deleted before the message
	 * went, or a run someone stopped, is stopped.
	 */
	async function runScheduled(input: RunInput, runContext: Context): Promise<RunOutcome> {
		const conversation = await harness.conversation(input.conversation, runContext);
		if (conversation === undefined || (await threadOf(input.conversation)).visibility !== "visible") {
			return { state: "stopped" };
		}
		const people = await peopleNow();
		const data: ScheduledData = {
			schedule: input.schedule,
			title: input.title,
			prompt: input.prompt,
			rule: input.rule,
			due: input.due,
			family: input.family,
			...(input.by === undefined ? {} : { by: input.by }),
		};
		const content = scheduledText(data, sentLine(now(), undefined, timeZone), {
			page: `/c/${input.conversation}`,
			...(input.owner === undefined ? {} : { owner: nameOf(people, input.owner) }),
			...(input.by === undefined ? {} : { by: nameOf(people, input.by) }),
		});
		const language =
			(await schedulesNow()).schedules.find((schedule) => schedule.id === input.schedule)?.language ?? "en";
		const requestId = `schedule:${input.schedule}:${input.due}`;
		const entry = { kind: SCHEDULED, data };
		// Its payer's cap reached, the run's message stays in its conversation under a notice, and goes no further.
		const capped = await keptFromModel(conversation, input.family ? undefined : input.owner, { requestId, entry });
		if (capped !== undefined) {
			return { state: "failed", limit: capped };
		}
		// Admitted in the commit that reads its schedule: one deleted since the run opened, as when its person left the
		// family, sends nothing, so no run of it starts once it is gone. A message a crashed attempt sent goes on.
		const admitted = await harness.commit(async (tx) => {
			const sent = await tx.submissionByRequest(conversation.id, requestId);
			const kept = (await tx.doc(Schedules)).schedules.some((schedule) => schedule.id === input.schedule);
			return sent === undefined && !kept
				? undefined
				: conversation.admit(tx, { type: "input", content, requestId, entry });
		}, runContext);
		const submission = admitted === undefined ? undefined : await harness.submission(admitted, runContext);
		if (submission === undefined) {
			return { state: "stopped" };
		}
		const settled = await submission.wait(runContext);
		await explainUnanswered(conversation, settled, input.title, language);
		if (settled.status === "unanswered" || settled.type !== "input") {
			return settled.status === "unanswered" && settled.reason === "aborted"
				? { state: "stopped" }
				: { state: "failed" };
		}
		// Stopped at its conversation's ceiling (`caps.ts`): the notice says so, and no recap costs more there.
		const stopped = await limitAfter(conversation, settled.answer, runContext);
		if (stopped !== undefined) {
			return { state: "failed", limit: stopped };
		}
		await recapTurn(conversation, settled.entry, settled.answer, language);
		const end = await turnEnd(conversation, settled.entry, settled.answer);
		if (end.failed) {
			return {
				state: "failed",
				...(end.error === undefined ? {} : { text: oneLine(visible(end.error), PREVIEW_MAX) }),
			};
		}
		const paused = await reasonOf(conversation, settled.entry, settled.answer, SCHEDULE_PAUSE_TOOL);
		const pausing = paused === undefined ? {} : { paused };
		const quiet = await reasonOf(conversation, settled.entry, settled.answer, NOTHING_TO_REPORT_TOOL);
		if (quiet !== undefined) {
			return { state: "quiet", text: quiet, ...pausing };
		}
		if (await waitsOnAnswer(conversation.id)) {
			// The model's words, read in other conversations as a run's line: one line, nothing a reader cannot see.
			const asked = await questionWaiting(conversation);
			const question = asked === undefined ? "" : oneLine(visible(asked), PREVIEW_MAX);
			return { state: "waiting", ...(question === "" ? {} : { text: question }), ...pausing };
		}
		return { state: "answered", ...(end.line === undefined ? {} : { text: end.line }), ...pausing };
	}

	/**
	 * What a run's conversation keeps of it once it ends, inside the commit that records how it went: it no longer offers
	 * `nothing_to_report` or `schedule_pause`, its library and connectors as they were; with nothing to report, or kept
	 * from the model by a monthly cap, the family's or a person's, so that it holds only its message, it stays out of the
	 * lists, reached from its line, unless someone wrote in it meanwhile. One stopped at its conversation's ceiling did
	 * work, and stays in them. One deleted meanwhile, erased by a start since, keeps nothing. A run that said its job is
	 * done pauses its own schedule, with its reason; its clock, no longer named, stops when it wakes. Returns what the
	 * run's line says of it.
	 */
	async function settleRun(tx: Tx, input: RunInput, outcome: RunOutcome): Promise<string | undefined> {
		if ((await tx.conversation(input.conversation)) === undefined) {
			return undefined;
		}
		const schedule = (await tx.doc(Schedules)).schedules.find((candidate) => candidate.id === input.schedule);
		const thread = await tx.doc(Thread, input.conversation);
		// Others read a schedule given away meanwhile: not what this run said in its owner's own conversation (`giveToFamily`).
		const told = schedule?.owner === input.owner || thread.shared === true;
		if (outcome.paused !== undefined && schedule !== undefined && running(schedule)) {
			schedule.paused = true;
			if (told) {
				schedule.pausedBy = { reason: outcome.paused, at: now() };
			}
			delete schedule.clock;
		}
		await connectors.select(tx, input.conversation, new Map([[extensions.run, false]]));
		const capped = outcome.state === "failed" && (outcome.limit === "family" || outcome.limit === "person");
		if ((outcome.state === "quiet" || capped) && thread.quiet !== false) {
			thread.quiet = true;
		}
		return told ? outcome.text : undefined;
	}

	/** What a failed run's notification says: that it failed, or the limit that kept it from the model or stopped it. */
	function failedKey(limit: Limit | undefined): MessageKey {
		if (limit === undefined) {
			return "pushScheduleFailed";
		}
		return limit === "ceiling" ? "pushScheduleCeiling" : "pushScheduleCapped";
	}

	/**
	 * Tell whom a run concerns how it went, on their devices, each in its language. Someone's run now tells them alone; a
	 * person's schedule tells them; the family's tells everyone who did not mute it, everyone when a card waits for an
	 * answer, and only who last changed it when it failed. Nothing for a run with nothing to report, or stopped, nor for
	 * one a page of theirs shows.
	 */
	async function notifyRun(input: RunInput, outcome: RunOutcome): Promise<void> {
		const { state } = outcome;
		if (state !== "answered" && state !== "waiting" && state !== "failed") {
			return;
		}
		try {
			const thread = await threadOf(input.conversation);
			const schedule = (await schedulesNow()).schedules.find((candidate) => candidate.id === input.schedule);
			const told = (person: string): boolean => {
				if (!readable(thread, person) || readers.reads(person, input.conversation)) {
					return false;
				}
				if (input.by !== undefined) {
					return person === input.by;
				}
				if (!input.family) {
					return person === input.owner;
				}
				if (state === "failed") {
					return person === (schedule?.changedBy ?? input.changedBy);
				}
				return state === "waiting" || notifies({ muted: schedule?.muted }, person);
			};
			const devices = (await harness.snapshot(Push, context))?.devices.filter((device) => told(device.person)) ?? [];
			await deliver(devices, (language) => ({
				title: input.title,
				body:
					state === "failed"
						? t(language, failedKey(outcome.limit))
						: (outcome.text ?? t(language, state === "waiting" ? "threadWaiting" : "pushAnswered")),
				urgency: state === "waiting" ? "high" : "normal",
				path: `/c/${input.conversation}`,
				tag: `c${input.conversation}`,
			}));
		} catch (error) {
			console.error(`notifying about the run in conversation ${input.conversation} failed`, error);
		}
	}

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
			let schedule = proposal.id;
			let missed: SchedulingData["missed"];
			let paused = false;
			if (approved && action === "create") {
				schedule = await harness.commit(async (tx) => {
					const picked = await models.pickedIn(tx, conversation.id);
					if (typeof entry === "string" && entry !== picked) {
						models.check(entry);
					}
					const fields = {
						...proposal,
						family: whose,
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
			} else if (approved) {
				let old: number | undefined;
				missed = await harness.commit(async (tx) => {
					const doc = await tx.doc(Schedules);
					const found = doc.schedules.find((candidate) => candidate.id === proposal.id);
					if (found === undefined || !reachable(found, person) || found.archived === true) {
						return "gone";
					}
					if (found.changedAt !== proposal.version) {
						return "stale";
					}
					if (action === "delete") {
						old = await dropSchedule(tx, found.id);
						return undefined;
					}
					old = rewrite(found, proposal, person, language) ? await Clock.arm(tx, found) : undefined;
					paused = found.paused === true;
					return undefined;
				}, context);
				await stopClock(old, proposal.id);
			}
			const data: SchedulingData = {
				call,
				action,
				approved,
				title: proposal.title,
				by: person,
				...(approved && action === "create" ? { family: whose } : {}),
				...(schedule === undefined ? {} : { schedule }),
				...(paused ? { paused } : {}),
				...(missed === undefined ? {} : { missed }),
			};
			return sendDecision(conversation, person, language, {
				requestId,
				text: schedulingText(data, proposal, now(), timeZone),
				entry: { kind: SCHEDULING, data },
			});
		});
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
		/** A run's work, which the clocks reach (`ClockHost`). */
		runs: { conversationFor: runConversation, run: runScheduled, settle: settleRun, notify: notifyRun },
		decide: decideSchedule,
		/**
		 * Stop the clocks of the schedules a commit dropped (`removeFromSchedules`), once it is stored, as deleting one
		 * does: `removePerson` in `agent.ts` calls it. It never throws: a clock left asleep stops itself when it wakes.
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
					for (const schedule of (await schedulesNow()).schedules) {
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
