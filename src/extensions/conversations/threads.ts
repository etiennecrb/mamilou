// Threads: whose each conversation is and who reads it, its title, its versions and branches, and what deleting one
// does, down to erasing it from the database, which is opened here.

import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
	type ConversationId,
	type ConversationRecord,
	defineDoc,
	type Harness,
	type ScanOrder,
	type Tx,
} from "@earendil-works/pi-durable";
import { CURRENT_SQLITE_SCHEMA_VERSION, SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import { everyItem } from "../../shared/scan.ts";
import type { ConversationsNeeds } from "./conversations-needs.ts";

/**
 * Whether a thread is there, deleted for everyone until its data is purged, or the app's own, which nobody reads: the
 * conversation that owns the clocks (`clocks.ts`). A `tombstone` is deleted too, but a branch still reads its history
 * through it, so its data stays until no live conversation does; an older version of the app, which purges only
 * `deleted`, keeps it as well, and hides it as it hides any thread that is not `visible`.
 */
type Visibility = "visible" | "deleted" | "tombstone" | "app";

/**
 * Whose a thread is, who reads it, how it shows in each person's list, and the project it belongs to: a note's id
 * (`notes.ts`), which counts only while that note is a project (`projectNote`).
 */
export type ThreadState = {
	/** Who started it, by address; absent for one started before Mamilou knew people, which is the owner's. */
	owner?: string;
	/** Whether the family reads and writes it, not only its owner. A family project's conversations are. */
	shared?: boolean;
	/** Who starred it, and who archived it: each person's list is their own. */
	pinnedBy: string[];
	archivedBy: string[];
	visibility: Visibility;
	project?: number;
	/** The routine it is a run of (`routines.ts`). */
	routine?: number;
	/**
	 * Whether a run stays out of the lists: one that had nothing to report, or that a monthly cap kept from the model,
	 * does until someone writes in it; `false` once someone has, even before the run ended.
	 */
	quiet?: boolean;
};

/** Whose the threads that name nobody are, once the app said it. */
let firstOwner: ConversationsNeeds["owner"] | undefined;

/**
 * Have the threads that name nobody be `owner`'s, by address: the app says it before it opens anything stored, as a
 * document's migration is given only what is stored.
 */
export function setFirstOwner(owner: ConversationsNeeds["owner"]): void {
	firstOwner = owner;
}

/** Whom `setFirstOwner` named. It throws without one: whose a thread is decides who reads it, so nobody is assumed. */
function ownerOfUnnamed(): string {
	if (firstOwner === undefined) {
		throw new Error("whose the threads that name nobody are was not said");
	}
	return firstOwner;
}

/** What the sidebar's thread menu can do to a thread, short of renaming or deleting it. */
export const THREAD_CHANGES = ["pin", "unpin", "archive", "unarchive"] as const;
export type ThreadChange = (typeof THREAD_CHANGES)[number];

/** A thread as version 2 kept it, for one person: starred or not, and archived as one of its visibilities. */
type ThreadV2 = { pinned: boolean; visibility: "visible" | "archived" | "deleted"; project?: number };

/**
 * A version 2 thread as version 3 keeps it: the owner's, who starred or archived it if it was. A version 1 value is a
 * version 2 one without its project.
 */
export function threadFromV2(old: ThreadV2): ThreadState {
	const owner = ownerOfUnnamed();
	const thread: ThreadState = {
		pinnedBy: old.pinned ? [owner] : [],
		archivedBy: old.visibility === "archived" ? [owner] : [],
		visibility: old.visibility === "deleted" ? "deleted" : "visible",
	};
	if (old.project !== undefined) {
		thread.project = old.project;
	}
	return thread;
}

/**
 * A conversation's title. The sidebar itself lists the conversation records in SQLite, so a conversation created
 * by another instance or an older version still appears; only the title is app metadata.
 */
export const Title = defineDoc<{ title: string }>({
	kind: "conversations.title",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ title: "" }),
	// A few bytes: store every change whole rather than as a delta, as Pi Durable's own `pi.agent` document does.
	checkpointWhen: () => true,
});

