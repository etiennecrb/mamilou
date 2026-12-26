// What the model reads of a person's input: their words and their files, after a <context> block that says when it was
// sent and what changed meanwhile in the notes the conversation saw.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Conversation, ConversationId, Harness, Tx } from "@earendil-works/pi-durable";
import { sentLine } from "../../agent/tools.ts";
import { formatSize } from "../../shared/file-size.ts";
import type { FileStore } from "../../shared/file-store.ts";
import { isText } from "../../shared/file-type.ts";
import { entriesOf } from "../../shared/scan.ts";
import { withContext } from "../../shared/text.ts";
import { changeSince, changesText, type NoteChange, type Seen } from "../notes/note-changes.ts";
import { NOTE_EDIT_TOOL, NOTE_OPEN_TOOL, type Note, type NoteDetails } from "../notes/note-model.ts";
import { NotesSeen, notesFor, readNotes, readVersions } from "../notes/notes.ts";
import { nameOf, People } from "../people/people.ts";
import { ATTACHMENTS_DIR, type StoredFile } from "./files.ts";
import { audienceOf, type ThreadState } from "./threads.ts";
import { lastMessageAt } from "./transcript.ts";

const context = BACKGROUND_CONTEXT;

/** The tools whose result is a note the conversation saw. */
const NOTE_TOOLS: ReadonlySet<string> = new Set([NOTE_OPEN_TOOL, NOTE_EDIT_TOOL]);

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

/** Inside the commit that places an input, records that its conversation has been told the notes' changes it tells. */
type Saw = (tx: Tx) => Promise<void>;

/** What the model reads of an input, once framed (`framed`), and what its commit records of what it tells. */
export type Framing = { content: string; saw: Saw };

/** What a framing works with: the open Harness and stored files, and the conversation's thread. */
type FramingDeps = {
	harness: Harness;
	store: Pick<FileStore, "read">;
	/** The Harness clock. */
	now(): number;
	timeZone: string;
	/** Whether a sandbox runs the coding tools: a message's files then go in its workspace. */
	computer: boolean;
	threadOf(id: ConversationId): Promise<ThreadState>;
};

export function framing({ harness, store, now, timeZone, computer, threadOf }: FramingDeps) {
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

	/**
	 * What `conversation` last saw of each note it read or changed (`NotesSeen`), and whether that is kept. One from
	 * before it was kept counts from its note tools' results: when each was, the revision then not known.
	 */
	async function notesSeen(conversation: Conversation): Promise<{ notes: Record<string, Seen>; kept: boolean }> {
		const kept = await harness.snapshot(NotesSeen, conversation.id, context);
		if (kept !== undefined) {
			return { notes: kept.notes, kept: true };
		}
		const notes: Record<string, Seen> = {};
		for await (const entry of entriesOf(conversation, { order: "ascending" }, context)) {
			for (const message of entry.model ?? []) {
				if (message.role !== "toolResult" || message.isError || !NOTE_TOOLS.has(message.toolName)) {
					continue;
				}
				const id = (message.details as Partial<NoteDetails> | undefined)?.note?.id;
				if (typeof id === "number") {
					notes[String(id)] = { revision: -1, at: message.timestamp };
				}
			}
		}
		return { notes, kept: false };
	}

	/**
	 * The notes `conversation` read or changed that someone else changed since it last saw them (`changeSince`), Family
	 * aside, which its prompt holds whole; and `saw`, which records that it has been told, in the commit that places the
	 * input that tells it.
	 */
	async function notesChanged(conversation: Conversation): Promise<{ changes: NoteChange[]; saw: Saw }> {
		const { notes: seen, kept } = await notesSeen(conversation);
		const visible = notesFor(await readNotes(harness, context), audienceOf(await threadOf(conversation.id)));
		const changes: NoteChange[] = [];
		const told: Note[] = [];
		for (const [key, last] of Object.entries(seen)) {
			const note = visible.notes.find((candidate) => String(candidate.id) === key);
			if (note === undefined || note.special !== undefined) {
				continue;
			}
			const change = changeSince(note, await readVersions(harness, note.id, context), last, conversation.id);
			if (change !== undefined) {
				changes.push(change);
				told.push(note);
			}
		}
		const saw: Saw = async (tx) => {
			if (kept && told.length === 0) {
				return;
			}
			const at = now();
			const doc = await tx.doc(NotesSeen, conversation.id);
			// What the transcript said, kept from now on; a note tool may have written meanwhile, which stays.
			for (const [key, last] of Object.entries(kept ? {} : seen)) {
				doc.notes[key] ??= last;
			}
			for (const note of told) {
				doc.notes[String(note.id)] = { revision: note.revision, at };
			}
		};
		return { changes, saw };
	}

	/** What says before `person`'s words in `conversation` that they are theirs: their name, when it is shared. */
	async function nameIn(conversation: Conversation, person: string): Promise<string> {
		const shared = (await threadOf(conversation.id)).shared === true;
		return shared ? `${nameOf(await harness.snapshot(People, context), person)}: ` : "";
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
	): Promise<Framing & { changes: NoteChange[] }> {
		// Its page from the first message, so a note that records a decision links it in the edit that records it.
		const lines = [
			sentLine(now(), await lastMessageAt(conversation), timeZone),
			`This conversation: /c/${conversation.id}`,
		];
		const { changes, saw } = await notesChanged(conversation);
		const people = await harness.snapshot(People, context);
		lines.push(...changesText(changes, (email) => nameOf(people, email)));
		if (replaces !== undefined && replaces.length > 0) {
			lines.push(replacesLine(replaces));
		}
		// A message of a screen's is the app's, never put in the person's mouth.
		const name = named ? await nameIn(conversation, person) : "";
		return { content: withContext(lines, `${name}${content}`), changes, saw };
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
