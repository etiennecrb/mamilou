// The screens an MCP server's tools draw (MCP Apps): the page a tool names for its own, and the one kept with a call.

import type { JsonObject } from "@earendil-works/pi-durable";
import type { CallToolResult, Tool } from "@earendil-works/pi-mcp";

/** The `ui://` page a tool names to draw its screens (MCP Apps' `_meta.ui.resourceUri`), when it names one. */
export function screenPageOf(tool: Pick<Tool, "_meta">): string | undefined {
	const ui = tool._meta?.ui;
	const uri = typeof ui === "object" && ui !== null ? (ui as { resourceUri?: unknown }).resourceUri : undefined;
	return typeof uri === "string" && uri.startsWith("ui://") ? uri : undefined;
}

/**
 * The longest result of a screen kept with its call, as JSON: a panel's few fields, with the draft's list of data files
 * the upload panel shows, never an app's data.
 */
const KEPT_SCREEN_MAX = 128 * 1024;

/**
 * A screen kept with its call: the `ui://` page that draws it, the structured result it was handed, and whom the call
 * acted as (`as`), for a server each of whose callers has a connection of their own (`Callers`).
 */
export type KeptScreen = { page: string; result: JsonObject; as?: string };

/** The screen a call's `details` kept (`keptScreen`), when they kept one whole; `undefined` otherwise. */
export function keptScreenOf(details: unknown): KeptScreen | undefined {
	const panel = (details as { panel?: unknown } | undefined)?.panel as Partial<KeptScreen> | undefined;
	const result = panel?.result;
	return typeof panel?.page === "string" &&
		panel.page.startsWith("ui://") &&
		typeof result === "object" &&
		result !== null &&
		!Array.isArray(result)
		? {
				page: panel.page,
				result: result as JsonObject,
				...(typeof panel.as === "string" ? { as: panel.as } : {}),
			}
		: undefined;
}

/** The screen `tool`'s call as `as` showed, to keep with it, when it is short enough; `undefined` otherwise. */
export function keptScreen(
	tool: Pick<Tool, "_meta">,
	result: CallToolResult,
	as: string | undefined,
): KeptScreen | undefined {
	const page = screenPageOf(tool);
	const structured = result.structuredContent;
	if (page === undefined || typeof structured !== "object" || structured === null || Array.isArray(structured)) {
		return undefined;
	}
	// Parsed again from its JSON: the transcript keeps JSON only.
	const json = JSON.stringify(structured);
	return json.length > KEPT_SCREEN_MAX
		? undefined
		: { page, result: JSON.parse(json) as JsonObject, ...(as === undefined ? {} : { as }) };
}
