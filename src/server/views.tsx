import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import type { Conversation, ConversationId, ConversationView } from "@earendil-works/pi-durable";
import { raw } from "hono/html";
import type { Agent } from "../agent/agent.ts";
import type { ChatSummary } from "../agent/chat-list.ts";
import type { ConnectorSetting } from "../agent/connectors.ts";
import { isInlineImage } from "../agent/files.ts";
import type { PageView } from "../agent/fork-model.ts";
import { LibraryError } from "../agent/library.ts";
import { OwnModeError, type OwnToolMode } from "../agent/modes.ts";
import type { NoteEdit } from "../agent/note-edit.ts";
import type { Note, NotesData, NoteVersions } from "../agent/note-model.ts";
import { NoteError } from "../agent/note-names.ts";
import { editsIn, projectNote } from "../agent/notes.ts";
import { nameOf, pictureOf } from "../agent/people.ts";
import { config } from "../config.ts";
import { type Language, t } from "../i18n.ts";
import { DocumentsView } from "../ui/documents.tsx";
import type { Authors } from "../ui/message.tsx";
import { type BodyForm, NoteGone, NoteRegion, NotesIndex, NoteView } from "../ui/notes.tsx";
import { Page, ThreadActions, ThreadHeader } from "../ui/page.tsx";
import { FilePreview, isPreviewable, PREVIEW_BYTES } from "../ui/preview.tsx";
import { ProjectsView, ProjectView } from "../ui/projects.tsx";
import { type ProjectOption, ScheduledView, ScheduleList, type ScheduleListProps } from "../ui/scheduled.tsx";
import type { Viewer } from "../ui/settings.tsx";
import { ThreadList } from "../ui/sidebar.tsx";
import { assetVersion } from "./assets.ts";
import {
	type Context,
	disposition,
	draftProjectOn,
	languageOf,
	type Me,
	numberParam,
	openOn,
	pageResponse,
	parseId,
	pathOn,
	projectOn,
	themeOf,
} from "./http.ts";

/** Where Access signs a person out of every application, to hand the device to someone else. */
const SIGN_OUT_PATH = "/cdn-cgi/access/logout";

/** What an edit route answers with: a form in place of what it edits. */
type EditForm = ReturnType<typeof BodyForm>;

/**
 * What the routes answer with, for `agent`: the pages, the fragments htmx swaps in, and the files, each rendered for the
 * person a request is from (`agent.as`).
 */
