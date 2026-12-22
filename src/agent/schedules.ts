// Scheduled tasks: prompts that run at a set time with nobody watching, a person's or, without `owner`, the family's,
// as a note is. The model only proposes one, or a change to one (`schedule_propose`), or deleting one
// (`schedule_delete`): a card shows the person the whole prompt, the rule in words and the first run, and their
// approval makes the app write it (`decideSchedule` in `scheduling.ts`), as for the calendar. The model sees the
// schedules its conversation's readers reach in its prompt, by id. Each schedule's clock is a Pi Durable task that
// sleeps until it is due (`clocks.ts`); each run is a new conversation, whose first message is an `app.scheduled`
// entry, and which alone offers `nothing_to_report` and `schedule_pause`, which pauses its own schedule once its job is
// done.
//
// Times are the family's local time (`TZ`). A time the clocks skip, at the change to summer time, runs at the first
// one that exists after it; a time they repeat runs once, at its first occurrence.

import type { Context } from "@earendil-works/chord/context";
import { type ConversationId, defineDoc, defineDocFamily, type Harness, type Tx } from "@earendil-works/pi-durable";
import type { Language } from "../i18n.ts";
import { type Audience, reaches } from "./people.ts";
import {
	changed,
	type Erasable,
	markErased,
	plain,
	upTo,
	visible,
	visibleLine,
	wholeOnErasure,
	withContext,
} from "./text.ts";
import type { Limit } from "./usage-limits.ts";
import { DAY_MS, dayMs, instantOfWall, isoDay, localDay, offsetAt } from "./zone.ts";

export const SCHEDULE_PROPOSE_TOOL = "schedule_propose";
export const SCHEDULE_DELETE_TOOL = "schedule_delete";
export const SCHEDULE_OPEN_TOOL = "schedule_open";
export const NOTHING_TO_REPORT_TOOL = "nothing_to_report";
export const SCHEDULE_PAUSE_TOOL = "schedule_pause";

/** The tools whose calls show as a card the person approves or not. */
export const SCHEDULE_PROPOSAL_TOOLS: ReadonlySet<string> = new Set([SCHEDULE_PROPOSE_TOOL, SCHEDULE_DELETE_TOOL]);

/** A run's first message: what its schedule asks, sent by no one. */
export const SCHEDULED = "app.scheduled";
/** A message that decides on a proposed schedule: approved or not, and the schedule it made. */
export const SCHEDULING = "app.scheduling";

/** The name of the extension only a run's conversation selects, while its run goes on. */
export const SCHEDULED_RUN_EXTENSION = "scheduled-run";

export const TITLE_MAX = 80;
export const PROMPT_MAX = 4000;
/** How many runs a schedule keeps, latest first: the page shows the first few. */
const RUNS_KEPT = 20;
/** A run due longer ago than this when its clock wakes, the app down meanwhile, is skipped and says so. */
export const LATE_MS = 6 * 60 * 60 * 1000;

/** The days of the week, Monday first, as the model and the forms name them; a rule keeps their number, 1 to 7. */
export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
type Weekday = (typeof WEEKDAYS)[number];

/** The days a repeating rule runs between, both included: from its first, until its last; each optional. */
type Span = { from?: string; until?: string };

/**
 * When a schedule runs, at most once a day: once, on a day; every day; on some days of the week (1 for Monday to 7 for
 * Sunday); or on a day of the month, 1 to 28 or the last; the repeating ones between two days when they say so. `time`
 * and the days are the family's local `HH:MM` and `YYYY-MM-DD`.
 */
export type Rule =
	| { repeat: "once"; date: string; time: string }
	| ({ repeat: "daily"; time: string } & Span)
	| ({ repeat: "weekly"; days: number[]; time: string } & Span)
	| ({ repeat: "monthly"; day: number | "last"; time: string } & Span);

export const REPEATS = ["once", "daily", "weekly", "monthly"] as const;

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
	schedules: Schedule[];
} & Erasable;

