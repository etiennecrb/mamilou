// The calls of a turn that wait for a person, as an extension that asks one keeps them: each by its id, with its task,
// until it is answered, in a document of its conversation. The turn stays under way meanwhile, asleep.
//
// A message written back closes them in the commit that sends it. Their tasks are told just after: Pi Durable reads
// what is stored before a commit's first write, for a signal as for a message with a request ID, so one commit cannot
// hold both. A call that was never told, the app having stopped in between, is told at the next start.
//
// The turn then reads the message, unless it is another person's, which starts a run of its own (`apart`): a turn that
// has nothing left to do ends there, before another request to the model (`endsTurn`).

import type { Context } from "@earendil-works/chord/context";
import type { Draft } from "@earendil-works/chord/delta";
import {
	type AfterToolsDecision,
	type ConversationDocToken,
	type ConversationId,
	type DocumentReader,
	GenerationTask,
	hook,
	hookTask,
	InboxDoc,
	type InputEntry,
	type JsonObject,
	LiveDoc,
	type LiveState,
	type Task,
	type TaskDefinition,
	type TaskId,
	type Tx,
} from "@earendil-works/pi-durable";
import { plain } from "./stored.ts";

/** How a call was answered when the person wrote back instead. */
export const WROTE = "none";

/**
 * What becomes of a turn whose cards a message closed without being read in it: it `goesOn` with another call of the
 * round, or it `ends` there. The message comes next either way.
 */
export type Apart = "goesOn" | "ends";

/**
 * A call that waits for a person, or did: its task, which the answer goes to, and once it closed, how, and what becomes
 * of its turn when the message that closed it is read `apart`.
 */
export type WaitingCall = { task: TaskId; answer?: string; apart?: Apart };

/** The calls a conversation keeps, by their id. */
type Calls<Call extends WaitingCall> = Readonly<Record<string, Call>>;

/** What a conversation keeps of the calls of one extension that asks. */
export type KeptCalls = { readonly calls?: Calls<WaitingCall> };

/** The calls an extension that asks keeps, as it gives them to the app (`waitingCalls`). */
export type WaitingCalls = {
	/** The kind of the document each conversation keeps them in, which a commit names when it changes them. */
	keptIn: string;
	/** Those of conversation `id`, as `reader` has them: `undefined` when it never kept any. */
	read(reader: Pick<DocumentReader, "snapshot">, id: ConversationId, context: Context): Promise<KeptCalls | undefined>;
	/** Those a commit stored, from the `value` it says a document of that kind has now. */
	of(value: unknown): KeptCalls;
};

/** The calls that `doc` keeps, for the app. */
export const waitingCalls = <State extends JsonObject & KeptCalls>(doc: ConversationDocToken<State>): WaitingCalls => ({
	keptIn: doc.definition.kind,
	read: (reader, id, context) => reader.snapshot(doc, id, context),
	of: (value) => (value ?? {}) as KeptCalls,
});

/** The calls of `live`'s round that `calls` keeps, by their id, and whether each still goes on. */
function keptOf<Call extends WaitingCall>(calls: Calls<Call> | undefined, live: LiveState | undefined) {
	return (live?.tools ?? []).flatMap(({ callId, status, taskId }) => {
		const call = calls !== undefined && Object.hasOwn(calls, callId) ? calls[callId] : undefined;
		return call !== undefined && call.task === taskId
			? [{ id: callId, call, goesOn: live?.run !== undefined && status !== "done" }]
			: [];
	});
}

/** The calls that wait for an answer now, by their id: not answered, and still going on in their turn. */
export function openCalls<Call extends WaitingCall>(
	calls: Calls<Call> | undefined,
	live: LiveState | undefined,
): Map<string, Call> {
	const open = keptOf(calls, live).filter(({ call, goesOn }) => goesOn && call.answer === undefined);
	return new Map(open.map(({ id, call }) => [id, call]));
}

/** The calls a message closed (`closing`) that still go on, by their id: they are to be told. */
export function closedCalls<Call extends WaitingCall>(
	calls: Calls<Call> | undefined,
	live: LiveState | undefined,
): [string, Call][] {
	const closed = keptOf(calls, live).filter(({ call, goesOn }) => goesOn && call.answer === WROTE);
	return closed.map(({ id, call }) => [id, call]);
}

