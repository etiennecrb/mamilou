// What a person does on the pages with their notes, beyond what notes.ts stores: their changes and versions, and a
// project's making and archiving. What reaches past the notes, such as a project's library and its conversations when
// it is given to the family or deleted, is the app's.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { NoteEdit } from "./note-edit.ts";
import type { NotesData, Source } from "./note-model.ts";
import { NoteError } from "./note-names.ts";
import { reaches } from "./note-readers.ts";
import { editNotes, projectNote, readNotes, readVersions, restoreVersion } from "./notes.ts";
import type { NotesNeeds } from "./notes-needs.ts";

const context = BACKGROUND_CONTEXT;

/** What the notebook works with. */
type NotebookDeps = Pick<NotesNeeds, "hasPage"> & {
	harness: Harness;
	/** Tidies a project's summary in the background (`project-summary.ts`). */
	tidyProject(note: number): void;
};

export function notebook(deps: NotebookDeps) {
	const { harness, hasPage, tidyProject } = deps;
	return {
		/**
		 * What `person` does with notes and projects: `visibleNotes` are those they read, and `by` says a change is
		 * theirs from a page. Each change throws a NoteError, with the reason to show, when it cannot be made.
		 */
		of(person: string, visibleNotes: () => Promise<NotesData>, by: () => Source) {
			const audience = { person } as const;

			return {
				notes: {
					read: visibleNotes,
					/**
					 * A note's earlier versions they may read: one saved while the note was another person's stays theirs once
					 * it is given to the family, with whatever its owner deleted before giving it.
					 */
					async versions(id: number) {
						const visible = (await visibleNotes()).notes.some((note) => note.id === id);
						const versions = visible ? await readVersions(harness, id, context) : [];
						return versions.filter((version) => reaches(audience, version.note.owner));
					},
					/** A change from the page. A project's summary they wrote is then tidied, in the background. */
					async edit(edit: NoteEdit) {
						const before = await readNotes(harness, context);
						const result = await harness.commit((tx) => editNotes(tx, edit, by(), audience, hasPage), context);
						// Only a summary they changed: one they left alone stays as it is.
						const was = before.notes.find((note) => note.id === result.note.id)?.summary;
						if (result.note.project === true && result.note.summary !== was) {
							tidyProject(result.note.id);
						}
						return result;
					},
					restore: (id: number, at: number) =>
						harness.commit((tx) => restoreVersion(tx, id, at, by(), audience), context),
				},
				/**
				 * Projects: a layer over a note, which conversations belong to (`notes.ts`). A person makes them, from the
				 * sidebar or a thread's menu; a family project is everyone's to change.
				 */
				projects: {
					/**
					 * A new project of theirs: its note, with the summary they wrote, tidied in the background. Returns its id.
					 */
					async create(title: string, summary: string): Promise<number> {
						const words = summary.trim() === "" ? title : summary;
						const result = await harness.commit(
							(tx) =>
								editNotes(tx, { note: title, create: true, summary: words, project: true }, by(), audience, hasPage),
							context,
						);
						tidyProject(result.note.id);
						return result.note.id;
					},
					/**
					 * Archive project `id`, or bring it back: archived, it leaves the sidebar's projects and the ones a
					 * conversation can be added to, and its note the prompt's index, while its conversations, its note and its
					 * library stay as they are.
					 */
					async archive(id: number, archived: boolean): Promise<void> {
						if (projectNote(await visibleNotes(), id) === undefined) {
							throw new NoteError("There is no such project.", "projectGone");
						}
						await harness.commit(
							(tx) =>
								editNotes(
									tx,
									{ note: `#${id}`, project: true, state: archived ? "archived" : "active" },
									by(),
									audience,
									hasPage,
								),
							context,
						);
					},
				},
			};
		},
	};
}
