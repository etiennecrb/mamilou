// The lists of apps Mamilou keeps (`cliquet-apps.lists`, `AppsDoc`), as it last read them from the family's apps
// service: the family's, read as the family's account, and each person's own, read as them, with the apps each hid from
// Mamilou. The prompt (`apps-prompt.ts`) and the Apps page show them, and a screen's roles come from what its viewer
// reaches now.

import type { Context } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import { filledKeys, plain } from "../../shared/stored.ts";
import {
	type AppRow,
	AppsDoc,
	type AppsView,
	appNow,
	dropApps,
	FAMILY_LOGIN,
	hiddenFor,
	type KeptApps,
	type MovedApp,
	ownerPart,
	type PersonApps,
	viewFor,
} from "./apps-model.ts";
import {
	AppsError,
	type AppsReach,
	checkedApp,
	type ReachedApp,
	reachedOf,
	remembered,
	throughFamily,
} from "./apps-reach.ts";
import { APPS_LIST_TOOL } from "./apps-service.ts";
import type { AppsSharing, SharedApps } from "./apps-sharing.ts";
import { type AppsCaller, type CliquetAccounts, callerKey } from "./cliquet-accounts.ts";
import { removeCliquetPerson } from "./cliquet-leaving.ts";
import { CliquetPeople, isLeavingLogin } from "./cliquet-people.ts";

/**
 * The most apps a list keeps, for the prompt and the Apps page. What an account may do is told from its list as read,
 * whole.
 */
const APPS_MAX = 100;

/** How long the apps a caller reaches, read for a screen's roles, are trusted. */
const REACHED_TTL_MS = 60_000;

