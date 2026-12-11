import type { ConversationId } from "@earendil-works/pi-durable";
import type { Hono } from "hono";
import { raw } from "hono/html";
import { projectNote } from "../../agent/notes.ts";
import { t } from "../../i18n.ts";
import { NotesHeader, ProjectPage, ProjectsPage } from "../../ui/page.tsx";
import { ProjectDetailsForm, ProjectMenu } from "../../ui/projects.tsx";
import {
	type Context,
	type Env,
	field,
	languageOf,
	numberParam,
	openOn,
	pageResponse,
	parseId,
	projectOn,
} from "../http.ts";
import { streamSnapshots } from "../stream.ts";
import type { Views } from "../views.tsx";

/**
 * The Projects page and a project's page (`ui/projects.tsx`), the layer over its note. They behave like the Notes
 * page: every change answers with the content, which htmx morphs into `#notes-main`, and the stream sends it again as
 * the projects change.
 */
export function projectRoutes(app: Hono<Env>, views: Views): void {
	const {
		editNote,
		frameOf,
		me,
		noteForm,
		notesChanged,
		notesResponse,
		projectsView,
		projectView,
		renderPage,
		renderThreads,
		schedulesChanged,
		threadsResponse,
	} = views;

	app.get("/projects", async (c) => {
		const language = languageOf(c);
		const my = me(c);
		const conversations = await my.list(language);
		const [view, frame] = await Promise.all([projectsView(my, language, conversations), frameOf(c, my, conversations)]);
		const html = await (
			<ProjectsPage {...frame} notes={view.data} title={t(language, "projects")} main={raw(view.main)} />
		).toString();
		return pageResponse(c, html);
	});
	app.get("/projects/main", async (c) => {
		const language = languageOf(c);
		const my = me(c);
		return c.html((await projectsView(my, language, await my.list(language))).main);
	});
	app.get("/projects/stream", (c) => {
		const language = languageOf(c);
		const my = me(c);
		return streamSnapshots(c, "the projects", {
			render: async () => {
				const conversations = await my.list(language);
				return {
					sidebar: await renderThreads(my, conversations, undefined, language, "all"),
					notes: (await projectsView(my, language, conversations)).main,
				};
			},
			subscribe: notesChanged,
		});
	});

	// A new project, from the sidebar's dialog: its note, then its page.
	app.post("/projects", async (c) => {
		const form = await c.req.parseBody();
		const title = field(form, "title").trim();
		const summary = field(form, "summary").trim();
		// The conversation whose menu opened the dialog goes into the new project, and stays open.
		const from = parseId<ConversationId>(field(form, "conversation"));
		// A title or summary the notes refuse (none, or too long) is a 409 with their reason, which the dialog shows.
		const my = me(c);
		const id = await my.projects.create(title, summary);
		const moved = from === undefined ? undefined : await my.get(from);
		if (moved !== undefined) {
			await my.projects.move(moved.id, id, languageOf(c));
		}
		c.header("HX-Redirect", moved !== undefined && openOn(c) === moved.id ? `/c/${moved.id}` : `/projects/${id}`);
		return c.body(null, 204);
	});

	async function renderProjectPage(c: Context, id: number | undefined) {
		const language = languageOf(c);
		const my = me(c);
		const conversations = await my.list(language);
		const view = await projectView(my, language, id, conversations);
		if (view === undefined) {
			return c.notFound();
		}
		const frame = await frameOf(c, my, conversations);
		const html = await (
			<ProjectPage
				{...frame}
				notes={view.data}
				project={view.note.id}
				title={view.title}
				main={raw(view.main)}
				menu={<ProjectMenu note={view.note} language={language} />}
			/>
		).toString();
		return pageResponse(c, html);
	}

	app.get("/projects/:id{[0-9]+}", (c) => renderProjectPage(c, numberParam(c, "id")));
	app.get("/projects/:id{[0-9]+}/main", async (c) => {
		const language = languageOf(c);
		const my = me(c);
		const view = await projectView(my, language, numberParam(c, "id"), await my.list(language));
		return view === undefined ? c.notFound() : c.html(view.main);
	});
	app.get("/projects/:id{[0-9]+}/stream", (c) => {
		const id = numberParam(c, "id");
		const language = languageOf(c);
		if (id === undefined) {
			return c.notFound();
		}
		const my = me(c);
		return streamSnapshots(c, `project ${id}`, {
			render: async () => {
				const conversations = await my.list(language);
				const parts: Record<string, string> = {
					sidebar: await renderThreads(my, conversations, undefined, language, id),
				};
				const view = await projectView(my, language, id, conversations);
				if (view !== undefined) {
					parts.notes = view.main;
					parts.title = (await (<NotesHeader title={view.title} />).toString()) ?? "";
					parts["thread-actions"] = (await (<ProjectMenu note={view.note} language={language} />).toString()) ?? "";
				}
				return parts;
			},
			subscribe: schedulesChanged,
		});
	});
	// A new chat in a project: the draft page, whose first message starts the conversation there.
	app.get("/projects/:id{[0-9]+}/new", async (c) => {
		const id = numberParam(c, "id");
		if (projectNote(await me(c).notes.read(), id) === undefined) {
			return c.notFound();
		}
		return renderPage(c, undefined, id);
	});
	app.get("/projects/:id{[0-9]+}/edit/details", (c) =>
		noteForm(c, (note, language) =>
			note.project === true ? (
				<ProjectDetailsForm
					note={note}
					focus={c.req.query("focus") === "summary" ? "summary" : "title"}
					language={language}
				/>
			) : undefined,
		),
	);
	app.post("/projects/:id{[0-9]+}/details", async (c) => {
		const form = await c.req.parseBody();
		return editNote(c, { title: field(form, "title"), summary: field(form, "summary") });
	});
	// Archiving a project, or bringing it back, from its page's menu, which answers with the page's content, or its row's,
	// which answers with the sidebar's list.
	for (const change of ["archive", "unarchive"] as const) {
		app.post(`/projects/:id{[0-9]+}/${change}`, async (c) => {
			const id = numberParam(c, "id");
			if (id === undefined) {
				return c.notFound();
			}
			await me(c).projects.archive(id, change === "archive");
			return c.req.header("hx-target") === "threads" ? threadsResponse(c) : notesResponse(c);
		});
	}
	// Deleting a project keeps its note, or moves it to the trash too (`note=trash`). Its page, when that is where it
	// was deleted from, goes home; elsewhere the answer is the sidebar's list.
	app.post("/projects/:id{[0-9]+}/delete", async (c) => {
		const id = numberParam(c, "id");
		if (id === undefined) {
			return c.notFound();
		}
		await me(c).projects.remove(id, field(await c.req.parseBody(), "note") === "trash");
		if (projectOn(c) === id) {
			c.header("HX-Redirect", "/");
			return c.body(null, 204);
		}
		return threadsResponse(c);
	});
}
