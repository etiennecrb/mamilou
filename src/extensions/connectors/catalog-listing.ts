// How the catalog reads a connector's server, and what it keeps of what the server lists and says, for the owner's
// review: cut and cleaned as notes are (`visible`), with a mode proposed for each tool, and, for one read again, what
// changed. The interface asks it whether a tool takes an address, so it reaches no configuration.

import type { JsonObject } from "@earendil-works/pi-durable";
import type { Tool, ToolAnnotations } from "@earendil-works/pi-mcp";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import type { McpListing } from "../../shared/mcp.ts";
import { PersonalKeyError, SignInHeldError } from "../../shared/mcp-auth.ts";
import { mcpToolName } from "../../shared/mcp-names.ts";
import { screenPageOf } from "../../shared/mcp-screens.ts";
import { cut, visible, visibleLine } from "../../shared/text.ts";
import { ACCESS_TOOLS } from "../cliquet-apps/apps-service.ts";
import {
	type CatalogEntry,
	CatalogError,
	type CatalogKey,
	type CatalogTool,
	type Hints,
	type Mode,
	type PersonalKey,
	type Review,
	type ReviewChanges,
} from "./catalog-model.ts";

/** How much of a server's guidance, and of each tool's description, is kept. */
const GUIDANCE_MAX = 4_000;
const TOOL_DESCRIPTION_MAX = 1_000;
const TOOL_TITLE_MAX = 80;
/** The tools a listing may hold, and the size of a tool's schema, beyond which the server is refused. */
const LISTED_MAX = 200;
const SCHEMA_MAX = 20_000;

/** Longest `ui://` address of a tool's screens kept. */
const RESOURCE_URI_MAX = 300;

/** The `ui://` page tool `tool` names for its screens, when it names one that is short and has nothing hidden. */
export function resourceUriOf(tool: Tool): string | undefined {
	const uri = screenPageOf(tool);
	return uri !== undefined && uri.length <= RESOURCE_URI_MAX && visibleLine(uri) === uri ? uri : undefined;
}

/** The annotations of `tool` that are what they claim to be. */
function hintsOf(annotations: ToolAnnotations | undefined): Hints | undefined {
	const hints: Hints = {};
	for (const name of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const) {
		// A server may send `null` for what it says nothing of.
		const hint = annotations?.[name];
		if (typeof hint === "boolean") {
			hints[name] = hint;
		}
	}
	return Object.keys(hints).length === 0 ? undefined : hints;
}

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
 * A server's schema as stored and sent to the model: JSON, each string cleaned of what a reader cannot see and cut, so
 * a property's description cannot hide what the owner did not read.
 */
function cleanSchema(value: unknown): JsonObject[string] {
	if (Array.isArray(value)) {
		return value.map(cleanSchema);
	}
	if (typeof value === "string") {
		return cut(visible(value), TOOL_DESCRIPTION_MAX);
	}
	if (typeof value === "object" && value !== null) {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cleanSchema(item)]));
	}
	return typeof value === "number" || typeof value === "boolean" ? value : null;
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
function proposedMode(tool: Tool): Mode {
	// A tool that hands out access to an account, as an added Cliquet's do, is never the model's to call; nor is one
	// only a screen may call, and an added connector's screens are never drawn.
	if (ACCESS_TOOLS.has(tool.name) || screenOnly(tool)) {
		return "never";
	}
	if (tool.annotations?.readOnlyHint === true && !takesAddress(tool.inputSchema)) {
		return "always";
	}
	return tool.annotations?.destructiveHint === true ? "ask" : "auto";
}

/** A server's words, cleaned of what a reader cannot see and cut to `max`; `undefined` when they are none. */
function kept(text: unknown, max: number): string | undefined {
	const cleaned = cut(visible(typeof text === "string" ? text : "").trim(), max).trim();
	return cleaned === "" ? undefined : cleaned;
}

/**
 * A server's listing as the review keeps it: each tool's words cleaned and cut, a name listed twice kept once, and the
 * modes `before` gave the tools a connector already had, a mode proposed for the others. Throws a CatalogError for a
 * listing too large to review, or one with no tool.
 */
export function reviewed(
	listing: McpListing,
	id: string,
	before?: readonly Pick<CatalogTool, "name" | "mode">[],
): Pick<Review, "tools" | "guidance"> {
	if (listing.tools.length > LISTED_MAX) {
		throw new CatalogError("tooLarge");
	}
	// By the name the model calls a tool, which turns `.`, `-` and `/` into `_`: two names it makes one keep the first.
	const seen = new Set<string>();
	const tools: CatalogTool[] = [];
	for (const tool of listing.tools) {
		const called = mcpToolName(id, tool.name);
		if (seen.has(called) || !/^[A-Za-z0-9_.\-/]{1,128}$/.test(tool.name)) {
			continue;
		}
		seen.add(called);
		if (JSON.stringify(tool.inputSchema ?? {}).length > SCHEMA_MAX) {
			throw new CatalogError("tooLarge");
		}
		const title = kept(tool.title ?? tool.annotations?.title, TOOL_TITLE_MAX);
		const hints = hintsOf(tool.annotations);
		const mode = before?.find((listed) => listed.name === tool.name)?.mode ?? proposedMode(tool);
		const resourceUri = resourceUriOf(tool);
		tools.push({
			name: tool.name,
			...(title === undefined ? {} : { title: visibleLine(title) }),
			description: kept(tool.description, TOOL_DESCRIPTION_MAX) ?? title ?? tool.name,
			// Only JSON comes from the server, which is what a schema is.
			inputSchema: cleanSchema(tool.inputSchema ?? { type: "object" }) as JsonObject,
			...(hints === undefined ? {} : { annotations: hints }),
			...(resourceUri === undefined ? {} : { resourceUri }),
			mode,
		});
	}
	if (tools.length === 0) {
		throw new CatalogError("noTools");
	}
	const guidance = kept(listing.instructions, GUIDANCE_MAX);
	return { tools, ...(guidance === undefined ? {} : { guidance }) };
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

/** A stored tool as the MCP bridge takes it. */
export function toolOf(tool: CatalogTool): Tool {
	return {
		name: tool.name,
		...(tool.title === undefined ? {} : { title: tool.title }),
		description: tool.description,
		inputSchema: tool.inputSchema,
		...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
		...(tool.resourceUri === undefined ? {} : { _meta: { ui: { resourceUri: tool.resourceUri } } }),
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
			throw new CatalogError("unreachable");
		}
	};
}
