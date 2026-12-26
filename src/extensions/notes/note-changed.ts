// What a conversation is told of the notes it saw, before its next message goes: those someone else changed meanwhile.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Conversation, Harness, Tx } from "@earendil-works/pi-durable";
import { entriesOf } from "../../shared/scan.ts";
import { changeSince, changesText, type NoteChange, type Seen } from "./note-changes.ts";
import { NOTE_EDIT_TOOL, NOTE_OPEN_TOOL, type Note, type NoteDetails } from "./note-model.ts";
import { NotesSeen, notesFor, readNotes, readVersions } from "./notes.ts";
import type { NotesNeeds } from "./notes-needs.ts";

const context = BACKGROUND_CONTEXT;

/** The tools whose result is a note the conversation saw. */
const NOTE_TOOLS: ReadonlySet<string> = new Set([NOTE_OPEN_TOOL, NOTE_EDIT_TOOL]);

/**
 * A note's change in counts, for the transcript: the boxes ticked and unticked, and the other lines added or removed,
 * -1 when only the change is known.
 */
type ChangeCount = { id: number; title: string; ticked: number; unticked: number; lines: number };

const countOf = (change: NoteChange): ChangeCount => ({
	id: change.id,
	title: change.title,
	ticked: change.ticked.length,
	unticked: change.unticked.length,
	lines: change.known ? change.added.length + change.removed.length : -1,
});

/** What reads the changes: the open Harness and its clock, and what the notes need of a conversation and of people. */
type ChangedNotesDeps = Pick<NotesNeeds, "placeOf" | "names"> & { harness: Harness; now: () => number };

export function changedNotes({ harness, now, placeOf, names }: ChangedNotesDeps) {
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
	 * aside, which its prompt holds whole: `lines` for the model, `shown` for the transcript, and `saw`, which records
	 * that it has been told, inside the commit that places the input that tells it.
	 */
	return async (conversation: Conversation) => {
		const { notes: seen, kept } = await notesSeen(conversation);
		const { audience } = await placeOf(harness, conversation.id, context);
		const visible = notesFor(await readNotes(harness, context), audience);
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
		const saw = async (tx: Tx): Promise<void> => {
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
		return { lines: changesText(changes, await names(harness, context)), shown: changes.map(countOf), saw };
	};
}
