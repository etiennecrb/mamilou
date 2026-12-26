// Questions the assistant puts to the person. `ask_user` shows them as a card of options and ends the turn; the
// person's answer is their next message, a `questions.answer` entry that the model reads as text. Nothing waits in
// between: the conversation is idle while a question is open, a restart loses nothing, and writing back in one's own
// words answers it too.

import type { Context } from "@earendil-works/chord/context";
import {
	defineDoc,
	defineExtension,
	defineTool,
	type Extension,
	type ToolExecutionApi,
	type Tx,
} from "@earendil-works/pi-durable";
import { arr, bool, obj, opt, str } from "@earendil-works/pi-schema";
import type { MessageKey } from "../../i18n.ts";

/** The tool that asks the person. Its calls show as a card in the turn, never folded into its steps. */
export const ASK_TOOL = "ask_user";

/** A message that answers a question card, with what was picked and typed for each question. */
export const ANSWER = "questions.answer";

/**
 * A message that answers a request to read the family library's files (`library_request`): the files the person
 * allowed in this conversation, which the app listed for it before sending this, and those they did not, by path.
 */
export const GRANT = "library.grant";

/**
 * An answer to a request to read the library: what was allowed and refused, what left the library while the card was
 * open (`gone`), and by whom (`by`, an address).
 */
export type GrantData = { call: string; allowed: string[]; refused: string[]; gone?: string[]; by?: string };

/** Auto mode asked about a call, with the guard's reason when it gave one. */
export type AutoAsked = { reason?: string };

/** The result's details of a call held for the person's approval, which the transcript draws as a card. */
export type ApprovalDetails = { approval: true; auto?: AutoAsked; because?: MessageKey };

/** Whether a result's details say its call waits for the person's approval. */
export function isApprovalRequest(details: unknown): boolean {
	return (details as Partial<ApprovalDetails> | undefined)?.approval === true;
}

/** The person's answer on an approval card, as their next message. */
export const APPROVAL = "approvals.decision";

/** How the person answered: this call once, the tool for the rest of the conversation, or not. */
export type ApprovalAnswer = "once" | "always" | "refuse";

/** The line that says what an answer was, in the bubble of who gave it and in the notification's preview. */
export const APPROVAL_LINES = {
	once: "approvalLineOnce",
	always: "approvalLineAlways",
	refuse: "approvalLineRefused",
} as const satisfies Record<ApprovalAnswer, MessageKey>;

/** The answer to a call held for approval, by whom (`by`, an address): the transcript shows it in their bubble. */
export type ApprovalData = { call: string; tool: string; answer: ApprovalAnswer; by: string };

/** How many questions one call asks at most, and how many options a question has. */
export const QUESTIONS_MAX = 4;
const OPTIONS_MIN = 2;
const OPTIONS_MAX = 4;

type Option = { label: string; description?: string };
export type Question = { question: string; options: Option[]; multiSelect: boolean };

/** One question's answer: the labels of the options picked, in the card's order, and the words typed. */
type Answer = { question: string; picked: string[]; text: string };

/** An answer to a question card, and who gave it (`by`, an address; the owner's when absent). */
export type AnswerData = { call: string; answers: Answer[]; by?: string };

/** What a card's form posts: for each question by its position, the positions of the options picked, and the text. */
export type Reply = { picked: readonly (readonly number[])[]; texts: readonly string[] };

/**
 * The question a conversation waits on: its latest `ask_user` call, until the person writes again (`call` is then
 * empty). The sidebar marks a thread by it, checked against the transcript, which the card reads alone.
 */
export const Asking = defineDoc<{ call: string }>({
	kind: "questions.pending",
	version: 1,
	scope: "conversation",
	history: "latest",
	// A fork starts from an earlier entry, where the question may not be asked yet.
	fork: "initial",
	initial: () => ({ call: "" }),
	// A few bytes: store every change whole, as `conversations.title` does.
	checkpointWhen: () => true,
});

type CardCall = Pick<ToolExecutionApi, "conversationId" | "callId">;

/** Inside `tx`: the conversation waits on call `api.callId`'s card now, as on a question. */
export async function waitOnCard(tx: Tx, api: CardCall): Promise<void> {
	(await tx.doc(Asking, api.conversationId)).call = api.callId;
}

/**
 * What a card's call returns: `text` for the model, `details` for the card, and the end of the run, with no further
 * request, once every call of the round asks for it.
 */
export function cardResult<Details>(text: string, details: Details) {
	return { output: [{ type: "text" as const, text }], details, control: { terminate: true } };
}

