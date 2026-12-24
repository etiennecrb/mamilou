// The model's schedule tools, a run's own two among them: what reads and writes the stored schedules for a
// conversation. The schedules themselves are in `schedules.ts`, their rules in `schedule-rules.ts` and the text the
// model reads of them in `schedule-prompt.ts`, which reach neither the notes' nor the threads' storage, so the
// interface reads them.

import type { Context } from "@earendil-works/chord/context";
import {
	type ConversationId,
	defineExtension,
	defineTool,
	type Extension,
	LiveDoc,
	section,
	type ToolExecutionApi,
	type Tx,
} from "@earendil-works/pi-durable";
import { arr, bool, int, lit, obj, opt, str, union } from "@earendil-works/pi-schema";
import { cardResult, waitOnCard } from "./ask.ts";
import { Notes, notesFor, projectNote } from "./notes.ts";
import { type Audience, reaches } from "./people.ts";
import { ruleText, schedulesPrompt, scheduleText } from "./schedule-prompt.ts";
import {
	nextDue,
	REPEATS,
	type Rule,
	type RuleFields,
	ruleFields,
	ruleOf,
	ScheduleError,
	WEEKDAYS,
} from "./schedule-rules.ts";
import {
	cleanPrompt,
	cleanScheduleTitle,
	currentRuns,
	NOTHING_TO_REPORT_TOOL,
	readSchedules,
	SCHEDULE_DELETE_TOOL,
	SCHEDULE_OPEN_TOOL,
	SCHEDULE_PAUSE_TOOL,
	SCHEDULE_PROPOSE_TOOL,
	SCHEDULED,
	type Schedule,
	type ScheduleDetails,
	type ScheduleProposal,
	ScheduleRuns,
	Schedules,
	TITLE_MAX,
} from "./schedules.ts";
import { plain } from "./stored.ts";
import { audienceOf, Thread, threadState } from "./threads.ts";

const PROPOSED =
	"The person sees your proposal in a card. Nothing changes unless they approve; their decision comes as their next message.";

/**
 * The rules of `schedule_propose` and `schedule_delete`, with the zone the family's times are in. A yes to a reminder
 * the model offered counts as asking: the notes' guide has it offer one for a to-do with a date, in words first, since
 * a card nobody asked for would end the turn on a question they never had.
 */
function guide(timeZone: string): string {
	return [
		`You can schedule a task: a prompt you run at a set time with nobody watching, such as a morning summary, or a reminder when the month's statements are due. ${SCHEDULE_PROPOSE_TOOL} shows the person a card; nothing is scheduled unless they approve. Propose one only when the person asks for something to happen at a time or regularly, or says yes to a reminder you offered, say in a sentence what you propose before calling, and make one proposal per turn: it ends your turn. ${SCHEDULE_PROPOSE_TOOL} with an existing schedule's id proposes changing it, and ${SCHEDULE_DELETE_TOOL} deleting it, on a card too.`,
		`Times are the family's local time (${timeZone}), at most once a day. A repeating task can run between two days, both included: give "from" when it starts later than tomorrow and "until" when it has an end, rather than telling the prompt to stay quiet before or after. Write the prompt as instructions to yourself for a run you do alone, which starts a new conversation each time: what to look at, with the addresses to read, what to say, in which language, when there is nothing worth saying, and when its job is done. What should carry over between runs goes in a note.`,
	].join("\n\n");
}

/** The rules a run follows, which only its conversation's prompt holds while it goes on. */
const RUN_GUIDE = [
	"This conversation is a run of a scheduled task: its first message comes from the schedule, not from a person typing now, and nobody is watching as you answer. They are notified when you finish, with your answer's first line, and read the rest later: put what matters first.",
	`When there is nothing worth telling, as the task's prompt says, call ${NOTHING_TO_REPORT_TOOL} with the reason instead of answering: nobody is notified, and the run stays out of their list of conversations. A question or a card you show waits until someone answers it.`,
	`When the task's job is done, such as what it watched for having happened, call ${SCHEDULE_PAUSE_TOOL} with the reason, then answer as usual: its schedule pauses once this run ends, and the person resumes it if they want.`,
].join("\n\n");

/**
 * The schedule `id` as a conversation with `audience` reaches it, inside a commit; throws what the model can do
 * instead.
 */
