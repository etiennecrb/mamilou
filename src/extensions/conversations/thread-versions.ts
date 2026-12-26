// The versions of a thread, each made by editing one of its messages or asking it again (`forks.ts`): where each
// message that has several stands among them, for the arrows beside it.

import type { Context } from "@earendil-works/chord/context";
import type {
	Conversation,
	ConversationId,
	ConversationRecord,
	EntryId,
	EntryRecord,
	Harness,
} from "@earendil-works/pi-durable";
import { entryOf, firstEntry } from "../../shared/scan.ts";
import { ForkError, type VersionSlot } from "./fork-model.ts";
import { isMessageEntry } from "./message-model.ts";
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

/** Where conversation `record` parts from its parent: the entry it was forked at, 0 for one that has no parent. */
const forkedAt = (record: ConversationRecord): number => record.parent?.at ?? 0;

/**
 * The version of the message after entry `before` that `member`, which reads that entry, shows: the conversation up its
 * parents that was forked there, when it is one of `versions`; `undefined` for the message they replace.
 */
function versionShown(
	member: ConversationRecord,
	before: number,
	versions: readonly ConversationRecord[],
	byId: ReadonlyMap<ConversationId, ConversationRecord>,
): ConversationId | undefined {
	let record: ConversationRecord | undefined = member;
	while (record !== undefined && forkedAt(record) !== before) {
		record = record.parent === undefined ? undefined : byId.get(record.parent.conversationId);
	}
	return versions.find((version) => version.id === record?.id)?.id;
}

/**
 * Where version `own` of a message stands among its `versions`, the message they replace first, then each as it was
 * made. `shownIn` says which conversation each arrow opens a version in; a version that none shows is not counted.
 * `undefined` for a message with no other version.
 */
function slotOf(
	own: ConversationId | undefined,
	versions: readonly ConversationRecord[],
	shownIn: ReadonlyMap<ConversationId | undefined, { id: ConversationId }>,
): VersionSlot | undefined {
	const made = versions.map((version) => version.id).sort((a, b) => a - b);
	const order = [undefined, ...made].filter((version) => shownIn.has(version));
	const index = order.indexOf(own);
	if (order.length < 2 || index < 0) {
		return undefined;
	}
	const previous = index === 0 ? undefined : shownIn.get(order[index - 1])?.id;
	const next = index === order.length - 1 ? undefined : shownIn.get(order[index + 1])?.id;
	return {
		index: index + 1,
		count: order.length,
		...(previous === undefined ? {} : { previous }),
		...(next === undefined ? {} : { next }),
	};
}

export function threadVersions(deps: ThreadVersionsDeps) {
	const { harness, context } = deps;

	/** The conversation thread `id` started as: `id` itself, unless it is a version of another. */
	async function threadRoot(id: ConversationId): Promise<ConversationId> {
		return versionRoot(await harness.snapshot(Fork, id, context), id);
	}

	/** Reads the entries of a thread's conversations, each opened once. */
	function entryReader() {
		const opened = new Map<ConversationId, Conversation>();
		async function open(id: ConversationId): Promise<Conversation> {
			const conversation = opened.get(id) ?? (await harness.conversation(id, context));
			if (conversation === undefined) {
				throw new ForkError(`conversation ${id} is unknown`);
			}
			opened.set(id, conversation);
			return conversation;
		}
		return {
			/** Whether conversation `id` reads entry `entry`, its parents' part included; each reads its start, 0. */
			reads: async (id: ConversationId, entry: number): Promise<boolean> =>
				entry === 0 || (await entryOf(await open(id), entry as EntryId, context)) !== undefined,
			/** The entry of conversation `id` after `entry`, if any. */
			after: async (id: ConversationId, entry: number): Promise<EntryRecord | undefined> =>
				firstEntry(await open(id), { order: "ascending", minEntryId: (entry + 1) as EntryId }, context),
		};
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
		const byId = new Map((await deps.records()).map((record) => [record.id, record]));
		const self = byId.get(id);
		if (self === undefined) {
			return {};
		}
		const { reads, after } = entryReader();
		/** The thread's versions, by the entry each was forked at. */
		const forks = new Map<number, ConversationRecord[]>();
		for (const record of byId.values()) {
			const at = forkedAt(record);
			const live = listed.has(record.id) && (await deps.threadOf(record.id)).visibility === "visible";
			if (live && (await after(record.id, at)) !== undefined) {
				forks.set(at, [...(forks.get(at) ?? []), record]);
			}
		}
		const first = byId.get(root);
		const members = [...(first === undefined ? [] : [first]), ...[...forks.values()].flat()];
		const slots: Record<number, VersionSlot> = {};
		for (const [before, versions] of forks) {
			const message = (await reads(id, before)) ? await after(id, before) : undefined;
			if (message === undefined || !isMessageEntry(message)) {
				continue;
			}
			const shownBy = (member: ConversationRecord) => versionShown(member, before, versions, byId);
			// For each version of the message, the conversation that shows it that someone last wrote in.
			const latest = new Map<ConversationId | undefined, { id: ConversationId; last: number }>();
			for (const member of members) {
				if (!(await reads(member.id, before))) {
					continue;
				}
				const last = (await deps.lastMessageOf(member.id)) ?? 0;
				const known = latest.get(shownBy(member));
				if (known === undefined || last > known.last || (last === known.last && member.id < known.id)) {
					latest.set(shownBy(member), { id: member.id, last });
				}
			}
			const slot = slotOf(shownBy(self), versions, latest);
			if (slot !== undefined) {
				slots[message.id] = slot;
			}
		}
		return slots;
	}

	return { threadRoot, versionsBeside };
}
