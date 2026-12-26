// The app's own jobs: work that runs at a set time with nobody watching. Each is a Pi Durable task (`jobs.clock`) that
// sleeps until it is due (`sleepUntil`), so it outlives restarts and deploys, and commits what it did with its next
// sleep, so it never does it twice. A job is code, not a conversation: it changes its documents in the commit that arms
// its next sleep, as emptying the notes' trash does.
//
// A task needs a conversation to own it: the clocks are background tasks of one conversation of the app's own, made at
// the first start (`jobs.home`), which the app keeps out of the way (`claim`). Whoever else has tasks of the app's own
// may keep them there too (`home`).

import type { Context } from "@earendil-works/chord/context";
import {
	type ConversationId,
	defineDoc,
	defineExtension,
	defineTask,
	type Harness,
	type NextTaskState,
	type TaskRecord,
	type Tx,
} from "@earendil-works/pi-durable";

/** The app's own conversation, which owns the clocks, by its id, once made. */
const Home = defineDoc<{ conversation?: number }>({
	kind: "jobs.home",
	version: 1,
	scope: "session",
	initial: () => ({}),
	checkpointWhen: () => true,
});

/** One of the app's own jobs. Its clock knows it by `name` from one start to the next. */
type Job = {
	name: string;
	/** When it runs next after `after`; `undefined` when it never does again. */
	next: (after: number) => number | undefined;
	/** What it does, inside the commit that arms its next sleep. */
	run: (tx: Tx, now: number) => Promise<void>;
};

/** What the jobs need of the app. */
export type JobsNeeds = {
	/** The jobs this version of the app has: a clock an older one left for another ends when it wakes. */
	jobs: readonly Job[];
	/**
	 * Mark conversation `id`, inside the commit that makes it, as the app's own: never listed, never taken as a new chat
	 * and never purged.
	 */
	claim: (tx: Tx, id: ConversationId) => Promise<void>;
};

type ClockState = { phase: "arm" } | { phase: "fire"; due: number };

const terminal = { status: "terminal", outcome: { status: "completed", result: null } } as const;

/** The clocks of the app's own jobs, the extension they go in, and the conversation that owns them. */
export function jobClocks({ jobs, claim }: JobsNeeds) {
	/** A clock's next state: asleep until `due`, or done when there is no next time. */
	const sleepUntil = (due: number | undefined): NextTaskState<ClockState, null> =>
		due === undefined ? terminal : { status: "sleeping", until: due, checkpoint: { phase: "fire", due } };

	const JobClock = defineTask<{ job: string }, ClockState, null>({
		name: "jobs.clock",
		version: 1,
		initial: () => ({ phase: "arm" }),
		phases: {
			arm: (task, runtime, context) =>
				runtime.commit(() => {
					const job = jobs.find((candidate) => candidate.name === task.input.job);
					return sleepUntil(job?.next(runtime.now()));
				}, context),
			fire: (task, runtime, context) =>
				runtime.commit(async (tx) => {
					// A job a later version dropped ends here.
					const job = jobs.find((candidate) => candidate.name === task.input.job);
					if (job === undefined) {
						return terminal;
					}
					const now = runtime.now();
					await job.run(tx, now);
					return sleepUntil(job.next(Math.max(now, task.state.checkpoint.due)));
				}, context),
		},
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});

	/** The app's conversation, inside a commit, once made (`openHome`). */
	async function home(tx: Tx): Promise<ConversationId> {
		const id = (await tx.doc(Home)).conversation;
		if (id === undefined) {
			throw new Error("the clocks have no conversation yet");
		}
		return id as ConversationId;
	}

	/** The app's conversation, made at the first start, in a commit of its own. */
	function openHome(harness: Harness, context: Context): Promise<ConversationId> {
		return harness.commit(async (tx) => {
			const doc = await tx.doc(Home);
			if (doc.conversation === undefined) {
				const made = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
				await claim(tx, made);
				doc.conversation = made;
			}
			return doc.conversation as ConversationId;
		}, context);
	}

	/**
	 * For one start: `see` each task of the app's conversation, then `arm`, in the same commit, gives a clock to every
	 * job that has none live, as at the first start, or after a restore.
	 */
	function starting() {
		const live = new Set<string>();
		return {
			see({ kind, state, input }: TaskRecord<unknown, unknown, unknown>): void {
				if (kind === JobClock.definition.name && state.status !== "terminal" && state.status !== "completing") {
					live.add((input as { job: string }).job);
				}
			},
			async arm(tx: Tx): Promise<void> {
				const conversationId = await home(tx);
				for (const { name } of jobs) {
					if (!live.has(name)) {
						await tx.createTask(
							JobClock,
							{ job: name },
							{ ownership: { kind: "conversation" }, conversationId, background: true },
						);
					}
				}
			},
		};
	}

	return { extension: defineExtension({ name: "jobs", tasks: [JobClock] }), home, openHome, starting };
}