/** The title the model stored for conversation `id`: `undefined` while it has stored none. */
export async function storedTitle(
	harness: Pick<Harness, "snapshot">,
	id: ConversationId,
	context: Context,
): Promise<string | undefined> {
	return (await harness.snapshot(Title, id, context))?.title || undefined;
}

/**
 * How a conversation shows in the sidebar, whose it is, and its project. Read beside the title, so the list still
 * comes from the conversation records alone; a conversation without the document is the owner's, private, in no
 * project. A fork keeps its parent's owner, sharing and project. Version 3 made starring and archiving each person's
 * and added the owner and the sharing (`threadFromV2`).
 */
export const Thread = defineDoc<ThreadState>({
	kind: "conversations.access",
	version: 3,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ pinnedBy: [], archivedBy: [], visibility: "visible" }),
	migrate: (value, fromVersion) =>
		fromVersion >= 3 ? (value as unknown as ThreadState) : threadFromV2(value as unknown as ThreadV2),
	// A few bytes, like `conversations.title`: every change is stored whole. The startup purge reads it with Pi Durable's
	// own storage API either way, at whatever version it was stored: "deleted" means the same in both.
	checkpointWhen: () => true,
});

/** The kinds of the documents that say what a conversation is called, whose it is and how each person lists it. */
export const THREADS_KEPT_IN: readonly string[] = [Title.definition.kind, Thread.definition.kind];

/** Conversation `id`'s thread, as `read` stores it: as every thread starts while it stores none. */
export async function threadState(
	read: Pick<Harness, "snapshot">,
	id: ConversationId,
	context: Context,
): Promise<ThreadState> {
	return (await read.snapshot(Thread, id, context)) ?? Thread.definition.initial();
}

/** Whether a thread is deleted for everyone, its data erased or not. */
export const isDeleted = ({ visibility }: Pick<ThreadState, "visibility">): boolean =>
	visibility === "deleted" || visibility === "tombstone";

/**
 * What a fork of the app's is, written once, on the fork, in the commit that makes it: a `version` of a thread, which
 * takes the thread's place in the lists while it holds its latest message, or a `branch`, a thread of its own. `of` is
 * a version's thread: the conversation its first version is. `request` is the request that made it, which finds it
 * again when that request is retried. A conversation the app did not fork has none, so a fork of a fork never inherits
 * it, and an older version of the app, which ignores it, shows every version as a thread of its own.
 *
 * The same commit lists the fork where it comes from: a branch in `branches` on the conversation it was made from, a
 * version in `versions` on its thread's first conversation. What was forked from a conversation, and a thread's
 * versions, are read from there alone, never from every conversation.
 */
export type ForkState = {
	kind?: "version" | "branch";
	of?: ConversationId;
	request?: string;
	branches?: ConversationId[];
	versions?: ConversationId[];
};

export const Fork = defineDoc<ForkState>({
	kind: "conversations.lineage",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({}),
	checkpointWhen: () => true,
});

/** The thread conversation `id` is one version of, `fork` its own: the conversation its first version is. */
export function versionRoot(fork: ForkState | undefined, id: ConversationId): ConversationId {
	return fork?.kind === "version" && fork.of !== undefined ? fork.of : id;
}

/**
 * The version a thread's row shows, of its `versions` someone wrote in: the one written in last, `last`, the first made
 * of those written in at once.
 */
export function latestVersion<T extends { record: { id: ConversationId }; last: number }>(versions: readonly T[]): T {
	return versions.reduce((a, b) => (b.last > a.last || (b.last === a.last && b.record.id < a.record.id) ? b : a));
}

/** Whose a thread is: the person who started it, or the owner for one from before people. */
export function threadOwner(state: ThreadState): string {
	return state.owner ?? ownerOfUnnamed();
}

/** Whom a conversation speaks for: one person, by address, or the family. */
type Audience = { person: string } | { family: true };

