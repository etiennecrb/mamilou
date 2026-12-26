// What the app gives the library (`LibraryNeeds`): which notes have one and who reads them, and the files of a
// conversation, which its own list keeps beside the others (`files.ts`).

import type { ConversationId, Tx } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { allowed } from "../extensions/approvals/gate.ts";
import type { Connectors } from "../extensions/connectors/connectors.ts";
import { BadFile, Files, type RemovedFile, type StoredFile, workspacePath } from "../extensions/conversations/files.ts";
import { audienceOf, readable, Thread, threadState } from "../extensions/conversations/threads.ts";
import type { uploads } from "../extensions/conversations/uploads.ts";
import * as library from "../extensions/library/library.ts";
import type { LibraryNeeds } from "../extensions/library/library-needs.ts";
import * as libraryTools from "../extensions/library/library-tools.ts";
import type { NotesData } from "../extensions/notes/note-model.ts";
import { Notes, notesFor, projectNote, readNotes } from "../extensions/notes/notes.ts";
import type { Charge } from "../shared/complete.ts";
import type { Language } from "../shared/language.ts";

/** The libraries of the notes `notes`: Family's, and each project's, even in the trash. */
export const librariesIn = (notes: NotesData): number[] =>
	notes.notes.filter((note) => note.special === "family" || note.project === true).map((note) => note.id);

/** The note whose library is the family's: Family. */
const familyNote = (notes: NotesData): number | undefined => notes.notes.find((note) => note.special === "family")?.id;

/** `file`, when it is a library's. */
function givenFile({ sha, name, size, type, origin, library }: StoredFile): library.GivenFile | undefined {
	return origin === "library" && library !== undefined ? { sha, name, size, type, origin, library } : undefined;
}

/** The libraries' files among `files`. */
export const givenAmong = (files: readonly StoredFile[]): library.GivenFile[] =>
	files.flatMap((file) => givenFile(file) ?? []);

/** What the library is given that is there before the Harness is. */
const stored = {
	async librariesOf(read, id, context) {
		const thread = await threadState(read, id, context);
		const notes = notesFor(await readNotes(read, context), audienceOf(thread));
		const project = projectNote(notes, thread.project);
		return {
			family: familyNote(notes),
			project: project === undefined ? undefined : { note: project.id, title: project.title },
		};
	},
	async filledBy(tx, id) {
		const thread = await tx.doc(Thread, id);
		return thread.project === undefined
			? undefined
			: projectNote(notesFor(await tx.doc(Notes), audienceOf(thread)), thread.project)?.id;
	},
	projectOf: async (tx, id) => (await tx.doc(Thread, id)).project,
	familyLibrary: async (read, context) => familyNote(await readNotes(read, context)),
	async readsLibrary(read, person, note, context) {
		return librariesIn(notesFor(await readNotes(read, context), { person })).includes(note);
	},
	libraries: async (read, context) => (await readNotes(read, context)).notes.map((note) => note.id),
	filesOf: async (read, id, context) => givenAmong((await read.snapshot(Files, id, context))?.files ?? []),
	async listFiles(tx, id, files) {
		const doc = await tx.doc(Files, id);
		const next = doc.files.map((file) => ({ ...file }));
		for (const given of files) {
			const index = next.findIndex(
				({ origin, library }) =>
					origin === "library" && library?.note === given.library.note && library.file === given.library.file,
			);
			next.splice(index === -1 ? next.length : index, 1, given);
		}
		doc.files = next;
	},
	async dropFiles(tx, id, leaves) {
		const doc = await tx.doc(Files, id);
		const isLeaving = (file: StoredFile) => {
			const given = givenFile(file);
			return given !== undefined && leaves(given);
		};
		const leaving = doc.files.filter(isLeaving);
		if (leaving.length === 0) {
			return;
		}
		// Out of the workspace too before the next command, as a file the person deleted.
		const removed = leaving.map((file): RemovedFile => {
			const path = workspacePath(file);
			return { sha: file.sha, name: file.name, origin: file.origin, ...(path === undefined ? {} : { path }) };
		});
		doc.removed = [...(doc.removed ?? []).map((listed) => ({ ...listed })), ...removed];
		doc.files = doc.files.filter((file) => !isLeaving(file)).map((file) => ({ ...file }));
	},
	async fileIn(read, person, id, { sha, name }, context) {
		if (!readable(await threadState(read, id, context), person)) {
			return undefined;
		}
		return (await read.snapshot(Files, id, context))?.files.find((file) => file.sha === sha && file.name === name);
	},
	allowed,
} satisfies Partial<LibraryNeeds>;

type LibraryNeedsDeps = {
	/** What is open only once the extensions are made: nothing here is asked for before. */
	later: {
		uploads(): Pick<ReturnType<typeof uploads>, "describeUpload">;
		connectors(): Pick<Connectors, "select">;
		/** Where a file is read, apart from every conversation; `undefined` without a sandbox. */
		reading(): ExecutionEnv | undefined;
		charge(): Charge;
	};
};

export function libraryNeeds({ later }: LibraryNeedsDeps): LibraryNeeds {
	return {
		...stored,
		uploaded: (file) =>
			later
				.uploads()
				.describeUpload(file)
				.catch((error: unknown) => {
					if (error instanceof BadFile) {
						return undefined;
					}
					throw error;
				}),
		select: (tx, id, extension, on) => later.connectors().select(tx, id, new Map([[extension, on]])),
		reading: later.reading,
		charge: (answer) => later.charge()(answer),
	};
}

/** Inside a commit, take out of conversation `id`'s files those of every project but `project`, the one it is in. */
export const dropOtherProjects = (tx: Tx, id: ConversationId, project: number | undefined): Promise<void> =>
	library.dropOtherProjects(stored, tx, id, project);

/** Inside a commit, add conversation `id`'s `files` to its project's library, when it is in a project. */
export const collectIntoProject = (
	tx: Tx,
	id: ConversationId,
	files: readonly StoredFile[],
	by: library.Source,
	language?: Language,
): Promise<number> => libraryTools.collectIntoProject(stored, tx, id, files, by, language);
