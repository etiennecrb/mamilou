import type { Hono } from "hono";
import { raw } from "hono/html";
import type { Agent } from "../../agent/agent.ts";
import { emptyLibrary, type LibraryData, LibraryError } from "../../agent/library.ts";
import { config } from "../../config.ts";
import { t } from "../../i18n.ts";
import { DescriptionForm, LibraryHistory } from "../../ui/library.tsx";
import { DocumentsPage } from "../../ui/page.tsx";
import {
	type Context,
	type Env,
	field,
	languageOf,
	numberParam,
	pageMain,
	pageResponse,
	readFileField,
} from "../http.ts";
import { streamSnapshots } from "../stream.ts";
import type { Views } from "../views.tsx";

/**
 * The libraries, which the interface calls documents (`ui/documents.tsx`), with a sandbox to read them in: every
 * change to a file answers with this page's content when it comes from here, and the stream sends it again as
 * Mamilou describes them.
 */
export function libraryRoutes(app: Hono<Env>, views: Views, agent: Agent): void {
	const { documentsView, fileResponse, frameOf, me, noteChange, notesChanged, previewResponse, renderThreads } = views;

	app.get("/library", async (c) => {
		if (!agent.computer) {
			return c.notFound();
		}
		const language = languageOf(c);
		const my = me(c);
		const view = await documentsView(my, language);
		const frame = await frameOf(c, my);
		const html = await (
			<DocumentsPage {...frame} notes={view.data} title={t(language, "library")} main={raw(view.main)} />
		).toString();
		return pageResponse(c, html);
	});
	app.get("/library/main", async (c) =>
		agent.computer ? c.html((await documentsView(me(c), languageOf(c))).main) : c.notFound(),
	);
	app.get("/library/stream", (c) => {
		const language = languageOf(c);
		if (!agent.computer) {
			return c.notFound();
		}
		const my = me(c);
		return streamSnapshots(c, "the documents", {
			render: async () => ({
				sidebar: await renderThreads(my, await my.list(language), undefined, language),
				notes: (await documentsView(my, language)).main,
			}),
			subscribe: notesChanged,
		});
	});

	// --- A library's files, on its note's page ----------------------------------------------------------------
	// Family's and a project's. Each change answers with the page's content, like a note's; Mamilou's descriptions
	// arrive through the stream.

	/** A library the person reads, by its note; an empty one for any other, whose files the route then 404s. */
	async function libraryOf(c: Context, note: number): Promise<LibraryData> {
		try {
			return await me(c).library.read(note);
		} catch (error) {
			if (error instanceof LibraryError) {
				return emptyLibrary();
			}
			throw error;
		}
	}

	/** The file a library route names, by its note's id and its own. */
	function fileParams(c: Context): { note: number; file: number } | undefined {
		const note = numberParam(c, "id");
		const file = numberParam(c, "file");
		return note === undefined || file === undefined ? undefined : { note, file };
	}

	// A file uploaded (`POST /files`, which answers its chip) and then added here, by its hash and name.
	app.post("/notes/:id{[0-9]+}/files", async (c) => {
		const note = numberParam(c, "id");
		const named = readFileField(field(await c.req.parseBody(), "file"));
		if (note === undefined || named === undefined || !agent.computer) {
			return note === undefined || !agent.computer ? c.notFound() : c.text("Bad file", 400);
		}
		return noteChange(c, () => me(c).library.upload(note, named, languageOf(c)));
	});
	app.get("/notes/:id{[0-9]+}/files/:file{[0-9]+}/edit", async (c) => {
		const params = fileParams(c);
		const data = params === undefined ? emptyLibrary() : await libraryOf(c, params.note);
		const file = data.files.find((candidate) => candidate.id === params?.file);
		if (params === undefined || file === undefined) {
			return c.notFound();
		}
		const form = <DescriptionForm note={params.note} file={file} cancel={pageMain(c)} language={languageOf(c)} />;
		return c.html(await form.toString());
	});
	app.post("/notes/:id{[0-9]+}/files/:file{[0-9]+}/description", async (c) => {
		const params = fileParams(c);
		if (params === undefined) {
			return c.notFound();
		}
		const text = field(await c.req.parseBody(), "description");
		return noteChange(c, () => me(c).library.describe(params.note, params.file, text, languageOf(c)));
	});
	app.post("/notes/:id{[0-9]+}/files/:file{[0-9]+}/remove", (c) => {
		const params = fileParams(c);
		return params === undefined ? c.notFound() : noteChange(c, () => me(c).library.remove(params.note, params.file));
	});
	app.post("/notes/:id{[0-9]+}/files/:file{[0-9]+}/versions/:at{[0-9]+}/restore", (c) => {
		const params = fileParams(c);
		const at = numberParam(c, "at");
		if (params === undefined || at === undefined) {
			return c.notFound();
		}
		return noteChange(c, () => me(c).library.restore(params.note, params.file, at));
	});
	// A document's history, as the panel's viewer shows it: its versions, each to open and put back.
	app.get("/notes/:id{[0-9]+}/files/:file{[0-9]+}/history", async (c) => {
		const params = fileParams(c);
		const data = params === undefined ? emptyLibrary() : await libraryOf(c, params.note);
		const file = data.files.find((candidate) => candidate.id === params?.file);
		if (params === undefined || file === undefined) {
			return c.notFound();
		}
		c.header("Cache-Control", "no-store");
		const history = (
			<LibraryHistory note={params.note} file={file} language={languageOf(c)} timeZone={config.timeZone} />
		);
		return c.html(await history.toString());
	});
	// A text version of a library's file, as the viewer shows it; registered before the download, whose path it fits.
	app.get("/notes/:id{[0-9]+}/files/:file{[0-9]+}/previews/:sha", async (c) => {
		const params = fileParams(c);
		const file =
			params === undefined ? undefined : await me(c).library.version(params.note, params.file, c.req.param("sha"));
		return file === undefined ? c.notFound() : previewResponse(c, file);
	});
	// A version of a library's file, by its hash, served as a conversation's files are.
	app.get("/notes/:id{[0-9]+}/files/:file{[0-9]+}/:sha/:name", async (c) => {
		const params = fileParams(c);
		const file =
			params === undefined ? undefined : await me(c).library.version(params.note, params.file, c.req.param("sha"));
		return file === undefined ? c.notFound() : fileResponse(c, file);
	});
}