/** Who a thread's prompt and tools speak for: its owner while it is private, the family once it is shared. */
export function audienceOf(state: ThreadState): Audience {
	return state.shared === true ? { family: true } : { person: threadOwner(state) };
}

/** Whether `person` reads a thread: their own, or a shared one, unless it is deleted or the app's own. */
export function readable(state: ThreadState, person: string): boolean {
	return state.visibility === "visible" && (state.shared === true || threadOwner(state) === person);
}

/** Whom a thread speaks for (`audienceOf`), and its project: what is in reach there. */
type Place = { audience: Audience; project: number | undefined };

const placeOfThread = (state: ThreadState): Place => ({ audience: audienceOf(state), project: state.project });

/**
 * Whom conversation `id` speaks for, and its project, as `read` has them. One without its thread document is the
 * owner's, as one from before people is.
 */
export async function placeOf(read: Pick<Harness, "snapshot">, id: ConversationId, context: Context): Promise<Place> {
	return placeOfThread(await threadState(read, id, context));
}

/** Whom conversation `id` speaks for, and its project, inside a commit, before its first table write. */
export async function placeIn(tx: Tx, id: ConversationId): Promise<Place> {
	return placeOfThread(await tx.doc(Thread, id));
}

/** Whose conversation `id` is (`threadOwner`), inside a commit, before its first table write. */
export async function ownerOf(tx: Tx, id: ConversationId): Promise<string> {
	return threadOwner(await tx.doc(Thread, id));
}

/** Whether the family reads conversation `id`, inside a commit. */
export async function isShared(tx: Tx, id: ConversationId): Promise<boolean> {
	return (await tx.doc(Thread, id)).shared === true;
}

/**
 * Inside a commit, put conversation `id` in `project`, or in none, and have the family read it when it is `shared`, or
 * its owner alone; who reads it stays as it is when that is `undefined`.
 */
export async function placeThread(
	tx: Tx,
	id: ConversationId,
	{ project, shared }: { project: number | undefined; shared: boolean | undefined },
): Promise<void> {
	const thread = await tx.doc(Thread, id);
	if (project === undefined) {
		delete thread.project;
	} else {
		thread.project = project;
	}
	if (shared === true) {
		thread.shared = true;
	} else if (shared === false) {
		delete thread.shared;
	}
}

/** Inside a commit: conversation `id` is a run of `routine`, which is `owner`'s. */
export async function markRun(tx: Tx, id: ConversationId, owner: string, routine: number): Promise<void> {
	const thread = await tx.doc(Thread, id);
	thread.owner = owner;
	thread.routine = routine;
}

/**
 * Inside a commit, before its first table write: run `id` stays out of the lists until someone writes in it, unless
 * someone has.
 */
export async function hideRun(tx: Tx, id: ConversationId): Promise<void> {
	const thread = await tx.doc(Thread, id);
	if (thread.quiet !== false) {
		thread.quiet = true;
	}
}

/** Inside a commit: conversation `id` is the app's own, which nobody reads. */
export async function markAppsOwn(tx: Tx, id: ConversationId): Promise<void> {
	(await tx.doc(Thread, id)).visibility = "app";
}

/** Inside a commit: conversation `id` is called `title`. */
export async function setTitle(tx: Tx, id: ConversationId, title: string): Promise<void> {
	(await tx.doc(Title, id)).title = title;
}

/** `list` with `person` in it, or out of it. */
function marked(list: readonly string[], person: string, on: boolean): string[] {
	const without = list.filter((known) => known !== person);
	return on ? [...without, person] : without;
}

/**
 * `state` after `person` made `change` to their own list. Archiving unstars: an archived thread leaves the list, so it
 * cannot sit at its top; starring brings it back.
 */
