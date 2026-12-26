// A routine being edited, in place of its row on the Scheduled page or a project's.

import type { ModelPicker } from "../extensions/conversations/model-choice.ts";
import { REPEATS, type Rule, WEEKDAYS } from "../extensions/routines/routine-rules.ts";
import { PROMPT_MAX, type Routine, TITLE_MAX } from "../extensions/routines/routines.ts";
import { type MessageKey, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { localDay } from "../shared/zone.ts";
import { weekdayName } from "./dates.ts";
import { EditFooter, ErrorAlert, Field } from "./form.tsx";
import { EntrySelect, routineEntry, several } from "./routine-entry.tsx";
import type { ProjectOption } from "./routines.tsx";

/** A routine's entry of MODELS on its form: what its runs answer with, and when its own is gone, that it is. */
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
	const { current, missing } = routineEntry(models, entry);
	// What it has: a gone name listed as such, so saving the form as it was keeps it, and the default, by its name,
	// replaces it.
	const kept = missing ?? current;
	return (
		<Field id={id} label={t(language, "routineModel")}>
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
					{t(language, "routineModelGone", { name: missing, entry: current })}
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
 * A routine being edited, in place of its row: its name and prompt, how it repeats, with the fields of that rule only
 * (app.css shows them by the choice), its time, its project and whose it is, which a project decides, and with several
 * entries of MODELS the one its runs answer with, saying so when its own is no longer offered. Saved, the page's
 * content comes back; refused, the form again with why. `cancel` fetches the page's content again.
 */
export function RoutineForm({
	routine,
	projects,
	models,
	entry,
	cancel,
	error,
	language,
	timeZone,
}: {
	routine: Routine;
	projects: readonly ProjectOption[];
	/** The entries of MODELS, offered when there are several. */
	models?: ModelPicker;
	/** The entry a refused save had chosen, when another than the routine's. */
	entry?: string;
	cancel: string;
	error?: string;
	language: Language;
	timeZone: string;
}) {
	const { rule } = routine;
	const field = (name: string) => `routine-${routine.id}-${name}`;
	const offered = projects.filter((project) => !project.archived || project.id === routine.project);
	return (
		<article class="routine routine-form" id={`schedule-${routine.id}`}>
			<form
				class="form"
				data-note-form
				hx-post={`/scheduled/${routine.id}`}
				hx-target={`#schedule-${routine.id}`}
				hx-swap="outerHTML"
			>
				<ErrorAlert error={error} />
				<Field id={field("title")} label={t(language, "routineName")}>
					<input
						class="input"
						id={field("title")}
						name="title"
						value={routine.title}
						required
						maxlength={TITLE_MAX}
						autocomplete="off"
					/>
				</Field>
				<Field id={field("prompt")} label={t(language, "routinePrompt")}>
					<textarea class="textarea" id={field("prompt")} name="prompt" rows={4} required maxlength={PROMPT_MAX}>
						{routine.prompt}
					</textarea>
				</Field>
				<fieldset class="choice-chips">
					<legend class="choice-chips-label">{t(language, "routineRepeats")}</legend>
					{REPEATS.map((repeat) => (
						<label>
							<input type="radio" name="repeat" value={repeat} checked={rule.repeat === repeat} />
							{t(language, REPEAT_LABELS[repeat])}
						</label>
					))}
				</fieldset>
				<Field id={field("date")} label={t(language, "routineDate")} class="routine-once">
					<input
						class="input w-auto"
						type="date"
						id={field("date")}
						name="date"
						value={rule.repeat === "once" ? rule.date : localDay(Date.now(), timeZone)}
					/>
				</Field>
				<fieldset class="routine-weekly choice-chips">
					<legend class="choice-chips-label">{t(language, "routineDays")}</legend>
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
				<Field id={field("day")} label={t(language, "routineDayOfMonth")} class="routine-monthly">
					<select class="select w-auto" id={field("day")} name="day">
						{Array.from({ length: 28 }, (_, index) => index + 1).map((day) => (
							<option value={String(day)} selected={rule.repeat === "monthly" && rule.day === day}>
								{String(day)}
							</option>
						))}
						<option value="last" selected={rule.repeat === "monthly" && rule.day === "last"}>
							{t(language, "routineLastDay")}
						</option>
					</select>
				</Field>
				<div class="form-field routine-span">
					<div class="routine-span-days">
						<Field id={field("from")} label={t(language, "routineFrom")}>
							<input
								class="input w-auto"
								type="date"
								id={field("from")}
								name="from"
								value={rule.repeat === "once" ? undefined : rule.from}
							/>
						</Field>
						<Field id={field("until")} label={t(language, "routineUntil")}>
							<input
								class="input w-auto"
								type="date"
								id={field("until")}
								name="until"
								value={rule.repeat === "once" ? undefined : rule.until}
							/>
						</Field>
					</div>
					<p class="text-sm text-muted-foreground">{t(language, "routineSpanHint")}</p>
				</div>
				<Field id={field("time")} label={t(language, "routineAt")}>
					<input class="input w-auto" type="time" id={field("time")} name="time" value={rule.time} required />
				</Field>
				<Field id={field("project")} label={t(language, "routineProject")}>
					<select class="select w-auto" id={field("project")} name="project">
						<option value="" selected={routine.project === undefined}>
							{t(language, "routineNoProject")}
						</option>
						{offered.map((project) => (
							<option value={String(project.id)} selected={project.id === routine.project}>
								{project.title}
							</option>
						))}
					</select>
					<p class="routine-project-hint text-sm text-muted-foreground">{t(language, "routineProjectHint")}</p>
				</Field>
				<fieldset class="routine-whose choice-chips">
					<legend class="choice-chips-label">{t(language, "routineFor")}</legend>
					<label>
						<input type="radio" name="family" value="" checked={routine.owner !== undefined} />
						{t(language, "routineForYou")}
					</label>
					<label>
						<input type="radio" name="family" value="1" checked={routine.owner === undefined} />
						{t(language, "routineForFamily")}
					</label>
				</fieldset>
				{several(models) && (
					<EntryField id={field("entry")} models={models} entry={routine.entry} picked={entry} language={language} />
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