async function reachedSchedule(tx: Tx, id: number, audience: Audience): Promise<Schedule> {
	const schedule = (await tx.doc(Schedules)).routines.find((candidate) => candidate.id === id);
	if (schedule === undefined || !reaches(audience, schedule.owner)) {
		throw new ScheduleError(`There is no schedule #${id}: your index lists those you can change.`);
	}
	if (schedule.archived === true) {
		throw new ScheduleError(`#${id} is archived: only the Scheduled page brings it back.`);
	}
	return schedule;
}

/**
 * Show the card for call `api.callId`, the conversation waiting on it as on a question, and end the turn: `build` makes
 * the proposal inside the commit that records the card, from the conversation's thread and its project.
 */
async function showScheduleCard(
	api: Pick<ToolExecutionApi, "conversationId" | "callId" | "commit">,
	build: (
		tx: Tx,
		audience: Audience,
		project: ScheduleProposal["project"],
		shared: boolean,
	) => Promise<ScheduleProposal> | ScheduleProposal,
	context: Context,
) {
	const proposal = await api.commit(async (tx) => {
		const thread = await tx.doc(Thread, api.conversationId);
		const audience = audienceOf(thread);
		const made = await build(tx, audience, await projectOf(tx, thread.project, audience), thread.shared === true);
		await waitOnCard(tx, api);
		return made;
	}, context);
	return cardResult(PROPOSED, { routine: proposal } satisfies ScheduleDetails);
}

/** A schedule's project as a card shows it, from the notes inside a commit. */
async function projectOf(tx: Tx, id: number | undefined, audience: Audience): Promise<ScheduleProposal["project"]> {
	const note = projectNote(notesFor(await tx.doc(Notes), audience), id);
	return note === undefined ? undefined : { id: note.id, title: note.title, family: note.owner === undefined };
}

/**
 * Refuse a run's tool outside a run. The app offers it there alone, but another tool search than its own, such as Pi
 * Durable's, finds it in any conversation, where `nothing_to_report` would end a turn with no answer. The run is told
 * by the message it answers, never by its line in the schedule's list: the list keeps the latest runs by their time,
 * and after a change of the clock may not hold one still under way.
 */
async function requireRun(api: Pick<ToolExecutionApi, "conversationId" | "commit">, context: Context): Promise<void> {
	const inRun = await api.commit(async (tx) => {
		const { run } = await tx.doc(LiveDoc, api.conversationId);
		for (const id of run?.inputs ?? []) {
			const entry = (await tx.submission(id))?.entry;
			if (entry !== undefined && (await tx.entry(entry))?.kind === SCHEDULED) {
				return true;
			}
		}
		return false;
	}, context);
	if (!inRun) {
		throw new ScheduleError("Only a scheduled run can use this, until it ends. Answer the person instead.");
	}
}

/**
 * The two tools of a run, offered in its conversation from its first message until it ends (`settleRun` in
 * `scheduled-runs.ts`). Neither does anything by itself: the app reads their calls once the run's answer is in, and
 * acts on the run's own schedule only.
 */
const nothingToReport = defineTool({
	name: NOTHING_TO_REPORT_TOOL,
	deferred: true,
	description: [
		"Ends this scheduled run without notifying anyone, when there is nothing worth telling. Give the reason in a few",
		"words: the run's line on the Scheduled page shows it.",
	].join(" "),
	parameters: obj(
		{
			reason: str({ description: "Why there is nothing to tell, in a few words, in the family's language." }),
		},
		{ open: true },
	),
	callers: ["model"],
	replay: "safe",
	execute: async (_args, api, context) => {
		await requireRun(api, context);
		return {
			output: [{ type: "text" as const, text: "Nobody is notified." }],
			control: { terminate: true },
		};
	},
});

const pauseSchedule = defineTool({
	name: SCHEDULE_PAUSE_TOOL,
	deferred: true,
	description: [
		"Pauses this run's own schedule once the run ends, when its job is done, such as what it watched for having",
		"happened. Give the reason in a few words: the Scheduled page shows it. Then answer as usual.",
	].join(" "),
	parameters: obj(
		{
			reason: str({ description: "Why its job is done, in a few words, in the family's language." }),
		},
		{ open: true },
	),
	callers: ["model"],
	replay: "safe",
	execute: async (_args, api, context) => {
		await requireRun(api, context);
		return {
			output: [{ type: "text" as const, text: "The schedule pauses once this run ends. Now answer as usual." }],
		};
	},
});

