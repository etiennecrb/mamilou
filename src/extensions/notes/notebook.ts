// What a person does with notes and projects on the pages, beyond what notes.ts stores: their changes, versions and
// sharing, the trash emptied for good, and a project's making, moves, archiving and deletion. Erasing a note goes
// with what belonged to it: a project's library and its conversations' place in it.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, Harness, Tx } from "@earendil-works/pi-durable";
import type { Language } from "../../shared/language.ts";
import { type Conversations, NotYours } from "../conversations/conversations.ts";
import { Files } from "../conversations/files.ts";
import { forEachThread, Thread, versionsOf } from "../conversations/threads.ts";
import { wholeView } from "../conversations/transcript.ts";
import { dropOtherProjects, eraseLibrary } from "../library/library.ts";
import { collectIntoProject } from "../library/library-tools.ts";
import { giveRoutinesOf } from "../routines/routine-changes.ts";
import type { NoteEdit } from "./note-edit.ts";
import type { EditRevisions, NotesData, Source } from "./note-model.ts";
import { NoteError } from "./note-names.ts";
import { reaches } from "./note-readers.ts";
import {
	editNotes,
	editsIn,
	eraseNotesOf,
	expiredTrash,
	Notes,
	projectNote,
	purgeNotes,
	readNotes,
	readVersions,
	restoreVersion,
	shareFromChip,
	undoEdit,
} from "./notes.ts";
import type { NotesNeeds } from "./notes-needs.ts";

const context = BACKGROUND_CONTEXT;

/**
 * Erase notes in the trash for good, and what belonged to them: a project's library, and the conversations' place in
 * it, which would otherwise come back with a note of the same id. Inside a commit.
 */
async function purgeWhole(tx: Tx, ids: readonly number[]): Promise<number[]> {
	const purged = await purgeNotes(tx, ids);
	if (purged.length === 0) {
		return purged;
	}
	await endProjects(tx, purged);
	return purged;
}

/**
 * Empty the libraries of the notes `ids` and take the conversations out of their projects, which would otherwise come
 * back with a project of the same id. Inside a commit.
 */
async function endProjects(tx: Tx, ids: readonly number[]): Promise<void> {
	const gone = new Set(ids);
	for (const id of ids) {
		await eraseLibrary(tx, id);
	}
	await forEachThread(tx, async (thread, id) => {
		if (thread.project !== undefined && gone.has(thread.project)) {
			delete thread.project;
			await dropOtherProjects(tx, id, undefined);
		}
	});
}

/**
 * Inside the commit that removes `leaver` from the family (`leaving.ts`): erase their notes and projects for good, in
 * any state, with their versions and their libraries, and the versions of the notes that stay saved while they were
 * theirs (`eraseNotesOf`). The family's notes and documents and every other person's stay as they are, with the
 * leaver's address where one says who wrote or added something. No older revision of a document this changes keeps
 * what it erased; the files' bytes go at the next start's sweep.
 *
 * It reads and writes documents only, so it runs anywhere in that commit, after a table write too, and before or after
 * the leaver's conversations are deleted (`removeThreadsOf` in `forget.ts`). It takes no conversation out of a project
 * as `endProjects` does: a person's project holds only their private conversations, which that deletion takes, and a
 * note's id is never given twice. Run again, it changes nothing. Returns the ids of the notes and projects it erased.
 */
export async function removeNotesOf(tx: Tx, leaver: string): Promise<number[]> {
	const erased = await eraseNotesOf(tx, leaver);
	for (const id of erased) {
		await eraseLibrary(tx, id);
	}
	return erased;
}

/** Erase the notes that have been in the trash TRASH_DAYS, inside the commit of its nightly job (`clocks.ts`). */
export async function emptyTrash(tx: Tx, at: number): Promise<void> {
	const expired = expiredTrash(await tx.doc(Notes), at);
	if (expired.length > 0) {
		await purgeWhole(tx, expired);
	}
}

/** What the notebook works with: the open Harness, whether there is a sandbox, and two of the agent's own. */
type NotebookDeps = {
	harness: Harness;
	/** With a sandbox, a conversation moved into a project brings its files into the project's library. */
	computer: boolean;
	/** Conversation `id`'s thread, for what only its owner does; NotYours for anyone else. */
	ownThread: Conversations["ownThread"];
	/** The same, for what everyone who reads it does. */
	readThread: Conversations["readThread"];
	/** Whether a conversation has a page a note may link (`NotesNeeds`). */
	hasPage: NotesNeeds["hasPage"];
	/** Tidies a project's summary in the background (`project-summary.ts`). */
	tidyProject(note: number): void;
};

