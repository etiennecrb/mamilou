// How the app itself asks the family's apps service (`apps-service.ts`), beside the model's own calls, which go through
// the MCP bridge (`mcp.ts`): the endpoint as installed now, what an answer of `list_apps` says, and why something could
// not be done, for the page that asked.

import type { CallToolResult } from "@earendil-works/pi-mcp";
import { type AppRow, namePart, objectOf, ownerPart } from "./apps-model.ts";
import type { CatalogEntry } from "./catalog.ts";
import { type AppsCaller, callerKey, FAMILY_CALLER, FAMILY_GROUP } from "./cliquet-accounts.ts";
import type { McpDirect } from "./mcp.ts";
import { cut, oneLine, visible } from "./text.ts";

/** The most apps a list keeps, and how much of each word of theirs. */
const APPS_MAX = 100;
const DESCRIPTION_MAX = 300;
const NAME_MAX = 120;
/** An app as the service names it: its owner's login, then its name. */
const APP_ID = /^[^\s/]{1,60}\/[^\s/]{1,60}$/;

/** `value` as a line a reader sees whole, cut to `max`; `undefined` for anything but a string. */
function line(value: unknown, max: number): string | undefined {
	return typeof value === "string" ? oneLine(visible(value), max) : undefined;
}

/** The rows of a list of `list_apps`' structured content, those that are what they claim to be. */
function rowsOf<T>(value: unknown, row: (item: Record<string, unknown>) => T | undefined): T[] {
	if (!Array.isArray(value)) {
		return [];
	}
	return value
		.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
		.map(row)
		.filter((item): item is T => item !== undefined)
		.slice(0, APPS_MAX);
}

/** An answer of `list_apps`: the apps the account that asked reaches. */
export type Listing = { apps: AppRow[] };

/**
 * The apps an account reaches, from the answer of `list_apps`: each app's words cleaned of what a reader cannot see
 * and cut. An app of the account's own that was never published is a draft, with no page and no role yet: it is left
 * out until it is. The shares that wait for the account are not read: nothing here makes one, nor accepts one.
 * `undefined` for an answer that is an error or holds no list.
 */
export function listingOf(result: CallToolResult): Listing | undefined {
	const data = result.structuredContent;
	if (result.isError === true || typeof data !== "object" || data === null || Array.isArray(data)) {
		return undefined;
	}
	const { apps } = data as Record<string, unknown>;
	if (!Array.isArray(apps)) {
		return undefined;
	}
	const appOf = (item: Record<string, unknown>) => {
		const app = line(item.app, NAME_MAX);
		return app !== undefined && APP_ID.test(app) ? app : undefined;
	};
	return {
		apps: rowsOf(apps, (item): AppRow | undefined => {
			const app = appOf(item);
			// The service says whether an app is published only of the account's own.
			if (app === undefined || item.published === false) {
				return undefined;
			}
			const problem = line(item.problem, DESCRIPTION_MAX);
			return {
				app,
				owner: line(item.owner, NAME_MAX) ?? ownerPart(app) ?? "",
				description: line(item.description, DESCRIPTION_MAX) ?? "",
				roles: Array.isArray(item.roles)
					? item.roles.flatMap((role) => line(role, NAME_MAX) ?? []).filter((role) => role !== "")
					: [],
				...(problem === undefined || problem === "" ? {} : { problem }),
				...(item.published === true ? { own: true as const } : {}),
			};
		}),
	};
}

/** An app a caller reaches, as `list_apps` gives it: its row, and the groups it comes to them through. */
export type ReachedApp = AppRow & { groups: string[] };

/** The apps of an answer of `list_apps` (`listingOf`), each with the groups it comes through; `undefined` as there. */
export function reachedOf(result: CallToolResult): { apps: ReachedApp[] } | undefined {
	const listing = listingOf(result);
	if (listing === undefined) {
		return undefined;
	}
	const { apps } = result.structuredContent as { apps: unknown[] };
	const groups = new Map<string, string[]>();
	for (const item of apps) {
		const row = objectOf(item);
		if (typeof row?.app === "string" && Array.isArray(row.groups)) {
			groups.set(
				row.app,
				row.groups.filter((group): group is string => typeof group === "string"),
			);
		}
	}
	return { apps: listing.apps.map((row) => ({ ...row, groups: groups.get(row.app) ?? [] })) };
}

