// What a person does with the libraries (`library.ts`), which the interface calls Documents: a page's changes to their
// files, what a conversation's panel shows of them, the composer's switch that gives a conversation the library or
// takes it away, and the family's files a person allows a conversation on a request's card.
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
import { Allowed } from "../connectors/connector-model.ts";
import type { Connectors } from "../connectors/connectors.ts";
import { BadFile, Files, removedKey, type StoredFile, type Upload } from "../conversations/files.ts";
import type { Messenger } from "../conversations/messaging.ts";
import { readable, type ThreadState } from "../conversations/threads.ts";
import { openCall, sentBefore } from "../conversations/transcript.ts";
import type { NotesData, Source } from "../notes/note-model.ts";
import { readNotes } from "../notes/notes.ts";
import { GRANT, type GrantData } from "../questions/ask.ts";
import {
	type AddMode,
	addToLibrary,
	emptyLibrary,
	familyNote,
	grantFiles,
	grantOf,
	LIBRARY_REQUEST_TOOL,
	Library,
	type LibraryData,
	LibraryError,
	type LibraryRequestDetails,
	libraryNote,
	ownsLibrary,
	removeFromLibrary,
	requestedFiles,
	requestedPaths,
	restoreLibraryVersion,
	setDescription,
	takesLibraryAway,
	writeLibrary,
} from "./library.ts";
import { librariesOf } from "./library-tools.ts";

const context = BACKGROUND_CONTEXT;

/**
 * What a conversation's panel shows of its libraries, with a sandbox: the family's, the files it was granted, and
 * whether it reads them.
 */
export type LibraryContext = {
	family: { note: number; data: LibraryData };
	/** The library files the conversation lists: those the person allowed, and its project's it opened. */
	granted: StoredFile[];
	/** Whether the conversation reads the library: a chat started without it has none. */
	access: boolean;
};

/**
 * What a conversation's panel shows beside its transcript: its project, with a sandbox its libraries, the files the
 * person deleted, by `removedKey`, which the transcript shows as deleted too, and the tools allowed there.
 */
export type PanelContext = {
	project?: { note: number; title: string };
	library?: LibraryContext;
	removed: readonly string[];
	/** The tools on Ask a person allowed for the rest of the conversation, by name (`modes.ts`), to take back. */
	allowed?: readonly string[];
};

/** What the librarian works with: the open Harness, the stored files, and what the agent does in any conversation. */
type LibrarianDeps = {
	harness: Harness;
	store: FileStore;
	/** The library's extension, none without a sandbox. */
	extensions: { library: Extension | undefined };
	/**
	 * Give a conversation extensions or take them away inside a commit, keeping its other choices: the extension
	 * of a routine's run until it settles, and the connectors it has off.
	 */
	select: Connectors["select"];
	conversations: {
		threadOf(id: ConversationId): Promise<ThreadState>;
		/** Thread `id`, which `person` reads; NotYours when they do not. */
		readThread(id: ConversationId, person: string): Promise<ThreadState>;
		/** A stored file named for a message or a library; BadFile when it is not stored. */
		describeUpload(named: { sha: string; name: string }): Promise<Upload>;
	} & Pick<Messenger, "sendDecision" | "withheld">;
};