export function changeThread(state: ThreadState, change: ThreadChange, person: string): ThreadState {
	switch (change) {
		case "pin":
			return {
				...state,
				pinnedBy: marked(state.pinnedBy, person, true),
				archivedBy: marked(state.archivedBy, person, false),
			};
		case "unpin":
			return { ...state, pinnedBy: marked(state.pinnedBy, person, false) };
		case "archive":
			return {
				...state,
				pinnedBy: marked(state.pinnedBy, person, false),
				archivedBy: marked(state.archivedBy, person, true),
			};
		case "unarchive":
			return { ...state, archivedBy: marked(state.archivedBy, person, false) };
	}
}

/** Every conversation record, inside a commit, oldest first unless `order` says newest first. */
export async function allRecords(tx: Tx, order: ScanOrder = "ascending"): Promise<ConversationRecord[]> {
	const records: ConversationRecord[] = [];
	for await (const record of everyItem((cursor, limit) => tx.scanConversations({ order }, limit, cursor))) {
		records.push(record);
	}
	return records;
}

/** Visit every conversation's thread inside a commit, oldest first, to read or change it. */
export async function forEachThread(
	tx: Tx,
	visit: (thread: ThreadState, id: ConversationId) => void | Promise<void>,
): Promise<void> {
	for (const record of await allRecords(tx)) {
		await visit(await tx.doc(Thread, record.id), record.id);
	}
}

/** A conversation as the deletions read it: its record, its thread's visibility and what fork of the app's it is. */
type Known = { record: ConversationRecord; visibility: Visibility; fork: ForkState };

/** Whether `known` is a thread of its own that is still there: not deleted, and owned by no task. */
function isLive(known: Known): boolean {
	return known.record.owner === undefined && (known.visibility === "visible" || known.visibility === "app");
}

/** The conversations each of `live` reads its history through: its parent, the parent's, and so on. */
function ancestorsOf(live: readonly ConversationRecord[], byId: ReadonlyMap<ConversationId, ConversationRecord>) {
	const ancestors = new Set<ConversationId>();
	for (const record of live) {
		for (let parent = record.parent?.conversationId; parent !== undefined && !ancestors.has(parent); ) {
			ancestors.add(parent);
			parent = byId.get(parent)?.parent?.conversationId;
		}
	}
	return ancestors;
}

/** The versions of threads `ids`: the conversation each one's first version is, and every version of that one. */
function chainsIn(all: readonly Known[], ids: readonly ConversationId[]): ConversationId[] {
	const forks = new Map(all.map((known) => [known.record.id, known.fork]));
	const roots = new Set(ids.map((id) => versionRoot(forks.get(id), id)));
	return all
		.filter(
			(known) =>
				roots.has(known.record.id) ||
				(known.fork.kind === "version" && known.fork.of !== undefined && roots.has(known.fork.of)),
		)
		.map((known) => known.record.id);
}

/**
 * Inside a commit, thread `id`'s versions, `id` among them: what the person stars, archives, names, shares or moves
 * is the thread, so every one of its versions changes with it, whichever is shown.
 */
export async function versionsOf(tx: Tx, id: ConversationId): Promise<ConversationId[]> {
	const own = await tx.doc(Fork, id);
	const root = versionRoot(own, id);
	const versions = root === id ? own.versions : (await tx.doc(Fork, root)).versions;
	return [root, ...(versions ?? [])];
}

/** What a deletion marks: the conversations that are `deleted`, the `tombstones`, and those nothing names any more. */
type Deletion = { deleted: ConversationId[]; tombstones: ConversationId[]; forgotten: ConversationId[] };

/**
 * Inside a commit, what deleting threads `ids` at once does: every version of each, and every conversation already
 * deleted, is `deleted`, or a `tombstone` while a live conversation reads its history through it (a branch made from
 * it). A tombstone whose last such branch goes is `deleted` then. `forgotten` are the conversations no note, library
 * file or run names any more (`forget.ts`): the threads' versions and the conversations their tasks own, never a branch
 * that stays.
 */
