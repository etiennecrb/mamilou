// A run of a routine, as its clock opens it (`routine-clock.ts`): its conversation, its message and its answer, what the
// conversation keeps of it, and who hears of it.

import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { Conversation, ConversationId, EntryId, Harness, Submission, Tx } from "@earendil-works/pi-durable";
import type { Language } from "../../shared/language.ts";
import { shortModelError } from "../../shared/model-error.ts";
import { firstEntry } from "../../shared/scan.ts";
import { cut, oneLine, PREVIEW_MAX, visible } from "../../shared/text.ts";
import type { RunInput, RunOutcome, RunWork } from "./routine-clock.ts";
import { routineMessageText } from "./routine-prompt.ts";
import {
	type Limit,
	NOTHING_TO_REPORT_TOOL,
	offerRunTools,
	ROUTINE_MESSAGE,
	type Routine,
	type RoutineMessageData,
	Routines,
	RUN_REQUEST,
	readRoutines,
	running,
	SCHEDULE_PAUSE_TOOL,
} from "./routines.ts";
import type { RoutinesNeeds } from "./routines-needs.ts";
import { texts } from "./texts.ts";

const context = BACKGROUND_CONTEXT;

/** What a run needs of the app. */
type RunNeeds = Pick<
	RoutinesNeeds,
	| "now"
	| "names"
	| "isShared"
	| "openConversation"
	| "isOpen"
	| "sentLine"
	| "keptFromModel"
	| "limitAfter"
	| "untilRest"
	| "stillRests"
	| "answeredIn"
	| "explainUnanswered"
	| "recapTurn"
	| "questionWaiting"
	| "turnEnd"
	| "reasonOf"
	| "hideRun"
	| "notify"
>;

