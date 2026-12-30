// The Scheduled page (`/scheduled`), which lists the reader's routines (`routines.ts`) and then the family's,
// each with its latest runs and a menu that runs it now, pauses it, mutes the family's for the reader, edits it in
// place (`routine-form.tsx`) or deletes it. A project's page lists its own the same way. There is no New: Mamilou
// proposes them (`routine-card.tsx`), as she starts notes.

import type { Child } from "hono/jsx";
import type { ModelPicker } from "../extensions/conversations/model-choice.ts";
import type { RoutineItem } from "../extensions/routines/routine-changes.ts";
import type { Rule } from "../extensions/routines/routine-rules.ts";
import type { Routine, Run } from "../extensions/routines/routines.ts";
import { type MessageKey, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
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
import { modelErrorText } from "./model-error.ts";
import { routineEntry, several } from "./routine-entry.tsx";
import { ruleWords, shortDay, timeWords, whenWords } from "./routine-words.ts";

/** What the page shows of the projects: their names, to label a routine's and fill the form's list. */
export type ProjectOption = { id: number; title: string; archived: boolean };

/** What the rows of a routine list need beyond the routines. */
export type RoutineListProps = {
	/** Who reads the page, whose mute a family routine shows. */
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
	if (withText === undefined || run.text === undefined || run.text === "") {
		return t(language, plain);
	}
	return t(language, withText, { text: run.state === "failed" ? modelErrorText(language, run.text) : run.text });
}

/** The latest runs of a routine, each opening its conversation when it has one. */
function RunLines({
	runs,
	names,
	language,
	timeZone,
}: { runs: readonly Run[] } & Pick<RoutineListProps, "names" | "language" | "timeZone">) {
	return (
		<ul class="routine-runs">
			{runs.slice(0, 5).map((run) => {
				const line = (
					<>
						<span class="routine-run-when">{whenWords(run.due, language, timeZone)}</span>
						<span class="routine-run-text" data-state={run.state} data-limit={run.limit}>
							{runText(run, language, timeZone)}
							{run.by !== undefined && (
								<span class="routine-run-by"> · {t(language, "runBy", { name: names(run.by) })}</span>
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

/** Who set a family routine up and last changed it, and when. */
function whoLine(routine: Routine, names: (email: string) => string, language: Language, timeZone: string): string {
	const day = dateFormat(language, { day: "numeric", month: "short", timeZone }).format(routine.changedAt);
	return routine.changedAt === routine.setAt
		? t(language, "routineSetUp", { name: names(routine.setBy), day })
		: t(language, "routineChanged", { name: names(routine.setBy), changer: names(routine.changedBy), day });
}

/**
 * A routine's menu: run it now, pause or resume it, edit it, mute the family's for the reader, archive it, delete it.
 * An archived one's: bring it back, or delete it.
 */
function RoutineMenu({ routine, person, language }: { routine: Routine; person: string; language: Language }) {
	const id = `routine-menu-${routine.id}`;
	const label = t(language, "routineActions");
	const paused = routine.paused === true;
	const archived = routine.archived === true;
	const muted = (routine.muted ?? []).includes(person);
	const post = (action: string) => `/scheduled/${routine.id}/${action}`;
	return (
		<ActionsMenu id={id} menu={id} label={t(language, "threadActionsFor", { title: routine.title })} tooltip={label}>
			{archived ? (
				<button type="button" role="menuitem" hx-post={post("unarchive")}>
					<ArchiveRestoreIcon />
					{t(language, "unarchive")}
				</button>
			) : (
				<>
					<button type="button" role="menuitem" hx-post={post("run")}>
						<PlayIcon />
						{t(language, "routineRunNow")}
					</button>
					<button type="button" role="menuitem" hx-post={post(paused ? "resume" : "pause")}>
						{paused ? <ClockIcon /> : <PauseIcon />}
						{t(language, paused ? "routineResume" : "routinePause")}
					</button>
					<button
						type="button"
						role="menuitem"
						hx-get={`/scheduled/${routine.id}/edit`}
						hx-target={`#schedule-${routine.id}`}
						hx-swap="outerHTML"
					>
						<PencilIcon />
						{t(language, "edit")}
					</button>
					{routine.owner === undefined && (
						<button type="button" role="menuitem" hx-post={post(muted ? "unmute" : "mute")}>
							{muted ? <BellIcon /> : <BellOffIcon />}
							{t(language, muted ? "routineUnmute" : "routineMute")}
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
				hx-confirm={t(language, "routineDeleteQuestion", { title: routine.title })}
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

/** The routine that runs next, atop the page: its time large, its name and prompt, whose it is, and Run now. */
function NextUp({
	routine,
	next,
	language,
	timeZone,
}: {
	routine: Routine;
	next: number;
	language: Language;
	timeZone: string;
}) {
	const day = dateFormat(language, { weekday: "long", day: "numeric", month: "long", timeZone }).format(next);
	const time = dateFormat(language, { hour: "2-digit", minute: "2-digit", timeZone }).format(next);
	return (
		<section class="routine-next" aria-labelledby="routine-next-title">
			<div>
				<p class="routine-next-label">
					<ClockIcon />
					{t(language, "routineNextUp", { day })}
				</p>
				<p class="routine-next-time">{time}</p>
			</div>
			<div class="min-w-0">
				<h2 id="routine-next-title" class="routine-next-title">
					{routine.title}
				</h2>
				<p class="routine-next-prompt">{routine.prompt}</p>
				<p class="routine-next-whose">
					{routine.owner === undefined ? <UsersIcon /> : <ClockIcon />}
					{t(language, routine.owner === undefined ? "routinesFamilys" : "routinesYours")}
				</p>
			</div>
			<button
				type="button"
				class="btn justify-self-start sm:justify-self-end"
				data-variant="outline"
				hx-post={`/scheduled/${routine.id}/run`}
			>
				<PlayIcon />
				{t(language, "routineRunNow")}
			</button>
		</section>
	);
}

/** What a row says after a routine's rule: when it next runs, or why it does not. */
function upcomingText(item: RoutineItem, language: Language, timeZone: string): string | undefined {
	const { routine, next } = item;
	if (routine.archived === true) {
		return undefined;
	}
	if (routine.paused === true) {
		const by = routine.pausedBy;
		if (by === undefined) {
			return t(language, "routinePausedLine");
		}
		const day = dateFormat(language, {
			weekday: "short",
			day: "numeric",
			month: "short",
			timeZone,
		}).format(by.at);
		return t(language, "routinePausedByRun", { day, reason: by.reason });
	}
	return next === undefined
		? t(language, "routineEndedLine")
		: t(language, "routineNext", { when: whenWords(next, language, timeZone) });
}

/** Whether a routine has no run to come, though nobody paused or archived it: its rule is over. */
function hasEnded({ routine, next }: RoutineItem): boolean {
	return routine.paused !== true && routine.archived !== true && next === undefined;
}

/** A word on the state a routine is in, among its marks. */
function StateBadge({ children }: { children: Child }) {
	return (
		<span class="badge" data-variant="secondary">
			{children}
		</span>
	);
}

/**
 * A routine's marks: its project, with several entries of MODELS the one its runs answer with, or its own said to be
 * no longer offered, and whether it is paused, ended, or muted by the reader. Nothing when it has none.
 */
function RoutineMarks({
	item,
	person,
	projects,
	models,
	language,
}: { item: RoutineItem } & Pick<RoutineListProps, "person" | "projects" | "models" | "language">) {
	const { routine } = item;
	const project = projects.find((candidate) => candidate.id === routine.project);
	const entry = several(models) ? routineEntry(models, routine.entry) : undefined;
	const states: MessageKey[] = [];
	if (routine.paused === true) {
		states.push("routinePaused");
	}
	if (hasEnded(item)) {
		states.push("routineEnded");
	}
	if (routine.muted?.includes(person)) {
		states.push("routineMuted");
	}
	if (project === undefined && entry === undefined && states.length === 0) {
		return null;
	}
	return (
		<p class="routine-marks">
			{project !== undefined && (
				<a class="badge" data-variant="outline" href={`/projects/${project.id}`}>
					{project.title}
				</a>
			)}
			{entry !== undefined && (
				<span class="badge" data-variant="outline" title={t(language, "routineModel")}>
					{entry.missing === undefined ? entry.current : t(language, "routineModelGoneOption", { name: entry.missing })}
				</span>
			)}
			{states.map((state) => (
				<StateBadge>{t(language, state)}</StateBadge>
			))}
		</p>
	);
}

/** How a routine's latest run went, with a dot of its state's colour. */
function LastRun({ run, language, timeZone }: { run: Run; language: Language; timeZone: string }) {
	return (
		<p class="routine-last" data-state={run.state} data-limit={run.limit}>
			<span class="routine-dot" aria-hidden="true" />
			<span class="routine-last-text">
				{t(language, "routineLastRun", {
					when: whenWords(run.due, language, timeZone),
					how: runText(run, language, timeZone),
				})}
			</span>
		</p>
	);
}

/**
 * One routine: its name beside its menu, which a long name never pushes to a line of its own, its marks under it, when
 * it runs, who set it up for the family's, its prompt folded, its runs.
 */
function RoutineRow({ item, ...props }: { item: RoutineItem } & RoutineListProps) {
	const { routine, runs } = item;
	const { person, names, language, timeZone } = props;
	const upcoming = upcomingText(item, language, timeZone);
	const latest = runs[0];
	return (
		<article
			class="routine"
			id={`schedule-${routine.id}`}
			data-paused={routine.paused === true || hasEnded(item) ? "true" : undefined}
		>
			<p class="routine-time">
				<span class="routine-clock">{timeWords(routine.rule.time, language)}</span>
				<span class="routine-repeat">{repeatShort(routine.rule, language, timeZone)}</span>
			</p>
			<div class="routine-body">
				<header class="routine-head">
					<h3 class="routine-title">
						{routine.owner === undefined && <UsersIcon />}
						<span>{routine.title}</span>
					</h3>
					<RoutineMenu routine={routine} person={person} language={language} />
				</header>
				<RoutineMarks item={item} {...props} />
				<p class="routine-when">
					{ruleWords(routine.rule, language, timeZone)}
					{upcoming !== undefined && ` · ${upcoming}`}
				</p>
				{latest !== undefined && <LastRun run={latest} language={language} timeZone={timeZone} />}
				{routine.owner === undefined && <p class="routine-who">{whoLine(routine, names, language, timeZone)}</p>}
				<Fold id={`routine-prompt-${routine.id}`} label={t(language, "routinePrompt")} class="routine-prompt">
					<p>{routine.prompt}</p>
				</Fold>
				{runs.length > 0 && (
					<Fold id={`routine-runs-${routine.id}`} label={t(language, "routineRuns")} class="routine-prompt">
						<RunLines runs={runs} names={names} language={language} timeZone={timeZone} />
					</Fold>
				)}
			</div>
		</article>
	);
}

/** Routines as rows, in the order given. */
export function RoutineList({ items, ...props }: { items: readonly RoutineItem[] } & RoutineListProps) {
	return (
		<div class="routines">
			{items.map((item) => (
				<RoutineRow item={item} {...props} />
			))}
		</div>
	);
}

/** The order of a list: the next to run first, then the paused and those with no run to come, by name. */
function soonestFirst(a: RoutineItem, b: RoutineItem): number {
	return (
		(a.next ?? Number.POSITIVE_INFINITY) - (b.next ?? Number.POSITIVE_INFINITY) ||
		a.routine.title.localeCompare(b.routine.title)
	);
}

/**
 * The Scheduled page's content, which its stream sends again as routines and their runs change: the reader's own,
 * then the family's, each the next to run first, then the archived ones, folded; without any, how to ask Mamilou for
 * one.
 */
export function RoutinesView({
	items,
	error,
	...props
}: { items: readonly RoutineItem[]; error?: string } & RoutineListProps) {
	const kept = items.filter((item) => item.routine.archived !== true);
	const yours = kept.filter((item) => item.routine.owner !== undefined).sort(soonestFirst);
	const familys = kept.filter((item) => item.routine.owner === undefined).sort(soonestFirst);
	const archived = items
		.filter((item) => item.routine.archived === true)
		.sort((a, b) => a.routine.title.localeCompare(b.routine.title));
	const soonest = kept.filter((item) => item.routine.paused !== true && item.next !== undefined).sort(soonestFirst)[0];
	return (
		<div class="notes">
			<ErrorAlert error={error} />
			{items.length === 0 && (
				<EmptyState
					icon={<ClockIcon />}
					text={t(props.language, "routinesEmpty")}
					action={{ href: "/", label: t(props.language, "startConversation") }}
				/>
			)}
			{soonest?.next !== undefined && (
				<NextUp routine={soonest.routine} next={soonest.next} language={props.language} timeZone={props.timeZone} />
			)}
			{yours.length > 0 && (
				<section class="note-section" aria-labelledby="routines-yours">
					<h2 id="routines-yours" class="library-title">
						{t(props.language, "routinesYours")}
					</h2>
					<RoutineList items={yours} {...props} />
				</section>
			)}
			{familys.length > 0 && (
				<section class="note-section" aria-labelledby="routines-familys">
					<h2 id="routines-familys" class="library-title">
						<UsersIcon />
						{t(props.language, "routinesFamilys")}
					</h2>
					<RoutineList items={familys} {...props} />
				</section>
			)}
			{archived.length > 0 && (
				<Fold id="routines-archived" label={t(props.language, "routinesArchived", { count: archived.length })}>
					<RoutineList items={archived} {...props} />
				</Fold>
			)}
		</div>
	);
}
