// What the app adds around the model's calls of the family's apps service, whose tools it offers as the service wrote
// them: a new version of an app that holds data asks first, a first publish is shared with the family when its person
// said so, the lists are read again after a publish or a deletion, and a call of a tool that is gone, or that got no
// answer, says so.

import type { ConversationId } from "@earendil-works/pi-durable";
import { JSON_RPC_ERROR_CODES } from "@earendil-works/pi-mcp";
import { APPS_SERVICE } from "../i18n.ts";
import type { AppsLists } from "./apps-lists.ts";
import { namePart, stringArgument } from "./apps-model.ts";
import { type AppsReach, inFamily, keyAs, type Listing, listingOf, remembered, sameApp } from "./apps-reach.ts";
import { APP_BUILD_TOOL, APP_DELETE_TOOL, APPS_LIST_TOOL, isPanelTool } from "./apps-service.ts";
import type { AppsSharing } from "./apps-sharing.ts";
import { type AppsCaller, type CliquetAccounts, FAMILY_CALLER } from "./cliquet-accounts.ts";
import { type McpFailure, type McpHooks, mcpToolName } from "./mcp.ts";
import type { AskWhen } from "./modes.ts";

/**
 * Whether a `build_app` program may publish the app: it names `publish` at all, as `builder.publish(…)` does, or a
 * program that reaches it another way. A program that only mentions it waits on a card too: that costs a tap, and a
 * publish that went without one could cost the family's data.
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
function toolGoneText(tool: string, read: boolean): string {
	const tools = read
		? "its tools changed, and were read again: go on with the tools you are offered from your next step"
		: "its tools changed, and are being read again: try again in a moment, with the tools you are offered then";
	return `${APPS_SERVICE} answered, but it no longer has the tool ${tool}: ${tools}. ${APPS_SERVICE} is up, so this is not an outage.`;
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
function unreachableText(failure: McpFailure): string {
	return `${APPS_SERVICE} could not be reached, or did not answer in time (${failure.text}). If the call made a change, it may or may not have been made: look in the app before you make it again.`;
}

type AppsCallsDeps = {
	lists: Pick<AppsLists, "refresh" | "refreshPerson" | "familyDraft">;
	reach: AppsReach;
	sharing: Pick<AppsSharing, "loginOf" | "ownApp" | "shareRow">;
	/** Who shares what the assistant makes for them, in the deployment's Cliquet; none without one. */
	accounts: Pick<CliquetAccounts, "sharesMade"> | undefined;
	/**
	 * Whom a call of tool `tool` (the service's name) with `args` in conversation `id` acts as (`app-callers.ts`), or
	 * why nobody may make it. Without it, every call is the family's account's.
	 */
	callerOf?(id: ConversationId, tool: string, args: unknown): Promise<AppsCaller | { refused: string }>;
	/** The Harness clock. */
	now(): number;
	/**
	 * List the service's tools again, as the connector host follows them (`relist` in `connector-host.ts`). Never
	 * throws.
	 */
	follow?(): Promise<void>;
};

