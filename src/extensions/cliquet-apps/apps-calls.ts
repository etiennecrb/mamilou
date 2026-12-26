// What the app adds around the model's calls of the family's apps service, whose tools it offers as the service wrote
// them: a new version of an app that holds data asks first, a first publish is shared with the family when its person
// said so, the lists are read again after a publish or a deletion, and a call of a tool that is gone, or that got no
// answer, says so.

import type { Context } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import { JSON_RPC_ERROR_CODES } from "@earendil-works/pi-mcp";
import type { McpHooks } from "../../shared/mcp.ts";
import type { McpFailure } from "../../shared/mcp-failures.ts";
import { mcpToolName } from "../../shared/mcp-names.ts";
import type { AppsCallers, AppsRefusal } from "./apps-callers.ts";
import type { AppsLists } from "./apps-lists.ts";
import { FAMILY_LOGIN, ownerPart, stringArgument } from "./apps-model.ts";
import { type AppsReach, remembered, sameApp } from "./apps-reach.ts";
import { APP_BUILD_TOOL, APP_DELETE_TOOL, FAMILY_APPS, isPanelTool } from "./apps-service.ts";
import type { AppsSharing } from "./apps-sharing.ts";
import { type AppsCaller, type CliquetAccounts, callerKey, FAMILY_CALLER } from "./cliquet-accounts.ts";
import type { CliquetAppsNeeds } from "./cliquet-apps-needs.ts";

/**
 * Whether a `build_app` program may publish the app: it names `publish` at all, as `builder.publish(…)` does, or a
 * program that reaches it by its name another way. A program that only mentions it waits on a card too: that costs a
 * tap, and a publish that went without one could cost the family's data. One that makes the name out of pieces is not
 * seen (website/docs/trust-model.md, "The family's apps").
 */
function publishes(args: unknown): boolean {
	return /publish/i.test(stringArgument(args, "code") ?? "");
}

/**
 * How often a call that names a tool the service no longer has reads the service's tools and the apps again, at most:
 * a conversation that calls several gone tools in a row, or several conversations at once, read them once.
 */
const TOOLS_READ_AGAIN_MS = 60_000;

/**
 * How long a call that names a tool the service no longer has waits for that reading, so the model's next step has the
 * tools as read again; past it, the call answers all the same, and the reading goes on.
 */
const TOOLS_READ_WAIT_MS = 5_000;

/**
 * Whether `failure` of a call of `tool` is the service's own answer that it has no such tool, its tools changed since
 * they were read, as when a version of the service renames them: the whole answer is `Unknown tool: '<tool>'`, as an
 * error result or a JSON-RPC invalid-params error, as MCP's own example answers one. Nothing else is, so an app's
 * refusal or a program's traceback that speaks of a tool is never taken for it.
 */
function toolGone(tool: string, failure: McpFailure): boolean {
	if (!failure.answered || (failure.code !== undefined && failure.code !== JSON_RPC_ERROR_CODES.invalidParams)) {
		return false;
	}
	const name = tool.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`^unknown tool:?\\s*(['"\`]?)${name}\\1\\.?$`, "i").test(failure.text.trim());
}

/**
 * What the model reads when the service no longer has tool `tool`, instead of the service's bare answer: once its
 * tools were read again (`read`), or while they still are.
 */
function toolGoneText(service: string, tool: string, read: boolean): string {
	const tools = read
		? "its tools changed, and were read again: go on with the tools you are offered from your next step"
		: "its tools changed, and are being read again: try again in a moment, with the tools you are offered then";
	return `${service} answered, but it no longer has the tool ${tool}: ${tools}. ${service} is up, so this is not an outage.`;
}

/** Whether `promise` settled within `ms`; it goes on either way. */
async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<false>((resolve) => {
		timer = setTimeout(() => resolve(false), ms);
	});
	try {
		return await Promise.race([promise.then(() => true), late]);
	} finally {
		clearTimeout(timer);
	}
}

/** What the model reads when a call of the service got no answer: a lost connection or a timeout. */
function unreachableText(service: string, failure: McpFailure): string {
	return `${service} could not be reached, or did not answer in time (${failure.text}). If the call made a change, it may or may not have been made: look in the app before you make it again.`;
}

