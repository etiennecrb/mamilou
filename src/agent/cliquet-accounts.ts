// The accounts Mamilou keeps in the deployment's own Cliquet (`cliquet.ts`), and the tokens that act as them. For now
// there is one, `family`, which every call of the family's apps acts as (`family-apps` in `connector-host.ts`).
//
// Mamilou makes an account at its first need, through the embed API, and mints a token for it there. The token's secret
// is kept sealed with CONNECTOR_KEY (`seal.ts`) in `app.sign-ins`, by login then scope, sealed for that pair alone, and
// goes nowhere but Cliquet's address: never to the model, a page or the log. It is minted again only when none is kept,
// or when Cliquet refuses the one kept with a 401, as after a dev restart, when the faux Cliquet forgot it. Without
// CONNECTOR_KEY, which only a dev instance runs without, the secret is kept in memory alone.
//
// A token is minted under a name of its own scope, since Cliquet replaces a person's token of the same name: two scopes
// of one login never revoke each other's.

import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { endpointAddress } from "./apps-service.ts";
import type { CliquetEmbed } from "./cliquet.ts";
import { SignInsDoc } from "./connectors.ts";
import type { Bearer } from "./mcp.ts";
import type { Sealer } from "./seal.ts";

/** An account in Cliquet, as Mamilou makes it: its login, its address and its rights. */
export type CliquetAccount = { login: string; email: string; rights: string[] };

/** What a token reaches: `own`, everywhere the account does. */
export type TokenScope = "own";

/** The name each scope's token has in Cliquet, which a new mint of that scope replaces. */
const TOKEN_NAMES: Record<TokenScope, string> = { own: "Mamilou" };

/**
 * The family's account, which owns the family's apps and which every call of them acts as for now. Its address is on
 * a reserved domain, so no person can have it.
 */
export const FAMILY_ACCOUNT: CliquetAccount = { login: "family", email: "family@mamilou.invalid", rights: ["build"] };

/** The purpose a token's secret is sealed for: its login and scope, so it opens for no other. */
export function tokenPurpose(login: string, scope: TokenScope): string {
	return `cliquet-account:${login}:${scope}`;
}

/** How the family's apps service is reached as an account: its endpoint's address, and the bearer its requests carry. */
export type AppsConnection = Bearer & { url: string };

/** What the accounts work with: the open Harness, the deployment's Cliquet, and the sealer when CONNECTOR_KEY is set. */
type AccountsDeps = {
	harness: Harness;
	context: Context;
	/** The address of the deployment's Cliquet. */
	url: string;
	embed: CliquetEmbed;
	sealer?: Sealer;
};

/** The accounts in the deployment's Cliquet and their tokens. */
export function cliquetAccounts(deps: AccountsDeps) {
	const { harness, context, embed, sealer } = deps;
	/** The secrets kept in memory, by `login scope`: the ones opened, and without a sealer the only copy. */
	const known = new Map<string, string>();
	/** The mints under way, by `login scope`, which a second asker shares: a second mint would revoke the first. */
	const minting = new Map<string, Promise<string>>();
	const keyOf = (login: string, scope: TokenScope) => `${login} ${scope}`;

	/** The secret kept for `login`'s token of `scope`, opened; `undefined` when none is kept or it does not open. */
	async function kept(login: string, scope: TokenScope): Promise<string | undefined> {
		const inMemory = known.get(keyOf(login, scope));
		if (inMemory !== undefined || sealer === undefined) {
			return inMemory;
		}
		const sealed = (await harness.snapshot(SignInsDoc, context))?.cliquet?.[login]?.[scope];
		const opened = sealed === undefined ? undefined : sealer.open(sealed, tokenPurpose(login, scope));
		if (sealed !== undefined && opened === undefined) {
			console.error(`the Cliquet token kept for ${login} does not open with CONNECTOR_KEY; a new one is minted`);
		}
		if (opened !== undefined) {
			known.set(keyOf(login, scope), opened);
		}
		return opened;
	}

	/** Make `account` in Cliquet, or find it, mint a token of `scope` for it, and keep its secret. */
	async function mint(account: CliquetAccount, scope: TokenScope): Promise<string> {
		const { login } = account;
		await embed.putPerson(login, { email: account.email, rights: account.rights });
		const { secret } = await embed.mintToken(login, { name: TOKEN_NAMES[scope] });
		if (sealer !== undefined) {
			const sealed = sealer.seal(secret, tokenPurpose(login, scope));
			await harness.commit(async (tx) => {
				const doc = await tx.doc(SignInsDoc);
				doc.cliquet = { ...doc.cliquet, [login]: { ...doc.cliquet?.[login], [scope]: sealed } };
			}, context);
		}
		known.set(keyOf(login, scope), secret);
		return secret;
	}

	/** A mint of `account`'s token of `scope`, or the one under way. */
	function minted(account: CliquetAccount, scope: TokenScope): Promise<string> {
		const key = keyOf(account.login, scope);
		let pending = minting.get(key);
		if (pending === undefined) {
			pending = mint(account, scope).finally(() => minting.delete(key));
			minting.set(key, pending);
		}
		return pending;
	}

	/** The secret of `account`'s token of `scope`: the one kept, else one minted now, once for everyone who asks. */
	async function secret(account: CliquetAccount, scope: TokenScope): Promise<string> {
		const under = minting.get(keyOf(account.login, scope));
		if (under !== undefined) {
			return under;
		}
		// A mint may start while the kept one is read: then it is the one to use.
		const found = await kept(account.login, scope);
		return minting.get(keyOf(account.login, scope)) ?? found ?? minted(account, scope);
	}

	/**
	 * Cliquet refused `refusedSecret`, `account`'s token of `scope`: a new one is minted, unless one was minted since
	 * the refused one was sent. Settles once the new one is kept; a mint that fails is the next asker's to try again.
	 */
	async function refused(account: CliquetAccount, scope: TokenScope, refusedSecret: string | undefined): Promise<void> {
		const key = keyOf(account.login, scope);
		if (minting.has(key) || (await kept(account.login, scope)) !== refusedSecret || minting.has(key)) {
			await minting.get(key)?.catch(() => undefined);
			return;
		}
		known.delete(key);
		await minted(account, scope).catch((error) => {
			console.error(`minting a Cliquet token for ${account.login} failed`, error);
		});
	}

	return {
		secret,
		refused,
		/**
		 * How the family's apps service is reached for `caller`: the address of its person's endpoint, and the bearer its
		 * requests carry. For now every caller acts as the family's account, with its token for everywhere.
		 */
		connection(_caller?: string): AppsConnection {
			return {
				url: endpointAddress(deps.url),
				token: () => secret(FAMILY_ACCOUNT, "own"),
				refused: (token) => refused(FAMILY_ACCOUNT, "own", token),
			};
		},
	};
}

export type CliquetAccounts = ReturnType<typeof cliquetAccounts>;