export function appsCalls(deps: AppsCallsDeps) {
	const { lists, reach, sharing, accounts } = deps;
	const { refresh, refreshPerson, familyDraft } = lists;
	const { direct, endpointNow } = reach;
	const { loginOf, ownApp, shareRow } = sharing;

	/** The service's tools and the apps read again, after a call named a tool the service no longer has. */
	const readAgain = remembered(deps.now, TOOLS_READ_AGAIN_MS, async () => {
		await Promise.all([deps.follow?.(), refresh()]);
	});

	/**
	 * A new version of an app that holds data waits for a person's yes: a program of `build_app` that publishes an app
	 * the service's list, asked now, says is published already, or any that publishes when it cannot say.
	 */
	const newVersion: AskWhen = async (args, id) => {
		if (!publishes(args)) {
			return undefined;
		}
		const app = stringArgument(args, "app");
		if (app === undefined) {
			return "approvalBecauseNewVersion";
		}
		const endpoint = reach.endpoint();
		let listed: Listing | undefined;
		try {
			// As the account that builds it, the family's for one of its apps named from a private conversation: its own
			// apps are the ones a publish gives a new version. A call nobody may make runs nothing, so it asks nobody: it is
			// refused when it goes. But one refused because the family's list cannot tell now whether it names one of the
			// family's apps may go as the family's account once the list reads, so it asks first.
			const caller = (await deps.callerOf?.(id, APP_BUILD_TOOL, args)) ?? FAMILY_CALLER;
			if ("refused" in caller) {
				return (await familyDraft(APP_BUILD_TOOL, args)) === null ? "approvalBecauseNewVersion" : undefined;
			}
			listed =
				endpoint === undefined ? undefined : listingOf(await endpoint.direct.call(APPS_LIST_TOOL, {}, keyAs(caller)));
		} catch (error) {
			console.error("asking the family's apps service which apps are published failed; the publish asks first", error);
		}
		if (listed === undefined) {
			return "approvalBecauseNewVersion";
		}
		// A name alone is the account's own app of that name.
		const own = listed.apps.find((row) => row.own === true && sameApp(row.app, app));
		return own === undefined ? undefined : "approvalBecauseNewVersion";
	};

	/**
	 * The `build_app` calls of a person's own token that publish an app they had not published, by the arguments sent,
	 * for a person who shares what the assistant makes for them from the start: once published, it is shared.
	 */
	const firstPublishes = new WeakMap<object, { person: string; app: string }>();

	/**
	 * Note the call of `tool` in conversation `id` that is about to go with `args`, when it is a first publish to share
	 * once it went (`firstPublishes`); the arguments to send, a copy then.
	 */
	async function noteFirstPublish(
		tool: string,
		args: Record<string, unknown>,
		id: ConversationId,
	): Promise<Record<string, unknown>> {
		const app = stringArgument(args, "app");
		if (tool !== APP_BUILD_TOOL || !publishes(args) || app === undefined || accounts === undefined) {
			return args;
		}
		const caller = await deps.callerOf?.(id, tool, args);
		if (caller === undefined || !("person" in caller) || caller.scope !== "own") {
			return args;
		}
		try {
			if (!(await accounts.sharesMade(caller.person))) {
				return args;
			}
			const listed = listingOf(await direct(endpointNow(), APPS_LIST_TOOL, {}, caller));
			if (listed === undefined || listed.apps.some((row) => row.own === true && sameApp(row.app, app))) {
				return args;
			}
		} catch (error) {
			console.error("reading whether an app is published already failed; it is not shared from the start", error);
			return args;
		}
		const sent = { ...args };
		firstPublishes.set(sent, { person: caller.person, app });
		return sent;
	}

	/** Share the app a first publish (`firstPublishes`) sent with `sent` made, once it went. Never throws. */
	async function shareFirstPublish(sent: Record<string, unknown>): Promise<void> {
		const first = firstPublishes.get(sent);
		if (first === undefined) {
			return;
		}
		try {
			const login = await loginOf(first.person);
			const { row } = await ownApp(first.person, `${login}/${namePart(first.app)}`);
			if (!inFamily(row)) {
				await shareRow(row, login, { person: first.person, scope: "own" });
			}
		} catch (error) {
			console.error("sharing an app the assistant made with the family from the start failed", error);
		}
	}

	return {
		/**
		 * What the app adds around the model's calls of the family's apps service: a `build_app` that published, and a
		 * deletion, read the family's list again once they went, and the list of the person the call was for, so a new
		 * app is in the next request's prompt and one the family's account made is shared with the family; a person's
		 * first publish of an app is shared with the family when they said so. A call that names a tool the service no
		 * longer has reads its tools and the apps again, waiting a few seconds at most so the model's next step has them,
		 * and tells the model so; one that got no answer says the service could not be reached.
		 */
		hooks(): McpHooks {
			return {
				keepsScreen: isPanelTool,
				prepare: noteFirstPublish,
				settled: async (tool, args, result, id) => {
					if (result.isError !== true && ((tool === APP_BUILD_TOOL && publishes(args)) || tool === APP_DELETE_TOOL)) {
						await shareFirstPublish(args);
						const caller = await deps.callerOf?.(id, tool, args);
						await Promise.all([
							refresh(),
							caller !== undefined && "person" in caller ? refreshPerson(caller.person) : undefined,
						]);
					}
				},
				failed: async (tool, failure) => {
					if (!failure.answered) {
						return unreachableText(failure);
					}
					if (!toolGone(tool, failure)) {
						return undefined;
					}
					return toolGoneText(tool, await settlesWithin(readAgain.get(), TOOLS_READ_WAIT_MS));
				},
			};
		},
		/**
		 * When a call of tool `name` asks first whatever its mode (`modes.ts`): a `build_app` that publishes a new version
		 * of an app that holds data.
		 */
		asksWhen(name: string): AskWhen | undefined {
			const endpoint = reach.endpoint();
			return endpoint !== undefined && name === mcpToolName(endpoint.entry.id, APP_BUILD_TOOL) ? newVersion : undefined;
		},
	};
}
