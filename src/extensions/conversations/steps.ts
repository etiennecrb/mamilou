// What each part of an answer is to its reader: a step of the work, alone or in a group, a card to answer, or something
// shown where it was made. And the notices beside them, which the model never sees.

import type { AssistantMessage, Message, ThinkingContent, ToolCall } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { type MessageKey, t } from "../../i18n.ts";
import { CALENDAR_PROPOSAL_TOOLS } from "../calendar/calendar-model.ts";
import { SHOW_IMAGE_TOOL, SHOW_IMAGES_TOOL } from "../images/commons.ts";
import { LIBRARY_REQUEST_TOOL } from "../library/library.ts";
import { MAP_TOOL } from "../maps/map.ts";
import { SHOW_NOTE_TOOL } from "../notes/excerpt.ts";
import { ASK_TOOL, isApprovalRequest } from "../questions/ask.ts";
import { ROUTINE_PROPOSAL_TOOLS } from "../routines/routines.ts";
import { ARTIFACT_TOOL } from "./files.ts";
import { isMessageEntry } from "./message-model.ts";

/** A note for the reader, never sent to the model: for example why a message got no answer. */
export const NOTICE = "conversations.notice";
/**
 * What keeps an input from the model (`withholding.ts`), or stops a run: the family's monthly cap, its payer's own, or
 * its conversation's ceiling.
 */
export type Limit = "family" | "person" | "ceiling";
/**
 * A notice's words. One a limit wrote (`limitNotice`) names it, and the page words it in the reader's language, calmly,
 * `text` being its English; `owner` when it is addressed to the owner, who can raise the limit on the usage page;
 * `stopped` when it stopped a run rather than kept an input from the model.
 */
export type NoticeData = { text: string; limit?: Limit; owner?: true; stopped?: true };

/**
 * What a limit's notice says, to the owner, who can raise it, or to anyone else; of a run it `stopped`, or an input.
 */
export function noticeKey(limit: Limit, owner: boolean, stopped = false): MessageKey {
	if (stopped) {
		return owner ? "noticeCeilingStoppedOwner" : "noticeCeilingStopped";
	}
	if (limit === "ceiling") {
		return owner ? "noticeCeilingOwner" : "noticeCeiling";
	}
	return owner ? "noticeCappedOwner" : "noticeCapped";
}

/**
 * Limit `limit`'s notice, `owner` when it is addressed to the owner, `stopped` when it stopped a run: its English
 * words, which anything may read.
 */
export function limitNotice(limit: Limit, owner: boolean, stopped = false): NoticeData {
	return {
		text: t("en", noticeKey(limit, owner, stopped)),
		limit,
		...(owner ? { owner: true as const } : {}),
		...(stopped ? { stopped: true as const } : {}),
	};
}

/**
 * The lines that say a limit refused an action: by action, for a cap or the ceiling, to anyone else, then the owner.
 */
const REFUSALS = {
	retry: { cap: ["retryCapped", "retryCappedOwner"], ceiling: ["retryCeiling", "retryCeilingOwner"] },
	steer: { cap: ["steerCapped", "steerCappedOwner"], ceiling: ["steerCeiling", "steerCeilingOwner"] },
} as const satisfies Record<string, Record<"cap" | "ceiling", readonly [MessageKey, MessageKey]>>;

/**
 * What the page says when limit `limit` refused the reader `action`, to the owner, who can raise it, or anyone else:
 * Ask again (`retry`), whose message it would keep from the model again, or a queued message's Send now (`steer`).
 */
export function refusalKey(limit: Limit, owner: boolean, action: keyof typeof REFUSALS): MessageKey {
	return REFUSALS[action][limit === "ceiling" ? "ceiling" : "cap"][owner ? 1 : 0];
}

/** One piece of a response, in the order the model produced it: text, a thinking block or a tool call. */
type Part = AssistantMessage["content"][number];

/** Steps start a group from this many; a single step is shown as it is, without a group around it. */
export const GROUP_MIN = 2;

export function firstMessage<R extends Message["role"]>(
	entry: EntryRecord,
	role: R,
): Extract<Message, { role: R }> | undefined {
	return entry.model?.find((message): message is Extract<Message, { role: R }> => message.role === role);
}

