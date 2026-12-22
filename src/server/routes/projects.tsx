import type { ConversationId } from "@earendil-works/pi-durable";
import type { Hono } from "hono";
import { raw } from "hono/html";
import { projectNote } from "../../agent/notes.ts";
import { t } from "../../i18n.ts";
import { NotesHeader, ProjectPage, ProjectsPage } from "../../ui/page.tsx";
import { ProjectDetailsForm, ProjectMenu } from "../../ui/projects.tsx";
import { changeResponse, detailsEdit, type NoteForm, noteForm, saveForm } from "../changes.tsx";
import { notesChanged, projectsView, projectView, schedulesChanged } from "../contents.tsx";
import { renderPage } from "../conversation-page.tsx";
import { frameOf, renderThreads, threadsResponse } from "../frame.tsx";
import {
	type Context,
	type Env,
	field,
	goTo,
	languageOf,
	me,
	numberParam,
	openOn,
	pageResponse,
	parseId,
	projectOn,
} from "../http.ts";
import { streamSnapshots } from "../stream.ts";

/**
 * The Projects page and a project's page (`ui/projects.tsx`), the layer over its note. They behave like the Notes
 * page: every change answers with the content, which htmx morphs into `#notes-main`, and the stream sends it again as
 * the projects change.
 */
export function projectRoutes(app: Hono<Env>): void {
	const listOf = (c: Context) => me(c).list(languageOf(c));

	app.get("/projects", async (c) => {
		const conversations = await listOf(c);
		const [view, frame] = await Promise.all([projectsView(c, conversations), frameOf(c, conversations)]);
		const title = t(languageOf(c), "projects");
		return pageResponse(c, <ProjectsPage {...frame} notes={view.data} title={title} main={raw(view.main)} />);
	});
	app.get("/projects/main", async (c) => c.html((await projectsView(c, await listOf(c))).main));
	app.get("/projects/stream", (c) =>
		streamSnapshots(c, "the projects", {
			render: async () => {
				const conversations = await listOf(c);
				return {
					sidebar: await renderThreads(c, { project: "all" }, conversations),
					notes: (await projectsView(c, conversations)).main,
				};
			},
			subscribe: notesChanged(c),
		}),
	);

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
		return goTo(c, moved !== undefined && openOn(c) === moved.id ? `/c/${moved.id}` : `/projects/${id}`);
	});

	app.get("/projects/:id{[0-9]+}", async (c) => {
		const conversations = await listOf(c);
		const view = await projectView(c, numberParam(c, "id"), conversations);
		if (view === undefined) {
			return c.notFound();
		}
		return pageResponse(
			c,
			<ProjectPage
				{...(await frameOf(c, conversations))}
				notes={view.data}
				project={view.note.id}
				title={view.title}
				main={raw(view.main)}
				menu={<ProjectMenu note={view.note} language={languageOf(c)} />}
			/>,
		);
	});
	app.get("/projects/:id{[0-9]+}/main", async (c) => {
		const view = await projectView(c, numberParam(c, "id"), await listOf(c));
		return view === undefined ? c.notFound() : c.html(view.main);
	});
	app.get("/projects/:id{[0-9]+}/stream", (c) => {
		const id = numberParam(c, "id");
		if (id === undefined) {
			return c.notFound();
		}
		return streamSnapshots(c, `project ${id}`, {
			render: async (): Promise<Record<string, string>> => {
				const conversations = await listOf(c);
				const sidebar = await renderThreads(c, { project: id }, conversations);
				const view = await projectView(c, id, conversations);
				if (view === undefined) {
					return { sidebar };
				}
				return {
					sidebar,
					notes: view.main,
					title: await (<NotesHeader title={view.title} />).toString(),
					"thread-actions": await (<ProjectMenu note={view.note} language={languageOf(c)} />).toString(),
				};
			},
			subscribe: schedulesChanged(c),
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

	const details = (focus?: "summary"): NoteForm => ({
		region: "#project-details",
		draw: (note, language, refused) =>
			note.project === true ? (
				<ProjectDetailsForm note={note} focus={focus} refused={refused} language={language} />
			) : undefined,
	});
	app.get("/projects/:id{[0-9]+}/edit/details", (c) =>
		noteForm(c, details(c.req.query("focus") === "summary" ? "summary" : undefined)),
	);
	app.post("/projects/:id{[0-9]+}/details", (c) => saveForm(c, details(), detailsEdit));

	// Archiving a project, or bringing it back, from its page's menu, which answers with the page's content, or its row's,
	// which answers with the sidebar's list.
	for (const change of ["archive", "unarchive"] as const) {
		app.post(`/projects/:id{[0-9]+}/${change}`, async (c) => {
			const id = numberParam(c, "id");
			if (id === undefined) {
				return c.notFound();
			}
			await me(c).projects.archive(id, change === "archive");
			return c.req.header("hx-target") === "threads" ? threadsResponse(c) : changeResponse(c);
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
			return goTo(c, "/");
		}
		return threadsResponse(c);
	});
}
