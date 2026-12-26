// What the app gives the family's apps (`CliquetAppsNeeds`): the conversations they are in, and what a screen's message
// becomes there.

import type { Harness } from "@earendil-works/pi-durable";
import type { AppsConversation, CliquetAppsNeeds } from "../extensions/cliquet-apps/cliquet-apps-needs.ts";
import type { Conversations } from "../extensions/conversations/conversations.ts";
import type { Messenger } from "../extensions/conversations/messaging.ts";
import { type ThreadState, threadOwner, threadState } from "../extensions/conversations/threads.ts";
import { sentBefore, toolCallIn, toolResultIn } from "../extensions/conversations/transcript.ts";
import { APPS_SERVICE } from "../i18n.ts";

/** How many entries back a screen's call is looked for. */
const CALL_ENTRIES = 2_000;

/** A conversation as the family's apps read it. */
export function appsConversation(thread: ThreadState): AppsConversation {
	return { owner: threadOwner(thread), shared: thread.shared === true, scheduled: thread.routine !== undefined };
}

type CliquetAppsNeedsDeps = Pick<CliquetAppsNeeds, "isOff" | "follow"> & {
	harness: Harness;
	conversations: Pick<Conversations, "threadOf" | "readThread" | "turnPersonOf">;
	/** The conversations' messages, open after the family's apps: nothing here is asked for before. */
	later: { messenger(): Pick<Messenger, "sendDecision" | "withheld"> };
};

export function cliquetAppsNeeds({
	harness,
	conversations,
	isOff,
	follow,
	later,
}: CliquetAppsNeedsDeps): CliquetAppsNeeds {
	return {
		serviceName: APPS_SERVICE,
		conversationOf: async (id) => appsConversation(await conversations.threadOf(id)),
		conversationIn: async (read, id, context) => appsConversation(await threadState(read, id, context)),
		conversationFor: async (id, reader) => appsConversation(await conversations.readThread(id, reader)),
		turnPersonOf: conversations.turnPersonOf,
		isOff,
		follow,
		callIn: (conversation, call) => toolCallIn(conversation, call, CALL_ENTRIES),
		resultIn: async (conversation, call) => {
			const result = await toolResultIn(conversation, call, CALL_ENTRIES);
			return result === undefined ? undefined : { isError: result.isError, details: result.details };
		},
		wasSent: (id, requestId) => sentBefore(harness, id, requestId),
		withheld: (conversation, person, requestId) => later.messenger().withheld(conversation, person, requestId),
		sendFromScreen: (conversation, person, language, message) =>
			later.messenger().sendDecision(conversation, person, language, { ...message, fromApp: true }),
	};
}
