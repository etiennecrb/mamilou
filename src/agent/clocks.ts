// The app's clocks: work that runs at a set time with nobody watching. Each is a Pi Durable task that sleeps until it
// is due (`sleepUntil`), so it outlives restarts and deploys, and commits what it did with its next sleep, so it never
// does it twice. A task needs a conversation to own it: the clocks are background tasks of one conversation of the
// app's own, made at the first start, which is never listed, never taken as a new chat and never purged
// (`visibility: "app"`).
//
// A schedule's clock (`routines.clock`) opens each run in the commit that arms its next sleep: the run's
// conversation, its line on the Scheduled page, and its task (`routines.run`), which sends the schedule's message,
// waits for the answer, after a restart too, records how it went and tells whom it concerns. A run more than LATE_MS
// late, the app down meanwhile, is skipped and says so: a clock never runs twice to catch up. A schedule changed or
// paused gets a new clock in the commit that changes it, and its old one, which finds another clock named on waking,
// stops; the caller aborts it too, so it does not sleep on.
//
// The app's own jobs (`jobs.clock`) are code, not conversations: each changes its documents in the commit that arms its
// next sleep, as emptying the notes' trash does.
//
// A task is named after its extension: a schedule's two go in the schedules' (`schedule-tools.ts`), and the jobs' in
// `jobs`, made here, which also names the document that holds the clocks' conversation (`jobs.home`).

import type { Context } from "@earendil-works/chord/context";
import {
	type ConversationId,
	DEFAULT_RESTART_LIMIT,
	defineDoc,
	defineExtension,
	defineTask,
	type Harness,
	type NextTaskState,
	type TaskId,
	type TaskRecord,
	type Tx,
} from "@earendil-works/pi-durable";
import { everyItem } from "./scan.ts";
import { nextDue, type Rule } from "./schedule-rules.ts";
import {
	LATE_MS,
	type RunState,
	running,
	SCHEDULE_RUN_TASK,
	type Schedule,
	type ScheduledData,
	ScheduleRuns,
	Schedules,
	withRun,
} from "./schedules.ts";
import { Thread } from "./threads.ts";
import type { Limit } from "./usage-limits.ts";
import { DAY_MS } from "./zone.ts";

/** The app's own conversation, which owns the clocks, by its id, once made. */
const Clocks = defineDoc<{ conversation?: number }>({
	kind: "jobs.home",
	version: 1,
	scope: "session",
	initial: () => ({}),
	checkpointWhen: () => true,
});

/** One of the app's own jobs: when it runs, and what it does, inside the commit that arms its next sleep. */
type Job = { name: string; rule: Rule; run(tx: Tx, now: number): Promise<void> };

/**
 * A run: its message, which holds its schedule as it was when the run began, when it was due and who asked for it when
 * someone ran it now; its conversation; and whose the schedule was and who last changed it then. Once the run is over
 * and its conversation erased, only what tells nothing of it stays (`purgeDeleted` in `threads.ts`): a new field that
 * names someone or says what they asked goes there too.
 */
export type RunInput = ScheduledData & { conversation: ConversationId; owner?: string; changedBy: string };

/**
 * How a run that began went, with its line (`Run.text`), and why it paused its own schedule when it did
 * (`schedule_pause`).
 */
export type RunOutcome = {
	state: Exclude<RunState, "running" | "skipped">;
	text?: string;
	paused?: string;
	/** The limit that kept a failed run from the model, or stopped it (`Run.limit`). */
	limit?: Limit;
};

/** What the clocks need of the app. */
export type ClockHost = {
	timeZone: string;
	/** The Harness clock. */
	now(): number;
	jobs: readonly Job[];
	/**
	 * Inside the commit that opens a run: its conversation, made for a run of `schedule` that `by` started, if anyone.
	 */
	conversationFor(tx: Tx, schedule: Schedule, by: string | undefined): Promise<ConversationId>;
	/** A run's work, outside any commit: its message sent, which a retry finds, and its answer waited for. */
	run(input: RunInput, context: Context): Promise<RunOutcome>;
	/** Inside the commit that records how a run went: what its conversation keeps of it. Returns what its line says. */
	settle(tx: Tx, input: RunInput, outcome: RunOutcome): Promise<string | undefined>;
	/** Tell whom a run concerns how it went. */
	notify(input: RunInput, outcome: RunOutcome): Promise<void>;
};

type ClockState = { phase: "arm" } | { phase: "fire"; due: number };
type RunTaskState = { phase: "run" } | { phase: "notify"; outcome: RunOutcome };

const terminal = { status: "terminal", outcome: { status: "completed", result: null } } as const;

/** The app's conversation, inside a commit; made at the first start (`startClocks`). */
async function appConversation(tx: Tx): Promise<ConversationId> {
	const id = (await tx.doc(Clocks)).conversation;
	if (id === undefined) {
		throw new Error("the clocks have no conversation yet");
	}
	return id as ConversationId;
}

/**
 * Whether the task of a run ended without saying how it went, or is about to: `resume()` ends one cut off by a crash
 * this many times in a row, rather than run it once more.
 */
