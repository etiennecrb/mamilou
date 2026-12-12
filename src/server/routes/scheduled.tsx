import type { Hono } from "hono";
import { raw } from "hono/html";
import { UnknownEntry } from "../../agent/model-choice.ts";
import { PROMPT_MAX, ruleOf, ScheduleError, type ScheduleFields, TITLE_MAX, WEEKDAYS } from "../../agent/schedules.ts";
import { config } from "../../config.ts";
import { t } from "../../i18n.ts";
import { ScheduledPage } from "../../ui/page.tsx";
import { ScheduleForm } from "../../ui/scheduled.tsx";
import {
	type Context,
	type Env,
	languageOf,
	numberParam,
	pageMain,
	pageResponse,
	projectOn,
	wholeNumber,
} from "../http.ts";
import { streamSnapshots } from "../stream.ts";
import type { Views } from "../views.tsx";

/**
 * The Scheduled page (`ui/scheduled.tsx`): the person's schedules and the family's. Its rows behave like a project's
 * page's: every change answers with the content of the page it came from, this one or a project's, which htmx morphs
 * into `#notes-main`, and its stream sends it again as schedules change and their runs go. An edit's form answers in
 * place while it is refused.
 */
export function scheduledRoutes(app: Hono<Env>, views: Views): void {
	const { frameOf, me, projectOptions, projectView, renderThreads, scheduledView, schedulesChanged } = views;

	/** The answer to a change of a schedule: the content of the page it came from, a project's or this one. */
	async function scheduleResponse(c: Context, error?: string) {
		const language = languageOf(c);
		const my = me(c);
		const project = projectOn(c);
		if (project !== undefined) {
			const view = await projectView(my, language, project, await my.list(language), error);
			if (view !== undefined) {
				return c.html(view.main);
			}
		}
		return c.html((await scheduledView(my, language, error)).main);
	}

	/** Make a change to a schedule, and answer with the page it came from, saying why when it could not be made. */
	async function scheduleChange(c: Context, change: (id: number) => Promise<unknown>) {
		const id = numberParam(c, "id");
		if (id === undefined) {
			return c.notFound();
		}
		try {
			await change(id);
		} catch (error) {
			if (error instanceof ScheduleError) {
				return scheduleResponse(c, t(languageOf(c), "scheduleFailed", { reason: error.message }));
			}
			throw error;
		}
		return scheduleResponse(c);
	}

	app.get("/scheduled", async (c) => {
		const language = languageOf(c);
		const my = me(c);
		const view = await scheduledView(my, language);
		const frame = await frameOf(c, my);
		const html = await (
			<ScheduledPage {...frame} notes={view.data} title={t(language, "scheduled")} main={raw(view.main)} />
		).toString();
		return pageResponse(c, html);
	});
	app.get("/scheduled/main", async (c) => c.html((await scheduledView(me(c), languageOf(c))).main));
	app.get("/scheduled/stream", (c) => {
		const language = languageOf(c);
		const my = me(c);
		return streamSnapshots(c, "the schedules", {
			render: async () => ({
				sidebar: await renderThreads(my, await my.list(language), undefined, language),
				notes: (await scheduledView(my, language)).main,
			}),
			subscribe: schedulesChanged,
		});
	});
	app.post("/scheduled/:id{[0-9]+}/run", (c) => scheduleChange(c, (id) => me(c).schedules.runNow(id)));
	app.post("/scheduled/:id{[0-9]+}/pause", (c) => scheduleChange(c, (id) => me(c).schedules.pause(id, true)));
	app.post("/scheduled/:id{[0-9]+}/resume", (c) => scheduleChange(c, (id) => me(c).schedules.pause(id, false)));
	app.post("/scheduled/:id{[0-9]+}/mute", (c) => scheduleChange(c, (id) => me(c).schedules.mute(id, true)));
	app.post("/scheduled/:id{[0-9]+}/unmute", (c) => scheduleChange(c, (id) => me(c).schedules.mute(id, false)));
	app.post("/scheduled/:id{[0-9]+}/archive", (c) => scheduleChange(c, (id) => me(c).schedules.archive(id, true)));
	app.post("/scheduled/:id{[0-9]+}/unarchive", (c) => scheduleChange(c, (id) => me(c).schedules.archive(id, false)));
	app.post("/scheduled/:id{[0-9]+}/delete", (c) => scheduleChange(c, (id) => me(c).schedules.remove(id)));

	/** What a refused save had typed: all of it, but its times when those were what was refused. */
	type Typed = Omit<ScheduleFields, "rule"> & { rule?: ScheduleFields["rule"] };

	/** Schedule `id`'s edit form, as the page it is on shows it, saying why the last save was refused when it was. */
	async function scheduleForm(c: Context, id: number, error?: string, typed?: Typed) {
		const my = me(c);
		const item = (await my.schedules.list()).find((listed) => listed.schedule.id === id);
		if (item === undefined) {
			return c.notFound();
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
		return c.html(String(await form));
	}

	app.get("/scheduled/:id{[0-9]+}/edit", (c) => {
		const id = numberParam(c, "id");
		return id === undefined ? c.notFound() : scheduleForm(c, id);
	});
	// A save answers with the page's content in place of the form; refused, with the form again, as it was typed. Its
	// entry of MODELS comes only when another than the schedule's was chosen, whose value is empty; a name that is no
	// entry is a forged or stale request.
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
		} catch (error) {
			if (error instanceof ScheduleError) {
				const reason = t(languageOf(c), "scheduleFailed", { reason: error.message });
				return scheduleForm(c, id, reason, typed);
			}
			if (error instanceof UnknownEntry) {
				return c.text("No such model", 400);
			}
			throw error;
		}
		c.header("HX-Retarget", "#notes-main");
		c.header("HX-Reswap", "morph:innerHTML");
		return scheduleResponse(c);
	});
}
