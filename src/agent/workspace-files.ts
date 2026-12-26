// What the app gives the sandbox to share files between a conversation and its workspace: where the bytes are, which
// files the conversation has, and what becomes of one the assistant hands over.

import {
	ASSETS_DIR,
	ATTACHMENTS_DIR,
	filesToPlace,
	listArtifact,
	placedFiles,
} from "../extensions/conversations/files.ts";
import { chatSource } from "../extensions/conversations/threads.ts";
import { collectIntoProject } from "../extensions/library/library-tools.ts";
import type { SandboxNeeds } from "../extensions/sandbox/workspace.ts";
import type { FileStore } from "../shared/file-store.ts";

/** A workspace's files: the conversation's, with their bytes in `store`. */
export function workspaceNeeds(store: FileStore): SandboxNeeds {
	return {
		store,
		attachments: ATTACHMENTS_DIR,
		assets: ASSETS_DIR,
		filesOf: filesToPlace,
		settled: placedFiles,
		handOver: async (tx, id, artifact, at) => {
			// Without the conversation once it was deleted, as when this commits just after the deletion.
			const by = await chatSource(tx, id, { at });
			await listArtifact(tx, id, artifact);
			// In a project, its library keeps it for the project's other conversations: a file of the same name is a new
			// version of it.
			await collectIntoProject(tx, id, [artifact], by);
		},
	};
}
