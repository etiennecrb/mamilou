// The family's apps: small apps kept in the deployment's own Cliquet (`apps-service.ts`), whose data lasts under the
// app's rules, with screens. They come with the built-in connector `family-apps`, there when the deployment configures
// Cliquet (`apps-listing.ts`). Each person has an account there, and the family one, `family`, which owns the apps
// made in shared conversations (`cliquet-accounts.ts`), and those a person removed had shared with the family. The
// family's apps are those of the group `family-group`: every app the family's account owns is shared with it under each
// of its roles, which Mamilou keeps in step, and a person shares theirs with it on the Apps page, under one role.
//
// - The service's tools reach the model as they are, through the MCP bridge: the app writes none of its own.
// - Each call acts as someone (`apps-callers.ts`): a private conversation's person, a shared conversation's person
//   limited to the family's group, or the family's account for building in a shared conversation, and for changing one
//   of its apps, named `family/<name>`, from a private one. So Cliquet's history names who made each change, and the
//   app adds no name to a program's remark.
// - The prompt's `apps` section names the apps the conversation reaches, as Mamilou last read the service's lists
//   (`cliquet-apps.lists`, `AppsDoc`), with the guidance on notes and apps: in a private conversation, its person's own
//   apps and the family's; in a shared one, the family's alone, never anyone's own. Mamilou reads the family's list as
//   the family's account, and a person's as them. The section changes only when a list does, so the prompt's cache
//   holds. An app's own words, its instructions, come only in `describe_app`'s answer.
// - A screen acts as whoever looks at it, limited as the conversation it is in is.
//
// Each part has its module: the prompt's section (`apps-prompt.ts`), asking the service as the app itself
// (`apps-reach.ts`), what the family has (`apps-sharing.ts`), the lists kept (`apps-lists.ts`), whom each call acts as
// (`apps-callers.ts`), the screens (`apps-screens.ts`) and what goes around the model's calls (`apps-calls.ts`). Here
// they are put together, with what a person does with their apps on the Apps page.

import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { FileStore } from "../../shared/file-store.ts";
import type { Conversations } from "../conversations/conversations.ts";
import { appsCallers } from "./apps-callers.ts";
import { appsCalls } from "./apps-calls.ts";
import { appsLists, type ReachedApps } from "./apps-lists.ts";
import { FAMILY_LOGIN, namePart, ownerPart } from "./apps-model.ts";
import { AppsError, type AppsInstalled, appsReach, checkedApp, textOf } from "./apps-reach.ts";
import { appsScreens } from "./apps-screens.ts";
import { APP_DELETE_TOOL } from "./apps-service.ts";
import { appsSharing } from "./apps-sharing.ts";
import { CliquetError } from "./cliquet.ts";
import { type AppsCaller, type CliquetAccounts, FAMILY_CALLER } from "./cliquet-accounts.ts";

/** What the family's apps work with. */
type AppsDeps = {
	harness: Harness;
	context: Context;
	/** The family's apps service as installed now. */
	service(): AppsInstalled | undefined;
	/** Whose a conversation is, whether it is shared, and whose turn it answers. */
	conversations: Pick<Conversations, "threadOf" | "turnPersonOf">;
	/** The accounts in the deployment's Cliquet, which share an app with the family's group. */
	accounts?: Pick<
		CliquetAccounts,
		| "loginOf"
		| "logins"
		| "mayBuild"
		| "sharesMade"
		| "shareWithFamily"
		| "unshareFromFamily"
		| "familyShares"
		| "deleteLeft"
	>;
	/** The Harness clock. */
	now(): number;
	/**
	 * List the service's tools again, as the connector host follows them (`relist` in `apps-listing.ts`). Never
	 * throws.
	 */
	follow(): Promise<void>;
	/** Where a screens' page read from the family's apps service is kept, by its hash. */
	store: Pick<FileStore, "put" | "size">;
};

/**
 * What a person who shared an app, or took it back, is told of `error`: Cliquet's refusal in its own words, or, for
 * anything else, such as an outage, that the apps cannot be reached.
 */
function sharingError(error: unknown): AppsError {
	if (error instanceof CliquetError && error.status < 500) {
		return new AppsError("refused", error.message);
	}
	console.error("sharing an app with the family, or taking it back, failed", error);
	return new AppsError("unreachable");
}

/**
 * The family's apps and each person's: their lists, read from the family's apps service, and what the app adds to the
 * model's calls.
 */