/** Shows call `api.callId`'s card, which the conversation then waits on, and ends the turn (`cardResult`). */
export async function showCard<Details>(
	api: CardCall & Pick<ToolExecutionApi, "commit">,
	text: string,
	details: Details,
	context: Context,
) {
	await api.commit((tx) => waitOnCard(tx, api), context);
	return cardResult(text, details);
}

const askTool = defineTool({
	name: ASK_TOOL,
	description: [
		"Ask the person to choose before you go on: one to four questions, each with two to four options, shown as a card",
		"where they tap an answer or type their own. This ends your turn, and their answer comes as their next message.",
		"Use it when their choice changes what you do next and you can name the likely answers; ask an open question in",
		"words instead. Put every question in one call, after any text you write first, and do not repeat the options in",
		"your text.",
	].join(" "),
	parameters: obj(
		{
			questions: arr(
				obj(
					{
						question: str({ description: "The question, complete, ending with a question mark." }),
						options: arr(
							obj(
								{
									label: str({ description: "What the person taps: a few words." }),
									description: opt(
										str({ description: "One short line on what this choice means, when the label is not enough." }),
									),
								},
								{ open: true },
							),
							{ minItems: OPTIONS_MIN, maxItems: OPTIONS_MAX },
						),
						multiSelect: opt(bool({ description: "Let the person pick several options. One only when absent." })),
					},
					{ open: true },
				),
				{ minItems: 1, maxItems: QUESTIONS_MAX },
			),
		},
		{ open: true },
	),
	// Only the model's calls reach the transcript, where the card is: a script's call would ask nobody.
	callers: ["model"],
	// It only shows what the call holds: running it again shows the same card.
	replay: "safe",
	execute: (_args, api, context) =>
		showCard(api, "The person sees your questions. Their answer comes as their next message.", undefined, context),
});

/** `ask_user`: every conversation has it. */
export function questionsExtension(): Extension {
	return defineExtension({ name: "questions", tools: [askTool] });
}

const text = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

/**
 * The questions in a call's arguments. Read with care: the arguments of a call still being written are cut short, and
 * those of a call the Harness refused were never checked, so whatever is not a question or an option is left out.
 */
export function questionsOf(args: unknown): Question[] {
	const questions = (args as { questions?: unknown } | undefined)?.questions;
	if (!Array.isArray(questions)) {
		return [];
	}
	return questions.slice(0, QUESTIONS_MAX).flatMap((item: unknown) => {
		const raw = item as { question?: unknown; options?: unknown; multiSelect?: unknown } | null;
		const question = text(raw?.question);
		if (question === undefined) {
			return [];
		}
		const options = (Array.isArray(raw?.options) ? raw.options : []).slice(0, OPTIONS_MAX).flatMap((entry: unknown) => {
			const option = entry as { label?: unknown; description?: unknown } | null;
			const label = text(option?.label);
			const description = text(option?.description);
			if (label === undefined) {
				return [];
			}
			return [description === undefined ? { label } : { label, description }];
		});
		return [{ question, options, multiSelect: raw?.multiSelect === true }];
	});
}

/**
 * The answers a reply gives the questions: the options picked, at most one where only one may be, and the words typed.
 * `undefined` when it answers none of them.
 */
export function answersOf(questions: readonly Question[], reply: Reply): Answer[] | undefined {
	const answers = questions.map((question, index) => {
		const positions = [...new Set(reply.picked[index] ?? [])]
			.filter((position) => Number.isInteger(position) && position >= 0 && position < question.options.length)
			.sort((a, b) => a - b);
		const picked = (question.multiSelect ? positions : positions.slice(0, 1)).flatMap((position) => {
			const option = question.options[position];
			return option === undefined ? [] : [option.label];
		});
		return { question: question.question, picked, text: (reply.texts[index] ?? "").trim() };
	});
	return answers.some((answer) => answer.picked.length > 0 || answer.text !== "") ? answers : undefined;
}

/** One question's answer as the person gave it: the options picked, then the words typed on a line of their own. */
export function answerLine(answer: Answer): string {
	return [answer.picked.join(", "), answer.text].filter((part) => part !== "").join("\n");
}

/** What the model reads for an answer: each question quoted, then the person's answer to it. */
export function answerText(answers: readonly Answer[]): string {
	return answers
		.map((answer) => {
			const quoted = answer.question
				.split("\n")
				.map((line) => `> ${line}`)
				.join("\n");
			return `${quoted}\n${answerLine(answer) || "(no answer)"}`;
		})
		.join("\n\n");
}
