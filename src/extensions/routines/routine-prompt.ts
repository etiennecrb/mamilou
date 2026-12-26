// What the model reads of the routines: a rule in words, the index in its prompt, one whole, a run's message and the
// person's decision on a card.

import { withContext } from "../../shared/text.ts";
import { localDay } from "../../shared/zone.ts";
import { type Audience, reaches } from "../people/people.ts";
import { localTime, nextDue, type Rule, weekdayOf } from "./routine-rules.ts";
import {
	type Routine,
	type RoutineDecisionData,
	type RoutineMessageData,
	type RoutineProposal,
	type RoutinesData,
	type Run,
	running,
	SCHEDULE_DELETE_TOOL,
	SCHEDULE_OPEN_TOOL,
	SCHEDULE_PROPOSE_TOOL,
} from "./routines.ts";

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

/**
 * The routines a conversation's readers reach, as its prompt lists them: each by id, with whose it is, when it runs
 * and whether it is paused, so the model changes one rather than proposing it again. Archived ones are left out. It
 * changes only when a routine does: never a next run's time, which would break the prompt cache every day.
 */
export function routinesPrompt(data: RoutinesData, audience: Audience): string | undefined {
	const listed = data.routines.filter((routine) => routine.archived !== true && reaches(audience, routine.owner));
	if (listed.length === 0) {
		return undefined;
	}
	return [
		`The scheduled tasks this conversation's readers have, by id. Read one whole, its prompt and its latest runs, with ${SCHEDULE_OPEN_TOOL}, and before changing its prompt. To change or delete one, use ${SCHEDULE_PROPOSE_TOOL} with its id, or ${SCHEDULE_DELETE_TOOL}: never propose it again as a new one.`,
		...listed.map((routine) => {
			const whose = routine.owner === undefined ? "the family's" : "the person's own";
			const paused = routine.paused === true ? "; paused" : "";
			return `- #${routine.id} ${JSON.stringify(routine.title)} (${whose}): ${ruleText(routine.rule)}${paused}`;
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
 * A routine as `schedule_open` returns it: everything about it the model may need to talk about it or change it, its
 * prompt last and whole.
 */
export function routineText(
	routine: Routine,
	runs: readonly Run[],
	project: string | undefined,
	now: number,
	timeZone: string,
): string {
	const next = running(routine) ? nextDue(routine.rule, now, timeZone) : undefined;
	let state = next === undefined ? "No run to come: it has ended." : `Next run: ${whenText(next, timeZone)}.`;
	if (routine.archived === true) {
		state = "Archived: it runs no more until someone brings it back on its page.";
	} else if (routine.paused === true) {
		state =
			routine.pausedBy === undefined
				? "Paused: it runs no more until someone resumes it on its page."
				: `Paused by its run on ${whenText(routine.pausedBy.at, timeZone)}: ${routine.pausedBy.reason}`;
	}
	return [
		`# ${JSON.stringify(routine.title)} (#${routine.id})`,
		`Whose: ${routine.owner === undefined ? "the family's" : "the person's own"}.`,
		`Runs ${ruleText(routine.rule)}.`,
		state,
		...(project === undefined ? [] : [`Its runs go in the project ${project}.`]),
		...(runs.length === 0
			? ["No run yet."]
			: ["Latest runs:", ...runs.slice(0, 5).map((run) => runLine(run, timeZone))]),
		"",
		"Its prompt:",
		routine.prompt,
	].join("\n");
}

/**
 * What the model reads of a run's message, after the sending line and its conversation's page: where it comes from,
 * then the prompt. `owner` is the person's name whose routine it is, `by` who ran it now.
 */
export function routineMessageText(
	data: RoutineMessageData,
	sent: string,
	names: { owner?: string; by?: string; page?: string },
): string {
	const whose = data.family ? "the family's" : `${names.owner ?? "a person"}'s`;
	const lines = [
		sent,
		...(names.page === undefined ? [] : [`This conversation: ${names.page}`]),
		`This message is a run of the scheduled task #${data.routine} ${JSON.stringify(data.title)}, ${whose}, which runs ${ruleText(data.rule)}.`,
		names.by === undefined
			? "Nobody is watching as you answer: they read it later."
			: `${names.by} asked for this run now, to see what it gives.`,
	];
	return withContext(lines, data.prompt);
}

/** What the model reads of the person's decision on a proposed routine. */
export function routineDecisionText(
	data: RoutineDecisionData,
	proposal: RoutineProposal,
	now: number,
	timeZone: string,
): string {
	const named = `${data.routine === undefined ? "" : `#${data.routine} `}${JSON.stringify(data.title)}`;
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
	if (data.routine === undefined) {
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
