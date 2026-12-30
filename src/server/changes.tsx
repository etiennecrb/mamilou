// What a change to a note, a library, a project or a routine answers with: what it came from, drawn again, or why it
// could not be made.

import { LibraryError } from "../extensions/library/library.ts";
import type { NoteEdit } from "../extensions/notes/note-edit.ts";
import type { Note } from "../extensions/notes/note-model.ts";
import { NoteError } from "../extensions/notes/note-names.ts";
import { projectNote } from "../extensions/notes/notes.ts";
import { RoutineError } from "../extensions/routines/routine-rules.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { type RefusedSave, WAS } from "../ui/form.tsx";
import type { BodyForm } from "../ui/note.tsx";
import { refusalText } from "../ui/refusal-words.ts";
import { documentsView, notesIndex, noteView, projectsView, projectView, routinesView } from "./contents.tsx";
import { threadsResponse } from "./frame.tsx";
import { type Context, goTo, languageOf, me, numberParam, pathOn, projectOn, sayWhy } from "./http.ts";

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
async function contentOn(c: Context): Promise<string | undefined> {
	const project = projectOn(c);
	if (project !== undefined) {
		return (await projectView(c, project, await me(c).list(languageOf(c))))?.main;
	}
	switch (pathOn(c)) {
		case "/library":
			return (await documentsView(c)).main;
		case "/projects":
			return (await projectsView(c, await me(c).list(languageOf(c)))).main;
		case "/scheduled":
			return (await routinesView(c)).main;
		default:
			return (await notesIndex(c)).main;
	}
}

/** The part of the page a change came from: the sidebar's list, a row of it; the panel's note; or the page's content. */
function placeOf(c: Context): "threads" | "note-panel" | "page" {
	const target = c.req.header("hx-target");
	return target === "threads" || target === "note-panel" ? target : "page";
}

/** Sends the reader home from the page of a project that is gone, which it says as it goes (`page-gone`). */
function leavePage(c: Context) {
	c.header("HX-Trigger", "page-gone");
	return goTo(c, "/");
}

/**
 * The answer to a change that was made: what it came from, as it is now. The panel closes once its note is deleted for
 * good (`note-gone`, app/panel.js), and a page whose project is gone is left (`leavePage`).
 */
export async function changeResponse(c: Context) {
	const place = placeOf(c);
	if (place === "threads") {
		return threadsResponse(c);
	}
	if (place === "note-panel") {
		const view = await noteView(c, numberParam(c, "id"));
		if (view === undefined) {
			c.header("HX-Trigger", "note-gone");
			return c.body(null, 204);
		}
		return c.html(view);
	}
	const main = await contentOn(c);
	return main === undefined ? leavePage(c) : c.html(main);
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

/**
 * Make a change, and answer with what it came from. Refused, the answer is why, never the page's content with it: the
 * page's stream would draw the content again a moment later, without it. On the page of a project that is gone, that is
 * why, and the page is left as it is after a change that was made.
 */
export async function changed(c: Context, change: () => Promise<unknown>) {
	try {
		await change();
	} catch (error) {
		const why = refusalOf(c, error);
		const project = placeOf(c) === "page" ? projectOn(c) : undefined;
		const gone = project !== undefined && projectNote(await me(c).notes.read(), project) === undefined;
		return gone ? leavePage(c) : sayWhy(c, why, 409);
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
 * the form as it was typed, saying why, in place of the one that sent it, or, once there is no such form, only why: the
 * one that sent it stays. So nothing typed is lost.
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
			return sayWhy(c, error, 409);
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
