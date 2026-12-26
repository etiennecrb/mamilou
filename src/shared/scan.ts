// Reading what Pi Durable stores: it gives a long list a page at a time, a conversation's entries as well as its
// conversations, tasks and documents. These give the items one by one, however many pages they take, and read a page
// only once the one before it is used up: a search that stops early reads no further.

import type { Context } from "@earendil-works/chord/context";
import type { Conversation, Cursor, EntryId, EntryQuery, EntryRecord, Page, Storage } from "@earendil-works/pi-durable";

/** How many items a page takes. */
const PAGE = 100;

/** Which of a conversation's entries to read, and in which order: its newest first unless it says `ascending`. */
type Query = Omit<EntryQuery, "conversationId">;

/** Every item of a stored list, in its order: `read` reads `limit` of them from a cursor on, the first without one. */
export async function* everyItem<T>(
	read: (cursor: Cursor | undefined, limit: number) => Promise<Page<T, Cursor>>,
): AsyncGenerator<T, void, undefined> {
	let cursor: Cursor | undefined;
	do {
		const page = await read(cursor, PAGE);
		yield* page.items;
		cursor = page.next;
	} while (cursor !== undefined);
}

/** The entries of `conversation` that `query` finds, in its order, the first `most` of them. */
export async function* entriesOf(
	conversation: Conversation,
	query: Query,
	context: Context,
	most = Number.POSITIVE_INFINITY,
): AsyncGenerator<EntryRecord, void, undefined> {
	let taken = 0;
	for await (const entry of everyItem((cursor, limit) => conversation.entries(query, limit, cursor, context))) {
		yield entry;
		taken += 1;
		if (taken >= most) {
			return;
		}
	}
}

/** The first entry of `conversation` that `query` finds, in its order: the newest one there is, for an empty query. */
export async function firstEntry(
	conversation: Conversation,
	query: Query,
	context: Context,
): Promise<EntryRecord | undefined> {
	return (await conversation.entries(query, 1, undefined, context)).items[0];
}

/** Entry `id` of `conversation`; `undefined` when it shows none by that id. */
export function entryOf(conversation: Conversation, id: EntryId, context: Context): Promise<EntryRecord | undefined> {
	return firstEntry(conversation, { minEntryId: id, maxEntryId: id }, context);
}

/**
 * The keys of the documents of `kind` with a delta since their base, empty for a single document's: one that holds only
 * its base keeps nothing older.
 */
export async function withDeltas(storage: Storage, kind: string, context: Context): Promise<string[]> {
	const keys: string[] = [];
	const query = { scope: { kind: "session" }, at: "current", kind } as const;
	for await (const record of everyItem((cursor, limit) => storage.scanDocuments(query, limit, cursor, context))) {
		if (((await storage.document(record.id, "current", context))?.deltasSinceBase ?? 0) > 0) {
			keys.push(record.key ?? "");
		}
	}
	return keys;
}
