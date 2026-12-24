// Scheduled tasks: prompts that run at a set time with nobody watching, a person's or, without `owner`, the family's,
// as a note is. The model only proposes one, or a change to one (`schedule_propose`), or deleting one
// (`schedule_delete`): a card shows the person the whole prompt, the rule in words and the first run, and their
// approval makes the app write it (`decideSchedule` in `scheduling.ts`), as for the calendar. The model sees the
// schedules its conversation's readers reach in its prompt, by id. Each schedule's clock is a Pi Durable task that
// sleeps until it is due (`clocks.ts`); each run is a new conversation, whose first message is a `routines.message`
// entry, and which alone offers `nothing_to_report` and `schedule_pause`, which pauses its own schedule once its job is
// done.

import type { Context } from "@earendil-works/chord/context";
import {
	AgentDoc,
	type AgentState,
	type ConversationId,
	defineDoc,
	defineDocFamily,
	type Harness,
	type Tx,
} from "@earendil-works/pi-durable";
import type { Language } from "../i18n.ts";
import { isRule, nextDue, type Rule, ScheduleError } from "./schedule-rules.ts";
import { changed, type Erasable, markErased, plain, wholeOnErasure } from "./stored.ts";
import { upTo, visible, visibleLine } from "./text.ts";
import type { Limit } from "./usage-limits.ts";

export const SCHEDULE_PROPOSE_TOOL = "schedule_propose";
export const SCHEDULE_DELETE_TOOL = "schedule_delete";
export const SCHEDULE_OPEN_TOOL = "schedule_open";
export const NOTHING_TO_REPORT_TOOL = "nothing_to_report";
export const SCHEDULE_PAUSE_TOOL = "schedule_pause";

/** The tools whose calls show as a card the person approves or not. */
export const SCHEDULE_PROPOSAL_TOOLS: ReadonlySet<string> = new Set([SCHEDULE_PROPOSE_TOOL, SCHEDULE_DELETE_TOOL]);

/** A run's first message: what its schedule asks, sent by no one. */
export const SCHEDULED = "routines.message";
/** A message that decides on a proposed schedule: approved or not, and the schedule it made. */
export const SCHEDULING = "routines.decision";
/**
 * How the request ID of a run's first message starts: a retry of the run finds the message by it, and a restart tells
 * it from a person's, which it watches for its writer.
 */
export const RUN_REQUEST = "routine-run:";

/**
 * The tools a run's conversation alone is offered, until the run ends. They are deferred, so no request holds them but
 * where the conversation's filter names them (`modelTools.add` in `pi.agent`), as it names the tools a search loaded.
 */
export const RUN_TOOLS: readonly string[] = [NOTHING_TO_REPORT_TOOL, SCHEDULE_PAUSE_TOOL];

/** Whether the conversation whose agent is `stored` is offered a run's tools: its run has not ended. */
export function offersRunTools(stored: AgentState | undefined): boolean {
	const filter = stored?.modelTools;
	return !Array.isArray(filter) && RUN_TOOLS.some((name) => filter?.add?.includes(name) === true);
}

/**
 * Offer conversation `id` a run's tools, or withdraw them, inside a commit. The other tools its filter names stay:
 * those a search loaded, and those its person turned off.
 */
export async function offerRunTools(tx: Tx, id: ConversationId, on: boolean): Promise<void> {
	const stored = await tx.doc(AgentDoc, id);
	const filter = stored.modelTools;
	// The app never stores a list of its own.
	if (Array.isArray(filter)) {
		return;
	}
	const others = (filter?.add ?? []).filter((name) => !RUN_TOOLS.includes(name));
	const add = on ? [...others, ...RUN_TOOLS] : others;
	const remove = [...(filter?.remove ?? [])];
	if (add.length === 0 && remove.length === 0) {
		delete stored.modelTools;
	} else {
		stored.modelTools = { ...(remove.length === 0 ? {} : { remove }), ...(add.length === 0 ? {} : { add }) };
	}
}

export const TITLE_MAX = 80;
export const PROMPT_MAX = 4000;
/** How many runs a schedule keeps, latest first: the page shows the first few. */
const RUNS_KEPT = 20;
/** A run due longer ago than this when its clock wakes, the app down meanwhile, is skipped and says so. */
export const LATE_MS = 6 * 60 * 60 * 1000;

/**
 * A scheduled prompt: its name and what it asks, when, whose it is (the family's without `owner`), the project its
 * runs go in, and who set it up and last changed it. `clock` is the task that runs it now: a clock that finds another
 * here stops. The family's say who among them turned its notifications off for themselves (`muted`). A paused one runs
 * no more until someone resumes it; one its own run paused says why (`pausedBy`). An archived one runs no more either,
 * and leaves the page's lists and the model's index, until someone brings it back as it was.
 */
