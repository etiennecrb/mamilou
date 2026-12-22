// The Scheduled page (`/scheduled`), which lists the reader's schedules (`agent/schedules.ts`) and then the family's,
// each with its latest runs and a menu that runs it now, pauses it, mutes the family's for the reader, edits it in
// place (`schedule-form.tsx`) or deletes it. A project's page lists its own the same way. There is no New: Mamilou
// proposes them (`schedule-card.tsx`), as she starts notes.

import type { Child } from "hono/jsx";
import type { ModelPicker } from "../agent/model-choice.ts";
import type { Rule } from "../agent/schedule-rules.ts";
import type { Run, Schedule } from "../agent/schedules.ts";
import type { ScheduleItem } from "../agent/scheduling.ts";
import { type Language, type MessageKey, t } from "../i18n.ts";
import { dateFormat, weekdayName } from "./dates.ts";
import { EmptyState } from "./empty.tsx";
import { Fold } from "./fold.tsx";
import { ErrorAlert } from "./form.tsx";
import {
	ArchiveIcon,
	ArchiveRestoreIcon,
	BellIcon,
	BellOffIcon,
	ClockIcon,
	PauseIcon,
	PencilIcon,
	PlayIcon,
	TrashIcon,
	UsersIcon,
} from "./icons.tsx";
import { ActionsMenu } from "./menu.tsx";
import { scheduleEntry, several } from "./schedule-entry.tsx";
import { ruleWords, shortDay, timeWords, whenWords } from "./schedule-words.ts";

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
