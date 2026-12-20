// Files between the conversation and its workspace in the sandbox (`sandbox.ts`): the person's attachments and the
// assets the app's tools fetched go in, the files the assistant makes come back as artifacts, and the images it reads
// come back shrunk. A fork's workspace starts empty: the artifacts of the history it keeps are put back in it.
//
// Attachments and assets are copied in by the conversation's own daemon, so they belong to its user and no other
// conversation can read them, and only before a `read`, `write`, `edit`, `bash` or `create_artifact` call: never when a
// message is sent or an asset fetched, so a sleeping or unreachable sandbox fails neither. Nor, on a Sprite, through
// `sprite.filesystem()`, which acts as the Sprite's `sprite` user, outside the launcher.
//
// The app decodes no image: a phone photo takes several hundred MB to decode, more than the deployment's Machine has to
// spare. `read` gets an image as a copy Pillow makes in the sandbox, upright and within the size models take, which Pi
// Durable's `read` then sends as it is.

import { posix } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import {
	type ConversationId,
	defineExtension,
	defineTool,
	type EntryRecord,
	type Extension,
	section,
	type ToolExecutionApi,
	type ToolExecutionResult,
	type ToolPark,
	type ToolRegistration,
} from "@earendil-works/pi-durable";
import type { ExecutionEnv, FileError } from "@earendil-works/pi-durable/env";
import { DEFAULT_IMAGE_LIMITS } from "@earendil-works/pi-durable/tools";
import { obj, opt, str } from "@earendil-works/pi-schema";
import {
	ARTIFACT_TOOL,
	type ArtifactDetails,
	ASSETS_DIR,
	ATTACHMENTS_DIR,
	artifactOf,
	cleanName,
	FILE_MAX,
	type FileStore,
	Files,
	fileType,
	formatSize,
	type HandedOver,
	isInlineImage,
	type StoredFile,
	stillListed,
	workspacePath,
} from "./files.ts";
import { collectIntoProject } from "./library-tools.ts";
import { conversationDir, remoteFields } from "./sandbox.ts";
import { chatSource } from "./threads.ts";

/**
 * A file the assistant handed over: what a `create_artifact` call made, the path the call named, and the conversation
 * whose workspace it read, which in a fork's history may be one of its parents.
 */
type HandOver = { file: StoredFile; path: string; conversationId: ConversationId };

/** The files the assistant handed over in `entries`, oldest first. */
export function handOvers(entries: readonly EntryRecord[]): HandOver[] {
	const asked = new Map<string, unknown>();
	const made: HandOver[] = [];
	for (const entry of entries) {
		for (const message of entry.model ?? []) {
			for (const part of message.role === "assistant" ? message.content : []) {
				if (part.type === "toolCall" && part.name === ARTIFACT_TOOL) {
					asked.set(part.id, part.arguments.path);
				}
			}
			const file =
				message.role === "toolResult" && message.toolName === ARTIFACT_TOOL ? artifactOf(message.details) : undefined;
			const path = message.role === "toolResult" ? asked.get(message.toolCallId) : undefined;
			if (file !== undefined && typeof path === "string") {
				made.push({ file, path, conversationId: entry.conversationId });
			}
		}
	}
	return made;
}

/**
 * `path`, as a tool of conversation `id` was given it, relative to that conversation's directory, which is its home
 * too: an absolute path under it is made relative, and two spellings of one path (`./a.txt`, `a.txt`) are one.
 * `undefined` for a path that is not inside the directory.
 */
export function inWorkspace(path: string, id: ConversationId): string | undefined {
	if (path.startsWith("file://")) {
		return undefined;
	}
	const asked = path === "~" || path.startsWith("~/") ? `.${path.slice(1)}` : path;
	const inside = posix.isAbsolute(asked) ? posix.relative(conversationDir(id), asked) : posix.normalize(asked);
	if (inside === "" || inside === "." || inside === ".." || inside.startsWith("../")) {
		return undefined;
	}
	// A folder named `~` in the directory is not the home the environment reads a leading `~` as.
	return inside === "~" || inside.startsWith("~/") ? `./${inside}` : inside;
}

