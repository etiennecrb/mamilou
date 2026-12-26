// Forgetting a deleted conversation: what it wrote stays, in the notes and their versions, the libraries' files, the
// routines and their runs, but nothing names it any more, and a note's link to it becomes plain text. Each document
// this changes is stored whole, and Pi Durable then drops its older revisions, which still named it: these documents
// keep no history of their own, and undoing or putting a version back reads the versions they hold. A write that
// commits after the deletion names it no more (`chatSource`). An older revision of a document the
// deletion did not change, as one that held a file removed since, goes at the next start that erases the conversation
// (`forgetAtStart`).
//
// Removing a person from the family deletes their private conversations this way, all at once (`removeThreadsOf`).

import type { Context } from "@earendil-works/chord/context";
import {
	type ConversationId,
	type Harness,
	InboxDoc,
	LiveDoc,
	type Storage,
	type Tx,
} from "@earendil-works/pi-durable";
import {
	deletionOf,
	forEachThread,
	isForgotten,
	markDeleted,
	threadOwner,
	threadsOf,
} from "../extensions/conversations/threads.ts";
import { forgetInLibraries, Library } from "../extensions/library/library.ts";
import { type Source, unnamed } from "../extensions/notes/note-model.ts";
import { forgetInNotes, NoteHistory, Notes } from "../extensions/notes/notes.ts";
import { forgetInRoutines, RoutineRuns, Routines } from "../extensions/routines/routines.ts";
import { forgetInSandbox } from "../extensions/sandbox/sandbox.ts";
import { everyItem } from "../shared/scan.ts";
import { markErased } from "../shared/stored.ts";
import { librariesIn } from "./library-needs.ts";
import { messages } from "./messages.ts";

/**
 * Who writes from conversation `conversation`, inside the commit that writes, before its first table write: without
 * the conversation once it is forgotten (`isForgotten`), so a note or a library file that commits after its deletion
 * never names it.
 */
export async function chatSource(
	tx: Tx,
	conversation: ConversationId,
	source: Omit<Source, "by" | "conversation">,
): Promise<Source> {
	const { at, ...rest } = source;
	const by: Source = { by: "chat", at, conversation, ...rest };
	return (await isForgotten(tx, conversation)) ? unnamed(by) : by;
}

/**
 * Forget conversations `ids` in the notes, the libraries, the routines and their runs. Runs in the commit that marks
 * a thread deleted, for the thread and the conversations that live off it (`deletionOf`), and again at startup for
 * those the purge erased (`forgetAtStart`).
 */
export async function forgetConversations(tx: Tx, ids: readonly number[]): Promise<void> {
	if (ids.length === 0) {
		return;
	}
	const forgotten = new Set(ids);
	const notes = await forgetInNotes(tx, forgotten);
	await forgetInLibraries(tx, librariesIn(notes), forgotten);
	await forgetInRoutines(tx, forgotten);
}

/**
 * Inside a commit, before its first table write, delete threads `ids`, every version of each, for everyone: they leave
 * the lists and their URLs at once, and their data is erased at the next start (`purgeDeleted`). A branch made from one
 * stays, and so does what the branch reads through, hidden, until the branch goes too (`deletionOf`). The notes, the
 * libraries and the runs stop naming them (`forgetConversations`), and their files are to leave the sandbox
 * (`forgetInSandbox`), but those of what is hidden. Returns the conversations that were there until now: the caller
 * stops their runs once the commit is stored.
 */
export async function deleteThreads(tx: Tx, ids: readonly ConversationId[]): Promise<ConversationId[]> {
	const { deleted, tombstones, forgotten } = await deletionOf(tx, ids);
	const stopped = await markDeleted(tx, { deleted, tombstones });
	await forgetConversations(tx, forgotten);
	const hidden = new Set(tombstones);
	await forgetInSandbox(tx, [...deleted, ...forgotten.filter((id) => !hidden.has(id))]);
	return stopped;
}

/**
 * Whose each thing going on in conversation `id` is, were `owner` the conversation's: the run under way, which is its
 * input's writer's and else the owner's, as `turnPersonOf` in `conversations.ts` says whose turn it is; and each input
 * waiting for its turn (`payerOf`). A routine's run and an input that names nobody fall back on the owner.
 */
async function goingOn(tx: Tx, id: ConversationId): Promise<((owner: string) => string | undefined)[]> {
	const whose: ((owner: string) => string | undefined)[] = [];
	const run = (await tx.doc(LiveDoc, id)).run;
	if (run !== undefined) {
		const first = run.first === undefined ? undefined : await tx.entry(run.first);
		whose.push((owner) => messages.payerOf(first, owner) ?? owner);
	}
	for (const item of (await tx.doc(InboxDoc, id)).items) {
		if (item.mode !== "write") {
			whose.push((owner) => messages.payerOf(item.entry, owner));
		}
	}
	return whose;
}

