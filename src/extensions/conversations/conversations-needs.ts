// What the conversations ask of the rest of the app, whoever brings it (`ConversationsNeeds`).

import type { MessageKinds } from "./message-kinds.ts";
import type { CallKinds } from "./steps.ts";

export type ConversationsNeeds = {
	/** What reads the messages of every kind the extensions put in a conversation. */
	messages: MessageKinds;
	/** Which calls show as a card, and which show their result in the answer. */
	calls: CallKinds;
};
