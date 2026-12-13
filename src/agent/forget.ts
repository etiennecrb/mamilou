// Forgetting a deleted conversation: what it wrote stays, in the notes and their versions, the libraries' files, the
// schedules and their runs, but nothing names it any more, and a note's link to it becomes plain text. Each document
// this changes is stored whole, and Pi Durable then drops its older revisions, which still named it: these documents
// keep no history of their own, and undoing or putting a version back reads the versions they hold. A write that
// commits after the deletion names it no more (`chatSource` in `threads.ts`). An older revision of a document the
// deletion did not change, as one that held a file removed since, goes at the next start that erases the conversation
// (`forgetAtStart`).

import type { Context } from "@earendil-works/chord/context";
import type { Cursor, Harness, Storage, Tx } from "@earendil-works/pi-durable";
import { forgetInLibraries, Library } from "./library.ts";
import { forgetInNotes, NoteHistory, Notes } from "./notes.ts";
import { forgetInSchedules, ScheduleRuns, Schedules } from "./schedules.ts";
import { markErased } from "./text.ts";

/**
 * Forget conversations `ids` in the notes, the libraries, the schedules and their runs. Runs in the commit that marks
 * a thread deleted, for the thread and the conversations that live off it (`deletionOf`), and again at startup for
 * those the purge erased (`forgetAtStart`).
 */
export async function forgetConversations(tx: Tx, ids: readonly number[]): Promise<void> {
	if (ids.length === 0) {
		return;
	}
	const forgotten = new Set(ids);
	await forgetInLibraries(tx, await forgetInNotes(tx, forgotten), forgotten);
	await forgetInSchedules(tx, forgotten);
}

/**
 * The keys of the documents of `kind` with a delta since their base, empty for a single document's: one that holds only
 * its base keeps nothing older.
 */
async function withDeltas(storage: Storage, kind: string, context: Context): Promise<string[]> {
	const keys: string[] = [];
	let cursor: Cursor | undefined;
	do {
		const page = await storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind }, 100, cursor, context);
		for (const record of page.items) {
			if (((await storage.document(record.id, "current", context))?.deltasSinceBase ?? 0) > 0) {
				keys.push(record.key ?? "");
			}
		}
		cursor = page.next;
	} while (cursor !== undefined);
	return keys;
}

/**
 * At a start whose purge erased conversations `purged`, before the root opens: forget them, as their deletion did,
 * which catches a conversation that came to live off one since; and, in the same commit, store every note, note
 * history, library, the schedules and every schedule's runs whole, by counting an erasure on each that holds a delta.
 * Pi Durable then drops their older revisions, which may still name one in a document its deletion did not change: a
 * library file or a run since removed, a note's version or writer past what it keeps. Forgetting comes before the root
 * opens because the root's id comes back once every conversation is gone, and an old link must not open it.
 */
export async function forgetAtStart(
	harness: Harness,
	storage: Storage,
	purged: readonly number[],
	context: Context,
): Promise<void> {
	const notes = await withDeltas(storage, Notes.definition.kind, context);
	const histories = await withDeltas(storage, NoteHistory.definition.kind, context);
	const libraries = await withDeltas(storage, Library.definition.kind, context);
	const schedules = await withDeltas(storage, Schedules.definition.kind, context);
	const runs = await withDeltas(storage, ScheduleRuns.definition.kind, context);
	await harness.commit(async (tx) => {
		await forgetConversations(tx, purged);
		if (notes.length > 0) {
			markErased(await tx.doc(Notes));
		}
		if (schedules.length > 0) {
			markErased(await tx.doc(Schedules));
		}
		for (const key of histories) {
			markErased(await tx.doc(NoteHistory, key, null));
		}
		for (const key of libraries) {
			markErased(await tx.doc(Library, key, null));
		}
		for (const key of runs) {
			markErased(await tx.doc(ScheduleRuns, key, null));
		}
	}, context);
}
