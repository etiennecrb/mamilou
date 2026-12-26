// The app's own connectors: how each is reached, the extensions that go with it, and the pages' copy for it and its
// tools. The connectors (`src/extensions/connectors`) are given them (`builtInConnectors`), beside those the owner adds.
//
// The interface reads this module, so it reaches no configuration.

import { APPS_BUILDER_EXTENSION, APPS_EXTENSION, FAMILY_APPS } from "../extensions/cliquet-apps/apps-service.ts";
import { builtInServer, type ConnectorView, connectorExtensions } from "../extensions/connectors/connector-model.ts";
import type { BuiltInConnector } from "../extensions/connectors/connectors-needs.ts";
import { type MessageKey, TOOL_LABEL_KEYS, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { mcpExtensionName } from "../shared/mcp-names.ts";

/** The deployment's own keys for the connectors reached with one, which one the owner types takes the place of. */
export type ConnectorKeys = { readonly exaApiKey?: string; readonly googleMapsApiKey?: string };

/** The family calendar's connector, whose tools are the app's own but which a conversation may go without. */
export const CALENDAR = "calendar";

/** A connector's line: what the connectors are given of it, its keys by name, and the pages' copy. */
type Line = Omit<BuiltInConnector, "mcp" | "account" | "brings" | "tools"> & {
	/** Its name and its sentence, in Settings and the composer's +. */
	label: MessageKey;
	about: MessageKey;
	mcp: (Omit<NonNullable<BuiltInConnector["mcp"]>, "key"> & { key: keyof ConnectorKeys }) | undefined;
	/** The interface's names for its tools, by the name the model calls them by. */
	tools: Readonly<Record<string, MessageKey>>;
};

/**
 * The connectors, in the order Settings and the composer list them. Adding one is a line here, the copy of its label,
 * sentence and tools in `i18n.ts`, and its icon in `ConnectorIcon` (`ui/icons.tsx`); an MCP server whose key is set is
 * connected (`connector-host.ts`).
 */
const LINES: readonly Line[] = [
	{
		id: "web",
		label: "connectorWeb",
		about: "connectorWebAbout",
		mcp: { server: "exa", url: "https://mcp.exa.ai/mcp", header: "x-api-key", key: "exaApiKey" },
		server: undefined,
		extensions: [],
		tools: {
			mcp__exa__web_search_exa: "toolWebSearch",
			mcp__exa__web_fetch_exa: "toolWebFetch",
			mcp__exa__agent_run: "toolWebResearch",
		},
	},
	{
		id: "maps",
		label: "connectorMaps",
		about: "connectorMapsAbout",
		// Google's Maps Grounding Lite: places, weather and routes. `show_map`, drawn with the Embed key, goes with it.
		mcp: {
			server: "maps",
			url: "https://mapstools.googleapis.com/mcp",
			header: "x-goog-api-key",
			key: "googleMapsApiKey",
		},
		server: undefined,
		extensions: ["maps"],
		tools: {
			mcp__maps__search_places: "toolMapsPlaces",
			mcp__maps__lookup_weather: "toolMapsWeather",
			mcp__maps__compute_routes: "toolMapsRoute",
			mcp__maps__resolve_names: "toolMapsLocate",
			mcp__maps__resolve_maps_urls: "toolMapsLinks",
			show_map: "toolShowMap",
		},
	},
	{
		id: CALENDAR,
		label: "connectorCalendar",
		about: "connectorCalendarAbout",
		mcp: undefined,
		server: undefined,
		extensions: ["calendar"],
		tools: {
			calendar_events: "toolCalendarEvents",
			calendar_create: "toolCalendarCreate",
			calendar_update: "toolCalendarUpdate",
			calendar_delete: "toolCalendarDelete",
		},
	},
	{
		// There only when the deployment has a Cliquet of its own (`apps-listing.ts`); its tools follow what the service
		// lists, and are named by the model or from their arguments.
		id: FAMILY_APPS,
		label: "connectorApps",
		about: "connectorAppsAbout",
		mcp: undefined,
		server: FAMILY_APPS,
		extensions: [APPS_EXTENSION],
		tools: {},
	},
];

/**
 * The app's connectors as the connectors take them: with the deployment's `keys`, whether it has the family's calendar
 * (`calendar`), and whether a conversation was given the family apps' builder (`builderGiven`).
 */
export function builtInConnectors({
	keys,
	calendar,
	builderGiven,
}: {
	keys: ConnectorKeys;
	calendar: boolean;
	builderGiven: BuiltInConnector["brings"][number]["given"];
}): BuiltInConnector[] {
	return LINES.map(({ id, mcp, server, extensions, tools }) => ({
		id,
		mcp: mcp === undefined ? undefined : { ...mcp, key: keys[mcp.key] },
		account: id === CALENDAR ? { deployed: calendar } : undefined,
		server,
		extensions,
		brings: id === FAMILY_APPS ? [{ extension: APPS_BUILDER_EXTENSION, given: builderGiven }] : [],
		tools: Object.keys(tools),
	}));
}

/** Connector `id`'s line, for what does not depend on the deployment. */
const lineOf = (id: string): Line | undefined => LINES.find((listed) => listed.id === id);

/** The names of connector `id`'s extensions: its MCP server's, then the app's own that go with it. */
export function extensionsOf(id: string): string[] {
	const line = lineOf(id);
	return line === undefined ? [] : connectorExtensions(line);
}

/** The name of connector `id`'s MCP server's extension, when it has one. */
export function serverExtensionOf(id: string): string | undefined {
	const line = lineOf(id);
	const server = line === undefined ? undefined : builtInServer(line);
	return server === undefined ? undefined : mcpExtensionName(server);
}

/**
 * The interface's copy for tool `name`: the app's own (`TOOL_LABEL_KEYS`), or a connector's. `undefined` for a tool
 * neither names: the model names a built-in connector's (`tool-labels.ts`), and one the owner added brings its names.
 */
export function toolLabelKey(name: string): MessageKey | undefined {
	if (Object.hasOwn(TOOL_LABEL_KEYS, name)) {
		return TOOL_LABEL_KEYS[name];
	}
	for (const { tools } of LINES) {
		if (Object.hasOwn(tools, name)) {
			return tools[name];
		}
	}
	return undefined;
}

/**
 * Connector `view`'s name and sentence in `language`: the interface's copy, or the owner's own words. A built-in one
 * goes by its id if the interface has no copy for it.
 */
export function connectorCopy(language: Language, view: ConnectorView): { label: string; about: string } {
	if (!view.builtIn) {
		return view;
	}
	const line = lineOf(view.id);
	return line === undefined
		? { label: view.id, about: "" }
		: { label: t(language, line.label), about: t(language, line.about) };
}
