// A message moved up ("Send now") that no turn read. It waits as a steer, for the next step of the turn under way, which
// may end without another one. Pi Durable then starts the next turn with the first steer and the first follow-up
// together, whoever wrote them, and that turn has one person's rights and budget. So each goes back in the queue as a
// follow-up, ahead of the others, and starts a turn of its own: by a hook once a turn is done, before the next one
// starts; by the app once a turn failed, which never calls that hook (`left-queued.ts`); and before a message goes to a
// conversation with no turn under way (`messaging.ts`).

import {
	type ConversationId,
	defineTask,
	GenerationTask,
	hook,
	hookTask,
	InboxDoc,
	type InboxState,
	LiveDoc,
	type Tx,
} from "@earendil-works/pi-durable";
import { goesOn } from "../../shared/run-steps.ts";
import { plain } from "../../shared/stored.ts";

/** Whether a message moved up waits in `inbox`. */
const movedUpIn = (inbox: InboxState | undefined): boolean =>
	inbox?.items.some((item) => item.mode === "steer") === true;

/**
 * Inside a commit, before its first table write, put the messages moved up in conversation `id` back in its queue,
 * ahead of the others and in their order. Nothing to do while a run there may still read them.
 */
export async function putBack(tx: Tx, id: ConversationId): Promise<void> {
	const inbox = await tx.doc(InboxDoc, id);
	if (!movedUpIn(inbox) || goesOn(await tx.doc(LiveDoc, id))) {
		return;
	}
	const ahead = plain(inbox.items.splice(0)).toSorted(
		(a, b) => Number(b.mode === "steer") - Number(a.mode === "steer"),
	);
	inbox.items.push(...ahead.map((item) => (item.mode === "steer" ? { ...item, mode: "followUp" as const } : item)));
}

/** The same once a run is done, before the queue starts the next one. */
export const PutBack = defineTask<null, { phase: "putBack" }, null>({
	name: "conversations.moved-up",
	version: 1,
	initial: () => ({ phase: "putBack" }),
	phases: {
		putBack: (_task, runtime, context) =>
			runtime.commit(async (tx) => {
				await putBack(tx, runtime.conversationId);
				return { status: "terminal", outcome: { status: "completed", result: null } };
			}, context),
	},
	abort: (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

/**
 * The hook that asks for it. Having one holds every run once it is done (`run-steps.ts`), whether or not it asks. A
 * message moved up from then on is a follow-up already (`steer` in `messaging.ts`), so none comes after it looked.
 */
export const puttingBack = hook(GenerationTask, {
	afterRun: async (_run, api, context) =>
		movedUpIn(await api.snapshot(InboxDoc, api.conversationId, context))
			? { tasks: [hookTask(PutBack, null)] }
			: undefined,
});