export type Schedule = {
	id: number;
	title: string;
	prompt: string;
	rule: Rule;
	owner?: string;
	project?: number;
	paused?: boolean;
	pausedBy?: { reason: string; at: number };
	archived?: boolean;
	muted?: string[];
	setBy: string;
	setAt: number;
	changedBy: string;
	changedAt: number;
	clock?: number;
	/** The conversation it was proposed in, and the card's call: a decision posted again finds it. */
	from?: ConversationId;
	call?: string;
	/** The language of the page it was set up or last changed on: a run's notices are in it. */
	language?: Language;
	/**
	 * The entry of MODELS its runs answer with, by name (`model-choice.ts`): none follows `default`, as does a name
	 * MODELS no longer has, while it lacks it.
	 */
	entry?: string;
};

export type SchedulesData = {
	next: number;
	routines: Schedule[];
} & Erasable;

/** Every schedule: a few, changed when someone sets one up or changes it, and when a clock is armed. */
export const Schedules = defineDoc<SchedulesData>({
	kind: "routines.definitions",
	version: 1,
	scope: "session",
	initial: () => ({ next: 1, routines: [] }),
	checkpointWhen: wholeOnErasure(50),
});

/** Every schedule as it is now, outside any commit. */
export async function readSchedules(read: Pick<Harness, "snapshot">, context: Context): Promise<SchedulesData> {
	return (await read.snapshot(Schedules, context)) ?? Schedules.definition.initial();
}

/**
 * How a run went: under way; answered; waiting on the person's answer to a card; ended with nothing to report; failed;
 * stopped by someone; or skipped, too late.
 */
export type RunState = "running" | "answered" | "waiting" | "quiet" | "failed" | "stopped" | "skipped";

/**
 * One run of a schedule: when it was due, when it began (or was skipped), who asked for it when someone ran it now,
 * its conversation, and how it went, with a line: the answer's first, the question it waits on, the reason it had
 * nothing to report, or why it failed.
 */
export type Run = {
	due: number;
	at: number;
	by?: string;
	conversation?: ConversationId;
	state: RunState;
	text?: string;
	/** For a failed run, the limit that kept it from the model or stopped it (`caps.ts`). */
	limit?: Limit;
};

/**
 * `runs` as they stand now: one that ended on a question waits only while its conversation does (`waits`), and is
 * answered since, without what it asked.
 */
export function currentRuns(
	runs: readonly Run[],
	waits: (conversation: ConversationId) => Promise<boolean>,
): Promise<Run[]> {
	return Promise.all(
		runs.map(async (run) => {
			if (run.state !== "waiting" || (run.conversation !== undefined && (await waits(run.conversation)))) {
				return run;
			}
			const { text: _question, ...rest } = run;
			return { ...rest, state: "answered" };
		}),
	);
}

/** The kind of a run's task (`clocks.ts`), which the purge reads too (`purgeDeleted` in `threads.ts`). */
export const SCHEDULE_RUN_TASK = "routines.run";

/** A schedule's latest runs, latest first, by the schedule's id. */
export const ScheduleRuns = defineDocFamily<{ runs: Run[] } & Erasable, null>({
	kind: "routines.latest-runs",
	version: 1,
	scope: "session",
	family: true,
	initial: () => ({ runs: [] }),
	checkpointWhen: wholeOnErasure(20),
});

/**
 * Forget conversations `ids` in the schedules and their runs (`forgetConversations` in `forget.ts`). A schedule no
 * longer names the conversation it was proposed in (`from`): a deleted conversation posts no decision again, so nothing
 * matches it any more. A run keeps its line, and its conversation is no longer named, so the Scheduled page shows it
 * without a link. Each document this changes is stored whole, so no older revision names them either.
 */
export async function forgetInSchedules(tx: Tx, ids: ReadonlySet<number>): Promise<void> {
	const data = await tx.doc(Schedules);
	const before = plain(data.routines);
	const schedules = changed(before, (schedule) => {
		if (schedule.from === undefined || !ids.has(schedule.from)) {
			return schedule;
		}
		const { from: _, ...kept } = schedule;
		return kept;
	});
	if (schedules !== undefined) {
		data.routines = schedules;
		markErased(data);
	}
	for (const schedule of before) {
		const doc = await tx.doc(ScheduleRuns, String(schedule.id), null);
		const runs = changed(plain(doc.runs), (run) => {
			if (run.conversation === undefined || !ids.has(run.conversation)) {
				return run;
			}
			const { conversation: _, ...kept } = run;
			return kept;
		});
		if (runs !== undefined) {
			doc.runs = runs;
			markErased(doc);
		}
	}
}

