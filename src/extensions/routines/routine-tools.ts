// The model's routine tools, a run's own two among them, and how the person is asked first of a routine it proposes, or
// of a change to one (`routineApprovals`): what reads the stored routines for a conversation. The routines themselves are
// in `routines.ts`, their rules in `routine-rules.ts` and the text the model reads of them in `routine-prompt.ts`, which
// reach neither the notes' nor the threads' storage, so the interface reads them.

import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
	type ConversationId,
	type DocumentReader,
	defineExtension,
	defineTool,
	type Extension,
	type JsonObject,
	LiveDoc,
	section,
	type ToolExecutionApi,
} from "@earendil-works/pi-durable";
import { arr, bool, int, lit, obj, opt, str, union } from "@earendil-works/pi-schema";
import type { Language } from "../../shared/language.ts";
import { plain } from "../../shared/stored.ts";
import { audienceOf, threadState } from "../conversations/threads.ts";
import { notesFor, projectNote, readNotes } from "../notes/notes.ts";
import { type Audience, reaches } from "../people/people.ts";
import { outcomeText, routinesPrompt, routineText, ruleText } from "./routine-prompt.ts";
import {
	nextDue,
	REPEATS,
	RoutineError,
	type Rule,
	type RuleFields,
	ruleFields,
	ruleOf,
	WEEKDAYS,
} from "./routine-rules.ts";
import {
	type CarriedOut,
	cleanPrompt,
	cleanRoutineTitle,
	currentRuns,
	NOTHING_TO_REPORT_TOOL,
	ROUTINE_MESSAGE,
	type Routine,
	type RoutineDetails,
	type RoutineProposal,
	RoutineRuns,
	type RoutinesData,
	readRoutines,
	SCHEDULE_DELETE_TOOL,
	SCHEDULE_OPEN_TOOL,
	SCHEDULE_PAUSE_TOOL,
	SCHEDULE_PROPOSE_TOOL,
	TITLE_MAX,
} from "./routines.ts";

const NOT_ALLOWED = "Nobody approved this, so nothing was scheduled or changed.";

/**
 * The rules of `schedule_propose` and `schedule_delete`, with the zone the family's times are in. A yes to a reminder
 * the model offered counts as asking: the notes' guide has it offer one for a to-do with a date, in words first, since
 * a card nobody asked for would hold the turn on a question they never had.
 */
function guide(timeZone: string): string {
	return [
		`You can schedule a task: a prompt you run at a set time with nobody watching, such as a morning summary, or a reminder when the month's statements are due. ${SCHEDULE_PROPOSE_TOOL} shows the person a card; nothing is scheduled unless they approve. Propose one only when the person asks for something to happen at a time or regularly, or says yes to a reminder you offered, say in a sentence what you propose before calling, and make one proposal at a time: the call waits for their answer, and says what was done. ${SCHEDULE_PROPOSE_TOOL} with an existing schedule's id proposes changing it, and ${SCHEDULE_DELETE_TOOL} deleting it, on a card too.`,
		`Times are the family's local time (${timeZone}), at most once a day. A repeating task can run between two days, both included: give "from" when it starts later than tomorrow and "until" when it has an end, rather than telling the prompt to stay quiet before or after. Write the prompt as instructions to yourself for a run you do alone, which starts a new conversation each time: what to look at, with the addresses to read, what to say, in which language, when there is nothing worth saying, and when its job is done. What should carry over between runs goes in a note.`,
	].join("\n\n");
}

/** The rules a run follows, which only its conversation's prompt holds while it goes on. */
const RUN_GUIDE = [
	"This conversation is a run of a scheduled task: its first message comes from the schedule, not from a person typing now, and nobody is watching as you answer. They are notified when you finish, with your answer's first line, and read the rest later: put what matters first.",
	`When there is nothing worth telling, as the task's prompt says, call ${NOTHING_TO_REPORT_TOOL} with the reason instead of answering: nobody is notified, and the run stays out of their list of conversations. A question or a card you show waits until someone answers it.`,
	`When the task's job is done, such as what it watched for having happened, call ${SCHEDULE_PAUSE_TOOL} with the reason, then answer as usual: its schedule pauses once this run ends, and the person resumes it if they want.`,
].join("\n\n");

/** The routine `id` of `data` as a conversation with `audience` reaches it; throws what the model can do instead. */
function reachedRoutine(data: Readonly<RoutinesData>, id: number, audience: Audience): Routine {
	const routine = data.routines.find((candidate) => candidate.id === id);
	if (routine === undefined || !reaches(audience, routine.owner)) {
		throw new RoutineError(`There is no schedule #${id}: your index lists those you can change.`);
	}
	if (routine.archived === true) {
		throw new RoutineError(`#${id} is archived: only the Scheduled page brings it back.`);
	}
	return routine;
}

