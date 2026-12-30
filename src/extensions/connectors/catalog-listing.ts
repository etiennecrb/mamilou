// How the catalog reads a connector's server, and what it keeps of what the server lists and says, for the owner's
// review: cleaned (`cleanListing`), with a mode proposed for each tool, and, for one read again, what changed. The interface asks it whether a tool takes an address, so it reaches no configuration.

import type { Tool } from "@earendil-works/pi-mcp";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import type { McpListing } from "../../shared/mcp.ts";
import { PersonalKeyError, SignInHeldError } from "../../shared/mcp-auth.ts";
import { refusalIn } from "../../shared/mcp-failures.ts";
import { cleanListing, ListingError } from "../../shared/mcp-listing.ts";
import { mcpToolName } from "../../shared/mcp-names.ts";
import {
	type CatalogEntry,
	CatalogError,
	type CatalogKey,
	type CatalogProblem,
	type CatalogTool,
	type PersonalKey,
	type Review,
	type ReviewChanges,
} from "./catalog-model.ts";
import type { ConnectorsNeeds, Proposal } from "./connectors-needs.ts";

/**
 * Whether a tool takes an address, by its schema's property names: Always would give up the guard's judgment of where
 * it goes.
 */
export function takesAddress(schema: unknown): boolean {
	if (Array.isArray(schema)) {
		return schema.some(takesAddress);
	}
	if (typeof schema !== "object" || schema === null) {
		return false;
	}
	const { properties } = schema as { properties?: unknown };
	const named =
		typeof properties === "object" &&
		properties !== null &&
		Object.keys(properties).some((name) => /url|uri|link|address|href/i.test(name));
	// However deep: an object or a list of them inside the arguments.
	return named || Object.values(schema).some(takesAddress);
}

/**
 * Whether tool `tool` is for a screen alone (MCP Apps' `_meta.ui.visibility` lists no `"model"`), as an outside
 * Cliquet's `screen_call` is: a visibility missing or not a list says nothing.
 */
function screenOnly(tool: Pick<Tool, "_meta">): boolean {
	const ui = tool._meta?.ui;
	const visibility = typeof ui === "object" && ui !== null ? (ui as { visibility?: unknown }).visibility : undefined;
	return Array.isArray(visibility) && !visibility.includes("model");
}

/**
 * The mode a tool starts in, from what the server says of it: read-only goes, unless it takes an address, which the
 * guard judges as Exa's page fetch; destructive asks; anything else is judged. Never for its place in the server's
 * list: a large server's tools are found by search, not sent at every request (`tool-search.ts`). That is the server's
 * word, so the owner confirms it.
 */
function proposedMode(tool: Tool, handsOutAccess: ConnectorsNeeds["handsOutAccess"]): Proposal {
	// A tool that hands out access to an account is never the model's to call; nor is one only a screen may call, and an
	// added connector's screens are never drawn.
	if (handsOutAccess(tool.name) || screenOnly(tool)) {
		return "never";
	}
	if (tool.annotations?.readOnlyHint === true && !takesAddress(tool.inputSchema)) {
		return "always";
	}
	return tool.annotations?.destructiveHint === true ? "ask" : "auto";
}

/** What a review keeps of a server's listing, and the mode proposed for each tool, by the name the model calls it by. */
export type Reviewed = Pick<Review, "tools" | "guidance"> & { proposed: Record<string, Proposal> };

/**
 * The listing of connector `id`'s server as the review keeps it (`cleanListing`), with a mode proposed for each tool,
 * Never for one that `handsOutAccess`. Throws a CatalogError for a listing too large to review, or one with no tool.
 */
export function reviewed(listing: McpListing, id: string, handsOutAccess: ConnectorsNeeds["handsOutAccess"]): Reviewed {
	try {
		const { tools, ...said } = cleanListing(listing, id);
		return {
			tools: tools.map(({ tool }) => tool),
			...said,
			proposed: Object.fromEntries(
				tools.map(({ listed }) => [mcpToolName(id, listed.name), proposedMode(listed, handsOutAccess)]),
			),
		};
	} catch (error) {
		throw error instanceof ListingError ? new CatalogError(error.problem) : error;
	}
}

