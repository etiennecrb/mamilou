// Scheduled tasks as the interface shows them (`agent/schedules.ts`): the card a proposal shows in its turn, a run's
// first message, and the Scheduled page (`/scheduled`), which lists the reader's schedules and then the family's, each
// with its latest runs and a menu that runs it now, pauses it, mutes the family's for the reader, edits it in place or
// deletes it. A project's page lists its own the same way. There is no New: Mamilou proposes them, as she starts notes.

import type { ToolCall } from "@earendil-works/pi-ai";
import type { Child } from "hono/jsx";
import type { ModelPicker } from "../agent/model-choice.ts";
import {
	actionOf,
	nextDue,
	PROMPT_MAX,
	REPEATS,
	type Rule,
	type Run,
	type Schedule,
	type ScheduledData,
	type ScheduleProposal,
	type SchedulingData,
	TITLE_MAX,
	WEEKDAYS,
} from "../agent/schedules.ts";
import type { ScheduleItem } from "../agent/scheduling.ts";
import { localDay } from "../agent/zone.ts";
import { type Language, locale, type MessageKey, t } from "../i18n.ts";
import { ChangeRecord, DecisionCard } from "./card.tsx";
import { dateFormat, wallDay, weekdayName } from "./dates.ts";
import { EmptyState } from "./empty.tsx";
import { Fold } from "./fold.tsx";
import { EditFooter, ErrorAlert, Field } from "./form.tsx";
import {
	ArchiveIcon,
	ArchiveRestoreIcon,
	BellIcon,
	BellOffIcon,
	ClockIcon,
	FolderIcon,
	PauseIcon,
	PencilIcon,
	PlayIcon,
	TrashIcon,
	UsersIcon,
} from "./icons.tsx";
import { ActionsMenu } from "./menu.tsx";
import { RelayedBubble, type Waiting } from "./message.tsx";

