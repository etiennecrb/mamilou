// What each part of an answer is to its reader: a step of the work, alone or in a group, a card to answer, or something
// shown where it was made. And the notices beside them, which the model never sees.

import type { Context } from "@earendil-works/chord/context";
import type { AssistantMessage, Message, ThinkingContent, ToolCall } from "@earendil-works/pi-ai";
import type { Conversation, EntryRecord } from "@earendil-works/pi-durable";
import { cardAnswerOf, isMessageEntry } from "./message-model.ts";
import { type NoticeCode, noticeTexts } from "./texts.ts";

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
 * Which notice a limit's is, by the name the page words it under: to the owner, who can raise it, or to anyone else; of
 * a run it `stopped`, or an input.
 */
export function noticeKey(limit: Limit, owner: boolean, stopped = false): NoticeCode {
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
		text: noticeTexts[noticeKey(limit, owner, stopped)],
		limit,
		...(owner ? { owner: true as const } : {}),
		...(stopped ? { stopped: true as const } : {}),
	};
}

/** Write the notice `text` in `conversation`, once for `requestId` even when asked twice. */
export async function writeNotice(
	conversation: Conversation,
	requestId: string,
	text: string,
	context: Context,
): Promise<void> {
	const entry = { kind: NOTICE, data: { text } satisfies NoticeData };
	await conversation.submit({ type: "write", requestId, entry }, context);
}

/**
 * The names of the lines that say a limit refused an action: by action, for a cap or the ceiling, to anyone else, then
 * the owner.
 */
const REFUSALS = {
	retry: { cap: ["retryCapped", "retryCappedOwner"], ceiling: ["retryCeiling", "retryCeilingOwner"] },
	steer: { cap: ["steerCapped", "steerCappedOwner"], ceiling: ["steerCeiling", "steerCeilingOwner"] },
} as const;

/** The name of a line that says a limit refused an action, which the page words. */
type RefusalCode = (typeof REFUSALS)[keyof typeof REFUSALS]["cap" | "ceiling"][number];

/**
 * Which line the page says when limit `limit` refused the reader `action`, to the owner, who can raise it, or anyone else:
 * Ask again (`retry`), whose message it would keep from the model again, or a queued message's Send now (`steer`).
 */
