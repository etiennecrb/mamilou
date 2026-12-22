// The apps the family has: those shared with the group `family-group` of the family's apps service
// (`cliquet-accounts.ts`). Every app the family's account owns is shared with it as soon as Mamilou reads it, under
// each of its roles; a person's own, under one role, once they ask on the Apps page, or from its first publish when
// they share what the assistant makes for them (`apps-calls.ts`).

import { type AppRow, FAMILY_LOGIN, namePart, objectOf, ownerPart } from "./apps-model.ts";
import { AppsError, type AppsReach, checkedApp, inFamily, type ReachedApp, reachedOf } from "./apps-reach.ts";
import { APP_DESCRIBE_TOOL, APPS_LIST_TOOL } from "./apps-service.ts";
import type { AppsCaller, CliquetAccounts } from "./cliquet-accounts.ts";

/**
 * The role a person's own app is shared with the family's group as when it has several: the one Cliquet's apps give
 * everyone. The family's account's apps are shared under every role (`keepShared`).
 */
const MEMBER_ROLE = "member";

type AppsSharingDeps = {
	reach: AppsReach;
	/** The accounts in the deployment's Cliquet, which share an app with the family's group; none without one. */
	accounts: Pick<CliquetAccounts, "loginOf" | "shareWithFamily" | "familyShares"> | undefined;
};

export function appsSharing({ reach, accounts }: AppsSharingDeps) {
	const { direct, endpointNow } = reach;

	/**
	 * The role a person's own app `row` is shared with the family's group as, read as its owner `caller`: none when it
	 * has one role or none; `member` when it declares it, the role Cliquet's apps give everyone; else the one with the
	 * fewest functions and views, as `describe_app` gives them, the least it can give, the last declared of those that
	 * tie, since an app names its most powerful role first. `null` when it cannot be told now.
	 */
	async function groupRole(row: AppRow, caller: AppsCaller): Promise<string | undefined | null> {
		if (row.roles.length <= 1) {
			return undefined;
		}
		if (row.roles.includes(MEMBER_ROLE)) {
			return MEMBER_ROLE;
		}
		try {
			const sizes = await Promise.all(
				row.roles.map(async (role) => {
					const described = await direct(endpointNow(), APP_DESCRIBE_TOOL, { app: row.app, role }, caller);
					const data = objectOf(described.structuredContent);
					if (described.isError === true || data === undefined) {
						throw new Error(`describe_app answered no description of ${row.app} as ${role}`);
					}
					return JSON.stringify([data.functions, data.views]).length;
				}),
			);
			return row.roles[sizes.lastIndexOf(Math.min(...sizes))] ?? null;
		} catch (error) {
			console.error(`reading the roles of ${row.app} failed; it is shared with the family later`, error);
			return null;
		}
	}

	/**
	 * Share app `row` of `owner`, a login, with the family's group, read as `caller`, its owner: false when its role
	 * cannot be told now.
	 */
	async function shareRow(row: AppRow, owner: string, caller: AppsCaller): Promise<boolean> {
		const role = await groupRole(row, caller);
		if (role === null || accounts === undefined) {
			return false;
		}
		await accounts.shareWithFamily(owner, namePart(row.app), role);
		return true;
	}

	/**
	 * Every published app of the family's account shared with the family's group under each role it declares, from its
	 * answer of `list_apps`, so that whoever uses it in the family holds every role, as the family's account does: the
	 * app made in a shared conversation, and the one moved from before, as soon as Mamilou reads the list. An app of one
	 * role or none is shared once, naming none; the group is read only when an app has several, for the roles it has
	 * already. Never throws: what fails is tried again at the next read.
	 */
	async function keepShared(reached: ReachedApp[]): Promise<void> {
		if (accounts === undefined) {
			return;
		}
		const owned = reached.filter((row) => row.own === true && row.owner === FAMILY_LOGIN);
		let shares: { app: string; role: string | null }[] | undefined = [];
		if (owned.some((row) => row.roles.length > 1)) {
			try {
				shares = await accounts.familyShares();
			} catch (error) {
				console.error(
					"reading the family's group failed; its apps of several roles are shared at the next read",
					error,
				);
				shares = undefined;
			}
		}
		/** The roles app `row` is not shared with the family under yet: `undefined` for its one share naming none. */
		const missingOf = (row: ReachedApp): (string | undefined)[] => {
			if (row.roles.length <= 1) {
				return inFamily(row) ? [] : [undefined];
			}
			const held = shares;
			return held === undefined
				? []
				: row.roles.filter((role) => !held.some((share) => share.app === row.app && share.role === role));
		};
		for (const row of owned) {
			for (const role of missingOf(row)) {
				try {
					await accounts.shareWithFamily(FAMILY_LOGIN, namePart(row.app), role);
				} catch (error) {
					console.error(`sharing ${row.app} with the family failed; it is tried again at the next read`, error);
				}
			}
		}
	}

	/** Person `person`'s own app `app`, with their login, as they reach it now; AppsError for one that is not theirs. */
	async function ownApp(person: string, app: string): Promise<{ row: ReachedApp; login: string }> {
		checkedApp(app);
		const login = await loginOf(person);
		const caller: AppsCaller = { person, scope: "own" };
		const listed = reachedOf(await direct(endpointNow(), APPS_LIST_TOOL, {}, caller));
		const row = listed?.apps.find((one) => one.app === app && one.own === true && one.owner === login);
		if (row === undefined || ownerPart(app) !== login) {
			throw new AppsError("notOwn");
		}
		return { row, login };
	}

	/** Person `person`'s login; AppsError when Cliquet cannot make their account now. */
	async function loginOf(person: string): Promise<string> {
		if (accounts === undefined) {
			throw new AppsError("unreachable");
		}
		try {
			return await accounts.loginOf(person);
		} catch (error) {
			console.error("making a person's account in Cliquet failed", error);
			throw new AppsError("unreachable");
		}
	}

	return { groupRole, shareRow, keepShared, ownApp, loginOf };
}

export type AppsSharing = ReturnType<typeof appsSharing>;
