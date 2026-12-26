// What an input says in the person's words, whatever it is in the transcript: a message, a card's answer, a routine, a
// screen's message. For a title, a notice that quotes it, a search, and the guard.

import { contentText } from "@earendil-works/pi-ai";
import type { EntryRecord, InboxItem, InputEntry, UserInput } from "@earendil-works/pi-durable";
import { t } from "../../i18n.ts";
import type { Language } from "../../shared/language.ts";
import { withoutContext } from "../../shared/text.ts";
import { CALENDAR_ANSWER, type CalendarAnswerData } from "../calendar/calendar-model.ts";
import { SCREEN_MESSAGE, type ScreenMessageData } from "../cliquet-apps/apps-model.ts";
import { toolLabelKey } from "../connectors/connector-model.ts";
import {
	ANSWER,
	type AnswerData,
	APPROVAL,
	APPROVAL_LINES,
	type ApprovalData,
	answerLine,
	GRANT,
	type GrantData,
} from "../questions/ask.ts";
import {
	ROUTINE_DECISION,
	ROUTINE_MESSAGE,
	type RoutineDecisionData,
	type RoutineMessageData,
} from "../routines/routines.ts";
import { isMessageEntry, MESSAGE, type MessageData } from "./message-model.ts";
import { firstMessage } from "./steps.ts";
import { titleFrom } from "./title.ts";

/** What a message says, for its title and notices: its text, or the names of its files when it has only files. */
export function summaryOf(message: { text: string; files: readonly { name: string }[] }): string {
	return message.text === "" ? message.files.map((file) => file.name).join(", ") : message.text;
}

/**
 * What a person's entry says: a message's text, or its files' names; a routine's title; else what the model reads
 * of it, but for the context the app put before.
 */
export function textOfUserEntry(entry: EntryRecord): string {
	if (entry.kind === MESSAGE) {
		return summaryOf(entry.data as MessageData);
	}
	if (entry.kind === ROUTINE_MESSAGE || entry.kind === ROUTINE_DECISION) {
		return (entry.data as RoutineMessageData | RoutineDecisionData).title;
	}
	if (entry.kind === SCREEN_MESSAGE) {
		return (entry.data as ScreenMessageData).text;
	}
	const message = firstMessage(entry, "user");
	return message === undefined ? "" : withoutContext(contentText(message.content, " "));
}

/**
 * The title an entry gives its conversation until the model has named it: the first line of what the person wrote.
 * `undefined` when the entry is no message, or one with no words.
 */
export function openingTitle(entry: EntryRecord): string | undefined {
	return isMessageEntry(entry) ? titleFrom(textOfUserEntry(entry)) || undefined : undefined;
}

/** An input to the model: the entry it is placed as, or will be, and what the model reads. */
export type Input = { entry?: InputEntry; content: UserInput };

/** A queued item, not a write, as the input it is. */
export const inputOf = ({ entry, content }: Extract<InboxItem, { content: unknown }>): Input => ({
	entry,
	content: content as UserInput,
});

/**
 * What the person said with an input, for a notice that quotes it, in their words or the page's: a message's text, the
 * options picked on a card, the files or the events it was about, a routine's title.
 */
export function quoteOf({ entry, content }: Input, language: Language): string {
	switch (entry?.kind) {
		case MESSAGE:
			return summaryOf(entry.data as MessageData);
		case ANSWER:
			return (entry.data as AnswerData).answers.map(answerLine).join(" · ");
		case APPROVAL: {
			const { answer, tool } = entry.data as ApprovalData;
			const label = toolLabelKey(tool);
			return t(language, APPROVAL_LINES[answer], { tool: label === undefined ? tool : t(language, label) });
		}
		case GRANT: {
			const { allowed, refused, gone = [] } = entry.data as GrantData;
			return [...allowed, ...refused, ...gone].join(", ");
		}
		case CALENDAR_ANSWER:
			return (entry.data as CalendarAnswerData).events.map((event) => event.title).join(", ");
		case ROUTINE_MESSAGE:
		case ROUTINE_DECISION:
			return (entry.data as RoutineMessageData | RoutineDecisionData).title;
		case SCREEN_MESSAGE:
			return (entry.data as ScreenMessageData).text;
		default:
			return withoutContext(contentText(content, " "));
	}
}