/** The notes, as they are stored. */
type NotesData = Awaited<ReturnType<typeof readNotes>>;

/** A routine's project as a card shows it, among `notes`. */
function projectOf(notes: NotesData, id: number | undefined, audience: Audience): RoutineProposal["project"] {
	const note = projectNote(notesFor(notes, audience), id);
	return note === undefined ? undefined : { id: note.id, title: note.title, family: note.owner === undefined };
}

/** What `schedule_propose` is called with, as its parameters below describe it. */
type ProposeArgs = RuleFields & { schedule?: number; title?: string; prompt?: string; family?: boolean };

/** What a proposal is made from: the stored routines and notes, the conversation that asks, and the time. */
type Asked = {
	routines: Readonly<RoutinesData>;
	notes: NotesData;
	audience: Audience;
	/** The conversation's project, and whether it is shared. */
	project: number | undefined;
	shared: boolean;
	now: number;
	timeZone: string;
};

/** The rule `args` gives, over the fields of `base`. */
function ruleFrom(args: ProposeArgs, base: RuleFields): Rule {
	const { repeat, time, date, days, day, from, until } = args;
	const given = Object.entries({ repeat, time, date, days, day, from, until }).filter(
		([, value]) => value !== undefined,
	);
	return ruleOf({ ...base, ...Object.fromEntries(given) });
}

/** A new routine as `args` say, checked. */
function newProposal(args: ProposeArgs, asked: Asked): RoutineProposal {
	const { notes, audience, now, timeZone } = asked;
	const title = cleanRoutineTitle(args.title ?? "");
	if (title === "") {
		throw new RoutineError("A schedule needs a name.");
	}
	if (args.repeat === undefined || args.time === undefined) {
		throw new RoutineError("A new schedule needs how it repeats and its time.");
	}
	const made = { title, prompt: cleanPrompt(args.prompt ?? ""), rule: ruleFrom(args, {}) };
	const next = nextDue(made.rule, now, timeZone);
	if (next === undefined) {
		throw new RoutineError(`That time has passed: ${ruleText(made.rule)}.`);
	}
	const project = projectOf(notes, asked.project, audience);
	return {
		...made,
		family: project === undefined ? (args.family ?? asked.shared) : project.family,
		next,
		...(project === undefined ? {} : { project }),
	};
}

/** A change to routine `id` as `args` say, checked against it as it stands. */
function changeProposal(id: number, args: ProposeArgs, asked: Asked): RoutineProposal {
	const { routines, notes, audience, now, timeZone } = asked;
	const routine = reachedRoutine(routines, id, audience);
	const after = {
		title: args.title === undefined ? routine.title : cleanRoutineTitle(args.title),
		prompt: args.prompt === undefined ? routine.prompt : cleanPrompt(args.prompt),
		rule: ruleFrom(args, ruleFields(routine.rule)),
	};
	if (after.title === "") {
		throw new RoutineError("A schedule keeps a name: give a new one, or leave it out.");
	}
	const before = { title: routine.title, prompt: routine.prompt, rule: plain(routine.rule) };
	if (JSON.stringify(after) === JSON.stringify(before)) {
		throw new RoutineError(`That changes nothing in #${id}.`);
	}
	const next = nextDue(after.rule, now, timeZone);
	if (next === undefined && routine.paused !== true) {
		throw new RoutineError(`That time has passed: ${ruleText(after.rule)}.`);
	}
	const project = projectOf(notes, routine.project, audience);
	return {
		action: "update",
		id,
		version: routine.changedAt,
		before,
		...after,
		family: routine.owner === undefined,
		...(next === undefined ? {} : { next }),
		...(project === undefined ? {} : { project }),
	};
}

/** Deleting routine `id`, as it stands. */
function deleteProposal(id: number, { routines, notes, audience }: Asked): RoutineProposal {
	const routine = reachedRoutine(routines, id, audience);
	const project = projectOf(notes, routine.project, audience);
	return {
		action: "delete",
		id: routine.id,
		version: routine.changedAt,
		title: routine.title,
		prompt: routine.prompt,
		rule: plain(routine.rule),
		family: routine.owner === undefined,
		...(project === undefined ? {} : { project }),
	};
}

/** What each tool that asks proposes, checked. */
const PROPOSE: Readonly<Record<string, (args: unknown, asked: Asked) => RoutineProposal>> = {
	[SCHEDULE_PROPOSE_TOOL]: (args, asked) => {
		const given = args as ProposeArgs;
		return given.schedule === undefined ? newProposal(given, asked) : changeProposal(given.schedule, given, asked);
	},
	[SCHEDULE_DELETE_TOOL]: (args, asked) => deleteProposal((args as { schedule: number }).schedule, asked),
};

