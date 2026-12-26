// The sidebar's list of conversations, as one person sees it.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type ConversationId, type ConversationRecord, type Harness, LiveDoc } from "@earendil-works/pi-durable";
import { t } from "../../i18n.ts";
import type { Language } from "../../shared/language.ts";
import type { NotesData } from "../notes/note-model.ts";
import { notesChangedBy, projectNote } from "../notes/notes.ts";
import { nameOf, People, pictureOf } from "../people/people.ts";
import type { Conversations } from "./conversations.ts";
import type { Messenger } from "./messaging.ts";
import { Fork, latestVersion, readable, type ThreadState, threadOwner, versionRoot } from "./threads.ts";

const context = BACKGROUND_CONTEXT;

/** One row of the conversation sidebar, as one person's list shows it. */
export type ChatSummary = {
	id: ConversationId;
	title: string;
	/** Starred, or archived, in this person's list. */
	pinned: boolean;
	archived: boolean;
	/** Whose it is: the person's own, or someone else's they share with the family, named, with their picture. */
	mine: boolean;
	owner: { email: string; name: string; picture?: string };
	/** Whether the family reads and writes it. */
	shared: boolean;
	/** When the person last wrote in it. The sidebar orders threads by it, and groups them by its day. */
	lastMessageAt: number;
	/** Whether a run is under way: the model answering, or a tool it called. */
	running: boolean;
	/** Whether, no run under way, a question the assistant asked waits for the person's answer. */
	waiting: boolean;
	/** The names of the notes it changed, which stay as they are when it is deleted. */
	notes: string[];
	/** The project it belongs to, while its note is one, and whether that project is the family's. */
	project?: { id: number; title: string; family?: boolean };
	/** Whether it is a run of a routine. */
	routine?: boolean;
	/** A branch made from another conversation's answer, and that conversation while the person reads it. */
	branch?: { from?: { id: ConversationId; title: string } };
	/** How many of the threads the person reads are branches made from this one, which stay when it is deleted. */
	branches?: number;
};

type ChatListDeps = {
	harness: Harness;
	conversations: Pick<Conversations, "allConversations" | "threadOf" | "openingOf" | "titleOf" | "lastMessageOf">;
	waitsOnAnswer: Messenger["waitsOnAnswer"];
	/** Whether conversation `id`'s turn is at rest on its cards: it waits then, and nothing runs. */
	rests: (id: ConversationId) => Promise<boolean>;
};

/** A version of a thread, and when someone last wrote in it. */
type Version = { record: ConversationRecord; thread: ThreadState; last: number };

/**
 * The threads a person reads, by the conversation each started as: its versions someone wrote in, and for a branch the
 * conversation it was made from.
 */
type Threads = { versions: Map<ConversationId, Version[]>; parents: Map<ConversationId, ConversationId> };

export function chatList({ harness, conversations, waitsOnAnswer, rests }: ChatListDeps) {
	const { allConversations, threadOf, openingOf, titleOf, lastMessageOf } = conversations;

	async function threadsOf(person: string): Promise<Threads> {
		const records = await allConversations();
		const versions: Threads["versions"] = new Map();
		for (const record of records) {
			const thread = await threadOf(record.id);
			// A run with nothing to report, or kept from the model by a monthly cap, is reached from the Scheduled page,
			// until someone writes in it.
			if (!readable(thread, person) || thread.quiet === true) {
				continue;
			}
			const last = await lastMessageOf(record.id);
			if (last === undefined || (await openingOf(record.id)) === undefined) {
				continue;
			}
			const root = versionRoot(await harness.snapshot(Fork, record.id, context), record.id);
			versions.set(root, [...(versions.get(root) ?? []), { record, thread, last }]);
		}
		const parents: Threads["parents"] = new Map();
		for (const { id, parent } of records) {
			if (parent !== undefined && versions.has(id) && (await harness.snapshot(Fork, id, context))?.kind === "branch") {
				parents.set(id, parent.conversationId);
			}
		}
		return { versions, parents };
	}

	/** How many branches each thread has, by its first version: a branch's parent may be any version of it. */
	async function countBranches(parents: Threads["parents"]): Promise<Map<ConversationId, number>> {
		const counts = new Map<ConversationId, number>();
		for (const parent of parents.values()) {
			const root = versionRoot(await harness.snapshot(Fork, parent, context), parent);
			counts.set(root, (counts.get(root) ?? 0) + 1);
		}
		return counts;
	}

	return {
		/**
		 * Every conversation someone has written in that `person` reads, but the deleted ones: the ones they starred first,
		 * then the rest, each by when someone last wrote in it, latest first. A conversation with no message yet (the
		 * first run's root, or one an older version opened for a new chat that was never used) is not a thread: it is
		 * left out, as the draft page leaves out a new chat until its first message.
		 *
		 * A thread with several versions (`forks.ts`) is one row: the version `showing` names, when it is one, else the
		 * one someone last wrote in, sorted by the latest message of any. `notes` are the notes they see.
		 */
		async list(person: string, notes: NotesData, language: Language, showing?: ConversationId): Promise<ChatSummary[]> {
			const { versions, parents } = await threadsOf(person);
			const branches = await countBranches(parents);
			const changedBy = notesChangedBy(notes);
			const people = await harness.snapshot(People, context);
			const named = async (id: ConversationId) => (await titleOf(id)) ?? t(language, "newConversation");
			const rows: ChatSummary[] = [];
			for (const [root, all] of versions) {
				const latest = latestVersion(all);
				const { record, thread } = all.find((version) => version.record.id === showing) ?? latest;
				const { id } = record;
				const owner = threadOwner(thread);
				const archived = thread.archivedBy.includes(person);
				const running = (await harness.snapshot(LiveDoc, id, context))?.run !== undefined && !(await rests(id));
				const row: ChatSummary = {
					id,
					title: await named(id),
					pinned: thread.pinnedBy.includes(person) && !archived,
					archived,
					mine: owner === person,
					owner: { email: owner, name: nameOf(people, owner), picture: pictureOf(people, owner) },
					shared: thread.shared === true,
					lastMessageAt: latest.last,
					running,
					waiting: !running && (await waitsOnAnswer(id)),
					notes: (changedBy.get(id) ?? []).map((note) =>
						note.special === undefined ? note.title : t(language, "noteFamily"),
					),
				};
				const project = projectNote(notes, thread.project);
				if (project !== undefined) {
					row.project = { id: project.id, title: project.title, family: project.owner === undefined };
				}
				if (thread.routine !== undefined) {
					row.routine = true;
				}
				const parent = parents.get(root);
				if (parent !== undefined) {
					const reads = readable(await threadOf(parent), person) && (await openingOf(parent)) !== undefined;
					row.branch = reads ? { from: { id: parent, title: await named(parent) } } : {};
				}
				const count = branches.get(root);
				if (count !== undefined) {
					row.branches = count;
				}
				rows.push(row);
			}
			return rows.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastMessageAt - a.lastMessageAt);
		},
	};
}
