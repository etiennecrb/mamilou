// The lists of apps Mamilou keeps (`app.apps`, `AppsDoc`), as it last read them from the family's apps service: the
// family's, read as the family's account, and each person's own, read as them, with the apps each hid from Mamilou. The
// prompt (`apps-prompt.ts`) and the Apps page show them, and a screen's roles come from what its viewer reaches now.

import type { Context } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import {
	type AppRow,
	AppsDoc,
	type AppsView,
	FAMILY_LOGIN,
	hiddenFor,
	type KeptApps,
	ownerPart,
	type PersonApps,
	stringArgument,
	viewFor,
} from "./apps-model.ts";
import { type AppsReach, checkedApp, inFamily, keyAs, type ReachedApp, reachedOf, remembered } from "./apps-reach.ts";
import { APPS_LIST_TOOL, worksOnADraft } from "./apps-service.ts";
import type { AppsSharing } from "./apps-sharing.ts";
import {
	type AppsCaller,
	type CliquetAccounts,
	CliquetPeople,
	callerKey,
	isLeavingLogin,
	removeCliquetPerson,
} from "./cliquet-accounts.ts";
import { plain } from "./text.ts";

/** How long the apps a caller reaches, read for a screen's roles, are trusted. */
const REACHED_TTL_MS = 60_000;

/**
 * The apps a person reaches with their token for everywhere, apart: their own, published, which `groups` says the
 * family's group has or not; and the family's, which the family's group gives them, each the family's account's (its
 * `owner` is `FAMILY_LOGIN`) or another person's. One that came to them some other way, shared with them alone, is
 * neither: nothing here makes such a share, so it is left out.
 */
export type ReachedApps = { own: ReachedApp[]; family: ReachedApp[] };

