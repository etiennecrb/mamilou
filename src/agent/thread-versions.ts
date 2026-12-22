// The versions of a thread, each made by editing one of its messages or asking it again (`forks.ts`): where each
// message that has several stands among them, for the arrows beside it.

import type { Context } from "@earendil-works/chord/context";
import type { Conversation, ConversationId, ConversationRecord, EntryId, Harness } from "@earendil-works/pi-durable";
import { ForkError, type VersionSlot } from "./fork-model.ts";
import { isMessageEntry } from "./message-model.ts";
import { entryOf, firstEntry } from "./scan.ts";
import { Fork, type ThreadState, versionRoot } from "./threads.ts";

/** What the versions are read from: the open Harness, and what the agent knows of the conversations. */
export type ThreadVersionsDeps = {
	harness: Harness;
	context: Context;
	threadOf(id: ConversationId): Promise<ThreadState>;
	/** Every conversation record, outside a commit. */
	records(): Promise<ConversationRecord[]>;
	/** When someone last wrote in conversation `id`, its parents' part included, as the sidebar sorts by. */
	lastMessageOf(id: ConversationId): Promise<number | undefined>;
};

export function threadVersions(deps: ThreadVersionsDeps) {
	const { harness, context } = deps;

	/** The conversation thread `id` started as: `id` itself, unless it is a version of another. */
	async function threadRoot(id: ConversationId): Promise<ConversationId> {
		return versionRoot(await harness.snapshot(Fork, id, context), id);
	}

	/**
	 * Where each message of conversation `id` that has other versions stands among them (`VersionSlot`), by its entry.
	 * The versions of a message are the thread's versions forked at the entry just before it (none, for its first
	 * message), and the message they replace. Each arrow goes to the version of the thread, among those that show that
	 * message, that someone last wrote in. A version with nothing of its own yet (the send after its fork failed) is
	 * none.
	 */
	async function versionsBeside(id: ConversationId): Promise<Record<number, VersionSlot>> {
		const root = await threadRoot(id);
		// A thread without versions, which its first conversation says, reads nothing more.
		const listed = new Set((await harness.snapshot(Fork, root, context))?.versions ?? []);
		if (listed.size === 0) {
			return {};
		}
		const records = await deps.records();
		const byId = new Map(records.map((record) => [record.id, record]));
		const versions: ConversationRecord[] = [];
		for (const record of records) {
			if (listed.has(record.id) && (await deps.threadOf(record.id)).visibility === "visible") {
				versions.push(record);
			}
		}
		const conversations = new Map<ConversationId, Conversation>();
		const conversationOf = async (of: ConversationId) => {
			const known = conversations.get(of) ?? (await harness.conversation(of, context));
			if (known === undefined) {
				throw new ForkError(`conversation ${of} is unknown`);
			}
			conversations.set(of, known);
			return known;
		};
		const forkedAt = (record: ConversationRecord) => record.parent?.at ?? 0;
		const nextIn = (conversation: Conversation, after: number) =>
			firstEntry(conversation, { order: "ascending", minEntryId: (after + 1) as EntryId }, context);
		const own = async (record: ConversationRecord) =>
			(await nextIn(await conversationOf(record.id), forkedAt(record))) !== undefined;
		const at = new Map<number, ConversationRecord[]>();
		for (const version of versions) {
			if (await own(version)) {
				at.set(forkedAt(version), [...(at.get(forkedAt(version)) ?? []), version]);
			}
		}
		const slots: Record<number, VersionSlot> = {};
		if (at.size === 0) {
			return slots;
		}
		const rootRecord = byId.get(root);
		const members = [...(rootRecord === undefined ? [] : [rootRecord]), ...[...at.values()].flat()];
		const shows = async (member: ConversationRecord, entry: number) =>
			entry === 0 || (await entryOf(await conversationOf(member.id), entry as EntryId, context)) !== undefined;
		// The version of the message after entry `before` that `member` shows: the first conversation up its parents
		// forked there whose entries it still reads, when it is one of the thread's versions; the message they replace
		// otherwise, `undefined`.
		const versionAt = (member: ConversationRecord, before: number): ConversationId | undefined => {
			let cut = Number.POSITIVE_INFINITY;
			for (let record: ConversationRecord | undefined = member; record !== undefined && cut > before; ) {
				if (forkedAt(record) === before) {
					return at.get(before)?.some((version) => version.id === record?.id) ? record.id : undefined;
				}
				cut = Math.min(cut, forkedAt(record));
				record = record.parent === undefined ? undefined : byId.get(record.parent.conversationId);
			}
			return undefined;
		};
		const conversation = await conversationOf(id);
		const self = byId.get(id);
		for (const [before, forks] of at) {
			if (self === undefined || !(await shows(self, before))) {
				continue;
			}
			const next = await nextIn(conversation, before);
			if (next === undefined || !isMessageEntry(next)) {
				continue;
			}
			// For each version of the message, the member that shows it that someone last wrote in.
			const latest = new Map<ConversationId | undefined, { id: ConversationId; last: number }>();
			for (const member of members) {
				if (!(await shows(member, before))) {
					continue;
				}
				const version = versionAt(member, before);
				const last = (await deps.lastMessageOf(member.id)) ?? 0;
				const known = latest.get(version);
				if (known === undefined || last > known.last || (last === known.last && member.id < known.id)) {
					latest.set(version, { id: member.id, last });
				}
			}
			const order = [undefined, ...forks.map((fork) => fork.id).sort((a, b) => a - b)].filter((version) =>
				latest.has(version),
			);
			const index = order.indexOf(versionAt(self, before));
			if (order.length < 2 || index < 0) {
				continue;
			}
			const target = (version: ConversationId | undefined) => latest.get(version)?.id;
			const slot: VersionSlot = { index: index + 1, count: order.length };
			const previous = index > 0 ? target(order[index - 1]) : undefined;
			const following = index < order.length - 1 ? target(order[index + 1]) : undefined;
			if (previous !== undefined) {
				slot.previous = previous;
			}
			if (following !== undefined) {
				slot.next = following;
			}
			slots[next.id] = slot;
		}
		return slots;
	}

	return { threadRoot, versionsBeside };
}
