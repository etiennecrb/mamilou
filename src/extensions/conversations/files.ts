// The files of a conversation: what the person attached to a message, what the assistant handed back with
// `create_artifact` (an artifact), what a tool of the app brought in from a source it trusts (an asset, such as a
// picture from Wikimedia Commons), and the library's files it was granted (`library.ts`): the family's, once the
// person allowed them in this conversation, and its project's. A file belongs to the conversations that list it, and to
// the libraries that list it.
//
// Uploads, assets and granted files go into the conversation's workspace, in `attachments/`, `assets/`, `library/` and
// `project/`: the sandbox has no network, so a file from elsewhere reaches it only through the app, which lists it
// first.
//
// The bytes are in `file-store.ts`. Which files a conversation has is its `conversations.files` document, so a fork
// inherits them and a deleted thread's list goes with the rest of its data at the purge.

import type { Context } from "@earendil-works/chord/context";
import {
	type ConversationId,
	type DocumentReader,
	defineDoc,
	type ToolExecutionApi,
	type Tx,
} from "@earendil-works/pi-durable";
import { cleanName, freeName, isNumberOf } from "../../shared/file-names.ts";
import type { FileStore } from "../../shared/file-store.ts";
import { fileType } from "../../shared/file-type.ts";
import { plain } from "../../shared/stored.ts";

/**
 * A message or a library names a file it cannot carry: one not stored (an upload swept away while its page stayed open)
 * or one its upload refused, which only a forged form sends.
 */
export class BadFile extends Error {}

/** Where a conversation's attachments are in its workspace, relative to its directory. */
export const ATTACHMENTS_DIR = "attachments";
/** Where a conversation's assets are in its workspace, relative to its directory. */
export const ASSETS_DIR = "assets";

type FileOrigin = "upload" | "artifact" | "asset" | "library";

/** Where a library's file is in a workspace: the family's in `library/`, the conversation's project's in `project/`. */
export type LibraryDir = "library" | "project";

/**
 * A file as a conversation lists it. `type` comes from the file's own bytes (`fileType()`), never from the browser
 * that uploaded it or the site it came from. An upload's name is unique among the conversation's uploads, and an
 * asset's among its assets: it is the file's path in `attachments/` or `assets/`. A library's file names the library
 * (its note) and its file there, whose current version it lists; its name is unique in that library.
 */
export type StoredFile = {
	sha: string;
	name: string;
	size: number;
	type: string;
	origin: FileOrigin;
	library?: { note: number; file: number; dir: LibraryDir };
};

/** A file stored for a message not sent yet: what the composer's chip carries. */
export type Upload = Omit<StoredFile, "origin">;

/** A file's path in its conversation's workspace; an artifact has none, since it came from there. */
export function workspacePath(file: StoredFile): string | undefined {
	if (file.origin === "upload") {
		return `${ATTACHMENTS_DIR}/${file.name}`;
	}
	if (file.origin === "asset") {
		return `${ASSETS_DIR}/${file.name}`;
	}
	if (file.origin === "library" && file.library !== undefined) {
		return `${file.library.dir}/${file.name}`;
	}
	return undefined;
}

/**
 * A file the person deleted from the conversation: out of its list, so the start's sweep erases its bytes unless
 * something else lists them, shown as deleted where the transcript has it, and removed from the workspace (`path`)
 * before the conversation's next command.
 */
export type RemovedFile = { sha: string; name: string; origin: FileOrigin; path?: string };

/** The key a deleted file is known by in the transcript and the panel: its bytes and its name. */
export const removedKey = (file: Pick<StoredFile, "sha" | "name">) => `${file.sha}/${file.name}`;

/**
 * A file the assistant handed over in the history a fork keeps, put back in the fork's workspace before its next
 * command: its stored bytes, at the path it was handed over from (`path`, relative to the conversation's directory).
 */
export type HandedOver = { sha: string; name: string; path: string };

/** Whether `files` still list what `made` names as an artifact: the person did not delete its card. */
export const stillListed = (files: readonly StoredFile[], made: Pick<HandedOver, "sha" | "name">) =>
	files.some((file) => file.origin === "artifact" && file.sha === made.sha && file.name === made.name);

type ConversationFiles = { files: StoredFile[]; removed?: RemovedFile[]; restore?: HandedOver[] };

/**
 * The files a conversation lists, those the person deleted from it, and those to put back in its workspace
 * (`restore`), which only a fork has (`forkIn` in `fork-making.ts`), until each is put back or let go (`placing.ts`).
 * Version 2 added `removed`, which a version 1 list has none of; `restore` came with no version of its own, and a list
 * without it has nothing to put back.
 */
