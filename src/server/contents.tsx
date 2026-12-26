// The content of each page that is not a conversation, `#notes-main`'s, and of a note in the panel: what its route
// draws, its stream sends again, and a change made on it answers with (`changes.tsx`). A function's `error` says why
// the last change failed.

import { raw } from "hono/html";
import { config } from "../config.ts";
import type { ChatSummary } from "../extensions/conversations/chat-list.ts";
import type { Note, NotesData } from "../extensions/notes/note-model.ts";
import { projectNote } from "../extensions/notes/notes.ts";
import { nameOf } from "../extensions/people/people.ts";
import { DocumentsView } from "../ui/documents.tsx";
import { NoteGone, NoteRegion, NoteView } from "../ui/note.tsx";
import { NotesIndex } from "../ui/notes.tsx";
import { ProjectsView, ProjectView } from "../ui/projects.tsx";
import { type ProjectOption, RoutineList, type RoutineListProps, RoutinesView } from "../ui/routines.tsx";
import { type Context, languageOf, me } from "./http.ts";
import { onAny, type Subscribe } from "./stream.ts";

/** A page's content, and the notes it was drawn from, which its frame lists too. */
type Content = { main: string; data: NotesData };

/** The Notes page's content: every note the person reads. */
export async function notesIndex(c: Context, error?: string): Promise<Content> {
	const data = await me(c).notes.read();
	const main = await (
		<NotesIndex data={data} language={languageOf(c)} timeZone={config.timeZone} error={error} />
	).toString();
	return { main, data };
}

/** The Documents page's content: the family's library, and every project's, archived ones too. */
export async function documentsView(c: Context, error?: string): Promise<Content> {
	const my = me(c);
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
			language={languageOf(c)}
			timeZone={config.timeZone}
			error={error}
		/>
	).toString();
	return { main, data };
}

/**
 * Note `id` as the panel shows it, whose versions link the conversations that made them; `undefined` when there is
 * no such note.
 */
export async function noteView(c: Context, id: number | undefined, error?: string): Promise<string | undefined> {
	const my = me(c);
	const language = languageOf(c);
	const data = await my.notes.read();
	const note = data.notes.find((candidate) => candidate.id === id);
	if (note === undefined) {
		return undefined;
	}
	const conversations = await my.list(language);
	const people = await my.people();
	return (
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
	).toString();
}

/** The panel's region for note `id`, with its stream; one that only says so for a note that is not there. */
export async function noteRegion(c: Context, id: number | undefined): Promise<string> {
	const view = await noteView(c, id);
	const region =
		view === undefined ? (
			<NoteRegion>
				<NoteGone language={languageOf(c)} />
			</NoteRegion>
		) : (
			<NoteRegion id={id}>{raw(view)}</NoteRegion>
		);
	return region.toString();
}

/** The projects a routine row names and its form offers: those `data` holds, archived ones marked. */
export function projectOptions(data: NotesData): ProjectOption[] {
	return data.notes.flatMap((note) => {
		const project = projectNote(data, note.id);
		return project === undefined
			? []
			: [{ id: project.id, title: project.title, archived: project.state === "archived" }];
	});
}

/** What a list of routines needs beyond them. */
async function routineListProps(c: Context, data: NotesData): Promise<RoutineListProps> {
	const my = me(c);
	const people = await my.people();
	return {
		person: my.person,
		names: (email: string) => nameOf(people, email),
		projects: projectOptions(data),
		models: await my.model.draft(),
		language: languageOf(c),
		timeZone: config.timeZone,
	};
}

/** The Scheduled page's content. */
export async function routinesView(c: Context, error?: string): Promise<Content> {
	const my = me(c);
	const data = await my.notes.read();
	const main = await (
		<RoutinesView items={await my.routines.list()} error={error} {...(await routineListProps(c, data))} />
	).toString();
	return { main, data };
}

/** The Projects page's content. */
export async function projectsView(
	c: Context,
	conversations: readonly ChatSummary[],
	error?: string,
): Promise<Content> {
	const data = await me(c).notes.read();
	const main = await (
		<ProjectsView
			notes={data}
			conversations={conversations}
			language={languageOf(c)}
			timeZone={config.timeZone}
			error={error}
		/>
	).toString();
	return { main, data };
}

/** A project's page title and content, or `undefined` when `id` is not a project. */
export async function projectView(
	c: Context,
	id: number | undefined,
	conversations: readonly ChatSummary[],
	error?: string,
): Promise<(Content & { title: string; note: Note }) | undefined> {
	const my = me(c);
	const data = await my.notes.read();
	const note = projectNote(data, id);
	if (note === undefined) {
		return undefined;
	}
	const routines = (await my.routines.list()).filter(
		(item) => item.routine.project === note.id && item.routine.archived !== true,
	);
	// Only a change made on a page names someone: the note's card says who.
	const people = note.changed.by === "page" && note.changed.person !== undefined ? await my.people() : undefined;
	const main = await (
		<ProjectView
			note={note}
			conversations={conversations.filter((chat) => chat.project?.id === note.id)}
			titles={new Map(conversations.map((chat) => [chat.id as number, chat.title]))}
			names={people === undefined ? undefined : (email: string) => nameOf(people, email)}
			library={c.get("agent").computer ? await my.library.read(note.id) : undefined}
			routines={
				routines.length === 0 ? undefined : <RoutineList items={routines} {...(await routineListProps(c, data))} />
			}
			language={languageOf(c)}
			timeZone={config.timeZone}
			error={error}
		/>
	).toString();
	return { title: note.title, main, data, note };
}

/** Says when the notes or the conversations change: the titles a note's versions show are theirs. */
export const notesChanged = (c: Context): Subscribe =>
	onAny(c.get("agent").subscribeThreads, c.get("agent").subscribeNotes);

/** Says when the notes, the conversations or the routines change. */
export const routinesChanged = (c: Context): Subscribe => onAny(notesChanged(c), c.get("agent").subscribeRoutines);