export function refusalKey(limit: Limit, owner: boolean, action: keyof typeof REFUSALS): RefusalCode {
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
 * What the transcript says of its tool calls, by id: those whose result is an error; those that asked the person and
 * show as a card where the call is, however they ended (`asked`), those among them whose card is of the call itself
 * (`held`); and those that showed a screen (an MCP server's, `mcp.ts`), which the answer offers to open again.
 */
export type CallStates = {
	failed: ReadonlySet<string>;
	held: ReadonlySet<string>;
	asked?: ReadonlySet<string>;
	screens?: ReadonlySet<string>;
};

/** What the details of a call that asked say of its card, whether kept while it waits or with its result. */
type CardDetails = {
	/** The card is of the call itself: its tool and what it would send. */
	approval?: unknown;
	/** The call waited in its turn, which went on once answered; without it, its answer is a message of its own. */
	asked?: unknown;
};

/** Whether a result's details say its call showed a screen. */
function showedScreen(details: unknown): boolean {
	return (details as { screen?: unknown } | undefined)?.screen === true;
}

/**
 * What the transcript says of its calls (`CallStates`), and `waiting`, the details of those that wait for an answer or
 * run on one, which have no result yet, by id.
 */
export function callStates(
	entries: readonly EntryRecord[],
	waiting: ReadonlyMap<string, unknown> = new Map(),
): { [state in keyof CallStates]-?: Set<string> } {
	const states = {
		failed: new Set<string>(),
		held: new Set<string>(),
		asked: new Set<string>(),
		screens: new Set<string>(),
	};
	const card = (id: string, details: unknown, waited: boolean): boolean => {
		const { approval, asked } = (details ?? {}) as CardDetails;
		if (waited || asked !== undefined) {
			states.asked.add(id);
		}
		if (approval === true) {
			states.held.add(id);
		}
		return approval === true;
	};
	for (const [id, details] of waiting) {
		card(id, details, true);
	}
	for (const entry of entries) {
		const result = firstMessage(entry, "toolResult");
		if (result === undefined) {
			continue;
		}
		const { toolCallId: id, details } = result;
		if (result.isError) {
			states.failed.add(id);
		}
		// One that let its call run is a card, and what the call showed is drawn under its answer (`ranCall`).
		const held = card(id, details, false);
		if (!result.isError && (!held || states.asked.has(id)) && showedScreen(details)) {
			states.screens.add(id);
		}
	}
	return states;
}

/** The ids of the tool calls whose result is an error. */
export function failedCalls(entries: readonly EntryRecord[]): Set<string> {
	return callStates(entries).failed;
}

/** Whether a part is a call held for the person's approval, which shows as a card in its turn. */
export function isHeld(part: Part, calls: CallStates): part is ToolCall {
	return part.type === "toolCall" && calls.held.has(part.id);
}

/** Whether call `id` failed without having asked anyone: a step like any other, so the failure shows. */
const failedUnasked = (id: string, { failed, asked }: CallStates) => failed.has(id) && asked?.has(id) !== true;

/**
 * Whether a part showed a screen: a call whose result says the server drew one, which the answer offers to open again
 * where the call was made, as a chip. Until its result is in, it is a step like any other call.
 */
export function isScreen(part: Part, calls: CallStates): part is ToolCall {
	return part.type === "toolCall" && calls.screens?.has(part.id) === true;
}

/** The model's tool calls by id, so a card's answer names the step as its card did, from the call's arguments. */
export function toolCalls(entries: readonly EntryRecord[]): Map<string, ToolCall> {
	const calls = new Map<string, ToolCall>();
	for (const entry of entries) {
		for (const message of entry.model ?? []) {
			if (message.role === "assistant") {
				for (const part of message.content) {
					if (part.type === "toolCall") {
						calls.set(part.id, part);
					}
				}
			}
		}
	}
	return calls;
}

/** A call that shows as a card the person answers in its turn: one held for approval, or one of a tool that asks. */
export type Card<Kind extends string = string> = { kind: Kind | "approval"; call: ToolCall };

export type CallKinds<Kind extends string = string> = ReturnType<typeof callKinds<Kind>>;

/**
 * What a call is to its reader, as its tool says: `cards` are the tools that ask the person, by what draws their card,
 * and `shown` those whose result is drawn where the call was made. The app knows the tools, so it gives them once.
 */
export function callKinds<Kind extends string>(
	cards: Readonly<Record<Kind, ReadonlySet<string>>>,
	shown: ReadonlySet<string>,
) {
	const asking = Object.entries(cards) as [Kind, ReadonlySet<string>][];

	/**
	 * The card a part is, if it is one: a held call first, whatever its tool. The page and its open cards ask here. A call
	 * of a tool that asks which failed, its arguments refused, is a step like any other, so the failure shows.
	 */
	function cardOf(part: Part, calls: CallStates): Card<Kind> | undefined {
		if (part.type !== "toolCall") {
			return undefined;
		}
		if (calls.held.has(part.id)) {
			return { kind: "approval", call: part };
		}
		if (failedUnasked(part.id, calls)) {
			return undefined;
		}
		const kind = asking.find(([, tools]) => tools.has(part.name))?.[0];
		return kind === undefined ? undefined : { kind, call: part };
	}

	/** Whether a part is a card the person answers in its turn (`cardOf`). */
	function isCard(part: Part, calls: CallStates): part is ToolCall {
		return cardOf(part, calls) !== undefined;
	}

	/**
	 * Whether a part shows something, or hands over a file: a call whose result is drawn where it was made, between what
	 * the assistant wrote before and after it. One that failed (`failed`, by call id) is a step like any other call, so
	 * the failure shows.
	 */
	function isShown(part: Part, failed: ReadonlySet<string>): part is ToolCall {
		return part.type === "toolCall" && shown.has(part.name) && !failed.has(part.id);
	}

	/**
	 * Whether a part is a step of the work between two things the assistant writes: a thinking block with something in
	 * it, or a tool call other than a card, a map or a file. Text is never a step, nor any of those: what the assistant
	 * writes to the reader, asks them, shows them and hands them always shows.
	 */
	function isStep(part: Part, calls: CallStates): part is ThinkingContent | ToolCall {
		return part.type === "thinking"
			? part.thinking.trim() !== ""
			: part.type === "toolCall" && !isCard(part, calls) && !isShown(part, calls.failed) && !isScreen(part, calls);
	}

	return { cardOf, isCard, isShown, isStep };
}

/**
 * `calls` as they are for call `id` where it ran, under the answer that let it: the card above it aside, it is a step or
 * shows something, as a call that asked nobody.
 */
export function ranCall(id: string, calls: CallStates): CallStates {
	const without = (all: ReadonlySet<string> | undefined) => new Set([...(all ?? [])].filter((other) => other !== id));
	return { ...calls, held: without(calls.held), asked: without(calls.asked) };
}

/**
 * The call that entry `entry` let run, among `made`, the turn's calls so far by id: one whose card was of the call
 * itself, which the person allowed. It shows under their answer.
 */
export function letRun(
	entry: EntryRecord,
	made: ReadonlyMap<string, ToolCall>,
	calls: CallStates,
): ToolCall | undefined {
	const given = cardAnswerOf(entry);
	return given === undefined || given.answer === "refuse" || !calls.held.has(given.call)
		? undefined
		: made.get(given.call);
}

/** The id of the step call `id` is, wherever it shows. */
export const callStepId = (id: string) => `tool-${id}`;

/**
 * A step's id, which is also its element's on the page. It is the same in the streaming partial and the committed
 * answer (a tool call's own id; for thinking, the request's start time and the part's position), so a block the
 * reader opened stays open across both.
 */
export function stepId(message: AssistantMessage, index: number): string {
	const part = message.content[index];
	return part?.type === "toolCall" ? callStepId(part.id) : `thinking-${message.timestamp}-${index}`;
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
