// Which conversations are making an app: once the skill about it was loaded there, the builder's tools are offered
// there for good, while the family's apps are on.

import { type ConversationId, defineDoc, type Tx } from "@earendil-works/pi-durable";

/** Whether the builder's tools were given to a conversation. A fork has them as its source does now. */
const Builder = defineDoc<{ given: boolean }>({
	kind: "cliquet-apps.builder",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ given: false }),
	checkpointWhen: () => true,
});

/** Inside `tx`, whether conversation `id` was given the builder's tools. */
export async function builderGiven(tx: Tx, id: ConversationId): Promise<boolean> {
	return (await tx.doc(Builder, id)).given;
}

/** Inside `tx`, give conversation `id` the builder's tools. */
export async function giveBuilder(tx: Tx, id: ConversationId): Promise<void> {
	(await tx.doc(Builder, id)).given = true;
}

/** Inside the commit that makes conversation `to` a version of `from`: it has the builder's tools as `from` does. */
export async function copyBuilder(tx: Tx, from: ConversationId, to: ConversationId): Promise<void> {
	if (await builderGiven(tx, from)) {
		await giveBuilder(tx, to);
	}
}
