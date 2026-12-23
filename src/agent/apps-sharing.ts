// The apps the family has: those shared with the group `family-group` of the family's apps service
// (`cliquet-accounts.ts`). Every app the family's account owns is shared with it as soon as Mamilou reads it, under
// each of its roles; a person's own, under one role, once they ask on the Apps page, or as soon as it is read after its
// first publish (`apps-calls.ts`) when they share what the assistant makes for them, and again when a new version of
// one the family saw whole declares its first roles. One a person removed had shared is the family's account's since
// (`cliquet-leaving.ts`), and the family keeps the role it had in it, never the others it declared then.

import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { type AppRow, AppsDoc, FAMILY_LOGIN, type MovedApp, namePart, objectOf, ownerPart } from "./apps-model.ts";
import {
	AppsError,
	type AppsReach,
	checkedApp,
	declaredRoles,
	type ReachedApp,
	reachedOf,
	sameApp,
} from "./apps-reach.ts";
import { APP_DESCRIBE_TOOL, APPS_LIST_TOOL } from "./apps-service.ts";
import { type AppsCaller, type CliquetAccounts, FAMILY_CALLER } from "./cliquet-accounts.ts";

/**
 * The role a person's own app is shared with the family's group as when it has several: the one Cliquet's apps give
 * everyone. The family's account's apps are shared under every role (`keepShared`).
 */
const MEMBER_ROLE = "member";

/** The roles the family's group has each app under, by the app's id: `null` for a share naming none. */
export type SharedApps = ReadonlyMap<string, readonly (string | null)[]>;

type AppsSharingDeps = {
	harness: Harness;
	context: Context;
	reach: AppsReach;
	/** The accounts in the deployment's Cliquet, which share an app with the family's group; none without one. */
	accounts: Pick<CliquetAccounts, "loginOf" | "sharesMade" | "shareWithFamily" | "familyShares"> | undefined;
};

/**
 * The roles an app that declares `roles` is still to be shared with the family under, `held` being those it is shared
 * under already: `null` for the share naming none, the only one that opens an app of no role.
 */
function missingRoles(roles: readonly string[], held: readonly (string | null)[]): (string | null)[] {
	const declared = roles.length === 0 ? [null] : roles;
	return declared.filter((role) => !held.includes(role));
}