type AppsCallsDeps = Pick<CliquetAppsNeeds, "serviceName"> & {
	lists: Pick<AppsLists, "refresh" | "refreshBoth" | "forget">;
	reach: AppsReach;
	sharing: Pick<AppsSharing, "noteMade" | "sharedApps">;
	/** The accounts in the deployment's Cliquet, and who shares what the assistant makes for them; none without one. */
	accounts: Pick<CliquetAccounts, "loginOf" | "sharesMade"> | undefined;
	/** Whom a call acts as, or why nobody may make it: as decided for it, decided again, and kept for it. */
	callers: Pick<AppsCallers, "callerOf" | "callerNow" | "goesAs">;
	/** The Harness clock. */
	now(): number;
	/**
	 * List the service's tools again, and install them (`relist` in `apps-listing.ts`). Never throws.
	 */
	follow(): Promise<void>;
};

/** Why a publish asks, whatever its tool's mode, as the code its card says it by. */
type NewVersion = "approvalBecauseNewVersion" | "approvalBecauseNewVersionOwn";

/** Whom a call acts as, as plain data: a caller, or why nobody may make it. */
type ActsAs = AppsCaller | AppsRefusal;

/** When a call asks a person first, whatever its tool's mode says, and whom it acts as. */
export type AsksFirst = {
	/** The code of the reason its card gives; `undefined` for a call that goes as its mode says. */
	because: (args: unknown, id: ConversationId, context: Context) => Promise<NewVersion | undefined>;
	/** Whom the call would act as now, as plain data that whoever asks gives back below. */
	actsAs: (args: unknown, id: ConversationId) => Promise<ActsAs>;
	/** Whether two of those are one: a yes lets the call go as whom it was asked about alone. */
	same: (asked: unknown, now: unknown) => boolean;
	/** Told just before the call runs with `args`: it acts as `as`, what `actsAs` said when it was let go. */
	goesAs: (args: unknown, as: unknown) => void;
};

/** Whose token a call goes with, as a key: the family's account's for one refused. */
const keyOf = (caller: ActsAs) => callerKey("refused" in caller ? FAMILY_CALLER : caller);

