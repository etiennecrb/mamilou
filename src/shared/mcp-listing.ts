// What the app keeps of what an MCP server lists and says: cut and cleaned as notes are (`visible`), so nobody confirms
// or runs what they could not read.

import type { JsonObject } from "@earendil-works/pi-durable";
import type { Tool, ToolAnnotations } from "@earendil-works/pi-mcp";
import type { McpListing } from "./mcp.ts";
import { mcpToolName } from "./mcp-names.ts";
import { screenPageOf } from "./mcp-screens.ts";
import { cut, visible, visibleLine } from "./text.ts";

/** How much of a server's guidance, and of each tool's description, is kept. */
const GUIDANCE_MAX = 4_000;
const TOOL_DESCRIPTION_MAX = 1_000;
const TOOL_TITLE_MAX = 80;
/** The tools a listing may hold, and the size of a tool's schema, beyond which the server is refused. */
const LISTED_MAX = 200;
const SCHEMA_MAX = 20_000;
/** Longest `ui://` address of a tool's screens kept. */
const RESOURCE_URI_MAX = 300;

/** What a server says of a tool (MCP's annotations), as kept. */
export type Hints = {
	readOnlyHint?: boolean;
	destructiveHint?: boolean;
	idempotentHint?: boolean;
	openWorldHint?: boolean;
};

/** A tool as a server listed it, cleaned. */
export type ListedTool = {
	/** Its name on the server, which the model's name is made from (`mcpToolName`). */
	name: string;
	title?: string;
	description: string;
	inputSchema: JsonObject;
	annotations?: Hints;
	/** The `ui://` page that draws the tool's screens, when it shows one (MCP Apps' `_meta.ui.resourceUri`). */
	resourceUri?: string;
};

/** A listing that can't be kept: too large to read, or with no tool. */
export class ListingError extends Error {
	constructor(readonly problem: "tooLarge" | "noTools") {
		super(`listing: ${problem}`);
	}
}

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

/** A server's words, cleaned of what a reader cannot see and cut to `max`; `undefined` when they are none. */
function kept(text: unknown, max: number): string | undefined {
	const cleaned = cut(visible(typeof text === "string" ? text : "").trim(), max).trim();
	return cleaned === "" ? undefined : cleaned;
}

/**
 * The listing of the server the model knows as `server`, as the app keeps it: each tool's words cleaned and cut, beside
 * the tool as it was listed, and a name listed twice kept once. Throws a ListingError for one too large to read, or with
 * no tool.
 */
export function cleanListing(
	listing: McpListing,
	server: string,
): { tools: { tool: ListedTool; listed: Tool }[]; guidance?: string } {
	if (listing.tools.length > LISTED_MAX) {
		throw new ListingError("tooLarge");
	}
	// By the name the model calls a tool, which turns `.`, `-` and `/` into `_`: two names it makes one keep the first.
	const seen = new Set<string>();
	const tools: { tool: ListedTool; listed: Tool }[] = [];
	for (const listed of listing.tools) {
		const called = mcpToolName(server, listed.name);
		if (seen.has(called) || !/^[A-Za-z0-9_.\-/]{1,128}$/.test(listed.name)) {
			continue;
		}
		seen.add(called);
		if (JSON.stringify(listed.inputSchema ?? {}).length > SCHEMA_MAX) {
			throw new ListingError("tooLarge");
		}
		const title = kept(listed.title ?? listed.annotations?.title, TOOL_TITLE_MAX);
		const hints = hintsOf(listed.annotations);
		const resourceUri = resourceUriOf(listed);
		const tool: ListedTool = {
			name: listed.name,
			...(title === undefined ? {} : { title: visibleLine(title) }),
			description: kept(listed.description, TOOL_DESCRIPTION_MAX) ?? title ?? listed.name,
			// Only JSON comes from the server, which is what a schema is.
			inputSchema: cleanSchema(listed.inputSchema ?? { type: "object" }) as JsonObject,
			...(hints === undefined ? {} : { annotations: hints }),
			...(resourceUri === undefined ? {} : { resourceUri }),
		};
		tools.push({ tool, listed });
	}
	if (tools.length === 0) {
		throw new ListingError("noTools");
	}
	const guidance = kept(listing.instructions, GUIDANCE_MAX);
	return { tools, ...(guidance === undefined ? {} : { guidance }) };
}

/** A tool as it was kept, as the MCP bridge takes it. */
export function toolOf(tool: ListedTool): Tool {
	return {
		name: tool.name,
		...(tool.title === undefined ? {} : { title: tool.title }),
		description: tool.description,
		inputSchema: tool.inputSchema,
		...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
		...(tool.resourceUri === undefined ? {} : { _meta: { ui: { resourceUri: tool.resourceUri } } }),
	};
}
