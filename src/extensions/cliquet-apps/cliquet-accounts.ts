// The accounts Mamilou keeps in the deployment's own Cliquet (`cliquet.ts`), and the tokens that act as them
// (`cliquet-tokens.ts`): one for each person, made at their first need, since behind Cloudflare Access there is no list
// of people (`cliquet-people.ts`), and the family's, `family`, which owns the apps made in shared conversations. The
// family's apps are those shared with the group `family-group`, whose first member is the family's account, so it is
// never empty; each person's account joins it as it is made, and leaves it only with the account, once the
// administrator removed them, whose shared apps are the family's account's from then on (`cliquet-leaving.ts`).

import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { Bearer } from "../../shared/mcp-auth.ts";
import type { Sealer } from "../../shared/seal.ts";
import { endpointAddress } from "./apps-service.ts";
import type { CliquetEmbed, CliquetGroup } from "./cliquet.ts";
import { cliquetLeaving } from "./cliquet-leaving.ts";
import { type CliquetAccount, FAMILY_ACCOUNT, FAMILY_GROUP } from "./cliquet-login.ts";
import { cliquetPeople } from "./cliquet-people.ts";
import { cliquetTokens, type TokenScope } from "./cliquet-tokens.ts";

/**
 * Whom a call of the family's apps acts as: a person, by the address they signed in with, with their token of `scope`;
 * or the family's account, with its token for everywhere.
 */
export type AppsCaller = { person: string; scope: TokenScope } | { family: true };

/** The family's account as a caller. */
export const FAMILY_CALLER: AppsCaller = { family: true };

/** A caller as a key, one for each token: the family's, or a scope then an address, which holds no space. */
export function callerKey(caller: AppsCaller): string {
	return "family" in caller ? "family" : `${caller.scope} ${caller.person}`;
}

/** The caller a key names (`callerKey`); it throws for one that names none, never taken for the family's account. */
export function callerOfKey(key: string): AppsCaller {
	const [scope, person] = key.split(" ");
	if (key === callerKey(FAMILY_CALLER)) {
		return FAMILY_CALLER;
	}
	if ((scope !== "own" && scope !== "family") || person === undefined) {
		throw new Error(`no caller of the family's apps has the key ${JSON.stringify(key)}`);
	}
	return { person, scope };
}

/**
 * How the family's apps service is reached as an account: its endpoint's address, and the bearer its requests carry.
 */
export type AppsConnection = Bearer & { url: string };

/**
 * What the accounts work with: the open Harness, the deployment's Cliquet, and the sealer when CONNECTOR_KEY is set.
 */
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
	const { putAccount, underWay, retellRights, ...people } = cliquetPeople({
		harness,
		context,
		embed,
		forgetTokens: (login) => tokens.forget(login),
	});
	const tokens = cliquetTokens({ harness, context, embed, sealer, putAccount, joinFamily });
	const { secret, refused } = tokens;
	const { deleteLeft } = cliquetLeaving({
		harness,
		context,
		embed,
		underWay: (login, address) => [...underWay(address), ...tokens.underWay(login)],
		forgetTokens: tokens.forget,
	});
	/** The family's group being made, which a second asker shares. */
	let grouping: Promise<void> | undefined;

	/**
	 * The family's group, made when Cliquet has none, with the family's account as its first member. Never sent whole
	 * once it is there: a list of members replaces them all, and would take out whoever joined meanwhile.
	 */
	function familyGroup(): Promise<void> {
		grouping ??= (async () => {
			if ((await embed.getGroup(FAMILY_GROUP)) === undefined) {
				await embed.putPerson(FAMILY_ACCOUNT.login, { email: FAMILY_ACCOUNT.email, rights: FAMILY_ACCOUNT.rights });
				await embed.putGroup(FAMILY_GROUP, [FAMILY_ACCOUNT.login]);
			}
		})().finally(() => {
			grouping = undefined;
		});
		return grouping;
	}

	/** `login` in the family's group, which is made first when Cliquet has none. */
	async function joinFamily(login: string): Promise<void> {
		await familyGroup();
		await embed.putMember(FAMILY_GROUP, login);
	}

	/** The account `caller` acts as, and the scope of its token. */
	async function accountAs(caller: AppsCaller): Promise<[CliquetAccount, TokenScope]> {
		return "family" in caller ? [FAMILY_ACCOUNT, "own"] : [await people.accountOf(caller.person), caller.scope];
	}

	/**
	 * The secret of `caller`'s token, or that of the account they get instead when Cliquet says, at its mint, that theirs
	 * was deleted there.
	 */
	async function secretOf(caller: AppsCaller): Promise<string> {
		const [account, scope] = await accountAs(caller);
		try {
			return await secret(account, scope);
		} catch (error) {
			// Still an account of theirs, or the family's: the mint failed for another reason, such as Cliquet being down.
			if ("family" in caller || Object.hasOwn(await people.logins(), account.login)) {
				throw error;
			}
			return secret(...(await accountAs(caller)));
		}
	}

	return {
		...people,
		secret,
		refused,
		deleteLeft,
		/**
		 * What Cliquet may not have taken yet, sent again, as at start-up and each night: the account of each person
		 * removed is deleted (`deleteLeft`), then the rights of each person whose account it may not have them for are
		 * told, one after the other. Never throws: what it cannot send stays marked, for the next reach.
		 */
		async retell(): Promise<void> {
			await deleteLeft();
			await retellRights();
		},
		/**
		 * How the family's apps service is reached as `caller`, the family's account when none is given: the address of
		 * its person's endpoint, and the bearer its requests carry, whose account is made at its first request.
		 */
		connection(caller: AppsCaller = FAMILY_CALLER): AppsConnection {
			return {
				url: endpointAddress(deps.url),
				token: () => secretOf(caller),
				refused: async (token) => refused(...(await accountAs(caller)), token),
			};
		},
		/**
		 * Share app `name` of `owner`, a login, with the family's group, as `role`, left out when the app has one role or
		 * none: the owner is put in the group first, as Cliquet asks.
		 */
		async shareWithFamily(owner: string, name: string, role?: string): Promise<void> {
			await joinFamily(owner);
			await embed.shareWithGroup(FAMILY_GROUP, owner, name, role);
		},
		/** The apps shared with the family's group, each under a role: none while Cliquet has no such group. */
		async familyShares(): Promise<CliquetGroup["apps"]> {
			return (await embed.getGroup(FAMILY_GROUP))?.apps ?? [];
		},
		/** Take app `name` of `owner`, a login, back from the family's group, under every role. */
		async unshareFromFamily(owner: string, name: string): Promise<void> {
			await embed.unshareFromGroup(FAMILY_GROUP, owner, name);
		},
	};
}

export type CliquetAccounts = ReturnType<typeof cliquetAccounts>;
