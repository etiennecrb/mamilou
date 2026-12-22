// What an answer saved, at its end: a chip for each note its steps changed, with Undo, and Give to the family.

import {
	type EditRevisions,
	editRevisionsOf,
	editState,
	NOTE_EDIT_TOOL,
	type NoteDetails,
	notePath,
} from "../agent/note-model.ts";
import { t } from "../i18n.ts";
import { NotebookIcon, UsersIcon } from "./icons.tsx";
import type { Draw, Item } from "./turn.tsx";

/** A note an answer changed, as its chip shows it: the first call that changed it, and the revisions around its calls. */
type Receipt = { call: string; title: string; edit?: EditRevisions };

/**
 * What an answer saved, at its end: a chip for each note its steps changed, in the order first changed, which opens the
 * note in the panel (app/panel.js opens every `/notes/<id>` link there). A failed edit changed nothing and has none.
 */
export function NoteReceipts({ items, draw }: { items: readonly Item[]; draw: Draw }) {
	const notes = new Map<number, Receipt>();
	for (const item of items) {
		if (item.kind !== "step" || item.part.type !== "toolCall" || item.part.name !== NOTE_EDIT_TOOL) {
			continue;
		}
		const result = draw.results.get(item.part.id);
		const note = (result?.details as Partial<NoteDetails> | undefined)?.note;
		if (result === undefined || result.isError || typeof note?.id !== "number" || typeof note.title !== "string") {
			continue;
		}
		const revisions = editRevisionsOf(result.details);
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

/**
 * One note's chip: "Saved to" with Undo, which asks first once the note changed since, or "Undone in" with Redo, read
 * from what the note holds now (`editState`). Without its versions, or for an edit that cannot be undone, the chip only
 * opens the note. A note of the reader's own the answer started, a topic's, has Give to the family too, which asks as
 * the Notes page does: the reader sees only their own notes and the family's (`notesFor`), so one with an owner is
 * theirs, and the server checks it all again.
 */
function NoteReceipt({ id, receipt, draw }: { id: number; receipt: Receipt; draw: Draw }) {
	const { language } = draw;
	const note = draw.notes?.notes.find((candidate) => candidate.id === id);
	const versions = draw.versions?.get(id);
	const state =
		receipt.edit === undefined || versions === undefined || draw.conversation === undefined
			? undefined
			: editState(note, versions, receipt.edit);
	const { title } = receipt;
	const values =
		state === undefined || note === undefined || receipt.edit === undefined
			? undefined
			: {
					action: state === "undone" ? "redo" : "undo",
					...(receipt.edit.before === undefined ? {} : { before: String(receipt.edit.before) }),
					after: String(receipt.edit.after),
					seen: String(note.revision),
				};
	const giving =
		note !== undefined &&
		draw.conversation !== undefined &&
		receipt.edit !== undefined &&
		receipt.edit.before === undefined &&
		note.owner !== undefined &&
		note.project !== true &&
		note.state !== "trashed";
	return (
		<span class="receipt" id={`receipt-${receipt.call}`} data-state={state}>
			<a class="receipt-link" href={notePath(id)}>
				<NotebookIcon />
				<span class="receipt-text">{t(language, state === "undone" ? "undoneInNote" : "savedToNote", { title })}</span>
			</a>
			{values !== undefined && (
				<button
					type="button"
					class="receipt-action"
					hx-post={`/c/${draw.conversation}/notes/${id}/undo`}
					hx-vals={JSON.stringify(values)}
					hx-swap="none"
					{...(state === "changed"
						? {
								"hx-confirm": t(language, "noteUndoQuestion", { title }),
								"data-confirm-detail": t(
									language,
									receipt.edit?.before === undefined ? "noteUndoCreated" : "noteUndoChanged",
									{ title },
								),
								"data-confirm-label": t(language, "noteUndoConfirm"),
							}
						: {})}
				>
					{t(language, state === "undone" ? "noteRedo" : "noteUndo")}
				</button>
			)}
			{giving && (
				<button
					type="button"
					class="receipt-action"
					hx-post={`/c/${draw.conversation}/notes/${id}/share`}
					hx-vals={JSON.stringify({ seen: String(note.revision) })}
					hx-swap="none"
					hx-confirm={t(language, "shareNoteQuestion", { title: note.title })}
					data-confirm-label={t(language, "shareNoteConfirm")}
					data-confirm-variant="primary"
				>
					<UsersIcon />
					<span class="receipt-action-label">{t(language, "shareNote")}</span>
				</button>
			)}
		</span>
	);
}