export function appsSharing({ harness, context, reach, accounts }: AppsSharingDeps) {
	/**
	 * The apps the family's group has, by id, with the roles it has each under, as the group says: `list_apps` says it of
	 * no app of the caller's own, which comes to them through no group.
	 */
	async function sharedApps(): Promise<SharedApps> {
		const shared = new Map<string, (string | null)[]>();
		for (const { app, role } of (await accounts?.familyShares()) ?? []) {
			shared.set(app, [...(shared.get(app) ?? []), role]);
		}
		return shared;
	}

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
					const described = await reach.call(APP_DESCRIBE_TOOL, { app: row.app, role }, caller);
					const data = objectOf(described.structuredContent);
					if (described.isError === true || data === undefined) {
						throw new Error(`describe_app answered no description of ${row.app} as ${role}`);
					}
					return JSON.stringify([data.functions, data.views]).length;
				}),
			);
			return row.roles[sizes.lastIndexOf(Math.min(...sizes))] ?? null;
		} catch (error) {
			console.error(`reading the roles of ${row.app} failed; they are read again when next needed`, error);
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
	 * Every published app of the family's account shared with the family's group under each role it declares now, from
	 * its answer of `list_apps`, so that whoever uses it in the family holds every role, as the family's account does:
	 * the app made in a shared conversation, the one moved from before, and the one whose new version declares other
	 * roles, as soon as Mamilou reads the list. The group says what it has already. But of an app a person removed had
	 * shared, the roles the family did not have then are never shared (`setAside`). An app whose roles are not told waits
	 * for the next read. Never throws: what fails is tried again then.
	 */
	async function keepShared(reached: ReachedApp[]): Promise<void> {
		const owned = reached.filter((row) => row.own === true && row.owner === FAMILY_LOGIN);
		if (accounts === undefined || owned.length === 0) {
			return;
		}
		let shared: SharedApps;
		let moved: [string, MovedApp][];
		try {
			shared = await sharedApps();
			// While the person's own is still listed, it has not moved, and the family's of that name is another app.
			moved = Object.entries((await harness.snapshot(AppsDoc, context))?.moved ?? {}).filter(
				([id]) => !reached.some((row) => row.app === id),
			);
		} catch (error) {
			console.error("reading the family's group failed; what it lacks is shared at the next read", error);
			return;
		}
		for (const row of owned) {
			const roles = declaredRoles(row);
			if (roles === undefined) {
				continue;
			}
			const held = shared.get(row.app) ?? [];
			const missing = missingRoles(roles, held);
			const from = moved.find(([, { to }]) => to === row.app);
			const aside = from === undefined ? [] : await setAside(row, held, missing, ...from);
			for (const role of missing.filter((one) => !aside.includes(one))) {
				try {
					await accounts.shareWithFamily(FAMILY_LOGIN, namePart(row.app), role ?? undefined);
				} catch (error) {
					console.error(`sharing ${row.app} with the family failed; it is tried again at the next read`, error);
				}
			}
		}
	}

	/**
	 * Of the roles `missing` that the family does not have in app `row`, those never to share with it. The app was a
	 * person's who was removed, under the id `from` before it moved (`moved`), and who had shared it under one role: the
	 * first time it is read as the family's account's, every role missing is set aside, and kept so, but for the one the
	 * family gets back when it `held` none of those the app declares, if any (`roleBack`). All of them until that is
	 * known and kept, and while the group has no share of the app at all. Never throws.
	 */
	async function setAside(
		row: ReachedApp,
		held: readonly (string | null)[],
		missing: (string | null)[],
		from: string,
		moved: MovedApp,
	): Promise<(string | null)[]> {
		if (moved.aside === undefined && held.length === 0) {
			console.error("the family's group has no share of an app that moved to its account: none is made");
			return missing;
		}
		let aside = moved.aside ?? missing;
		if (missing.every((role) => aside.includes(role))) {
			const role = await roleBack(row, held, FAMILY_CALLER);
			if (role === null) {
				return missing;
			}
			aside = aside.filter((one) => one !== role);
		}
		if (JSON.stringify(aside) !== JSON.stringify(moved.aside)) {
			try {
				await harness.commit(async (tx) => {
					const now = (await tx.doc(AppsDoc)).moved?.[from];
					if (now?.to === row.app) {
						now.aside = aside;
					}
				}, context);
			} catch (error) {
				console.error("keeping which roles the family has not in an app failed; none is shared until it is", error);
				return missing;
			}
		}
		return aside;
	}

	/**
	 * The role the family gets back in app `row`, read as its owner `caller`, when it has it under `held` and the app
	 * declares none of those now, so nobody else can open it: the one it would be shared under now, only when the family
	 * has it under no role alone, so saw all of it. Else none, and the app stays closed: a role that is gone can't be
	 * compared with those declared now, and any of these may show what only the owner saw. `null` when it cannot be told
	 * now.
	 */
	async function roleBack(
		row: AppRow,
		held: readonly (string | null)[],
		caller: AppsCaller,
	): Promise<string | undefined | null> {
		if (held.length === 0 || held.some((role) => role !== null)) {
			return undefined;
		}
		const role = await groupRole(row, caller);
		return role === undefined ? row.roles[0] : role;
	}

	/** The last change of what the family has of a person's own apps, for the next to wait for (`inTurn`). */
	let changing: Promise<unknown> = Promise.resolve();

	/** Run `change` of what the family has of a person's own apps once the one before it ended. */
	function inTurn(change: () => Promise<void>): Promise<void> {
		const next = changing.catch(() => undefined).then(change);
		changing = next;
		return next;
	}

	/**
	 * Every app of `own`, person `person`'s as just read as `login`, that the family had when it declared no role, and
	 * whose new version declares some, so nobody else can open it, shared with the family again under the role it gets
	 * back (`roleBack`), `shared` being what the family has: whether any was. Not one they stopped sharing meanwhile: the
	 * group is read again first, in turn with their act. Never throws: what fails is tried again at the next read.
	 */
	async function keepOpen(
		person: string,
		login: string,
		own: readonly ReachedApp[],
		shared: SharedApps,
	): Promise<boolean> {
		let opened = false;
		for (const row of own) {
			const role = await roleBack(row, shared.get(row.app) ?? [], { person, scope: "own" });
			if (typeof role !== "string") {
				continue;
			}
			try {
				await inTurn(async () => {
					if ((await sharedApps()).has(row.app)) {
						await accounts?.shareWithFamily(login, namePart(row.app), role);
						opened = true;
					}
				});
			} catch (error) {
				console.error(`sharing ${row.app} with the family again failed; it is tried again at the next read`, error);
			}
		}
		return opened;
	}

	/**
	 * The apps the assistant's calls published first for each person who shares what it makes for them, as they named
	 * them, until each is shared (`shareMade`). In memory alone: one a restart comes before stays its person's, to share
	 * on the Apps page.
	 */
	const made = new Map<string, Set<string>>();

	/** Note that a call published person `person`'s app `app` first, or may have: it is to be shared (`shareMade`). */
	function noteMade(person: string, app: string): void {
		made.set(person, (made.get(person) ?? new Set()).add(app));
	}

	/** The apps made for person `person` still to share (`noteMade`), for a read of their apps that is about to start. */
	function madeFor(person: string): string[] {
		return [...(made.get(person) ?? [])];
	}

	/**
	 * Share with the family's group those of `toShare`, the apps the assistant made for person `person` before their list
	 * was read (`madeFor`), that are in `own`, their apps as that read gave them as `login`, unless they no longer share
	 * what it makes: whether any was, `own` then saying so. One that is not there was not published after all, or is
	 * gone: it is forgotten, so that an app of its name they publish themselves stays theirs. Never throws: what fails is
	 * tried again at the next read.
	 */
	async function shareMade(person: string, login: string, own: ReachedApp[], toShare: string[]): Promise<boolean> {
		let shared = false;
		for (const app of toShare) {
			const row = own.find((one) => sameApp(one.app, app));
			if (row === undefined) {
				made.get(person)?.delete(app);
				continue;
			}
			try {
				if ((await accounts?.sharesMade(person)) !== true) {
					made.delete(person);
					return shared;
				}
				if (row.shared !== true) {
					if (!(await shareRow(row, login, { person, scope: "own" }))) {
						continue;
					}
					row.shared = true;
					shared = true;
				}
				made.get(person)?.delete(app);
			} catch (error) {
				console.error(`sharing ${row.app} with the family failed; it is tried again at the next read`, error);
			}
		}
		return shared;
	}

	/** Person `person`'s own app `app`, with their login, as they reach it now; AppsError for one that is not theirs. */
	async function ownApp(person: string, app: string): Promise<{ row: ReachedApp; login: string }> {
		checkedApp(app);
		const login = await loginOf(person);
		const listed = reachedOf(await reach.call(APPS_LIST_TOOL, {}, { person, scope: "own" }));
		const row = listed?.find((one) => one.app === app && one.own === true && one.owner === login);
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

	return { sharedApps, groupRole, shareRow, keepShared, inTurn, keepOpen, noteMade, madeFor, shareMade, ownApp };
}

export type AppsSharing = ReturnType<typeof appsSharing>;