/**
 * Where in its workspace the assistant handed `file` over from: the path of the last `create_artifact` call that made
 * it, which a deletion removes too. Relative to the conversation's directory when it is inside the directory of the
 * conversation that handed it over, so a deletion in a fork removes the copy put back there.
 */
export function artifactPath(
	entries: readonly EntryRecord[],
	file: Pick<StoredFile, "sha" | "name">,
): string | undefined {
	const last = handOvers(entries).findLast((made) => made.file.sha === file.sha && made.file.name === file.name);
	return last === undefined ? undefined : (inWorkspace(last.path, last.conversationId) ?? last.path);
}

/**
 * How files reach the person, and the programs `scripts/sprite.sh bootstrap` installs for any file. A section of its own,
 * beside the preamble, since it only applies with a workspace. The skills that cover a kind of file say so in their own
 * section (`skills.ts`), so this one names none.
 */
const FILES_GUIDE = [
	`Files the person attaches are in ${ATTACHMENTS_DIR}/ in your directory, and their message lists them: read an image to see it. Files your other tools bring into the conversation, such as the pictures you show, are in ${ASSETS_DIR}/, and the tool's result names them: you have no network, so they are the only files from elsewhere you can use. The person cannot see your directory: to give them a file you made or changed, save it there and call ${ARTIFACT_TOOL} with its path, and never tell them a path. Leave an attachment or an asset as it is and write the result to a new file, named for what it is (budget-2026.xlsx, not output.xlsx). When a file you made earlier is missing from your directory, the conversation was branched or a message in it was edited: the files you handed over with ${ARTIFACT_TOOL} are there, where you saved them, and any other you make again.`,
	"pdftotext -layout reads a PDF's text and pdftoppm -png -r 100 renders its pages. pandoc converts between text formats (.docx, .odt, .epub, Markdown, HTML), soffice --headless --convert-to converts and renders office files, tesseract -l fra+eng reads text in an image, and heif-convert turns an iPhone .heic photo into a .jpg. After making a document, render it and look at the result.",
].join("\n\n");

/**
 * The coding tools, which touch the workspace: before each runs, the conversation's attachments and assets are put in
 * it, as they are before `create_artifact` reads it.
 */
const WORKSPACE_TOOLS = ["read", "write", "edit", "bash"];

/**
 * Removes `path`, relative to the workspace, as the conversation's own user. A command of the conversation can have
 * taken that user's write permission away from the folder (`chmod a-w project`), which would keep a project's file in
 * a conversation shared or moved since. As the folders' owner the user can always give it back, so a removal that
 * failed does that, for the workspace itself and the path's first folder, and tries once more.
 */
async function removeOwned(env: ExecutionEnv, path: string, context: Context) {
	const removed = await env.remove(path, { force: true }, context);
	const top = path.split("/")[0] ?? "";
	if (removed.ok || path.startsWith("/") || top === "" || top === "." || top === "..") {
		return removed;
	}
	await env.exec(["sh", "-c", 'chmod u+rwx . && chmod -R u+rwX -- "$1"', "sh", top], { timeout: 30 }, context);
	return env.remove(path, { force: true }, context);
}

/** What a `FileError` says when the sandbox answered that the file itself cannot be read or written. */
const FILE_REFUSALS: ReadonlySet<string> = new Set([
	"not_found",
	"permission_denied",
	"not_directory",
	"is_directory",
	"invalid",
]);

/** The system errors a sandbox may answer once and not the next time: it was busy or short of something. */
const PASSING: ReadonlySet<string> = new Set([
	"EIO",
	"EBUSY",
	"EAGAIN",
	"EMFILE",
	"ENFILE",
	"ENOMEM",
	"EINTR",
	"ETIMEDOUT",
]);

