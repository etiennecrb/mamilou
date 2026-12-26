// What the library needs of the app it is in.

import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ConversationId, DocumentReader, Extension, ToolExecutionApi, Tx } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { Charge } from "../../shared/complete.ts";
import type { GivenFile, NewFile } from "./library.ts";

type Reader = Pick<DocumentReader, "snapshot">;

/** What the app gives the library. A library goes by its note's number; people are known by their address. */
export type LibraryNeeds = {
	/**
	 * The libraries conversation `id` reads, as `read` has them: the family's, and its project's, with the project's
	 * name, when whoever reads the conversation reads that project. A private project's shared conversation does not.
	 */
	librariesOf: (
		read: Reader,
		id: ConversationId,
		context: Context,
	) => Promise<{ family: number | undefined; project: { note: number; title: string } | undefined }>;
	/** Inside a commit, the project library conversation `id` fills, as that commit reads it: the one it reads, or none. */
	filledBy: (tx: Tx, id: ConversationId) => Promise<number | undefined>;
	/**
	 * Inside a commit, the project conversation `id` is in, as that commit reads it, even one in the trash: it lists no
	 * other project's files.
	 */
	projectOf: (tx: Tx, id: ConversationId) => Promise<number | undefined>;
	/** The family's library, as `read` has it: `undefined` before there is one. */
	familyLibrary: (read: Reader, context: Context) => Promise<number | undefined>;
	/** Whether note `note` has a library and `person` reads it, as `read` has them: false for a note there is none of. */
	readsLibrary: (read: Reader, person: string, note: number, context: Context) => Promise<boolean>;
	/** Every library there may be, as `read` has them, the empty ones too. */
	libraries: (read: Reader, context: Context) => Promise<number[]>;

	/** The libraries' files conversation `id` lists, as `read` has them: none of its other files. */
	filesOf: (read: Reader, id: ConversationId, context: Context) => Promise<GivenFile[]>;
	/**
	 * Inside a commit, list `files` in conversation `id`, each in place of the same library's file listed before: its
	 * workspace has them before its next command.
	 */
	listFiles: (tx: Tx, id: ConversationId, files: readonly GivenFile[]) => Promise<void>;
	/**
	 * Inside a commit, take out of conversation `id` the libraries' files that `leaves` names: each leaves its workspace
	 * before its next command. It writes nothing when there are none.
	 */
	dropFiles: (tx: Tx, id: ConversationId, leaves: (file: GivenFile) => boolean) => Promise<void>;
	/**
	 * What the bytes `sha` are that conversation `id` lists under `name`, for `person` to add them to a library:
	 * `undefined` when it lists no such file, or they don't read it.
	 */
	fileIn: (
		read: Reader,
		person: string,
		id: ConversationId,
		file: { sha: string; name: string },
		context: Context,
	) => Promise<{ size: number; type: string } | undefined>;
	/** A file a page uploaded, its name cleaned and its type read from its bytes; `undefined` when it is stored no more. */
	uploaded: (file: { sha: string; name: string }) => Promise<NewFile | undefined>;

	/** Inside a commit, give conversation `id` extension `extension`, or take it away, its other choices kept. */
	select: (tx: Tx, id: ConversationId, extension: Extension, on: boolean) => Promise<void>;
	/**
	 * Who said yes to the call that `api` is, and what it then does: what the tool's rule of `libraryApprovals` made of
	 * their choice (`choose`). `undefined` when nobody did, whatever the reason: the call then gives nothing.
	 */
	allowed: (
		api: Pick<ToolExecutionApi, "memo">,
		context: Context,
	) => Promise<{ by: string; runs: JsonValue } | undefined>;
	/** Where a file is read, apart from every conversation; `undefined` without a sandbox: then no file is described. */
	reading: () => ExecutionEnv | undefined;
	/** Counts what each description costs. */
	charge: Charge;
};
