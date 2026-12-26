// The routines' clocks. A routine's clock (`routines.clock`) is a Pi Durable task that sleeps until the routine is due
// (`sleepUntil`), so it outlives restarts and deploys, and opens each run in the commit that arms its next sleep, so it
// never does it twice: the run's conversation, its line on the Scheduled page, and its task (`routines.run`), which
// sends the routine's message, waits for the answer, after a restart too, records how it went and tells whom it
// concerns. A run more than LATE_MS late, the app down meanwhile, is skipped and says so: a clock never runs twice to
// catch up. A routine changed or paused gets a new clock in the commit that changes it, and its old one, which finds
// another clock named on waking, stops; the caller aborts it too, so it does not sleep on.
//
// A task needs a conversation to own it: these are background tasks of one of the app's own (`home`).

import type { Context } from "@earendil-works/chord/context";
import {
	type ConversationId,
	DEFAULT_RESTART_LIMIT,
	defineTask,
	type NextTaskState,
	type TaskId,
	type TaskRecord,
	type Tx,
} from "@earendil-works/pi-durable";
import { DAY_MS } from "../../shared/zone.ts";
import { nextDue } from "./routine-rules.ts";
import {
	LATE_MS,
	ROUTINE_RUN_TASK,
	type Routine,
	type RoutineMessageData,
	RoutineRuns,
	Routines,
	type Run,
	type RunState,
	running,
	withRun,
} from "./routines.ts";
import type { RoutinesNeeds } from "./routines-needs.ts";

/**
 * A run: its message, which holds its routine as it was when the run began, when it was due and who asked for it when
 * someone ran it now; its conversation; and whose the routine was and who last changed it then. Once the run is over
 * and its conversation erased, only what tells nothing of it stays (`purgeDeleted` in `threads.ts`): a new field that
 * names someone or says what they asked goes there too.
 */
export type RunInput = RoutineMessageData & { conversation: ConversationId; owner?: string; changedBy: string };

/**
 * How a run that began went, with its line (`Run.text`), and why it paused its own routine when it did
 * (`schedule_pause`).
 */
export type RunOutcome = {
	state: Exclude<RunState, "running" | "skipped">;
	text?: string;
	paused?: string;
	/** The limit that kept a failed run from the model, or stopped it (`Run.limit`). */
	limit?: Run["limit"];
};

/** What a clock and a run's task do of a run (`routine-runs.ts`). */
export type RunWork = {
	/**
	 * Inside the commit that opens a run: its conversation, made for a run of `routine` that `by` started, if anyone.
	 */
	conversationFor: (tx: Tx, routine: Routine, by: string | undefined) => Promise<ConversationId>;
	/** A run's work, outside any commit: its message sent, which a retry finds, and its answer waited for. */
	run: (input: RunInput, context: Context) => Promise<RunOutcome>;
	/**
	 * Inside the commit that records how a run went: what its conversation keeps of it. Returns what its line says, or
	 * `goesOn` for one that came to rest on a card someone answered since: it has not ended.
	 */
	settle: (tx: Tx, input: RunInput, outcome: RunOutcome) => Promise<{ text?: string } | "goesOn">;
	/** Tell whom a run concerns how it went. */
	notify: (input: RunInput, outcome: RunOutcome) => Promise<void>;
};

type ClockState = { phase: "arm" } | { phase: "fire"; due: number };
type RunTaskState = { phase: "run" } | { phase: "notify"; outcome: RunOutcome };

const terminal = { status: "terminal", outcome: { status: "completed", result: null } } as const;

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
 * The routines' clocks, and what arms them: `tasks`, a routine's clock and its runs, go in the extension of the
 * routines (`routine-tools.ts`). `work` is what they do of a run, asked for once one opens or goes on.
 */