/** How many commands try a put-back whose failure may pass, before it is let go. */
const PUT_BACK_TRIES = 3;

/**
 * What a failed file operation says of the sandbox:
 *
 * - `unanswered`: it did not answer (a connection lost, a daemon that did not start, a call aborted), so nothing is
 *   known of the file;
 * - `passing`: it answered with a system error that may be gone at the next try (`PASSING`);
 * - `refused`: it answered anything else about the file, by one of the codes only its answer gives, or by a system
 *   error the environment has no code for (a full or read-only disk, a file where a folder should be, one this list
 *   does not know), which it keeps as the error's cause (`remoteFields`).
 */
function failureOf(error: FileError): "unanswered" | "passing" | "refused" {
	const fields = remoteFields(error.cause);
	const code = fields?.lost === true ? undefined : fields?.code;
	const system = typeof code === "string" && /^E[A-Z]/.test(code) ? code : undefined;
	if (system !== undefined && PASSING.has(system)) {
		return "passing";
	}
	return system !== undefined || FILE_REFUSALS.has(error.code) ? "refused" : "unanswered";
}

/**
 * Puts a file the assistant handed over back at its path in the workspace, from its stored bytes, unless a file is
 * there already: what the conversation has since is never overwritten. The environment writes a file in pieces, so the
 * bytes go under a short name of their own in the same folder first, and are moved once whole: a file at the path is
 * never a cut one, which would then be left as it is.
 *
 * Returns nothing once the put-back is settled, done or let go:
 *
 * - a sandbox that did not answer throws, every time: the command would fail anyway, and so would the next put-back;
 * - a failure that may pass, the sandbox's (`failureOf`) or a stored copy that cannot be read, is returned for the
 *   put-back to be tried again before the next command, while `again()` says so, then is let go;
 * - any other, the file's own (its bytes gone from the store, its path not writable), is let go at once: tried again
 *   before every command, it would stop the conversation's tools for good, and a missing file can be made again.
 *
 * What is let go is said in the log.
 */
async function putBack(
	env: ExecutionEnv,
	store: FileStore,
	made: HandedOver,
	id: ConversationId,
	again: () => boolean,
	context: Context,
): Promise<{ failure: unknown } | undefined> {
	const failed = (error: unknown, failure: ReturnType<typeof failureOf>) => {
		if (failure === "unanswered") {
			throw error;
		}
		if (failure === "passing" && again()) {
			return { failure: error };
		}
		console.error(`putting ${made.path} back in conversation ${id}'s workspace failed`, error);
		return undefined;
	};
	const exists = await env.exists(made.path, context);
	if (!exists.ok) {
		return failed(exists.error, failureOf(exists.error));
	}
	if (exists.value) {
		return undefined;
	}
	let bytes: Uint8Array;
	try {
		bytes = await store.read(made.sha);
	} catch (error) {
		return failed(error, (error as NodeJS.ErrnoException).code === "ENOENT" ? "refused" : "passing");
	}
	// Not the path with a suffix: a name near the system's longest would pass it.
	const whole = `${made.path.slice(0, made.path.lastIndexOf("/") + 1)}.${made.sha.slice(0, 8)}.part`;
	const written = await env.writeFile(whole, bytes, context);
	const moved = written.ok ? await env.renameFile(whole, made.path, context) : written;
	if (moved.ok) {
		return undefined;
	}
	const retry = failed(moved.error, failureOf(moved.error));
	if (retry === undefined) {
		await env.remove(whole, { force: true }, context);
	}
	return retry;
}

/**
 * The workspace's files: `create_artifact`, and the coding tools wrapped so that the conversation's attachments are in
 * `attachments/` and its assets in `assets/` before they run, as before `create_artifact` reads. Installed beside the
 * coding tools, only when there is a sandbox.
 */