export function appsCalls(deps: AppsCallsDeps) {
	const { lists, reach, sharing, accounts } = deps;
	const { callerOf, callerNow, goesAs } = deps.callers;
	const { refresh, refreshBoth, forget } = lists;

	/** The service's tools and the apps read again, after a call named a tool the service no longer has. */
	const readAgain = remembered(deps.now, TOOLS_READ_AGAIN_MS, async () => {
		await Promise.all([deps.follow(), refresh()]);
	});

	/**
	 * A new version of an app that holds data waits for a person's yes: a program of `build_app` that publishes an app
	 * the service's list, asked now, says is published already, or any that publishes when it cannot say. The card says
	 * whose data it is: the person's for an app of theirs that the family does not have, the family's for any other.
	 */
	async function newVersion(args: unknown, id: ConversationId): Promise<NewVersion | undefined> {
		if (!publishes(args)) {
			return undefined;
		}
		const app = stringArgument(args, "app");
		if (app === undefined) {
			return "approvalBecauseNewVersion";
		}
		try {
			// As the account that builds it, the family's for one of its apps named from a private conversation: its own
			// apps are the ones a publish gives a new version. A call nobody may make runs nothing, so it asks nobody: it is
			// refused when it goes. But one refused because the family's list cannot tell now whether it names one of the
			// family's apps may go as the family's account once the list reads, so it asks first.
			const caller = await callerOf(id, APP_BUILD_TOOL, args);
			if ("refused" in caller) {
				return caller.why === "unread" ? "approvalBecauseNewVersion" : undefined;
			}
			const listed = await reach.reached(caller);
			if (listed === undefined) {
				return "approvalBecauseNewVersion";
			}
			// A name alone is the account's own app of that name.
			const own = listed.find((row) => row.own === true && sameApp(row.app, app));
			if (own === undefined) {
				return undefined;
			}
			return "person" in caller && !(await sharing.sharedApps()).has(own.app)
				? "approvalBecauseNewVersionOwn"
				: "approvalBecauseNewVersion";
		} catch (error) {
			console.error("asking the family's apps service about an app to publish failed; the publish asks first", error);
			return "approvalBecauseNewVersion";
		}
	}

	/**
	 * How a publish asks: whom it acts as is what `callerOf` says, a refusal included, so that a yes never lets one go
	 * that nobody may make. One refused now counts as the family's account's for the yes, since it names a family app.
	 */
	const publishing: AsksFirst = {
		because: newVersion,
		actsAs: (args, id) => callerNow(id, APP_BUILD_TOOL, args),
		same: (asked, now) => keyOf(asked as ActsAs) === keyOf(now as ActsAs),
		goesAs: (args, as) => goesAs(args, Promise.resolve(as as ActsAs)),
	};

	/**
	 * The calls under way that publish an app first for person `person`, who shares what the assistant makes for them, by
	 * their arguments: `app` as the call names it.
	 */
	const firstPublishes = new WeakMap<object, { person: string; app: string }>();

	/**
	 * Before a call of `tool` with `args` in conversation `id` goes: a `build_app` of a person's own token that publishes
	 * an app they had not published is kept when they share what the assistant makes for them (`firstPublishes`), to be
	 * shared once it went.
	 */
	async function noteFirstPublish(tool: string, args: Record<string, unknown>, id: ConversationId): Promise<void> {
		const app = stringArgument(args, "app");
		if (tool !== APP_BUILD_TOOL || !publishes(args) || app === undefined || accounts === undefined) {
			return;
		}
		const caller = await callerOf(id, tool, args);
		if (!("person" in caller) || caller.scope !== "own") {
			return;
		}
		try {
			if (!(await accounts.sharesMade(caller.person))) {
				return;
			}
			const listed = await reach.reached(caller);
			if (listed !== undefined && !listed.some((row) => row.own === true && sameApp(row.app, app))) {
				firstPublishes.set(args, { person: caller.person, app });
			}
		} catch (error) {
			console.error("reading whether an app is published already failed; it is not shared from the start", error);
		}
	}

	/**
	 * The app a `delete_app` with `args` deleted, as person `person` or as the family's account when there is none, gone
	 * from the lists and from every person's hidden apps (`forget`): one named alone is the account's own. Never throws.
	 */
	async function forgetDeleted(args: unknown, person: string | undefined): Promise<void> {
		const app = stringArgument(args, "app");
		if (app === undefined) {
			return;
		}
		try {
			const login = person === undefined ? FAMILY_LOGIN : await accounts?.loginOf(person);
			await forget(ownerPart(app) === undefined ? `${login}/${app}` : app);
		} catch (error) {
			console.error("forgetting an app the assistant deleted failed; it may still be hidden from Mamilou", error);
		}
	}

	return {
		/**
		 * What the app adds around the model's calls of the family's apps service: a `build_app` that published, and a
		 * deletion, read the family's list again once they went, and the list of the person the call was for, so a new
		 * app is in the next request's prompt, and is shared with the family when the family's account made it, or its
		 * person said so (`apps-sharing.ts`), and a deleted one is forgotten. A call that names a tool the service no
		 * longer has reads its tools and the apps again, waiting a few seconds at most so the model's next step has them,
		 * and tells the model so; one that got no answer says the service could not be reached.
		 */
		hooks(): McpHooks {
			return {
				keepsScreen: isPanelTool,
				prepare: noteFirstPublish,
				settled: async (tool, args, result, id) => {
					if (result?.isError === true) {
						return;
					}
					// One that got no answer may have published its app all the same: the next read of their apps says.
					const first = firstPublishes.get(args);
					if (first !== undefined) {
						sharing.noteMade(first.person, first.app);
					}
					const deleted = tool === APP_DELETE_TOOL;
					if (result === undefined || !(deleted || (tool === APP_BUILD_TOOL && publishes(args)))) {
						return;
					}
					const caller = await callerOf(id, tool, args);
					const person = "person" in caller ? caller.person : undefined;
					if (deleted) {
						await forgetDeleted(args, person);
					}
					await refreshBoth(person);
				},
				failed: async (tool, failure) => {
					if (!failure.answered) {
						return unreachableText(deps.serviceName, failure);
					}
					if (!toolGone(tool, failure)) {
						return undefined;
					}
					return toolGoneText(deps.serviceName, tool, await settlesWithin(readAgain(), TOOLS_READ_WAIT_MS));
				},
			};
		},
		/**
		 * When a call of tool `name` asks first whatever its mode (`gate.ts`): a `build_app` that publishes a new version
		 * of an app that holds data.
		 */
		asksWhen(name: string): AsksFirst | undefined {
			return name === mcpToolName(FAMILY_APPS, APP_BUILD_TOOL) ? publishing : undefined;
		},
	};
}
