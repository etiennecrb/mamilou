// What a conversation's panel shows beside its transcript, put together from what each extension keeps of it.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import { Allowances } from "../extensions/approvals/allowances.ts";
import type { Conversations } from "../extensions/conversations/conversations.ts";
import { Files, removedKey } from "../extensions/conversations/files.ts";
import type { LibraryContext, librarian } from "../extensions/library/librarian.ts";
import type { LibraryNeeds } from "../extensions/library/library-needs.ts";

const context = BACKGROUND_CONTEXT;

/**
 * What a conversation's panel shows beside its transcript: its project, with a sandbox its libraries, the files the
 * person deleted, by `removedKey`, which the transcript shows as deleted too, and the tools allowed there.
 */
export type PanelContext = {
	project?: { note: number; title: string };
	library?: LibraryContext;
	removed: readonly string[];
	/** The tools on Ask a person allowed for the rest of the conversation, by name (`allowances.ts`), to take back. */
	allowed?: readonly string[];
};

type PanelDeps = {
	harness: Harness;
	/** Conversation `id`'s thread, for everyone who reads it; NotYours for anyone else. */
	readThread: Conversations["readThread"];
	librariesOf: LibraryNeeds["librariesOf"];
	shownIn: ReturnType<typeof librarian>["shownIn"];
};

/** What the panel of conversation `id` shows `person`; NotYours unless they read it. */
export const panels =
	({ harness, readThread, librariesOf, shownIn }: PanelDeps) =>
	async (id: ConversationId, person: string): Promise<PanelContext> => {
		await readThread(id, person);
		const { project } = await librariesOf(harness, id, context);
		const library = await shownIn(id);
		const removed = ((await harness.snapshot(Files, id, context))?.removed ?? []).map(removedKey);
		const allowed = Object.keys((await harness.snapshot(Allowances, id, context))?.tools ?? {});
		return { project, ...(library === undefined ? {} : { library }), removed, allowed };
	};
