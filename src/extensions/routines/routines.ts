// Routines: prompts that run at a set time with nobody watching, a person's or, without `owner`, the family's,
// as a note is. The model makes one, or changes one (`schedule_propose`), or deletes one (`schedule_delete`), only as
// the person approved it: the call waits on a card that shows them the whole prompt, the rule in words and the first
// run, and then writes what it showed (`carryOut` in `routine-changes.ts`), as for the calendar. The model sees the
// routines its conversation's readers reach in its prompt, by id. Each routine's clock is a Pi Durable task that
// sleeps until it is due (`routine-clock.ts`); each run is a new conversation, whose first message is a `routines.message`
// entry, and which alone offers `nothing_to_report` and `schedule_pause`, which pauses its own routine once its job is
// done.

import type { Context } from "@earendil-works/chord/context";
import {
	AgentDoc,
	type AgentState,
	type ConversationId,
	defineDoc,
	defineDocFamily,
	type Harness,
	type Storage,
	type Tx,
} from "@earendil-works/pi-durable";
import type { Language } from "../../shared/language.ts";
import { withDeltas } from "../../shared/scan.ts";
import { changed, type Erasable, markErased, plain, replaced, wholeOnErasure } from "../../shared/stored.ts";
import { upTo, visible, visibleLine } from "../../shared/text.ts";
import { isRule, nextDue, RoutineError, type Rule } from "./routine-rules.ts";

export const SCHEDULE_PROPOSE_TOOL = "schedule_propose";
export const SCHEDULE_DELETE_TOOL = "schedule_delete";
export const SCHEDULE_OPEN_TOOL = "schedule_open";
export const NOTHING_TO_REPORT_TOOL = "nothing_to_report";
export const SCHEDULE_PAUSE_TOOL = "schedule_pause";

/** The tools whose calls show as a card the person approves or not. */
export const ROUTINE_PROPOSAL_TOOLS: ReadonlySet<string> = new Set([SCHEDULE_PROPOSE_TOOL, SCHEDULE_DELETE_TOOL]);

/** A run's first message: what its routine asks, sent by no one. */
export const ROUTINE_MESSAGE = "routines.message";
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
/** How many runs a routine keeps, latest first: the page shows the first few. */
const RUNS_KEPT = 20;
/** A run due longer ago than this when its clock wakes, the app down meanwhile, is skipped and says so. */
export const LATE_MS = 6 * 60 * 60 * 1000;

/**
 * A routine: its name and what it asks, when, whose it is (the family's without `owner`), the project its
 * runs go in, and who set it up and last changed it. `clock` is the task that runs it now: a clock that finds another
 * here stops. The family's say who among them turned its notifications off for themselves (`muted`). A paused one runs
 * no more until someone resumes it; one its own run paused says why (`pausedBy`). An archived one runs no more either,
 * and leaves the page's lists and the model's index, until someone brings it back as it was.
 */
