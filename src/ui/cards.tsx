// The cards of a turn, where the assistant's call asks the person something: a question, a request to read the library,
// a change to the calendar or to a routine, or a step to allow. What each is drawn from, and which still take an
// answer.

import type { ConversationId, EntryRecord } from "@earendil-works/pi-durable";
import type { Child } from "hono/jsx";
import { ANSWERED, type AnsweredData, type ApprovalDetails } from "../extensions/approvals/cards.ts";
import {
	CALENDAR_ANSWER,
	type CalendarAnswerData,
	outcomeOf,
	pickedOf,
	proposalOf,
} from "../extensions/calendar/calendar-model.ts";
import { isMessageEntry } from "../extensions/conversations/message-model.ts";
import type { ModelPicker } from "../extensions/conversations/model-choice.ts";
import {
	type CallStates,
	type Card,
	cardOf,
	firstMessage,
	isHeld,
	letRun,
	toolCalls,
} from "../extensions/conversations/steps.ts";
import { GRANT, type GrantData, grantedOf, type LibraryRequestDetails } from "../extensions/library/library.ts";
import { ANSWER, type AnswerData, REPLIED } from "../extensions/questions/ask.ts";
import { ROUTINE_DECISION, type RoutineDecisionData, routineProposalOf } from "../extensions/routines/routines.ts";
import { isMessageKey } from "../i18n.ts";
import type { StepDraw } from "./activity.tsx";
import { ApprovalCard } from "./approval.tsx";
import { QuestionCard } from "./ask.tsx";
import { CalendarCard } from "./calendar.tsx";
import { GrantCard, type GrantDraw } from "./library.tsx";
import { RoutineCard } from "./routine-card.tsx";

/**
 * What the cards of the transcript are drawn with, by the id of their call. Only the transcript has it: a card the live
 * part draws is still being written, or its run goes on without it.
 */
export type Cards = {
	/** The conversation, where their answers are sent. */
	conversation: ConversationId;
	/** Those that still take an answer. */
	open: ReadonlySet<string>;
	/** Those asked after the conversation used a web tool: what it read there may be what asks. */
	afterWeb: ReadonlySet<string>;
	/** The person's answers to the calls that waited for one to go. */
	allowed: ReadonlyMap<string, AnsweredData>;
	/** Their answers to questions, to requests to read the library and to proposals, those from before they waited too. */
	answers: ReadonlyMap<string, AnswerData>;
	grants: ReadonlyMap<string, GrantData>;
	calendar: ReadonlyMap<string, CalendarAnswerData>;
	routines: ReadonlyMap<string, RoutineDecisionData>;
	/** The library's files, which the requests to read it name. */
	files: GrantDraw["files"];
	/** The zone a routine's times are in, and the time now, from which an open card counts its next runs. */
	timeZone: string;
	now: number;
	/** The entries of MODELS, and the conversation's, which a new routine's card offers. */
	models?: ModelPicker;
	/** What the cards of calls with no result yet show, by the call (`waitingDetails`). */
	waiting?: ReadonlyMap<string, unknown>;
};

/** The cards of a transcript, from its entries and what the page knows beside them. */
export function cardsOf(
	entries: readonly EntryRecord[],
	calls: CallStates,
	{
		waits,
		...page
	}: Pick<Cards, "conversation" | "files" | "timeZone" | "now" | "models" | "waiting"> & {
		/** Those that wait in their turn. */
		waits: ReadonlySet<string>;
	},
): Cards {
	return {
		...page,
		open: new Set([...openCards(entries, calls), ...waits]),
		afterWeb: cardsAfterWeb(entries, calls),
		allowed: byCall<AnsweredData>(entries, ANSWERED),
		answers: new Map([...byCall<AnswerData>(entries, ANSWER), ...byCall<AnswerData>(entries, REPLIED)]),
		grants: byCall<GrantData>(entries, GRANT),
		calendar: byCall<CalendarAnswerData>(entries, CALENDAR_ANSWER),
		routines: byCall<RoutineDecisionData>(entries, ROUTINE_DECISION),
	};
}

/** The answers kept as entries of `kind`, by the call each answers. */
function byCall<Data extends { call: string }>(entries: readonly EntryRecord[], kind: string): Map<string, Data> {
	const answers = entries.filter((entry) => entry.kind === kind).map((entry) => entry.data as Data);
	return new Map(answers.map((data) => [data.call, data]));
}

/** What a call that asks keeps of its card, `details`, and whether the call is over. */
export type CardState = { details: unknown; over: boolean };

/** The state of call `id`'s card: with its result, or while it waits for an answer or runs on one. */
export function cardState(id: string, draw: Pick<StepDraw, "results"> & { cards?: Cards }): CardState {
	const result = draw.results.get(id);
	return { details: result?.details ?? draw.cards?.waiting?.get(id), over: result !== undefined };
}

