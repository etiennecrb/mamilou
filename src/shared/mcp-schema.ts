// The parameters of an MCP server's tool, as the model's provider takes them.

import type { Tool } from "@earendil-works/pi-mcp";
import { unsafe } from "@earendil-works/pi-schema";

/** A reference to one of the schema's own definitions: `#/$defs/<name>` or `#/definitions/<name>`. */
const LOCAL_REF = /^#\/(?:\$defs|definitions)\/([^/]+)$/;

function recordOf(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** The objects a schema may hold with its references written out: past them, one keeps only its own keywords. */
const INLINED_MAX = 10_000;

/**
 * `schema` with each reference to one of `definitions` replaced by the definition itself. pi-ai sends a tool's
 * `properties` and `required` without the `$defs` beside them, so a reference left in points nowhere and the provider
 * refuses the whole request, as Google's Maps tools showed. A reference the definitions cannot answer, or one inside
 * its own definition, keeps only its own keywords rather than expanding forever; so does one past INLINED_MAX, since
 * definitions that each name the next one twice double at every level.
 */
function withoutRefs(schema: unknown, definitions: Readonly<Record<string, unknown>>): Record<string, unknown> {
	let objects = 0;
	const inline = (node: unknown, open: readonly string[]): unknown => {
		if (Array.isArray(node)) {
			return node.map((item) => inline(item, open));
		}
		if (typeof node !== "object" || node === null) {
			return node;
		}
		objects += 1;
		const { $ref, ...rest } = node as Record<string, unknown>;
		const siblings = Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, inline(value, open)]));
		const name = typeof $ref === "string" ? LOCAL_REF.exec($ref)?.[1] : undefined;
		if (name === undefined) {
			// Not a local reference: a remote one, or a property that happens to be named `$ref`.
			return $ref === undefined ? siblings : { $ref: inline($ref, open), ...siblings };
		}
		const definition = definitions[name];
		if (definition === undefined || open.includes(name) || objects >= INLINED_MAX) {
			return siblings;
		}
		// The reference's own keywords, such as its description, are more specific than the shared definition's.
		return { ...recordOf(inline(definition, [...open, name])), ...siblings };
	};
	return recordOf(inline(schema, []));
}

/**
 * The tool's schema as one self-contained object: definitions inlined, and the `type` and `properties` that argument
 * validation expects on an object schema, which MCP servers may omit.
 */
export function parametersOf(tool: Tool) {
	const { $defs, definitions, ...schema } = tool.inputSchema ?? {};
	const inlined = withoutRefs(schema, { ...recordOf(definitions), ...recordOf($defs) });
	return unsafe<Record<string, unknown>>({
		...inlined,
		type: inlined.type ?? "object",
		...(inlined.properties === undefined ? { properties: {} } : {}),
	});
}