/**
 * How many schedules removing `leaver` would concern (`removeFromSchedules`), for the administrator to read before they
 * confirm: `own`, theirs, which go, with their runs; and `family`, those of the family's they last changed, which stay
 * and run as the heir from then on. Inside a commit, which it changes nothing in.
 */
export async function schedulesOf(tx: Tx, leaver: string): Promise<{ own: number; family: number }> {
	const { routines } = await tx.doc(Schedules);
	return {
		own: routines.filter((schedule) => schedule.owner === leaver).length,
		family: routines.filter((schedule) => schedule.owner === undefined && schedule.changedBy === leaver).length,
	};
}

/**
 * What `removeFromSchedules` leaves to do once its commit is stored: the clocks of the schedules it dropped, to stop
 * (`stopClocks` in `scheduling.ts`), and the conversations of their runs under way, to abort.
 */
export type DroppedSchedules = { clocks: { schedule: number; clock: number }[]; running: ConversationId[] };

/**
 * Take `leaver`, who left the family, out of the schedules, inside the commit that removes them (`leaving.ts`). Their
 * own go, with their runs' lines. A schedule that stays no longer has them as who last changed it, which is who a
 * family's run acts as and who hears that it failed: that is `heir` from then on; and they leave its muted list. Who
 * set a schedule up stays, and the runs' records. Each document this changes is stored whole, so no older revision of
 * it keeps their prompts or their runs' lines; a run's finished task keeps its message until its conversation is
 * erased (`purgeDeleted` in `threads.ts`). Run again, it changes nothing. It reads and writes documents only, so no
 * table write before it matters; but it comes before the commit forgets their conversations (`forgetInSchedules`),
 * which takes the conversations out of the runs' lines it reads.
 */
export async function removeFromSchedules(tx: Tx, leaver: string, heir: string): Promise<DroppedSchedules> {
	const data = await tx.doc(Schedules);
	const before = plain(data.routines);
	const dropped: DroppedSchedules = { clocks: [], running: [] };
	for (const schedule of before) {
		if (schedule.owner !== leaver) {
			continue;
		}
		if (schedule.clock !== undefined) {
			dropped.clocks.push({ schedule: schedule.id, clock: schedule.clock });
		}
		const doc = await tx.doc(ScheduleRuns, String(schedule.id), null);
		for (const run of doc.runs) {
			if (run.state === "running" && run.conversation !== undefined) {
				dropped.running.push(run.conversation);
			}
		}
		if (doc.runs.length > 0) {
			doc.runs = [];
			markErased(doc);
		}
	}
	const kept = before.filter((schedule) => schedule.owner !== leaver);
	const handed = changed(kept, (schedule) => ({
		...schedule,
		changedBy: schedule.changedBy === leaver ? heir : schedule.changedBy,
		...(schedule.muted === undefined ? {} : { muted: schedule.muted.filter((person) => person !== leaver) }),
	}));
	if (handed !== undefined || kept.length !== before.length) {
		data.routines = handed ?? kept;
		markErased(data);
	}
	return dropped;
}

/** `runs` with `run` first, or in the place of the run of the same due time, the oldest past RUNS_KEPT dropped. */
export function withRun(runs: readonly Run[], run: Run): Run[] {
	const others = runs.filter((listed) => listed.due !== run.due).map((listed) => ({ ...listed }));
	return [run, ...others].sort((a, b) => b.due - a.due).slice(0, RUNS_KEPT);
}

/** Whether a schedule's clock runs: neither paused nor archived. */
export function running(schedule: Pick<Schedule, "paused" | "archived">): boolean {
	return schedule.paused !== true && schedule.archived !== true;
}

/** A schedule's name, cut and on one line. */
export function cleanScheduleTitle(title: string): string {
	return upTo(visibleLine(title), TITLE_MAX).trim();
}

/** What a schedule asks, checked: some text, at most PROMPT_MAX characters. */
export function cleanPrompt(prompt: string): string {
	const text = visible(prompt).trim();
	if (text === "") {
		throw new ScheduleError("A schedule needs a prompt: what the assistant does at each run.");
	}
	if (text.length > PROMPT_MAX) {
		throw new ScheduleError(`A schedule's prompt is at most ${PROMPT_MAX} characters.`);
	}
	return text;
}

/** Whether `person` reads and changes `schedule`: their own, or the family's. */
export function reachable(schedule: Schedule, person: string): boolean {
	return schedule.owner === undefined || schedule.owner === person;
}

/**
 * What a person sets of a schedule: from a card they approve, or the page's form. `family` is whose it is, and
 * `entry` the entry of MODELS its runs answer with, none following `default`.
 */
