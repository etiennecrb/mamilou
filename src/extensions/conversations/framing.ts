// What the model reads of a person's input: their words and their files, after a <context> block that says when it was
// sent and what changed meanwhile in the notes the conversation saw.

import type { Conversation, ConversationId, Tx } from "@earendil-works/pi-durable";
import { formatSize } from "../../shared/file-size.ts";
import type { FileStore } from "../../shared/file-store.ts";
import { isText } from "../../shared/file-type.ts";
import { withContext } from "../../shared/text.ts";
import { sentLine } from "../../shared/zone.ts";
import type { ConversationsNeeds } from "./conversations-needs.ts";
import { ATTACHMENTS_DIR, type StoredFile } from "./files.ts";
import type { NoteChangeShown } from "./message-model.ts";
import type { ThreadState } from "./threads.ts";
import { lastMessageAt } from "./transcript.ts";

/**
 * What the model reads beside a version of a message it already answered: the earlier answers are gone from what it
 * reads, but what their steps changed stays changed. `steps` are the app's labels, never a call's arguments.
 */
function replacesLine(steps: readonly string[]): string {
	return [
		"This message replaces an earlier version of it, which was answered. Those answers are no longer in this",
		`conversation, but their steps already ran: ${steps.join("; ")}. What they changed stays changed: check before doing`,
		"it again, and do not repeat a change unless the person asks.",
	].join(" ");
}

/**
 * What the model reads of an input, once framed (`framed`), and what its commit records of the notes' changes it tells.
 */
export type Framing = { content: string; saw: (tx: Tx) => Promise<void> };

/** What a framing works with: the stored files, the conversation's thread, its notes and the people. */
type FramingDeps = Pick<ConversationsNeeds, "changedNotes" | "people"> & {
	store: Pick<FileStore, "read">;
	/** The Harness clock. */
	now(): number;
	timeZone: string;
	/** Whether a sandbox runs the coding tools: a message's files then go in its workspace. */
	computer: boolean;
	threadOf(id: ConversationId): Promise<ThreadState>;
};

export function framing(deps: FramingDeps) {
	const { store, now, timeZone, computer, threadOf } = deps;

	/**
	 * What the model gets for a message: its text alone, or with a line for each file (its path in the workspace when
	 * there is one) and, without a computer, the text of text files. An image is never in the message: the app would
	 * have to decode it, and a phone photo takes more memory than the app has. The model reads it in the workspace.
	 */
	async function contentOf(text: string, files: readonly StoredFile[]): Promise<string> {
		if (files.length === 0) {
			return text;
		}
		const lines = [computer ? "Attached to this message, in your workspace:" : "Attached to this message:"];
		const texts: string[] = [];
		for (const file of files) {
			const path = computer ? `${ATTACHMENTS_DIR}/${file.name}` : file.name;
			lines.push(`- ${path} (${file.type}, ${formatSize(file.size)})`);
			if (!computer && isText(file.type)) {
				texts.push(`<file name="${file.name}">\n${(await store.read(file.sha)).toString("utf8")}\n</file>`);
			}
		}
		return [text, lines.join("\n"), ...texts].filter((part) => part !== "").join("\n\n");
	}

	/** What says before `person`'s words in `conversation` that they are theirs: their name, when it is shared. */
	async function nameIn(conversation: Conversation, person: string): Promise<string> {
		const shared = (await threadOf(conversation.id)).shared === true;
		return shared ? `${(await deps.people())(person).name}: ` : "";
	}

	/**
	 * What the model reads of `person`'s input `content` in `conversation`: a <context> block first, which says when it
	 * was sent (`sentLine`), the conversation's page and the notes changed meanwhile, then, in a shared conversation,
	 * their name, as its `people` section says. With the changes it tells, for the transcript, and `saw`, for the commit
	 * that places the input (`place`).
	 */
	async function framed(
		conversation: Conversation,
		person: string,
		content: string,
		replaces?: readonly string[],
		named = true,
	): Promise<Framing & { changes: NoteChangeShown[] }> {
		// Its page from the first message, so a note that records a decision links it in the edit that records it.
		const lines = [
			sentLine(now(), await lastMessageAt(conversation), timeZone),
			`This conversation: /c/${conversation.id}`,
		];
		const notes = await deps.changedNotes(conversation);
		lines.push(...notes.lines);
		if (replaces !== undefined && replaces.length > 0) {
			lines.push(replacesLine(replaces));
		}
		// A message of a screen's is the app's, never put in the person's mouth.
		const name = named ? await nameIn(conversation, person) : "";
		return { content: withContext(lines, `${name}${content}`), changes: notes.shown, saw: notes.saw };
	}

	/**
	 * What the model reads of `person`'s answer `content` to a call of its that waited in `conversation`, however long:
	 * when they gave it and, in a shared conversation, their name, as before a message (`framed`).
	 */
	async function framedAnswer(conversation: Conversation, person: string, content: string): Promise<string> {
		const lines = [sentLine(now(), await lastMessageAt(conversation), timeZone)];
		return withContext(lines, `${await nameIn(conversation, person)}${content}`);
	}

	return { contentOf, framed, framedAnswer };
}