/** Whether two lists are the same, so reading one that did not change stores nothing. */
function same(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

/** A row as kept, without the groups it came through. */
function rowOnly({ groups: _groups, ...row }: ReachedApp): AppRow {
	return row;
}

/**
 * The family's apps, from the family's account's answer of `list_apps`: those of the family's group, and its own
 * published apps, which are the family's even before Mamilou shares them with it (`keepShared`). Not those another
 * account shared with the family's account alone: no one's call in a shared conversation reaches them.
 */
function familyOf(reached: ReachedApp[]): AppRow[] {
	return reached.filter((row) => inFamily(row) || (row.own === true && row.owner === FAMILY_LOGIN)).map(rowOnly);
}

/** Person `login`'s apps apart (`ReachedApps`), from their own answer of `list_apps` (`reachedOf`). */
function apart(login: string, listed: { apps: ReachedApp[] }): ReachedApps {
	const own = listed.apps.filter((row) => row.own === true && row.owner === login);
	return { own, family: listed.apps.filter((row) => !own.includes(row) && inFamily(row)) };
}

/** What is kept of a person's apps (`PersonApps`), from those they reach apart: their own, marked once shared. */
function personOf(reached: ReachedApps): PersonApps {
	return {
		own: reached.own.map((row) => ({ ...rowOnly(row), ...(inFamily(row) ? { shared: true as const } : {}) })),
	};
}

/**
 * Reads of a list, one at a time for each key: whoever asks while one runs gets the next, which they all share, since
 * a read that began before a change, a share with the family say, may miss it. A read never throws.
 */
function queuedReads() {
	const reading = new Map<string, Promise<unknown>>();
	const queued = new Map<string, Promise<unknown>>();
	return function read<T>(key: string, run: () => Promise<T>): Promise<T> {
		const under = reading.get(key);
		if (under !== undefined) {
			let next = queued.get(key);
			if (next === undefined) {
				const again = () => {
					queued.delete(key);
					return read(key, run);
				};
				next = under.then(again, again);
				queued.set(key, next);
			}
			return next as Promise<T>;
		}
		const started = run().finally(() => reading.delete(key));
		reading.set(key, started);
		return started;
	};
}

/**
 * Inside commit `tx`, person `from`'s list of apps and the apps they hid become `to`'s, as when the owner's address
 * changes, each unless `to` has one: with their account in the service (`moveCliquetPerson`), so the night reads their
 * list as the new address, and their hidden apps stay hidden.
 */
export async function moveAppsPerson(tx: Tx, from: string, to: string): Promise<void> {
	const doc = await tx.doc(AppsDoc);
	const list = doc.people[from];
	if (list !== undefined && doc.people[to] === undefined) {
		doc.people = { ...doc.people, [to]: plain(list) };
		delete doc.people[from];
	}
	const hidden = doc.hidden[from];
	if (hidden !== undefined && doc.hidden[to] === undefined) {
		doc.hidden = { ...doc.hidden, [to]: [...hidden] };
		delete doc.hidden[from];
	}
}

/**
 * Inside commit `tx`, forget the apps of person `person`, whom the administrator removed, and their account in the
 * service (`removeCliquetPerson`), whose deletion takes their own apps with it, those the family had included: their
 * list and the apps they hid go, and their apps leave the family's list and everyone's hidden apps at once, so nobody
 * is offered an app that is going. The family's account's apps stay. It reads and writes documents only, so it goes
 * anywhere in the commit, needs no service, and is safe to run again. Throws for the family's account. The removal
 * (`agent.ts`) calls it, then `left` of the family's apps once the commit is stored.
 */
export async function removeAppsPerson(tx: Tx, person: string): Promise<void> {
	const logins = await removeCliquetPerson(tx, person);
	const doc = await tx.doc(AppsDoc);
	if (doc.people[person] !== undefined) {
		delete doc.people[person];
	}
	if (doc.hidden[person] !== undefined) {
		delete doc.hidden[person];
	}
	const theirs = (app: string) => logins.includes(ownerPart(app) ?? "");
	if (doc.family.some((row) => theirs(row.app))) {
		doc.family = doc.family.filter((row) => !theirs(row.app));
	}
	for (const [other, hidden] of Object.entries(doc.hidden)) {
		if (hidden.some(theirs)) {
			doc.hidden[other] = hidden.filter((app) => !theirs(app));
		}
	}
	if (doc.hiddenBefore?.some(theirs) === true) {
		doc.hiddenBefore = doc.hiddenBefore.filter((app) => !theirs(app));
	}
}

/**
 * What goes with person `person` if the administrator removes them, as kept: their login in the service once it made
 * their account, their own apps, and those of them the family has, which it loses; each app as the service names it,
 * `owner/name`.
 */
export type LeavingApps = { login?: string; own: string[]; shared: string[] };

/** The family's app, `family/<name>`, whose draft builder call `tool` with `args` works on, if it names one. */
export function familyDraftNamed(tool: string, args: unknown): string | undefined {
	const app = worksOnADraft(tool) ? stringArgument(args, "app") : undefined;
	return app !== undefined && ownerPart(app) === FAMILY_LOGIN ? app : undefined;
}

type AppsListsDeps = {
	harness: Harness;
	context: Context;
	reach: AppsReach;
	/** Shares the family's account's apps with the family's group, as its list names them (`apps-sharing.ts`). */
	keepShared: AppsSharing["keepShared"];
	/** The accounts in the deployment's Cliquet; none without one. */
	accounts: Pick<CliquetAccounts, "loginOf" | "logins" | "deleteLeft"> | undefined;
	/** The Harness clock. */
	now(): number;
};

export function appsLists(deps: AppsListsDeps) {
	const { harness, context, reach, keepShared } = deps;
	const { direct, endpointNow } = reach;

	const reads = queuedReads();
	/** Whether the last read of the family's list worked, which the Apps page says when it shows the list as kept. */
	let reachable = true;
	/** Whether the last read of each person's list worked, by address. */
	const reachableFor = new Map<string, boolean>();

	/** The lists as kept now. */
	async function kept(): Promise<KeptApps> {
		return (await harness.snapshot(AppsDoc, context)) ?? AppsDoc.definition.initial();
	}

	/** Change the kept list: `change` edits it inside one commit. */
	async function changeKept(change: (doc: KeptApps) => void): Promise<void> {
		await harness.commit(async (tx) => change(await tx.doc(AppsDoc)), context);
	}

	/**
	 * Read the family's list again, as the family's account, and keep it when it changed: the family's apps, as read
	 * now. `undefined` when there is no family's apps service or it could not be read, which leaves the list kept as it
	 * was, and says so (`reachable`).
	 */
	async function refresh(): Promise<AppRow[] | undefined> {
		return reads("family", async () => {
			// As installed when the read's turn comes: the one from before may be closed since.
			const endpoint = reach.endpoint();
			if (endpoint === undefined) {
				reachable = false;
				return undefined;
			}
			try {
				const listed = reachedOf(await endpoint.direct.call(APPS_LIST_TOOL, {}));
				reachable = listed !== undefined;
				if (listed === undefined) {
					console.error("the family's apps service answered list_apps with no list; the apps kept stay as they were");
					return undefined;
				}
				await keepShared(listed.apps);
				// But the apps of a person removed, which go with their account once the service deleted it.
				const people = await harness.snapshot(CliquetPeople, context);
				const family = familyOf(listed.apps).filter((row) => !isLeavingLogin(people, ownerPart(row.app) ?? ""));
				if (!same((await kept()).family, family)) {
					await changeKept((doc) => {
						doc.family = family;
					});
				}
				return family;
			} catch (error) {
				reachable = false;
				console.error("reading the family's apps from the service failed; the apps kept stay as they were", error);
				return undefined;
			}
		});
	}

	/**
	 * Whether builder call `tool` with `args` works on the draft of one of the family's account's own published apps:
	 * `undefined` when it names no `family/<name>`; else whether the family has that app, as its list kept says, or,
	 * when that says not, as its list read again now says: `null` when that read failed, so it cannot be told now.
	 */
	async function familyDraft(tool: string, args: unknown): Promise<boolean | undefined | null> {
		const app = familyDraftNamed(tool, args);
		if (app === undefined) {
			return undefined;
		}
		const owns = (rows: readonly AppRow[] = []) => rows.some((row) => row.app === app && row.own === true);
		if (owns((await kept()).family)) {
			return true;
		}
		const read = await refresh();
		return read === undefined ? null : owns(read);
	}

	/**
	 * Read person `person`'s list again, as them, with their token for everywhere, and keep it when it changed: the apps
	 * they reach, apart (`ReachedApps`). `undefined` when there is no family's apps service or it could not be read,
	 * which leaves their list kept as it was. Their account is made at this first need.
	 */
	async function refreshPerson(person: string): Promise<ReachedApps | undefined> {
		const { accounts } = deps;
		if (accounts === undefined) {
			return undefined;
		}
		return reads(`person ${person}`, async () => {
			const endpoint = reach.endpoint();
			if (endpoint === undefined) {
				reachableFor.set(person, false);
				return undefined;
			}
			try {
				const login = await accounts.loginOf(person);
				const caller: AppsCaller = { person, scope: "own" };
				const listed = reachedOf(await endpoint.direct.call(APPS_LIST_TOOL, {}, keyAs(caller)));
				reachableFor.set(person, listed !== undefined);
				if (listed === undefined) {
					console.error("the family's apps service answered a person's list_apps with no list; theirs stays as it was");
					return undefined;
				}
				const reached = apart(login, listed);
				const theirs = personOf(reached);
				if (!same((await kept()).people[person], theirs)) {
					await harness.commit(async (tx) => {
						// Only while they keep the account it was read as: removed meanwhile, nothing of theirs is kept again.
						if ((await tx.doc(CliquetPeople)).people[person]?.account?.login === login) {
							const doc = await tx.doc(AppsDoc);
							doc.people = { ...doc.people, [person]: theirs };
						}
					}, context);
				}
				return reached;
			} catch (error) {
				reachableFor.set(person, false);
				console.error("reading a person's apps from the service failed; theirs stay as they were", error);
				return undefined;
			}
		});
	}

	/**
	 * Read every person's list kept again, one after the other, as the nightly job does: of those whose account the
	 * service made, so a list left for someone who has none makes them no account. It never throws: a list that cannot
	 * be read stays as it was.
	 */
	async function refreshPeople(): Promise<void> {
		const { accounts } = deps;
		if (reach.endpoint() === undefined || accounts === undefined) {
			return;
		}
		let people: string[];
		try {
			const made = new Set(Object.values(await accounts.logins()));
			people = Object.keys((await kept()).people).filter((person) => made.has(person));
		} catch (error) {
			console.error("reading whose apps are kept failed; no one's list is read again", error);
			return;
		}
		for (const person of people) {
			await refreshPerson(person);
		}
	}

	/** What person `person` sees of the apps, as kept (`AppsView`). */
	async function viewOf(person: string): Promise<AppsView> {
		return viewFor(await kept(), person);
	}

	/**
	 * App `app` gone from every list kept, and from every person's hidden apps and those hidden for everyone, as once it
	 * is deleted: a new app of its name is not hidden.
	 */
	async function forget(app: string): Promise<void> {
		const others = <T extends { app: string }>(rows: readonly T[]) => rows.filter((row) => row.app !== app);
		await changeKept((doc) => {
			doc.family = others(doc.family);
			doc.people = Object.fromEntries(
				Object.entries(doc.people).map(([person, theirs]) => [person, { own: others(theirs.own) }]),
			);
			doc.hidden = Object.fromEntries(
				Object.entries(doc.hidden).map(([person, hidden]) => [person, hidden.filter((one) => one !== app)]),
			);
			if (doc.hiddenBefore !== undefined) {
				doc.hiddenBefore = doc.hiddenBefore.filter((one) => one !== app);
			}
		});
	}

	/** The apps each caller reaches, by `callerKey`, read once a minute at most, for a screen's roles. */
	const reachedBy = new Map<string, ReturnType<typeof remembered<ReachedApp[]>>>();

	/** The apps `caller` reaches (`reachedBy`): none when the service cannot say. */
	async function reachedAs(caller: AppsCaller): Promise<ReachedApp[]> {
		const key = callerKey(caller);
		let reached = reachedBy.get(key);
		if (reached === undefined) {
			reached = remembered(deps.now, REACHED_TTL_MS, async () => {
				return reachedOf(await direct(endpointNow(), APPS_LIST_TOOL, {}, caller))?.apps ?? [];
			});
			reachedBy.set(key, reached);
		}
		return reached.get().catch(() => []);
	}

	/** The roles read for the screens forgotten, as once an app was shared or taken back (`reachedBy`). */
	function forgetReached(): void {
		reachedBy.clear();
	}

	return {
		kept,
		change: changeKept,
		refresh,
		refreshPerson,
		refreshPeople,
		familyDraft,
		forget,
		reachedAs,
		forgetReached,
		/** What person `person` sees of the apps, as kept (`AppsView`). */
		view: viewOf,
		/**
		 * What goes with person `person` if the administrator removes them (`LeavingApps`), as kept, with no call of the
		 * service: for the removal's dialog (`agent.ts`), which names each app the family loses. Their list may be out of
		 * date; reading it again (`refreshPerson`) would make them an account.
		 */
		async leaving(person: string): Promise<LeavingApps> {
			const [people, apps] = await Promise.all([harness.snapshot(CliquetPeople, context), kept()]);
			const account = people?.people[person]?.account;
			const theirs = apps.people[person]?.own ?? [];
			// What the family has of theirs, as its own list says too: theirs may never have been read since they shared.
			const had = account === undefined ? [] : apps.family.filter((row) => ownerPart(row.app) === account.login);
			const ids = (rows: AppRow[]) => [...new Set(rows.map((row) => row.app))];
			return {
				...(account?.made === true ? { login: account.login } : {}),
				own: ids([...theirs, ...had]),
				shared: ids([...theirs.filter((row) => row.shared === true), ...had]),
			};
		},
		/**
		 * Person `person` was removed, in a commit now stored (`removeAppsPerson`): what was read for them goes from
		 * memory, and their account is deleted in the service, with their apps (`deleteLeft`), tried again at each start
		 * and each night until the service confirmed it. Their apps left the lists kept in the commit, and stay out while
		 * the account waits; the family's list is read again last, after any read under way, which may have read their
		 * apps before the service deleted them. Never throws, and ends within the service's timeouts. With no service
		 * configured it sends nothing. The removal (`agent.ts`) calls it after its commit.
		 */
		async left(person: string): Promise<void> {
			reachableFor.delete(person);
			await deps.accounts?.deleteLeft(person);
			// What they reached, and what others reached of the apps that went.
			reachedBy.clear();
			await refresh();
		},
		/**
		 * Whether the last read of the family's list worked, and of person `person`'s when one is named: when it did
		 * not, the list kept may be out of date.
		 */
		reachable: (person?: string) => reachable && (person === undefined || reachableFor.get(person) !== false),
		/**
		 * Hide app `app` from Mamilou for person `person`, or show it to Mamilou again: out of their prompt and their Apps
		 * page's list, still in the service, and still in everyone else's.
		 */
		async hide(person: string, app: string, hidden: boolean): Promise<void> {
			checkedApp(app);
			await changeKept((doc) => {
				const others = hiddenFor(doc, person).filter((listed) => listed !== app);
				doc.hidden = { ...doc.hidden, [person]: hidden ? [...others, app] : others };
			});
		},
	};
}

export type AppsLists = ReturnType<typeof appsLists>;
