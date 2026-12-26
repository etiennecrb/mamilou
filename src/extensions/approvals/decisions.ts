// What a person decides on the card of a call that waits (`gate.ts`): one answer per card, given in one commit with the
// line of the transcript that says it, whatever the taps and wherever the app stops. And a message written back
// instead, which closes the cards in the commit that sends it.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
	type Conversation,
	type ConversationId,
	type Harness,
	InboxDoc,
	LiveDoc,
	type LiveState,
	type Tx,
} from "@earendil-works/pi-durable";
import { plain } from "../../shared/stored.ts";
import type { ApprovalsNeeds, Asking } from "./approvals-needs.ts";
import { ANSWERED, type AnsweredData, type ApprovalAnswer, type AskedCall, AskedCalls, openCalls } from "./cards.ts";
import { Decision } from "./gate.ts";

const context = BACKGROUND_CONTEXT;

/** What the decisions work with: the open Harness, its clock, and what the app gives, the rules being the gate's. */
type DecisionsDeps = Pick<ApprovalsNeeds, "rules" | "withheld" | "allowTool" | "answered"> & {
	harness: Harness;
	now: () => number;
};

export function decisions({ harness, now, rules, withheld, allowTool, answered }: DecisionsDeps) {
	/** The calls of conversation `id` that wait for an answer now, by their id. */
	async function open(id: ConversationId): Promise<Map<string, AskedCall>> {
		const [asked, live] = await Promise.all([
			harness.snapshot(AskedCalls, id, context),
			harness.snapshot(LiveDoc, id, context),
		]);
		return openCalls(asked, live);
	}

	/** Keep the card of `call`, unless it is kept already or a message waits (`GateDeps`). */
	async function asked(call: Asking): Promise<"open" | "written" | "closed"> {
		const { conversation: id, call: callId, ...record } = call;
		return harness.commit(async (tx) => {
			const [doc, live, inbox] = await Promise.all([tx.doc(AskedCalls, id), tx.doc(LiveDoc, id), tx.doc(InboxDoc, id)]);
			const kept = doc.calls[callId];
			if (kept?.task === call.task) {
				return kept.answer === "none" ? "closed" : "open";
			}
			// A message sent before the card shows closes it before it opens: it was written without seeing it.
			if (inbox.items.some((item) => item.mode !== "write")) {
				return "written";
			}
			// Those of the turns before have ended: their results say what the pages need of them.
			const slots = new Map((live.tools ?? []).map((slot) => [slot.callId, slot.taskId]));
			const going = Object.entries(doc.calls).filter(([other, { task }]) => slots.get(other) === task);
			doc.calls = { ...Object.fromEntries(going.map(([other, value]) => [other, plain(value)])), [callId]: record };
			return "open";
		}, context);
	}

	/**
	 * Answer the card of call `call` of `tool` in `conversation`, as `person`, with what they picked on it (`choice`).
	 * Only an open card takes an answer, once: a second one changes nothing, and one that comes too late is `closed`. It
	 * throws what its rule throws for a choice that is none, and the card stays open.
	 */
	async function decide(
		conversation: Conversation,
		call: string,
		tool: string,
		said: ApprovalAnswer,
		choice: JsonValue | undefined,
		person: string,
	): Promise<"sent" | "closed"> {
		const { id } = conversation;
		const state = (await harness.snapshot(AskedCalls, id, context))?.calls ?? {};
		const record = Object.hasOwn(state, call) ? state[call] : undefined;
		if (record === undefined || record.tool !== tool || record.answer === "none") {
			return "closed";
		}
		if (record.answer !== undefined) {
			return "sent";
		}
		if (!(await open(id)).has(call)) {
			return "closed";
		}
		// Nothing is allowed while a limit keeps the answer from the model: the card waits for it to be raised.
		if (await withheld(conversation, person, call)) {
			return "sent";
		}
		const rule = Object.hasOwn(rules, tool) ? rules[tool] : undefined;
		const chosen =
			said === "refuse" || rule === undefined || record.runs === undefined
				? undefined
				: rule.choose(plain(record.runs), choice, person);
		const answer = answerTo(record, said, chosen !== undefined);
		const line: AnsweredData = {
			call,
			tool,
			answer,
			...(chosen?.choice === undefined ? {} : { choice: chosen.choice }),
			by: person,
			at: now(),
		};
		const given = {
			answer,
			by: person,
			...(answer === "refuse" || choice === undefined ? {} : { choice }),
		};
		const outcome = await harness.commit(async (tx) => {
			const doc = await tx.doc(AskedCalls, id);
			const kept = doc.calls[call];
			if (kept === undefined || kept.task !== record.task || kept.answer === "none") {
				return "closed";
			}
			// The signal reads the call before the commit's first write, and says whether this answer is the one that counts.
			const sent = await tx.signal(record.task, Decision, call, given);
			if (sent !== "delivered") {
				return sent === "duplicate" ? "sent" : "closed";
			}
			kept.answer = answer;
			if (answer === "always") {
				await allowTool(tx, id, tool, person);
			}
			await tx.appendEntry(id, { kind: ANSWERED, data: line });
			return "delivered";
		}, context);
		if (outcome === "delivered") {
			answered(conversation, person);
			return "sent";
		}
		return outcome;
	}

	/**
	 * Inside `tx`, the cards open in conversation `id`, for a message written back instead of an answer: `close` closes
	 * them with it, and `rests` says that nothing else of the turn goes on. `undefined` when none is open. Their calls
	 * end once `wake` tells them, after the commit: a signal and a message cannot be sent in one, as each reads what is
	 * stored before the first of them writes. A call that is never told finds its card closed when the app starts again.
	 */
	async function closing(tx: Tx, id: ConversationId): Promise<{ rests: boolean; close(): void } | undefined> {
		const [doc, live] = await Promise.all([tx.doc(AskedCalls, id), tx.doc(LiveDoc, id)]);
		const waiting = [...openCalls(doc, live as LiveState).keys()];
		if (waiting.length === 0) {
			return undefined;
		}
		return {
			rests: (live.tools ?? []).every(({ callId, status }) => status === "done" || waiting.includes(callId)),
			close() {
				for (const call of waiting) {
					const kept = doc.calls[call];
					if (kept !== undefined) {
						kept.answer = "none";
					}
				}
			},
		};
	}

	/** End the calls of conversation `id` whose cards `closing` closed. */
	async function wake(id: ConversationId): Promise<void> {
		const [asked, live] = await Promise.all([
			harness.snapshot(AskedCalls, id, context),
			harness.snapshot(LiveDoc, id, context),
		]);
		const going = new Map(
			(live?.tools ?? []).map(({ callId, status, taskId }) => [callId, status !== "done" && taskId]),
		);
		const closed = Object.entries(asked?.calls ?? {}).filter(
			([call, { answer, task }]) => answer === "none" && going.get(call) === task,
		);
		if (closed.length > 0) {
			await harness.commit(
				(tx) =>
					Promise.all(closed.map(([call, { task }]) => tx.signal(task, Decision, call, { answer: "refuse", by: "" }))),
				context,
			);
		}
	}

	return { open, asked, decide, closing, wake };
}

/** How `record`'s card is answered by `said`: its call alone when it says so, and not at all when nothing was picked. */
function answerTo(record: AskedCall, said: ApprovalAnswer, picked: boolean): ApprovalAnswer {
	if (said === "refuse" || (record.runs !== undefined && !picked)) {
		return "refuse";
	}
	return record.once === true ? "once" : said;
}

export type Decisions = ReturnType<typeof decisions>;
