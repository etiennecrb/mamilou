// Files between the conversation and its workspace in the sandbox (`sandbox.ts`): the person's attachments and the
// assets the app's tools fetched go in, the files the assistant makes come back as artifacts, and the images it reads
// come back shrunk (`image-copy.ts`). A fork's workspace starts empty: the artifacts of the history it keeps
// (`artifacts.ts`) are put back in it. `placing.ts` puts the files in, before a tool that touches the workspace runs.

import {
	defineExtension,
	defineTool,
	type Extension,
	section,
	type ToolRegistration,
} from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { cleanName } from "../../shared/file-names.ts";
import { FILE_MAX, formatSize } from "../../shared/file-size.ts";
import type { FileStore } from "../../shared/file-store.ts";
import { fileType } from "../../shared/file-type.ts";
import {
	ARTIFACT_TOOL,
	type ArtifactDetails,
	ASSETS_DIR,
	ATTACHMENTS_DIR,
	Files,
	type StoredFile,
} from "../conversations/files.ts";
import { chatSource } from "../conversations/threads.ts";
import { collectIntoProject } from "../library/library-tools.ts";
import { readImageCopy } from "./image-copy.ts";
import { workspaceFiles } from "./placing.ts";

/**
 * How files reach the person, and the programs `scripts/sprite.sh bootstrap` installs for any file. A section of its
 * own, beside the preamble, since it only applies with a workspace. The skills that cover a kind of file say so in
 * their own section (`skills.ts`), so this one names none.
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
 * The workspace's files: `create_artifact`, and the coding tools wrapped so that the conversation's attachments are in
 * `attachments/` and its assets in `assets/` before they run, as before `create_artifact` reads. Installed beside the
 * coding tools, only when there is a sandbox.
 */
export function workspaceExtension(store: FileStore): Extension {
	const placeFiles = workspaceFiles(store);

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
			await placeFiles(api, context);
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
		name: "sandbox",
		sections: [section("files", () => FILES_GUIDE)],
		tools: [createArtifact],
		wraps: WORKSPACE_TOOLS.map((name) => ({
			kind: "tool" as const,
			tool: name,
			wrap: (tool: ToolRegistration): ToolRegistration => ({
				...tool,
				execute: async (args, api, context) => {
					await placeFiles(api, context);
					return name === "read" ? readImageCopy(tool, args, api, context) : tool.execute(args, api, context);
				},
			}),
		})),
	});
}
