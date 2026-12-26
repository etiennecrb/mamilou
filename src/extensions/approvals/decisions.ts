// What a person decides on the card of a call that waits (`gate.ts`): one answer per card, given in one commit with the
// line of the transcript that says it, whatever the taps and wherever the app stops. And a message written back
// instead, which closes the cards in the commit that sends it.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { type Conversation, type ConversationId, type Harness, LiveDoc, type Tx } from "@earendil-works/pi-durable";
import { plain } from "../../shared/stored.ts";
import { closedCalls, closing, type Keeping, keepWaiting, openCalls, WROTE } from "../../shared/waiting-calls.ts";
import { allowTool } from "./allowances.ts";
import type { ApprovalsNeeds, Asking } from "./approvals-needs.ts";
import { ANSWERED, type AnsweredData, type ApprovalAnswer, type AskedCall, AskedCalls } from "./cards.ts";
import { Decision } from "./gate.ts";

const context = BACKGROUND_CONTEXT;

/** What the decisions work with: the open Harness, its clock, and what the app gives, the rules being the gate's. */
type DecisionsDeps = Pick<ApprovalsNeeds, "rules" | "withheld" | "answered" | "joinsTurn"> & {
	harness: Harness;
	now: () => number;
};

export function decisions({ harness, now, rules, withheld, answered, joinsTurn }: DecisionsDeps) {
	/** The calls of conversation `id` that wait for an answer now, by their id. */
	async function open(id: ConversationId): Promise<Map<string, AskedCall>> {
		const [asked, live] = await Promise.all([
			harness.snapshot(AskedCalls, id, context),
			harness.snapshot(LiveDoc, id, context),
		]);
		return openCalls(asked?.calls, live);
	}

	/** Keep the card of `call`, unless it is kept already or a message of the turn's own waits (`GateDeps`). */
	async function asked(call: Asking): Promise<Keeping> {
		const { conversation: id, call: callId, ...record } = call;
		return harness.commit(
			async (tx) => keepWaiting(tx, id, await tx.doc(AskedCalls, id), callId, record, joinsTurn),
			context,
		);
	}

	/**
	 * Answer the card of call `call`, of `tools` or one of them, in `conversation`, as `person`, with what they picked on
	 * it (`choice`). Only an open card takes an answer, once: a second one changes nothing, and one that comes too late
	 * is `closed`. It throws what its rule throws for a choice that is none, and the card stays open.
	 */
	async function decide(
		conversation: Conversation,
		call: string,
		tools: string | ReadonlySet<string>,
		said: ApprovalAnswer,
		choice: JsonValue | undefined,
		person: string,
	): Promise<"sent" | "closed"> {
		const { id } = conversation;
		const state = (await harness.snapshot(AskedCalls, id, context))?.calls ?? {};
		const record = Object.hasOwn(state, call) ? state[call] : undefined;
		if (
			record === undefined ||
			!(typeof tools === "string" ? tools === record.tool : tools.has(record.tool)) ||
			record.answer === WROTE
		) {
			return "closed";
		}
		if (record.answer !== undefined) {
			return "sent";
		}
		const { tool } = record;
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
			if (kept === undefined || kept.task !== record.task || kept.answer === WROTE) {
				return "closed";
			}
			// The signal reads the call before the commit's first write, and says whether this answer is the one that counts.
			const sent = await tx.signal(record.task, Decision, call, given);
			if (sent !== "delivered") {
				return sent === "duplicate" ? "sent" : "closed";
			}
			kept.answer = answer;
			if (answer === "always") {
				await allowTool(tx, id, tool, { by: person, at: now() });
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

	/** End the calls of conversation `id` whose cards a message closed (`closing`), which were not told yet. */
	async function wake(id: ConversationId): Promise<void> {
		const [asked, live] = await Promise.all([
			harness.snapshot(AskedCalls, id, context),
			harness.snapshot(LiveDoc, id, context),
		]);
		const closed = closedCalls(asked?.calls, live);
		if (closed.length > 0) {
			const wrote = { answer: "refuse", by: "" } as const;
			await harness.commit(
				(tx) =>
					Promise.all(
						closed.map(([call, { task, apart }]) =>
							tx.signal(task, Decision, call, { ...wrote, apart: apart !== undefined }),
						),
					),
				context,
			);
		}
	}

	return {
		open,
		asked,
		decide,
		/** Inside `tx`, the cards open in conversation `id`, for a message written back to close them (`closing`). */
		closing: async (tx: Tx, id: ConversationId) => closing(tx, id, await tx.doc(AskedCalls, id)),
		wake,
	};
}

/** How `record`'s card is answered by `said`: its call alone when it says so, and not at all when nothing was picked. */
function answerTo(record: AskedCall, said: ApprovalAnswer, picked: boolean): ApprovalAnswer {
	if (said === "refuse" || (record.runs !== undefined && !picked)) {
		return "refuse";
	}
	return record.once === true ? "once" : said;
}

export type Decisions = ReturnType<typeof decisions>;