export async function deletionOf(tx: Tx, ids: readonly ConversationId[]): Promise<Deletion> {
	const all: Known[] = [];
	for (const record of await allRecords(tx)) {
		all.push({
			record,
			visibility: (await tx.doc(Thread, record.id)).visibility,
			fork: await tx.doc(Fork, record.id),
		});
	}
	const chain = new Set(chainsIn(all, ids));
	const live = all.filter((known) => isLive(known) && !chain.has(known.record.id)).map((known) => known.record);
	const needed = ancestorsOf(live, new Map(all.map((known) => [known.record.id, known.record])));
	const gone = all.filter(
		(known) => known.record.owner === undefined && (chain.has(known.record.id) || isDeleted(known)),
	);
	const forgotten = new Set(chain);
	for (let grew = true; grew; ) {
		grew = false;
		for (const { record } of all) {
			const owner = record.owner?.conversationId;
			if (owner !== undefined && forgotten.has(owner) && !forgotten.has(record.id)) {
				forgotten.add(record.id);
				grew = true;
			}
		}
	}
	const marked = (kept: boolean) =>
		gone.filter((known) => needed.has(known.record.id) === kept).map((known) => known.record.id);
	return { deleted: marked(false), tombstones: marked(true), forgotten: [...forgotten] };
}

/**
 * Inside a commit, mark what a deletion says (`deletionOf`): each conversation deleted or a tombstone, for everyone,
 * and starred by nobody. Returns those that were there until now, whose runs the caller stops once the commit is
 * stored.
 */
export async function markDeleted(tx: Tx, marked: Pick<Deletion, "deleted" | "tombstones">): Promise<ConversationId[]> {
	const visible: ConversationId[] = [];
	for (const [ids, visibility] of [
		[marked.deleted, "deleted"],
		[marked.tombstones, "tombstone"],
	] as const) {
		for (const id of ids) {
			const doc = await tx.doc(Thread, id);
			if (doc.visibility === visibility) {
				continue;
			}
			if (doc.visibility === "visible") {
				visible.push(id);
			}
			doc.pinnedBy = [];
			doc.visibility = visibility;
		}
	}
	return visible;
}

/**
 * A person's conversations, as removing them from the family finds them (`removeThreadsOf` in `forget.ts`): every
 * conversation that is theirs by name and still there, each version of a thread and each quiet run on its own.
 */
type PersonThreads = {
	/** Their private ones, which nobody else reads: deleted with them. */
	private: ConversationId[];
	/**
	 * How many threads those are, and those they shared with the family, a family project's included, which stay and are
	 * the heir's from then on: as a list counts them, a thread's versions being one, and a quiet run none.
	 */
	threads: { private: number; shared: number };
};

/**
 * Inside a commit, before its first table write: what is `person`'s among the conversations, for the dialog that
 * removes them (`removal.ts`) and for the removal itself. A conversation from before people names nobody, so it is the
 * owner's and never theirs.
 */
export async function threadsOf(tx: Tx, person: string): Promise<PersonThreads> {
	const own: ConversationId[] = [];
	const threads = { private: new Set<ConversationId>(), shared: new Set<ConversationId>() };
	await forEachThread(tx, async (thread, id) => {
		if (thread.owner !== person || thread.visibility !== "visible") {
			return;
		}
		const kind = thread.shared === true ? "shared" : "private";
		if (kind === "private") {
			own.push(id);
		}
		if (thread.quiet !== true) {
			threads[kind].add(versionRoot(await tx.doc(Fork, id), id));
		}
	});
	return { private: own, threads: { private: threads.private.size, shared: threads.shared.size } };
}

/**
 * Whether conversation `id` is forgotten, inside a commit: gone, marked `deleted` or a `tombstone`, or owned by a task
 * of one, in turn, as `deletionOf` counts them. A branch made from a deleted thread is not: it stays. Reads records, so
 * it runs before the commit's first table write.
 */
export async function isForgotten(tx: Tx, id: ConversationId): Promise<boolean> {
	for (let current: ConversationId | undefined = id; current !== undefined; ) {
		const record = await tx.conversation(current);
		if (record === undefined) {
			return true;
		}
		if (isDeleted(await tx.doc(Thread, current))) {
			return true;
		}
		current = record.owner?.conversationId;
	}
	return false;
}

