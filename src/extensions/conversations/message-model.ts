// What a message from a person is in the transcript: the entry the app places for it, what that entry keeps, and which
// other entries stand for the person's message. The interface reads this module, so it reaches no configuration.

import type { EntryRecord } from "@earendil-works/pi-durable";
import { CALENDAR_ANSWER } from "../calendar/calendar-model.ts";
import { SCREEN_MESSAGE } from "../cliquet-apps/apps-model.ts";
import { ANSWER, APPROVAL, GRANT } from "../questions/ask.ts";
import { ROUTINE_DECISION, ROUTINE_MESSAGE } from "../routines/routines.ts";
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

/**
 * Whether an entry is a message from the person, with files or without, or their answer to a question card, to a
 * request to read the library's files, to a proposed change to the calendar, to a proposed routine or to a call held
 * for approval; or a routine's message, or a screen's, which stand for the person's.
 */
export function isMessageEntry(entry: Pick<EntryRecord, "kind">): boolean {
	return (
		entry.kind === "pi.user" ||
		entry.kind === MESSAGE ||
		entry.kind === ANSWER ||
		entry.kind === GRANT ||
		entry.kind === APPROVAL ||
		entry.kind === CALENDAR_ANSWER ||
		entry.kind === ROUTINE_MESSAGE ||
		entry.kind === ROUTINE_DECISION ||
		entry.kind === SCREEN_MESSAGE
	);
}
