import type { Hono } from "hono";
import { raw } from "hono/html";
import { t } from "../../i18n.ts";
import { BodyForm, DetailsForm, NoteGone } from "../../ui/notes.tsx";
import { NotesPage } from "../../ui/page.tsx";
import {
	type Context,
	type Env,
	field,
	languageOf,
	MAX_MESSAGE,
	numberParam,
	pageResponse,
	wholeNumber,
} from "../http.ts";
import { streamSnapshots } from "../stream.ts";
import type { Views } from "../views.tsx";

/**
 * What the assistant keeps between conversations, for the person to read and change (`ui/notes.tsx`): the Notes page
 * lists them, and a note opens in the panel, beside it, a project's page or a conversation. A change answers with
 * what it came from: the panel's note when its region is htmx's target (`HX-Target`), or else the page's content,
 * morphed into `#notes-main`. The streams send the same as the notes change meanwhile.
 */
export function noteRoutes(app: Hono<Env>, views: Views): void {
	const {
		editNote,
		frameOf,
		me,
		noteChange,
		noteForm,
		noteRegion,
		notesChanged,
		notesIndex,
		notesResponse,
		noteView,
		renderThreads,
		threadsResponse,
	} = views;

	/** The Notes page, with note `id` open in the panel when the address names one. */
	async function renderNotesPage(c: Context, id?: number) {
		const language = languageOf(c);
		const my = me(c);
		const index = await notesIndex(my, language);
		if (id !== undefined && !index.data.notes.some((note) => note.id === id)) {
			return c.notFound();
		}
		const title = t(language, "notes");
		const frame = await frameOf(c, my);
		const html = await (
			<NotesPage
				{...frame}
				notes={index.data}
				title={title}
				main={raw(index.main)}
				note={id === undefined ? undefined : raw(await noteRegion(my, language, id))}
			/>
		).toString();
		return pageResponse(c, html);
	}

	app.get("/notes", (c) => renderNotesPage(c));
	app.get("/notes/main", async (c) => c.html((await notesIndex(me(c), languageOf(c))).main));
	app.get("/notes/stream", (c) => {
		const language = languageOf(c);
		const my = me(c);
		return streamSnapshots(c, "the notes", {
			render: async () => ({
				sidebar: await renderThreads(my, await my.list(language), undefined, language),
				notes: (await notesIndex(my, language)).main,
			}),
			subscribe: notesChanged,
		});
	});
	// The Notes page with the note open in the panel: the address a link to a note names, which opens in the panel of
	// the page it is on instead (app/panel.js).
	app.get("/notes/:id{[0-9]+}", (c) => renderNotesPage(c, numberParam(c, "id")));
	// The note's region, which the panel swaps in when a link to it is followed.
	app.get("/notes/:id{[0-9]+}/panel", async (c) => {
		c.header("Cache-Control", "no-store");
		return c.html(await noteRegion(me(c), languageOf(c), numberParam(c, "id")));
	});
	// The region's content again: after an edit is cancelled, or once the reader stops editing.
	app.get("/notes/:id{[0-9]+}/main", async (c) => {
		const view = await noteView(me(c), languageOf(c), numberParam(c, "id"));
		return view === undefined ? c.notFound() : c.html(view);
	});
	app.get("/notes/:id{[0-9]+}/stream", (c) => {
		const id = numberParam(c, "id");
		const language = languageOf(c);
		if (id === undefined) {
			return c.notFound();
		}
		const my = me(c);
		return streamSnapshots(c, `note ${id}`, {
			render: async () => ({
				note: (await noteView(my, language, id)) ?? (await (<NoteGone language={language} />).toString()) ?? "",
			}),
			subscribe: notesChanged,
		});
	});
	app.get("/notes/:id{[0-9]+}/edit/body", (c) =>
		noteForm(c, (note, language) => <BodyForm note={note} language={language} />),
	);
	app.get("/notes/:id{[0-9]+}/edit/details", (c) =>
		noteForm(c, (note, language) =>
			note.special === undefined ? (
				<DetailsForm note={note} focus={c.req.query("focus") === "summary" ? "summary" : "title"} language={language} />
			) : undefined,
		),
	);
	app.post("/notes/trash/empty", (c) =>
		noteChange(c, async () => {
			const my = me(c);
			const trashed = (await my.notes.read()).notes.filter((note) => note.state === "trashed");
			await my.notes.purge(trashed.map((note) => note.id));
		}),
	);
	// The text names the revision its form was opened at: a note Mamilou changed meanwhile refuses it, saying why.
	app.post("/notes/:id{[0-9]+}/body", async (c) => {
		const form = await c.req.parseBody();
		return editNote(c, { text: field(form, "body"), revision: wholeNumber(field(form, "revision")) });
	});
	// A change to one line of the note, a box ticked in its view or in an excerpt the assistant showed: it answers with
	// nothing, since the note's stream and the conversation's draw it everywhere. A line that cannot be found again, the
	// note changed meanwhile, is refused, and the page puts the box back (app/notes.js).
	app.post("/notes/:id{[0-9]+}/lines", async (c) => {
		const id = numberParam(c, "id");
		const form = await c.req.parseBody();
		const line = /^\d{1,6}$/.test(field(form, "line")) ? Number(field(form, "line")) : undefined;
		const text = field(form, "text");
		if (id === undefined || field(form, "op") !== "check" || line === undefined || text.length > MAX_MESSAGE) {
			return c.text("Bad line", 400);
		}
		await me(c).notes.edit({
			note: `#${id}`,
			lines: [{ op: "check", line, text, done: field(form, "done") === "true" }],
		});
		return c.body(null, 204);
	});
	app.post("/notes/:id{[0-9]+}/details", async (c) => {
		const form = await c.req.parseBody();
		const aliases = field(form, "aliases")
			.split(",")
			.map((alias) => alias.trim())
			.filter((alias) => alias !== "");
		return editNote(c, { title: field(form, "title"), summary: field(form, "summary"), aliases });
	});

	app.post("/notes/:id{[0-9]+}/archive", (c) => editNote(c, { state: "archived" }));
	app.post("/notes/:id{[0-9]+}/unarchive", (c) => editNote(c, { state: "active" }));
	app.post("/notes/:id{[0-9]+}/trash", (c) => editNote(c, { state: "trashed" }));
	app.post("/notes/:id{[0-9]+}/restore", (c) => editNote(c, { state: "active" }));
	// Only a note in the trash is deleted for good; the panel it was open in closes.
	app.post("/notes/:id{[0-9]+}/delete", async (c) => {
		const id = numberParam(c, "id");
		if (id === undefined) {
			return c.notFound();
		}
		await me(c).notes.purge([id]);
		return notesResponse(c);
	});
	// A version is named by when it was saved, which no other change moves.
	app.post("/notes/:id{[0-9]+}/versions/:at{[0-9]+}/restore", (c) => {
		const id = numberParam(c, "id");
		const at = numberParam(c, "at");
		if (id === undefined || at === undefined) {
			return c.notFound();
		}
		return noteChange(c, () => me(c).notes.restore(id, at));
	});
	// Give a note to the family, from its owner's page: a topic note, or a project with everything in it.
	// From a project's row in the sidebar, the answer is the sidebar's list, as for archiving one there.
	app.post("/notes/:id{[0-9]+}/share", async (c) => {
		const id = numberParam(c, "id");
		if (id === undefined) {
			return c.notFound();
		}
		if (c.req.header("hx-target") !== "threads") {
			return noteChange(c, () => me(c).notes.share(id));
		}
		await me(c).notes.share(id);
		return threadsResponse(c);
	});
}
