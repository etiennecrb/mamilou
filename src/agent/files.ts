// The files of a conversation: what the person attached to a message, what the assistant handed back with
// `create_artifact` (an artifact), what a tool of the app brought in from a source it trusts (an asset, such as a
// picture from Wikimedia Commons), and the library's files it was granted (`library.ts`): the family's, once the
// person allowed them in this conversation, and its project's. A file belongs to the conversations that list it, and to
// the libraries that list it.
//
// Uploads, assets and granted files go into the conversation's workspace, in `attachments/`, `assets/`, `library/` and
// `project/`: the sandbox has no network, so a file from elsewhere reaches it only through the app, which lists it first.
//
// The bytes are under DATA_DIR/files, one file per content, named by its SHA-256: outside SQLite, which Pi Durable
// owns, and stored once however often they are attached. Which files a conversation has is its `app.files` document,
// so a fork inherits them and a deleted thread's list goes with the rest of its data at the purge. At startup,
// `sweep()` removes the stored files that no conversation and no library lists any more.

import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm, stat, utimes } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { defineDoc, type EntryRecord, type ToolExecutionApi } from "@earendil-works/pi-durable";
import { SCREEN_MESSAGE } from "./apps-model.ts";
import { ANSWER, APPROVAL, GRANT } from "./ask.ts";
import { CALENDAR_ANSWER } from "./calendar.ts";
import { SCHEDULED, SCHEDULING } from "./schedules.ts";
import { visible } from "./text.ts";

/**
 * A message or a library names a file it cannot carry: one not stored (an upload swept away while its page stayed open) or one its
 * upload refused, which only a forged form sends.
 */
export class BadFile extends Error {}

/** Largest file a person can attach, or the assistant can hand over. */
export const FILE_MAX = 25_000_000;

/** How long a stored file nobody lists is kept: a page may still hold an upload whose message is not sent yet. */
const UNLISTED_GRACE_MS = 24 * 60 * 60 * 1000;

/** How much of a file `fileType()` reads. */
const HEAD_BYTES = 4096;

/** Longest file name kept, its extension included. */
const NAME_MAX = 120;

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
 * asset's among its assets: it is the file's path in `attachments/` or `assets/`. A library's file names the library (its
 * note) and its file there, whose current version it lists; its name is unique in that library.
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
 * (`restore`), which only a fork has (`forkIn` in `forks.ts`), until each is put back or let go (`workspace.ts`).
 * Version 2 added `removed`, which a version 1 list has none of; `restore` came with no version of its own, and a list
 * without it has nothing to put back.
 */
export const Files = defineDoc<ConversationFiles>({
	kind: "app.files",
	version: 2,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ files: [] }),
	migrate: (value) => value as unknown as ConversationFiles,
	// A short list of small records: stored whole at every change, like `app.title`.
	checkpointWhen: () => true,
});

/**
 * A message from a person, placed as this entry instead of `pi.user`, so the transcript shows its files under its text
 * and who wrote it. The model still gets a user message: the text, and a line per file.
 */
export const MESSAGE = "app.message";
/**
 * A message from a person: its text, its files, who wrote it (`by`, an address), the notes changed meanwhile that it
 * told the model of (`since`), and the entry of MODELS it went out on when that changed (`model`). One without `by`, from before there were people, or a plain `pi.user` entry, is the
 * conversation's owner's.
 */
export type MessageData = {
	text: string;
	files: StoredFile[];
	by?: string;
	since?: NoteChangeShown[];
	model?: ModelSwitch;
};

/**
 * The entry of MODELS a message went out on, when the one before it went out on another (`model-choice.ts`): the
 * transcript says so above it, and the model never reads it. The entry, by name, and who picked it, unless MODELS
 * changed under the conversation.
 */
export type ModelSwitch = { entry: string; by?: string };

/**
 * A note that changed elsewhere since the conversation last read it, as the message that told the model of it shows
 * above it (`shownChange` in `messaging.ts`): the boxes ticked and unticked, and the other lines added or removed, -1 when only the change
 * is known.
 */
export type NoteChangeShown = { id: number; title: string; ticked: number; unticked: number; lines: number };

/**
 * Whether an entry is a message from the person, with files or without, or their answer to a question card, to a
 * request to read the library's files, to a proposed change to the calendar, to a proposed schedule or to a call held
 * for approval; or a scheduled run's message, or a screen's, which stand for the person's.
 */
export function isMessageEntry(entry: Pick<EntryRecord, "kind">): boolean {
	return (
		entry.kind === "pi.user" ||
		entry.kind === MESSAGE ||
		entry.kind === ANSWER ||
		entry.kind === GRANT ||
		entry.kind === APPROVAL ||
		entry.kind === CALENDAR_ANSWER ||
		entry.kind === SCHEDULED ||
		entry.kind === SCHEDULING ||
		entry.kind === SCREEN_MESSAGE
	);
}

