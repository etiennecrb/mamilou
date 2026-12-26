// What the person sent without typing it in the composer, by the kind of its entry: their answers to the cards, and
// what a routine or an app's screen sent where they would have written.

import type { ToolCall, UserMessage } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import type { Child } from "hono/jsx";
import type { ToolLabels } from "../agent/tool-labels.ts";
import { ANSWERED, type AnsweredData, APPROVAL, type ApprovalData } from "../extensions/approvals/cards.ts";
import {
	CALENDAR_ANSWER,
	CALENDAR_PROPOSAL_TOOLS,
	type CalendarAnswerData,
	outcomeOf,
	pickedOf,
} from "../extensions/calendar/calendar-model.ts";
import { SCREEN_MESSAGE, type ScreenMessageData } from "../extensions/cliquet-apps/apps-model.ts";
import { GRANT, type GrantData, grantedOf, LIBRARY_REQUEST_TOOL } from "../extensions/library/library.ts";
import { nameOf } from "../extensions/people/people.ts";
import { ANSWER, type AnswerData, REPLIED } from "../extensions/questions/ask.ts";
import {
	ROUTINE_DECISION,
	ROUTINE_MESSAGE,
	ROUTINE_PROPOSAL_TOOLS,
	type RoutineDecisionData,
	type RoutineMessageData,
	routineOutcomeOf,
} from "../extensions/routines/routines.ts";
import type { Language } from "../shared/language.ts";
import { withoutContext } from "../shared/text.ts";
import { approvalLine } from "./approval.tsx";
import { ScreenMessageBubble } from "./apps.tsx";
import { calendarLine } from "./calendar.tsx";
import type { CardState } from "./cards.tsx";
import { type GrantDraw, grantLine } from "./library.tsx";
import { type Authors, authorName, OwnBubble, type Waiting } from "./message.tsx";
import { RoutineBubble, routineDecisionLine } from "./routine-card.tsx";
import { textOf } from "./turn.tsx";

export type SentDraw = {
	language: Language;
	labels?: ToolLabels;
	/** Who wrote the conversation's messages, for the reader; without it, every message is theirs. */
	authors?: Authors;
	/** The library's files, which an answer to a request to read it names. */
	files: GrantDraw["files"];
	/** The calls the answers are to, by id: a held one's arguments name its step as its card did. */
	asked: ReadonlyMap<string, ToolCall>;
	/** What call `id`, which asked, keeps of its card (`cardState`); nothing in the queue answers one. */
	card?: (id: string) => CardState;
	/** How it waits, while it is in the queue. */
	queued?: Waiting;
};

/** A message of Pi's own, which names nobody: the conversation's owner's. */
export function plainBubble(content: UserMessage["content"], { language, authors, queued }: SentDraw): Child {
	return (
		<OwnBubble
			text={withoutContext(textOf(content, language))}
			author={authorName(authors, undefined)}
			queued={queued}
			language={language}
		/>
	);
}

/** `entry` as its bubble, or nothing when it is a message typed in the composer, or one of Pi's own. */
export function sentBubble(entry: Pick<EntryRecord, "kind" | "data">, draw: SentDraw): Child | undefined {
	const { language, authors, queued } = draw;
	const said = (by: string | undefined, text: string) => (
		<OwnBubble text={text} author={authorName(authors, by)} queued={queued} language={language} />
	);
	switch (entry.kind) {
		case REPLIED:
		case ANSWER: {
			const data = entry.data as AnswerData;
			return <OwnBubble answer={data} author={authorName(authors, data.by)} queued={queued} language={language} />;
		}
		case ANSWERED: {
			const data = entry.data as AnsweredData;
			const { details, over = false } = draw.card?.(data.call) ?? {};
			const changes = CALENDAR_PROPOSAL_TOOLS.has(data.tool)
				? outcomeOf(details, pickedOf(data.choice), over)
				: undefined;
			if (changes !== undefined) {
				return said(data.by, calendarLine(changes, language));
			}
			const routine = ROUTINE_PROPOSAL_TOOLS.has(data.tool)
				? routineOutcomeOf(details, data.answer !== "refuse", over)
				: undefined;
			if (routine !== undefined) {
				return said(data.by, routineDecisionLine(routine, language));
			}
			const files = data.tool === LIBRARY_REQUEST_TOOL ? grantedOf(details, data.choice) : undefined;
			if (files !== undefined) {
				return said(data.by, grantLine(files, draw.files, language));
			}
			return said(data.by, approvalLine(data, language, draw.labels, draw.asked.get(data.call)?.arguments));
		}
		case APPROVAL: {
			const data = entry.data as ApprovalData;
			return said(data.by, approvalLine(data, language, draw.labels, draw.asked.get(data.call)?.arguments));
		}
		case GRANT: {
			const data = entry.data as GrantData;
			return said(data.by, grantLine(data, draw.files, language));
		}
		case CALENDAR_ANSWER: {
			const data = entry.data as CalendarAnswerData;
			return said(data.by, calendarLine(data, language));
		}
		case ROUTINE_DECISION: {
			const data = entry.data as RoutineDecisionData;
			return said(data.by, routineDecisionLine(data, language));
		}
		case ROUTINE_MESSAGE: {
			const data = entry.data as RoutineMessageData;
			// Named even when it is the reader: the line says who ran the routine now, or nobody when its time came.
			const by = data.by === undefined || authors === undefined ? undefined : nameOf(authors.people, data.by);
			return <RoutineBubble data={data} by={by} queued={queued} language={language} />;
		}
		case SCREEN_MESSAGE: {
			const data = entry.data as ScreenMessageData;
			const by = authorName(authors, data.by)?.name;
			return <ScreenMessageBubble data={data} by={by} queued={queued} language={language} />;
		}
		default:
			return undefined;
	}
}
