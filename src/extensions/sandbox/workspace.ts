// Files between the conversation and its workspace in the sandbox (`sandbox.ts`): the person's attachments and the
// assets the app's tools fetched go in, the files the assistant makes come back as artifacts, and the images it reads
// come back shrunk (`image-copy.ts`). A fork's workspace starts empty: the artifacts of the history it keeps are put back
// in it. `placing.ts` puts the files in, before a tool that touches the workspace runs.

import type { Context } from "@earendil-works/chord/context";
import {
	type ConversationId,
	type DocumentReader,
	defineExtension,
	defineTool,
	type Extension,
	section,
	type ToolRegistration,
	type Tx,
} from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { cleanName } from "../../shared/file-names.ts";
import { FILE_MAX, formatSize } from "../../shared/file-size.ts";
import type { FileStore } from "../../shared/file-store.ts";
import { fileType } from "../../shared/file-type.ts";
import { readImageCopy } from "./image-copy.ts";
import { workspaceFiles } from "./placing.ts";

/** The tool that hands a workspace file to the person. Its results carry the file in their details (`artifact`). */
export const ARTIFACT_TOOL = "create_artifact";

/** A file the assistant handed over, as its call returns it: its bytes in the store, its name and its type. */
export type Artifact = { sha: string; name: string; size: number; type: string; origin: "artifact" };

/** A stored file, and its path in a workspace, relative to it. */
export type StoredAt = { sha: string; path: string };

/** A file to put back in a workspace, where the assistant handed it over from, under `name`. */
export type PutBack = StoredAt & { name: string };

/** What the workspace is to hold of its conversation's files. */
export type WorkspaceFiles = {
	/**
	 * What the conversation lists. Of two at one path, the last is the one to have. With `replace` it takes the place of
	 * another file there; without, what the conversation has at that path since is left as it is.
	 */
	files: readonly (StoredAt & { replace: boolean })[];
	/** What the person deleted, to take out of the workspace. */
	removed: readonly StoredAt[];
	/**
	 * What a fork's history handed over, to put back, each until it is `settled`; one that is no longer `listed`, since
	 * the person deleted it, is not put back.
	 */
	restore: readonly (PutBack & { listed: boolean })[];
};

/** What the sandbox needs of the app to share files between a conversation and its workspace. */
export type SandboxNeeds = {
	/** Where the bytes of every file are. */
	store: FileStore;
	/** The folder of a workspace the person's attachments go in, relative to it, as the model reads it. */
	attachments: string;
	/** The folder the files the app's other tools fetched go in, the same way. */
	assets: string;
	/** What conversation `id`'s workspace is to hold, as `read` has it now. */
	filesOf: (read: DocumentReader, id: ConversationId, context: Context) => Promise<WorkspaceFiles>;
	/**
	 * Record what was done of it, inside a commit: the paths in `gone` are not to be taken out again, and only `left` is
	 * still to be put back.
	 */
	settled: (tx: Tx, id: ConversationId, done: { gone: ReadonlySet<string>; left: readonly PutBack[] }) => Promise<void>;
	/**
	 * Hand `artifact` to whoever reads conversation `id`, inside the commit of the call that made it at `at`: the
	 * conversation has it once, however often the call runs.
	 */
	handOver: (tx: Tx, id: ConversationId, artifact: Artifact, at: number) => Promise<void>;
};

/**
 * How files reach the person, and the programs `scripts/sprite.sh bootstrap` installs for any file. A section of its
 * own, beside the preamble, since it only applies with a workspace. The skills that cover a kind of file say so in
 * their own section, so this one names none.
 */
const filesGuide = ({ attachments, assets }: Pick<SandboxNeeds, "attachments" | "assets">) =>
	[
		`Files the person attaches are in ${attachments}/ in your directory, and their message lists them: read an image to see it. Files your other tools bring into the conversation, such as the pictures you show, are in ${assets}/, and the tool's result names them: you have no network, so they are the only files from elsewhere you can use. The person cannot see your directory: to give them a file you made or changed, save it there and call ${ARTIFACT_TOOL} with its path, and never tell them a path. Leave an attachment or an asset as it is and write the result to a new file, named for what it is (budget-2026.xlsx, not output.xlsx). When a file you made earlier is missing from your directory, the conversation was branched or a message in it was edited: the files you handed over with ${ARTIFACT_TOOL} are there, where you saved them, and any other you make again.`,
		"pdftotext -layout reads a PDF's text and pdftoppm -png -r 100 renders its pages. pandoc converts between text formats (.docx, .odt, .epub, Markdown, HTML), soffice --headless --convert-to converts and renders office files, tesseract -l fra+eng reads text in an image, and heif-convert turns an iPhone .heic photo into a .jpg. After making a document, render it and look at the result.",
	].join("\n\n");

/**
 * The coding tools, which touch the workspace: before each runs, the conversation's attachments and assets are put in
 * it, as they are before `create_artifact` reads it.
 */
const WORKSPACE_TOOLS = ["read", "write", "edit", "bash"];

/**
 * The workspace's files: `create_artifact`, and the coding tools wrapped so that the conversation's attachments are in
 * `attachments` and its assets in `assets` before they run, as before `create_artifact` reads. Installed beside the
 * coding tools, only when there is a sandbox.
 */
export function workspaceExtension(needs: SandboxNeeds): Extension {
	const { store, handOver } = needs;
	const placeFiles = workspaceFiles(needs);
	const guide = filesGuide(needs);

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
			const artifact: Artifact = { sha, name, size, type: fileType(bytes, name), origin: "artifact" };
			await api.commit((tx) => handOver(tx, api.conversationId, artifact, api.now()), context);
			return {
				output: [
					{
						type: "text",
						text: `${name} (${formatSize(size)}) is in the conversation, with a download button, under what you wrote before this call.`,
					},
				],
				details: { artifact },
			};
		},
	});

	return defineExtension({
		name: "sandbox",
		sections: [section("files", () => guide)],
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
