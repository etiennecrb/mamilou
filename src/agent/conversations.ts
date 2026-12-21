// What the rest of the app asks about a conversation: whose it is and who reads it, what it is called, when it was last
// written in, and whose turn it answers.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	type Conversation,
	type ConversationId,
	type ConversationRecord,
	type Cursor,
	type Harness,
	LiveDoc,
} from "@earendil-works/pi-durable";
import { type Language, t } from "../i18n.ts";
import { payerOf, withheldAt } from "./caps.ts";
import { isMessageEntry } from "./message-model.ts";
import { openingTitle } from "./messaging.ts";
import { firstMessage } from "./steps.ts";
import type { subscriptions } from "./subscriptions.ts";
import { allRecords, readable, storedTitle, type ThreadState, threadOwner, threadState } from "./threads.ts";

const context = BACKGROUND_CONTEXT;

/**
 * What only a conversation's owner does, asked by someone else: sharing it or making it private, moving it, deleting
 * it. The page offers those only to its owner, so this is a forged or stale request.
 */
export class NotYours extends Error {}

/** What a conversation's first message gives the sidebar. Entries are immutable, so it is read once per process. */
type Opening = { title: string | undefined };

type ConversationsDeps = {
	harness: Harness;
	/** The Harness clock. */
	now(): number;
	/** Every commit, once stored: the ones that add a message say when it was. */
	onCommit: ReturnType<typeof subscriptions>["onCommit"];
};

export type Conversations = ReturnType<typeof conversations>;

export function conversations({ harness, now, onCommit }: ConversationsDeps) {
	/** Every conversation record in the database, newest first. */
	async function allConversations(): Promise<ConversationRecord[]> {
		return harness.commit((tx) => allRecords(tx, "descending"), context);
	}

	const openings = new Map<ConversationId, Opening>();

	/**
	 * The conversation's first message: its first line, which titles the conversation until the model has named it.
	 * `undefined` while the conversation has no message.
	 */
	async function openingOf(id: ConversationId): Promise<Opening | undefined> {
		const known = openings.get(id);
		if (known !== undefined) {
			return known;
		}
		const conversation = await harness.conversation(id, context);
		if (conversation === undefined) {
			return undefined;
		}
		const page = await conversation.entries({ order: "ascending" }, 20, undefined, context);
		let opening: Opening | undefined;
		for (const entry of page.items) {
			if (!isMessageEntry(entry)) {
				continue;
			}
			opening = { title: openingTitle(entry) };
			if (opening.title !== undefined) {
				break;
			}
		}
		// A conversation whose first messages have no text keeps asking, so a later message can still title it.
		if (opening?.title !== undefined) {
			openings.set(id, opening);
		}
		return opening;
	}

	/** Conversation `id`'s title: the one stored, else its first message's. */
	async function titleOf(id: ConversationId, opening: Opening, language: Language): Promise<string> {
		return (await storedTitle(harness, id, context)) ?? opening.title ?? t(language, "newConversation");
	}

	/**
	 * When the person last wrote in each conversation, by id. A conversation's is read from the end of its transcript
	 * the first time it is asked for, then kept by the commits that add a message, which are always the latest.
	 */
	const lastMessages = new Map<ConversationId, number>();
	onCommit((publication) => {
		for (const change of publication.changes) {
			if (change.type === "entry" && isMessageEntry(change.value)) {
				const at = firstMessage(change.value, "user")?.timestamp ?? withheldAt(change.value) ?? now();
				const known = lastMessages.get(change.value.conversationId);
				lastMessages.set(change.value.conversationId, known === undefined ? at : Math.max(known, at));
			}
		}
	});

	/** When the person last wrote in conversation `id`; `undefined` while it has no message. */
	async function lastMessageOf(id: ConversationId): Promise<number | undefined> {
		const known = lastMessages.get(id);
		if (known !== undefined) {
			return known;
		}
		const conversation = await harness.conversation(id, context);
		let cursor: Cursor | undefined;
		do {
			const page = await conversation?.entries({ order: "descending" }, 100, cursor, context);
			const message = page?.items.find(isMessageEntry);
			if (message !== undefined) {
				const at = firstMessage(message, "user")?.timestamp ?? withheldAt(message) ?? now();
				// A message committed during the read is later than this one.
				const latest = Math.max(lastMessages.get(id) ?? at, at);
				lastMessages.set(id, latest);
				return latest;
			}
			cursor = page?.next;
		} while (cursor !== undefined);
		return undefined;
	}

	async function threadOf(id: ConversationId) {
		return threadState(harness, id, context);
	}

	/**
	 * The person whose turn conversation `id` answers now: a private one's owner; in a shared one, whoever wrote the
	 * input that started the run under way (`LiveDoc`), as the ledger counts it (`payerOf` in `caps.ts`), and for a
	 * scheduled run, its owner. The conversation's owner when no run is under way.
	 */
	async function turnPersonOf(id: ConversationId): Promise<string> {
		const thread = await threadOf(id);
		if (thread.shared !== true) {
			return threadOwner(thread);
		}
		const [first, conversation] = await Promise.all([
			harness.snapshot(LiveDoc, id, context).then((live) => live?.run?.first),
			harness.conversation(id, context),
		]);
		const entry =
			first === undefined || conversation === undefined
				? undefined
				: (await conversation.entries({ minEntryId: first, maxEntryId: first }, 1, undefined, context)).items[0];
		return payerOf(entry, thread) ?? threadOwner(thread);
	}

	/** Conversation `id`'s thread, for an action only its owner takes; NotYours for anyone else. */
	async function ownThread(id: ConversationId, person: string): Promise<ThreadState> {
		const thread = await readThread(id, person);
		if (threadOwner(thread) !== person) {
			throw new NotYours(`conversation ${id} is not ${person}'s`);
		}
		return thread;
	}

	/** Thread `id`, which `person` reads; NotYours when they do not, as for one that is not there. */
	async function readThread(id: ConversationId, person: string): Promise<ThreadState> {
		const thread = await threadOf(id);
		if (!readable(thread, person)) {
			throw new NotYours(`conversation ${id} is not one ${person} reads`);
		}
		return thread;
	}

	/** Conversation `id`, unless it is unknown, deleted, or someone else's `person` does not share. */
	async function readableConversation(id: ConversationId, person: string): Promise<Conversation | undefined> {
		const conversation = await harness.conversation(id, context);
		return conversation !== undefined && readable(await threadOf(id), person) ? conversation : undefined;
	}

	return {
		allConversations,
		threadOf,
		ownThread,
		readThread,
		readableConversation,
		openingOf,
		titleOf,
		lastMessageOf,
		turnPersonOf,
	};
}
