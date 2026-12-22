// A schedule being edited, in place of its row on the Scheduled page or a project's.

import type { ModelPicker } from "../agent/model-choice.ts";
import { REPEATS, type Rule, WEEKDAYS } from "../agent/schedule-rules.ts";
import { PROMPT_MAX, type Schedule, TITLE_MAX } from "../agent/schedules.ts";
import { localDay } from "../agent/zone.ts";
import { type Language, type MessageKey, t } from "../i18n.ts";
import { weekdayName } from "./dates.ts";
import { EditFooter, ErrorAlert, Field } from "./form.tsx";
import { EntrySelect, scheduleEntry, several } from "./schedule-entry.tsx";
import type { ProjectOption } from "./scheduled.tsx";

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