/**
 * What the person picks on a new routine's card: whose it is, the entry of MODELS its runs answer with, `null` to
 * follow `default` and the conversation's when the card offered none, and the language of the page it was shown on.
 */
export type RoutineChoice = { family?: boolean; entry?: string | null; language?: Language };

/** What a call carries out once approved: what its card showed, with what the person picked on it. */
type ApprovedRoutine = { proposal: RoutineProposal; choice: RoutineChoice };

/** What a card is shown for: its proposal, and the conversation's own entry when MODELS no longer has it. */
type AskedRoutine = { proposal: RoutineProposal; missing?: string };

/** What the page posted of a card, read with care: whatever is no choice is left out. */
function choiceOf(value: JsonValue | undefined): RoutineChoice {
	const { family, entry, language } = (value ?? {}) as { [field in keyof RoutineChoice]?: unknown };
	return {
		...(typeof family === "boolean" ? { family } : {}),
		...(typeof entry === "string" || entry === null ? { entry } : {}),
		...(language === "en" || language === "fr" ? { language } : {}),
	};
}

/**
 * How the tools that propose ask the person first, by their names, for the app to hold their calls by: always, and for
 * one call at a time. The card shows the routine as it would be, whole, and beside it as it stands. `read` gives what
 * is stored, once a call asks; `entries` checks a name among those of MODELS, throwing for one that is none, and says
 * a conversation's own that MODELS no longer has, which its card offers all the same.
 */
export function routineApprovals({
	read,
	timeZone,
	entries,
}: {
	read: () => DocumentReader;
	timeZone: string;
	entries: () => { check: (name: string) => void; missingIn: (id: ConversationId) => Promise<string | undefined> };
}) {
	const rule = (propose: (args: unknown, asked: Asked) => RoutineProposal) => ({
		atLeast: "ask" as const,
		/** Checks the proposal, an error for a wrong one, and reads the routine it changes. It writes nothing. */
		prepare: async (args: unknown, call: { conversation: ConversationId; now: number }, context: Context) => {
			const [thread, routines, notes, missing] = await Promise.all([
				threadState(read(), call.conversation, context),
				readRoutines(read(), context),
				readNotes(read(), context),
				entries().missingIn(call.conversation),
			]);
			const { project, shared } = thread;
			const asked = { routines, notes, audience: audienceOf(thread), project, shared: shared === true };
			const proposal = propose(args, { ...asked, now: call.now, timeZone });
			const runs: AskedRoutine = { proposal, ...(missing === undefined ? {} : { missing }) };
			return { shown: { routine: proposal } satisfies RoutineDetails as JsonObject, runs: runs as JsonValue };
		},
		/** The proposal with what was picked on its card; it throws for an entry that is none. */
		choose: (runs: JsonValue, choice: JsonValue | undefined) => {
			const { proposal, missing } = runs as AskedRoutine;
			const picked = choiceOf(choice);
			if (typeof picked.entry === "string" && picked.entry !== missing) {
				entries().check(picked.entry);
			}
			return { runs: { proposal, choice: picked } satisfies ApprovedRoutine as JsonValue };
		},
	});
	return Object.fromEntries(Object.entries(PROPOSE).map(([tool, propose]) => [tool, rule(propose)]));
}

/**
 * Refuse a run's tool outside a run. The app offers it there alone, but another tool search than its own, such as Pi
 * Durable's, finds it in any conversation, where `nothing_to_report` would end a turn with no answer. The run is told
 * by the message it answers, never by its line in the routine's list: the list keeps the latest runs by their time,
 * and after a change of the clock may not hold one still under way.
 */
async function requireRun(api: Pick<ToolExecutionApi, "conversationId" | "commit">, context: Context): Promise<void> {
	const inRun = await api.commit(async (tx) => {
		const { run } = await tx.doc(LiveDoc, api.conversationId);
		for (const id of run?.inputs ?? []) {
			const entry = (await tx.submission(id))?.entry;
			if (entry !== undefined && (await tx.entry(entry))?.kind === ROUTINE_MESSAGE) {
				return true;
			}
		}
		return false;
	}, context);
	if (!inRun) {
		throw new RoutineError("Only a scheduled run can use this, until it ends. Answer the person instead.");
	}
}