/** One card, or `null` for a proposal whose result is not in: it shows the change as the tool checked it. */
export function drawCard({ kind, call }: Card, draw: StepDraw & { cards?: Cards }): Child {
	const { language, labels, cards } = draw;
	const { details, over } = cardState(call.id, draw);
	const allowed = cards?.allowed.get(call.id);
	const web = cards?.afterWeb.has(call.id) ?? false;
	// Where its answer goes, while it takes one.
	const post = (path: string) => (cards?.open.has(call.id) === true ? `/c/${cards.conversation}/${path}` : undefined);
	switch (kind) {
		case "question":
			return (
				<QuestionCard call={call} post={post("answers")} answer={cards?.answers.get(call.id)} language={language} />
			);
		case "approval": {
			const { auto, because } = (details ?? {}) as Partial<ApprovalDetails>;
			return (
				<ApprovalCard
					call={call}
					post={post("approvals")}
					auto={auto}
					because={typeof because === "string" && isMessageKey(because) ? because : undefined}
					labels={labels}
					language={language}
				/>
			);
		}
		case "grant": {
			const { paths } = (details ?? {}) as Partial<LibraryRequestDetails>;
			const answer =
				cards?.grants.get(call.id) ?? (allowed === undefined ? undefined : grantedOf(details, allowed.choice));
			return (
				<GrantCard
					call={call}
					paths={Array.isArray(paths) ? paths : undefined}
					draw={{ post: post("grants"), answer, files: cards?.files ?? new Map(), web }}
					language={language}
				/>
			);
		}
		case "calendar": {
			const proposal = proposalOf(details);
			const answer =
				cards?.calendar.get(call.id) ??
				(allowed === undefined ? undefined : outcomeOf(details, pickedOf(allowed.choice), over));
			return proposal === undefined ? null : (
				<CalendarCard
					call={call}
					proposal={proposal}
					draw={{ post: post("calendar"), answer, web }}
					language={language}
				/>
			);
		}
		case "routine": {
			const proposal = routineProposalOf(details);
			return proposal === undefined || cards === undefined ? null : (
				<RoutineCard
					call={call}
					proposal={proposal}
					draw={{
						post: post("schedule"),
						answer: cards.routines.get(call.id),
						web,
						now: cards.now,
						models: cards.models,
					}}
					language={language}
					timeZone={cards.timeZone}
				/>
			);
		}
	}
}

/** The tools a card asked after one of them could have been steered by what they brought back: MCP servers'. */
const OUTSIDE_TOOLS = "mcp__";

/** The cards whose text the model wrote: a request, a proposal. A held call is the tool's own, a question asks only. */
const STEERED: ReadonlySet<Card["kind"]> = new Set(["grant", "calendar", "routine"]);

/**
 * The requests to read the library and the proposals made after the conversation called an MCP server's tool, by call
 * id. A call that asked the person called nothing until they allowed it.
 */
function cardsAfterWeb(entries: readonly EntryRecord[], calls: CallStates): Set<string> {
	const after = new Set<string>();
	let web = false;
	const made = toolCalls(entries);
	for (const entry of entries) {
		web ||= letRun(entry, made, calls)?.name.startsWith(OUTSIDE_TOOLS) === true;
		for (const part of firstMessage(entry, "assistant")?.content ?? []) {
			const card = cardOf(part, calls);
			if (web && card !== undefined && STEERED.has(card.kind)) {
				after.add(card.call.id);
			}
			if (part.type === "toolCall" && part.name.startsWith(OUTSIDE_TOOLS) && !isHeld(part, calls)) {
				web = true;
			}
		}
	}
	return after;
}

/**
 * The cards that end their turn and still take an answer, by call id: those shown since the person's last message, their
 * call answered without error. Writing something else instead closes them, as an answer does. The server asks the same
 * of storage before it takes an answer (`openCall` and `openProposals`, transcript.ts). One held for approval waits in
 * its turn instead, or was asked before calls did, and takes none.
 */
function openCards(entries: readonly EntryRecord[], calls: CallStates): Set<string> {
	const open = new Set<string>();
	const shown = new Set<string>();
	for (const entry of entries.toReversed()) {
		if (isMessageEntry(entry)) {
			break;
		}
		const result = firstMessage(entry, "toolResult");
		if (result !== undefined && !result.isError) {
			shown.add(result.toolCallId);
		}
		for (const part of firstMessage(entry, "assistant")?.content ?? []) {
			const waited = part.type === "toolCall" && (calls.held.has(part.id) || calls.asked?.has(part.id));
			// Of those from before calls waited, the others take no answer any more: nothing waits for it.
			const kind = waited ? undefined : cardOf(part, calls)?.kind;
			if (part.type === "toolCall" && kind === "routine" && shown.has(part.id)) {
				open.add(part.id);
			}
		}
	}
	return open;
}