/** Every schedule: a few, changed when someone sets one up or changes it, and when a clock is armed. */
export const Schedules = defineDoc<SchedulesData>({
	kind: "app.schedules",
	version: 1,
	scope: "session",
	initial: () => ({ next: 1, schedules: [] }),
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
export const SCHEDULE_RUN_TASK = "app.schedule-run";

/** A schedule's latest runs, latest first, by the schedule's id. */
export const ScheduleRuns = defineDocFamily<{ runs: Run[] } & Erasable, null>({
	kind: "app.schedule-runs",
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
	const before = plain(data.schedules);
	const schedules = changed(before, (schedule) => {
		if (schedule.from === undefined || !ids.has(schedule.from)) {
			return schedule;
		}
		const { from: _, ...kept } = schedule;
		return kept;
	});
	if (schedules !== undefined) {
		data.schedules = schedules;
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

/** What removing a person does to the schedules, for the administrator to read before they confirm. */
export type LeaverSchedules = {
	/** Their own, which go, with their runs. */
	own: Pick<Schedule, "id" | "title">[];
	/** The family's they last changed, which stay and run as the heir from then on. */
	family: Pick<Schedule, "id" | "title">[];
};

/** What removing `leaver` would do to the schedules (`removeFromSchedules`), inside a commit; it changes nothing. */
export async function leaverSchedules(tx: Tx, leaver: string): Promise<LeaverSchedules> {
	const { schedules } = await tx.doc(Schedules);
	const named = (listed: Schedule[]) => listed.map(({ id, title }) => ({ id, title }));
	return {
		own: named(schedules.filter((schedule) => schedule.owner === leaver)),
		family: named(schedules.filter((schedule) => schedule.owner === undefined && schedule.changedBy === leaver)),
	};
}

/**
 * What `removeFromSchedules` leaves to do once its commit is stored: the clocks of the schedules it dropped, to stop
 * (`stopClocks` in `scheduling.ts`), and the conversations of their runs under way, to abort.
 */
export type DroppedSchedules = { clocks: { schedule: number; clock: number }[]; running: ConversationId[] };

/**
 * Take `leaver`, who left the family, out of the schedules, inside the commit that removes them (`removePerson` in
 * `agent.ts`). Their own go, with their runs' lines. A schedule that stays no longer has them as who last changed it,
 * which is who a family's run acts as and who hears that it failed: that is `heir` from then on; and they leave its
 * muted list. Who set a schedule up stays, and the runs' records. Each document this changes is stored whole, so no
 * older revision of it keeps their prompts or their runs' lines; a run's finished task keeps its message as any
 * deleted schedule's does. Run again, it changes nothing. It reads and writes documents only, so no table write
 * before it matters; but it comes before the commit forgets their conversations (`forgetInSchedules`), which takes
 * the conversations out of the runs' lines it reads.
 */
export async function removeFromSchedules(tx: Tx, leaver: string, heir: string): Promise<DroppedSchedules> {
	const data = await tx.doc(Schedules);
	const before = plain(data.schedules);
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
		data.schedules = handed ?? kept;
		markErased(data);
	}
	return dropped;
}

/** `runs` with `run` first, or in the place of the run of the same due time, the oldest past RUNS_KEPT dropped. */
export function withRun(runs: readonly Run[], run: Run): Run[] {
	const others = runs.filter((listed) => listed.due !== run.due).map((listed) => ({ ...listed }));
	return [run, ...others].sort((a, b) => b.due - a.due).slice(0, RUNS_KEPT);
}

/** The model's mistake in a proposal, or a form's: an error result it can correct, or the reason the page shows. */
export class ScheduleError extends Error {}

/** Whether a schedule's clock runs: neither paused nor archived. */
export function running(schedule: Pick<Schedule, "paused" | "archived">): boolean {
	return schedule.paused !== true && schedule.archived !== true;
}

// --- Times ------------------------------------------------------------------------------------------------------

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** The family's local time at instant `at`, `HH:MM`. */
function localTime(at: number, timeZone: string): string {
	return new Date(at + offsetAt(at, timeZone)).toISOString().slice(11, 16);
}

/** 1 for Monday to 7 for Sunday. */
function weekdayOf(day: string): number {
	return ((new Date(dayMs(day) ?? 0).getUTCDay() + 6) % 7) + 1;
}

/** The instant the family's clocks show `time` on `day`, as `instantOfWall` finds it across a change of clocks. */
export function instantAt(day: string, time: string, timeZone: string): number {
	const [hours, minutes] = time.split(":").map(Number);
	return instantOfWall((dayMs(day) ?? 0) + ((hours ?? 0) * 60 + (minutes ?? 0)) * 60_000, timeZone);
}

/** The days in a month, from one of its days. */
function lastOfMonth(day: string): number {
	const date = new Date(dayMs(day) ?? 0);
	return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
}

/** Whether `rule` runs on `day`. */
function runsOn(rule: Rule, day: string): boolean {
	switch (rule.repeat) {
		case "once":
			return day === rule.date;
		case "daily":
			return true;
		case "weekly":
			return rule.days.includes(weekdayOf(day));
		case "monthly": {
			const date = Number(day.slice(8, 10));
			return rule.day === "last" ? date === lastOfMonth(day) : date === rule.day;
		}
	}
}

/** When `rule` is next due strictly after `after`; `undefined` for a single run already past, or after its last day. */
export function nextDue(rule: Rule, after: number, timeZone: string): number | undefined {
	if (rule.repeat === "once") {
		const at = instantAt(rule.date, rule.time, timeZone);
		return at > after ? at : undefined;
	}
	const first = Math.max(dayMs(localDay(after, timeZone)) ?? 0, dayMs(rule.from ?? "") ?? 0);
	const last = dayMs(rule.until ?? "") ?? Number.POSITIVE_INFINITY;
	// A year and some covers a day of the month and any day of the week.
	for (let index = 0; index <= 400 && first + index * DAY_MS <= last; index++) {
		const day = isoDay(first + index * DAY_MS);
		if (runsOn(rule, day)) {
			const at = instantAt(day, rule.time, timeZone);
			if (at > after) {
				return at;
			}
		}
	}
	return undefined;
}

// --- Rules ------------------------------------------------------------------------------------------------------

/** What a proposal or a form gives for a rule, before it is checked; an empty `from` or `until` is none. */
export type RuleFields = {
	repeat?: string;
	time?: string;
	date?: string;
	days?: readonly string[];
	day?: number | string;
	from?: string;
	until?: string;
};

/** A rule's fields, as a proposal changing it starts from. */
export function ruleFields(rule: Rule): RuleFields {
	switch (rule.repeat) {
		case "once":
			return { repeat: "once", time: rule.time, date: rule.date };
		case "daily":
			return { repeat: "daily", time: rule.time, from: rule.from, until: rule.until };
		case "weekly":
			return {
				repeat: "weekly",
				time: rule.time,
				days: rule.days.map((day) => WEEKDAYS[day - 1] ?? ""),
				from: rule.from,
				until: rule.until,
			};
		case "monthly":
			return { repeat: "monthly", time: rule.time, day: rule.day, from: rule.from, until: rule.until };
	}
}

/** The days a repeating rule runs between, checked: each a day, the last not before the first. */
function spanOf(fields: RuleFields): Span {
	const day = (value: string | undefined, what: string) => {
		const text = value?.trim() ?? "";
		if (text !== "" && dayMs(text) === undefined) {
			throw new ScheduleError(`The ${what} "${value}" is not a day: give it as YYYY-MM-DD.`);
		}
		return text === "" ? undefined : text;
	};
	const from = day(fields.from, "first day");
	const until = day(fields.until, "last day");
	if (from !== undefined && until !== undefined && until < from) {
		throw new ScheduleError(`The last day (${until}) is before the first (${from}).`);
	}
	return { ...(from === undefined ? {} : { from }), ...(until === undefined ? {} : { until }) };
}

/** A rule from what the model or a form gave; throws what to give instead. */
export function ruleOf(fields: RuleFields): Rule {
	const time = fields.time?.trim() ?? "";
	if (!TIME.test(time)) {
		throw new ScheduleError(`"${fields.time ?? ""}" is not a time: give the family's local time as HH:MM.`);
	}
	switch (fields.repeat) {
		case "once": {
			const date = fields.date?.trim() ?? "";
			if (dayMs(date) === undefined) {
				throw new ScheduleError(`"${fields.date ?? ""}" is not a day: give it as YYYY-MM-DD.`);
			}
			return { repeat: "once", date, time };
		}
		case "daily":
			return { repeat: "daily", time, ...spanOf(fields) };
		case "weekly": {
			const days = [
				...new Set((fields.days ?? []).map((day) => WEEKDAYS.indexOf(day.trim().toLowerCase() as Weekday) + 1)),
			];
			if (days.length === 0 || days.includes(0)) {
				throw new ScheduleError(`Give the days of the week among ${WEEKDAYS.join(", ")}.`);
			}
			return { repeat: "weekly", days: days.sort((a, b) => a - b), time, ...spanOf(fields) };
		}
		case "monthly": {
			const day = fields.day === "last" ? "last" : Number(fields.day);
			if (day !== "last" && !(Number.isInteger(day) && day >= 1 && day <= 28)) {
				throw new ScheduleError(`A day of the month is 1 to 28, or "last".`);
			}
			return { repeat: "monthly", day, time, ...spanOf(fields) };
		}
		default:
			throw new ScheduleError(`A schedule repeats ${REPEATS.join(", ")}.`);
	}
}

/** A rule as stored, read with care: whatever is not one is no rule to show or run. */
function isRule(value: unknown): value is Rule {
	const rule = value as
		| {
				repeat?: unknown;
				time?: unknown;
				date?: unknown;
				days?: unknown;
				day?: unknown;
				from?: unknown;
				until?: unknown;
		  }
		| undefined;
	if (typeof rule?.time !== "string" || !TIME.test(rule.time)) {
		return false;
	}
	const aDay = (day: unknown) => day === undefined || (typeof day === "string" && dayMs(day) !== undefined);
	if (rule.repeat !== "once" && !(aDay(rule.from) && aDay(rule.until))) {
		return false;
	}
	const dayOfMonth = (day: unknown) => typeof day === "number" && Number.isInteger(day) && day >= 1 && day <= 28;
	switch (rule.repeat) {
		case "once":
			return typeof rule.date === "string" && dayMs(rule.date) !== undefined;
		case "daily":
			return true;
		case "weekly":
			return (
				Array.isArray(rule.days) &&
				rule.days.length > 0 &&
				rule.days.every((day) => typeof day === "number" && Number.isInteger(day) && day >= 1 && day <= 7)
			);
		case "monthly":
			return rule.day === "last" || dayOfMonth(rule.day);
		default:
			return false;
	}
}

const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** A rule in words, for the model. */
export function ruleText(rule: Rule): string {
	if (rule.repeat === "once") {
		return `once, on ${weekdayName(rule.date)} ${rule.date} at ${rule.time}`;
	}
	let text: string;
	if (rule.repeat === "daily") {
		text = `every day at ${rule.time}`;
	} else if (rule.repeat === "weekly") {
		text = `every ${rule.days.map((day) => DAY_NAMES[day - 1]).join(", ")} at ${rule.time}`;
	} else {
		text =
			rule.day === "last"
				? `on the last day of every month at ${rule.time}`
				: `on day ${rule.day} of every month at ${rule.time}`;
	}
	const from = rule.from === undefined ? "" : `, from ${weekdayName(rule.from)} ${rule.from}`;
	const until = rule.until === undefined ? "" : `, until ${weekdayName(rule.until)} ${rule.until} included`;
	return `${text}${from}${until}`;
}

function weekdayName(day: string): string {
	return DAY_NAMES[weekdayOf(day) - 1] ?? "";
}

/** An instant as the model reads it: the family's local day, with its weekday, and time. */
function whenText(at: number, timeZone: string): string {
	const day = localDay(at, timeZone);
	return `${weekdayName(day)} ${day} ${localTime(at, timeZone)}`;
}

// --- Schedules ---------------------------------------------------------------------------------------------------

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
	const made = data.schedules.find(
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
	data.schedules.push(schedule);
	const added = data.schedules.at(-1);
	if (added === undefined) {
		throw new Error("the schedule was not added");
	}
	return added;
}

// --- Proposals ---------------------------------------------------------------------------------------------------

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

export type ScheduleDetails = { schedule: ScheduleProposal };

/** What a proposal does. */
export const actionOf = (proposal: ScheduleProposal) => proposal.action ?? "create";

/** The proposal a card's result carries, read with care: whatever is not one is no card to decide on. */
export function scheduleProposalOf(details: unknown): ScheduleProposal | undefined {
	const proposal = (details as Partial<ScheduleDetails> | undefined)?.schedule;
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
	schedule?: number;
	paused?: true;
	missed?: "stale" | "gone";
	by?: string;
};

/** What the model reads of the person's decision on a proposed schedule. */
export function schedulingText(
	data: SchedulingData,
	proposal: ScheduleProposal,
	now: number,
	timeZone: string,
): string {
	const named = `${data.schedule === undefined ? "" : `#${data.schedule} `}${JSON.stringify(data.title)}`;
	const action = data.action ?? "create";
	if (!data.approved) {
		return {
			create: `I did not approve the schedule ${named}: nothing is scheduled.`,
			update: `I did not approve the change to the schedule ${named}: it stays as it was.`,
			delete: `I did not approve deleting the schedule ${named}: it stays.`,
		}[action];
	}
	if (data.missed === "stale") {
		return `I approved, but the schedule ${named} changed since your card was shown, so it was left as it is: read it again in your index before proposing anything.`;
	}
	if (data.missed === "gone") {
		return `I approved, but the schedule ${named} is no longer there: nothing was changed.`;
	}
	if (action === "delete") {
		return `I approved deleting the schedule ${named}: it is deleted, and the conversations of its runs stay.`;
	}
	if (data.schedule === undefined) {
		return `I approved the schedule ${named}, but its time has passed: nothing is scheduled.`;
	}
	const next = nextDue(proposal.rule, now, timeZone);
	let coming =
		next === undefined ? "but that time has passed: no run is to come" : `next on ${whenText(next, timeZone)}`;
	if (data.paused === true) {
		coming = "but it is paused: it runs no more until someone resumes it on its page";
	}
	const runs = `runs ${ruleText(proposal.rule)}, ${coming}`;
	if (action === "update") {
		return `I approved the change: the schedule ${named} now ${runs}.`;
	}
	const whose = data.family === true ? "the family's" : "mine";
	return [
		`I approved the schedule ${named}: it is ${whose}, and ${runs}.`,
		"Each run is a new conversation; the Scheduled page lists it, where it can be paused, run now, changed, archived or deleted.",
	].join(" ");
}

// --- A run's message ---------------------------------------------------------------------------------------------

/**
 * A run's first message: its schedule, by id and as it was then, when it was due, whose it is, and who asked for it
 * when someone ran it now.
 */
export type ScheduledData = {
	schedule: number;
	title: string;
	prompt: string;
	rule: Rule;
	due: number;
	family: boolean;
	by?: string;
};

/**
 * What the model reads of a run's message, after the sending line and its conversation's page: where it comes from,
 * then the prompt. `owner` is the person's name whose schedule it is, `by` who ran it now.
 */
export function scheduledText(
	data: ScheduledData,
	sent: string,
	names: { owner?: string; by?: string; page?: string },
): string {
	const whose = data.family ? "the family's" : `${names.owner ?? "a person"}'s`;
	const lines = [
		sent,
		...(names.page === undefined ? [] : [`This conversation: ${names.page}`]),
		`This message is a run of the scheduled task #${data.schedule} ${JSON.stringify(data.title)}, ${whose}, which runs ${ruleText(data.rule)}.`,
		names.by === undefined
			? "Nobody is watching as you answer: they read it later."
			: `${names.by} asked for this run now, to see what it gives.`,
	];
	return withContext(lines, data.prompt);
}

// --- The index ---------------------------------------------------------------------------------------------------

/**
 * The schedules a conversation's readers reach, as its prompt lists them: each by id, with whose it is, when it runs
 * and whether it is paused, so the model changes one rather than proposing it again. Archived ones are left out. It
 * changes only when a schedule does: never a next run's time, which would break the prompt cache every day.
 */
export function schedulesPrompt(data: SchedulesData, audience: Audience): string | undefined {
	const listed = data.schedules.filter((schedule) => schedule.archived !== true && reaches(audience, schedule.owner));
	if (listed.length === 0) {
		return undefined;
	}
	return [
		`The scheduled tasks this conversation's readers have, by id. Read one whole, its prompt and its latest runs, with ${SCHEDULE_OPEN_TOOL}, and before changing its prompt. To change or delete one, use ${SCHEDULE_PROPOSE_TOOL} with its id, or ${SCHEDULE_DELETE_TOOL}: never propose it again as a new one.`,
		...listed.map((schedule) => {
			const whose = schedule.owner === undefined ? "the family's" : "the person's own";
			const paused = schedule.paused === true ? "; paused" : "";
			return `- #${schedule.id} ${JSON.stringify(schedule.title)} (${whose}): ${ruleText(schedule.rule)}${paused}`;
		}),
	].join("\n");
}

/** How a run went, in a few words, for the model. */
function runLine(run: Run, timeZone: string): string {
	const when = whenText(run.due, timeZone);
	const said = run.text === undefined ? "" : `: ${run.text}`;
	const by = run.by === undefined ? "" : `, run now by ${run.by}`;
	return `- ${when} ${run.state}${said}${by}`;
}

/**
 * A schedule as `schedule_open` returns it: everything about it the model may need to talk about it or change it, its
 * prompt last and whole.
 */
export function scheduleText(
	schedule: Schedule,
	runs: readonly Run[],
	project: string | undefined,
	now: number,
	timeZone: string,
): string {
	const next = running(schedule) ? nextDue(schedule.rule, now, timeZone) : undefined;
	let state = next === undefined ? "No run to come: it has ended." : `Next run: ${whenText(next, timeZone)}.`;
	if (schedule.archived === true) {
		state = "Archived: it runs no more until someone brings it back on its page.";
	} else if (schedule.paused === true) {
		state =
			schedule.pausedBy === undefined
				? "Paused: it runs no more until someone resumes it on its page."
				: `Paused by its run on ${whenText(schedule.pausedBy.at, timeZone)}: ${schedule.pausedBy.reason}`;
	}
	return [
		`# ${JSON.stringify(schedule.title)} (#${schedule.id})`,
		`Whose: ${schedule.owner === undefined ? "the family's" : "the person's own"}.`,
		`Runs ${ruleText(schedule.rule)}.`,
		state,
		...(project === undefined ? [] : [`Its runs go in the project ${project}.`]),
		...(runs.length === 0
			? ["No run yet."]
			: ["Latest runs:", ...runs.slice(0, 5).map((run) => runLine(run, timeZone))]),
		"",
		"Its prompt:",
		schedule.prompt,
	].join("\n");
}