export function notebook(deps: NotebookDeps) {
	const { harness, computer, ownThread, readThread, hasPage, tidyProject } = deps;
	return {
		/**
		 * What `person` does with notes and projects: `visibleNotes` are those they read, and `by` says a change is
		 * theirs from a page. Each change throws a NoteError, with the reason to show, when it cannot be made.
		 */
		of(person: string, visibleNotes: () => Promise<NotesData>, by: () => Source) {
			const audience = { person } as const;

			/**
			 * The revisions of each call of conversation `id`'s transcript that changed note `note`, which its chip acts on:
			 * NotYours unless they read both.
			 */
			async function chipEdits(id: ConversationId, note: number): Promise<EditRevisions[]> {
				await readThread(id, person);
				const conversation = await harness.conversation(id, context);
				if (conversation === undefined || !(await visibleNotes()).notes.some((visible) => visible.id === note)) {
					throw new NotYours(`note ${note} is not one ${person} reads`);
				}
				const { entries } = await wholeView(conversation, await conversation.context(context));
				return editsIn(entries).get(note) ?? [];
			}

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
					async purge(ids: readonly number[]) {
						const visible = new Set((await visibleNotes()).notes.map((note) => note.id));
						return harness.commit(
							(tx) =>
								purgeWhole(
									tx,
									ids.filter((id) => visible.has(id)),
								),
							context,
						);
					},
					/**
					 * Give their note to the family, for good: a topic note, or a project with its library, its routines and its
					 * conversations, all shared from then on, as a family project's are.
					 */
					async share(id: number): Promise<void> {
						await harness.commit(async (tx) => {
							const result = await editNotes(tx, { note: `#${id}`, family: true }, by(), audience, hasPage);
							if (result.note.project !== true) {
								return;
							}
							await forEachThread(tx, (thread) => {
								if (thread.project === id && thread.shared !== true) {
									thread.shared = true;
								}
							});
							await giveRoutinesOf(tx, id);
						}, context);
					},
				},
				/** The chips under an answer, each for one note it changed. */
				chips: {
					/**
					 * Undo an answer's `edit` of note `note` in conversation `id`, from its chip, or do it again (`redo`): only
					 * for a conversation and a note they read, and an edit its transcript holds. A NoteError says why it cannot
					 * be made.
					 */
					async undoEdit(
						id: ConversationId,
						note: number,
						edit: EditRevisions,
						seen: number,
						redo: boolean,
					): Promise<void> {
						const calls = await chipEdits(id, note);
						const made = calls.some((call) => call.after === edit.after);
						const from = calls.some((call) => call.before === edit.before);
						if (!made || !from) {
							throw new NotYours(`conversation ${id} made no such edit of note ${note}`);
						}
						await harness.commit((tx) => undoEdit(tx, note, edit, seen, redo, by(), audience), context);
					},
					/**
					 * Give note `note` to the family from its chip under an answer of conversation `id`, as the chip drew it at
					 * revision `seen`: only for a conversation and a note they read, which its transcript started. A NoteError
					 * says why it cannot be given: the family's already, a project, in the trash, or changed since
					 * (`shareFromChip`).
					 */
					async shareNote(id: ConversationId, note: number, seen: number): Promise<void> {
						if (!(await chipEdits(id, note)).some((call) => call.before === undefined)) {
							throw new NotYours(`conversation ${id} did not start note ${note}`);
						}
						await harness.commit((tx) => shareFromChip(tx, note, seen, by(), audience), context);
					},
				},
				/**
				 * Projects: a layer over a note, which conversations belong to (`notes.ts`, `conversations.access`). A person
				 * makes them, from the sidebar or a thread's menu, moves their conversations into and out of them, and deletes
				 * them on their page; a family project is everyone's to change.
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
					 * Put their conversation `id` in project `project`, or in none. In a family project it is shared, and in one
					 * of their own it is private again: a project's conversations are read by those who read its note. With a
					 * sandbox, the files it was given and made go into the project's library, for its other conversations,
					 * described in `language`.
					 */
					async move(id: ConversationId, project: number | undefined, language?: Language): Promise<void> {
						await ownThread(id, person);
						const target = project === undefined ? undefined : projectNote(await visibleNotes(), project);
						if (project !== undefined && target === undefined) {
							throw new NoteError("There is no such project.");
						}
						await harness.commit(async (tx) => {
							for (const version of await versionsOf(tx, id)) {
								const thread = await tx.doc(Thread, version);
								await dropOtherProjects(tx, version, target?.id);
								if (target === undefined) {
									delete thread.project;
									continue;
								}
								thread.project = target.id;
								if (target.owner === undefined) {
									thread.shared = true;
								} else {
									delete thread.shared;
								}
								if (computer) {
									const files = (await tx.doc(Files, version)).files;
									await collectIntoProject(tx, version, files, by(), language);
								}
							}
						}, context);
					},
					/**
					 * Archive project `id`, or bring it back: archived, it leaves the sidebar's projects and the ones a
					 * conversation can be added to, and its note the prompt's index, while its conversations, its note and its
					 * library stay as they are.
					 */
					async archive(id: number, archived: boolean): Promise<void> {
						if (projectNote(await visibleNotes(), id) === undefined) {
							throw new NoteError("There is no such project.");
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
					/**
					 * Delete project `id`: its conversations stay, in no project, shared still when it was the family's, and its
					 * library's files go, but in the conversations they were given to. Its note stays a topic note, or goes to
					 * the trash with `trashNote`. One already deleted, from another page, is done.
					 */
					async remove(id: number, trashNote: boolean): Promise<void> {
						if (projectNote(await visibleNotes(), id) === undefined) {
							return;
						}
						await harness.commit(async (tx) => {
							await editNotes(
								tx,
								{ note: `#${id}`, project: false, ...(trashNote ? { state: "trashed" as const } : {}) },
								by(),
								audience,
								hasPage,
							);
							await endProjects(tx, [id]);
						}, context);
					},
				},
			};
		},
	};
}
