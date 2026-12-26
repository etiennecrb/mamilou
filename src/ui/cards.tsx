// The cards of a turn, where the assistant's call asks the person something: a question, a request to read the library,
// a change to the calendar or to a routine, or a step to allow. What each is drawn from, and which still take an
// answer.

import type { ConversationId, EntryRecord } from "@earendil-works/pi-durable";
import type { Child } from "hono/jsx";
import { type Card, cardOf } from "../agent/messages.ts";
import {
	ANSWERED,
	type AnsweredData,
	APPROVAL,
	type ApprovalData,
	type ApprovalDetails,
} from "../extensions/approvals/cards.ts";
import { type ChangeOutcome, outcomeOf, pickedOf, proposalOf } from "../extensions/calendar/calendar-model.ts";
import type { ModelPicker } from "../extensions/conversations/model-choice.ts";
import { type CallStates, firstMessage, isHeld, letRun, toolCalls } from "../extensions/conversations/steps.ts";
import { type Granted, grantedOf, type LibraryRequestDetails } from "../extensions/library/library.ts";
import { ANSWER, type AnswerData, REPLIED } from "../extensions/questions/ask.ts";
import { type RoutineOutcome, routineOutcomeOf, routineProposalOf } from "../extensions/routines/routines.ts";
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
	/** Those that still take an answer: the calls that wait for one in their turn. */
	open: ReadonlySet<string>;
	/** Those asked after the conversation used a web tool: what it read there may be what asks. */
	afterWeb: ReadonlySet<string>;
	/** The person's answers to the calls that asked to go, and to their questions, those from before they waited too. */
	allowed: ReadonlyMap<string, ToCard>;
	answers: ReadonlyMap<string, AnswerData>;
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

/** A person's answer to a card that is no question: its line, or from before it had one, their message (`outcome`). */
export type ToCard = AnsweredData | ApprovalData;

/** The cards of a transcript, from its entries and what the page knows beside them. */
export function cardsOf(
	entries: readonly EntryRecord[],
	calls: CallStates,
	page: Pick<Cards, "conversation" | "open" | "files" | "timeZone" | "now" | "models" | "waiting">,
): Cards {
	return {
		...page,
		afterWeb: cardsAfterWeb(entries, calls),
		allowed: new Map<string, ToCard>([
			...byCall<ApprovalData>(entries, APPROVAL),
			...byCall<AnsweredData>(entries, ANSWERED),
		]),
		answers: new Map([...byCall<AnswerData>(entries, ANSWER), ...byCall<AnswerData>(entries, REPLIED)]),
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

/** What the app did itself on an answer from before calls waited, which its message keeps: no call says it. */
const doneOn = (answer: ToCard): unknown => ("outcome" in answer ? answer.outcome : undefined);

/** What an answer to a change to the calendar came to; `undefined` for a card that shows none. */
export const changedBy = (answer: ToCard, { details, over }: CardState): ChangeOutcome | undefined =>
	(doneOn(answer) as ChangeOutcome | undefined) ?? outcomeOf(details, pickedOf(answer.choice), over);

/** What an answer to a change to a routine came to; `undefined` for a card that shows none. */
export const decidedBy = (answer: ToCard, { details, over }: CardState): RoutineOutcome | undefined =>
	(doneOn(answer) as RoutineOutcome | undefined) ?? routineOutcomeOf(details, answer.answer !== "refuse", over);

/** What an answer to a request to read the library came to; `undefined` for a card that asks for no file. */
export const grantedBy = (answer: ToCard, { details }: CardState): Granted | undefined =>
	(doneOn(answer) as Granted | undefined) ?? grantedOf(details, answer.choice);

/** One card, or `null` for a proposal whose result is not in: it shows the change as the tool checked it. */
export function drawCard({ kind, call }: Card, draw: StepDraw & { cards?: Cards }): Child {
	const { language, labels, cards } = draw;
	const state = cardState(call.id, draw);
	const { details } = state;
	const answered = cards?.allowed.get(call.id);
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
			const answer = answered && grantedBy(answered, state);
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
			const answer = answered && changedBy(answered, state);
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
			const answer = answered && decidedBy(answered, state);
			return proposal === undefined || cards === undefined ? null : (
				<RoutineCard
					call={call}
					proposal={proposal}
					draw={{
						post: post("schedule"),
						answer,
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