function isBroken({ state, restarts = 0 }: TaskRecord<unknown, unknown, unknown>): boolean {
	return state.status === "terminal" || state.status === "completing"
		? state.outcome.status !== "completed"
		: restarts >= DEFAULT_RESTART_LIMIT;
}

/**
 * The app's clocks over `host`, and what arms them: `jobs`, the extension of the app's own jobs, and `scheduleTasks`,
 * a schedule's clock and its runs, which go in the extension of the schedules (`schedule-tools.ts`).
 */
export function clocks(host: ClockHost) {
	const { timeZone } = host;

	/** The run of `schedule` due at `due`, opened inside a commit: its conversation, its task and its line. */
	async function openRun(tx: Tx, schedule: Schedule, due: number, now: number, by?: string): Promise<void> {
		const conversation = await host.conversationFor(tx, schedule, by);
		const input: RunInput = {
			routine: schedule.id,
			title: schedule.title,
			prompt: schedule.prompt,
			rule: schedule.rule,
			due,
			family: schedule.owner === undefined,
			conversation,
			changedBy: schedule.changedBy,
			...(by === undefined ? {} : { by }),
			...(schedule.owner === undefined ? {} : { owner: schedule.owner }),
		};
		await tx.createTask(ScheduleRun, input, {
			ownership: { kind: "conversation" },
			conversationId: await appConversation(tx),
			background: true,
		});
		const runs = await tx.doc(ScheduleRuns, String(schedule.id), null);
		runs.runs = withRun(runs.runs, {
			due,
			at: now,
			conversation,
			state: "running",
			...(by === undefined ? {} : { by }),
		});
	}

	/** A clock's next state: asleep until `schedule` is next due after `after`, or done when it never is again. */
	function sleepAfter(schedule: Schedule, after: number): NextTaskState<ClockState, null> {
		const due = nextDue(schedule.rule, after, timeZone);
		if (due === undefined) {
			delete schedule.clock;
			return terminal;
		}
		return { status: "sleeping", until: due, checkpoint: { phase: "fire", due } };
	}

	/**
	 * The schedule clock `taskId` runs, inside a commit: none once it was deleted, paused, archived or given another
	 * clock.
	 */
	async function scheduleOf(tx: Tx, id: number, taskId: TaskId): Promise<Schedule | undefined> {
		const schedule = (await tx.doc(Schedules)).routines.find((candidate) => candidate.id === id);
		return schedule?.clock === taskId && running(schedule) ? schedule : undefined;
	}

	const ScheduleClock = defineTask<{ routine: number }, ClockState, null>({
		name: "routines.clock",
		version: 1,
		initial: () => ({ phase: "arm" }),
		phases: {
			arm: (task, runtime, context) =>
				runtime.commit(async (tx) => {
					const schedule = await scheduleOf(tx, task.input.routine, runtime.taskId);
					return schedule === undefined ? terminal : sleepAfter(schedule, runtime.now());
				}, context),
			fire: (task, runtime, context) =>
				runtime.commit(async (tx) => {
					const schedule = await scheduleOf(tx, task.input.routine, runtime.taskId);
					if (schedule === undefined) {
						return terminal;
					}
					const now = runtime.now();
					// Every time it was due too long ago is skipped and recorded, not only the first after a long stop; then
					// the latest, when it is not that late, runs now.
					let due: number | undefined = task.state.checkpoint.due;
					const runs = await tx.doc(ScheduleRuns, String(schedule.id), null);
					while (due !== undefined && now - due > LATE_MS) {
						runs.runs = withRun(runs.runs, { due, at: now, state: "skipped" });
						due = nextDue(schedule.rule, due, timeZone);
					}
					if (due !== undefined && due <= now && now - due <= LATE_MS) {
						await openRun(tx, schedule, due, now);
					}
					// The next time it is due after now: every one before was run or recorded above.
					return sleepAfter(schedule, now);
				}, context),
		},
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});

	const ScheduleRun = defineTask<RunInput, RunTaskState, null>({
		name: SCHEDULE_RUN_TASK,
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			// Sending finds the message a crashed attempt sent (its request ID), so this runs again from its top. One that
			// breaks has failed, but for what closing the app cuts short, which goes on at the next start.
			run: async (task, runtime, context) => {
				const outcome = await host.run(task.input, context).catch((error: unknown): RunOutcome => {
					if (runtime.signal.aborted) {
						throw error;
					}
					console.error(`a run of schedule ${task.input.routine} failed`, error);
					return { state: "failed" };
				});
				await runtime.commit(async (tx) => {
					const text = await host.settle(tx, task.input, outcome);
					const runs = await tx.doc(ScheduleRuns, String(task.input.routine), null);
					const run = runs.runs.find((listed) => listed.due === task.input.due);
					if (run !== undefined) {
						runs.runs = withRun(runs.runs, {
							...run,
							state: outcome.state,
							...(text === undefined ? {} : { text }),
							...(outcome.limit === undefined ? {} : { limit: outcome.limit }),
						});
					}
					return { status: "running", checkpoint: { phase: "notify", outcome } };
				}, context);
			},
			// A crash between telling and finishing tells again: a notification twice rather than none.
			notify: async (task, runtime, context) => {
				await host.notify(task.input, task.state.checkpoint.outcome);
				await runtime.commit(() => terminal, context);
			},
		},
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});

	const JobClock = defineTask<{ job: string }, ClockState, null>({
		name: "jobs.clock",
		version: 1,
		initial: () => ({ phase: "arm" }),
		phases: {
			arm: (task, runtime, context) =>
				runtime.commit(() => {
					const job = host.jobs.find((candidate) => candidate.name === task.input.job);
					const due = job === undefined ? undefined : nextDue(job.rule, runtime.now(), timeZone);
					return due === undefined ? terminal : { status: "sleeping", until: due, checkpoint: { phase: "fire", due } };
				}, context),
			fire: (task, runtime, context) =>
				runtime.commit(async (tx) => {
					// A job a later version dropped ends here.
					const job = host.jobs.find((candidate) => candidate.name === task.input.job);
					if (job === undefined) {
						return terminal;
					}
					const now = runtime.now();
					await job.run(tx, now);
					const due = nextDue(job.rule, Math.max(now, task.state.checkpoint.due), timeZone);
					return due === undefined ? terminal : { status: "sleeping", until: due, checkpoint: { phase: "fire", due } };
				}, context),
		},
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});

	/** Give `schedule` a new clock, inside the commit that changes it; the old one's id, to abort after the commit. */
	async function arm(tx: Tx, schedule: Schedule): Promise<number | undefined> {
		const old = schedule.clock;
		delete schedule.clock;
		if (running(schedule) && nextDue(schedule.rule, host.now(), timeZone) !== undefined) {
			const id = await tx.createTask(
				ScheduleClock,
				{ routine: schedule.id },
				{ ownership: { kind: "conversation" }, conversationId: await appConversation(tx), background: true },
			);
			schedule.clock = id;
		}
		return old;
	}

	/**
	 * Whether `schedule`'s clock is `live`, by its id, and due at a time its rule gives, which a change of `TZ` moves. A
	 * run whose time is already past in the new zone keeps the clock it has, or it would be lost.
	 */
	function isArmed({ clock, rule }: Schedule, live: ReadonlyMap<number, { due?: number }>): boolean {
		const state = clock === undefined ? undefined : live.get(clock);
		if (state?.due === undefined) {
			return state !== undefined;
		}
		// The same run in the zone of now: at most half a day from when it was due, before or after.
		const moved = nextDue(rule, state.due - DAY_MS / 2, timeZone);
		return moved === undefined || moved === state.due || moved <= host.now();
	}

	/**
	 * At every start, before `resume()`: make the app's conversation the first time, and give a clock to every job and
	 * every running schedule that has none live, as after a crash between a change and its clock, or a restore, or whose
	 * clock sleeps until a time its rule no longer gives, as after a change of `TZ`. A run whose task is broken
	 * (`isBroken`) has failed.
	 */
	async function startClocks(harness: Harness, context: Context): Promise<void> {
		// Its own commit: a transaction reads no table after writing one.
		const conversation = await harness.commit(async (tx) => {
			const doc = await tx.doc(Clocks);
			if (doc.conversation === undefined) {
				const made = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
				(await tx.doc(Thread, made)).visibility = "app";
				doc.conversation = made;
			}
			return doc.conversation as ConversationId;
		}, context);
		await harness.commit(async (tx) => {
			const live = new Map<number, { due?: number }>();
			const jobs = new Set<string>();
			const broken: Pick<RunInput, "routine" | "due">[] = [];
			const owned = { conversationId: conversation };
			for await (const task of everyItem((cursor, limit) => tx.scanTasks(owned, limit, cursor))) {
				if (task.state.status !== "terminal" && task.state.status !== "completing") {
					live.set(task.id, task.state.checkpoint as { due?: number });
					if (task.kind === JobClock.definition.name) {
						jobs.add((task.input as { job: string }).job);
					}
				}
				if (task.kind === SCHEDULE_RUN_TASK && isBroken(task)) {
					broken.push(task.input as RunInput);
				}
			}
			for (const job of host.jobs) {
				if (!jobs.has(job.name)) {
					await tx.createTask(
						JobClock,
						{ job: job.name },
						{ ownership: { kind: "conversation" }, conversationId: conversation, background: true },
					);
				}
			}
			const schedules = await tx.doc(Schedules);
			for (const schedule of schedules.routines) {
				if (running(schedule) && !isArmed(schedule, live)) {
					await arm(tx, schedule);
				}
			}
			for (const { routine, due } of broken) {
				const { runs } = await tx.doc(ScheduleRuns, String(routine), null);
				const line = runs.find((run) => run.due === due && run.state === "running");
				if (line !== undefined) {
					line.state = "failed";
				}
			}
		}, context);
	}

	return {
		jobs: defineExtension({ name: "jobs", tasks: [JobClock] }),
		scheduleTasks: [ScheduleClock, ScheduleRun],
		arm,
		openRun,
		startClocks,
	};
}