/**
 * The apps a person reaches with their token for everywhere, apart: their own, published, each `shared` when the
 * family's group has it; and the family's, which the family's group gives them, each the family's account's (its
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
	return reached.filter((row) => throughFamily(row) || (row.own === true && row.owner === FAMILY_LOGIN)).map(rowOnly);
}

/** What is kept of a person's apps (`PersonApps`), from those they reach apart: their own. */
function personOf(reached: ReachedApps): PersonApps {
	return { own: reached.own.slice(0, APPS_MAX).map(rowOnly) };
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
 * service (`removeCliquetPerson`), whose deletion takes their private apps with it: their list and the apps they hid
 * go. Those they shared stay in the family's list, which keeps them. It reads and writes documents only, so it goes
 * anywhere in the commit (`leaving.ts`), needs no service, and is safe to run again. Throws for the family's account.
 * Once the commit is stored, the removal calls `left` of the family's apps (`removal.ts`).
 */
export async function removeAppsPerson(tx: Tx, person: string): Promise<void> {
	await removeCliquetPerson(tx, person);
	const doc = await tx.doc(AppsDoc);
	if (doc.people[person] !== undefined) {
		delete doc.people[person];
	}
	if (doc.hidden[person] !== undefined) {
		delete doc.hidden[person];
	}
}

/**
 * Inside commit `tx`, before its first table write: everyone `removeAppsPerson` takes out, by address, with an account
 * in the service, a setting kept with it, a list of apps or apps they hid.
 */
export async function peopleWithApps(tx: Tx): Promise<string[]> {
	const accounts = await tx.doc(CliquetPeople);
	const apps = await tx.doc(AppsDoc);
	return [...filledKeys(accounts.people), ...filledKeys(apps.people), ...filledKeys(apps.hidden)];
}

/**
 * What becomes of the apps of a person the administrator removes, as kept: how many are theirs alone, which go, and
 * those they shared, which the family keeps, each as the service names it, `owner/name`.
 */
export type LeavingApps = { own: number; shared: string[] };

type AppsListsDeps = {
	harness: Harness;
	context: Context;
	reach: AppsReach;
	/** Shares with the family's group what each list read says is still to share with it. */
	sharing: Pick<AppsSharing, "sharedApps" | "keepShared" | "keepOpen" | "madeFor" | "shareMade">;
	/** The accounts in the deployment's Cliquet; none without one. */
	accounts: Pick<CliquetAccounts, "loginOf" | "logins" | "deleteLeft"> | undefined;
	/** The Harness clock. */
	now(): number;
};

export function appsLists(deps: AppsListsDeps) {
	const { harness, context, reach, sharing, accounts } = deps;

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

	/** The apps kept as moved from accounts deleted since: each is where it went by now, or nowhere. */
	async function movedForGood(): Promise<[string, MovedApp][]> {
		const [{ moved = {} }, people] = await Promise.all([kept(), harness.snapshot(CliquetPeople, context)]);
		return Object.entries(moved).filter(([id]) => !isLeavingLogin(people, ownerPart(id) ?? ""));
	}

	/**
	 * Read the family's list again, as the family's account, and keep it when it changed: the family's apps, every one,
	 * as read now. One kept as moved that is nowhere is forgotten, as when its account was deleted in Cliquet by hand
	 * first: the next app of its name is another. `undefined` when there is no family's apps service or it could not be
	 * read, which leaves the list kept as it was, and says so (`reachable`).
	 */
	async function refresh(): Promise<AppRow[] | undefined> {
		return reads("family", async () => {
			if (reach.service() === undefined) {
				reachable = false;
				return undefined;
			}
			try {
				const [moved, listed] = await Promise.all([movedForGood(), reach.reached()]);
				reachable = listed !== undefined;
				if (listed === undefined) {
					console.error("the family's apps service answered list_apps with no list; the apps kept stay as they were");
					return undefined;
				}
				await sharing.keepShared(listed);
				const family = familyOf(listed);
				const keeps = family.slice(0, APPS_MAX);
				const nowhere = moved.filter(([id, { to }]) => !listed.some((row) => row.app === id || row.app === to));
				if (nowhere.length > 0 || !same((await kept()).family, keeps)) {
					await changeKept((doc) => {
						doc.family = keeps;
						for (const [id] of nowhere) {
							delete doc.moved?.[id];
						}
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

	/** The apps person `login` reaches, apart (`ReachedApps`), from their list and from `shared`, what the family has. */
	function apart(login: string, listed: ReachedApp[], shared: SharedApps): ReachedApps {
		const own = listed.filter((row) => row.own === true && row.owner === login);
		return {
			own: own.map((row) => (shared.has(row.app) ? { ...row, shared: true } : row)),
			family: listed.filter((row) => !own.includes(row) && throughFamily(row)),
		};
	}

	/**
	 * Read person `person`'s list again, as them, with their token for everywhere, and keep it when it changed: the apps
	 * they reach, apart (`ReachedApps`). One shared again since its new version closed it to the family (`keepOpen`), or
	 * one the assistant made for them that is shared only now, changes the family's list too, read again after it.
	 * `undefined` when there is no family's apps service or it could not be read, which leaves their list kept as it was.
	 * Their account is made at this first need.
	 */
	async function refreshPerson(person: string): Promise<ReachedApps | undefined> {
		if (accounts === undefined) {
			return undefined;
		}
		return reads(`person ${person}`, async () => {
			if (reach.service() === undefined) {
				reachableFor.set(person, false);
				return undefined;
			}
			try {
				const login = await accounts.loginOf(person);
				// Told before the list is asked, which says nothing of an app published after it.
				const made = sharing.madeFor(person);
				const listed = await reach.reached({ person, scope: "own" });
				reachableFor.set(person, listed !== undefined);
				if (listed === undefined) {
					console.error("the family's apps service answered a person's list_apps with no list; theirs stays as it was");
					return undefined;
				}
				// The group alone says which of their own apps the family has, asked once they have one.
				const shared: SharedApps = listed.some((row) => row.own === true) ? await sharing.sharedApps() : new Map();
				const reached = apart(login, listed, shared);
				const opened = await sharing.keepOpen(person, login, reached.own, shared);
				const newlyShared = await sharing.shareMade(person, login, reached.own, made);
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
				if (opened || newlyShared) {
					await refresh();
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
		if (reach.service() === undefined || accounts === undefined) {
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
	 * is deleted, under the id it had before it moved too: a new app of its name is not hidden, nor takes its place.
	 */
	async function forget(app: string): Promise<void> {
		await changeKept((doc) => {
			// One still listed under the id it had has not moved: another app has the name meant for it.
			const movedHere = (id: string) => doc.moved?.[id]?.to === app && !doc.family.some((row) => row.app === id);
			const gone = new Set([app, ...Object.keys(doc.moved ?? {}).filter(movedHere)]);
			dropApps(doc, (one) => gone.has(one));
			for (const id of gone) {
				delete doc.moved?.[id];
			}
		});
	}

	/** The apps each caller reaches, by `callerKey`, read once a minute at most, for a screen's roles. */
	const reachedBy = new Map<string, () => Promise<ReachedApp[]>>();

	/** The apps `caller` reaches (`reachedBy`); `undefined` when the service cannot say now. */
	async function reachedAs(caller: AppsCaller): Promise<ReachedApp[] | undefined> {
		const key = callerKey(caller);
		let reached = reachedBy.get(key);
		if (reached === undefined) {
			reached = remembered(deps.now, REACHED_TTL_MS, async () => {
				const listed = reachedOf(await reach.call(APPS_LIST_TOOL, {}, caller));
				if (listed === undefined) {
					throw new AppsError("unreachable");
				}
				return listed;
			});
			reachedBy.set(key, reached);
		}
		return reached().catch(() => undefined);
	}

	/**
	 * Both lists read again once a change to the apps went: the family's, and person `person`'s when it was theirs. The
	 * roles read before it are forgotten (`reachedBy`).
	 */
	async function refreshBoth(person?: string): Promise<void> {
		reachedBy.clear();
		await Promise.all([refresh(), person === undefined ? undefined : refreshPerson(person)]);
	}

	return {
		kept,
		change: changeKept,
		refresh,
		refreshPerson,
		refreshPeople,
		forget,
		reachedAs,
		refreshBoth,
		/** What person `person` sees of the apps, as kept (`AppsView`). */
		view: viewOf,
		/**
		 * What becomes of person `person`'s apps if the administrator removes them (`LeavingApps`), as kept, with no call
		 * of the service: for the removal's dialog (`removal.ts`), which names each app the family keeps. Their list may be
		 * out of date; reading it again (`refreshPerson`) would make them an account.
		 */
		async leaving(person: string): Promise<LeavingApps> {
			const [people, apps] = await Promise.all([harness.snapshot(CliquetPeople, context), kept()]);
			const account = people?.people[person]?.account;
			const theirs = apps.people[person]?.own ?? [];
			// What the family has of theirs, as its own list says too: theirs may never have been read since they shared.
			const had = account === undefined ? [] : apps.family.filter((row) => ownerPart(row.app) === account.login);
			const shared = new Set([...theirs.filter((row) => row.shared === true), ...had].map((row) => row.app));
			return { own: theirs.filter((row) => !shared.has(row.app)).length, shared: [...shared] };
		},
		/**
		 * Person `person` was removed, in a commit now stored (`removeAppsPerson`): what was read for them goes from
		 * memory, the apps they shared move to the family's account, and theirs is deleted in the service, with their
		 * private apps (`deleteLeft`), tried again at each start and each night until the service confirmed it. The
		 * family's list is read again last, after any read under way, which may have read their apps where they were.
		 * Never throws, and ends within the service's timeouts. With no service configured it sends nothing. The removal
		 * calls it after its commit (`removal.ts`).
		 */
		async left(person: string): Promise<void> {
			reachableFor.delete(person);
			await accounts?.deleteLeft(person);
			// What they reached, and what others reached of the apps that moved.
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
				const now = appNow(doc, app);
				const others = hiddenFor(doc, person).filter((listed) => listed !== now);
				doc.hidden = { ...doc.hidden, [person]: hidden ? [...others, now] : others };
			});
		},
	};
}

export type AppsLists = ReturnType<typeof appsLists>;