/**
 * Whether people can still open conversation `id`, inside a commit: neither forgotten (`isForgotten`) nor the app's
 * own. It runs before the commit's first table write.
 */
export async function isVisible(tx: Tx, id: ConversationId): Promise<boolean> {
	return !(await isForgotten(tx, id)) && (await tx.doc(Thread, id)).visibility === "visible";
}

/**
 * The app's database at `path`, with `secure_delete` on before Pi Durable uses it, and Pi Durable's storage over it:
 * what SQLite drops, the revisions a document's base replaces and the rows the purge erases, is overwritten in the file
 * rather than left readable in its free pages. The pragma holds for this connection, the only one that writes.
 */
export async function openDatabase(path: string) {
	const db = await openNodeSqliteDatabase(path);
	await db.exec("PRAGMA secure_delete = ON");
	// The storage owns the database from here, migrations included, and closing it checkpoints and truncates the WAL.
	return { db, storage: await SqliteStorage.open(db) };
}

/**
 * Of `records`, what the purge erases: the conversations in `marked` that no live conversation reads its history
 * through, and what lives off them, the conversations their tasks own and their forks that are not live, in turn.
 */
function doomedOf(records: readonly ConversationRecord[], marked: ReadonlySet<ConversationId>): ConversationId[] {
	const byId = new Map(records.map((record) => [record.id, record]));
	const isGone = (record: ConversationRecord) => record.owner !== undefined || marked.has(record.id);
	const needed = ancestorsOf(
		records.filter((record) => !isGone(record)),
		byId,
	);
	const doomed = new Set([...marked].filter((id) => !needed.has(id)));
	for (let grew = true; grew; ) {
		grew = false;
		for (const record of records) {
			const owner = record.owner?.conversationId;
			const parent = record.parent?.conversationId;
			const livesOff =
				(owner !== undefined && doomed.has(owner)) ||
				(parent !== undefined && doomed.has(parent) && isGone(record) && !needed.has(record.id));
			if (livesOff && !doomed.has(record.id)) {
				doomed.add(record.id);
				grew = true;
			}
		}
	}
	return [...doomed].sort((a, b) => a - b);
}

/**
 * The Pi Durable schema the purge below was written against. Its SQL names Pi Durable's tables and columns, under Pi
 * Durable's API, as only `stored-names.ts` does besides: a release that migrates the schema stops the purge (deleted
 * threads stay hidden, and their data stays) until this code is checked against the new schema.
 */
const PURGE_SCHEMA_VERSION = 3;

/**
 * Erase every ownerless conversation marked deleted, with everything stored for it: entries, tasks, submissions,
 * documents and their revisions, and the conversations that live off it (the conversations its tasks own, and its
 * forks that are deleted too). A tombstone goes the same way once no live conversation reads its history through it;
 * until then it stays, and so does any deleted conversation a live one reads through, which only an older version of
 * the app could have marked. Pi Durable has no delete, and its Session caches what it has loaded, so this runs at
 * startup, before the Harness opens: then nothing is cached, nothing runs, and this process is the only one on the
 * file.
 *
 * A run's task (`runTask`), which lives in the app's own conversation (`clocks.ts`), stays, but once it is over and its
 * conversation erased it keeps nothing that names the conversation or a person, or says what was asked: a run under way
 * still needs that, and nothing reads the input of one that is over. One that ended after its conversation was erased,
 * as when the app stopped mid-run, or that an older version of the app only took the conversation out of, loses the
 * rest at the next purge.
 *
 * The marks are read through Pi Durable's storage API, and the rows go in one transaction on a connection with
 * `secure_delete` (`openDatabase`), so the erased text is overwritten rather than left in free pages. Ids are never
 * minted twice, so a deleted thread's URL does not open another conversation, with two exceptions. The root's id, 1,
 * comes back when every conversation is gone and the next start creates an empty root again. And a database restored
 * from a copy mints again the ids it had given since the copy was made: a new conversation's folder in the sandbox may
 * then hold another's files, and is emptied first (`UnusedFolder` in `sandbox.ts`). Returns the ids that were erased.
 */
