// The sidebar's list of conversations, as one person sees it.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type ConversationId, type ConversationRecord, type Harness, LiveDoc } from "@earendil-works/pi-durable";
import { type Language, t } from "../i18n.ts";
import type { Conversations } from "./conversations.ts";
import type { Messenger } from "./messaging.ts";
import type { NotesData } from "./note-model.ts";
import { notesChangedBy, projectNote } from "./notes.ts";
import { nameOf, People, pictureOf } from "./people.ts";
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
	/** Whether it is a run of a schedule. */
	scheduled?: boolean;
	/** A branch made from another conversation's answer, and that conversation while the person reads it. */
	branch?: { from?: { id: ConversationId; title: string } };
	/** How many of the threads the person reads are branches made from this one, which stay when it is deleted. */
	branches?: number;
};

type ChatListDeps = {
	harness: Harness;
	conversations: Pick<Conversations, "allConversations" | "threadOf" | "openingOf" | "titleOf" | "lastMessageOf">;
	waitsOnAnswer: Messenger["waitsOnAnswer"];
};

export function chatList({ harness, conversations, waitsOnAnswer }: ChatListDeps) {
	const { allConversations, threadOf, openingOf, titleOf, lastMessageOf } = conversations;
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
			const pinned: ChatSummary[] = [];
			const rest: ChatSummary[] = [];
			const changedBy = notesChangedBy(notes);
			const people = await harness.snapshot(People, context);
			const records = await allConversations();
			const byId = new Map(records.map((record) => [record.id, record]));
			// Each thread's versions someone wrote in, by the conversation it started as.
			const threads = new Map<ConversationId, { record: ConversationRecord; thread: ThreadState; last: number }[]>();
			for (const record of records) {
				const thread = await threadOf(record.id);
				// A run with nothing to report, or kept from the model by a monthly cap, is reached from the Scheduled
				// page, until someone writes in it.
				if (!readable(thread, person) || thread.quiet === true) {
					continue;
				}
				const last = await lastMessageOf(record.id);
				if (last === undefined || (await openingOf(record.id)) === undefined) {
					continue;
				}
				const root = versionRoot(await harness.snapshot(Fork, record.id, context), record.id);
				threads.set(root, [...(threads.get(root) ?? []), { record, thread, last }]);
			}
			// How many branches each thread has, by its first version: a branch's parent may be any version of it.
			const branches = new Map<ConversationId, number>();
			for (const root of threads.keys()) {
				const parent = byId.get(root)?.parent?.conversationId;
				if (parent !== undefined && (await harness.snapshot(Fork, root, context))?.kind === "branch") {
					const from = versionRoot(await harness.snapshot(Fork, parent, context), parent);
					branches.set(from, (branches.get(from) ?? 0) + 1);
				}
			}
			for (const [root, versions] of threads) {
				const latest = latestVersion(versions);
				const { record, thread } = versions.find((version) => version.record.id === showing) ?? latest;
				const opening = await openingOf(record.id);
				if (opening === undefined) {
					continue;
				}
				const lastMessageAt = latest.last;
				const title = await titleOf(record.id, opening, language);
				const archived = thread.archivedBy.includes(person);
				const running = (await harness.snapshot(LiveDoc, record.id, context))?.run !== undefined;
				const owner = threadOwner(thread);
				const summary: ChatSummary = {
					id: record.id,
					title,
					pinned: thread.pinnedBy.includes(person) && !archived,
					archived,
					mine: owner === person,
					owner: { email: owner, name: nameOf(people, owner), picture: pictureOf(people, owner) },
					shared: thread.shared === true,
					lastMessageAt,
					running,
					waiting: !running && (await waitsOnAnswer(record.id)),
					notes: (changedBy.get(record.id) ?? []).map((note) =>
						note.special === undefined ? note.title : t(language, "noteFamily"),
					),
				};
				const project = projectNote(notes, thread.project);
				if (project !== undefined) {
					summary.project = { id: project.id, title: project.title, family: project.owner === undefined };
				}
				if (thread.schedule !== undefined) {
					summary.scheduled = true;
				}
				const branched = branches.get(root);
				if (branched !== undefined) {
					summary.branches = branched;
				}
				// A branch is the thread its first version is a branch of.
				const parent = byId.get(root)?.parent?.conversationId;
				if ((await harness.snapshot(Fork, root, context))?.kind === "branch" && parent !== undefined) {
					const from = readable(await threadOf(parent), person) ? await openingOf(parent) : undefined;
					summary.branch =
						from === undefined ? {} : { from: { id: parent, title: await titleOf(parent, from, language) } };
				}
				(summary.pinned ? pinned : rest).push(summary);
			}
			const latestFirst = (a: ChatSummary, b: ChatSummary) => b.lastMessageAt - a.lastMessageAt;
			return [...pinned.sort(latestFirst), ...rest.sort(latestFirst)];
		},
	};
}