export function librarian(deps: LibrarianDeps) {
	const { harness, store, extensions, select } = deps;
	const { threadOf, readThread, describeUpload, sendDecision, withheld } = deps.conversations;

	/** Whether conversation `id` reads the library: it does, unless it was started without it, or there is no sandbox. */
	async function libraryAccess(id: ConversationId): Promise<boolean> {
		if (extensions.library === undefined) {
			return false;
		}
		return !takesLibraryAway((await harness.snapshot(AgentDoc, id, context))?.extensions);
	}

	/**
	 * Give a conversation the library, or take it away: its agent removes the library's extension, so its prompt has no
	 * index and the model no library tool. Nothing without a sandbox.
	 */
	async function setLibraryAccess(conversation: Conversation, on: boolean): Promise<void> {
		const library = extensions.library;
		if (library === undefined) {
			return;
		}
		await harness.commit((tx) => select(tx, conversation.id, new Map([[library, on]])), context);
	}

	/**
	 * Answer a request to read the family library's files: the files the person allowed (`paths`, of those the
	 * request asks for, and none when they refused) are listed in the conversation's files first, so its workspace gets
	 * them, then their answer is its next message, which the model reads as text, with the files its card offered that
	 * left the library meanwhile. Only an open request takes one, once: the request ID is the call's.
	 */
	async function grant(
		conversation: Conversation,
		call: string,
		paths: readonly string[],
		allow: boolean,
		language: Language,
		person: string,
	): Promise<"sent" | "closed"> {
		const requestId = `grant:${call}`;
		if (await sentBefore(harness, conversation.id, requestId)) {
			return "sent";
		}
		const asked = await openCall(conversation, call, LIBRARY_REQUEST_TOOL);
		const libraries = await librariesOf(harness, conversation.id, context);
		const family = libraries.family;
		if (asked === undefined || family === undefined) {
			return "closed";
		}
		// Nothing is allowed while a limit keeps the answer from the model: the card waits for it to be raised.
		if (await withheld(conversation, person, requestId)) {
			return "sent";
		}
		const card = (asked.details as LibraryRequestDetails | undefined) ?? { paths: requestedPaths(asked.arguments) };
		const requested = requestedFiles(libraries, card);
		const gone = card.paths.filter((path) => requestedFiles(libraries, { paths: [path] }).length === 0);
		const chosen = new Set(paths);
		const allowed = allow ? requested.filter(({ path }) => chosen.has(path)) : [];
		const refused = requested.filter((file) => !allowed.includes(file));
		await harness.commit(
			(tx) =>
				grantFiles(
					tx,
					conversation.id,
					allowed.map(({ file }) => grantOf(file, family.note, "library")),
				),
			context,
		);
		const data: GrantData = {
			call,
			allowed: allowed.map(({ path }) => path),
			refused: refused.map(({ path }) => path),
			...(gone.length === 0 ? {} : { gone }),
			by: person,
		};
		const lines: string[] = [];
		if (data.allowed.length > 0) {
			lines.push(
				`I allow ${data.allowed.join(", ")} in this conversation: it is in library/ in your directory before your next command.`,
			);
		}
		if (data.refused.length > 0) {
			lines.push(`I do not allow ${data.refused.join(", ")}: go on without it.`);
		}
		if (gone.length > 0) {
			lines.push(`The library no longer has ${gone.join(", ")}: go on without it.`);
		}
		return sendDecision(conversation, person, language, {
			requestId,
			text: lines.join("\n"),
			entry: { kind: GRANT, data },
		});
	}

	return {
		/** Give a conversation the library, or take it away. */
		setAccess: setLibraryAccess,
		grant,
		/**
		 * What `person` does with the libraries they read: the family's, which everyone fills on the Documents page and
		 * from a conversation's files, their projects' and the family's projects', which their conversations fill. Each
		 * change throws a LibraryError, with the reason to show, when it cannot be made, as for a library they do not read.
		 */
		of(person: string, visibleNotes: () => Promise<NotesData>, by: () => Source) {
			return {
				async read(note: number): Promise<LibraryData> {
					const id = libraryNote(await visibleNotes(), note);
					return (await harness.snapshot(Library, String(id), context)) ?? emptyLibrary();
				},
				/**
				 * Add a stored file uploaded on the library's page: under a name the library has, a new version of that
				 * file, the earlier one kept to restore. That is how a file is replaced, with no button of its own.
				 */
				async upload(note: number, named: { sha: string; name: string }, language: Language): Promise<void> {
					const id = libraryNote(await visibleNotes(), note);
					const file = await describeUpload(named).catch((error: unknown) => {
						throw error instanceof BadFile ? new LibraryError("the file is not stored any more: add it again.") : error;
					});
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
					const id = libraryNote(await visibleNotes(), note);
					const listed = readable(await threadOf(conversation), person)
						? (await harness.snapshot(Files, conversation, context))?.files.find(
								(file) => file.sha === sha && file.name === name,
							)
						: undefined;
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
					const id = libraryNote(await visibleNotes(), note);
					await harness.commit(
						(tx) => writeLibrary(tx, id, (data) => setDescription(data, file, text, language)),
						context,
					);
				},
				async remove(note: number, file: number): Promise<void> {
					const id = libraryNote(await visibleNotes(), note);
					await harness.commit((tx) => writeLibrary(tx, id, (data) => removeFromLibrary(data, file)), context);
				},
				async restore(note: number, file: number, at: number): Promise<void> {
					const id = libraryNote(await visibleNotes(), note);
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
					if (!isSha(sha) || !ownsLibrary(await visibleNotes(), note)) {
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
				/**
				 * What conversation `id`'s panel shows beside it, one they read: its project, with a sandbox the family's
				 * library, the files it was granted, and whether it reads them, and the files deleted from it.
				 */
				async context(id: ConversationId): Promise<PanelContext> {
					await readThread(id, person);
					const libraries = await librariesOf(harness, id, context);
					const project =
						libraries.project === undefined
							? undefined
							: { note: libraries.project.note, title: libraries.project.title };
					const files = await harness.snapshot(Files, id, context);
					const removed = (files?.removed ?? []).map(removedKey);
					const allowed = Object.keys((await harness.snapshot(Allowed, id, context))?.tools ?? {});
					if (extensions.library === undefined || libraries.family === undefined) {
						return { project, removed, allowed };
					}
					const library: LibraryContext = {
						family: libraries.family,
						granted: (files?.files ?? []).filter((file) => file.origin === "library"),
						access: await libraryAccess(id),
					};
					return { project, library, removed, allowed };
				},
				/** Give the conversation the library, or take it away. */
				setAccess: setLibraryAccess,
				family: async () => familyNote(await readNotes(harness, context)),
			};
		},
	};
}
