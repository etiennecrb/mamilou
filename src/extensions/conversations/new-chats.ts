// A new chat's first message: the conversation is opened only then, takes what the draft chose, and gets the message.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Conversation, ConversationId, ConversationRecord, Harness } from "@earendil-works/pi-durable";
import type { Language } from "../../shared/language.ts";
import { firstEntry } from "../../shared/scan.ts";
import type { Connectors } from "../connectors/connectors.ts";
import type { librarian } from "../library/librarian.ts";
import { notesFor, projectNote, readNotes } from "../notes/notes.ts";
import type { Conversations } from "./conversations.ts";
import type { Messenger, OutgoingMessage } from "./messaging.ts";
import type { modelChoices } from "./model-choice.ts";
import { Fork, Thread, type ThreadState } from "./threads.ts";

const context = BACKGROUND_CONTEXT;

/**
 * What a new chat starts in: a project, whether it reads the library (it does unless the person said not to), the
 * connectors the draft's switches set, by id (those it does not name follow the person's choices), and the entry of
 * MODELS the person picked, by name (none follows `default`).
 */
export type NewChat = {
	project?: number;
	library?: boolean;
	connectors?: Readonly<Record<string, boolean>>;
	model?: string;
};

type NewChatsDeps = {
	harness: Harness;
	threadOf: Conversations["threadOf"];
	/** A new conversation's agent, and the entry of MODELS its draft picked, checked, then set. */
	models: Pick<ReturnType<typeof modelChoices>, "agentFor" | "check" | "start">;
	/** Gives a conversation its connectors, as its draft's switches left them. */
	connectors: Pick<Connectors, "of">;
	/** Gives a conversation the library, or takes it away. */
	setAccess: ReturnType<typeof librarian>["setAccess"];
	sendMessage: Messenger["sendMessage"];
};

export function newChats({ harness, threadOf, models, connectors, setAccess, sendMessage }: NewChatsDeps) {
	/** Make conversation `id` `person`'s, before anything is said in it. */
	async function claim(id: ConversationId, person: string): Promise<void> {
		if ((await threadOf(id)).owner === person) {
			return;
		}
		await harness.commit(async (tx) => {
			(await tx.doc(Thread, id)).owner = person;
		}, context);
	}

	/**
	 * Open a conversation for `person`'s new chat: the newest one while nothing has been said in it (the root on a first
	 * run) and no one else's draft took it, otherwise a new ownerless one; either way it is theirs now. A chat that never
	 * receives a message therefore leaves no record but its owner. The app's own conversation, made after the root, is
	 * passed over.
	 */
	async function freshConversation(person: string): Promise<Conversation> {
		const newest = (await harness.commit((tx) => tx.scanConversations({ order: "descending" }, 2), context)).items;
		let latest: ConversationRecord | undefined;
		let thread: ThreadState | undefined;
		for (const record of newest) {
			thread = await threadOf(record.id);
			if (thread.visibility !== "app") {
				latest = record;
				break;
			}
		}
		// A deleted conversation waits for its purge: it is never a new chat again, even with nothing in it. Nor is one
		// another person's draft took, whose message may be on its way, or a routine's, whose message is.
		if (
			latest !== undefined &&
			thread?.visibility === "visible" &&
			thread.routine === undefined &&
			(thread.owner === undefined || thread.owner === person) &&
			// Nor is a version of a thread whose message never went: a retried edit finds it again.
			(await harness.snapshot(Fork, latest.id, context))?.kind === undefined
		) {
			const conversation = await harness.conversation(latest.id, context);
			// A conversation with no entries has no message, no title and no run: it is still the new chat.
			if (conversation !== undefined && (await firstEntry(conversation, {}, context)) === undefined) {
				await claim(conversation.id, person);
				return conversation;
			}
		}
		const conversation = await harness.createConversation(
			{ ownership: { kind: "ownerless" }, agent: models.agentFor() },
			context,
		);
		await claim(conversation.id, person);
		return conversation;
	}

	/**
	 * A new chat's conversation (`freshConversation()`) given to `use`, one at a time, until `use` has sent its first
	 * message: two requests, from two tabs of one person, cannot both take the empty conversation, both create one, or
	 * both send into one while it still looks empty.
	 */
	let creating: Promise<void> = Promise.resolve();
	function inFreshConversation<T>(person: string, use: (conversation: Conversation) => Promise<T>): Promise<T> {
		const next = creating.then(async () => use(await freshConversation(person)));
		// A failed request still releases the next one.
		creating = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}

	/**
	 * The first message of a new chat: the conversation is opened only now, with the message on its way. The draft page
	 * has no conversation to be idempotent in, so a retried POST is matched by its request ID here; retries arrive
	 * within seconds, and the map only remembers the recent ones.
	 */
	const starting = new Map<string, Promise<ConversationId>>();
	async function start(
		message: OutgoingMessage,
		requestId: string,
		language: Language,
		options: NewChat,
		person: string,
	): Promise<ConversationId> {
		// By person too: a request ID someone else sent never answers with their conversation.
		const key = `${person} ${requestId}`;
		const begun = starting.get(key);
		if (begun !== undefined) {
			return begun;
		}
		if (options.model !== undefined) {
			models.check(options.model);
		}
		const opened = inFreshConversation(person, async (conversation) => {
			// Before the message, so its first turn is already in the project, with or without the library, and shared in
			// a family project. The empty conversation taken up may have been opened for another draft: all are set either
			// way.
			const project = projectNote(notesFor(await readNotes(harness, context), { person }), options.project);
			const shared = project !== undefined && project.owner === undefined;
			const thread = await threadOf(conversation.id);
			if (thread.project !== project?.id || (thread.shared === true) !== shared) {
				await harness.commit(async (tx) => {
					const doc = await tx.doc(Thread, conversation.id);
					if (project === undefined) {
						delete doc.project;
					} else {
						doc.project = project.id;
					}
					if (shared) {
						doc.shared = true;
					} else {
						delete doc.shared;
					}
				}, context);
			}
			await setAccess(conversation, options.library ?? true);
			// Its connectors as the draft's switches left them, and its entry of MODELS; the message then sets its agent
			// to what they give.
			await connectors.of(person).start(conversation.id, options.connectors ?? {});
			await models.start(conversation.id, options.model, person);
			await sendMessage(conversation, message, requestId, language, person);
			return conversation.id;
		});
		starting.set(key, opened);
		// A failed start must be retryable.
		void opened.catch(() => starting.delete(key));
		if (starting.size > 100) {
			const oldest = starting.keys().next().value;
			if (oldest !== undefined) {
				starting.delete(oldest);
			}
		}
		return opened;
	}

	return { start };
}