export const Files = defineDoc<ConversationFiles>({
	kind: "conversations.files",
	version: 2,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ files: [] }),
	migrate: (value) => value as unknown as ConversationFiles,
	// A short list of small records: stored whole at every change, like `conversations.title`.
	checkpointWhen: () => true,
});

/** The kinds of the documents that say which files a conversation lists. */
export const FILES_KEPT_IN: readonly string[] = [Files.definition.kind];

/** The files conversation `id` lists, as `read` has them. */
export async function listedFiles(
	read: Pick<DocumentReader, "snapshot">,
	id: ConversationId,
	context: Context,
): Promise<readonly StoredFile[]> {
	return (await read.snapshot(Files, id, context))?.files ?? [];
}

/** The files conversation `id` lists, inside a commit, before its first table write. */
export async function listedFilesIn(tx: Tx, id: ConversationId): Promise<StoredFile[]> {
	return plain<StoredFile[]>((await tx.doc(Files, id)).files);
}

/** The files the person deleted from conversation `id`, as `read` has them, by `removedKey`. */
export async function removedKeys(
	read: Pick<DocumentReader, "snapshot">,
	id: ConversationId,
	context: Context,
): Promise<string[]> {
	return ((await read.snapshot(Files, id, context))?.removed ?? []).map(removedKey);
}

/**
 * Add files of one origin to a conversation's files and return them as listed. Each gets a name no other file of that
 * origin has, numbered if needed, since the name is its path in the workspace. The same bytes under the same name, or
 * under a number of it, are the file already listed: a retried send or call lists nothing twice, and a file added
 * again keeps its path.
 */
function addNamed(
	list: StoredFile[],
	origin: "upload" | "asset",
	files: readonly Omit<StoredFile, "origin">[],
): StoredFile[] {
	const added: StoredFile[] = [];
	for (const entry of files) {
		const listed = list.filter((file) => file.origin === origin);
		const same = listed.find((file) => file.sha === entry.sha && isNumberOf(file.name, entry.name));
		if (same !== undefined) {
			added.push(same);
			continue;
		}
		const name = freeName(entry.name, (candidate) => listed.some((file) => file.name === candidate));
		const file: StoredFile = { ...entry, name, origin };
		list.push(file);
		added.push(file);
	}
	return added;
}

/** Add a message's uploads to a conversation's files, each under a name of its own in `attachments/` (`addNamed`). */
export function addUploads(list: StoredFile[], uploads: readonly Omit<StoredFile, "origin">[]): StoredFile[] {
	return addNamed(list, "upload", uploads);
}

/**
 * Where an asset comes from, which shows under it: the work's title, author and license, and its page on the site,
 * which the tool that fetched it builds, never the model.
 */
export type AssetSource = { site: string; url: string; title: string; author?: string; license?: string };

/**
 * What a tool that brought in an asset returns in its details, for the transcript: the asset, where it comes from,
 * whether the tool showed it under the answer or only saved it for the workspace, as a small card, an image's size,
 * and the caption the assistant gave a picture it showed, which is model output, only ever shown as text.
 */
export type AssetDetails = {
	asset: StoredFile;
	source: AssetSource;
	shown: boolean;
	width?: number;
	height?: number;
	caption?: string;
};

/** What a tool that showed several pictures at once returns in its details, in the order it showed them. */
export type ShownPictures = { pictures: AssetDetails[] };

/** The asset a tool result brought in, if it brought one. */
export function assetOf(details: unknown): AssetDetails | undefined {
	const candidate = details as Partial<AssetDetails> | undefined;
	const url: unknown = candidate?.source?.url;
	return candidate?.asset?.origin === "asset" &&
		typeof candidate.shown === "boolean" &&
		typeof url === "string" &&
		url.startsWith("https://") &&
		(candidate.caption === undefined || typeof candidate.caption === "string")
		? (candidate as AssetDetails)
		: undefined;
}

/** Every asset a tool result brought in: the one of a single picture or file, or each picture it showed together. */
export function assetsOf(details: unknown): AssetDetails[] {
	const pictures: unknown = (details as Partial<ShownPictures> | undefined)?.pictures;
	if (Array.isArray(pictures)) {
		return pictures.flatMap((picture) => assetOf(picture) ?? []);
	}
	const single = assetOf(details);
	return single === undefined ? [] : [single];
}