/** A local `HH:MM` as the person's language writes it. */
function timeWords(time: string, language: Language): string {
	return dateFormat(language, { hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(
		new Date(`1970-01-01T${time}:00Z`),
	);
}

/** An instant as the family's local day and time, without the year: "Mon 11 Jan, 07:30". */
function whenWords(at: number, language: Language, timeZone: string): string {
	return dateFormat(language, {
		weekday: "short",
		day: "numeric",
		month: "short",
		hour: "2-digit",
		minute: "2-digit",
		timeZone,
	}).format(at);
}

/** A local day as a span says it, its year only when it is not this one in the family's `timeZone`: "Sun 15 Nov". */
function shortDay(day: string, language: Language, timeZone: string): string {
	const thisYear = localDay(Date.now(), timeZone).slice(0, 4) === day.slice(0, 4);
	return dateFormat(language, {
		weekday: "short",
		day: "numeric",
		month: "short",
		...(thisYear ? {} : { year: "numeric" }),
		timeZone: "UTC",
	}).format(new Date(`${day}T00:00:00Z`));
}

/** When a monthly rule runs, in words: its day, French's first of the month written its own way, or the last. */
function monthlyWords(day: number | "last", time: string, language: Language): string {
	switch (day) {
		case "last":
			return t(language, "ruleMonthlyLast", { time });
		case 1:
			return t(language, "ruleMonthlyFirst", { time });
		default:
			return t(language, "ruleMonthly", { day, time });
	}
}

/**
 * When a rule runs, in words: "Every weekday at 07:30", and the days it runs between when it says so, as the family's
 * `timeZone` has them.
 */
export function ruleWords(rule: Rule, language: Language, timeZone: string): string {
	const time = timeWords(rule.time, language);
	let words: string;
	switch (rule.repeat) {
		case "once":
			return t(language, "ruleOnce", { date: wallDay(rule.date, language), time });
		case "daily":
			words = t(language, "ruleDaily", { time });
			break;
		case "weekly": {
			if (rule.days.join() === "1,2,3,4,5") {
				words = t(language, "ruleWeekdays", { time });
				break;
			}
			const names = rule.days.map((day) => weekdayName(day, language, "long"));
			const days = new Intl.ListFormat(locale(language), { type: "conjunction" }).format(names);
			words = t(language, "ruleWeekly", { days, time });
			break;
		}
		case "monthly":
			words = monthlyWords(rule.day, time, language);
	}
	const from = rule.from === undefined ? undefined : shortDay(rule.from, language, timeZone);
	const until = rule.until === undefined ? undefined : shortDay(rule.until, language, timeZone);
	if (from !== undefined && until !== undefined) {
		return `${words}${t(language, "spanFromUntil", { from, until })}`;
	}
	if (from !== undefined) {
		return `${words}${t(language, "spanFrom", { from })}`;
	}
	return until === undefined ? words : `${words}${t(language, "spanUntil", { until })}`;
}

// --- In a conversation ---------------------------------------------------------------------------------------------

/** What a schedule card needs beyond its proposal. */
type ScheduleDraw = {
	/** Where a decision goes, while the card takes one. */
	post?: string;
	answer?: SchedulingData;
	/** Whether the conversation used web tools before the proposal: what it read there may be what asks. */
	web: boolean;
	/** The time now, from which an open card counts the next runs. */
	now?: number;
	/** The entries of MODELS, and the conversation's, which a new schedule runs on unless they choose another. */
	models?: ModelPicker;
};

/** How many of a proposed schedule's next runs its open card lists. */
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
 * The rows a card shows of a proposed schedule: its name, when it runs and next runs, and its project; for a change,
 * what each was where it differs. An open card lists the next few runs (`runs`); a record, the first it had.
 */
function ProposalFields({
	proposal,
	runs,
	language,
	timeZone,
}: {
	proposal: ScheduleProposal;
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
				<dt>{t(language, "scheduleName")}</dt>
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
						` · ${t(language, action === "create" ? "scheduleFirstRun" : "scheduleNext", { when })}`}
				</dd>
			</div>
			{runs !== undefined && runs.length > 0 && (
				<div>
					<dt>{t(language, "scheduleNextRuns")}</dt>
					<dd>
						<ul class="schedule-next-runs">
							{runs.map((at) => (
								<li>{whenWords(at, language, timeZone)}</li>
							))}
						</ul>
					</dd>
				</div>
			)}
			{proposal.project !== undefined && (
				<div>
					<dt>{t(language, "scheduleProject")}</dt>
					<dd>{proposal.project.title}</dd>
				</div>
			)}
		</dl>
	);
}

/** The prompt a card shows, whole; a change's as it was too, struck through, when it changes. */
function ProposalPrompt({ proposal }: { proposal: ScheduleProposal }) {
	const before = proposal.before?.prompt;
	return (
		<>
			{before !== undefined && before !== proposal.prompt && (
				<p class="schedule-proposed-prompt">
					<del>{before}</del>
				</p>
			)}
			<p class="schedule-proposed-prompt">{proposal.prompt}</p>
		</>
	);
}

/** Whose a new schedule is, on its card: theirs or the family's, to choose, unless its project decides. */
function ProposalWhose({ proposal, language }: { proposal: ScheduleProposal; language: Language }) {
	if (proposal.project !== undefined) {
		return (
			<p class="note-whose">
				{proposal.project.family ? <UsersIcon /> : <FolderIcon />}
				{t(language, "scheduleInProject", { title: proposal.project.title })}
			</p>
		);
	}
	return (
		<div class="schedule-chips" role="radiogroup" aria-label={t(language, "scheduleFor")}>
			<span class="schedule-chips-label">{t(language, "scheduleFor")}</span>
			<span class="segmented">
				<label>
					<input type="radio" name="family" value="" checked={!proposal.family} />
					{t(language, "scheduleForYou")}
				</label>
				<label>
					<input type="radio" name="family" value="1" checked={proposal.family} />
					{t(language, "scheduleForFamily")}
				</label>
			</span>
		</div>
	);
}

/** Whether `models` offer a choice: with a single entry, nothing shows one. */
const several = (models: ModelPicker | undefined): models is ModelPicker => (models?.options.length ?? 0) > 1;

/**
 * The entry of MODELS a schedule's runs answer with, as `models` resolve name `entry`: itself, or the default when
 * there is none or MODELS no longer has it (`missing`).
 */
function scheduleEntry(models: ModelPicker, entry: string | undefined): { current: string; missing?: string } {
	if (entry === undefined || models.options.some((option) => option.name === entry)) {
		return { current: entry ?? models.current };
	}
	return { current: models.current, missing: entry };
}

/**
 * A menu of the entries of MODELS, `selected` selected, each posting the value `posted` gives its name: an empty value
 * changes nothing. `gone`, a name MODELS no longer has, comes first, said to be no longer offered.
 */
function EntrySelect({
	id,
	models,
	selected,
	gone,
	posted,
	compact,
	language,
}: {
	id: string;
	models: ModelPicker;
	selected: string;
	gone?: string;
	posted: (name: string) => string;
	/** As high as the card's other choices. */
	compact?: boolean;
	language: Language;
}) {
	const names = [...(gone === undefined ? [] : [gone]), ...models.options.map((option) => option.name)];
	return (
		<select class={compact === true ? "select h-8 w-auto" : "select w-auto"} id={id} name="entry">
			{names.map((name) => (
				<option value={posted(name)} selected={name === selected}>
					{name === gone ? t(language, "scheduleModelGoneOption", { name }) : name}
				</option>
			))}
		</select>
	);
}

/**
 * On a new schedule's card, the entry of MODELS its runs answer with: the conversation's as the card was drawn, its
 * name posted even when left so, since a choice made in the composer since does not draw the card again; for a
 * conversation that follows `default`, an empty value, which makes the task follow it too.
 */
function ProposalModel({ id, models, language }: { id: string; models: ModelPicker; language: Language }) {
	const { current, missing } = models;
	const follows = missing === undefined && models.options.some((option) => option.default && option.name === current);
	return (
		<div class="flex flex-wrap items-center gap-2 text-sm">
			<label class="text-muted-foreground" for={id}>
				{t(language, "scheduleModel")}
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

const HEADINGS: Record<NonNullable<ScheduleProposal["action"]>, MessageKey> = {
	create: "scheduleProposeTitle",
	update: "scheduleChangeTitle",
	delete: "scheduleDeleteTitle",
};

/**
 * A proposed schedule, or a change to one, or deleting one, as a card in its turn: its name, when it runs, the whole
 * prompt, a change's former values struck through, and for a new one whose it is, the person's or the family's, which
 * they choose unless its project decides, and with several entries of MODELS the one its runs answer with. Once
 * decided, or followed by another message, it stays as a record: done, with a link to the page, or not.
 */
export function ScheduleCard({
	call,
	proposal,
	draw,
	language,
	timeZone,
}: {
	call: ToolCall;
	proposal: ScheduleProposal;
	draw: ScheduleDraw;
	language: Language;
	timeZone: string;
}) {
	const id = `scheduling-${call.id}`;
	const action = actionOf(proposal);
	const heading = t(language, HEADINGS[action]);
	if (draw.post === undefined) {
		const done = draw.answer !== undefined && schedulingDone(draw.answer);
		const what = (
			<>
				<ProposalFields proposal={proposal} language={language} timeZone={timeZone} />
				{done && action !== "delete" && (
					<a class="calendar-link" href="/scheduled">
						{t(language, "scheduleOpen")}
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
			hint={t(language, action === "create" ? "scheduleHint" : "scheduleChangeHint")}
			web={draw.web}
			refuse={{ value: "refuse", label: t(language, action === "create" ? "scheduleRefuse" : "scheduleKeep") }}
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

const APPROVE: Record<NonNullable<ScheduleProposal["action"]>, MessageKey> = {
	create: "scheduleApprove",
	update: "scheduleChange",
	delete: "delete",
};

/** Whether a decision did what its card proposed: approved, and made. */
function schedulingDone(data: SchedulingData): boolean {
	return data.approved && data.missed === undefined && data.schedule !== undefined;
}

const DECISIONS: Record<NonNullable<ScheduleProposal["action"]>, [MessageKey, MessageKey]> = {
	create: ["scheduleApproved", "scheduleRefused"],
	update: ["scheduleChangedLine", "scheduleNotChanged"],
	delete: ["scheduleDeletedLine", "scheduleNotDeleted"],
};

/** The person's decision on a proposed schedule, in their bubble. */
export function schedulingLine(data: SchedulingData, language: Language): string {
	if (data.approved && data.missed !== undefined) {
		return t(language, "scheduleMissed", { title: data.title });
	}
	const [done, refused] = DECISIONS[data.action ?? "create"];
	return t(language, schedulingDone(data) ? done : refused, { title: data.title });
}

/**
 * A run's first message, where the person's would be: which schedule sent it, or who ran it now, over its prompt.
 * `by` is the name of who ran it now.
 */
export function ScheduledBubble({
	data,
	by,
	queued,
	language,
}: {
	data: ScheduledData;
	by?: string;
	queued?: Waiting;
	language: Language;
}) {
	return (
		<RelayedBubble
			icon={<ClockIcon />}
			from={
				by === undefined
					? t(language, "scheduledBubble", { title: data.title })
					: t(language, "scheduledBubbleBy", { title: data.title, name: by })
			}
			text={data.prompt}
			queued={queued}
			language={language}
		/>
	);
}

// --- The Scheduled page -------------------------------------------------------------------------------------------

/** What the page shows of the projects: their names, to label a schedule's and fill the form's list. */
export type ProjectOption = { id: number; title: string; archived: boolean };

/** What the rows of a schedule list need beyond the schedules. */
export type ScheduleListProps = {
	/** Who reads the page, whose mute a family schedule shows. */
	person: string;
	/** A person's name from their address. */
	names: (email: string) => string;
	projects: readonly ProjectOption[];
	/**
	 * The entries of MODELS, as a new chat's menu has them: with several, each row names the one its runs answer with.
	 */
	models?: ModelPicker;
	language: Language;
	timeZone: string;
};

/** What a run's line says by its state, and with its text when it left one. A skipped run's says when (`runText`). */
const RUN_LINES: Record<Exclude<Run["state"], "skipped">, [MessageKey, MessageKey?]> = {
	running: ["runRunning"],
	answered: ["runAnswered"],
	waiting: ["runWaiting", "runWaitingText"],
	quiet: ["runQuiet", "runQuietText"],
	failed: ["runFailed", "runFailedText"],
	stopped: ["runStopped"],
};

/** What a run's line says of how it went. */
function runText(run: Run, language: Language, timeZone: string): string {
	if (run.state === "skipped") {
		return t(language, "runSkipped", { time: whenWords(run.at, language, timeZone) });
	}
	if (run.state === "answered" && run.text !== undefined) {
		return run.text;
	}
	if (run.limit !== undefined) {
		return t(language, run.limit === "ceiling" ? "runCeiling" : "runCapped");
	}
	const [plain, withText] = RUN_LINES[run.state];
	return withText !== undefined && run.text !== undefined && run.text !== ""
		? t(language, withText, { text: run.text })
		: t(language, plain);
}

/** The latest runs of a schedule, each opening its conversation when it has one. */
function RunLines({
	runs,
	names,
	language,
	timeZone,
}: { runs: readonly Run[] } & Pick<ScheduleListProps, "names" | "language" | "timeZone">) {
	return (
		<ul class="schedule-runs">
			{runs.slice(0, 5).map((run) => {
				const line = (
					<>
						<span class="schedule-run-when">{whenWords(run.due, language, timeZone)}</span>
						<span class="schedule-run-text" data-state={run.state} data-limit={run.limit}>
							{runText(run, language, timeZone)}
							{run.by !== undefined && (
								<span class="schedule-run-by"> · {t(language, "runBy", { name: names(run.by) })}</span>
							)}
						</span>
					</>
				);
				return (
					<li>{run.conversation === undefined ? <div>{line}</div> : <a href={`/c/${run.conversation}`}>{line}</a>}</li>
				);
			})}
		</ul>
	);
}

/** Who set a family schedule up and last changed it, and when. */
function whoLine(schedule: Schedule, names: (email: string) => string, language: Language, timeZone: string): string {
	const day = dateFormat(language, { day: "numeric", month: "short", timeZone }).format(schedule.changedAt);
	return schedule.changedAt === schedule.setAt
		? t(language, "scheduleSetUp", { name: names(schedule.setBy), day })
		: t(language, "scheduleChanged", { name: names(schedule.setBy), changer: names(schedule.changedBy), day });
}

/**
 * A schedule's menu: run it now, pause or resume it, edit it, mute the family's for the reader, archive it, delete it.
 * An archived one's: bring it back, or delete it.
 */
function ScheduleMenu({ schedule, person, language }: { schedule: Schedule; person: string; language: Language }) {
	const id = `schedule-menu-${schedule.id}`;
	const label = t(language, "scheduleActions");
	const paused = schedule.paused === true;
	const archived = schedule.archived === true;
	const muted = (schedule.muted ?? []).includes(person);
	const post = (action: string) => `/scheduled/${schedule.id}/${action}`;
	return (
		<ActionsMenu id={id} menu={id} label={t(language, "threadActionsFor", { title: schedule.title })} tooltip={label}>
			{archived ? (
				<button type="button" role="menuitem" hx-post={post("unarchive")}>
					<ArchiveRestoreIcon />
					{t(language, "unarchive")}
				</button>
			) : (
				<>
					<button type="button" role="menuitem" hx-post={post("run")}>
						<PlayIcon />
						{t(language, "scheduleRunNow")}
					</button>
					<button type="button" role="menuitem" hx-post={post(paused ? "resume" : "pause")}>
						{paused ? <ClockIcon /> : <PauseIcon />}
						{t(language, paused ? "scheduleResume" : "schedulePause")}
					</button>
					<button
						type="button"
						role="menuitem"
						hx-get={`/scheduled/${schedule.id}/edit`}
						hx-target={`#schedule-${schedule.id}`}
						hx-swap="outerHTML"
					>
						<PencilIcon />
						{t(language, "edit")}
					</button>
					{schedule.owner === undefined && (
						<button type="button" role="menuitem" hx-post={post(muted ? "unmute" : "mute")}>
							{muted ? <BellIcon /> : <BellOffIcon />}
							{t(language, muted ? "scheduleUnmute" : "scheduleMute")}
						</button>
					)}
					<button type="button" role="menuitem" hx-post={post("archive")}>
						<ArchiveIcon />
						{t(language, "archive")}
					</button>
				</>
			)}
			{/* biome-ignore lint/a11y/noRedundantRoles: Basecoat styles the menu's separator by its role. */}
			<hr role="separator" />
			<button
				type="button"
				role="menuitem"
				data-variant="destructive"
				hx-post={post("delete")}
				hx-confirm={t(language, "scheduleDeleteQuestion", { title: schedule.title })}
				data-confirm-label={t(language, "delete")}
			>
				<TrashIcon />
				{t(language, "delete")}
			</button>
		</ActionsMenu>
	);
}

/** A rule's repeat under its time, as short as a column allows: "Every day", "Mon Wed", "Sun 15 Nov", "Every month". */
function repeatShort(rule: Rule, language: Language, timeZone: string): string {
	switch (rule.repeat) {
		case "once":
			return shortDay(rule.date, language, timeZone);
		case "daily":
			return t(language, "repeatDaily");
		case "weekly":
			return rule.days.map((day) => weekdayName(day, language, "short")).join(" ");
		case "monthly":
			return t(language, "repeatMonthly");
	}
}

/** The schedule that runs next, atop the page: its time large, its name and prompt, whose it is, and Run now. */
function NextUp({
	schedule,
	next,
	language,
	timeZone,
}: {
	schedule: Schedule;
	next: number;
	language: Language;
	timeZone: string;
}) {
	const day = dateFormat(language, { weekday: "long", day: "numeric", month: "long", timeZone }).format(next);
	const time = dateFormat(language, { hour: "2-digit", minute: "2-digit", timeZone }).format(next);
	return (
		<section class="schedule-next" aria-labelledby="schedule-next-title">
			<div>
				<p class="schedule-next-label">
					<ClockIcon />
					{t(language, "scheduleNextUp", { day })}
				</p>
				<p class="schedule-next-time">{time}</p>
			</div>
			<div class="min-w-0">
				<h2 id="schedule-next-title" class="schedule-next-title">
					{schedule.title}
				</h2>
				<p class="schedule-next-prompt">{schedule.prompt}</p>
				<p class="schedule-next-whose">
					{schedule.owner === undefined ? <UsersIcon /> : <ClockIcon />}
					{t(language, schedule.owner === undefined ? "scheduledFamilys" : "scheduledYours")}
				</p>
			</div>
			<button
				type="button"
				class="btn justify-self-start sm:justify-self-end"
				data-variant="outline"
				hx-post={`/scheduled/${schedule.id}/run`}
			>
				<PlayIcon />
				{t(language, "scheduleRunNow")}
			</button>
		</section>
	);
}

/** What a row says after a schedule's rule: when it next runs, or why it does not. */
function upcomingText(item: ScheduleItem, language: Language, timeZone: string): string | undefined {
	const { schedule, next } = item;
	if (schedule.archived === true) {
		return undefined;
	}
	if (schedule.paused === true) {
		const by = schedule.pausedBy;
		if (by === undefined) {
			return t(language, "schedulePausedLine");
		}
		const day = dateFormat(language, {
			weekday: "short",
			day: "numeric",
			month: "short",
			timeZone,
		}).format(by.at);
		return t(language, "schedulePausedByRun", { day, reason: by.reason });
	}
	return next === undefined
		? t(language, "scheduleEndedLine")
		: t(language, "scheduleNext", { when: whenWords(next, language, timeZone) });
}

/** Whether a schedule has no run to come, though nobody paused or archived it: its rule is over. */
function hasEnded({ schedule, next }: ScheduleItem): boolean {
	return schedule.paused !== true && schedule.archived !== true && next === undefined;
}

/** A word on the state a schedule is in, among its marks. */
function StateBadge({ children }: { children: Child }) {
	return (
		<span class="badge" data-variant="secondary">
			{children}
		</span>
	);
}

/**
 * A schedule's marks: its project, with several entries of MODELS the one its runs answer with, or its own said to be
 * no longer offered, and whether it is paused, ended, or muted by the reader. Nothing when it has none.
 */
function ScheduleMarks({
	item,
	person,
	projects,
	models,
	language,
}: { item: ScheduleItem } & Pick<ScheduleListProps, "person" | "projects" | "models" | "language">) {
	const { schedule } = item;
	const project = projects.find((candidate) => candidate.id === schedule.project);
	const entry = several(models) ? scheduleEntry(models, schedule.entry) : undefined;
	const states: MessageKey[] = [];
	if (schedule.paused === true) {
		states.push("schedulePaused");
	}
	if (hasEnded(item)) {
		states.push("scheduleEnded");
	}
	if (schedule.muted?.includes(person)) {
		states.push("scheduleMuted");
	}
	if (project === undefined && entry === undefined && states.length === 0) {
		return null;
	}
	return (
		<p class="schedule-marks">
			{project !== undefined && (
				<a class="badge" data-variant="outline" href={`/projects/${project.id}`}>
					{project.title}
				</a>
			)}
			{entry !== undefined && (
				<span class="badge" data-variant="outline" title={t(language, "scheduleModel")}>
					{entry.missing === undefined
						? entry.current
						: t(language, "scheduleModelGoneOption", { name: entry.missing })}
				</span>
			)}
			{states.map((state) => (
				<StateBadge>{t(language, state)}</StateBadge>
			))}
		</p>
	);
}

/** How a schedule's latest run went, with a dot of its state's colour. */
function LastRun({ run, language, timeZone }: { run: Run; language: Language; timeZone: string }) {
	return (
		<p class="schedule-last" data-state={run.state} data-limit={run.limit}>
			<span class="schedule-dot" aria-hidden="true" />
			<span class="schedule-last-text">
				{t(language, "scheduleLastRun", {
					when: whenWords(run.due, language, timeZone),
					how: runText(run, language, timeZone),
				})}
			</span>
		</p>
	);
}

/**
 * One schedule: its name beside its menu, which a long name never pushes to a line of its own, its marks under it, when
 * it runs, who set it up for the family's, its prompt folded, its runs.
 */
function ScheduleRow({ item, ...props }: { item: ScheduleItem } & ScheduleListProps) {
	const { schedule, runs } = item;
	const { person, names, language, timeZone } = props;
	const upcoming = upcomingText(item, language, timeZone);
	const latest = runs[0];
	return (
		<article
			class="schedule"
			id={`schedule-${schedule.id}`}
			data-paused={schedule.paused === true || hasEnded(item) ? "true" : undefined}
		>
			<p class="schedule-time">
				<span class="schedule-clock">{timeWords(schedule.rule.time, language)}</span>
				<span class="schedule-repeat">{repeatShort(schedule.rule, language, timeZone)}</span>
			</p>
			<div class="schedule-body">
				<header class="schedule-head">
					<h3 class="schedule-title">
						{schedule.owner === undefined && <UsersIcon />}
						<span>{schedule.title}</span>
					</h3>
					<ScheduleMenu schedule={schedule} person={person} language={language} />
				</header>
				<ScheduleMarks item={item} {...props} />
				<p class="schedule-when">
					{ruleWords(schedule.rule, language, timeZone)}
					{upcoming !== undefined && ` · ${upcoming}`}
				</p>
				{latest !== undefined && <LastRun run={latest} language={language} timeZone={timeZone} />}
				{schedule.owner === undefined && <p class="schedule-who">{whoLine(schedule, names, language, timeZone)}</p>}
				<Fold id={`schedule-prompt-${schedule.id}`} label={t(language, "schedulePrompt")} class="schedule-prompt">
					<p>{schedule.prompt}</p>
				</Fold>
				{runs.length > 0 && (
					<Fold id={`schedule-runs-${schedule.id}`} label={t(language, "scheduleRuns")} class="schedule-prompt">
						<RunLines runs={runs} names={names} language={language} timeZone={timeZone} />
					</Fold>
				)}
			</div>
		</article>
	);
}

/** Schedules as rows, in the order given. */
export function ScheduleList({ items, ...props }: { items: readonly ScheduleItem[] } & ScheduleListProps) {
	return (
		<div class="schedules">
			{items.map((item) => (
				<ScheduleRow item={item} {...props} />
			))}
		</div>
	);
}

/** The order of a list: the next to run first, then the paused and those with no run to come, by name. */
function soonestFirst(a: ScheduleItem, b: ScheduleItem): number {
	return (
		(a.next ?? Number.POSITIVE_INFINITY) - (b.next ?? Number.POSITIVE_INFINITY) ||
		a.schedule.title.localeCompare(b.schedule.title)
	);
}

/**
 * The Scheduled page's content, which its stream sends again as schedules and their runs change: the reader's own,
 * then the family's, each the next to run first, then the archived ones, folded; without any, how to ask Mamilou for
 * one.
 */
export function ScheduledView({
	items,
	error,
	...props
}: { items: readonly ScheduleItem[]; error?: string } & ScheduleListProps) {
	const kept = items.filter((item) => item.schedule.archived !== true);
	const yours = kept.filter((item) => item.schedule.owner !== undefined).sort(soonestFirst);
	const familys = kept.filter((item) => item.schedule.owner === undefined).sort(soonestFirst);
	const archived = items
		.filter((item) => item.schedule.archived === true)
		.sort((a, b) => a.schedule.title.localeCompare(b.schedule.title));
	const soonest = kept.filter((item) => item.schedule.paused !== true && item.next !== undefined).sort(soonestFirst)[0];
	return (
		<div class="notes">
			<ErrorAlert error={error} />
			{items.length === 0 && (
				<EmptyState
					icon={<ClockIcon />}
					text={t(props.language, "scheduledEmpty")}
					action={{ href: "/", label: t(props.language, "startConversation") }}
				/>
			)}
			{soonest?.next !== undefined && (
				<NextUp schedule={soonest.schedule} next={soonest.next} language={props.language} timeZone={props.timeZone} />
			)}
			{yours.length > 0 && (
				<section class="note-section" aria-labelledby="scheduled-yours">
					<h2 id="scheduled-yours" class="library-title">
						{t(props.language, "scheduledYours")}
					</h2>
					<ScheduleList items={yours} {...props} />
				</section>
			)}
			{familys.length > 0 && (
				<section class="note-section" aria-labelledby="scheduled-familys">
					<h2 id="scheduled-familys" class="library-title">
						<UsersIcon />
						{t(props.language, "scheduledFamilys")}
					</h2>
					<ScheduleList items={familys} {...props} />
				</section>
			)}
			{archived.length > 0 && (
				<Fold id="scheduled-archived" label={t(props.language, "scheduledArchived", { count: archived.length })}>
					<ScheduleList items={archived} {...props} />
				</Fold>
			)}
		</div>
	);
}

/** A schedule's entry of MODELS on its form: what its runs answer with, and when its own is gone, that it is. */
function EntryField({
	id,
	models,
	entry,
	picked,
	language,
}: {
	id: string;
	models: ModelPicker;
	entry: string | undefined;
	picked?: string;
	language: Language;
}) {
	const { current, missing } = scheduleEntry(models, entry);
	// What it has: a gone name listed as such, so saving the form as it was keeps it, and the default, by its name,
	// replaces it.
	const kept = missing ?? current;
	return (
		<Field id={id} label={t(language, "scheduleModel")}>
			<EntrySelect
				id={id}
				models={models}
				selected={picked ?? kept}
				gone={missing}
				posted={(name) => (name === kept ? "" : name)}
				language={language}
			/>
			{missing !== undefined && (
				<p class="text-sm text-muted-foreground">
					{t(language, "scheduleModelGone", { name: missing, entry: current })}
				</p>
			)}
		</Field>
	);
}

const REPEAT_LABELS: Record<Rule["repeat"], MessageKey> = {
	once: "repeatOnce",
	daily: "repeatDaily",
	weekly: "repeatWeekly",
	monthly: "repeatMonthly",
};

/**
 * A schedule being edited, in place of its row: its name and prompt, how it repeats, with the fields of that rule only
 * (app.css shows them by the choice), its time, its project and whose it is, which a project decides, and with several
 * entries of MODELS the one its runs answer with, saying so when its own is no longer offered. Saved, the page's
 * content comes back; refused, the form again with why. `cancel` fetches the page's content again.
 */
export function ScheduleForm({
	schedule,
	projects,
	models,
	entry,
	cancel,
	error,
	language,
	timeZone,
}: {
	schedule: Schedule;
	projects: readonly ProjectOption[];
	/** The entries of MODELS, offered when there are several. */
	models?: ModelPicker;
	/** The entry a refused save had chosen, when another than the schedule's. */
	entry?: string;
	cancel: string;
	error?: string;
	language: Language;
	timeZone: string;
}) {
	const { rule } = schedule;
	const field = (name: string) => `schedule-${schedule.id}-${name}`;
	const offered = projects.filter((project) => !project.archived || project.id === schedule.project);
	return (
		<article class="schedule schedule-form" id={`schedule-${schedule.id}`}>
			<form
				class="form"
				data-note-form
				hx-post={`/scheduled/${schedule.id}`}
				hx-target={`#schedule-${schedule.id}`}
				hx-swap="outerHTML"
			>
				<ErrorAlert error={error} />
				<Field id={field("title")} label={t(language, "scheduleName")}>
					<input
						class="input"
						id={field("title")}
						name="title"
						value={schedule.title}
						required
						maxlength={TITLE_MAX}
						autocomplete="off"
					/>
				</Field>
				<Field id={field("prompt")} label={t(language, "schedulePrompt")}>
					<textarea class="textarea" id={field("prompt")} name="prompt" rows={4} required maxlength={PROMPT_MAX}>
						{schedule.prompt}
					</textarea>
				</Field>
				<fieldset class="schedule-chips">
					<legend class="schedule-chips-label">{t(language, "scheduleRepeats")}</legend>
					{REPEATS.map((repeat) => (
						<label>
							<input type="radio" name="repeat" value={repeat} checked={rule.repeat === repeat} />
							{t(language, REPEAT_LABELS[repeat])}
						</label>
					))}
				</fieldset>
				<Field id={field("date")} label={t(language, "scheduleDate")} class="schedule-once">
					<input
						class="input w-auto"
						type="date"
						id={field("date")}
						name="date"
						value={rule.repeat === "once" ? rule.date : localDay(Date.now(), timeZone)}
					/>
				</Field>
				<fieldset class="schedule-weekly schedule-chips">
					<legend class="schedule-chips-label">{t(language, "scheduleDays")}</legend>
					{WEEKDAYS.map((day, index) => (
						<label>
							<input
								type="checkbox"
								name="days"
								value={day}
								checked={rule.repeat === "weekly" && rule.days.includes(index + 1)}
							/>
							{weekdayName(index + 1, language, "short")}
						</label>
					))}
				</fieldset>
				<Field id={field("day")} label={t(language, "scheduleDayOfMonth")} class="schedule-monthly">
					<select class="select w-auto" id={field("day")} name="day">
						{Array.from({ length: 28 }, (_, index) => index + 1).map((day) => (
							<option value={String(day)} selected={rule.repeat === "monthly" && rule.day === day}>
								{String(day)}
							</option>
						))}
						<option value="last" selected={rule.repeat === "monthly" && rule.day === "last"}>
							{t(language, "scheduleLastDay")}
						</option>
					</select>
				</Field>
				<div class="schedule-field schedule-span">
					<div class="schedule-span-days">
						<Field id={field("from")} label={t(language, "scheduleFrom")}>
							<input
								class="input w-auto"
								type="date"
								id={field("from")}
								name="from"
								value={rule.repeat === "once" ? undefined : rule.from}
							/>
						</Field>
						<Field id={field("until")} label={t(language, "scheduleUntil")}>
							<input
								class="input w-auto"
								type="date"
								id={field("until")}
								name="until"
								value={rule.repeat === "once" ? undefined : rule.until}
							/>
						</Field>
					</div>
					<p class="text-sm text-muted-foreground">{t(language, "scheduleSpanHint")}</p>
				</div>
				<Field id={field("time")} label={t(language, "scheduleAt")}>
					<input class="input w-auto" type="time" id={field("time")} name="time" value={rule.time} required />
				</Field>
				<Field id={field("project")} label={t(language, "scheduleProject")}>
					<select class="select w-auto" id={field("project")} name="project">
						<option value="" selected={schedule.project === undefined}>
							{t(language, "scheduleNoProject")}
						</option>
						{offered.map((project) => (
							<option value={String(project.id)} selected={project.id === schedule.project}>
								{project.title}
							</option>
						))}
					</select>
					<p class="schedule-project-hint text-sm text-muted-foreground">{t(language, "scheduleProjectHint")}</p>
				</Field>
				<fieldset class="schedule-whose schedule-chips">
					<legend class="schedule-chips-label">{t(language, "scheduleFor")}</legend>
					<label>
						<input type="radio" name="family" value="" checked={schedule.owner !== undefined} />
						{t(language, "scheduleForYou")}
					</label>
					<label>
						<input type="radio" name="family" value="1" checked={schedule.owner === undefined} />
						{t(language, "scheduleForFamily")}
					</label>
				</fieldset>
				{several(models) && (
					<EntryField id={field("entry")} models={models} entry={schedule.entry} picked={entry} language={language} />
				)}
				<EditFooter
					cancel={cancel}
					swap={{ "hx-target": "#notes-main", "hx-swap": "morph:innerHTML" }}
					language={language}
				/>
			</form>
		</article>
	);
}