/** A file larger than the limit, refused while it was being stored. */
export class FileTooLarge extends Error {
	constructor(readonly max: number) {
		super(`file larger than ${max} bytes`);
	}
}

const SHA = /^[0-9a-f]{64}$/;

export function isSha(value: string): boolean {
	return SHA.test(value);
}

export type FileStore = ReturnType<typeof openFileStore>;

/** The stored files, in `dir`, which is created with the first one. */
export function openFileStore(dir: string) {
	function pathOf(sha: string): string {
		if (!isSha(sha)) {
			throw new Error(`not a file hash: ${sha}`);
		}
		return join(dir, sha);
	}

	/** Moves a written temporary file to its hash; the same bytes already stored are kept, and dated as new. */
	async function settle(temp: string, sha: string): Promise<void> {
		const target = pathOf(sha);
		if ((await sizeOf(target)) !== undefined) {
			await rm(temp, { force: true });
			const now = new Date();
			await utimes(target, now, now);
			return;
		}
		await rename(temp, target);
	}

	async function sizeOf(path: string): Promise<number | undefined> {
		try {
			return (await stat(path)).size;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				return undefined;
			}
			throw error;
		}
	}

	return {
		/** The stored file's path, to stream it. */
		path: pathOf,
		/**
		 * Store `source`, hashing it while it is written, so a large upload is never held in memory. Throws `FileTooLarge`
		 * past `max` bytes, leaving nothing behind.
		 */
		async put(
			source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
			max = FILE_MAX,
		): Promise<{ sha: string; size: number }> {
			await mkdir(dir, { recursive: true });
			const temp = join(dir, `.upload-${randomUUID()}`);
			const hash = createHash("sha256");
			const handle = await open(temp, "wx");
			let size = 0;
			try {
				for await (const chunk of source) {
					size += chunk.byteLength;
					if (size > max) {
						throw new FileTooLarge(max);
					}
					hash.update(chunk);
					await handle.write(chunk);
				}
				// The message that lists it is committed next: the bytes must be on disk first.
				await handle.sync();
			} catch (error) {
				await handle.close();
				await rm(temp, { force: true });
				throw error;
			}
			await handle.close();
			const sha = hash.digest("hex");
			await settle(temp, sha);
			return { sha, size };
		},
		/** The size of a stored file, or `undefined` when there is none with this hash. */
		async size(sha: string): Promise<number | undefined> {
			return sizeOf(pathOf(sha));
		},
		async read(sha: string): Promise<Buffer> {
			return readFile(pathOf(sha));
		},
		/** The first bytes of a stored file, which `fileType()` reads. */
		async head(sha: string): Promise<Uint8Array> {
			const handle = await open(pathOf(sha), "r");
			try {
				const buffer = new Uint8Array(HEAD_BYTES);
				const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
				return buffer.subarray(0, bytesRead);
			} finally {
				await handle.close();
			}
		},
		/**
		 * Remove the stored files no conversation lists (`listed`), and temporary files a crash left, unless they are
		 * younger than a day: a page may still hold an upload whose message is not sent yet. Returns how many went.
		 */
		async sweep(listed: ReadonlySet<string>, now = Date.now()): Promise<number> {
			let names: string[];
			try {
				names = await readdir(dir);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") {
					return 0;
				}
				throw error;
			}
			let removed = 0;
			for (const name of names) {
				if (listed.has(name)) {
					continue;
				}
				const info = await stat(join(dir, name)).catch(() => undefined);
				if (info === undefined || !info.isFile() || now - info.mtimeMs < UNLISTED_GRACE_MS) {
					continue;
				}
				await rm(join(dir, name), { force: true });
				removed += 1;
			}
			return removed;
		},
	};
}

/** The images every model provider takes inline, and the only files a download shows in the page. */
const INLINE_IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export function isInlineImage(type: string): boolean {
	return INLINE_IMAGES.has(type);
}

/** Whether a type is text a model can read as it is. */
export function isText(type: string): boolean {
	return type.startsWith("text/") || ["application/json", "application/xml", "image/svg+xml"].includes(type);
}

/** Types told by the name, once the bytes say a ZIP, an old Office file or text. */
const BY_EXTENSION: Readonly<Record<string, string>> = {
	docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	odt: "application/vnd.oasis.opendocument.text",
	ods: "application/vnd.oasis.opendocument.spreadsheet",
	odp: "application/vnd.oasis.opendocument.presentation",
	epub: "application/epub+zip",
	zip: "application/zip",
	doc: "application/msword",
	xls: "application/vnd.ms-excel",
	ppt: "application/vnd.ms-powerpoint",
	csv: "text/csv",
	tsv: "text/tab-separated-values",
	md: "text/markdown",
	html: "text/html",
	htm: "text/html",
	css: "text/css",
	ics: "text/calendar",
	vcf: "text/vcard",
	json: "application/json",
	xml: "application/xml",
	svg: "image/svg+xml",
};