/**
 * Keep a file one of the app's tools fetched for the conversation: stored by its content and listed as an asset,
 * under a name of its own in `assets/`, where the workspace gets it before the next coding tool runs. Its type comes
 * from its bytes. Running again after a crash finds the asset already listed.
 */
export async function keepAsset(
	store: FileStore,
	api: Pick<ToolExecutionApi, "commit" | "conversationId">,
	context: Context,
	bytes: Uint8Array,
	name: string,
): Promise<StoredFile> {
	const { sha, size } = await store.put([bytes]);
	const clean = cleanName(name);
	const file = { sha, name: clean, size, type: fileType(bytes, clean) };
	return api.commit(async (tx) => {
		const doc = await tx.doc(Files, api.conversationId);
		const list = doc.files.map((listed) => ({ ...listed }));
		const [asset] = addNamed(list, "asset", [file]);
		doc.files = list;
		if (asset === undefined) {
			throw new Error("the asset was not listed");
		}
		return asset;
	}, context);
}

/**
 * What conversation `id`'s workspace is to hold, as `read` has it: the files listed there at their paths, a library's in
 * the place of another version of it, those deleted to take out, and those of a fork's history to put back, each with
 * whether the conversation still lists it.
 */
export async function filesToPlace(read: DocumentReader, id: ConversationId, context: Context) {
	const { files = [], removed = [], restore = [] } = (await read.snapshot(Files, id, context)) ?? {};
	return {
		files: files.flatMap((file) => {
			const path = workspacePath(file);
			return path === undefined ? [] : [{ sha: file.sha, path, replace: file.origin === "library" }];
		}),
		removed: removed.flatMap(({ sha, path }) => (path === undefined ? [] : [{ sha, path }])),
		restore: restore.map((made) => ({ ...made, listed: stillListed(files, made) })),
	};
}

/**
 * Record, inside a commit, what conversation `id`'s workspace had of `filesToPlace`: the deleted files at the paths in
 * `gone` name them no more, so a later file there stays, and `left` is what is still to put back.
 */
export async function placedFiles(
	tx: Tx,
	id: ConversationId,
	{ gone, left }: { gone: ReadonlySet<string>; left: readonly HandedOver[] },
): Promise<void> {
	const doc = await tx.doc(Files, id);
	if (gone.size > 0) {
		doc.removed = (doc.removed ?? []).map(({ path, ...file }) =>
			path === undefined || gone.has(path) ? file : { ...file, path },
		);
	}
	if (left.length === 0) {
		delete doc.restore;
	} else {
		doc.restore = left.map(({ sha, name, path }) => ({ sha, name, path }));
	}
}

/**
 * Inside a commit, before its first table write, list libraries' `files` in conversation `id`, each in place of the
 * same library's file listed before: its other version.
 */
export async function listLibraryFiles(
	tx: Tx,
	id: ConversationId,
	files: readonly (StoredFile & Required<Pick<StoredFile, "library">>)[],
): Promise<void> {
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
}

/**
 * Inside a commit, before its first table write, take out of conversation `id`'s files those that `leaves` says, and
 * out of its workspace before the next command, as a file the person deleted.
 */
export async function dropFiles(tx: Tx, id: ConversationId, leaves: (file: StoredFile) => boolean): Promise<void> {
	const doc = await tx.doc(Files, id);
	const files = plain<StoredFile[]>(doc.files);
	const leaving = files.filter(leaves);
	if (leaving.length === 0) {
		return;
	}
	const removed = leaving.map((file): RemovedFile => {
		const path = workspacePath(file);
		return { sha: file.sha, name: file.name, origin: file.origin, ...(path === undefined ? {} : { path }) };
	});
	doc.removed = [...(doc.removed ?? []).map((listed) => ({ ...listed })), ...removed];
	doc.files = files.filter((file) => !leaves(file));
}

/** List `artifact`, which the assistant handed over in conversation `id`, inside a commit: once, however often it is. */
export async function listArtifact(tx: Tx, id: ConversationId, artifact: StoredFile): Promise<void> {
	const doc = await tx.doc(Files, id);
	if (!stillListed(doc.files, artifact)) {
		doc.files = [...doc.files.map((file) => ({ ...file })), artifact];
	}
}

/** What the result of a call that handed a file over keeps, for its card. */
export type ArtifactDetails = { artifact: StoredFile };

/** The artifact a call that hands a file over made, if it made one, from its result's details. */
export function artifactOf(details: unknown): StoredFile | undefined {
	const artifact = (details as Partial<ArtifactDetails> | undefined)?.artifact;
	return artifact?.origin === "artifact" ? artifact : undefined;
}