export function createViews(agent: Agent) {
	/** The agent of the person a request is from. */
	const me = (c: Context): Me => agent.as(c.get("person"));

	/**
	 * The page chrome outside the transcript. The list and the open conversation's title come from one listing, so a
	 * stored title updates both.
	 */
	async function renderChrome(
		my: Me,
		id: ConversationId,
		language: Language,
	): Promise<{ threads: string; title: string; actions: string }> {
		const conversations = await my.list(language, id);
		const open = conversations.find((chat) => chat.id === id);
		return {
			threads: await renderThreads(my, conversations, id, language),
			title: (await (<ThreadHeader conversation={open} language={language} />).toString()) ?? "",
			actions: (await (<ThreadActions conversation={open} language={language} />).toString()) ?? "",
		};
	}

	/**
	 * The sidebar's conversations, with `active` marked, or project `project` when its page is open, or the Projects
	 * page's row on that page (`all`).
	 */
	async function renderThreads(
		my: Me,
		conversations: readonly ChatSummary[],
		active: ConversationId | undefined,
		language: Language,
		project?: number | "all",
		/** The project a draft page starts a conversation in (`ThreadList`). */
		projectIn?: number,
	): Promise<string> {
		const list = (
			<ThreadList
				conversations={conversations}
				active={active}
				projectOpen={project}
				projectIn={projectIn}
				notes={await my.notes.read()}
				language={language}
				timeZone={config.timeZone}
			/>
		);
		return (await list.toString()) ?? "";
	}

	/** The answer to a thread action: the list again, for `#threads`, on the draft page too, which has no stream. */
	async function threadsResponse(c: Context) {
		const language = languageOf(c);
		const my = me(c);
		const open = openOn(c);
		const project = projectOn(c) ?? (pathOn(c) === "/projects" ? "all" : undefined);
		return c.html(await renderThreads(my, await my.list(language, open), open, language, project, draftProjectOn(c)));
	}

	/**
	 * The conversation a `/c/:id` route names, or `undefined` when the id is malformed or unknown, or names one the
	 * person does not read: the route 404s, as for one that does not exist.
	 */
	async function conversationOf(c: Context): Promise<Conversation | undefined> {
		const id = parseId<ConversationId>(c.req.param("id") ?? "");
		return id === undefined ? undefined : me(c).get(id);
	}

	/** A route on the conversation its `/c/:id` names: one the person does not read is a 404, as one that is not there. */
	function onConversation(handler: (c: Context, conversation: Conversation) => Response | Promise<Response>) {
		return async (c: Context) => {
			const conversation = await conversationOf(c);
			return conversation === undefined ? c.notFound() : handler(c, conversation);
		};
	}

	/**
	 * The tools of each connector each person's among `settings` that `my` person connected, with their own modes, by
	 * connector: what Settings offers them to make stricter. One the catalog no longer has as each person's is left out.
	 */
	async function ownModesOf(my: Me, settings: readonly ConnectorSetting[]) {
		const modes: Record<string, readonly OwnToolMode[]> = {};
		await Promise.all(
			settings
				.filter(({ personal }) => personal?.connected !== undefined)
				.map(async ({ connector }) => {
					try {
						modes[connector.id] = await my.connectors.modes(connector.id);
					} catch (error) {
						if (!(error instanceof OwnModeError)) {
							throw error;
						}
					}
				}),
		);
		return modes;
	}

	/** Who is signed in, for the sidebar's foot and Settings, with Access's sign-out behind Access. */
	async function viewerOf(my: Me): Promise<Viewer> {
		const people = await my.people();
		const connectors = await my.connectors.settings();
		return {
			email: my.person,
			name: nameOf(people, my.person),
			picture: pictureOf(people, my.person),
			signOut: config.signIn.mode === "access" ? SIGN_OUT_PATH : undefined,
			pushKey: my.push.key,
			connectors,
			modes: await ownModesOf(my, connectors),
			owner: my.catalog !== undefined,
			spend: await my.spend(),
		};
	}

	/**
	 * What a list page's frame shows the reader: the sidebar's conversations (`conversations`, when the route listed them
	 * already), who they are, and their settings.
	 */
	async function frameOf(c: Context, my: Me, conversations?: readonly ChatSummary[]) {
		const language = languageOf(c);
		return {
			conversations: conversations ?? (await my.list(language)),
			viewer: await viewerOf(my),
			documents: agent.computer,
			apps: agent.appsOn(),
			language,
			theme: themeOf(c),
			timeZone: config.timeZone,
			assetVersion: assetVersion(),
		};
	}

	/**
	 * Who wrote what in a conversation, for its transcript: the reader, its owner, and everyone's names. Its owner is
	 * read on its own, not from the listing, which leaves out a quiet run; a draft is the reader's.
	 */
	async function authorsOf(my: Me, id: ConversationId | undefined): Promise<Authors> {
		return {
			viewer: my.person,
			owner: id === undefined ? my.person : await my.owner(id),
			people: await my.people(),
		};
	}

	/** The versions of the notes a transcript's answers changed, which their chips' undo reads, as the reader sees them. */
	async function versionsOf(my: Me, entries: ConversationView["entries"]): Promise<NoteVersions> {
		const ids = [...editsIn(entries).keys()];
		return new Map(await Promise.all(ids.map(async (id) => [id, await my.notes.versions(id)] as const)));
	}

	/**
	 * A whole page: the draft when nothing is open, in a project when `project` names one, or an open conversation with
	 * its committed state.
	 */
	async function renderPage(c: Context, open?: { id: ConversationId; view: PageView }, project?: number) {
		const language = languageOf(c);
		const my = me(c);
		const conversations = await my.list(language, open?.id);
		const notes = await my.notes.read();
		const inProject = projectNote(notes, project);
		const html = await (
			<Page
				conversations={conversations}
				notes={notes}
				active={open?.id}
				view={open?.view}
				panel={open === undefined ? undefined : await my.library.context(open.id)}
				viewer={await viewerOf(my)}
				authors={await authorsOf(my, open?.id)}
				versions={open === undefined ? undefined : await versionsOf(my, open.view.entries)}
				requests={open === undefined ? undefined : await my.requestIds(open.id)}
				connectors={open === undefined ? await my.connectors.draft() : await my.connectors.conversation(open.id)}
				model={open === undefined ? await my.model.draft() : await my.model.of(open.id)}
				spend={open === undefined ? undefined : await my.conversationSpend(open.id)}
				dictation={my.transcribe !== undefined}
				cloudVoice={my.speak !== undefined}
				draft={{
					project: inProject === undefined ? undefined : { id: inProject.id, title: inProject.title },
					library: agent.computer,
				}}
				language={language}
				theme={themeOf(c)}
				labels={agent.toolLabels}
				timeZone={config.timeZone}
				mapsKey={config.googleMapsEmbedKey}
				documents={agent.computer}
				apps={agent.appsOn()}
				assetVersion={assetVersion()}
			/>
		).toString();
		return pageResponse(c, html);
	}

	/** A stored text file as the viewer shows it, from at most PREVIEW_BYTES of it; any other file has no preview. */
	async function previewResponse(c: Context, file: { sha: string; size: number; type: string }) {
		if (!isPreviewable(file.type)) {
			return c.notFound();
		}
		const handle = await open(agent.filePath(file.sha));
		let bytes: Buffer;
		try {
			const buffer = Buffer.alloc(Math.min(file.size, PREVIEW_BYTES));
			const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
			bytes = buffer.subarray(0, bytesRead);
		} finally {
			await handle.close();
		}
		const cut = file.size > bytes.length;
		// A cut can split the last character: it is dropped rather than shown as a replacement mark.
		const decoded = new TextDecoder("utf-8").decode(bytes);
		const text = cut ? decoded.replace(/\uFFFD$/, "") : decoded;
		return c.html(await (<FilePreview type={file.type} text={text} cut={cut} language={languageOf(c)} />).toString());
	}

	/**
	 * A stored file's bytes, as a conversation's files and a library's are served: its type comes from its bytes, and
	 * only the images every browser shows open in the page; the rest, SVG and HTML among them, downloads. A sandbox CSP
	 * keeps even those images from running anything as this origin.
	 */
	function fileResponse(c: Context, file: { sha: string; size: number; type: string; name: string }) {
		const inline = isInlineImage(file.type);
		const headers = {
			"Content-Type": inline ? file.type : "application/octet-stream",
			"Content-Length": String(file.size),
			"Content-Disposition": disposition(inline ? "inline" : "attachment", file.name),
			"Content-Security-Policy":
				"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox",
			// Named by its content: the bytes at this URL never change.
			"Cache-Control": "private, max-age=31536000, immutable",
		};
		// Hono answers HEAD by running the GET route and dropping its body unread, which would leave the file open.
		if (c.req.method === "HEAD") {
			return c.body(null, 200, headers);
		}
		const stream = Readable.toWeb(createReadStream(agent.filePath(file.sha))) as ReadableStream<Uint8Array>;
		return c.body(stream, 200, headers);
	}

	/** The Notes page's content: every note the person reads, and why the last change failed when it did. */
	async function notesIndex(my: Me, language: Language, error?: string): Promise<{ main: string; data: NotesData }> {
		const data = await my.notes.read();
		const main = await (
			<NotesIndex data={data} language={language} timeZone={config.timeZone} error={error} />
		).toString();
		return { main: main ?? "", data };
	}

	/**
	 * The Documents page's content: the family's library, and every project's, archived ones too, and why the last
	 * change failed when it did.
	 */
	async function documentsView(my: Me, language: Language, error?: string): Promise<{ main: string; data: NotesData }> {
		const data = await my.notes.read();
		const family = data.notes.find((note) => note.special === "family");
		const projects = await Promise.all(
			data.notes
				.filter((note) => projectNote(data, note.id) !== undefined)
				.map(async (note) => ({
					id: note.id,
					title: note.title,
					archived: note.state === "archived",
					family: note.owner === undefined,
					data: await my.library.read(note.id),
				})),
		);
		const main = await (
			<DocumentsView
				family={family === undefined ? undefined : { note: family.id, data: await my.library.read(family.id) }}
				projects={projects}
				language={language}
				timeZone={config.timeZone}
				error={error}
			/>
		).toString();
		return { main: main ?? "", data };
	}

	/**
	 * Note `id` as the panel shows it, whose versions link the conversations that made them; `undefined` when there is
	 * no such note.
	 */
	async function noteView(
		my: Me,
		language: Language,
		id: number | undefined,
		error?: string,
	): Promise<string | undefined> {
		const data = await my.notes.read();
		const note = data.notes.find((candidate) => candidate.id === id);
		if (note === undefined) {
			return undefined;
		}
		const conversations = await my.list(language);
		const people = await my.people();
		const view = (
			<NoteView
				note={note}
				data={data}
				versions={await my.notes.versions(note.id)}
				titles={new Map(conversations.map((chat) => [chat.id as number, chat.title]))}
				names={(email: string) => nameOf(people, email)}
				language={language}
				timeZone={config.timeZone}
				error={error}
			/>
		);
		return (await view.toString()) ?? "";
	}

	/** The panel's region for note `id`, with its stream; one that only says so for a note that is not there. */
	async function noteRegion(my: Me, language: Language, id: number | undefined): Promise<string> {
		const view = await noteView(my, language, id);
		const region =
			view === undefined ? (
				<NoteRegion>
					<NoteGone language={language} />
				</NoteRegion>
			) : (
				<NoteRegion id={id}>{raw(view)}</NoteRegion>
			);
		return (await region.toString()) ?? "";
	}

	/**
	 * The answer to a change: the panel's note when it came from there, which closes once the note is deleted for good
	 * (`note-gone`, app/panel.js); otherwise the content of the page it came from, a project's, the Documents page or the
	 * Notes page, the home page once its project is gone. With why it failed when it did.
	 */
	async function notesResponse(c: Context, error?: string) {
		const language = languageOf(c);
		const my = me(c);
		if (c.req.header("hx-target") === "note-panel") {
			const view = await noteView(my, language, numberParam(c, "id"), error);
			if (view === undefined) {
				c.header("HX-Trigger", "note-gone");
				return c.body(null, 204);
			}
			return c.html(view);
		}
		const project = projectOn(c);
		if (project !== undefined) {
			const view = await projectView(my, language, project, await my.list(language), error);
			if (view === undefined) {
				c.header("HX-Redirect", "/");
				return c.body(null, 204);
			}
			return c.html(view.main);
		}
		if (pathOn(c) === "/library") {
			return c.html((await documentsView(my, language, error)).main);
		}
		if (pathOn(c) === "/projects") {
			return c.html((await projectsView(my, language, await my.list(language), error)).main);
		}
		return c.html((await notesIndex(my, language, error)).main);
	}

	/** The page again, saying why a change could not be made; an error that is not the notes' own is thrown on. */
	function refused(c: Context, error: unknown) {
		if (error instanceof NoteError) {
			return notesResponse(c, t(languageOf(c), "noteSaveFailed", { reason: error.message }));
		}
		if (error instanceof LibraryError) {
			return notesResponse(c, t(languageOf(c), "librarySaveFailed", { reason: error.message }));
		}
		throw error;
	}

	/** Make a change to the notes, and answer with what it came from. */
	async function noteChange(c: Context, change: () => Promise<unknown>) {
		try {
			await change();
		} catch (error) {
			return refused(c, error);
		}
		return notesResponse(c);
	}

	/** Apply `edit` to the note the route names: `#<id>`, so a title that looks like another never misleads. */
	function editNote(c: Context, edit: Omit<NoteEdit, "note">) {
		const id = numberParam(c, "id");
		if (id === undefined) {
			return c.notFound();
		}
		return noteChange(c, () => me(c).notes.edit({ note: `#${id}`, ...edit }));
	}

	/** An edit form for note `id`, or a 404 when there is no such note, or nothing of it to edit there. */
	async function noteForm(c: Context, form: (note: Note, language: Language) => EditForm | undefined) {
		const id = numberParam(c, "id");
		const note = (await me(c).notes.read()).notes.find((candidate) => candidate.id === id);
		const fragment = note === undefined || note.state === "trashed" ? undefined : form(note, languageOf(c));
		if (fragment === undefined) {
			return c.notFound();
		}
		return c.html(String(await fragment));
	}

	/** Calls `listener` when the notes or the conversations change: the titles a note's versions show are theirs. */
	function notesChanged(listener: () => void): () => void {
		const threads = agent.subscribeThreads(listener);
		const notes = agent.subscribeNotes(listener);
		return () => {
			threads();
			notes();
		};
	}

	/** Calls `listener` when the notes, the conversations or the schedules change. */
	function schedulesChanged(listener: () => void): () => void {
		const notes = notesChanged(listener);
		const schedules = agent.subscribeSchedules(listener);
		return () => {
			notes();
			schedules();
		};
	}

	/** The projects a schedule row names and its form offers: those `data` holds, archived ones marked. */
	function projectOptions(data: NotesData): ProjectOption[] {
		return data.notes.flatMap((note) => {
			const project = projectNote(data, note.id);
			return project === undefined
				? []
				: [
						{
							id: project.id,
							title: project.title,
							archived: project.state === "archived",
						},
					];
		});
	}

	/** What a list of schedules needs beyond them, for `my` person. */
	async function scheduleProps(my: Me, language: Language, data?: NotesData): Promise<ScheduleListProps> {
		const people = await my.people();
		return {
			person: my.person,
			names: (email: string) => nameOf(people, email),
			projects: projectOptions(data ?? (await my.notes.read())),
			models: await my.model.draft(),
			language,
			timeZone: config.timeZone,
		};
	}

	/** The Scheduled page's content, and why the last change failed when it did. */
	async function scheduledView(my: Me, language: Language, error?: string): Promise<{ main: string; data: NotesData }> {
		const data = await my.notes.read();
		const main = await (
			<ScheduledView items={await my.schedules.list()} error={error} {...(await scheduleProps(my, language, data))} />
		).toString();
		return { main: main ?? "", data };
	}

	/** The Projects page's content, and why the last change failed when it did. */
	async function projectsView(
		my: Me,
		language: Language,
		conversations: readonly ChatSummary[],
		error?: string,
	): Promise<{ main: string; data: NotesData }> {
		const data = await my.notes.read();
		const main = await (
			<ProjectsView
				notes={data}
				conversations={conversations}
				language={language}
				timeZone={config.timeZone}
				error={error}
			/>
		).toString();
		return { main: main ?? "", data };
	}

	/** A project's page title and content, or `undefined` when `id` is not a project. */
	async function projectView(
		my: Me,
		language: Language,
		id: number | undefined,
		conversations: readonly ChatSummary[],
		error?: string,
	): Promise<{ title: string; main: string; data: NotesData; note: Note } | undefined> {
		const data = await my.notes.read();
		const note = projectNote(data, id);
		if (note === undefined) {
			return undefined;
		}
		const schedules = (await my.schedules.list()).filter(
			(item) => item.schedule.project === note.id && item.schedule.archived !== true,
		);
		// Only a change made on a page names someone: the note's card says who.
		const people = note.changed.by === "page" && note.changed.person !== undefined ? await my.people() : undefined;
		const main = await (
			<ProjectView
				note={note}
				conversations={conversations.filter((chat) => chat.project?.id === note.id)}
				titles={new Map(conversations.map((chat) => [chat.id as number, chat.title]))}
				names={people === undefined ? undefined : (email: string) => nameOf(people, email)}
				library={agent.computer ? await my.library.read(note.id) : undefined}
				schedules={
					schedules.length === 0 ? undefined : (
						<ScheduleList items={schedules} {...(await scheduleProps(my, language, data))} />
					)
				}
				language={language}
				timeZone={config.timeZone}
				error={error}
			/>
		).toString();
		return { title: note.title, main: main ?? "", data, note };
	}

	return {
		me,
		renderChrome,
		renderThreads,
		threadsResponse,
		onConversation,
		ownModesOf,
		viewerOf,
		frameOf,
		authorsOf,
		versionsOf,
		renderPage,
		previewResponse,
		fileResponse,
		notesIndex,
		documentsView,
		noteView,
		noteRegion,
		notesResponse,
		noteChange,
		editNote,
		noteForm,
		notesChanged,
		schedulesChanged,
		projectOptions,
		scheduledView,
		projectsView,
		projectView,
	};
}

/** The views of one app (`createViews`). */
export type Views = ReturnType<typeof createViews>;
