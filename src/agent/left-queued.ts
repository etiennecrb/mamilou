// The messages a failed run leaves waiting. Pi Durable keeps the queue as it is after a failure and calls no hook that
// may change it, so what the app does with it is done here. First the messages moved up into that run and not read go
// back in the queue, to be sent now again or to have a run of their own (`moved-up.ts`). Then each that waited for a
// run of its own, another person's, which may not be read in the one that failed, is started, once what the failure had
// to say was said, since what a run that starts clears is what tells it (`joinedFailed` in `answer-watch.ts`).

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	type CommitPublication,
	type ConversationId,
	type Harness,
	LiveDoc,
	type LiveState,
	type SubmissionId,
} from "@earendil-works/pi-durable";
import { putBack } from "../extensions/conversations/moved-up.ts";

const context = BACKGROUND_CONTEXT;

type LeftQueuedDeps = {
	harness: Harness;
	/** Calls its listener with each commit once it is stored. */
	onCommit(listener: (publication: CommitPublication) => void): void;
	/** Settles once all there is to say of how these submissions ended was said. */
	reported(ids: readonly SubmissionId[]): Promise<void>;
	/** Starts the run of the first message left waiting in a conversation for one of its own, when there is one. */
	start(id: ConversationId): Promise<void>;
	/** Logs what failed, but for what closing the app cut short. */
	logFailure(what: string, error: unknown): void;
};

/**
 * Follow the runs that fail. Nothing is done before `resume`, called once the answers a restart left are watched again,
 * for a run it carried on may fail first; it does the same for the runs that failed before, in conversations `ids`.
 */
export function leftQueued({ harness, onCommit, reported, start, logFailure }: LeftQueuedDeps) {
	const watching = Promise.withResolvers<void>();

	async function startNext(id: ConversationId): Promise<void> {
		try {
			await watching.promise;
			await harness.commit((tx) => putBack(tx, id), context);
			const failure = (await harness.snapshot(LiveDoc, id, context))?.runFailure;
			if (failure !== undefined) {
				await reported(failure.inputs);
				await start(id);
			}
		} catch (error) {
			logFailure(`starting what waits in conversation ${id} failed`, error);
		}
	}

	onCommit(({ changes }) => {
		for (const change of changes) {
			if (change.type !== "document" || change.kind !== "change" || change.record.kind !== LiveDoc.definition.kind) {
				continue;
			}
			const { run, runFailure } = change.value as LiveState;
			if (change.conversationId !== undefined && run === undefined && runFailure !== undefined) {
				void startNext(change.conversationId);
			}
		}
	});

	return {
		async resume(ids: Iterable<ConversationId>): Promise<void> {
			watching.resolve();
			await Promise.all([...ids].map(startNext));
		},
	};
}
