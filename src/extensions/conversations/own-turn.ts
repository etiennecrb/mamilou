// Whether an input may be read in the run under way: only one of the person that run is for (`joins` in
// `message-kinds.ts`). Any other starts a run of its own, once that one is over.

import { type ConversationId, type InputEntry, LiveDoc, type Tx } from "@earendil-works/pi-durable";
import type { MessageKinds } from "./message-kinds.ts";
import { Thread, threadOwner } from "./threads.ts";

/** Inside a commit, before its first table write, which inputs may be read in conversation `id`'s run under way. */
export async function joinsTurn(
	tx: Tx,
	id: ConversationId,
	{ joins }: Pick<MessageKinds, "joins">,
): Promise<(entry: InputEntry | undefined) => boolean> {
	const first = (await tx.doc(LiveDoc, id)).run?.first;
	const owner = threadOwner(await tx.doc(Thread, id));
	const started = first === undefined ? undefined : await tx.entry(first);
	return (entry) => joins(entry, started, owner);
}