export type Routine = {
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
	/** The conversation it was proposed in, and the call that made it: made again after a crash, it finds it. */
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

export type RoutinesData = {
	next: number;
	routines: Routine[];
} & Erasable;

/** Every routine: a few, changed when someone sets one up or changes it, and when a clock is armed. */
export const Routines = defineDoc<RoutinesData>({
	kind: "routines.definitions",
	version: 1,
	scope: "session",
	initial: () => ({ next: 1, routines: [] }),
	checkpointWhen: wholeOnErasure(50),
});

/** Every routine as it is now, outside any commit. */
export async function readRoutines(read: Pick<Harness, "snapshot">, context: Context): Promise<RoutinesData> {
	return (await read.snapshot(Routines, context)) ?? Routines.definition.initial();
}

/**
 * How a run went: under way; answered; waiting on the person's answer to a card; ended with nothing to report; failed;
 * stopped by someone; or skipped, too late.
 */
export type RunState = "running" | "answered" | "waiting" | "quiet" | "failed" | "stopped" | "skipped";

/**
 * What keeps a run from the model or stops it: this month's cap, the family's or its person's, or the ceiling of its
 * conversation.
 */
export type Limit = "family" | "person" | "ceiling";

/**
 * One run of a routine: when it was due, when it began (or was skipped), who asked for it when someone ran it now,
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
	/** For a failed run, the limit that kept it from the model or stopped it. */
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

/** The kind of a run's task (`routine-clock.ts`), which the purge reads too (`purgeDeleted` in `threads.ts`). */
export const ROUTINE_RUN_TASK = "routines.run";

/** A routine's latest runs, latest first, by the routine's id. */
export const RoutineRuns = defineDocFamily<{ runs: Run[] } & Erasable, null>({
	kind: "routines.latest-runs",
	version: 1,
	scope: "session",
	family: true,
	initial: () => ({ runs: [] }),
	checkpointWhen: wholeOnErasure(20),
});

/** The kinds of the documents the routines and their latest runs are in. */
export const ROUTINES_KEPT_IN: readonly string[] = [Routines.definition.kind, RoutineRuns.definition.kind];

/**
 * Forget conversations `ids` in the routines and their runs (`forgetConversations` in `forget.ts`). A routine no
 * longer names the conversation it was proposed in (`from`): no call of a deleted conversation runs again, so nothing
 * matches it any more. A run keeps its line, and its conversation is no longer named, so the Scheduled page shows it
 * without a link. Each document this changes is stored whole, so no older revision names them either.
 */
export async function forgetInRoutines(tx: Tx, ids: ReadonlySet<number>): Promise<void> {
	const data = await tx.doc(Routines);
	const before = plain(data.routines);
	const routines = changed(before, (routine) => {
		if (routine.from === undefined || !ids.has(routine.from)) {
			return routine;
		}
		const { from: _, ...kept } = routine;
		return kept;
	});
	if (routines !== undefined) {
		data.routines = routines;
		markErased(data);
	}
	for (const routine of before) {
		const doc = await tx.doc(RoutineRuns, String(routine.id), null);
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
 * For a start's commit that forgets erased conversations (`forgetAtStart` in `forget.ts`): what it calls, before its
 * first table write, to have the routines and their runs stored whole when `storage` keeps an older revision, which may
 * still name one: Pi Durable then drops those.
 */
export async function wholeRoutines(storage: Storage, context: Context): Promise<(tx: Tx) => Promise<void>> {
	const routines = await withDeltas(storage, Routines.definition.kind, context);
	const runs = await withDeltas(storage, RoutineRuns.definition.kind, context);
	return async (tx) => {
		if (routines.length > 0) {
			markErased(await tx.doc(Routines));
		}
		for (const routine of runs) {
			markErased(await tx.doc(RoutineRuns, routine, null));
		}
	};
}

/**
 * How many routines removing `leaver` would concern (`removeFromRoutines`), for the administrator to read before they
 * confirm: `own`, theirs, which go, with their runs; and `family`, those of the family's they last changed, which stay
 * and run as the heir from then on. Inside a commit, which it changes nothing in.
 */
export async function routinesOf(tx: Tx, leaver: string): Promise<{ own: number; family: number }> {
	const { routines } = await tx.doc(Routines);
	return {
		own: routines.filter((routine) => routine.owner === leaver).length,
		family: routines.filter((routine) => routine.owner === undefined && routine.changedBy === leaver).length,
	};
}

/**
 * What `removeFromRoutines` leaves to do once its commit is stored: the clocks of the routines it dropped, to stop
 * (`stopClocks` in `routine-changes.ts`), and the conversations of their runs under way, to abort.
 */
export type DroppedRoutines = { clocks: { routine: number; clock: number }[]; running: ConversationId[] };

/**
 * Take `leaver`, who left the family, out of the routines, inside the commit that removes them (`leaving.ts`). Their
 * own go, with their runs' lines. A routine that stays no longer has them as who last changed it, which is who a
 * family's run acts as and who hears that it failed: that is `heir` from then on; and they leave its muted list. Who
 * set a routine up stays, and the runs' records. Each document this changes is stored whole, so no older revision of
 * it keeps their prompts or their runs' lines; a run's finished task keeps its message until its conversation is
 * erased (`purgeDeleted` in `threads.ts`). Run again, it changes nothing. It reads and writes documents only, so no
 * table write before it matters; but it comes before the commit forgets their conversations (`forgetInRoutines`),
 * which takes the conversations out of the runs' lines it reads.
 */
export async function removeFromRoutines(tx: Tx, leaver: string, heir: string): Promise<DroppedRoutines> {
	const data = await tx.doc(Routines);
	const before = plain(data.routines);
	const dropped: DroppedRoutines = { clocks: [], running: [] };
	for (const routine of before) {
		if (routine.owner !== leaver) {
			continue;
		}
		if (routine.clock !== undefined) {
			dropped.clocks.push({ routine: routine.id, clock: routine.clock });
		}
		const doc = await tx.doc(RoutineRuns, String(routine.id), null);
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
	const kept = before.filter((routine) => routine.owner !== leaver);
	const handed = changed(kept, (routine) => ({
		...routine,
		changedBy: routine.changedBy === leaver ? heir : routine.changedBy,
		...(routine.muted === undefined ? {} : { muted: routine.muted.filter((person) => person !== leaver) }),
	}));
	if (handed !== undefined || kept.length !== before.length) {
		data.routines = handed ?? kept;
		markErased(data);
	}
	return dropped;
}

/**
 * Inside a commit, before its first table write: the routines of the person at `from` are those of `to`, and so is
 * what they set up, last changed or muted of the others. Returns how many changed hands.
 */
export async function moveRoutines(tx: Tx, from: string, to: string): Promise<number> {
	let moved = 0;
	for (const routine of (await tx.doc(Routines)).routines) {
		if (routine.owner === from) {
			routine.owner = to;
			moved += 1;
		}
		if (routine.setBy === from) {
			routine.setBy = to;
		}
		if (routine.changedBy === from) {
			routine.changedBy = to;
		}
		if (routine.muted?.includes(from) === true) {
			routine.muted = replaced(routine.muted, from, to);
		}
	}
	return moved;
}

/**
 * Inside a commit, before its first table write: everyone `removeFromRoutines` takes out of the routines. The owner of
 * each, who last changed each of the family's, which runs as them, and who muted one; not who only set one up.
 */
export async function peopleWithRoutines(tx: Tx): Promise<string[]> {
	return (await tx.doc(Routines)).routines.flatMap(({ owner, changedBy, muted }) => [
		owner ?? changedBy,
		...(muted ?? []),
	]);
}

/** `runs` with `run` first, or in the place of the run of the same due time, the oldest past RUNS_KEPT dropped. */
export function withRun(runs: readonly Run[], run: Run): Run[] {
	const others = runs.filter((listed) => listed.due !== run.due).map((listed) => ({ ...listed }));
	return [run, ...others].sort((a, b) => b.due - a.due).slice(0, RUNS_KEPT);
}

/** Whether a routine's clock runs: neither paused nor archived. */
export function running(routine: Pick<Routine, "paused" | "archived">): boolean {
	return routine.paused !== true && routine.archived !== true;
}

/** A routine's name, cut and on one line. */
export function cleanRoutineTitle(title: string): string {
	return upTo(visibleLine(title), TITLE_MAX).trim();
}

/** What a routine asks, checked: some text, at most PROMPT_MAX characters. */
export function cleanPrompt(prompt: string): string {
	const text = visible(prompt).trim();
	if (text === "") {
		throw new RoutineError("A schedule needs a prompt: what the assistant does at each run.", "routineNoPrompt");
	}
	if (text.length > PROMPT_MAX) {
		throw new RoutineError(`A schedule's prompt is at most ${PROMPT_MAX} characters.`, "routinePromptLong", {
			max: PROMPT_MAX,
			count: text.length,
		});
	}
	return text;
}

/** Whether `person` reads and changes `routine`: their own, or the family's. */
export function reachable(routine: Routine, person: string): boolean {
	return routine.owner === undefined || routine.owner === person;
}

/**
 * What a person sets of a routine: from a card they approve, or the page's form. `family` is whose it is, and
 * `entry` the entry of MODELS its runs answer with, none following `default`.
 */
export type RoutineFields = {
	title: string;
	prompt: string;
	rule: Rule;
	family: boolean;
	project?: number;
	entry?: string;
};

/** A routine's fields checked: a name, a prompt, and a time to come. Throws what to give instead. */
export function checkedFields(fields: RoutineFields, now: number, timeZone: string): RoutineFields {
	const title = cleanRoutineTitle(fields.title);
	if (title === "") {
		throw new RoutineError("A schedule needs a name.", "nameMissing");
	}
	if (nextDue(fields.rule, now, timeZone) === undefined) {
		throw new RoutineError("That time has passed.", "routineNever");
	}
	return { ...fields, title, prompt: cleanPrompt(fields.prompt) };
}

/**
 * Add a routine to `data`, a draft inside a commit, set up by `person`: theirs, or the family's. The one a card's call
 * already made, when there is one. Returns the draft's own.
 */
export function addRoutine(
	data: RoutinesData,
	fields: RoutineFields,
	person: string,
	now: number,
	origin: { from?: ConversationId; call?: string; language?: Language } = {},
): Routine {
	const made = data.routines.find(
		(routine) => origin.call !== undefined && routine.call === origin.call && routine.from === origin.from,
	);
	if (made !== undefined) {
		return made;
	}
	const routine: Routine = {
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
	data.routines.push(routine);
	const added = data.routines.at(-1);
	if (added === undefined) {
		throw new Error("the schedule was not added");
	}
	return added;
}

/**
 * A card's proposal: a routine to add (no `action` in a card from before there were others), a change to one or
 * deleting one. It shows the routine as it would be (`title`, `prompt`, `rule`): whose it is, by default the family's
 * in a shared conversation, its project, which decides whose it is, and when its next run is due, as the card was
 * shown. A change or a deletion names its routine (`id`) at the version the card shows (`version`, its `changedAt`),
 * and a change shows it as it was (`before`).
 */
export type RoutineProposal = {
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

/**
 * What became of a proposal once approved: the routine it made, changed or deleted, none when its time passed since the
 * card was shown; whose a new one is; whether the one changed is `paused`; and why nothing was done (`missed`): the
 * routine changed since the card was shown (`stale`), or is gone.
 */
export type CarriedOut = { routine?: number; family?: boolean; paused?: true; missed?: "stale" | "gone" };

/** What a call that proposes keeps for its card, and what became of it once approved. */
export type RoutineDetails = { routine: RoutineProposal; decided?: CarriedOut };

/** What a proposal does. */
export const actionOf = (proposal: RoutineProposal) => proposal.action ?? "create";

/** The proposal a card's result carries, read with care: whatever is not one is no card to decide on. */
export function routineProposalOf(details: unknown): RoutineProposal | undefined {
	const proposal = (details as Partial<RoutineDetails> | undefined)?.routine;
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

/** A decision on a proposed routine: what the card did, whether the person approved it, and what became of it. */
export type RoutineOutcome = CarriedOut & {
	action: NonNullable<RoutineProposal["action"]>;
	approved: boolean;
	title: string;
};

/**
 * What became of the proposal whose card kept `details`, `approved` or not; `over` once its call is. A call still under
 * way does what it was approved for. `undefined` for details that are no proposal's.
 */
export function routineOutcomeOf(details: unknown, approved: boolean, over: boolean): RoutineOutcome | undefined {
	const proposal = routineProposalOf(details);
	if (proposal === undefined) {
		return undefined;
	}
	const { decided } = details as RoutineDetails;
	const outcome = { action: actionOf(proposal), approved, title: proposal.title };
	const underWay = over ? {} : { routine: proposal.id ?? 0 };
	return approved ? { ...outcome, ...(decided ?? underWay) } : outcome;
}

/**
 * A run's first message: its routine, by id and as it was then, when it was due, whose it is, and who asked for it
 * when someone ran it now.
 */
export type RoutineMessageData = {
	routine: number;
	title: string;
	prompt: string;
	rule: Rule;
	due: number;
	family: boolean;
	by?: string;
};