/** What differs between a connector's stored tools and guidance and a new reading. */
export function changesOf(entry: CatalogEntry, next: Pick<Review, "tools" | "guidance">): ReviewChanges {
	const names = (tools: readonly CatalogTool[]) => new Set(tools.map((tool) => tool.name));
	const before = names(entry.tools);
	const after = names(next.tools);
	const same = (a: CatalogTool, b: CatalogTool) =>
		a.description === b.description &&
		a.title === b.title &&
		// Whether a tool draws screens, not with which page: the service names a page by its content, and the app reads
		// the one it names now (`screensPage` in `apps-screens.ts`), so a new version of it is no change to review.
		(a.resourceUri === undefined) === (b.resourceUri === undefined) &&
		JSON.stringify(a.inputSchema) === JSON.stringify(b.inputSchema) &&
		// What the server says a call does, which its mode was proposed from.
		JSON.stringify(a.annotations ?? {}) === JSON.stringify(b.annotations ?? {});
	return {
		added: next.tools.filter((tool) => !before.has(tool.name)).map((tool) => tool.name),
		removed: entry.tools.filter((tool) => !after.has(tool.name)).map((tool) => tool.name),
		changed: next.tools
			.filter((tool) => {
				const old = entry.tools.find((listed) => listed.name === tool.name);
				return old !== undefined && !same(old, tool);
			})
			.map((tool) => tool.name),
		guidance: (entry.guidance ?? "") !== (next.guidance ?? ""),
	};
}

/**
 * How a server is read: with a key of the family's or none; as a person who signed in to it, the owner reading it for
 * its review (`review`); with a person's own key, just typed and not kept yet (`typed`); or as a person's connection to
 * catalog connector `id` as it is kept, their sign-in or their key (`own`).
 */
export type ReadAs =
	| { key?: CatalogKey }
	| { signIn: { person: string; review?: string } }
	| { typed: PersonalKey & { value: string } }
	| { own: string };

/**
 * Connects to the server at `address` for connector `id`, as `as` says, once: what it lists and says. A person's own
 * key that is gone or refused throws a PersonalKeyError; the one they keep is forgotten once the server refuses it with
 * a 401 and on a connection of its own too.
 */
export type ServerRead = (address: string, as: ReadAs, id: string) => Promise<McpListing>;

/** The refusal of a server read as `as` that refused `what` (`refusalIn`): a sign-in, a key, or whoever has neither. */
function refusalOf(as: ReadAs, what: "key" | "access"): CatalogProblem {
	if ("own" in as && what === "key") {
		// Their key stays kept: only a 401 forgets one.
		return "keyHeld";
	}
	if ("signIn" in as || "own" in as) {
		return "signInRefused";
	}
	return "typed" in as || as.key !== undefined ? "keyRefused" : "refused";
}

/** Reads a server as `read` does, with a CatalogError when it cannot be reached or listed. */
export function serverReader(read: ServerRead): ServerRead {
	return async (address, as, id) => {
		try {
			return await read(address, as, id);
		} catch (error) {
			if (error instanceof CatalogError) {
				throw error;
			}
			// Read with a sign-in that still holds, which the server refused all the same (its renewal failed for now,
			// say): they try again later, not connect it.
			if (error instanceof SignInHeldError) {
				throw new CatalogError("signInRefused");
			}
			// Read as the owner's own connection, a sign-in that ended, or none, or no key kept: they connect it in
			// Settings first. Read for a review, with the sign-in they just made for it: the server refused it.
			if (error instanceof McpOAuthAuthorizationRequiredError) {
				throw new CatalogError("signIn" in as ? "signInRefused" : "notConnected");
			}
			// A key typed, or the owner's own that the server refused on a connection of its own too, forgotten now: they
			// type it again. Their own that is kept, refused for this read only maybe: they try again later. None: they
			// connect it in Settings first.
			if (error instanceof PersonalKeyError) {
				const problems = { gone: "notConnected", refused: "keyRefused", held: "keyHeld" } as const;
				throw new CatalogError(problems[error.outcome]);
			}
			console.error(`reading the MCP server at ${new URL(address).host} for the catalog failed`, error);
			const refused = refusalIn(error);
			throw new CatalogError(refused === undefined ? "unreachable" : refusalOf(as, refused));
		}
	};
}
