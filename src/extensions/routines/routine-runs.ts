// A run of a routine, as its clock opens it (`routine-clock.ts`): its conversation, its message and its answer, what the
// conversation keeps of it, and who hears of it.

import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { Conversation, ConversationId, EntryId, Harness, Submission, Tx } from "@earendil-works/pi-durable";
import { sentLine } from "../../agent/tools.ts";
import { type MessageKey, t } from "../../i18n.ts";
import { firstEntry } from "../../shared/scan.ts";
import { oneLine, PREVIEW_MAX, visible } from "../../shared/text.ts";
import type { Connectors } from "../connectors/connectors.ts";
import type { Messenger } from "../conversations/messaging.ts";
import type { modelChoices } from "../conversations/model-choice.ts";
import { readable, Thread, type ThreadState, Title } from "../conversations/threads.ts";
import { reasonOf, turnEnd } from "../conversations/transcript.ts";
import { Notes, projectNote } from "../notes/notes.ts";
import { type notifier, Push } from "../notifications/push.ts";
import { nameOf, type PeopleData } from "../people/people.ts";
import type { Limit } from "../usage/usage-limits.ts";
import type { RoutineClockNeeds, RunInput, RunOutcome } from "./routine-clock.ts";
import { routineMessageText } from "./routine-prompt.ts";
import {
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

const context = BACKGROUND_CONTEXT;

/** What a run works with: the open Harness, and what the agent does in any conversation. */
type RoutineRunsDeps = {
	harness: Harness;
	/** The Harness clock. */
	now(): number;
	timeZone: string;
	/** Sets a run's conversation on its routine's entry of MODELS (`model-choice.ts`). */
	models: Pick<ReturnType<typeof modelChoices>, "runIn">;
	/** Selects the connectors of a run's conversation, as its owner has them. */
	connectors: Pick<Connectors, "select">;
	notifications: Pick<Awaited<ReturnType<typeof notifier>>, "readers" | "deliver">;
	conversations: {
		threadOf(id: ConversationId): Promise<ThreadState>;
		peopleNow(): Promise<PeopleData>;
		/**
		 * The limit whose notice follows answer `from` in `conversation`, before the next message: what stopped the run
		 * there. `undefined` for none.
		 */
		limitAfter: (conversation: Conversation, from: EntryId, context: Context) => Promise<Limit | undefined>;
		/**
		 * Settles, as "rests", once conversation `id`'s turn waits on its cards alone; never, once `signal` is aborted.
		 */
		untilRest(id: ConversationId, signal: AbortSignal): Promise<"rests">;
		/** The first question conversation `id`'s turn waits on, when it asked one: a card to allow a call has none. */
		questionWaiting(id: ConversationId): Promise<string | undefined>;
	} & Pick<Messenger, "explainUnanswered" | "recapTurn" | "waitsOnAnswer" | "keptFromModel">;
};

/** A run's work, which the clocks reach. */
export function routineRuns(
	deps: RoutineRunsDeps,
): Pick<RoutineClockNeeds, "conversationFor" | "run" | "settle" | "notify"> {
	const { harness, now, timeZone, models, connectors } = deps;
	const { readers, deliver } = deps.notifications;
	const {
		threadOf,
		peopleNow,
		limitAfter,
		untilRest,
		explainUnanswered,
		recapTurn,
		waitsOnAnswer,
		questionWaiting,
		keptFromModel,
	} = deps.conversations;

	/** The routine `input` is a run of, as it is now; none once it was deleted. */
	const routineOf = async (input: RunInput): Promise<Routine | undefined> =>
		(await readRoutines(harness, context)).routines.find((routine) => routine.id === input.routine);

	/**
	 * The conversation of a run of `routine`, made inside the commit that opens it: its owner's, or for the family's,
	 * shared, and owned by who ran it now (`by`) or last changed it; in its project while that note is one, shared when
	 * the family's; on its entry of MODELS; named after it, and offered `nothing_to_report` and `schedule_pause`
	 * until the run ends (`settleRun`).
	 */
	async function runConversation(tx: Tx, routine: Routine, by: string | undefined): Promise<ConversationId> {
		const record = await tx.createConversation({ ownership: { kind: "ownerless" } });
		const owner = routine.owner ?? by ?? routine.changedBy;
		await models.runIn(tx, record.id, routine.entry);
		const thread = await tx.doc(Thread, record.id);
		thread.owner = owner;
		thread.routine = routine.id;
		const project = projectNote(await tx.doc(Notes), routine.project);
		if (project !== undefined) {
			thread.project = project.id;
		}
		if (routine.owner === undefined || (project !== undefined && project.owner === undefined)) {
			thread.shared = true;
		}
		(await tx.doc(Title, record.id)).title = routine.title;
		// The connectors its owner has today, once it is marked shared: a family's run is offered nobody's own connectors
		// from its first turn. Its later messages follow the owner's choices as any conversation's do.
		await connectors.select(tx, record.id, new Map(), owner);
		await offerRunTools(tx, record.id, true);
		return record.id;
	}

	/**
	 * A run's work: its message sent, which a retry after a restart finds by its request ID, and its answer waited for;
	 * then the turn recapped, and how it went. A conversation deleted meanwhile, a routine deleted before the message
	 * went, or a run someone stopped, is stopped.
	 */
	async function runRoutine(input: RunInput, runContext: Context): Promise<RunOutcome> {
		const conversation = await harness.conversation(input.conversation, runContext);
		if (conversation === undefined || (await threadOf(input.conversation)).visibility !== "visible") {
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
		const people = await peopleNow();
		const content = routineMessageText(data, sentLine(now(), undefined, timeZone), {
			page: `/c/${input.conversation}`,
			...(input.owner === undefined ? {} : { owner: nameOf(people, input.owner) }),
			...(input.by === undefined ? {} : { by: nameOf(people, input.by) }),
		});
		const language = (await routineOf(input))?.language ?? "en";
		const requestId = `${RUN_REQUEST}${input.routine}:${input.due}`;
		const entry = { kind: ROUTINE_MESSAGE, data };
		// Its payer's cap reached, the run's message stays in its conversation under a notice, and goes no further.
		const capped = await keptFromModel(conversation, input.family ? undefined : input.owner, { requestId, entry });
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
		await explainUnanswered(conversation, settled, input.title, language);
		if (settled.status === "unanswered" || settled.type !== "input") {
			return settled.status === "unanswered" && settled.reason === "aborted"
				? { state: "stopped" }
				: { state: "failed" };
		}
		// Stopped at its conversation's ceiling (`caps.ts`): the notice says so, and no recap costs more there.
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
		const asked = await questionWaiting(conversation.id);
		const question = asked === undefined ? "" : oneLine(visible(asked), PREVIEW_MAX);
		return { state: "waiting", ...(question === "" ? {} : { text: question }) };
	}

	/** How the run that message `from` started in `conversation` went, once it is answered, in `to`. */
	async function answeredAs(conversation: Conversation, from: EntryId, to: EntryId): Promise<RunOutcome> {
		const end = await turnEnd(conversation, from, to);
		if (end.failed) {
			return {
				state: "failed",
				...(end.error === undefined ? {} : { text: oneLine(visible(end.error), PREVIEW_MAX) }),
			};
		}
		const paused = await reasonOf(conversation, from, to, SCHEDULE_PAUSE_TOOL);
		const pausing = paused === undefined ? {} : { paused };
		const quiet = await reasonOf(conversation, from, to, NOTHING_TO_REPORT_TOOL);
		if (quiet !== undefined) {
			return { state: "quiet", text: quiet, ...pausing };
		}
		if (await waitsOnAnswer(conversation.id)) {
			return { ...(await waiting(conversation)), ...pausing };
		}
		return { state: "answered", ...(end.line === undefined ? {} : { text: end.line }), ...pausing };
	}

	/**
	 * What a run's conversation keeps of it once it ends, inside the commit that records how it went: it no longer offers
	 * `nothing_to_report` or `schedule_pause`, its library and connectors as they were; with nothing to report, or kept
	 * from the model by a monthly cap, the family's or a person's, so that it holds only its message, it stays out of the
	 * lists, reached from its line, unless someone wrote in it meanwhile. One stopped at its conversation's ceiling did
	 * work, and stays in them. One deleted meanwhile, erased by a start since, keeps nothing. A run that said its job is
	 * done pauses its own routine, with its reason; its clock, no longer named, stops when it wakes. Returns what the
	 * run's line says of it.
	 */
	async function settleRun(tx: Tx, input: RunInput, outcome: RunOutcome): Promise<string | undefined> {
		if ((await tx.conversation(input.conversation)) === undefined) {
			return undefined;
		}
		const routine = (await tx.doc(Routines)).routines.find((candidate) => candidate.id === input.routine);
		const thread = await tx.doc(Thread, input.conversation);
		// Others read a routine given away meanwhile: not what this run said in its owner's conversation (`giveToFamily`).
		const told = routine?.owner === input.owner || thread.shared === true;
		if (outcome.paused !== undefined && routine !== undefined && running(routine)) {
			routine.paused = true;
			if (told) {
				routine.pausedBy = { reason: outcome.paused, at: now() };
			}
			delete routine.clock;
		}
		await offerRunTools(tx, input.conversation, false);
		const capped = outcome.state === "failed" && (outcome.limit === "family" || outcome.limit === "person");
		if ((outcome.state === "quiet" || capped) && thread.quiet !== false) {
			thread.quiet = true;
		}
		return told ? outcome.text : undefined;
	}

	/** What a failed run's notification says: that it failed, or the limit that kept it from the model or stopped it. */
	function failedKey(limit: Limit | undefined): MessageKey {
		if (limit === undefined) {
			return "pushRoutineFailed";
		}
		return limit === "ceiling" ? "pushRoutineCeiling" : "pushRoutineCapped";
	}

	/**
	 * Tell whom a run concerns how it went, on their devices, each in its language. Someone's run now tells them alone; a
	 * person's routine tells them; the family's tells everyone who did not mute it, everyone when a card waits for an
	 * answer, and only who last changed it when it failed. Nothing for a run with nothing to report, or stopped, nor for
	 * one a page of theirs shows.
	 */
	async function notifyRun(input: RunInput, outcome: RunOutcome): Promise<void> {
		const { state } = outcome;
		if (state !== "answered" && state !== "waiting" && state !== "failed") {
			return;
		}
		try {
			const thread = await threadOf(input.conversation);
			const routine = await routineOf(input);
			const told = (person: string): boolean => {
				if (!readable(thread, person) || readers.reads(person, input.conversation)) {
					return false;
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
			const devices = (await harness.snapshot(Push, context))?.devices.filter((device) => told(device.person)) ?? [];
			await deliver(devices, (language) => ({
				title: input.title,
				body:
					state === "failed"
						? t(language, failedKey(outcome.limit))
						: (outcome.text ?? t(language, state === "waiting" ? "threadWaiting" : "pushAnswered")),
				urgency: state === "waiting" ? "high" : "normal",
				path: `/c/${input.conversation}`,
				tag: `c${input.conversation}`,
			}));
		} catch (error) {
			console.error(`notifying about the run in conversation ${input.conversation} failed`, error);
		}
	}

	return { conversationFor: runConversation, run: runRoutine, settle: settleRun, notify: notifyRun };
}