export function routineClocks(needs: Pick<RoutinesNeeds, "timeZone" | "now" | "home">, work: () => RunWork) {
	const { timeZone, now, home } = needs;

	/** The run of `routine` due at `due`, opened inside a commit: its conversation, its task and its line. */
	async function openRun(tx: Tx, routine: Routine, due: number, now: number, by?: string): Promise<void> {
		const conversation = await work().conversationFor(tx, routine, by);
		const input: RunInput = {
			routine: routine.id,
			title: routine.title,
			prompt: routine.prompt,
			rule: routine.rule,
			due,
			family: routine.owner === undefined,
			conversation,
			changedBy: routine.changedBy,
			...(by === undefined ? {} : { by }),
			...(routine.owner === undefined ? {} : { owner: routine.owner }),
		};
		await tx.createTask(RoutineRun, input, {
			ownership: { kind: "conversation" },
			conversationId: await home(tx),
			background: true,
		});
		const runs = await tx.doc(RoutineRuns, String(routine.id), null);
		runs.runs = withRun(runs.runs, {
			due,
			at: now,
			conversation,
			state: "running",
			...(by === undefined ? {} : { by }),
		});
	}

	/** A clock's next state: asleep until `routine` is next due after `after`, or done when it never is again. */
	function sleepAfter(routine: Routine, after: number): NextTaskState<ClockState, null> {
		const due = nextDue(routine.rule, after, timeZone);
		if (due === undefined) {
			delete routine.clock;
			return terminal;
		}
		return { status: "sleeping", until: due, checkpoint: { phase: "fire", due } };
	}

	/**
	 * The routine clock `taskId` runs, inside a commit: none once it was deleted, paused, archived or given another
	 * clock.
	 */
	async function routineOf(tx: Tx, id: number, taskId: TaskId): Promise<Routine | undefined> {
		const routine = (await tx.doc(Routines)).routines.find((candidate) => candidate.id === id);
		return routine?.clock === taskId && running(routine) ? routine : undefined;
	}

	const RoutineClock = defineTask<{ routine: number }, ClockState, null>({
		name: "routines.clock",
		version: 1,
		initial: () => ({ phase: "arm" }),
		phases: {
			arm: (task, runtime, context) =>
				runtime.commit(async (tx) => {
					const routine = await routineOf(tx, task.input.routine, runtime.taskId);
					return routine === undefined ? terminal : sleepAfter(routine, runtime.now());
				}, context),
			fire: (task, runtime, context) =>
				runtime.commit(async (tx) => {
					const routine = await routineOf(tx, task.input.routine, runtime.taskId);
					if (routine === undefined) {
						return terminal;
					}
					const now = runtime.now();
					// Every time it was due too long ago is skipped and recorded, not only the first after a long stop; then
					// the latest, when it is not that late, runs now.
					let due: number | undefined = task.state.checkpoint.due;
					const runs = await tx.doc(RoutineRuns, String(routine.id), null);
					while (due !== undefined && now - due > LATE_MS) {
						runs.runs = withRun(runs.runs, { due, at: now, state: "skipped" });
						due = nextDue(routine.rule, due, timeZone);
					}
					if (due !== undefined && due <= now && now - due <= LATE_MS) {
						await openRun(tx, routine, due, now);
					}
					// The next time it is due after now: every one before was run or recorded above.
					return sleepAfter(routine, now);
				}, context),
		},
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});

	const RoutineRun = defineTask<RunInput, RunTaskState, null>({
		name: ROUTINE_RUN_TASK,
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			// Sending finds the message a crashed attempt sent (its request ID), so this runs again from its top, as it does
			// for a run that goes on after all. One that breaks has failed, but for what closing the app cuts short, which
			// goes on at the next start.
			run: async (task, runtime, context) => {
				let goesOn = false;
				do {
					const outcome = await work()
						.run(task.input, context)
						.catch((error: unknown): RunOutcome => {
							if (runtime.signal.aborted) {
								throw error;
							}
							console.error(`a run of schedule ${task.input.routine} failed`, error);
							return { state: "failed" };
						});
					await runtime.commit(async (tx) => {
						const settled = await work().settle(tx, task.input, outcome);
						goesOn = settled === "goesOn";
						if (settled === "goesOn") {
							return undefined;
						}
						const { text } = settled;
						const runs = await tx.doc(RoutineRuns, String(task.input.routine), null);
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
				} while (goesOn);
			},
			// A crash between telling and finishing tells again: a notification twice rather than none.
			notify: async (task, runtime, context) => {
				await work().notify(task.input, task.state.checkpoint.outcome);
				await runtime.commit(() => terminal, context);
			},
		},
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});

	/** Give `routine` a new clock, inside the commit that changes it; the old one's id, to abort after the commit. */
	async function arm(tx: Tx, routine: Routine): Promise<number | undefined> {
		const old = routine.clock;
		delete routine.clock;
		if (running(routine) && nextDue(routine.rule, now(), timeZone) !== undefined) {
			const id = await tx.createTask(
				RoutineClock,
				{ routine: routine.id },
				{ ownership: { kind: "conversation" }, conversationId: await home(tx), background: true },
			);
			routine.clock = id;
		}
		return old;
	}

	/**
	 * Whether `routine`'s clock is `live`, by its id, and due at a time its rule gives, which a change of `TZ` moves. A
	 * run whose time is already past in the new zone keeps the clock it has, or it would be lost.
	 */
	function isArmed({ clock, rule }: Routine, live: ReadonlyMap<number, { due?: number }>): boolean {
		const state = clock === undefined ? undefined : live.get(clock);
		if (state?.due === undefined) {
			return state !== undefined;
		}
		// The same run in the zone of now: at most half a day from when it was due, before or after.
		const moved = nextDue(rule, state.due - DAY_MS / 2, timeZone);
		return moved === undefined || moved === state.due || moved <= now();
	}

	/**
	 * For one start: `see` each task of the app's own conversation, then `arm`, in the same commit, gives a clock to every
	 * running routine that has none live, as after a crash between a change and its clock, or a restore, or whose clock
	 * sleeps until a time its rule no longer gives, as after a change of `TZ`. A run whose task is broken (`isBroken`)
	 * has failed.
	 */
	function starting() {
		const live = new Map<number, { due?: number }>();
		const broken: Pick<RunInput, "routine" | "due">[] = [];
		return {
			see(task: TaskRecord<unknown, unknown, unknown>): void {
				if (task.state.status !== "terminal" && task.state.status !== "completing") {
					live.set(task.id, task.state.checkpoint as { due?: number });
				}
				if (task.kind === ROUTINE_RUN_TASK && isBroken(task)) {
					broken.push(task.input as RunInput);
				}
			},
			async arm(tx: Tx): Promise<void> {
				const { routines } = await tx.doc(Routines);
				for (const routine of routines) {
					if (running(routine) && !isArmed(routine, live)) {
						await arm(tx, routine);
					}
				}
				for (const { routine, due } of broken) {
					const { runs } = await tx.doc(RoutineRuns, String(routine), null);
					const line = runs.find((run) => run.due === due && run.state === "running");
					if (line !== undefined) {
						line.state = "failed";
					}
				}
			},
		};
	}

	return { tasks: [RoutineClock, RoutineRun], arm, openRun, starting };
}