type SchedulesOptions = {
	timeZone: string;
	/** The Harness clock. */
	now(): number;
	/** Whether a conversation, a run's, waits on the person's answer to a card. */
	waitsOnAnswer(conversation: ConversationId): Promise<boolean>;
	/** The tasks of the clocks and the runs (`clocks.ts`). */
	tasks: Extension["tasks"];
};

/**
 * `schedule_open`, `schedule_propose`, `schedule_delete`, their rules and the index of schedules, which every
 * conversation has; and a run's own tools and rules, which its conversation alone is offered (`RUN_TOOLS`).
 */
export function schedulesExtension({ timeZone, now, waitsOnAnswer, tasks }: SchedulesOptions): Extension {
	const proposeSchedule = defineTool({
		name: SCHEDULE_PROPOSE_TOOL,
		description: [
			"Proposes a scheduled task: a prompt you run at a set time, at most once a day, each run in a new conversation with",
			"nobody watching. With `schedule`, an existing one's id, it proposes changing that one instead: only the fields you",
			"give change, and an empty from or until removes it. A card shows it to the person, who approves it or not;",
			"nothing changes unless they do. This ends your turn: their decision comes as their next message.",
		].join(" "),
		parameters: obj(
			{
				schedule: opt(int({ description: "The id of the schedule to change, from your index." })),
				title: opt(str({ description: `A short name for the list of schedules, at most ${TITLE_MAX} characters.` })),
				prompt: opt(
					str({
						description:
							"What to do at each run, as instructions to yourself, complete: nothing else of this conversation reaches it.",
					}),
				),
				repeat: opt(
					union(
						REPEATS.map((repeat) => lit(repeat)),
						{ description: "once, daily, weekly (on some days of the week) or monthly (on a day of the month)." },
					),
				),
				time: opt(str({ description: "The family's local time, HH:MM." })),
				date: opt(str({ description: "For once: the day, YYYY-MM-DD." })),
				days: opt(
					arr(union(WEEKDAYS.map((day) => lit(day))), {
						description: "For weekly: the days of the week.",
						minItems: 1,
						maxItems: 7,
					}),
				),
				day: opt(
					union([int({ minimum: 1, maximum: 28 }), lit("last")], {
						description: 'For monthly: the day of the month, 1 to 28, or "last".',
					}),
				),
				from: opt(str({ description: "For a repeating task that starts later: its first day, YYYY-MM-DD." })),
				until: opt(str({ description: "For a repeating task with an end: its last day, included, YYYY-MM-DD." })),
				family: opt(
					bool({
						description:
							"For a new one: whether it is the family's, which they all see and are notified of, rather than the person's own. By default it follows the conversation: the family's when it is shared. A project's conversation follows its project.",
					}),
				),
			},
			{ open: true },
		),
		// Only the model's calls reach the transcript, where the card is: a script's call would ask nobody.
		callers: ["model"],
		// It only shows what the call holds, and the schedule it changes as it then stands: running it again shows the
		// same card, or that schedule as it stands then.
		replay: "safe",
		execute: async (args, api, context) => {
			const rule = (base: RuleFields): Rule =>
				ruleOf({
					...base,
					...Object.fromEntries(
						Object.entries({
							repeat: args.repeat,
							time: args.time,
							date: args.date,
							days: args.days,
							day: args.day,
							from: args.from,
							until: args.until,
						}).filter(([, value]) => value !== undefined),
					),
				});
			if (args.schedule === undefined) {
				const title = cleanScheduleTitle(args.title ?? "");
				if (title === "") {
					throw new ScheduleError("A schedule needs a name.");
				}
				if (args.repeat === undefined || args.time === undefined) {
					throw new ScheduleError("A new schedule needs how it repeats and its time.");
				}
				const made = { title, prompt: cleanPrompt(args.prompt ?? ""), rule: rule({}) };
				const next = nextDue(made.rule, now(), timeZone);
				if (next === undefined) {
					throw new ScheduleError(`That time has passed: ${ruleText(made.rule)}.`);
				}
				return showScheduleCard(
					api,
					(_tx, _audience, project, shared) => ({
						...made,
						family: project === undefined ? (args.family ?? shared) : project.family,
						next,
						...(project === undefined ? {} : { project }),
					}),
					context,
				);
			}
			const id = args.schedule;
			return showScheduleCard(
				api,
				async (tx, audience) => {
					const schedule = await reachedSchedule(tx, id, audience);
					const after = {
						title: args.title === undefined ? schedule.title : cleanScheduleTitle(args.title),
						prompt: args.prompt === undefined ? schedule.prompt : cleanPrompt(args.prompt),
						rule: rule(ruleFields(schedule.rule)),
					};
					if (after.title === "") {
						throw new ScheduleError("A schedule keeps a name: give a new one, or leave it out.");
					}
					// Copied: the draft is gone once the commit is in.
					const before = { title: schedule.title, prompt: schedule.prompt, rule: plain(schedule.rule) };
					if (JSON.stringify(after) === JSON.stringify(before)) {
						throw new ScheduleError(`That changes nothing in #${id}.`);
					}
					const next = nextDue(after.rule, now(), timeZone);
					if (next === undefined && schedule.paused !== true) {
						throw new ScheduleError(`That time has passed: ${ruleText(after.rule)}.`);
					}
					const project = await projectOf(tx, schedule.project, audience);
					return {
						action: "update",
						id,
						version: schedule.changedAt,
						before,
						...after,
						family: schedule.owner === undefined,
						...(next === undefined ? {} : { next }),
						...(project === undefined ? {} : { project }),
					};
				},
				context,
			);
		},
	});
	const openSchedule = defineTool({
		name: SCHEDULE_OPEN_TOOL,
		description: [
			"Reads one of the scheduled tasks your index lists, whole: when it runs, whether it is paused, its latest runs and",
			"its prompt. Read it before proposing a change to its prompt, which replaces the prompt whole.",
		].join(" "),
		parameters: obj(
			{
				schedule: int({ description: "The id of the schedule, from your index." }),
			},
			{ open: true },
		),
		// Reading changes nothing, so a crashed call can run again.
		replay: "safe",
		execute: async (args, api, context) => {
			const { schedule, runs, project } = await api.commit(async (tx) => {
				const audience = audienceOf(await tx.doc(Thread, api.conversationId));
				const schedule = await reachedSchedule(tx, args.schedule, audience);
				const { runs } = await tx.doc(ScheduleRuns, String(schedule.id), null);
				const project = await projectOf(tx, schedule.project, audience);
				return { schedule: plain(schedule), runs: plain(runs), project: project?.title };
			}, context);
			const text = scheduleText(schedule, await currentRuns(runs, waitsOnAnswer), project, now(), timeZone);
			return { output: [{ type: "text" as const, text }] };
		},
	});
	const deleteSchedule = defineTool({
		name: SCHEDULE_DELETE_TOOL,
		description: [
			"Proposes deleting a scheduled task, by its id in your index: a card shows it to the person, and it is deleted",
			"only if they approve; the conversations of its runs stay. This ends your turn: their decision comes as their next",
			"message.",
		].join(" "),
		parameters: obj(
			{
				schedule: int({ description: "The id of the schedule to delete, from your index." }),
			},
			{ open: true },
		),
		callers: ["model"],
		replay: "safe",
		execute: async (args, api, context) =>
			showScheduleCard(
				api,
				async (tx, audience) => {
					const schedule = await reachedSchedule(tx, args.schedule, audience);
					const project = await projectOf(tx, schedule.project, audience);
					return {
						action: "delete",
						id: schedule.id,
						version: schedule.changedAt,
						title: schedule.title,
						prompt: schedule.prompt,
						rule: plain(schedule.rule),
						family: schedule.owner === undefined,
						...(project === undefined ? {} : { project }),
					};
				},
				context,
			),
	});
	return defineExtension({
		name: "routines",
		sections: [
			section("schedules", () => guide(timeZone)),
			section("schedules-index", async (input, context) => {
				const thread = await threadState(input.read, input.conversationId, context);
				return schedulesPrompt(await readSchedules(input.read, context), audienceOf(thread));
			}),
			// Of a schedule's conversation only: another tool search than the app's may load a run's tools anywhere.
			section("scheduled-run", async (input, context) => {
				const offered = input.agent.tools.some((tool) => tool.name === NOTHING_TO_REPORT_TOOL);
				const thread = offered ? await threadState(input.read, input.conversationId, context) : undefined;
				return thread?.routine === undefined ? undefined : RUN_GUIDE;
			}),
		],
		tools: [openSchedule, proposeSchedule, deleteSchedule, nothingToReport, pauseSchedule],
		tasks,
	});
}