export function workspaceExtension(store: FileStore): Extension {
	// The attachments, assets and library files each conversation has in its workspace, as far as this process knows, by
	// hash and path. After a restart a file is looked for once more, and copied only if it is missing: one the assistant
	// edited stays edited. A library file is copied again then, and whenever its version changes. The files the person
	// deleted are removed first, once: the list stops naming their path, so a later file there stays. In a fork, the
	// files its history handed over are put back next, once too (`Files`' `restore`).
	const placed = new Map<ConversationId, Set<string>>();
	// One copy at a time per conversation, so a `read` running beside a `bash` never sees a file half written.
	const placing = new Map<ConversationId, Promise<void>>();
	// How many commands tried a put-back whose failure may pass, by conversation, hash and path, until it is settled.
	// In this process only: after a restart it is tried afresh.
	const tries = new Map<string, number>();

	async function place(api: ToolExecutionApi, context: Context): Promise<void> {
		const env = api.env;
		if (env === undefined) {
			return;
		}
		const doc = await api.snapshot(Files, api.conversationId, context);
		const listed = doc?.files ?? [];
		const gone = new Set<string>();
		for (const { path } of doc?.removed ?? []) {
			if (path !== undefined && !gone.has(path)) {
				const removed = await removeOwned(env, path, context);
				// A copy that cannot be removed, at a path the conversation's user cannot write as an artifact's can be, is
				// let go: tried again before every command, it would stop the conversation's tools for good.
				if (!removed.ok) {
					console.error(`removing ${path} from conversation ${api.conversationId}'s workspace failed`, removed.error);
				}
				gone.add(path);
			}
		}
		// Then the files a fork's history handed over, but those the person deleted since: before what the conversation
		// lists is placed, so a library's file there is the library's copy. The list keeps those to try again, and the
		// command fails once the others are settled: a failure that may pass costs the conversation two commands at most,
		// however many files it has.
		const restore = doc?.restore ?? [];
		const left: HandedOver[] = [];
		let failed: { failure: unknown } | undefined;
		for (const [index, made] of restore.entries()) {
			if (!stillListed(listed, made)) {
				continue;
			}
			const key = `${api.conversationId}/${made.sha}/${made.path}`;
			const again = () => {
				const tried = (tries.get(key) ?? 0) + 1;
				tries.set(key, tried);
				return tried < PUT_BACK_TRIES;
			};
			try {
				const retry = await putBack(env, store, made, api.conversationId, again, context);
				if (retry === undefined) {
					tries.delete(key);
				} else {
					left.push(made);
					failed ??= retry;
				}
			} catch (failure) {
				// No answer: this one and those after it wait for a sandbox that does.
				left.push(...restore.slice(index));
				failed ??= { failure };
				break;
			}
		}
		if (gone.size > 0 || left.length < restore.length) {
			await api.commit(async (tx) => {
				const files = await tx.doc(Files, api.conversationId);
				if (gone.size > 0) {
					files.removed = (files.removed ?? []).map(({ path, ...removed }) =>
						path === undefined || gone.has(path) ? removed : { ...removed, path },
					);
				}
				if (left.length === 0) {
					delete files.restore;
				} else {
					files.restore = left;
				}
			}, context);
		}
		if (failed !== undefined) {
			throw failed.failure;
		}
		const done = placed.get(api.conversationId) ?? new Set<string>();
		placed.set(api.conversationId, done);
		// A file listed again at a path just cleared is copied again.
		for (const key of done) {
			if ([...gone].some((path) => key.endsWith(`/${path}`))) {
				done.delete(key);
			}
		}
		for (const file of listed) {
			const path = workspacePath(file);
			const key = `${file.sha}/${path}`;
			if (path === undefined || done.has(key)) {
				continue;
			}
			const exists = await env.exists(path, context);
			if (!exists.ok) {
				throw exists.error;
			}
			// A library's file is the library's copy, which the assistant leaves as it is: a newer version replaces it.
			if (!exists.value || file.origin === "library") {
				const written = await env.writeFile(path, await store.read(file.sha), context);
				if (!written.ok) {
					throw written.error;
				}
			}
			done.add(key);
		}
	}

	function placeOnce(api: ToolExecutionApi, context: Context): Promise<void> {
		const previous = placing.get(api.conversationId) ?? Promise.resolve();
		const next = previous.catch(() => undefined).then(() => place(api, context));
		placing.set(api.conversationId, next);
		return next;
	}

	const createArtifact = defineTool({
		name: ARTIFACT_TOOL,
		description: [
			"Hand a file from your workspace to the person: the conversation shows it as a card with its name, its size and a download button, where you call this, under what you wrote before the call.",
			"The card keeps the file as it is now; after changing the file, call this again for a new card.",
			`Use it for every file you make or change for the person; it is the only way they can get one. At most ${formatSize(FILE_MAX)}.`,
		].join(" "),
		parameters: obj(
			{
				path: str({ description: "The file's path in your workspace, such as report.docx or out/chart.png." }),
				name: opt(str({ description: "The name the person downloads it under; the file's own name by default." })),
			},
			{ open: true },
		),
		// The file is stored by its content and listed once: running again after a crash changes nothing.
		replay: "safe",
		execute: async (args, api, context) => {
			const env = api.env;
			if (env === undefined) {
				throw new Error("This conversation has no workspace.");
			}
			// The file may be one the app puts there, such as an attachment handed back as it is.
			await placeOnce(api, context);
			const opened = await env.openBinaryReader(args.path, {}, context);
			if (!opened.ok) {
				throw new Error(`Cannot open ${args.path}: ${opened.error.message}`);
			}
			const reader = opened.value;
			let bytes: Uint8Array;
			try {
				const info = await reader.info(context);
				if (!info.ok) {
					throw info.error;
				}
				if (info.value.size > FILE_MAX) {
					throw new Error(`${args.path} is ${formatSize(info.value.size)}; the limit is ${formatSize(FILE_MAX)}.`);
				}
				const read = await reader.read(0, info.value.size, context);
				if (!read.ok) {
					throw read.error;
				}
				bytes = read.value;
			} finally {
				await reader.close(context);
			}
			const { sha, size } = await store.put([bytes]);
			const name = cleanName(args.name?.trim() || args.path);
			const artifact: StoredFile = { sha, name, size, type: fileType(bytes, name), origin: "artifact" };
			await api.commit(async (tx) => {
				// Without the conversation once it was deleted, as when this commits just after the deletion.
				const by = await chatSource(tx, api.conversationId, { at: api.now() });
				const doc = await tx.doc(Files, api.conversationId);
				if (!doc.files.some((file) => file.origin === "artifact" && file.sha === sha && file.name === name)) {
					doc.files = [...doc.files.map((file) => ({ ...file })), artifact];
				}
				// In a project, its library keeps it for the project's other conversations: a file of the same name is a new
				// version of it.
				await collectIntoProject(tx, api.conversationId, [artifact], by);
			}, context);
			return {
				output: [
					{
						type: "text",
						text: `${name} (${formatSize(size)}) is in the conversation, with a download button, under what you wrote before this call.`,
					},
				],
				details: { artifact } satisfies ArtifactDetails,
			};
		},
	});

	return defineExtension({
		name: "workspace",
		sections: [section("files", () => FILES_GUIDE)],
		tools: [createArtifact],
		wraps: WORKSPACE_TOOLS.map((name) => ({
			kind: "tool" as const,
			tool: name,
			wrap: (tool: ToolRegistration): ToolRegistration => ({
				...tool,
				execute: async (args, api, context) => {
					await placeOnce(api, context);
					return name === "read" ? readImageCopy(tool, args, api, context) : tool.execute(args, api, context);
				},
			}),
		})),
	});
}

