// What a person does with the libraries (`library.ts`), which the interface calls Documents: a page's changes to their
// files, what a conversation's panel shows of them, and the composer's switch that gives a conversation the library or
// takes it away.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	AgentDoc,
	type Conversation,
	type ConversationId,
	type Extension,
	type Harness,
} from "@earendil-works/pi-durable";
import { cleanName } from "../../shared/file-names.ts";
import { type FileStore, isSha } from "../../shared/file-store.ts";
import type { Language } from "../../shared/language.ts";
import {
	type AddMode,
	addToLibrary,
	emptyLibrary,
	type GivenFile,
	Library,
	type LibraryData,
	LibraryError,
	removeFromLibrary,
	restoreLibraryVersion,
	type Source,
	setDescription,
	takesLibraryAway,
	writeLibrary,
} from "./library.ts";
import type { LibraryNeeds } from "./library-needs.ts";
import { librariesOf } from "./library-tools.ts";

const context = BACKGROUND_CONTEXT;

/**
 * What a conversation's panel shows of its libraries, with a sandbox: the family's, the files it was granted, and
 * whether it reads them.
 */
export type LibraryContext = {
	family: { note: number; data: LibraryData };
	/** The library files the conversation lists: those the person allowed, and its project's it opened. */
	granted: GivenFile[];
	/** Whether the conversation reads the library: a chat started without it has none. */
	access: boolean;
};

/** What the librarian works with: the open Harness and the stored files. */
type LibrarianDeps = {
	harness: Harness;
	store: FileStore;
	/** The library's extension, none without a sandbox. */
	extension: Extension | undefined;
};

export function librarian(
	{ harness, store, extension }: LibrarianDeps,
	needs: Pick<
		LibraryNeeds,
		"librariesOf" | "readsLibrary" | "familyLibrary" | "filesOf" | "fileIn" | "uploaded" | "select"
	>,
) {
	/** Whether conversation `id` reads the library: it does, unless it was started without it, or there is no sandbox. */
	async function libraryAccess(id: ConversationId): Promise<boolean> {
		if (extension === undefined) {
			return false;
		}
		return !takesLibraryAway((await harness.snapshot(AgentDoc, id, context))?.extensions);
	}

	/**
	 * Give a conversation the library, or take it away: its agent removes the library's extension, so its prompt has no
	 * index and the model no library tool. Nothing without a sandbox.
	 */
	async function setLibraryAccess(conversation: Conversation, on: boolean): Promise<void> {
		if (extension === undefined) {
			return;
		}
		await harness.commit((tx) => needs.select(tx, conversation.id, extension, on), context);
	}

	return {
		/** Give a conversation the library, or take it away. */
		setAccess: setLibraryAccess,
		/**
		 * What the panel of conversation `id` shows of its libraries, to someone who reads it, which the app checks: the
		 * family's, the files it was granted, and whether it reads them. `undefined` without a sandbox.
		 */
		async shownIn(id: ConversationId): Promise<LibraryContext | undefined> {
			const { family } = await librariesOf(needs, harness, id, context);
			return extension === undefined || family === undefined
				? undefined
				: { family, granted: await needs.filesOf(harness, id, context), access: await libraryAccess(id) };
		},
		/**
		 * What `person` does with the libraries they read: the family's, which everyone fills on the Documents page and
		 * from a conversation's files, their projects' and the family's projects', which their conversations fill. Each
		 * change throws a LibraryError, with the reason to show, when it cannot be made, as for a library they do not read.
		 */
		of(person: string, by: () => Source) {
			const reads = (note: number) => needs.readsLibrary(harness, person, note, context);
			/** Library `note`, which they read, or a LibraryError. */
			async function theirs(note: number): Promise<number> {
				if (!(await reads(note))) {
					throw new LibraryError("There is no such library.");
				}
				return note;
			}
			return {
				async read(note: number): Promise<LibraryData> {
					const id = await theirs(note);
					return (await harness.snapshot(Library, String(id), context)) ?? emptyLibrary();
				},
				/**
				 * Add a stored file uploaded on the library's page: under a name the library has, a new version of that
				 * file, the earlier one kept to restore. That is how a file is replaced, with no button of its own.
				 */
				async upload(note: number, named: { sha: string; name: string }, language: Language): Promise<void> {
					const id = await theirs(note);
					const file = await needs.uploaded(named);
					if (file === undefined) {
						throw new LibraryError("the file is not stored any more: add it again.");
					}
					await harness.commit(
						(tx) => writeLibrary(tx, id, (data) => addToLibrary(data, file, by(), "version", language).data),
						context,
					);
				},
				/**
				 * Add a file conversation `conversation` lists to library `note`: under its name, as a new version of the file
				 * of that name (`version`) or as a file of its own.
				 */
				async add(
					note: number,
					conversation: ConversationId,
					sha: string,
					name: string,
					mode: AddMode,
					language: Language,
				): Promise<void> {
					const id = await theirs(note);
					const listed = await needs.fileIn(harness, person, conversation, { sha, name }, context);
					if (listed === undefined) {
						throw new LibraryError("The conversation has no such file.");
					}
					const file = { sha, name: cleanName(name), size: listed.size, type: listed.type };
					await harness.commit(
						(tx) => writeLibrary(tx, id, (data) => addToLibrary(data, file, by(), mode, language).data),
						context,
					);
				},
				/** Their description of a file, which Mamilou then tidies; empty, Mamilou writes one. */
				async describe(note: number, file: number, text: string, language: Language): Promise<void> {
					const id = await theirs(note);
					await harness.commit(
						(tx) => writeLibrary(tx, id, (data) => setDescription(data, file, text, language)),
						context,
					);
				},
				async remove(note: number, file: number): Promise<void> {
					const id = await theirs(note);
					await harness.commit((tx) => writeLibrary(tx, id, (data) => removeFromLibrary(data, file)), context);
				},
				async restore(note: number, file: number, at: number): Promise<void> {
					const id = await theirs(note);
					await harness.commit(
						(tx) => writeLibrary(tx, id, (data) => restoreLibraryVersion(data, file, at, by())),
						context,
					);
				},
				/**
				 * A version of a library's file, by its hash, to download: `undefined` when a library they read lists no
				 * such version, or its bytes are gone.
				 */
				async version(
					note: number,
					file: number,
					sha: string,
				): Promise<{ sha: string; name: string; size: number; type: string } | undefined> {
					if (!isSha(sha) || !(await reads(note))) {
						return undefined;
					}
					const data = (await harness.snapshot(Library, String(note), context)) ?? emptyLibrary();
					const found = data.files.find((candidate) => candidate.id === file);
					const version = [found?.current, ...(found?.versions ?? [])].find((candidate) => candidate?.sha === sha);
					if (found === undefined || version === undefined || (await store.size(sha)) === undefined) {
						return undefined;
					}
					return { sha, name: found.name, size: version.size, type: version.type };
				},
				/** Give the conversation the library, or take it away. */
				setAccess: setLibraryAccess,
				family: () => needs.familyLibrary(harness, context),
			};
		},
	};
}