/** Whether the turn whose round is `live` ends with it: a message read apart closed a card of it, when nothing else went on. */
export const endsTurn = (calls: Calls<WaitingCall> | undefined, live: LiveState | undefined): boolean =>
	keptOf(calls, live).some(({ call }) => call.apart === "ends");

type TurnEnd = TaskDefinition<null, { phase: "end" }, AfterToolsDecision, object>;

/** The task that ends such a turn after its round, whatever its other calls gave: all but its name. */
export const turnEnd: Omit<TurnEnd, "name"> = {
	version: 1,
	initial: () => ({ phase: "end" }),
	phases: {
		end: (_task, runtime, context) =>
			runtime.commit(
				() => ({ status: "terminal", outcome: { status: "completed", result: { terminate: true } } }),
				context,
			),
	},
	abort: (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
};

/** The hook that has `task`, a `turnEnd`, end such a turn, whose calls `kept` has. */
export const endingTurn = (task: Task<null, { phase: "end" }, AfterToolsDecision, object>, kept: WaitingCalls) =>
	hook(GenerationTask, {
		async afterTools(_answer, _results, api, context) {
			const live = await api.snapshot(LiveDoc, api.conversationId, context);
			return endsTurn((await kept.read(api, api.conversationId, context))?.calls, live)
				? { tasks: [hookTask(task, null)] }
				: undefined;
		},
	});

/**
 * Inside a commit, before its first table write, which inputs conversation `id`'s turn under way may read: any other
 * waits for a run of its own.
 */
export type JoinsTurn = (tx: Tx, id: ConversationId) => Promise<(entry: InputEntry | undefined) => boolean>;

/** What became of the card of a call that would ask (`keepWaiting`). */
export type Keeping = "open" | "written" | "closed" | "apart";

/**
 * Inside `tx`, keep call `call` of conversation `id` in `doc` as `record` says, once however often it is told, and say
 * it is `open`, or `closed` by a message since, `apart` for one the turn does not read. `written` when a message of the
 * turn's own (`joinsTurn`) waits already: it was written without seeing the card, so the call is not kept and nobody is
 * asked. One that starts a run of its own says nothing to this turn, which asks as if it was not there.
 */
export async function keepWaiting<Call extends WaitingCall>(
	tx: Tx,
	id: ConversationId,
	doc: Draft<{ calls?: Record<string, Call> }>,
	call: string,
	record: Call,
	joinsTurn: JoinsTurn,
): Promise<Keeping> {
	const [live, inbox] = await Promise.all([tx.doc(LiveDoc, id), tx.doc(InboxDoc, id)]);
	const calls = plain(doc.calls ?? {}) as Record<string, Call>;
	const kept = Object.hasOwn(calls, call) ? calls[call] : undefined;
	if (kept?.task === record.task) {
		if (kept.answer !== WROTE) {
			return "open";
		}
		return kept.apart === undefined ? "closed" : "apart";
	}
	const waiting = inbox.items.flatMap((item) => (item.mode === "write" ? [] : [item]));
	if (waiting.length > 0) {
		const joins = await joinsTurn(tx, id);
		if (waiting.some(({ mode, entry }) => mode === "steer" || joins(entry))) {
			return "written";
		}
	}
	// Those of the turns before have ended: their results say what the pages need of them.
	const slots = new Map((live.tools ?? []).map((slot) => [slot.callId, slot.taskId]));
	const going = Object.entries(calls).filter(([other, { task }]) => slots.get(other) === task);
	Object.assign(doc, { calls: { ...Object.fromEntries(going), [call]: record } });
	return "open";
}

/**
 * Inside `tx`, the calls kept in `doc` that wait in conversation `id`, for a message written back: `close` closes them
 * with it, saying what becomes of the turn when it does not read it. Their tasks are told after the commit
 * (`closedCalls`).
 */
export async function closing(
	tx: Tx,
	id: ConversationId,
	doc: Draft<{ calls?: Record<string, WaitingCall> }>,
): Promise<{ waiting: string[]; close(apart?: Apart): void }> {
	const live = await tx.doc(LiveDoc, id);
	const waiting = [...openCalls(plain(doc.calls ?? {}) as Calls<WaitingCall>, live as LiveState).keys()];
	return {
		waiting,
		close(apart) {
			for (const call of waiting) {
				const kept = doc.calls?.[call];
				if (kept !== undefined) {
					Object.assign(kept, { answer: WROTE, ...(apart === undefined ? {} : { apart }) });
				}
			}
		},
	};
}
