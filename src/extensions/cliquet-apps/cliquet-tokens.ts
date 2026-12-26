// The tokens that act as the accounts of the deployment's own Cliquet (`cliquet-accounts.ts`). Each account has one of
// each scope it uses: `own`, for everywhere it may go, and `family`, limited to the family's group, which a person's
// calls in a shared conversation carry. Mamilou mints it through the embed API, and keeps its secret sealed with
// CONNECTOR_KEY (`seal.ts`) in `connectors.credentials`, by login then scope, sealed for that pair alone, and sends it
// nowhere but Cliquet's address: never to the model, a page or the log. It is minted again only when none is kept, or
// when Cliquet refuses the one kept with a 401, as after a dev restart, when the faux Cliquet forgot everything: the
// account and its place in the group are made again first. Without CONNECTOR_KEY, which only a dev instance runs
// without, the secret is kept in memory alone.
//
// A token is minted under a name of its own scope, since Cliquet replaces a person's token of the same name: two scopes
// of one login never revoke each other's.

import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { Sealer } from "../../shared/seal.ts";
import { SignInsDoc } from "../connectors/connector-model.ts";
import type { CliquetEmbed } from "./cliquet.ts";
import { type CliquetAccount, FAMILY_GROUP } from "./cliquet-login.ts";
import { CliquetPeople, isLeavingLogin, stillLeaving } from "./cliquet-people.ts";

/** What a token reaches: `own`, everywhere the account does; `family`, only the apps of the family's group. */
export type TokenScope = "own" | "family";

/** The name each scope's token has in Cliquet, which a new mint of that scope replaces. */
const TOKEN_NAMES: Record<TokenScope, string> = { own: "Mamilou", family: "Mamilou, family" };
const SCOPES: TokenScope[] = ["own", "family"];

/** The purpose a token's secret is sealed for: its login and scope, so it opens for no other. */
export function tokenPurpose(login: string, scope: TokenScope): string {
	return `cliquet-account:${login}:${scope}`;
}

/** What the tokens work with: where their secrets are kept and sealed, and what a mint needs done first. */
type TokensDeps = {
	harness: Harness;
	context: Context;
	embed: CliquetEmbed;
	sealer?: Sealer;
	/** Makes an account in Cliquet again, or finds it, with its rights as kept (`cliquet-people.ts`). */
	putAccount(account: CliquetAccount): Promise<void>;
	/** Puts a login in the family's group. */
	joinFamily(login: string): Promise<void>;
};

/** The tokens of the accounts in the deployment's Cliquet: the one kept of each scope, minted when there is none. */
export function cliquetTokens({ harness, context, embed, sealer, putAccount, joinFamily }: TokensDeps) {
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

	/**
	 * Make `account` in Cliquet, or find it, with its rights as kept (`putAccount`), put it in the family's group, mint a
	 * token of `scope` for it, and keep its secret. Rejects for a login that waits to be deleted, before anything is
	 * sent, and again rather than keep the token of one removed meanwhile.
	 */
	async function mint(account: CliquetAccount, scope: TokenScope): Promise<string> {
		const { login } = account;
		if (isLeavingLogin(await harness.snapshot(CliquetPeople, context), login)) {
			throw stillLeaving();
		}
		await putAccount(account);
		await joinFamily(login);
		const secret = await embed.mintToken(login, {
			name: TOKEN_NAMES[scope],
			...(scope === "family" ? { group: FAMILY_GROUP } : {}),
		});
		if (sealer !== undefined) {
			const sealed = sealer.seal(secret, tokenPurpose(login, scope));
			await harness.commit(async (tx) => {
				if (isLeavingLogin(await tx.doc(CliquetPeople), login)) {
					throw stillLeaving();
				}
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
		/** The mints under way for `login`. */
		underWay: (login: string): Promise<unknown>[] => SCOPES.flatMap((scope) => minting.get(keyOf(login, scope)) ?? []),
		/** Drop `login`'s secrets from memory. */
		forget(login: string): void {
			for (const scope of SCOPES) {
				known.delete(keyOf(login, scope));
			}
		},
	};
}