export type ScheduleFields = {
	title: string;
	prompt: string;
	rule: Rule;
	family: boolean;
	project?: number;
	entry?: string;
};

/** A schedule's fields checked: a name, a prompt, and a time to come. Throws what to give instead. */
export function checkedFields(fields: ScheduleFields, now: number, timeZone: string): ScheduleFields {
	const title = cleanScheduleTitle(fields.title);
	if (title === "") {
		throw new ScheduleError("A schedule needs a name.");
	}
	if (nextDue(fields.rule, now, timeZone) === undefined) {
		throw new ScheduleError("That time has passed.");
	}
	return { ...fields, title, prompt: cleanPrompt(fields.prompt) };
}

/**
 * Add a schedule to `data`, a draft inside a commit, set up by `person`: theirs, or the family's. The one a card's call
 * already made, when there is one. Returns the draft's own.
 */
export function addSchedule(
	data: SchedulesData,
	fields: ScheduleFields,
	person: string,
	now: number,
	origin: { from?: ConversationId; call?: string; language?: Language } = {},
): Schedule {
	const made = data.routines.find(
		(schedule) => origin.call !== undefined && schedule.call === origin.call && schedule.from === origin.from,
	);
	if (made !== undefined) {
		return made;
	}
	const schedule: Schedule = {
		id: data.next,
		title: fields.title,
		prompt: fields.prompt,
		rule: fields.rule,
		setBy: person,
		setAt: now,
		changedBy: person,
		changedAt: now,
		...(fields.family ? {} : { owner: person }),
		...(fields.project === undefined ? {} : { project: fields.project }),
		...(origin.from === undefined ? {} : { from: origin.from }),
		...(origin.call === undefined ? {} : { call: origin.call }),
		...(origin.language === undefined ? {} : { language: origin.language }),
		...(fields.entry === undefined ? {} : { entry: fields.entry }),
	};
	data.next += 1;
	data.routines.push(schedule);
	const added = data.routines.at(-1);
	if (added === undefined) {
		throw new Error("the schedule was not added");
	}
	return added;
}

/**
 * A card's proposal: a schedule to add (no `action` in a card from before there were others), a change to one or
 * deleting one. It shows the schedule as it would be (`title`, `prompt`, `rule`): whose it is, by default the family's
 * in a shared conversation, its project, which decides whose it is, and when its next run is due, as the card was
 * shown. A change or a deletion names its schedule (`id`) at the version the card shows (`version`, its `changedAt`),
 * and a change shows it as it was (`before`).
 */
export type ScheduleProposal = {
	action?: "create" | "update" | "delete";
	id?: number;
	version?: number;
	before?: { title: string; prompt: string; rule: Rule };
	title: string;
	prompt: string;
	rule: Rule;
	family: boolean;
	project?: { id: number; title: string; family: boolean };
	next?: number;
};

export type ScheduleDetails = { routine: ScheduleProposal };

/** What a proposal does. */
export const actionOf = (proposal: ScheduleProposal) => proposal.action ?? "create";

/** The proposal a card's result carries, read with care: whatever is not one is no card to decide on. */
export function scheduleProposalOf(details: unknown): ScheduleProposal | undefined {
	const proposal = (details as Partial<ScheduleDetails> | undefined)?.routine;
	if (
		typeof proposal?.title !== "string" ||
		typeof proposal.prompt !== "string" ||
		typeof proposal.family !== "boolean" ||
		!isRule(proposal.rule)
	) {
		return undefined;
	}
	const action = actionOf(proposal);
	if (action === "create") {
		return typeof proposal.next === "number" ? proposal : undefined;
	}
	const named = typeof proposal.id === "number" && typeof proposal.version === "number";
	const before = proposal.before;
	return named &&
		(action === "delete" ||
			(typeof before?.title === "string" && typeof before.prompt === "string" && isRule(before.rule)))
		? proposal
		: undefined;
}

/**
 * A decision on a proposed schedule: what the card did, whether the person approved it, whose they made a new one,
 * the schedule it is about, whether it was `paused` when they approved changing it, and when an approved change or
 * deletion could not be made: the schedule changed since the card was shown (`stale`), or is gone.
 */
export type SchedulingData = {
	call: string;
	action?: "create" | "update" | "delete";
	approved: boolean;
	title: string;
	family?: boolean;
	routine?: number;
	paused?: true;
	missed?: "stale" | "gone";
	by?: string;
};

/**
 * A run's first message: its schedule, by id and as it was then, when it was due, whose it is, and who asked for it
 * when someone ran it now.
 */
export type ScheduledData = {
	routine: number;
	title: string;
	prompt: string;
	rule: Rule;
	due: number;
	family: boolean;
	by?: string;
};
