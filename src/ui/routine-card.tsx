// Routines in a conversation (`routines.ts`): the card a proposal shows in its turn, the person's decision on
// it, and a run's first message.

import type { ToolCall } from "@earendil-works/pi-ai";
import type { Child } from "hono/jsx";
import type { ModelPicker } from "../extensions/conversations/model-choice.ts";
import { nextDue, type Rule } from "../extensions/routines/routine-rules.ts";
import {
	actionOf,
	type RoutineDecisionData,
	type RoutineMessageData,
	type RoutineProposal,
} from "../extensions/routines/routines.ts";
import { type MessageKey, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { ChangeRecord, DecisionCard } from "./card.tsx";
import { ClockIcon, FolderIcon, UsersIcon } from "./icons.tsx";
import { RelayedBubble, type Waiting } from "./message.tsx";
import { EntrySelect, several } from "./routine-entry.tsx";
import { ruleWords, whenWords } from "./routine-words.ts";

/** What a routine card needs beyond its proposal. */
type RoutineDraw = {
	/** Where a decision goes, while the card takes one. */
	post?: string;
	answer?: RoutineDecisionData;
	/** Whether the conversation used web tools before the proposal: what it read there may be what asks. */
	web: boolean;
	/** The time now, from which an open card counts the next runs. */
	now?: number;
	/** The entries of MODELS, and the conversation's, which a new routine runs on unless they choose another. */
	models?: ModelPicker;
};

/** How many of a proposed routine's next runs its open card lists. */
const RUNS_SHOWN = 3;

/** The next `count` times `rule` would run after `now`, fewer when it ends sooner. */
function nextRuns(rule: Rule, now: number, timeZone: string, count = RUNS_SHOWN): number[] {
	const runs: number[] = [];
	let after = now;
	while (runs.length < count) {
		const next = nextDue(rule, after, timeZone);
		if (next === undefined) {
			break;
		}
		runs.push(next);
		after = next;
	}
	return runs;
}

/** A value a change card shows: as it was, struck through, before what it becomes, when the two differ. */
function changed(before: string | undefined, after: string): Child {
	return before === undefined || before === after ? (
		after
	) : (
		<>
			<del>{before}</del> {after}
		</>
	);
}

/**
 * The rows a card shows of a proposed routine: its name, when it runs and next runs, and its project; for a change,
 * what each was where it differs. An open card lists the next few runs (`runs`); a record, the first it had.
 */
function ProposalFields({
	proposal,
	runs,
	language,
	timeZone,
}: {
	proposal: RoutineProposal;
	runs?: readonly number[];
	language: Language;
	timeZone: string;
}) {
	const { before, next } = proposal;
	const action = actionOf(proposal);
	const when =
		next === undefined || action === "delete" || runs !== undefined ? undefined : whenWords(next, language, timeZone);
	return (
		<dl class="calendar-event">
			<div>
				<dt>{t(language, "routineName")}</dt>
				<dd>{changed(before?.title, proposal.title)}</dd>
			</div>
			<div>
				<dt>{t(language, "calendarWhen")}</dt>
				<dd>
					{changed(
						before === undefined ? undefined : ruleWords(before.rule, language, timeZone),
						ruleWords(proposal.rule, language, timeZone),
					)}
					{when !== undefined &&
						proposal.rule.repeat !== "once" &&
						` · ${t(language, action === "create" ? "routineFirstRun" : "routineNext", { when })}`}
				</dd>
			</div>
			{runs !== undefined && runs.length > 0 && (
				<div>
					<dt>{t(language, "routineNextRuns")}</dt>
					<dd>
						<ul class="routine-next-runs">
							{runs.map((at) => (
								<li>{whenWords(at, language, timeZone)}</li>
							))}
						</ul>
					</dd>
				</div>
			)}
			{proposal.project !== undefined && (
				<div>
					<dt>{t(language, "routineProject")}</dt>
					<dd>{proposal.project.title}</dd>
				</div>
			)}
		</dl>
	);
}

/** The prompt a card shows, whole; a change's as it was too, struck through, when it changes. */
function ProposalPrompt({ proposal }: { proposal: RoutineProposal }) {
	const before = proposal.before?.prompt;
	return (
		<>
			{before !== undefined && before !== proposal.prompt && (
				<p class="routine-proposed-prompt">
					<del>{before}</del>
				</p>
			)}
			<p class="routine-proposed-prompt">{proposal.prompt}</p>
		</>
	);
}

/** Whose a new routine is, on its card: theirs or the family's, to choose, unless its project decides. */
function ProposalWhose({ proposal, language }: { proposal: RoutineProposal; language: Language }) {
	if (proposal.project !== undefined) {
		return (
			<p class="note-whose">
				{proposal.project.family ? <UsersIcon /> : <FolderIcon />}
				{t(language, "routineInProject", { title: proposal.project.title })}
			</p>
		);
	}
	return (
		<div class="choice-chips" role="radiogroup" aria-label={t(language, "routineFor")}>
			<span class="choice-chips-label">{t(language, "routineFor")}</span>
			<span class="segmented">
				<label>
					<input type="radio" name="family" value="" checked={!proposal.family} />
					{t(language, "routineForYou")}
				</label>
				<label>
					<input type="radio" name="family" value="1" checked={proposal.family} />
					{t(language, "routineForFamily")}
				</label>
			</span>
		</div>
	);
}

/**
 * On a new routine's card, the entry of MODELS its runs answer with: the conversation's as the card was drawn, its
 * name posted even when left so, since a choice made in the composer since does not draw the card again; for a
 * conversation that follows `default`, an empty value, which makes the task follow it too.
 */
function ProposalModel({ id, models, language }: { id: string; models: ModelPicker; language: Language }) {
	const { current, missing } = models;
	const follows = missing === undefined && models.options.some((option) => option.default && option.name === current);
	return (
		<div class="flex flex-wrap items-center gap-2 text-sm">
			<label class="text-muted-foreground" for={id}>
				{t(language, "routineModel")}
			</label>
			<EntrySelect
				id={id}
				models={models}
				selected={missing ?? current}
				gone={missing}
				posted={(name) => (follows && name === current ? "" : name)}
				compact
				language={language}
			/>
		</div>
	);
}

const HEADINGS: Record<NonNullable<RoutineProposal["action"]>, MessageKey> = {
	create: "routineProposeTitle",
	update: "routineChangeTitle",
	delete: "routineDeleteTitle",
};

/**
 * A proposed routine, or a change to one, or deleting one, as a card in its turn: its name, when it runs, the whole
 * prompt, a change's former values struck through, and for a new one whose it is, the person's or the family's, which
 * they choose unless its project decides, and with several entries of MODELS the one its runs answer with. Once
 * decided, or followed by another message, it stays as a record: done, with a link to the page, or not.
 */
export function RoutineCard({
	call,
	proposal,
	draw,
	language,
	timeZone,
}: {
	call: ToolCall;
	proposal: RoutineProposal;
	draw: RoutineDraw;
	language: Language;
	timeZone: string;
}) {
	const id = `routine-decision-${call.id}`;
	const action = actionOf(proposal);
	const heading = t(language, HEADINGS[action]);
	if (draw.post === undefined) {
		const done = draw.answer !== undefined && routineDecisionDone(draw.answer);
		const what = (
			<>
				<ProposalFields proposal={proposal} language={language} timeZone={timeZone} />
				{done && action !== "delete" && (
					<a class="calendar-link" href="/scheduled">
						{t(language, "routineOpen")}
					</a>
				)}
			</>
		);
		return <ChangeRecord id={id} title={heading} changes={[{ done, what }]} />;
	}
	return (
		<DecisionCard
			id={id}
			kind="calendar"
			call={call.id}
			post={draw.post}
			title={heading}
			hint={t(language, action === "create" ? "routineHint" : "routineChangeHint")}
			web={draw.web}
			refuse={{ value: "refuse", label: t(language, action === "create" ? "routineRefuse" : "routineKeep") }}
			approve={{ value: "approve", label: t(language, APPROVE[action]) }}
			destructive={action === "delete"}
			language={language}
		>
			<div class="calendar-one space-y-3">
				<ProposalFields
					proposal={proposal}
					runs={
						action === "delete" || proposal.rule.repeat === "once"
							? undefined
							: nextRuns(proposal.rule, draw.now ?? Date.now(), timeZone)
					}
					language={language}
					timeZone={timeZone}
				/>
				<ProposalPrompt proposal={proposal} />
			</div>
			{action === "create" && <ProposalWhose proposal={proposal} language={language} />}
			{action === "create" && several(draw.models) && (
				<ProposalModel id={`${id}-entry`} models={draw.models} language={language} />
			)}
		</DecisionCard>
	);
}

const APPROVE: Record<NonNullable<RoutineProposal["action"]>, MessageKey> = {
	create: "routineApprove",
	update: "routineChange",
	delete: "delete",
};

/** Whether a decision did what its card proposed: approved, and made. */
function routineDecisionDone(data: RoutineDecisionData): boolean {
	return data.approved && data.missed === undefined && data.routine !== undefined;
}

const DECISIONS: Record<NonNullable<RoutineProposal["action"]>, [MessageKey, MessageKey]> = {
	create: ["routineApproved", "routineRefused"],
	update: ["routineChangedLine", "routineNotChanged"],
	delete: ["routineDeletedLine", "routineNotDeleted"],
};

/** The person's decision on a proposed routine, in their bubble. */
export function routineDecisionLine(data: RoutineDecisionData, language: Language): string {
	if (data.approved && data.missed !== undefined) {
		return t(language, "routineMissed", { title: data.title });
	}
	const [done, refused] = DECISIONS[data.action ?? "create"];
	return t(language, routineDecisionDone(data) ? done : refused, { title: data.title });
}

/**
 * A run's first message, where the person's would be: which routine sent it, or who ran it now, over its prompt.
 * `by` is the name of who ran it now.
 */
export function RoutineBubble({
	data,
	by,
	queued,
	language,
}: {
	data: RoutineMessageData;
	by?: string;
	queued?: Waiting;
	language: Language;
}) {
	return (
		<RelayedBubble
			icon={<ClockIcon />}
			from={
				by === undefined
					? t(language, "routineBubble", { title: data.title })
					: t(language, "routineBubbleBy", { title: data.title, name: by })
			}
			text={data.prompt}
			queued={queued}
			language={language}
		/>
	);
}
