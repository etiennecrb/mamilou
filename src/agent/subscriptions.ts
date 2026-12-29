// What the open pages watch. Each subscription calls its listener inside the commit that stored something the page
// shows, until the function it returns is called: the listener must return at once and call no Session API. The
// connectors' calls it again once their servers are connected, which the page shows too.

import {
	AgentDoc,
	type CommitPublication,
	type ConversationId,
	type Harness,
	LiveDoc,
	type LiveState,
} from "@earendil-works/pi-durable";
import { ALLOWANCES_KEPT_IN } from "../extensions/approvals/allowances.ts";
import { approvalCalls } from "../extensions/approvals/cards.ts";
import { MODES_KEPT_IN } from "../extensions/approvals/modes.ts";
import { ACCOUNT_KEPT_IN } from "../extensions/calendar/calendar-account.ts";
import { APPS_KEPT_IN } from "../extensions/cliquet-apps/apps-model.ts";
import { CATALOG_KEPT_IN } from "../extensions/connectors/catalog-model.ts";
import type { ConnectorHost } from "../extensions/connectors/connector-host.ts";
import { CONNECTIONS_KEPT_IN, SWITCHES_KEPT_IN } from "../extensions/connectors/connector-model.ts";
import { FILES_KEPT_IN } from "../extensions/conversations/files.ts";
import { isMessageEntry } from "../extensions/conversations/message-model.ts";
import { MODEL_KEPT_IN } from "../extensions/conversations/model-choice.ts";
import { THREADS_KEPT_IN } from "../extensions/conversations/threads.ts";
import { LIBRARIES_KEPT_IN } from "../extensions/library/library.ts";
import { NOTES_KEPT_IN, VERSIONS_KEPT_IN } from "../extensions/notes/notes.ts";
import { PEOPLE_KEPT_IN } from "../extensions/people/people.ts";
import { questionCalls } from "../extensions/questions/ask.ts";
import { ROUTINES_KEPT_IN } from "../extensions/routines/routines.ts";
import { goesOn } from "../shared/run-steps.ts";

/**
 * The documents the sidebar and a page's chrome draw. The notes are among them: the notes deleting a thread leaves as
 * they are show in its menu. The libraries and a conversation's agent are too: the panel shows what is in the library,
 * and whether the chat reads it.
 */
const CHROME_KINDS: ReadonlySet<string> = new Set([
	...THREADS_KEPT_IN,
	questionCalls.keptIn,
	approvalCalls.keptIn,
	...NOTES_KEPT_IN,
	...LIBRARIES_KEPT_IN,
	AgentDoc.definition.kind,
	...PEOPLE_KEPT_IN,
]);

export function subscriptions(harness: Harness, host: Pick<ConnectorHost, "subscribe">) {
	/** Call `listener` with each commit once it is stored, inside its publication. */
	function onCommit(listener: (publication: CommitPublication) => void): () => void {
		const observation = harness.observeCommits({ advance: listener, end: () => {} });
		return () => observation.detach();
	}

	/** Call `listener` when a document of `kinds` is stored, of conversation `id` when one is given. */
	function subscribeDocuments(kinds: readonly string[], listener: () => void, id?: ConversationId): () => void {
		const wanted = new Set(kinds);
		return onCommit((publication) => {
			const changed = publication.changes.some(
				(change) =>
					(change.type === "document" || change.type === "document.copy") &&
					wanted.has(change.record.kind) &&
					(id === undefined || change.conversationId === id),
			);
			if (changed) {
				listener();
			}
		});
	}

	/** Call `listener` when a document of `kinds` is stored, and again once what the catalog says is in use. */
	function subscribeInstalled(kinds: readonly string[], listener: () => void): () => void {
		const stopStored = subscribeDocuments(kinds, listener);
		const stopInUse = host.subscribe(listener);
		return () => {
			stopStored();
			stopInUse();
		};
	}

	return {
		onCommit,
		/** What an open page watches, by what it shows. */
		pages: {
			/**
			 * Call `listener` when a conversation title, a thread's state (pinned, archived, deleted), the question it waits
			 * on or the notes are stored, when the person writes, which moves the thread up the list, or when a
			 * conversation's run starts or ends, so an open page can be sent the sidebar again.
			 */
			subscribeThreads(listener: () => void): () => void {
				// Whether each conversation was running at its last live change. `pi.live` changes with every partial of an
				// answer; only a run starting or ending changes the list.
				const running = new Map<ConversationId, boolean>();
				return onCommit((publication) => {
					let changed = false;
					for (const change of publication.changes) {
						if (change.type === "entry" && isMessageEntry(change.value)) {
							changed = true;
						}
						if (change.type !== "document" && change.type !== "document.copy") {
							continue;
						}
						if (CHROME_KINDS.has(change.record.kind)) {
							changed = true;
						} else if (
							change.type === "document" &&
							change.record.kind === LiveDoc.definition.kind &&
							change.conversationId !== undefined
						) {
							const busy = change.kind === "change" && goesOn(change.value as LiveState);
							if (running.get(change.conversationId) !== busy) {
								running.set(change.conversationId, busy);
								changed = true;
							}
						}
					}
					if (changed) {
						listener();
					}
				});
			},
			/**
			 * Call `listener` when something of conversation `id`'s own changes: its files, one the person deleted, which its
			 * transcript shows as gone; what it was allowed, which its panel and its composer list; the model picked for it.
			 */
			subscribeConversation: (id: ConversationId, listener: () => void) =>
				subscribeDocuments(
					[...FILES_KEPT_IN, ...SWITCHES_KEPT_IN, ...ALLOWANCES_KEPT_IN, ...MODEL_KEPT_IN],
					listener,
					id,
				),
			/** Call `listener` when the family's apps' list is stored. */
			subscribeApps: (listener: () => void) => subscribeDocuments(APPS_KEPT_IN, listener),
			/** Call `listener` when what the catalog's page shows is stored, and again once it is in use. */
			subscribeCatalog: (listener: () => void) =>
				subscribeInstalled([...CATALOG_KEPT_IN, ...ACCOUNT_KEPT_IN, ...MODES_KEPT_IN], listener),
			/** Call `listener` when what a composer offers changes: the catalog, who connected what, and what each chose. */
			subscribeConnectors: (listener: () => void) =>
				subscribeInstalled(
					[...CATALOG_KEPT_IN, ...ACCOUNT_KEPT_IN, ...CONNECTIONS_KEPT_IN, ...MODES_KEPT_IN],
					listener,
				),
			/** Call `listener` when a routine or its runs are stored. */
			subscribeRoutines: (listener: () => void) => subscribeDocuments(ROUTINES_KEPT_IN, listener),
			/** Call `listener` when a note, its history or a library is stored. */
			subscribeNotes: (listener: () => void) =>
				subscribeDocuments([...NOTES_KEPT_IN, ...VERSIONS_KEPT_IN, ...LIBRARIES_KEPT_IN], listener),
		},
	};
}
