// What the tests of the notes share: who writes and from where, the notes after some edits, and a Harness to keep them.
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
	type ConversationId,
	createRegistry,
	type Extension,
	Harness,
	type Storage,
	type ToolExecutionApi,
} from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { buildModels } from "../src/agent/build-models.ts";
import { notesNeeds } from "../src/agent/notes-needs.ts";
import { FAUX_MODELS } from "../src/config.ts";
import { applyEdit, type NoteEdit } from "../src/extensions/notes/note-edit.ts";
import { initialNotes, type NotesData, type Source } from "../src/extensions/notes/note-model.ts";
import { notesExtension } from "../src/extensions/notes/note-tools.ts";

export const DAY_MS = 24 * 60 * 60 * 1000;

/** The owner, as every request is without Cloudflare Access, and what their private conversations see. */
export const OWNER = "me@localhost";
export const ME = { person: OWNER } as const;

/** A change made in `conversation`. */
export const chat = (conversation: number, at = 1_000): Source => ({ by: "chat", at, conversation });

/** A change made on a page. */
export const page = (at = 1_000): Source => ({ by: "page", at });

/** `edits` applied in turn, each by `by`, from no notes at all. */
export function notesAfter(edits: readonly NoteEdit[], by: Source = chat(3)): NotesData {
	let data = initialNotes();
	for (const edit of edits) {
		data = applyEdit(data, edit, by).data;
	}
	return data;
}

/** The edit that starts a note of films. */
export const films = { note: "Films to watch", create: true, summary: "Films we want to see together." };

/** The note `films` starts, once it is there. */
export const filmsOf = (data: NotesData) => data.notes.find((note) => note.title === "Films to watch");

/** The notes extension's tool named `name`. */
export function noteTool(name: string) {
	const tool = (notesExtension(notesNeeds).tools ?? []).find((candidate) => candidate.name === name);
	assert.ok(tool);
	return tool;
}

/** A Harness on `storage`, with the notes extension and `extensions`, closed after `run`. */
export async function opened(
	storage: Storage,
	extensions: readonly Extension[],
	run: (harness: Harness) => Promise<void>,
) {
	const registry = createRegistry();
	registry.install(notesExtension(notesNeeds));
	for (const extension of extensions) {
		registry.install(extension);
	}
	const harness = await Harness.open(storage, { models: buildModels(FAUX_MODELS).models, registry }, context);
	try {
		await run(harness);
	} finally {
		await harness.close(context);
	}
}

/** A Harness on memory, with the notes extension and `extensions`, closed after `run`. */
export async function withHarness(run: (harness: Harness) => Promise<void>, extensions: readonly Extension[] = []) {
	await opened(new MemoryStorage(), extensions, run);
}

/** Two conversations, made in one commit. */
export function twoConversations(harness: Harness): Promise<[ConversationId, ConversationId]> {
	return harness.commit(
		async (tx) => [
			(await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			(await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
		],
		context,
	);
}

/** What a note tool sees of the Harness, as conversation `conversationId` calls it at `now`, or on that clock. */
export function toolApi(harness: Harness, conversationId: number, now: number | (() => number)) {
	return {
		conversationId,
		now: typeof now === "number" ? () => now : now,
		snapshot: (token: never, ctx: never) => harness.snapshot(token, ctx),
		commit: (change: never, ctx: never) => harness.commit(change, ctx),
	} as unknown as ToolExecutionApi;
}
