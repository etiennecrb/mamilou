// What the family's apps need of the app they are in: whose a conversation is and what it holds, what the owner allows
// of the service's tools, and what a message a screen sends becomes. How the service is reached, and the accounts in
// it, are this extension's own.

import type { Context } from "@earendil-works/chord/context";
import type { Conversation, ConversationId, DocumentReader, Tx } from "@earendil-works/pi-durable";
import type { Language } from "../../shared/language.ts";
import type { ScreenMessageData } from "./apps-model.ts";

/** A conversation as the family's apps read it. */
export type AppsConversation = {
	/** Whose it is, by their address. */
	owner: string;
	/** Whether the family shares it: its calls reach the family's apps alone. */
	shared: boolean;
	/** Whether it is a scheduled run, with nobody watching. */
	scheduled: boolean;
};

/** What the app gives for the family's apps. People are known by their address. */
export type CliquetAppsNeeds = {
	/** What the model is told the service is called, never to say to the family. */
	serviceName: string;
	/** Conversation `id` as it is now. */
	conversationOf: (id: ConversationId) => Promise<AppsConversation>;
	/** The same as `read` has it, for the prompt. */
	conversationIn: (
		read: Pick<DocumentReader, "snapshot">,
		id: ConversationId,
		context: Context,
	) => Promise<AppsConversation>;
	/** Conversation `id` as it is now for `reader`, who must read it or it throws. */
	conversationFor: (id: ConversationId, reader: string) => Promise<AppsConversation>;
	/** The person whose turn conversation `id` answers now. */
	turnPersonOf: (id: ConversationId) => Promise<string>;
	/** Whether the owner keeps the model from tool `name`, by the name it calls it by. */
	isOff: (name: string) => boolean;
	/** Inside a commit, gives conversation `id`, `owner`'s, the extensions it should have now. */
	follow: (tx: Tx, id: ConversationId, owner: string) => Promise<void>;
	/** The tool call `call` of `conversation`, among its latest entries. */
	callIn: (conversation: Conversation, call: string) => Promise<{ name: string; arguments: unknown } | undefined>;
	/** The result of that call, once it has one. */
	resultIn: (conversation: Conversation, call: string) => Promise<{ isError: boolean; details: unknown } | undefined>;
	/** Whether an input with this request's id went to the conversation already. */
	wasSent: (id: ConversationId, requestId: string) => Promise<boolean>;
	/**
	 * Whether a limit keeps `person`'s input `requestId` from the model: the app then says why in the conversation, and
	 * nothing is sent.
	 */
	withheld: (conversation: Conversation, person: string, requestId: string) => Promise<boolean>;
	/**
	 * Sends the conversation a message a screen made for `person`, once for its request's id: `text` is what the model
	 * reads, as the app's and not the person's words, and `entry` what the transcript keeps (`SCREEN_MESSAGE`).
	 */
	sendFromScreen: (
		conversation: Conversation,
		person: string,
		language: Language,
		message: { requestId: string; text: string; entry: { kind: string; data: ScreenMessageData } },
	) => Promise<"sent">;
};