/** Whether the family's group has app `row`. */
export const inFamily = (row: ReachedApp) => row.groups.includes(FAMILY_GROUP);

/** Whether the app a call names is the screen's: by owner and name, or by name when either names no owner. */
export function sameApp(a: string, b: string): boolean {
	const [ownerA, ownerB] = [ownerPart(a.trim()), ownerPart(b.trim())];
	return (
		namePart(a.trim()) === namePart(b.trim()) && (ownerA === undefined || ownerB === undefined || ownerA === ownerB)
	);
}

/** Refuses `app` unless it is an app's id as the service names one, `owner/name`, which a page posted. */
export function checkedApp(app: string): void {
	if (!APP_ID.test(app) || app.length > NAME_MAX) {
		throw new AppsError("refused", "There is no such app.");
	}
}

/**
 * A refusal of the family's apps service, with its words as the service wrote them, or why it could not be asked:
 * `barred` when the owner turned building off for the person, which deleting an app needs.
 */
export class AppsError extends Error {
	constructor(
		readonly reason: "unreachable" | "notOwn" | "barred" | "refused",
		readonly text?: string,
	) {
		super(text ?? `apps: ${reason}`);
	}
}

/** The text of a result, as the service wrote it, cleaned of what a reader cannot see and cut. */
export function textOf(result: CallToolResult): string {
	const text = result.content
		.flatMap((block) => (block.type === "text" ? [block.text] : []))
		.join("\n")
		.trim();
	return cut(visible(text), 1_000);
}

/**
 * An answer asked of the service at most once every `ttlMs`, which those who come meanwhile share. A failed ask is
 * forgotten, so the next one asks again; `forget` drops the answer kept.
 */
export function remembered<T>(now: () => number, ttlMs: number, ask: () => Promise<T>) {
	let kept: { at: number; answer: Promise<T> } | undefined;
	return {
		get(): Promise<T> {
			if (kept === undefined || kept.at <= now() - ttlMs) {
				const entry = { at: now(), answer: ask() };
				kept = entry;
				entry.answer.catch(() => {
					if (kept === entry) {
						kept = undefined;
					}
				});
			}
			return kept.answer;
		},
		forget(): void {
			kept = undefined;
		},
	};
}

/** Whom the app's own call acts as, for the service's connections: none for the family's account, its own. */
export const keyAs = (caller: AppsCaller) => ("family" in caller ? undefined : callerKey(caller));

/** The family's apps service as installed: its entry, and how the app calls it itself. */
export type AppsServerInstalled = {
	entry: Pick<CatalogEntry, "id"> & Partial<Pick<CatalogEntry, "tools">>;
	direct: McpDirect;
};

/** The family's apps service asked as the app itself, through its endpoint as `service` has it installed now. */
export function appsReach(service: () => { endpoint: AppsServerInstalled } | undefined) {
	/** The family's endpoint as installed now, when there is one. */
	const endpoint = () => service()?.endpoint;

	/** The family's endpoint as installed now; AppsError when there is none. */
	function endpointNow(): AppsServerInstalled {
		const installed = endpoint();
		if (installed === undefined) {
			throw new AppsError("unreachable");
		}
		return installed;
	}

	/**
	 * Call tool `name` of the family's `server` as the app itself, as `caller`, the family's account by default;
	 * AppsError when it cannot be reached.
	 */
	async function direct(
		server: AppsServerInstalled,
		name: string,
		args: Record<string, unknown>,
		caller: AppsCaller = FAMILY_CALLER,
	): Promise<CallToolResult> {
		try {
			return await server.direct.call(name, args, keyAs(caller));
		} catch (error) {
			console.error(`calling ${name} of the family's apps service failed`, error);
			throw new AppsError("unreachable");
		}
	}

	return { endpoint, endpointNow, direct };
}

export type AppsReach = ReturnType<typeof appsReach>;
