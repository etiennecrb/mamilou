// The calls of a turn that wait for a person, as an extension that asks one keeps them: each by its id, with its task,
// until it is answered, in a document of its conversation. The turn stays under way meanwhile, asleep.
//
// A message written back closes them in the commit that sends it. Their tasks are told just after: Pi Durable reads
// what is stored before a commit's first write, for a signal as for a message with a request ID, so one commit cannot
// hold both. A call that was never told, the app having stopped in between, is told at the next start.

import type { Draft } from "@earendil-works/chord/delta";
import {
	type ConversationId,
	InboxDoc,
	LiveDoc,
	type LiveState,
	type TaskId,
	type Tx,
} from "@earendil-works/pi-durable";
import { plain } from "./stored.ts";

/** How a call was answered when the person wrote back instead. */
export const WROTE = "none";

/** A call that waits for a person, or did: its task, which the answer goes to, and once it closed, how. */
export type WaitingCall = { task: TaskId; answer?: string };

/** The calls a conversation keeps, by their id. */
type Calls<Call extends WaitingCall> = Readonly<Record<string, Call>>;

/** The calls that wait for an answer now, by their id: not answered, and still going on in their turn. */
export function openCalls<Call extends WaitingCall>(
	calls: Calls<Call> | undefined,
	live: LiveState | undefined,
): Map<string, Call> {
	const open = new Map<string, Call>();
	if (calls === undefined || live?.run === undefined) {
		return open;
	}
	for (const { callId, status, taskId } of live.tools ?? []) {
		const call = Object.hasOwn(calls, callId) ? calls[callId] : undefined;
		if (call !== undefined && call.answer === undefined && call.task === taskId && status !== "done") {
			open.set(callId, call);
		}
	}
	return open;
}

/** The tasks of the calls a message closed (`closing`) that still go on, by the call's id: they are to be told. */
export function closedCalls<Call extends WaitingCall>(
	calls: Calls<Call> | undefined,
	live: LiveState | undefined,
): [string, TaskId][] {
	const slots = (live?.run === undefined ? undefined : live.tools) ?? [];
	return slots.flatMap(({ callId, status, taskId }) => {
		const call = calls !== undefined && Object.hasOwn(calls, callId) ? calls[callId] : undefined;
		return call?.answer === WROTE && call.task === taskId && status !== "done"
			? [[callId, call.task] satisfies [string, TaskId]]
			: [];
	});
}

/**
 * Inside `tx`, keep call `call` of conversation `id` in `doc` as `record` says, once however often it is told, and say
 * it is `open`, or `closed` by a message since. `written` when a message waits already: it was written without seeing
 * the card, so the call is not kept and nobody is asked.
 */
export async function keepWaiting<Call extends WaitingCall>(
	tx: Tx,
	id: ConversationId,
	doc: Draft<{ calls?: Record<string, Call> }>,
	call: string,
	record: Call,
): Promise<"open" | "written" | "closed"> {
	const [live, inbox] = await Promise.all([tx.doc(LiveDoc, id), tx.doc(InboxDoc, id)]);
	const calls = plain(doc.calls ?? {}) as Record<string, Call>;
	const kept = Object.hasOwn(calls, call) ? calls[call] : undefined;
	if (kept?.task === record.task) {
		return kept.answer === WROTE ? "closed" : "open";
	}
	if (inbox.items.some((item) => item.mode !== "write")) {
		return "written";
	}
	// Those of the turns before have ended: their results say what the pages need of them.
	const slots = new Map((live.tools ?? []).map((slot) => [slot.callId, slot.taskId]));
	const going = Object.entries(calls).filter(([other, { task }]) => slots.get(other) === task);
	Object.assign(doc, { calls: { ...Object.fromEntries(going), [call]: record } });
	return "open";
}

/**
 * Inside `tx`, the calls kept in `doc` that wait in conversation `id`, for a message written back: `close` closes them
 * with it. Their tasks are told after the commit (`closedCalls`).
 */
export async function closing(
	tx: Tx,
	id: ConversationId,
	doc: Draft<{ calls?: Record<string, WaitingCall> }>,
): Promise<{ waiting: string[]; close(): void }> {
	const live = await tx.doc(LiveDoc, id);
	const waiting = [...openCalls(plain(doc.calls ?? {}) as Calls<WaitingCall>, live as LiveState).keys()];
	return {
		waiting,
		close() {
			for (const call of waiting) {
				const kept = doc.calls?.[call];
				if (kept !== undefined) {
					kept.answer = WROTE;
				}
			}
		},
	};
}