/**
 * The two tools of a run, offered in its conversation from its first message until it ends (`settleRun` in
 * `routine-runs.ts`). Neither does anything by itself: the app reads their calls once the run's answer is in, and
 * acts on the run's own routine only.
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

const pauseRoutine = defineTool({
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

type RoutinesOptions = {
	timeZone: string;
	/** The Harness clock. */
	now(): number;
	/** Whether a conversation, a run's, waits on the person's answer to a card. */
	waitsOnAnswer(conversation: ConversationId): Promise<boolean>;
	/** The tasks of the clocks and the runs (`routine-clock.ts`). */
	tasks: Extension["tasks"];
	/**
	 * Who said yes to the call that `api` is, and what it then does: what the tool's rule of `routineApprovals` made of
	 * their choice (`choose`). `undefined` when nobody did, whatever the reason: the call then changes nothing.
	 */
	allowed: (
		api: Pick<ToolExecutionApi, "memo">,
		context: Context,
	) => Promise<{ by: string; runs: JsonValue } | undefined>;
	/** Makes the change `proposal` says, as `person` approved it on the card of call `call` (`routine-changes.ts`). */
	carryOut: (
		proposal: RoutineProposal,
		choice: RoutineChoice,
		card: { conversation: ConversationId; call: string; person: string },
	) => Promise<CarriedOut>;
};

/**
 * `schedule_open`, `schedule_propose`, `schedule_delete`, their rules and the index of routines, which every
 * conversation has; and a run's own tools and rules, which its conversation alone is offered (`RUN_TOOLS`).
 */
export function routinesExtension(options: RoutinesOptions): Extension {
	const { timeZone, now, waitsOnAnswer, tasks, allowed, carryOut } = options;
	/** What a call that was approved does: the change its card showed, and what became of it. */
	const approved = async (api: ToolExecutionApi, context: Context) => {
		const yes = await allowed(api, context);
		if (yes === undefined) {
			return { output: [{ type: "text" as const, text: NOT_ALLOWED }], isError: true };
		}
		const { proposal, choice } = yes.runs as ApprovedRoutine;
		const card = { conversation: api.conversationId, call: api.callId, person: yes.by };
		const decided = await carryOut(proposal, choice, card);
		const text = outcomeText(proposal, decided, now(), timeZone);
		return { output: [{ type: "text" as const, text }], details: { decided } };
	};
	const proposeRoutine = defineTool({
		name: SCHEDULE_PROPOSE_TOOL,
		description: [
			"Schedules a task: a prompt you run at a set time, at most once a day, each run in a new conversation with",
			"nobody watching. With `schedule`, an existing one's id, it changes that one instead: only the fields you",
			"give change, and an empty from or until removes it. A card shows it to the person, who approves it or not;",
			"nothing changes unless they do. The call waits for their answer, and says what was done.",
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
		// Made again after a crash, it finds the routine this call made, or the change it made (`carryOut`).
		replay: "safe",
		execute: (_args, api, context) => approved(api, context),
	});
	const openRoutine = defineTool({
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
			const audience = audienceOf(await threadState(api, api.conversationId, context));
			const routine = reachedRoutine(await readRoutines(api, context), args.schedule, audience);
			const runs = (await api.snapshot(RoutineRuns, String(routine.id), context))?.runs ?? [];
			const project = projectOf(await readNotes(api, context), routine.project, audience)?.title;
			const text = routineText(routine, await currentRuns(runs, waitsOnAnswer), project, now(), timeZone);
			return { output: [{ type: "text" as const, text }] };
		},
	});
	const deleteRoutine = defineTool({
		name: SCHEDULE_DELETE_TOOL,
		description: [
			"Deletes a scheduled task, by its id in your index: a card shows it to the person, and it is deleted",
			"only if they approve; the conversations of its runs stay. The call waits for their answer, and says what was done.",
		].join(" "),
		parameters: obj(
			{
				schedule: int({ description: "The id of the schedule to delete, from your index." }),
			},
			{ open: true },
		),
		callers: ["model"],
		replay: "safe",
		execute: (_args, api, context) => approved(api, context),
	});
	return defineExtension({
		name: "routines",
		sections: [
			section("schedules", () => guide(timeZone)),
			section("schedules-index", async (input, context) => {
				const thread = await threadState(input.read, input.conversationId, context);
				return routinesPrompt(await readRoutines(input.read, context), audienceOf(thread));
			}),
			// Of a routine's conversation only: another tool search than the app's may load a run's tools anywhere.
			section("scheduled-run", async (input, context) => {
				const offered = input.agent.tools.some((tool) => tool.name === NOTHING_TO_REPORT_TOOL);
				const thread = offered ? await threadState(input.read, input.conversationId, context) : undefined;
				return thread?.routine === undefined ? undefined : RUN_GUIDE;
			}),
		],
		tools: [openRoutine, proposeRoutine, deleteRoutine, nothingToReport, pauseRoutine],
		tasks,
	});
}