function isError(entry: EntryRecord): boolean {
	return firstMessage(entry, "assistant")?.stopReason === "error";
}

/**
 * Failed attempts that a retry recovered from. Pi Durable keeps every attempt in the transcript; an error followed
 * by another answer to the same message is noise for the reader, so only the last attempt is shown.
 */
export function retriedErrors(entries: readonly EntryRecord[]): Set<EntryRecord> {
	const hidden = new Set<EntryRecord>();
	let laterAnswer = false;
	for (const entry of entries.toReversed()) {
		if (entry.kind === "pi.assistant") {
			if (laterAnswer && isError(entry)) {
				hidden.add(entry);
			}
			laterAnswer = true;
		} else if (isMessageEntry(entry)) {
			laterAnswer = false;
		}
	}
	return hidden;
}

/**
 * What the transcript says of its tool calls, by id: those whose result is an error, those held for approval, and those
 * that showed a screen (an MCP server's, `mcp.ts`), which the answer offers to open again.
 */
export type CallStates = { failed: ReadonlySet<string>; held: ReadonlySet<string>; screens?: ReadonlySet<string> };

/** Whether a result's details say its call showed a screen. */
function showedScreen(details: unknown): boolean {
	return (details as { screen?: unknown } | undefined)?.screen === true;
}

/**
 * The tool calls that failed, and those held for the person's approval (`modes.ts`): their result says they did not
 * run yet, and the transcript draws each as a card where its call is.
 */
export function callStates(entries: readonly EntryRecord[]): {
	failed: Set<string>;
	held: Set<string>;
	screens: Set<string>;
} {
	const failed = new Set<string>();
	const held = new Set<string>();
	const screens = new Set<string>();
	for (const entry of entries) {
		const result = firstMessage(entry, "toolResult");
		if (result?.isError) {
			failed.add(result.toolCallId);
		} else if (result !== undefined && isApprovalRequest(result.details)) {
			held.add(result.toolCallId);
		} else if (result !== undefined && showedScreen(result.details)) {
			screens.add(result.toolCallId);
		}
	}
	return { failed, held, screens };
}

/** The ids of the tool calls whose result is an error. */
export function failedCalls(entries: readonly EntryRecord[]): Set<string> {
	return callStates(entries).failed;
}

/** Whether a part is a call held for the person's approval, which shows as a card in its turn. */
export function isHeld(part: Part, calls: CallStates): part is ToolCall {
	return part.type === "toolCall" && calls.held.has(part.id);
}

/**
 * Whether a part is a question to the person: a call of the ask tool, which shows as a card in its turn. One that
 * failed (`failed`, by call id), its arguments refused, is a step like any other call, so the failure shows.
 */
function isQuestion(part: Part, failed: ReadonlySet<string>): part is ToolCall {
	return part.type === "toolCall" && part.name === ASK_TOOL && !failed.has(part.id);
}

/**
 * Whether a part asks the person to let the conversation read library files: a call of the request tool, which shows
 * as a card in its turn. One that failed is a step like any other call, so the failure shows.
 */
export function isGrantRequest(part: Part, failed: ReadonlySet<string>): part is ToolCall {
	return part.type === "toolCall" && part.name === LIBRARY_REQUEST_TOOL && !failed.has(part.id);
}

/**
 * Whether a part proposes a change to the family calendar: a call that shows as a card the person approves or not. One
 * that failed is a step like any other call, so the failure shows.
 */
export function isCalendarProposal(part: Part, failed: ReadonlySet<string>): part is ToolCall {
	return part.type === "toolCall" && CALENDAR_PROPOSAL_TOOLS.has(part.name) && !failed.has(part.id);
}

/**
 * Whether a part proposes a routine, a change to one or deleting one: a call that shows as a card the person
 * approves or not. One that failed is a step like any other call, so the failure shows.
 */
export function isRoutineProposal(part: Part, failed: ReadonlySet<string>): part is ToolCall {
	return part.type === "toolCall" && ROUTINE_PROPOSAL_TOOLS.has(part.name) && !failed.has(part.id);
}

