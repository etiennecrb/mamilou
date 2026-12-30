// What a change to a note, a library, a project or a routine answers with: what it came from, drawn again, saying why
// when it could not be made.

import { LibraryError } from "../extensions/library/library.ts";
import type { NoteEdit } from "../extensions/notes/note-edit.ts";
import type { Note } from "../extensions/notes/note-model.ts";
import { NoteError } from "../extensions/notes/note-names.ts";
import { RoutineError } from "../extensions/routines/routine-rules.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { type RefusedSave, WAS } from "../ui/form.tsx";
import type { BodyForm } from "../ui/note.tsx";
import { refusalText } from "../ui/refusal-words.ts";
import { documentsView, notesIndex, noteView, projectsView, projectView, routinesView } from "./contents.tsx";
import { threadsResponse } from "./frame.tsx";
import { type Context, goTo, languageOf, me, numberParam, pathOn, projectOn } from "./http.ts";

/**
 * An edit form: where it stands in the page, in place of what it edits, and how it is drawn for a note, as it was typed
 * when its save was `refused`; `undefined` for a note that has nothing of it to edit.
 */
export type NoteForm = {
	region: `#${string}`;
	draw: (note: Note, language: Language, refused?: RefusedSave) => ReturnType<typeof BodyForm> | undefined;
};

/** The refusals a page says, each with the sentence that opens it; any other error is thrown on. */
const REFUSALS = [
	[NoteError, "noteSaveFailed"],
	[LibraryError, "librarySaveFailed"],
	[RoutineError, "routineFailed"],
] as const;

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
		case "/scheduled":
			return (await routinesView(c, error)).main;
		default:
			return (await notesIndex(c, error)).main;
	}
}

/**
 * The answer to a change: the panel's note when it came from there, which closes once the note is deleted for good
 * (`note-gone`, app/panel.js); the sidebar's list, as it is, when it came from a row of it; otherwise the content of
 * the page it came from, the home page once its project is gone. With why it failed when it did, but in the list, which
 * has no place to say it.
 */
export async function changeResponse(c: Context, error?: string) {
	const target = c.req.header("hx-target");
	if (target === "threads") {
		return threadsResponse(c);
	}
	if (target === "note-panel") {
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
export function refusalOf(c: Context, error: unknown): string {
	const language = languageOf(c);
	for (const [kind, key] of REFUSALS) {
		if (error instanceof kind) {
			return t(language, key, { reason: refusalText(language, error) });
		}
	}
	throw error;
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

/** The edit form of the note the route names, `undefined` when it is gone or has nothing of it to edit. */
async function drawForm(c: Context, form: NoteForm, refused?: RefusedSave): Promise<string | undefined> {
	const id = numberParam(c, "id");
	const note = (await me(c).notes.read()).notes.find((candidate) => candidate.id === id);
	const drawn = note === undefined || note.state === "trashed" ? undefined : form.draw(note, languageOf(c), refused);
	return drawn === undefined ? undefined : String(await drawn);
}

/** Answer with an edit form in place of what it edits, or a 404 when there is none (`drawForm`). */
export async function noteForm(c: Context, form: NoteForm) {
	const html = await drawForm(c, form);
	return html === undefined ? c.notFound() : c.html(html);
}

/**
 * Save an edit form: apply the edit its fields ask for (`editOf`) to the note the route names. Refused, the answer is
 * the form as it was typed, saying why, in place of the one that sent it, so nothing typed is lost.
 */
export async function saveForm(c: Context, form: NoteForm, editOf: (typed: Typed) => Omit<NoteEdit, "note">) {
	const id = numberParam(c, "id");
	if (id === undefined) {
		return c.notFound();
	}
	const typed: Typed = {};
	for (const [name, value] of Object.entries(await c.req.parseBody())) {
		if (typeof value === "string") {
			typed[name] = value;
		}
	}
	try {
		await me(c).notes.edit({ note: `#${id}`, ...editOf(typed) });
	} catch (refusal) {
		const error = refusalOf(c, refusal);
		const again = await drawForm(c, form, { typed, error });
		if (again === undefined) {
			return changeResponse(c, error);
		}
		c.header("HX-Retarget", form.region);
		c.header("HX-Reswap", "outerHTML");
		return c.html(again);
	}
	return changeResponse(c);
}

/** What each text field of a form read, by name. */
type Typed = Record<string, string>;

/**
 * What a details form's save changes: each field that no longer reads as it did when the form was opened (`LineField`),
 * so a save never writes back over what changed meanwhile, nor takes a name with a comma in it for two.
 */
export function detailsEdit(typed: Typed): Pick<NoteEdit, "title" | "summary" | "aliases"> {
	const changed = (name: string) => (typed[name] === typed[`${WAS}${name}`] ? undefined : typed[name]);
	return {
		title: changed("title"),
		summary: changed("summary"),
		aliases: changed("aliases")
			?.split(",")
			.map((alias) => alias.trim())
			.filter((alias) => alias !== ""),
	};
}
