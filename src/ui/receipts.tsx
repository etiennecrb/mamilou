// What a turn saved, at its end: a chip for each note its steps changed, with Undo, and Give to the family.

import type { ConversationId } from "@earendil-works/pi-durable";
import {
	type EditRevisions,
	type EditState,
	editRevisionsOf,
	editState,
	NOTE_EDIT_TOOL,
	type Note,
	type NoteDetails,
	notePath,
	type Version,
} from "../extensions/notes/note-model.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { NotebookIcon, UsersIcon } from "./icons.tsx";
import { noteTitle } from "./note.tsx";
import type { Draw, Item } from "./turn.tsx";

/** A note a turn changed: the first call that changed it, the title the last gave it, and the revisions around them. */
type Receipt = { call: string; title: string; edit?: EditRevisions };

/**
 * The notes a turn's steps changed, by note id, in the order first changed. A failed edit changed nothing, nor did one
 * that left its note at the revision it had.
 */
function receiptsOf(items: readonly Item[], results: Draw["results"]): Map<number, Receipt> {
	const notes = new Map<number, Receipt>();
	for (const item of items) {
		if (item.kind !== "step" || item.part.type !== "toolCall" || item.part.name !== NOTE_EDIT_TOOL) {
			continue;
		}
		const result = results.get(item.part.id);
		const note = (result?.details as Partial<NoteDetails> | undefined)?.note;
		if (result === undefined || result.isError || typeof note?.id !== "number" || typeof note.title !== "string") {
			continue;
		}
		const revisions = editRevisionsOf(result.details);
		if (revisions !== undefined && revisions.before === revisions.after) {
			continue;
		}
		const was = notes.get(note.id);
		if (was === undefined) {
			notes.set(note.id, { call: item.part.id, title: note.title, edit: revisions });
		} else {
			// The chip undoes all its calls, from the first's before to the last's after, unless one cannot be undone.
			was.title = note.title;
			was.edit =
				was.edit === undefined || revisions === undefined ? undefined : { ...was.edit, after: revisions.after };
		}
	}
	return notes;
}

/**
 * What a turn saved, at its end, answered or not: a chip for each note its steps changed, which opens the note in the
 * panel (app/panel.js opens every `/notes/<id>` link there).
 */
export function NoteReceipts({ items, draw }: { items: readonly Item[]; draw: Draw }) {
	const notes = receiptsOf(items, draw.results);
	if (notes.size === 0) {
		return null;
	}
	return (
		<p class="receipts">
			{[...notes].map(([id, receipt]) => (
				<NoteReceipt id={id} receipt={receipt} draw={draw} />
			))}
		</p>
	);
}

/** A chip's Undo or Redo: where the change stands, and what its button sends. */
type Undo = { state: EditState; values: Record<string, string> };

/** The undo of an answer's change to `note`: none without the note's versions, or when it cannot be undone. */
function undoOf(
	edit: EditRevisions | undefined,
	note: Note | undefined,
	versions: readonly Version[] | undefined,
): Undo | undefined {
	if (edit === undefined || note === undefined || versions === undefined) {
		return undefined;
	}
	const state = editState(note, versions, edit);
	if (state === undefined) {
		return undefined;
	}
	return {
		state,
		values: {
			action: state === "undone" ? "redo" : "undo",
			...(edit.before === undefined ? {} : { before: String(edit.before) }),
			after: String(edit.after),
			seen: String(note.revision),
		},
	};
}

/** Whether the reader may give `note` to the family from its chip: their own, the answer started it, no project's. */
const mayGive = (note: Note, edit: EditRevisions | undefined) =>
	edit !== undefined &&
	edit.before === undefined &&
	note.owner !== undefined &&
	note.project !== true &&
	note.state !== "trashed";

/**
 * One note's chip: "Saved to" with Undo, which asks first once the note changed since, or "Undone in" with Redo, read
 * from what the note holds now (`editState`). Without its versions, or for an edit that cannot be undone, the chip only
 * opens the note. A note of the reader's own the answer started, a topic's, has Give to the family too, which asks as
 * the Notes page does: the reader sees only their own notes and the family's (`notesFor`), so one with an owner is
 * theirs, and the server checks it all again.
 */
function NoteReceipt({ id, receipt, draw }: { id: number; receipt: Receipt; draw: Draw }) {
	const { language, conversation } = draw;
	const { edit } = receipt;
	const note = draw.notes?.notes.find((candidate) => candidate.id === id);
	const title = note === undefined ? receipt.title : noteTitle(note, language);
	const undo = conversation === undefined ? undefined : undoOf(edit, note, draw.versions?.get(id));
	const undone = undo?.state === "undone";
	return (
		<span class="receipt" id={`receipt-${receipt.call}`} data-state={undo?.state}>
			<a class="receipt-link" href={notePath(id)}>
				<NotebookIcon />
				<span class="receipt-text">{t(language, undone ? "undoneInNote" : "savedToNote", { title })}</span>
			</a>
			{undo !== undefined && (
				<button
					type="button"
					class="receipt-action"
					hx-post={`/c/${conversation}/notes/${id}/undo`}
					hx-vals={JSON.stringify(undo.values)}
					hx-swap="none"
					{...(undo.state === "changed"
						? {
								"hx-confirm": t(language, "noteUndoQuestion", { title }),
								"data-confirm-detail": t(language, edit?.before === undefined ? "noteUndoCreated" : "noteUndoChanged", {
									title,
								}),
								"data-confirm-label": t(language, "noteUndoConfirm"),
							}
						: {})}
				>
					{t(language, undone ? "noteRedo" : "noteUndo")}
				</button>
			)}
			{note !== undefined && conversation !== undefined && mayGive(note, edit) && (
				<GiveButton note={note} conversation={conversation} language={language} />
			)}
		</span>
	);
}

/** Gives the note to the family, asking first. */
function GiveButton({
	note,
	conversation,
	language,
}: {
	note: Note;
	conversation: ConversationId;
	language: Language;
}) {
	return (
		<button
			type="button"
			class="receipt-action"
			hx-post={`/c/${conversation}/notes/${note.id}/share`}
			hx-vals={JSON.stringify({ seen: String(note.revision) })}
			hx-swap="none"
			hx-confirm={t(language, "shareNoteQuestion", { title: note.title })}
			data-confirm-label={t(language, "shareNoteConfirm")}
			data-confirm-variant="primary"
		>
			<UsersIcon />
			<span class="receipt-action-label">{t(language, "shareNote")}</span>
		</button>
	);
}