/**
 * The tools whose result the reader sees in the turn, where the call was made: a map, pictures (and the one picture
 * older conversations showed), a note or a part of it, and a file handed over.
 */
const SHOWN_TOOLS: ReadonlySet<string> = new Set([
	MAP_TOOL,
	SHOW_IMAGES_TOOL,
	SHOW_IMAGE_TOOL,
	SHOW_NOTE_TOOL,
	ARTIFACT_TOOL,
]);

/**
 * Whether a part shows a map or a picture, or hands over a file: a call whose result is drawn where it was made,
 * between what the assistant wrote before and after it. One that failed (`failed`, by call id) is a step like any other
 * call, so the failure shows.
 */
export function isShown(part: Part, failed: ReadonlySet<string>): part is ToolCall {
	return part.type === "toolCall" && SHOWN_TOOLS.has(part.name) && !failed.has(part.id);
}

/**
 * Whether a part showed a screen: a call whose result says the server drew one, which the answer offers to open again
 * where the call was made, as a chip. Until its result is in, it is a step like any other call.
 */
export function isScreen(part: Part, calls: CallStates): part is ToolCall {
	return part.type === "toolCall" && calls.screens?.has(part.id) === true;
}

/**
 * A call that shows as a card the person answers in its turn: one held for approval, a question, a request to read the
 * library, or a proposed change to the calendar or to a routine.
 */
export type Card = { kind: "approval" | "question" | "grant" | "calendar" | "routine"; call: ToolCall };

/** The card a part is, if it is one: a held call first, whatever its tool. The page and its open cards ask here. */
export function cardOf(part: Part, calls: CallStates): Card | undefined {
	if (isHeld(part, calls)) {
		return { kind: "approval", call: part };
	}
	if (isQuestion(part, calls.failed)) {
		return { kind: "question", call: part };
	}
	if (isGrantRequest(part, calls.failed)) {
		return { kind: "grant", call: part };
	}
	if (isCalendarProposal(part, calls.failed)) {
		return { kind: "calendar", call: part };
	}
	return isRoutineProposal(part, calls.failed) ? { kind: "routine", call: part } : undefined;
}

/** Whether a part is a card the person answers in its turn (`cardOf`). */
export function isCard(part: Part, calls: CallStates): part is ToolCall {
	return cardOf(part, calls) !== undefined;
}

/**
 * Whether a part is a step of the work between two things the assistant writes: a thinking block with something in
 * it, or a tool call other than a card, a map or a file. Text is never a step, nor any of those: what the assistant
 * writes to the reader, asks them, shows them and hands them always shows.
 */
export function isStep(part: Part, calls: CallStates): part is ThinkingContent | ToolCall {
	return part.type === "thinking"
		? part.thinking.trim() !== ""
		: part.type === "toolCall" && !isCard(part, calls) && !isShown(part, calls.failed) && !isScreen(part, calls);
}

/**
 * A step's id, which is also its element's on the page. It is the same in the streaming partial and the committed
 * answer (a tool call's own id; for thinking, the request's start time and the part's position), so a block the
 * reader opened stays open across both.
 */
export function stepId(message: AssistantMessage, index: number): string {
	const part = message.content[index];
	return part?.type === "toolCall" ? `tool-${part.id}` : `thinking-${message.timestamp}-${index}`;
}

/**
 * A group's id, from its first step: it stays the same while the group grows, and when the group moves from the live
 * part to the transcript. The recap written for a group names it by this id.
 */
export function groupId(firstStepId: string): string {
	return `steps-${firstStepId}`;
}

/** `items` in runs: consecutive steps together, and every other item on its own. */
export function runsOf<T>(items: readonly T[], isStepItem: (item: T) => boolean): T[][] {
	const runs: T[][] = [];
	for (const item of items) {
		const last = runs.at(-1);
		const lastFirst = last?.[0];
		if (last !== undefined && lastFirst !== undefined && isStepItem(item) && isStepItem(lastFirst)) {
			last.push(item);
		} else {
			runs.push([item]);
		}
	}
	return runs;
}
