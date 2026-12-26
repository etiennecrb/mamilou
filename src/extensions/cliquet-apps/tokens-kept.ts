// Where the tokens of the accounts in the deployment's own Cliquet are kept (`cliquet-tokens.ts`), sealed.

import { defineDoc, type Tx } from "@earendil-works/pi-durable";
import type { Sealed } from "../../shared/seal.ts";

/**
 * Each account's tokens, by its login then by what the token reaches, each sealed for that pair alone
 * (`tokenPurpose`). Stored whole at every change, so no older revision keeps a token.
 */
export const CliquetTokens = defineDoc<{ logins: Record<string, Record<string, Sealed>> }>({
	kind: "cliquet-apps.tokens",
	version: 1,
	scope: "session",
	initial: () => ({ logins: {} }),
	checkpointWhen: () => true,
});

/** Inside `tx`, forget the tokens kept for `login`, whose account in the deployment's Cliquet is deleted or will be. */
export async function forgetCliquetTokens(tx: Tx, login: string): Promise<void> {
	delete (await tx.doc(CliquetTokens)).logins[login];
}