export function familyApps(deps: AppsDeps) {
	const { harness, context, accounts, now } = deps;
	const reach = appsReach(() => deps.service());
	const sharing = appsSharing({ harness, context, reach, accounts });
	const lists = appsLists({ harness, context, reach, sharing, accounts, now });
	const callers = appsCallers({ conversations: deps.conversations, lists, accounts });
	const { mayBuild, callerOf, screenCaller } = callers;
	const screens = appsScreens({ lists, reach, screenCaller, store: deps.store, now });
	const calls = appsCalls({ lists, reach, sharing, accounts, callers, now, follow: deps.follow });
	const { refresh, refreshPerson } = lists;
	const { groupRole, ownApp, sharedApps, shareRow } = sharing;

	return {
		kept: lists.kept,
		refresh,
		refreshPerson,
		refreshPeople: lists.refreshPeople,
		view: lists.view,
		reachable: lists.reachable,
		leaving: lists.leaving,
		left: lists.left,
		hide: lists.hide,
		mayBuild,
		callerOf,
		...screens,
		...calls,
		/**
		 * The role the family would get of person `person`'s own app `app` if they shared it now, read as them: none when
		 * the app has one role or none, or when it cannot be told now (`groupRole`).
		 */
		async familyRole(person: string, app: string): Promise<string | undefined> {
			const row = (await lists.view(person)).own.find((one) => one.app === app);
			if (row === undefined || row.roles.length <= 1) {
				return undefined;
			}
			return (await groupRole(row, { person, scope: "own" })) ?? undefined;
		},
		/**
		 * The apps person `person` may delete on the Apps page, as kept: their own, and the family's account's; none when
		 * the owner turned building off for them, since Cliquet refuses them `delete_app`. Another person's app is its
		 * owner's to delete: they can only hide it.
		 */
		async deletable(person: string): Promise<Set<string>> {
			if (!(await mayBuild(person))) {
				return new Set();
			}
			const view = await lists.view(person);
			const family = view.family.filter((row) => row.own === true && row.owner === FAMILY_LOGIN);
			return new Set([...view.own, ...family].map((row) => row.app));
		},
		/**
		 * Delete app `app` and its data, person `person`'s act on the Apps page, confirmed with its name typed again
		 * (`confirm`), as whoever owns it: one of their own, as them, as their list read now says; or one of the family's
		 * account's, which anyone in the family who may build may delete, as that account, as its list read now says. Any
		 * other is refused, never deleted as someone else; and every one when the owner turned building off for them,
		 * as Cliquet refuses them `delete_app`, so the family's account never deletes for them what they could not.
		 */
		async remove(person: string, app: string, confirm: string): Promise<string> {
			checkedApp(app);
			if (!(await mayBuild(person))) {
				throw new AppsError("barred");
			}
			let caller: AppsCaller;
			if (ownerPart(app) === FAMILY_LOGIN) {
				const family = await refresh();
				if (family === undefined) {
					throw new AppsError("unreachable");
				}
				if (family.find((row) => row.app === app)?.own !== true) {
					throw new AppsError("notOwn");
				}
				caller = FAMILY_CALLER;
			} else {
				await ownApp(person, app);
				caller = { person, scope: "own" };
			}
			const result = await reach.call(APP_DELETE_TOOL, { app, confirm: namePart(confirm.trim()) }, caller);
			if (result.isError === true) {
				throw new AppsError("refused", textOf(result));
			}
			// Gone from the lists now, even when reading them again fails.
			await lists.forget(app);
			await lists.refreshBoth(person);
			return textOf(result);
		},
		/**
		 * The apps person `person` reaches, read now with their token for everywhere, apart (`ReachedApps`); AppsError
		 * when the service cannot be reached.
		 */
		async reached(person: string): Promise<ReachedApps> {
			const reached = await refreshPerson(person);
			if (reached === undefined) {
				throw new AppsError("unreachable");
			}
			return reached;
		},
		/**
		 * Share person `person`'s own app `app` with the family, a person's act on the Apps page: only one of theirs, as
		 * they reach it now, then the list read again. AppsError when it is not theirs, or it could not be shared
		 * (`sharingError`).
		 */
		async share(person: string, app: string): Promise<void> {
			const { row, login } = await ownApp(person, app);
			let shared: boolean;
			try {
				shared = (await sharedApps()).has(app) || (await shareRow(row, login, { person, scope: "own" }));
			} catch (error) {
				throw sharingError(error);
			}
			if (!shared) {
				throw new AppsError("unreachable");
			}
			await lists.refreshBoth(person);
		},
		/**
		 * Take person `person`'s own app `app` back from the family, a person's act on the Apps page: only one of theirs,
		 * as they reach it now, then the list read again. AppsError when it is not theirs, or it could not be taken back
		 * (`sharingError`).
		 */
		async unshare(person: string, app: string): Promise<void> {
			const { login } = await ownApp(person, app);
			try {
				await sharing.inTurn(async () => accounts?.unshareFromFamily(login, namePart(app)));
			} catch (error) {
				throw sharingError(error);
			}
			await lists.refreshBoth(person);
		},
	};
}

export type FamilyApps = ReturnType<typeof familyApps>;
