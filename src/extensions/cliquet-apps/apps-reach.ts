// How the app itself asks the family's apps service (`apps-service.ts`), beside the model's own calls, which go through
// the MCP bridge (`mcp.ts`): the service as installed now, what an answer of `list_apps` says, and why something could
// not be done, for the page that asked.

import type { CallToolResult } from "@earendil-works/pi-mcp";
import type { McpDirect } from "../../shared/mcp.ts";
import { cut, oneLine, visible } from "../../shared/text.ts";
import type { CatalogEntry } from "../connectors/catalog-model.ts";
import { type AppRow, namePart, objectOf, ownerPart } from "./apps-model.ts";
import { APPS_LIST_TOOL } from "./apps-service.ts";
import { type AppsCaller, callerKey, FAMILY_CALLER } from "./cliquet-accounts.ts";
import { FAMILY_GROUP } from "./cliquet-login.ts";

/** How much is read of each word of an app's. */
const DESCRIPTION_MAX = 300;
const NAME_MAX = 120;
/** An app as the service names it: its owner's login, then its name. */
const APP_ID = /^[^\s/]{1,60}\/[^\s/]{1,60}$/;

/**
 * An app a caller reaches, as `list_apps` gives it: its row, and the groups it comes to them through. An app of their
 * own comes through none, whichever group has it.
 */
export type ReachedApp = AppRow & { groups: string[] };

/** `value` as a line a reader sees whole, cut to `max`; `undefined` for anything but a string. */
function line(value: unknown, max: number): string | undefined {
	return typeof value === "string" ? oneLine(visible(value), max) : undefined;
}

/**
 * The app a list's `item` is, each of its words cleaned of what a reader cannot see and cut. `undefined` for anything
 * else, and for an app of the account's own that was never published: a draft, with no page and no role yet.
 */
function reachedApp(item: unknown): ReachedApp | undefined {
	const given = objectOf(item);
	const app = line(given?.app, NAME_MAX);
	if (given === undefined || app === undefined || !APP_ID.test(app) || given.published === false) {
		return undefined;
	}
	const problem = line(given.problem, DESCRIPTION_MAX);
	return {
		app,
		owner: line(given.owner, NAME_MAX) ?? ownerPart(app) ?? "",
		description: line(given.description, DESCRIPTION_MAX) ?? "",
		roles: listOf(given.roles).flatMap((role) => line(role, NAME_MAX) || []),
		...(problem === undefined || problem === "" ? {} : { problem }),
		// The service says whether an app is published only of the account's own.
		...(given.published === true ? { own: true as const } : {}),
		groups: listOf(given.groups).filter((group) => typeof group === "string"),
	};
}

/** `value` when it is a list; none otherwise. */
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * The apps an account reaches, from the answer of `list_apps`. The shares that wait for the account are not read:
 * nothing here makes one, nor accepts one. `undefined` for an answer that is an error or holds no list.
 */
export function reachedOf(result: CallToolResult): ReachedApp[] | undefined {
	const apps = objectOf(result.structuredContent)?.apps;
	if (result.isError === true || !Array.isArray(apps)) {
		return undefined;
	}
	return apps.flatMap((item) => reachedApp(item) ?? []);
}

/**
 * The roles app `row` declares now, as its owner's list gives them; `undefined` when it tells a problem in their place,
 * such as a new version still starting.
 */
export const declaredRoles = (row: AppRow): string[] | undefined =>
	row.problem !== undefined && row.roles.length === 0 ? undefined : row.roles;

/** Whether app `row` comes to its caller through the family's group: which of their own it has, only the group says. */
export const throughFamily = (row: ReachedApp) => row.groups.includes(FAMILY_GROUP);

/** Whether the app a call names is the screen's: by owner and name, or by name when either names no owner. */
export function sameApp(a: string, b: string): boolean {
	const [ownerA, ownerB] = [ownerPart(a.trim()), ownerPart(b.trim())];
	return (
		namePart(a.trim()) === namePart(b.trim()) && (ownerA === undefined || ownerB === undefined || ownerA === ownerB)
	);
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

/** Refuses `app` unless it is an app's id as the service names one, `owner/name`, which a page posted. */
export function checkedApp(app: string): void {
	if (!APP_ID.test(app) || app.length > NAME_MAX) {
		throw new AppsError("refused", "There is no such app.");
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
 * forgotten, so the next one asks again.
 */
export function remembered<T>(now: () => number, ttlMs: number, ask: () => Promise<T>): () => Promise<T> {
	let kept: { at: number; answer: Promise<T> } | undefined;
	return () => {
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
	};
}

/** The family's apps service as installed: how the app calls it itself, and its tools as last listed. */
export type AppsInstalled = { direct: McpDirect; tools: CatalogEntry["tools"] };

/** The family's apps service asked as the app itself, as `service` has it installed at each call. */
export function appsReach(service: () => AppsInstalled | undefined) {
	/** The service as installed now; AppsError when it is not. */
	function installed(): AppsInstalled {
		const now = service();
		if (now === undefined) {
			throw new AppsError("unreachable");
		}
		return now;
	}

	/** Whom a call goes as, for the service's connections: none for the family's account, its own. */
	const keyAs = (caller: AppsCaller) => ("family" in caller ? undefined : callerKey(caller));

	/** Call tool `name` with `args` as `caller`; AppsError when the service cannot be reached. */
	async function call(name: string, args: Record<string, unknown>, caller: AppsCaller): Promise<CallToolResult> {
		const { direct } = installed();
		try {
			return await direct.call(name, args, keyAs(caller));
		} catch (error) {
			console.error(`calling ${name} of the family's apps service failed`, error);
			throw new AppsError("unreachable");
		}
	}

	/**
	 * The apps `caller` reaches, as the service answers now (`reachedOf`). It rejects with the call's own failure, for a
	 * reader that says what follows from it.
	 */
	async function reached(caller: AppsCaller = FAMILY_CALLER): Promise<ReachedApp[] | undefined> {
		return reachedOf(await installed().direct.call(APPS_LIST_TOOL, {}, keyAs(caller)));
	}

	return { service, installed, call, reached };
}

export type AppsReach = ReturnType<typeof appsReach>;