/** A run's work, which the clocks reach, on the open Harness. */
export function routineRuns(harness: Harness, needs: RunNeeds): RunWork {
	const { now, isShared, limitAfter, untilRest, recapTurn, turnEnd, reasonOf } = needs;

	/** The routine `input` is a run of, as it is now; none once it was deleted. */
	const routineOf = async (input: RunInput): Promise<Routine | undefined> =>
		(await readRoutines(harness, context)).routines.find((routine) => routine.id === input.routine);

	/**
	 * The conversation of a run of `routine`, made inside the commit that opens it: its owner's, or for the family's,
	 * shared, and owned by who ran it now (`by`) or last changed it; and offered `nothing_to_report` and
	 * `schedule_pause` until the run ends (`settleRun`).
	 */
	async function runConversation(tx: Tx, routine: Routine, by: string | undefined): Promise<ConversationId> {
		const id = await needs.openConversation(tx, {
			routine: routine.id,
			title: routine.title,
			owner: routine.owner ?? by ?? routine.changedBy,
			family: routine.owner === undefined,
			project: routine.project,
			entry: routine.entry,
		});
		await offerRunTools(tx, id, true);
		return id;
	}

	/**
	 * A run's work: its message sent, which a retry after a restart finds by its request ID, and its answer waited for;
	 * then the turn recapped, and how it went. A conversation deleted meanwhile, a routine deleted before the message
	 * went, or a run someone stopped, is stopped.
	 */
	async function runRoutine(input: RunInput, runContext: Context): Promise<RunOutcome> {
		const conversation = await harness.conversation(input.conversation, runContext);
		if (conversation === undefined || !(await needs.isOpen(input.conversation))) {
			return { state: "stopped" };
		}
		const data: RoutineMessageData = {
			routine: input.routine,
			title: input.title,
			prompt: input.prompt,
			rule: input.rule,
			due: input.due,
			family: input.family,
			...(input.by === undefined ? {} : { by: input.by }),
		};
		const nameOf = await needs.names(harness, context);
		const content = routineMessageText(data, needs.sentLine(now()), {
			page: `/c/${input.conversation}`,
			...(input.owner === undefined ? {} : { owner: nameOf(input.owner) }),
			...(input.by === undefined ? {} : { by: nameOf(input.by) }),
		});
		const language = (await routineOf(input))?.language ?? "en";
		const requestId = `${RUN_REQUEST}${input.routine}:${input.due}`;
		const entry = { kind: ROUTINE_MESSAGE, data };
		// Its payer's cap reached, the run's message stays in its conversation under a notice, and goes no further.
		const payer = input.family ? undefined : input.owner;
		const capped = await needs.keptFromModel(conversation, payer, { requestId, entry });
		if (capped !== undefined) {
			return { state: "failed", limit: capped };
		}
		// Admitted in the commit that reads its routine: one deleted since the run opened, as when its person left the
		// family, sends nothing, so no run of it starts once it is gone. A message a crashed attempt sent goes on.
		const admitted = await harness.commit(async (tx) => {
			const sent = await tx.submissionByRequest(conversation.id, requestId);
			const kept = (await tx.doc(Routines)).routines.some((routine) => routine.id === input.routine);
			return sent === undefined && !kept
				? undefined
				: conversation.admit(tx, { type: "input", content, requestId, entry });
		}, runContext);
		const submission = admitted === undefined ? undefined : await harness.submission(admitted, runContext);
		if (submission === undefined) {
			return { state: "stopped" };
		}
		// A run ends on its card, whoever answers it and when: the turn goes on from there as any other does.
		const ended = new AbortController();
		const settled = await Promise.race([
			submission.wait(runContext),
			untilRest(input.conversation, ended.signal),
		]).finally(() => ended.abort());
		if (settled === "rests") {
			return waitingIn(conversation, submission);
		}
		await needs.explainUnanswered(conversation, settled, input.title, language);
		if (settled.status === "unanswered" || settled.type !== "input") {
			return settled.status === "unanswered" && settled.reason === "aborted"
				? { state: "stopped" }
				: { state: "failed" };
		}
		// Stopped at its conversation's ceiling: the notice says so, and no recap costs more there.
		const stopped = await limitAfter(conversation, settled.answer, runContext);
		if (stopped !== undefined) {
			return { state: "failed", limit: stopped };
		}
		await recapTurn(conversation, settled.entry, settled.answer, language);
		return answeredAs(conversation, settled.entry, settled.answer);
	}

	/** How the run that `submission` started in `conversation` went, once it waits on a card there. */
	async function waitingIn(conversation: Conversation, submission: Submission): Promise<RunOutcome> {
		const from = (await submission.status(context)).entry;
		const to = (await firstEntry(conversation, {}, context))?.id;
		const paused =
			from === undefined || to === undefined ? undefined : await reasonOf(conversation, from, to, SCHEDULE_PAUSE_TOOL);
		return { ...(await waiting(conversation)), ...(paused === undefined ? {} : { paused }) };
	}

	/** A run that waits for an answer in `conversation`, with the question it asked, if it asked one. */
	async function waiting(conversation: Conversation): Promise<RunOutcome> {
		// The model's words, read in other conversations as a run's line: one line, nothing a reader cannot see.
		const asked = await needs.questionWaiting(conversation.id);
		const question = asked === undefined ? "" : oneLine(visible(asked), PREVIEW_MAX);
		return { state: "waiting", ...(question === "" ? {} : { text: question }) };
	}

	/** How the run that message `from` started in `conversation` went, once it is answered, in `to`. */
	async function answeredAs(conversation: Conversation, from: EntryId, to: EntryId): Promise<RunOutcome> {
		const end = await turnEnd(conversation, from, to);
		if (end.failed) {
			return {
				state: "failed",
				...(end.error === undefined ? {} : { text: cut(shortModelError(end.error), PREVIEW_MAX) }),
			};
		}
		const paused = await reasonOf(conversation, from, to, SCHEDULE_PAUSE_TOOL);
		const pausing = paused === undefined ? {} : { paused };
		const quiet = await reasonOf(conversation, from, to, NOTHING_TO_REPORT_TOOL);
		if (quiet !== undefined) {
			return { state: "quiet", text: quiet, ...pausing };
		}
		return { state: "answered", ...(end.line === undefined ? {} : { text: end.line }), ...pausing };
	}

	/**
	 * What a run's conversation keeps of it once it ends, inside the commit that records how it went: it no longer offers
	 * `nothing_to_report` or `schedule_pause`, its library and connectors as they were; with nothing to report, or kept
	 * from the model by a monthly cap, the family's or a person's, so that it holds only its message, it stays out of the
	 * lists, reached from its line, unless someone wrote in it meanwhile. One stopped at its conversation's ceiling did
	 * work, and stays in them. One deleted meanwhile, erased by a start since, keeps nothing. A run that said its job is
	 * done pauses its own routine, with its reason; its clock, no longer named, stops when it wakes. One whose card
	 * someone answered before this commit has not ended, and is changed nothing of: whoever answers finds the run's tools
	 * withdrawn once its end was told at rest, and else leaves the telling to it. Returns what the run's line says of it.
	 */
	async function settleRun(tx: Tx, input: RunInput, outcome: RunOutcome): Promise<{ text?: string } | "goesOn"> {
		if ((await tx.conversation(input.conversation)) === undefined) {
			return {};
		}
		if (outcome.state === "waiting" && !(await needs.stillRests(tx, input.conversation))) {
			return "goesOn";
		}
		const routine = (await tx.doc(Routines)).routines.find((candidate) => candidate.id === input.routine);
		// Others read a routine given away meanwhile: not what this run said in its owner's conversation (`giveToFamily`).
		const told = routine?.owner === input.owner || (await isShared(tx, input.conversation));
		if (outcome.paused !== undefined && routine !== undefined && running(routine)) {
			routine.paused = true;
			if (told) {
				routine.pausedBy = { reason: outcome.paused, at: now() };
			}
			delete routine.clock;
		}
		await offerRunTools(tx, input.conversation, false);
		const capped = outcome.state === "failed" && (outcome.limit === "family" || outcome.limit === "person");
		if (outcome.state === "quiet" || capped) {
			await needs.hideRun(tx, input.conversation);
		}
		return told && outcome.text !== undefined ? { text: outcome.text } : {};
	}

	/** What a failed run's notification says: that it failed, or the limit that kept it from the model or stopped it. */
	function failedKey(limit: Limit | undefined): "failed" | "ceiling" | "capped" {
		if (limit === undefined) {
			return "failed";
		}
		return limit === "ceiling" ? "ceiling" : "capped";
	}

	/** What a run's notification says: its line, or why it failed. */
	function bodyOf({ state, text, limit }: RunOutcome, language: Language): string {
		if (state === "failed") {
			return texts[language][failedKey(limit)];
		}
		return text || texts[language][state === "waiting" ? "waiting" : "answered"];
	}

	/**
	 * Tell whom a run concerns how it went, on their devices, each in its language. Someone's run now tells them alone; a
	 * person's routine tells them; the family's tells everyone who did not mute it, everyone when a card waits for an
	 * answer, and only who last changed it when it failed. Whoever answered a card of it waits for it too, even with
	 * nothing to report. Nothing for a run stopped, nor for one a page of theirs shows.
	 */
	async function notifyRun(input: RunInput, outcome: RunOutcome): Promise<void> {
		const { state } = outcome;
		if (state === "stopped") {
			return;
		}
		try {
			const [routine, answered] = await Promise.all([routineOf(input), needs.answeredIn(input.conversation)]);
			const told = (person: string): boolean => {
				if (state === "quiet" || answered.has(person)) {
					return answered.has(person);
				}
				if (input.by !== undefined) {
					return person === input.by;
				}
				if (!input.family) {
					return person === input.owner;
				}
				if (state === "failed") {
					return person === (routine?.changedBy ?? input.changedBy);
				}
				return state === "waiting" || routine?.muted?.includes(person) !== true;
			};
			await needs.notify(input.conversation, told, (language) => ({
				title: input.title,
				body: bodyOf(outcome, language),
				urgent: state === "waiting",
			}));
		} catch (error) {
			console.error(`notifying about the run in conversation ${input.conversation} failed`, error);
		}
	}

	return { conversationFor: runConversation, run: runRoutine, settle: settleRun, notify: notifyRun };
}