export async function purgeDeleted(path: string, runTask: ConversationsNeeds["runTask"]): Promise<ConversationId[]> {
	const context = BACKGROUND_CONTEXT;
	const { db, storage } = await openDatabase(path);
	try {
		const records: ConversationRecord[] = [];
		const marked = new Set<ConversationId>();
		for await (const record of everyItem((cursor, limit) => storage.scanConversations({}, limit, cursor, context))) {
			records.push(record);
			// A conversation a task owns goes with its owner's conversation, never on its own: the task may read it.
			if (record.owner !== undefined) {
				continue;
			}
			const scope = { kind: "conversation", conversationId: record.id } as const;
			const found = await storage.findDocument({ kind: Thread.definition.kind, scope }, "current", context);
			const stored = found === undefined ? undefined : await storage.document(found.id, "current", context);
			const visibility = stored?.value.visibility;
			if (visibility === "deleted" || visibility === "tombstone") {
				marked.add(record.id);
			}
		}
		const deleted = doomedOf(records, marked);
		if (deleted.length === 0) {
			return [];
		}
		if (CURRENT_SQLITE_SCHEMA_VERSION !== PURGE_SCHEMA_VERSION) {
			console.error(
				`not purging ${deleted.length} deleted conversation(s): Pi Durable's schema is version ` +
					`${CURRENT_SQLITE_SCHEMA_VERSION}, the purge knows version ${PURGE_SCHEMA_VERSION}`,
			);
			return [];
		}

		const inInput = (field: string) => `'$.input.${field}'`;
		const purged = await db.transaction(async (tx) => {
			await tx.exec("CREATE TEMP TABLE doomed (id INTEGER PRIMARY KEY)");
			for (const id of deleted) {
				await tx.run("INSERT INTO doomed (id) VALUES (?)", id);
			}
			await tx.exec(`
				CREATE TEMP TABLE doomed_tasks AS
					SELECT id FROM tasks WHERE conversation_id IN (SELECT id FROM doomed);
				CREATE TEMP TABLE doomed_documents AS
					SELECT id FROM documents
					WHERE (scope_kind = 'conversation' AND owner_id IN (SELECT id FROM doomed))
						OR (scope_kind = 'task' AND owner_id IN (SELECT id FROM doomed_tasks));
				DELETE FROM record_ids WHERE id IN (SELECT id FROM doomed)
					OR id IN (SELECT id FROM doomed_tasks)
					OR id IN (SELECT id FROM doomed_documents)
					OR id IN (SELECT id FROM entries WHERE conversation_id IN (SELECT id FROM doomed))
					OR id IN (SELECT id FROM submissions WHERE conversation_id IN (SELECT id FROM doomed));
				DELETE FROM document_revisions WHERE document_id IN (SELECT id FROM doomed_documents);
				DELETE FROM documents WHERE id IN (SELECT id FROM doomed_documents);
				DELETE FROM entries WHERE conversation_id IN (SELECT id FROM doomed);
				DELETE FROM submissions WHERE conversation_id IN (SELECT id FROM doomed);
				DELETE FROM tasks WHERE id IN (SELECT id FROM doomed_tasks);
				DELETE FROM conversations WHERE id IN (SELECT id FROM doomed);
				UPDATE tasks SET record = json_remove(record, ${runTask.erased.map(inInput).join(", ")})
					WHERE kind = '${runTask.kind}' AND status = 'terminal'
						AND NOT EXISTS (
							SELECT 1 FROM conversations WHERE id = json_extract(tasks.record, ${inInput(runTask.conversation)}));
			`);
			const rows = await tx.all<{ id: number }>("SELECT id FROM doomed ORDER BY id");
			await tx.exec("DROP TABLE doomed; DROP TABLE doomed_tasks; DROP TABLE doomed_documents");
			return rows.map((row) => row.id as ConversationId);
		});
		return purged;
	} finally {
		await storage.close(context);
	}
}
