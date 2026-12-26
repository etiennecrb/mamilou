// What the extensions put in a conversation that the conversations don't know by name: their kinds of messages, the
// tools whose calls show as a card, and those whose result shows in the answer. The interface reads this module, so it
// reaches no configuration.

import type { EntryRecord } from "@earendil-works/pi-durable";
import { APPROVAL, type ApprovalData } from "../extensions/approvals/cards.ts";
import { CALENDAR_PROPOSAL_TOOLS, type ChangeOutcome } from "../extensions/calendar/calendar-model.ts";
import { SCREEN_MESSAGE, type ScreenMessageData } from "../extensions/cliquet-apps/apps-model.ts";
import { type MessageKind, messageKinds, summaryOf } from "../extensions/conversations/message-kinds.ts";
import { MESSAGE, type MessageData } from "../extensions/conversations/message-model.ts";
import { callKinds } from "../extensions/conversations/steps.ts";
import { SHOW_IMAGE_TOOL, SHOW_IMAGES_TOOL } from "../extensions/images/commons.ts";
import { type Granted, LIBRARY_REQUEST_TOOL } from "../extensions/library/library.ts";
import { MAP_TOOL } from "../extensions/maps/map.ts";
import { SHOW_NOTE_TOOL } from "../extensions/notes/excerpt.ts";
import { ANSWER, type AnswerData, ASK_TOOL, answerLine } from "../extensions/questions/ask.ts";
import {
	ROUTINE_MESSAGE,
	ROUTINE_PROPOSAL_TOOLS,
	type RoutineMessageData,
	type RoutineOutcome,
} from "../extensions/routines/routines.ts";
import { ARTIFACT_TOOL } from "../extensions/sandbox/workspace.ts";

/** An answer to a card sent as a message, from before the cards waited in their turn: only older transcripts have one. */
const olderAnswer = (kind: string): MessageKind => ({
	kind,
	text: undefined,
	quote: undefined,
	answersCard: true,
	runOf: undefined,
});

const routineTitle = (data: unknown) => (data as RoutineMessageData).title;
const screenText = (data: unknown) => (data as ScreenMessageData).text;

/** The title of the routine a past answer decided on; `undefined` for one to another card. */
function decidedRoutine(data: unknown): string | undefined {
	const { tool, outcome } = data as ApprovalData;
	return ROUTINE_PROPOSAL_TOOLS.has(tool) ? (outcome as RoutineOutcome | undefined)?.title : undefined;
}

/** What a past answer decided on, for a notice: the events of a change to the calendar, files, or a routine. */
function decidedOn(data: unknown): string | undefined {
	const { tool, outcome } = data as ApprovalData;
	if (outcome !== undefined && CALENDAR_PROPOSAL_TOOLS.has(tool)) {
		return (outcome as ChangeOutcome).events.map((event) => event.title).join(", ");
	}
	if (outcome !== undefined && tool === LIBRARY_REQUEST_TOOL) {
		const { allowed, refused, gone = [] } = outcome as Granted;
		return [...allowed, ...refused, ...gone].join(", ");
	}
	return decidedRoutine(data);
}

/** Every kind of message but the conversations' own: `test/messages.test.ts` finds one that is missing. */
export const MESSAGE_KINDS: readonly MessageKind[] = [
	{
		kind: ROUTINE_MESSAGE,
		text: routineTitle,
		quote: routineTitle,
		answersCard: false,
		runOf: (data) => ((data as RoutineMessageData).family ? "family" : "owner"),
	},
	// It names the call that opened the screen, which it answers nothing of.
	{ kind: SCREEN_MESSAGE, text: screenText, quote: screenText, answersCard: false, runOf: undefined },
	{ ...olderAnswer(APPROVAL), text: decidedRoutine, quote: decidedOn },
	{ ...olderAnswer(ANSWER), quote: (data) => (data as AnswerData).answers.map(answerLine).join(" · ") },
];

/** What reads every message (`message-kinds.ts`). */
export const messages = messageKinds(MESSAGE_KINDS);

/** Which calls show as a card, by what draws it, and which show their result in the answer (`steps.ts`). */
export const calls = callKinds(
	{
		question: new Set([ASK_TOOL]),
		grant: new Set([LIBRARY_REQUEST_TOOL]),
		calendar: CALENDAR_PROPOSAL_TOOLS,
		routine: ROUTINE_PROPOSAL_TOOLS,
	},
	// A map, pictures (and the one picture older conversations showed), a note or a part of it, a file handed over.
	new Set([MAP_TOOL, SHOW_IMAGES_TOOL, SHOW_IMAGE_TOOL, SHOW_NOTE_TOOL, ARTIFACT_TOOL]),
);

/** The same for the pages, which draw each part of an answer as what it is. */
export const { cardOf, isCard, isShown, isStep } = calls;

/** A card, by what draws it. */
export type Card = NonNullable<ReturnType<typeof cardOf>>;

/**
 * What a person typed in `entry`, for the judge of a call: their message or its files' names, and a scheduled task's
 * prompt, which they wrote or approved. `undefined` for any other entry: a screen's message and an answer to a card
 * carry text the model or the app wrote.
 */
export function typedIn(entry: Pick<EntryRecord, "kind" | "data">): string | undefined {
	switch (entry.kind) {
		case MESSAGE:
			return summaryOf(entry.data as MessageData);
		case ROUTINE_MESSAGE:
			return (entry.data as RoutineMessageData).prompt;
		default:
			return undefined;
	}
}
