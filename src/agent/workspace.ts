// Files between the conversation and its workspace in the sandbox (`sandbox.ts`): the person's attachments and the
// assets the app's tools fetched go in, the files the assistant makes come back as artifacts, and the images it reads
// come back shrunk.
//
// Attachments and assets are copied in by the conversation's own daemon, so they belong to its user and no other
// conversation can read them, and only before a `read`, `write`, `edit`, `bash` or `create_artifact` call: never when a
// message is sent or an asset fetched, so a sleeping or unreachable sandbox fails neither. Nor, on a Sprite, through
// `sprite.filesystem()`, which acts as the Sprite's `sprite` user, outside the launcher.
//
// The app decodes no image: a phone photo takes several hundred MB to decode, more than the deployment's Machine has to
// spare. `read` gets an image as a copy Pillow makes in the sandbox, upright and within the size models take, which Pi
// Durable's `read` then sends as it is.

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
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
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
	isInlineImage,
	type StoredFile,
	workspacePath,
} from "./files.ts";
import { collectIntoProject } from "./library-tools.ts";
import { chatSource } from "./threads.ts";

/**
 * Where in its workspace the assistant handed `file` over from: the path of the last `create_artifact` call that made
 * it, which a deletion removes too.
 */
export function artifactPath(
	entries: readonly EntryRecord[],
	file: Pick<StoredFile, "sha" | "name">,
): string | undefined {
	// The messages are read here rather than through `steps.ts`, which imports this module.
	const messages = entries.flatMap((entry) => entry.model ?? []);
	const calls = new Set<string>();
	for (const message of messages) {
		const made =
			message.role === "toolResult" && message.toolName === ARTIFACT_TOOL ? artifactOf(message.details) : undefined;
		if (message.role === "toolResult" && made?.sha === file.sha && made.name === file.name) {
			calls.add(message.toolCallId);
		}
	}
	let path: string | undefined;
	for (const message of messages) {
		for (const part of message.role === "assistant" ? message.content : []) {
			const asked = part.type === "toolCall" && calls.has(part.id) ? part.arguments.path : undefined;
			if (typeof asked === "string") {
				path = asked;
			}
		}
	}
	return path;
}

/**
 * How files reach the person, and the programs `scripts/sprite.sh bootstrap` installs for any file. A section of its own,
 * beside the preamble, since it only applies with a workspace. The skills that cover a kind of file say so in their own
 * section (`skills.ts`), so this one names none.
 */
const FILES_GUIDE = [
	`Files the person attaches are in ${ATTACHMENTS_DIR}/ in your directory, and their message lists them: read an image to see it. Files your other tools bring into the conversation, such as the pictures you show, are in ${ASSETS_DIR}/, and the tool's result names them: you have no network, so they are the only files from elsewhere you can use. The person cannot see your directory: to give them a file you made or changed, save it there and call ${ARTIFACT_TOOL} with its path, and never tell them a path. Leave an attachment or an asset as it is and write the result to a new file, named for what it is (budget-2026.xlsx, not output.xlsx).`,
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

/**
 * The workspace's files: `create_artifact`, and the coding tools wrapped so that the conversation's attachments are in
 * `attachments/` and its assets in `assets/` before they run, as before `create_artifact` reads. Installed beside the
 * coding tools, only when there is a sandbox.
 */
export function workspaceExtension(store: FileStore): Extension {
	// The attachments, assets and library files each conversation has in its workspace, as far as this process knows, by
	// hash and path. After a restart a file is looked for once more, and copied only if it is missing: one the assistant
	// edited stays edited. A library file is copied again then, and whenever its version changes. The files the person
	// deleted are removed first, once: the list stops naming their path, so a later file there stays.
	const placed = new Map<ConversationId, Set<string>>();
	// One copy at a time per conversation, so a `read` running beside a `bash` never sees a file half written.
	const placing = new Map<ConversationId, Promise<void>>();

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
		if (gone.size > 0) {
			await api.commit(async (tx) => {
				const files = await tx.doc(Files, api.conversationId);
				files.removed = (files.removed ?? []).map(({ path, ...removed }) =>
					path === undefined || gone.has(path) ? removed : { ...removed, path },
				);
			}, context);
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
