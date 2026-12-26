// Whom a call of the family's apps service acts as (`cliquet-accounts.ts`): the model's, by whether its conversation is
// shared and whose turn it answers; a screen's, by who looks at it. Building is for a person the owner lets build, and
// what is built in a shared conversation is the family's.

import type { ConversationId } from "@earendil-works/pi-durable";
import type { Conversations } from "../conversations/conversations.ts";
import type { AppsLists } from "./apps-lists.ts";
import { type AppRow, FAMILY_LOGIN, objectOf, ownerPart, type ScreenCall, stringArgument } from "./apps-model.ts";
import { AppsError } from "./apps-reach.ts";
import { isBuilderTool, worksOnADraft } from "./apps-service.ts";
import { type AppsCaller, type CliquetAccounts, callerKey, FAMILY_CALLER } from "./cliquet-accounts.ts";

/** What the model reads when the person whose turn it is may not build apps. */
export const MAY_NOT_BUILD =
	"The administrator turned building apps off for the person asking, so no app can be made or changed for them: tell them the administrator can turn it back on.";

/**
 * What the model reads when a private conversation's builder call names `app`, `family/<name>`, which the family has
 * not.
 */
const noFamilyApp = (app: string) =>
	`The family has no app ${app} to change, as the family's apps read now, so nothing was done. To change one of the family's apps, name it as list_apps lists it. A new app made in this private conversation is the person's own: name it alone, with no "${FAMILY_LOGIN}/" before it.`;
/** What the model reads when the family's apps could not be read to tell whether they have `app`, `family/<name>`. */
const familyAppsUnread = (app: string) =>
	`The family's apps could not be read just now to tell whether ${app} is one of them, so nothing was done: try again in a moment, with the same name.`;

/**
 * That nobody may make a call: what the model reads, and why. The person may not build (`barred`), or the call names an
 * app the family has not (`noApp`), or one it cannot be told now whether the family has (`unread`), which a later try
 * may find.
 */
export type AppsRefusal = { refused: string; why: "barred" | "noApp" | "unread" };

/** The family's app, `family/<name>`, whose draft builder call `tool` with `args` works on, if it names one. */
function familyDraftNamed(tool: string, args: unknown): string | undefined {
	const app = worksOnADraft(tool) ? stringArgument(args, "app") : undefined;
	return app !== undefined && ownerPart(app) === FAMILY_LOGIN ? app : undefined;
}

type AppsCallersDeps = {
	conversations: Pick<Conversations, "threadOf" | "turnPersonOf">;
	lists: Pick<AppsLists, "kept" | "refresh">;
	/** Whom the owner lets build, in the deployment's Cliquet; everyone without one. */
	accounts: Pick<CliquetAccounts, "mayBuild"> | undefined;
};

export function appsCallers({ conversations, lists, accounts }: AppsCallersDeps) {
	/** Whether the owner lets person `person` build apps. */
	async function mayBuild(person: string): Promise<boolean> {
		return accounts === undefined || accounts.mayBuild(person);
	}

	/**
	 * Whether `app`, `family/<name>`, is a published app of the family's account's own, as its list kept says, or, when
	 * that says not, as its list read again now says: `undefined` when that read failed, so it cannot be told now.
	 */
	async function familyHas(app: string): Promise<boolean | undefined> {
		const has = (rows: readonly AppRow[]) => rows.some((row) => row.app === app && row.own === true);
		if (has((await lists.kept()).family)) {
			return true;
		}
		const read = await lists.refresh();
		return read === undefined ? undefined : has(read);
	}

	/**
	 * Whom a call acts as now, or why nobody may make it. In a private conversation, its person, as themselves, but the
	 * family's account to change one of the family's account's apps, named `family/<name>`, so the family's app stays
	 * the family's; in a shared one, the person whose turn it is, limited to the family's group, but the family's
	 * account to build or change an app, so it is the family's. The builder's tools go only for a person who may build.
	 */
	async function decide(id: ConversationId, tool: string, args: unknown): Promise<AppsCaller | AppsRefusal> {
		const [thread, person] = await Promise.all([conversations.threadOf(id), conversations.turnPersonOf(id)]);
		const builds = isBuilderTool(tool);
		if (builds && !(await mayBuild(person))) {
			return { refused: MAY_NOT_BUILD, why: "barred" };
		}
		if (thread.shared === true) {
			return builds ? FAMILY_CALLER : { person, scope: "family" };
		}
		const app = familyDraftNamed(tool, args);
		if (app === undefined) {
			return { person, scope: "own" };
		}
		const known = await familyHas(app);
		if (known === undefined) {
			return { refused: familyAppsUnread(app), why: "unread" };
		}
		return known ? FAMILY_CALLER : { refused: noFamilyApp(app), why: "noApp" };
	}

	/** What was decided for each call under way (`callerOf`), by its arguments, which are the call's own. */
	const decided = new WeakMap<object, Promise<AppsCaller | AppsRefusal>>();

	/**
	 * Whom a call of tool `tool` (the service's name) with `args` in conversation `id` acts as, or why nobody may make
	 * it. Decided once for each call: what asks about it first, then sends it and follows it says the same, even when
	 * its conversation is shared meanwhile.
	 */
	function callerOf(id: ConversationId, tool: string, args: unknown): Promise<AppsCaller | AppsRefusal> {
		const call = objectOf(args);
		return (call === undefined ? undefined : decided.get(call)) ?? callerNow(id, tool, args);
	}

	/** The same, decided again: whom the call would act as now, whatever was decided for it before. */
	function callerNow(id: ConversationId, tool: string, args: unknown): Promise<AppsCaller | AppsRefusal> {
		const caller = decide(id, tool, args);
		goesAs(args, caller);
		return caller;
	}

	/** Keep `caller` as whom the call under way with `args` acts as, for every `callerOf` after. */
	function goesAs(args: unknown, caller: Promise<AppsCaller | AppsRefusal>): void {
		const call = objectOf(args);
		if (call !== undefined) {
			decided.set(call, caller);
		}
	}

	/**
	 * Whether the call that drew `panel` went as the family's account. One made before the app kept whom it went as is
	 * told by the conversation, shared or not now, and the app it named, since the service's answer names it alone: in a
	 * private one, a draft's call that named one of the family's apps went so, or was refused and drew no panel.
	 */
	function wentAsFamily({ tool, input, kept }: NonNullable<ScreenCall["panel"]>, shared: boolean): boolean {
		if (kept?.as !== undefined) {
			return kept.as === callerKey(FAMILY_CALLER);
		}
		return shared || familyDraftNamed(tool, input) !== undefined;
	}

	/**
	 * Whom screen `call` acts as, for `viewer`, who looks at it: themselves, limited to the family's group in a shared
	 * conversation; but a builder's panel as the family's account where its call went as it, for a viewer who may build,
	 * and to no one else (AppsError `barred`). The conversation's audience is read with the call (`shown` in
	 * `apps-pages.ts`), never the page's to say.
	 */
	async function screenCaller(call: Pick<ScreenCall, "panel" | "shared">, viewer: string): Promise<AppsCaller> {
		const { panel } = call;
		const shared = call.shared === true;
		if (panel !== undefined && isBuilderTool(panel.tool)) {
			if (!(await mayBuild(viewer))) {
				throw new AppsError("barred");
			}
			if (wentAsFamily(panel, shared)) {
				return FAMILY_CALLER;
			}
		}
		return { person: viewer, scope: shared ? "family" : "own" };
	}

	return { mayBuild, callerOf, callerNow, goesAs, screenCaller };
}

export type AppsCallers = ReturnType<typeof appsCallers>;
