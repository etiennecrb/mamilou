// The tools a person allowed for the rest of a conversation, on the card of a call that asked: their next calls there go
// without another card, unless something about the call asks by itself (`gate.ts`).

import type { Context } from "@earendil-works/chord/context";
import { type ConversationId, type DocumentReader, defineDoc, type HookApi, type Tx } from "@earendil-works/pi-durable";
import { plain } from "../../shared/stored.ts";

/** Who allowed a tool in a conversation, by their address, and when. */
export type Allowance = { by: string; at: number };

/** The tools allowed in a conversation, by the name the model calls them by. */
export const Allowances = defineDoc<{ tools: Record<string, Allowance> }>({
	kind: "approvals.allowances",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ tools: {} }),
	checkpointWhen: () => true,
});

/** The kinds of the documents that say which tools are allowed in a conversation. */
export const ALLOWANCES_KEPT_IN: readonly string[] = [Allowances.definition.kind];

/** The tools allowed for the rest of conversation `id`, by name, as `read` has them. */
export async function allowedTools(
	read: Pick<DocumentReader, "snapshot">,
	id: ConversationId,
	context: Context,
): Promise<string[]> {
	return Object.keys((await read.snapshot(Allowances, id, context))?.tools ?? {});
}

/** Whether tool `name` is allowed for the rest of the conversation whose call `api` is the hook of. */
export async function allowedHere(api: HookApi, name: string, context: Context): Promise<boolean> {
	return (await allowedTools(api, api.conversationId, context)).includes(name);
}

/** Inside `tx`, allow tool `tool` for the rest of conversation `id`, as `allowance` says. */
export async function allowTool(tx: Tx, id: ConversationId, tool: string, allowance: Allowance): Promise<void> {
	const doc = await tx.doc(Allowances, id);
	doc.tools = { ...plain(doc.tools), [tool]: allowance };
}

/** Inside `tx`, take back tool `tool`, allowed for the rest of conversation `id`: its next call asks again. */
export async function takeBack(tx: Tx, id: ConversationId, tool: string): Promise<void> {
	const doc = await tx.doc(Allowances, id);
	if (Object.hasOwn(doc.tools, tool)) {
		const { [tool]: _, ...others } = plain(doc.tools);
		doc.tools = others;
	}
}

/** Inside the commit that makes branch `id` of a conversation: it asks again for each tool allowed there. */
export async function forgetAllowances(tx: Tx, id: ConversationId): Promise<void> {
	(await tx.doc(Allowances, id)).tools = {};
}

/** Inside the commit that makes conversation `to` a version of `from`, allow there what is allowed in `from` now. */
export async function copyAllowances(tx: Tx, from: ConversationId, to: ConversationId): Promise<void> {
	(await tx.doc(Allowances, to)).tools = plain((await tx.doc(Allowances, from)).tools);
}