/**
 * Turns the image at argv[1] upright, shrinks it into a box of argv[3] by argv[4] pixels, flattens it on white and saves
 * it to argv[2] as a JPEG at the quality models are sent: within every model's limits, whatever it was. `draft` lets a
 * JPEG decode at 1/2, 1/4 or 1/8 of its size when that still covers the box. Prints the upright size before and after.
 */
const SHRINK_SCRIPT = `
import sys
from PIL import Image, ImageOps
source, target, width, height = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
with Image.open(source) as image:
    before = image.size if image.getexif().get(0x0112, 1) < 5 else image.size[::-1]
    image.draft(None, (width, height))
    image = ImageOps.exif_transpose(image)
image.thumbnail((width, height))
if image.mode != "RGB":
    image = image.convert("RGBA")
    flat = Image.new("RGB", image.size, "white")
    flat.paste(image, mask=image.getchannel("A"))
    image = flat
image.save(target, "JPEG", quality=80)
print(f"{before[0]}x{before[1]} {image.width}x{image.height}")
`;

/**
 * `read` of an image, given the copy Pillow makes of it in the conversation's own temporary directory, with a note to
 * map coordinates back to the original when it was shrunk. Any other file is read as it is.
 */
async function readImageCopy(
	read: ToolRegistration,
	args: unknown,
	api: ToolExecutionApi,
	context: Context,
): Promise<ToolExecutionResult | ToolPark> {
	const env = api.env;
	const path = (args as { path?: unknown }).path;
	if (env === undefined || typeof path !== "string" || !(await isImage(env, path, context))) {
		return read.execute(args, api, context);
	}
	const temp = await env.createTempFile({ prefix: "image-", suffix: ".jpg" }, context);
	if (!temp.ok) {
		throw temp.error;
	}
	try {
		const { maxWidth, maxHeight } = DEFAULT_IMAGE_LIMITS;
		let stdout = "";
		let stderr = "";
		const ran = await env.exec(
			["python3", "-I", "-c", SHRINK_SCRIPT, path, temp.value, String(maxWidth), String(maxHeight)],
			{
				timeout: 60,
				onOutput: (text, _context, info) => {
					if (info.stream === "stdout") {
						stdout += text;
					} else {
						stderr = (stderr + text).slice(-2000);
					}
				},
			},
			context,
		);
		if (!ran.ok) {
			throw ran.error;
		}
		const sizes = /^(\d+)x(\d+) (\d+)x(\d+)$/m.exec(stdout);
		if (ran.value.exitCode !== 0 || sizes === null) {
			const reason = stderr.trim().split("\n").at(-1) ?? "";
			throw new Error(`Cannot read ${path} as an image${reason === "" ? "" : `: ${reason}`}`);
		}
		const result = await read.execute({ ...(args as object), path: temp.value }, api, context);
		const [, fromWidth, fromHeight, toWidth, toHeight] = sizes;
		// A park goes back as it is: a wrapper never changes one.
		if (result.kind !== undefined || (fromWidth === toWidth && fromHeight === toHeight)) {
			return result;
		}
		const scale = (Number(fromWidth) / Number(toWidth)).toFixed(2);
		const note = `Resized from ${fromWidth}x${fromHeight} to ${toWidth}x${toHeight}. Multiply coordinates by ${scale} to map them to the original.`;
		return {
			...result,
			diagnostics: [...(result.diagnostics ?? []), { severity: "info", code: "image", message: note }],
		};
	} finally {
		await env.remove(temp.value, { force: true }, context);
	}
}

/** Whether a workspace file is an image models take, as its first bytes say; `read` reports one it cannot open. */
async function isImage(env: ExecutionEnv, path: string, context: Context): Promise<boolean> {
	const opened = await env.openBinaryReader(path, {}, context);
	if (!opened.ok) {
		return false;
	}
	try {
		const head = await opened.value.read(0, 16, context);
		return head.ok && isInlineImage(fileType(head.value, path));
	} finally {
		await opened.value.close(context);
	}
}
