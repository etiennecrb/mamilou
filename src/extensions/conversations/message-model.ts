// What a message from a person is in the transcript: the entry the app places for it, what that entry keeps, and which
// other entries stand for the person's message. The interface reads this module, so it reaches no configuration.

import type { EntryRecord } from "@earendil-works/pi-durable";
import { SCREEN_MESSAGE } from "../cliquet-apps/apps-model.ts";
import type { StoredFile } from "./files.ts";

/**
 * A message from a person, placed as this entry instead of `pi.user`, so the transcript shows its files under its text
 * and who wrote it. The model still gets a user message: the text, and a line per file.
 */
export const MESSAGE = "conversations.message";
/**
 * A message from a person: its text, its files, who wrote it (`by`, an address), the notes changed meanwhile that it
 * told the model of (`since`), and the entry of MODELS it went out on when that changed (`model`). One without `by`,
 * from before there were people, or a plain `pi.user` entry, is the conversation's owner's.
 */
export type MessageData = {
	text: string;
	files: StoredFile[];
	by?: string;
	since?: NoteChangeShown[];
	model?: ModelSwitch;
};

/**
 * The entry of MODELS a message went out on, when the one before it went out on another (`model-choice.ts`): the
 * transcript says so above it, and the model never reads it. The entry, by name, and who picked it, unless MODELS
 * changed under the conversation.
 */
export type ModelSwitch = { entry: string; by?: string };

/**
 * A note that changed elsewhere since the conversation last read it, as the message that told the model of it shows
 * above it (`shownChange` in `messaging.ts`): the boxes ticked and unticked, and the other lines added or removed, -1
 * when only the change is known.
 */
export type NoteChangeShown = { id: number; title: string; ticked: number; unticked: number; lines: number };

/** When a limit kept entry `entry` from the model (`withheldEntry`, `withholding.ts`); `undefined` for any other. */
export function withheldAt(entry: Pick<EntryRecord, "data">): number | undefined {
	const at = (entry.data as { withheld?: unknown } | undefined)?.withheld;
	return typeof at === "number" ? at : undefined;
}

/**
 * Whether an entry is a message from the person, or one that stands for theirs: what they typed, their answer to a card
 * from before the cards waited in their turn, a routine's message, a screen's. Whatever its kind, it is what the model
 * reads as the person's, or would have but for a limit; Pi Durable's own entries aside, but for its plain message.
 */
export function isMessageEntry(entry: Pick<EntryRecord, "kind" | "data" | "model">): boolean {
	return (
		entry.kind === "pi.user" ||
		(!entry.kind.startsWith("pi.") &&
			(entry.model?.some((message) => message.role === "user") === true || withheldAt(entry) !== undefined))
	);
}

/** Whether an entry is a person's answer to a card as a message of its own, from before the cards waited in their turn. */
export function decidesCard(entry: Pick<EntryRecord, "kind" | "data" | "model">): boolean {
	const { call } = (entry.data ?? {}) as { call?: unknown };
	return isMessageEntry(entry) && entry.kind !== SCREEN_MESSAGE && typeof call === "string";
}

/** How a person answered the card of call `call`, while its turn waited: the line of the transcript says it. */
export type CardAnswer = { call: string; by: string; answer?: string; at?: number };

/**
 * The answer an entry says was given to a card that waited in its turn, which goes on under it: what the page draws as
 * the person's, and the model never reads.
 */
export function cardAnswerOf(entry: Pick<EntryRecord, "kind" | "data" | "model">): CardAnswer | undefined {
	const data = (entry.data ?? {}) as Partial<CardAnswer>;
	return typeof data.call === "string" && typeof data.by === "string" && !isMessageEntry(entry)
		? (data as CardAnswer)
		: undefined;
}

/** Whether a turn of the page starts under an entry: a person's message, or their answer to a card. */
export function startsTurn(entry: Pick<EntryRecord, "kind" | "data" | "model">): boolean {
	return isMessageEntry(entry) || cardAnswerOf(entry) !== undefined;
}

/** When a person wrote entry `entry`, a message or an answer to a card; `undefined` for any other, or one that is not dated. */
export function writtenAt(entry: Pick<EntryRecord, "kind" | "data" | "model">): number | undefined {
	return isMessageEntry(entry)
		? (entry.model?.find((message) => message.role === "user")?.timestamp ?? withheldAt(entry))
		: cardAnswerOf(entry)?.at;
}
