import type { Hono } from "hono";
import { raw } from "hono/html";
import { ruleOf, WEEKDAYS } from "../../agent/schedule-rules.ts";
import { PROMPT_MAX, type ScheduleFields, TITLE_MAX } from "../../agent/schedules.ts";
import { config } from "../../config.ts";
import { t } from "../../i18n.ts";
import { ScheduledPage } from "../../ui/page.tsx";
import { ScheduleForm } from "../../ui/schedule-form.tsx";
import { changed, changeResponse, refusalOf } from "../changes.tsx";
import { projectOptions, scheduledView, schedulesChanged } from "../contents.tsx";
import { frameOf, renderThreads } from "../frame.tsx";
import {
	type Context,
	type Env,
	languageOf,
	type Me,
	me,
	numberParam,
	pageMain,
	pageResponse,
	wholeNumber,
} from "../http.ts";
import { streamSnapshots } from "../stream.ts";

/**
 * The Scheduled page (`ui/scheduled.tsx`): the person's schedules and the family's. Its rows behave like a project's
 * page's: every change answers with the content of the page it came from, this one or a project's, which htmx morphs
 * into `#notes-main`, and its stream sends it again as schedules change and their runs go. An edit's form answers in
 * place while it is refused.
 */
export function scheduledRoutes(app: Hono<Env>): void {
	/** Make a change to the schedule a route names, and answer with the page it came from, saying why when refused. */
	function change(c: Context, make: (schedules: Me["schedules"], id: number) => Promise<unknown>) {
		const id = numberParam(c, "id");
		return id === undefined ? c.notFound() : changed(c, () => make(me(c).schedules, id));
	}

	app.get("/scheduled", async (c) => {
		const view = await scheduledView(c);
		const title = t(languageOf(c), "scheduled");
		return pageResponse(
			c,
			<ScheduledPage {...(await frameOf(c))} notes={view.data} title={title} main={raw(view.main)} />,
		);
	});
	app.get("/scheduled/main", async (c) => c.html((await scheduledView(c)).main));
	app.post("/scheduled/stream", (c) =>
		streamSnapshots(c, "the schedules", {
			render: async () => ({ sidebar: await renderThreads(c), notes: (await scheduledView(c)).main }),
			subscribe: schedulesChanged(c),
		}),
	);
	app.post("/scheduled/:id{[0-9]+}/run", (c) => change(c, (schedules, id) => schedules.runNow(id)));
	app.post("/scheduled/:id{[0-9]+}/pause", (c) => change(c, (schedules, id) => schedules.pause(id, true)));
	app.post("/scheduled/:id{[0-9]+}/resume", (c) => change(c, (schedules, id) => schedules.pause(id, false)));
	app.post("/scheduled/:id{[0-9]+}/mute", (c) => change(c, (schedules, id) => schedules.mute(id, true)));
	app.post("/scheduled/:id{[0-9]+}/unmute", (c) => change(c, (schedules, id) => schedules.mute(id, false)));
	app.post("/scheduled/:id{[0-9]+}/archive", (c) => change(c, (schedules, id) => schedules.archive(id, true)));
	app.post("/scheduled/:id{[0-9]+}/unarchive", (c) => change(c, (schedules, id) => schedules.archive(id, false)));
	app.post("/scheduled/:id{[0-9]+}/delete", (c) => change(c, (schedules, id) => schedules.remove(id)));

	/** What a refused save had typed: all of it, but its times when those were what was refused. */
	type Typed = Omit<ScheduleFields, "rule"> & { rule?: ScheduleFields["rule"] };

	/**
	 * Schedule `id`'s edit form, as the page it is on shows it, saying why the last save was refused when it was;
	 * `undefined` once the schedule is gone.
	 */
	async function scheduleForm(c: Context, id: number, error?: string, typed?: Typed): Promise<string | undefined> {
		const my = me(c);
		const item = (await my.schedules.list()).find((listed) => listed.schedule.id === id);
		if (item === undefined) {
			return undefined;
		}
		const schedule =
			typed === undefined
				? item.schedule
				: {
						...item.schedule,
						title: typed.title,
						prompt: typed.prompt,
						rule: typed.rule ?? item.schedule.rule,
						...(typed.family ? { owner: undefined } : { owner: my.person }),
						...(typed.project === undefined ? { project: undefined } : { project: typed.project }),
					};
		const form = (
			<ScheduleForm
				schedule={schedule}
				projects={projectOptions(await my.notes.read())}
				models={await my.model.draft()}
				entry={typed?.entry}
				cancel={pageMain(c)}
				error={error}
				language={languageOf(c)}
				timeZone={config.timeZone}
			/>
		);
		return String(await form);
	}

	/** The answer to a save: the content of the page, in place of the page's rather than of the form that sent it. */
	function saved(c: Context, error?: string) {
		c.header("HX-Retarget", "#notes-main");
		c.header("HX-Reswap", "morph:innerHTML");
		return changeResponse(c, error);
	}

	app.get("/scheduled/:id{[0-9]+}/edit", async (c) => {
		const id = numberParam(c, "id");
		const form = id === undefined ? undefined : await scheduleForm(c, id);
		return form === undefined ? c.notFound() : c.html(form);
	});
	// A save answers with the page's content in place of the form; refused, with the form again, as it was typed, unless
	// the schedule is gone. Its entry of MODELS comes only when another than the schedule's was chosen, whose value is
	// empty.
	app.post("/scheduled/:id{[0-9]+}", async (c) => {
		const id = numberParam(c, "id");
		if (id === undefined) {
			return c.notFound();
		}
		const form = await c.req.parseBody({ all: true });
		const text = (name: string, max: number) => {
			const value = form[name];
			return typeof value === "string" ? value.slice(0, max) : "";
		};
		const days = [form.days ?? []].flat().filter((day): day is string => typeof day === "string");
		const project = wholeNumber(text("project", 16));
		const entry = typeof form.entry === "string" && form.entry !== "" ? form.entry : undefined;
		// What was typed, kept for the form to show again should the save be refused, its times as well once they read.
		const typed: Typed = {
			title: text("title", TITLE_MAX * 2),
			prompt: text("prompt", PROMPT_MAX * 2),
			family: text("family", 2) === "1",
			...(project === undefined ? {} : { project }),
			...(entry === undefined ? {} : { entry }),
		};
		try {
			typed.rule = ruleOf({
				repeat: text("repeat", 16),
				time: text("time", 16),
				date: text("date", 16),
				days: days.filter((day) => (WEEKDAYS as readonly string[]).includes(day)),
				day: text("day", 8),
				from: text("from", 16),
				until: text("until", 16),
			});
			await me(c).schedules.edit(id, { ...typed, rule: typed.rule }, languageOf(c));
		} catch (refusal) {
			const error = refusalOf(c, refusal);
			const again = await scheduleForm(c, id, error, typed);
			return again === undefined ? saved(c, error) : c.html(again);
		}
		return saved(c);
	});
}
