// What a call that waits for the person keeps, for the app that shows it: its card, while it waits and once it is
// answered. The interface reads this module, so it reaches no configuration.

import type { JsonValue } from "@earendil-works/chord/json";
import { defineDoc, type JsonObject } from "@earendil-works/pi-durable";
import { type WaitingCall, type WROTE, waitingCalls } from "../../shared/waiting-calls.ts";

/** How a person answers: this call once, the tool for the rest of the conversation, or not. */
export type ApprovalAnswer = "once" | "always" | "refuse";

/**
 * The line of the transcript that says what a person answered. The model never reads it: the call goes on, and its
 * result says the rest.
 */
export const ANSWERED = "approvals.answer";

/** What that line keeps: the call, how it was answered, what was picked on its card, if anything, and by whom. */
export type AnsweredData = {
	call: string;
	tool: string;
	answer: ApprovalAnswer;
	/** What the person picked, as the call's rule kept it (`Rule.choose`). */
	choice?: JsonValue;
	/** Who answered, by their address, and when. */
	by: string;
	at: number;
};

/**
 * A person's answer as the message it was before a call waited for it, whatever its card: its call had ended, and the
 * model read the answer as text. Only transcripts from then have it.
 */
export const APPROVAL = "approvals.decision";

/** What that message keeps: as the line above, but for the time, which the message has. */
export type ApprovalData = Omit<AnsweredData, "by" | "at"> & {
	/**
	 * What became of it, when the app carried it out itself, before the message: as the extension that has the tool
	 * says it of a call that is over. None for a call the model had to make again.
	 */
	outcome?: JsonObject;
	/** Who answered, by their address; the conversation's owner when absent. */
	by?: string;
};

/** Auto mode asked about a call, with the guard's reason when it gave one. */
export type AutoAsked = { reason?: string };

/**
 * What the card of a call with no rule of its own shows beside its arguments: why it asks, when auto mode does, or by
 * the code of a condition of the call's (`AskWhen`).
 */
export type ApprovalDetails = { approval: true; auto?: AutoAsked; because?: string };

/**
 * What the result of a call that asked says of it, beside its card's details: how it was answered and by whom, neither
 * when nobody did, as when they wrote back instead.
 */
export type AskedMark = { asked: { answer?: ApprovalAnswer; by?: string } };

/** A call that waits for the person, or was answered, as its conversation keeps it for its card. */
export type AskedCall = WaitingCall & {
	tool: string;
	/** What its card shows. */
	details: JsonObject;
	/** What the call would run on, for what the person picks to be checked before it is sent. */
	runs?: JsonValue;
	/** Whether its card allows that call only, never the tool for the rest of the conversation. */
	once?: true;
	/** How it was answered, which closes its card; `WROTE` when the person wrote back instead. */
	answer?: ApprovalAnswer | typeof WROTE;
};

/**
 * The calls of the turn under way that asked the person, by their id. A call that waits has no result yet, and this is
 * where the pages find what its card shows. Those of a turn that ended go with the next one that asks.
 */
export const AskedCalls = defineDoc<{ calls: Record<string, AskedCall> }>({
	kind: "approvals.waiting",
	version: 1,
	scope: "conversation",
	history: "latest",
	// The calls of a fork's source wait there, for the answers given there.
	fork: "initial",
	initial: () => ({ calls: {} }),
	checkpointWhen: () => true,
});

/** Those calls, for the app, which tells the ones of every extension that asks together. */
export const approvalCalls = waitingCalls(AskedCalls);