/**
 * Inside the commit that removes `leaver` from the family (`leaving.ts`), before its first table write: their private
 * conversations are deleted as their owner deletes one (`deleteThreads`), quiet runs included; those they shared with
 * the family stay, with every message, and are `heir`'s from then on; and no thread, whoever's, is starred or archived
 * by them any more. A thread is stored whole, so no older revision of one that stays names them.
 *
 * Nothing under way changes whose it is. A deleted conversation keeps them as its owner, until the next start erases
 * it, or for as long as a branch that stays reads through it: a run still under way there acts as its owner until the
 * caller aborts it, and must never act as the heir, in whose notes it would write. Nobody reads a deleted conversation,
 * its owner included (`readable`). And a shared one stays theirs while a run or a waiting input there is theirs only
 * because the conversation is, as a routine's run is: its tools ask whose turn it is at each call, and would act as
 * the heir from this commit on.
 *
 * Returns what the caller does once the commit is stored. `stopped` are the conversations it deleted, and `running`
 * those that stay in which a run or a waiting input is still the leaver's: both to abort, so that nothing goes on as
 * them. Then it runs this again, which hands on the shared ones it left theirs, now that nothing of theirs goes on
 * there, and returns in `running` those where something still does. Run again with nothing under way, it changes
 * nothing more. `kept` is every conversation not deleted, whoever's: those whose spend may still name them
 * (`usage.ts`).
 */
export async function removeThreadsOf(
	tx: Tx,
	leaver: string,
	heir: string,
): Promise<{ stopped: ConversationId[]; running: ConversationId[]; kept: ConversationId[] }> {
	const theirs = await threadsOf(tx, leaver);
	const stopped = theirs.private.length === 0 ? [] : await deleteThreads(tx, theirs.private);
	const running: ConversationId[] = [];
	const kept: ConversationId[] = [];
	await forEachThread(tx, async (thread, id) => {
		for (const list of ["pinnedBy", "archivedBy"] as const) {
			if (thread[list].includes(leaver)) {
				thread[list] = thread[list].filter((person) => person !== leaver);
			}
		}
		if (thread.visibility === "deleted" || thread.visibility === "tombstone") {
			return;
		}
		kept.push(id);
		// Only a shared conversation holds an input of someone who is not its owner, and none of theirs is private now.
		const going = thread.shared === true ? await goingOn(tx, id) : [];
		const owner = threadOwner(thread);
		if (going.some((whose) => whose(owner) === leaver)) {
			running.push(id);
		}
		// What is its owner's for want of a writer would change hands with it: until that is over, it stays theirs.
		if (thread.owner === leaver && going.every((whose) => whose(leaver) === whose(heir))) {
			thread.owner = heir;
		}
	});
	return { stopped, running, kept };
}

/**
 * The keys of the documents of `kind` with a delta since their base, empty for a single document's: one that holds only
 * its base keeps nothing older.
 */
async function withDeltas(storage: Storage, kind: string, context: Context): Promise<string[]> {
	const keys: string[] = [];
	const query = { scope: { kind: "session" }, at: "current", kind } as const;
	for await (const record of everyItem((cursor, limit) => storage.scanDocuments(query, limit, cursor, context))) {
		if (((await storage.document(record.id, "current", context))?.deltasSinceBase ?? 0) > 0) {
			keys.push(record.key ?? "");
		}
	}
	return keys;
}

/**
 * At a start whose purge erased conversations `purged`, before the root opens: forget them, as their deletion did,
 * which catches a conversation that came to live off one since; and, in the same commit, store every note, note
 * history, library, the routines and every routine's runs whole, by counting an erasure on each that holds a delta.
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
	const routines = await withDeltas(storage, Routines.definition.kind, context);
	const runs = await withDeltas(storage, RoutineRuns.definition.kind, context);
	await harness.commit(async (tx) => {
		await forgetConversations(tx, purged);
		if (notes.length > 0) {
			markErased(await tx.doc(Notes));
		}
		if (routines.length > 0) {
			markErased(await tx.doc(Routines));
		}
		for (const key of histories) {
			markErased(await tx.doc(NoteHistory, key, null));
		}
		for (const key of libraries) {
			markErased(await tx.doc(Library, key, null));
		}
		for (const key of runs) {
			markErased(await tx.doc(RoutineRuns, key, null));
		}
	}, context);
}
