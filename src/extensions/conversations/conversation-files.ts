// The files a conversation lists, as the people who read it reach them: one to serve or show, and one of its own
// deleted.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import { type FileStore, isSha } from "../../shared/file-store.ts";
import { artifactPath } from "./artifacts.ts";
import type { Conversations } from "./conversations.ts";
import type { ConversationsNeeds } from "./conversations-needs.ts";
import { Files, type RemovedFile, type StoredFile, workspacePath } from "./files.ts";
import { readable } from "./threads.ts";
import { wholeView } from "./transcript.ts";

const context = BACKGROUND_CONTEXT;

type ConversationFilesDeps = Pick<ConversationsNeeds, "handOver"> & {
	harness: Harness;
	store: FileStore;
	threadOf: Conversations["threadOf"];
};

export function conversationFiles({ harness, store, threadOf, handOver }: ConversationFilesDeps) {
	return (person: string) => ({
		/**
		 * A file a conversation they read lists, by its hash, the one of that `name` when several have the same bytes;
		 * `undefined` when it lists none with that hash, or its bytes are gone (a database restored without its files).
		 */
		async file(id: ConversationId, sha: string, name?: string): Promise<StoredFile | undefined> {
			if (!isSha(sha) || !readable(await threadOf(id), person)) {
				return undefined;
			}
			const files = (await harness.snapshot(Files, id, context))?.files.filter((listed) => listed.sha === sha);
			const file = files?.find((listed) => listed.name === name) ?? files?.[0];
			return file !== undefined && (await store.size(sha)) !== undefined ? file : undefined;
		},
		/**
		 * Delete one of conversation `id`'s own files, from the panel of a conversation they read and write in: an
		 * attachment, a file the assistant handed over or one a tool brought in, never a library's. Out of the
		 * conversation's list, it shows as deleted, its copy in the workspace goes before the next command, and the
		 * start's sweep erases its bytes unless something else lists them. What the assistant already read of it stays in
		 * the transcript, which is append-only. Returns whether there was such a file.
		 */
		async removeFile(id: ConversationId, sha: string, name: string): Promise<boolean> {
			const conversation = await harness.conversation(id, context);
			if (conversation === undefined || !readable(await threadOf(id), person)) {
				return false;
			}
			const { entries } = await wholeView(conversation, await conversation.context(context));
			return harness.commit(async (tx) => {
				const doc = await tx.doc(Files, id);
				const file = doc.files.find((listed) => listed.sha === sha && listed.name === name);
				if (file === undefined || file.origin === "library") {
					return false;
				}
				const path = file.origin === "artifact" ? artifactPath(entries, file, handOver) : workspacePath(file);
				const removed: RemovedFile = { sha, name, origin: file.origin, ...(path === undefined ? {} : { path }) };
				doc.removed = [...(doc.removed ?? []).map((listed) => ({ ...listed })), removed];
				doc.files = doc.files
					.filter((listed) => !(listed.sha === sha && listed.name === name))
					.map((listed) => ({ ...listed }));
				return true;
			}, context);
		},
	});
}