const ZIP_TYPES = new Set(["docx", "xlsx", "pptx", "odt", "ods", "odp", "epub", "zip"]);
const OLE_TYPES = new Set(["doc", "xls", "ppt"]);
const TEXT_TYPES = new Set(["csv", "tsv", "md", "html", "htm", "css", "ics", "vcf", "json", "xml", "svg"]);

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
	return signature.every((byte, index) => bytes[offset + index] === byte);
}

const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

/** Whether the bytes read as UTF-8 text: no NUL, and nothing invalid but an unfinished character at the end. */
function looksLikeText(head: Uint8Array): boolean {
	if (head.includes(0)) {
		return false;
	}
	try {
		new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
		return true;
	} catch {
		return false;
	}
}

/**
 * A file's type from its first bytes, and from its name only among the formats those bytes allow: a ZIP may
 * be a Word document, but a file named `.png` whose bytes are HTML is `text/plain`, never a picture or a page. What
 * nothing recognizes is `application/octet-stream`.
 */
export function fileType(bytes: Uint8Array, name: string): string {
	const head = bytes.subarray(0, HEAD_BYTES);
	if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
		return "image/png";
	}
	if (startsWith(head, [0xff, 0xd8, 0xff])) {
		return "image/jpeg";
	}
	if (startsWith(head, ascii("GIF87a")) || startsWith(head, ascii("GIF89a"))) {
		return "image/gif";
	}
	if (startsWith(head, ascii("RIFF")) && startsWith(head, ascii("WEBP"), 8)) {
		return "image/webp";
	}
	if (startsWith(head, ascii("%PDF-"))) {
		return "application/pdf";
	}
	if (startsWith(head, ascii("ftyp"), 4)) {
		const brand = String.fromCharCode(...head.subarray(8, 12));
		if (["heic", "heix", "heim", "heis", "mif1", "msf1"].includes(brand)) {
			return "image/heic";
		}
	}
	const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
	const named = BY_EXTENSION[extension];
	if (startsWith(head, [0x50, 0x4b, 0x03, 0x04])) {
		return ZIP_TYPES.has(extension) && named !== undefined ? named : "application/zip";
	}
	if (startsWith(head, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
		return OLE_TYPES.has(extension) && named !== undefined ? named : "application/octet-stream";
	}
	if (looksLikeText(head)) {
		return TEXT_TYPES.has(extension) && named !== undefined ? named : "text/plain";
	}
	return "application/octet-stream";
}

/**
 * A file name fit for the workspace and a download: its last path segment, without control characters, at most
 * NAME_MAX characters with its extension kept. A name with nothing left is `file`.
 */
export function cleanName(raw: string): string {
	// A lone surrogate, which a model's or a JSON string can carry, cannot be encoded for a download's header. A name
	// reaches the prompt's index and the page, so it keeps nothing a reader cannot see, such as an override that would
	// show `exe.pdf` for `fdp.exe`.
	const base = raw.toWellFormed().split(/[/\\]/).at(-1) ?? "";
	let name = visible(base)
		.replace(/\p{Cc}/gu, "")
		.replace(/\s+/g, " ")
		.trim();
	if (name === "" || name === "." || name === "..") {
		return "file";
	}
	if (name.length > NAME_MAX) {
		const dot = name.lastIndexOf(".");
		const extension = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
		// The cut never splits a character outside the BMP, such as an emoji, in two.
		let keep = NAME_MAX - extension.length;
		if (/[\uD800-\uDBFF]/.test(name[keep - 1] ?? "")) {
			keep -= 1;
		}
		name = `${name.slice(0, keep).trimEnd()}${extension}`;
	}
	return name;
}

/** `name` numbered for its `n`th copy: `facture.pdf`, `facture (2).pdf`. */
export function numbered(name: string, n: number): string {
	if (n === 1) {
		return name;
	}
	const dot = name.lastIndexOf(".");
	return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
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
		let n = 1;
		while (listed.some((file) => file.name === numbered(entry.name, n) && file.sha !== entry.sha)) {
			n += 1;
		}
		const name = numbered(entry.name, n);
		const same = listed.find((file) => file.name === name);
		if (same !== undefined) {
			added.push(same);
			continue;
		}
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

/** A size as the model reads it, in English: "512 bytes", "1.2 kB", "3.4 MB". */
export function formatSize(bytes: number): string {
	if (bytes < 1000) {
		return `${bytes} bytes`;
	}
	if (bytes < 1_000_000) {
		return `${(bytes / 1000).toFixed(1)} kB`;
	}
	return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** The tool that hands a workspace file to the person. Its results carry the file in their details, for the card. */
export const ARTIFACT_TOOL = "create_artifact";

export type ArtifactDetails = { artifact: StoredFile };

/** The artifact a `create_artifact` result made, if it made one. */
export function artifactOf(details: unknown): StoredFile | undefined {
	const artifact = (details as Partial<ArtifactDetails> | undefined)?.artifact;
	return artifact?.origin === "artifact" ? artifact : undefined;
}
