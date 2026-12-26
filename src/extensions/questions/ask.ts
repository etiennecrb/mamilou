// Questions the assistant puts to the person. `ask_user` shows them as a card of options and waits: the call sleeps on
// Pi Durable, in a turn still under way, so nothing runs in between and a restart loses nothing, and the answer
// (`replies.ts`) is its own result. Writing back in one's own words closes the card, and the turn reads that instead.

import type { Context } from "@earendil-works/chord/context";
import {
	defineDoc,
	defineExtension,
	defineSignal,
	defineTool,
	type Extension,
	type ToolExecutionApi,
	type Tx,
} from "@earendil-works/pi-durable";
import { arr, bool, obj, opt, str } from "@earendil-works/pi-schema";
import { keepWaiting, type WaitingCall } from "../../shared/waiting-calls.ts";

/** The tool that asks the person. Its calls show as a card in the turn, never folded into its steps. */
export const ASK_TOOL = "ask_user";

/**
 * The line of the transcript that says what a person answered. The model never reads it: the call's result says it.
 */
export const REPLIED = "questions.reply";

/**
 * An answer as the message it was before a question waited for it: its turn had ended, and the model read the answer
 * as text. Only transcripts from then have it.
 */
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

/** How many questions one call asks at most, and how many options a question has. */
export const QUESTIONS_MAX = 4;
const OPTIONS_MIN = 2;
const OPTIONS_MAX = 4;

type Option = { label: string; description?: string };
export type Question = { question: string; options: Option[]; multiSelect: boolean };

/** One question's answer: the labels of the options picked, in the card's order, and the words typed. */
type Answer = { question: string; picked: string[]; text: string };

/** An answer to a question card, and who gave it (`by`, an address; the owner's when absent), and when. */
export type AnswerData = { call: string; answers: Answer[]; by?: string; at?: number };

/** What a card's form posts: for each question by its position, the positions of the options picked, and the text. */
export type Reply = { picked: readonly (readonly number[])[]; texts: readonly string[] };

/** A question that waits for its answer, or did, as its conversation keeps it. */
type AskedQuestion = WaitingCall & { questions: Question[] };

/**
 * The questions of the turn under way, by their call's id: those that wait take an answer. `call` is the card another
 * tool's call shows (`waitOnCard`), until the person writes again; it is then empty.
 */
export const Asking = defineDoc<{ call: string; calls?: Record<string, AskedQuestion> }>({
	kind: "questions.pending",
	version: 1,
	scope: "conversation",
	history: "latest",
	// The questions of a fork's source wait there, for the answers given there.
	fork: "initial",
	initial: () => ({ call: "" }),
	// A few bytes: store every change whole, as `conversations.title` does.
	checkpointWhen: () => true,
});

/** What the model reads of the person's answer, and who gave it: nobody (`by` empty) when they wrote back instead. */
export const Replied = defineSignal({ name: "questions.replied", version: 1, schema: obj({ text: str(), by: str() }) });

/** What a question's result says of its card: who answered it, nobody when they wrote back or the turn was stopped. */
type QuestionDetails = { asked: Record<string, string> };

/** What the model reads when the person wrote rather than answer. */
export const WROTE_BACK = "The person wrote back instead of answering: read their message.";
const WRITTEN_MEANWHILE =
	"The person wrote again meanwhile, so they were not asked: their message comes next. Ask again after it if you still need to.";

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
		"where they tap an answer or type their own. The call waits for their answer, however long it takes, and gives it",
		"to you; they may write a message instead, which you then read.",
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
	async execute(args, api, context) {
		const { conversationId: id, callId } = api;
		const said = (text: string, by = "") => {
			const details: QuestionDetails = { asked: by === "" ? {} : { by } };
			return { output: [{ type: "text" as const, text }], details };
		};
		const reply = await api.readSignal(Replied, callId, context);
		if (reply?.kind === "value") {
			return said(reply.value.text, reply.value.by);
		}
		// For a stop, whose result takes the details the call had.
		await api.details({ asked: {} } satisfies QuestionDetails, context);
		const asked = { task: api.taskId, questions: questionsOf(args) };
		const kept = await api.commit(async (tx) => keepWaiting(tx, id, await tx.doc(Asking, id), callId, asked), context);
		if (kept !== "open") {
			return said(kept === "written" ? WRITTEN_MEANWHILE : WROTE_BACK);
		}
		return { kind: "sleep" as const, signals: [Replied.key(callId)] };
	},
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
