// The names an MCP server's tools and extension go by, from the server's own: the model calls its tools by them, and
// conversations name its extension.

import { createHash } from "node:crypto";

/** Provider tool names stay within this many characters of `[A-Za-z0-9_]`. */
const MAX_TOOL_NAME = 64;

/** `mcp__<server>__<tool>`, sanitized like pi's own MCP bridge, with a hash suffix when the name is too long. */
export function mcpToolName(server: string, tool: string): string {
	const name = `mcp__${server}__${tool}`.replace(/[^A-Za-z0-9_]/g, "_");
	if (name.length <= MAX_TOOL_NAME) {
		return name;
	}
	const hash = createHash("sha256").update(`${server}\0${tool}`).digest("hex").slice(0, 8);
	return `${name.slice(0, MAX_TOOL_NAME - hash.length - 1)}_${hash}`;
}

/** The name of MCP server `server`'s extension, which a conversation removes when its connector is off. */
export function mcpExtensionName(server: string): string {
	return `mcp-${server}`;
}
