// What a person does to a thread: fork it, star or archive it in their own list, name it, share it, delete it.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Conversation, ConversationId, EntryId, Harness } from "@earendil-works/pi-durable";
import type { Language } from "../i18n.ts";
import { LimitReached } from "./caps.ts";
import type { Conversations } from "./conversations.ts";
import { forgetConversations } from "./forget.ts";
import type { Forks, MadeVersion } from "./forks.ts";
import { dropOtherProjects } from "./library.ts";
import type { Messenger } from "./messaging.ts";
import { projectNote, readNotes } from "./notes.ts";
import { forgetInSandbox } from "./sandbox.ts";
import { changeThread, deletionOf, markDeleted, Thread, type ThreadChange, Title, versionsOf } from "./threads.ts";
import { titleFrom } from "./title.ts";

const context = BACKGROUND_CONTEXT;

type ThreadActionsDeps = {
	harness: Harness;
	conversations: Pick<Conversations, "readThread" | "ownThread">;
	forks: Forks;
	/** The owner's address: only they are told where to raise a limit. */
	owner: string;
	limitOn: Messenger["limitOn"];
	sendMessage: Messenger["sendMessage"];
};

export function threadActions({ harness, conversations, forks, owner, limitOn, sendMessage }: ThreadActionsDeps) {
	const { readThread, ownThread } = conversations;

	/** Send the message version `made` starts with, as `person`'s, and go on in it. */
	async function sendIn(
		made: MadeVersion,
		requestId: string,
		language: Language,
		person: string,
	): Promise<ConversationId> {
		const version = await harness.conversation(made.id, context);
		if (version === undefined) {
			throw new Error(`version ${made.id} is gone`);
		}
		await sendMessage(version, { text: made.text, files: made.files }, requestId, language, person, made.steps);
		return made.id;
	}

	return (person: string) => ({
		/**
		 * A branch of their conversation from its answer `entry`, a thread of its own (`forks.ts`); only its owner makes
		 * one, which is theirs too, and shared if the conversation is.
		 */
		async branch(conversation: Conversation, entry: EntryId): Promise<ConversationId> {
			await ownThread(conversation.id, person);
			return forks.branch(conversation, entry);
		},
		/**
		 * A version of their thread in which their message `entry` says `text` instead, and goes on from there
		 * (`forks.ts`): its answers are new, and the model reads what the ones it replaces did. Its files go with it.
		 * Sent twice with `requestId`, it is one version and one message.
		 */
		async edit(
			conversation: Conversation,
			entry: EntryId,
			text: string,
			requestId: string,
			language: Language,
		): Promise<ConversationId> {
			await readThread(conversation.id, person);
			const made = await forks.edit(conversation, entry, person, requestId, text);
			return sendIn(made, requestId, language, person);
		},
		/**
		 * A version of their thread in which their last message `entry` is asked again as it was (`forks.ts`), when
		 * nothing that answered it changed anything beyond the conversation. Asked twice, it is one version, whatever
		 * the limits. Refused as forks refuse it (ForkError) first; then, for a new version only, while a limit would
		 * keep its message from the model again (LimitReached), with no version: judged as the version's message
		 * would be, since a version carries what its thread spent. That judgement and the fork are not one commit:
		 * spending that crosses the limit between them makes the version, its message kept under a notice.
		 */
		async retry(conversation: Conversation, entry: EntryId, language: Language): Promise<ConversationId> {
			await readThread(conversation.id, person);
			if ((await forks.retrying(conversation, entry, person)) === undefined) {
				const limit = await limitOn(conversation, () => person);
				if (limit !== undefined) {
					throw new LimitReached(limit, person === owner, "retry");
				}
			}
			const made = await forks.retry(conversation, entry, person);
			return sendIn(made, `retry-${entry}`, language, person);
		},
		/** Star, unstar, archive or bring back a thread, in their own list. */
		async changeThread(id: ConversationId, change: ThreadChange): Promise<void> {
			await readThread(id, person);
			await harness.commit(async (tx) => {
				for (const version of await versionsOf(tx, id)) {
					const doc = await tx.doc(Thread, version);
					const next = changeThread(doc, change, person);
					doc.pinnedBy = next.pinnedBy;
					doc.archivedBy = next.archivedBy;
				}
			}, context);
		},
		/**
		 * Name a thread, for everyone who reads it. The model's title request stands down once the title is set, so a
		 * thread named by hand is not renamed again. The name is the reader's own text: cut like a title, never
		 * translated.
		 */
		async rename(id: ConversationId, title: string): Promise<void> {
			await readThread(id, person);
			const name = titleFrom(title);
			if (name === "") {
				return;
			}
			await harness.commit(async (tx) => {
				for (const version of await versionsOf(tx, id)) {
					(await tx.doc(Title, version)).title = name;
				}
			}, context);
		},
		/**
		 * Delete their thread, every version of it, for everyone: it leaves the lists and its URLs at once, its runs
		 * stop (this resolves once they have), and its data is erased at the next start (`purgeDeleted`), when nothing in
		 * this process holds it any more. A branch made from it stays, and so does what the branch reads through, hidden,
		 * until the branch goes too (`deletionOf`). In the same commit, the notes, the libraries and the runs stop naming
		 * it, the notes' links to it become plain text (`forgetConversations`), and its files are to leave the sandbox
		 * (`forgetInSandbox`). Only its owner deletes it.
		 */
		async remove(conversation: Conversation): Promise<void> {
			await ownThread(conversation.id, person);
			const stopped = await harness.commit(async (tx) => {
				const marked = await deletionOf(tx, conversation.id);
				const visible = await markDeleted(tx, marked);
				await forgetConversations(tx, marked.forgotten);
				const hidden = new Set(marked.tombstones);
				await forgetInSandbox(tx, [...marked.deleted, ...marked.forgotten.filter((id) => !hidden.has(id))]);
				return visible;
			}, context);
			for (const id of stopped) {
				await (await harness.conversation(id, context))?.abort(context);
			}
		},
		/**
		 * Share their conversation with the family, or make it private again. A conversation shared from a private
		 * project leaves it, whose note and documents stay theirs alone; one made private leaves a family project,
		 * whose conversations are all shared. Only its owner does either.
		 */
		async share(id: ConversationId, shared: boolean): Promise<void> {
			await ownThread(id, person);
			const notes = await readNotes(harness, context);
			await harness.commit(async (tx) => {
				for (const version of await versionsOf(tx, id)) {
					const doc = await tx.doc(Thread, version);
					const project = projectNote(notes, doc.project);
					if (project !== undefined && (project.owner === undefined) !== shared) {
						delete doc.project;
						await dropOtherProjects(tx, version, undefined);
					}
					if (shared) {
						doc.shared = true;
					} else {
						delete doc.shared;
					}
				}
			}, context);
		},
	});
}
