// What a change to a note, a library or a project answers with: what it came from, drawn again, saying why when it
// could not be made.

import { LibraryError } from "../agent/library.ts";
import type { NoteEdit } from "../agent/note-edit.ts";
import type { Note } from "../agent/note-model.ts";
import { NoteError } from "../agent/note-names.ts";
import { type Language, type MessageKey, t } from "../i18n.ts";
import type { BodyForm } from "../ui/notes.tsx";
import { documentsView, notesIndex, noteView, projectsView, projectView } from "./contents.tsx";
import { type Context, goTo, languageOf, me, numberParam, pathOn, projectOn } from "./http.ts";

/** What an edit route answers with: a form in place of what it edits. */
type EditForm = ReturnType<typeof BodyForm>;

/** The refusals said on the page, each with its sentence; any other error is thrown on. */
const REFUSALS: readonly [new (...args: never[]) => Error, MessageKey][] = [
	[NoteError, "noteSaveFailed"],
	[LibraryError, "librarySaveFailed"],
];

/** The content of the page a request comes from, the Notes page's by default; `undefined` once its project is gone. */
async function contentOn(c: Context, error?: string): Promise<string | undefined> {
	const project = projectOn(c);
	if (project !== undefined) {
		return (await projectView(c, project, await me(c).list(languageOf(c)), error))?.main;
	}
	switch (pathOn(c)) {
		case "/library":
			return (await documentsView(c, error)).main;
		case "/projects":
			return (await projectsView(c, await me(c).list(languageOf(c)), error)).main;
		default:
			return (await notesIndex(c, error)).main;
	}
}

/**
 * The answer to a change: the panel's note when it came from there, which closes once the note is deleted for good
 * (`note-gone`, app/panel.js); otherwise the content of the page it came from, the home page once its project is gone.
 * With why it failed when it did.
 */
export async function changeResponse(c: Context, error?: string) {
	if (c.req.header("hx-target") === "note-panel") {
		const view = await noteView(c, numberParam(c, "id"), error);
		if (view === undefined) {
			c.header("HX-Trigger", "note-gone");
			return c.body(null, 204);
		}
		return c.html(view);
	}
	const main = await contentOn(c, error);
	return main === undefined ? goTo(c, "/") : c.html(main);
}

/** Why a change was refused, as its page says it; an error that is no refusal is thrown on. */
function refusalOf(c: Context, error: unknown): string {
	const key = REFUSALS.find(([kind]) => error instanceof kind)?.[1];
	if (key === undefined) {
		throw error;
	}
	return t(languageOf(c), key, { reason: (error as Error).message });
}

/** Make a change, and answer with what it came from, saying why when it is refused. */
export async function changed(c: Context, change: () => Promise<unknown>) {
	try {
		await change();
	} catch (error) {
		return changeResponse(c, refusalOf(c, error));
	}
	return changeResponse(c);
}

/** Apply `edit` to the note the route names: `#<id>`, so a title that looks like another never misleads. */
export function editNote(c: Context, edit: Omit<NoteEdit, "note">) {
	const id = numberParam(c, "id");
	if (id === undefined) {
		return c.notFound();
	}
	return changed(c, () => me(c).notes.edit({ note: `#${id}`, ...edit }));
}

/** An edit form for note `id`, or a 404 when there is no such note, or nothing of it to edit there. */
export async function noteForm(c: Context, form: (note: Note, language: Language) => EditForm | undefined) {
	const id = numberParam(c, "id");
	const note = (await me(c).notes.read()).notes.find((candidate) => candidate.id === id);
	const fragment = note === undefined || note.state === "trashed" ? undefined : form(note, languageOf(c));
	if (fragment === undefined) {
		return c.notFound();
	}
	return c.html(String(await fragment));
}
