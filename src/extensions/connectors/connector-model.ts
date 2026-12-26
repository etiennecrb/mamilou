// The connectors as the app keeps them and the interface reads them: the built-in ones, each person's choices and
// modes, how each person connected those that are each person's, what a conversation was allowed or given, and a
// connector as Settings and the composer show it. The catalog of the ones the owner added is in `catalog-model.ts`, and
// what a conversation runs with in `connectors.ts`. The interface reads this module, so it reaches no configuration:
// the keys come in through `ConnectorKeys`.

import { defineDoc, type Tx } from "@earendil-works/pi-durable";
import { type MessageKey, TOOL_LABEL_KEYS, t } from "../../i18n.ts";
import type { Language } from "../../shared/language.ts";
import { mcpExtensionName } from "../../shared/mcp-names.ts";
import { type Sealed, sameSealed } from "../../shared/seal.ts";
import { plain } from "../../shared/stored.ts";
import { APPS_BUILDER_EXTENSION, APPS_EXTENSION, FAMILY_APPS } from "../cliquet-apps/apps-service.ts";
import type { CatalogEntry, Mode, PersonalKey } from "./catalog-model.ts";

/** The deployment's keys the built-in MCP connectors take, by the name `config.ts` gives them. */
type ConnectorKeys = { readonly exaApiKey?: string; readonly googleMapsApiKey?: string };

/** A remote MCP server, reached with a key of the family's sent in one header. */
type McpAddress = {
	/** Namespace of its tools (`mcp__<server>__…`) and its extension (`mcp-<server>`): fixed, transcripts name it. */
	server: string;
	url: string;
	/** The header the key goes in. */
	header: string;
	/** Where the key is read from. */
	key: keyof ConnectorKeys;
};

export type BuiltInConnector = {
	/** What a person's choice and a conversation's switch are kept under: fixed, since they name it. */
	id: string;
	/** Its name and its sentence, in Settings and the composer's +. */
	label: MessageKey;
	about: MessageKey;
	/** Its MCP server, reached with a key; absent for the family calendar, whose tools are the app's own. */
	mcp?: McpAddress;
	/**
	 * Its MCP server's name, for one the app reaches by its own configuration, with no key: the family's apps service,
	 * which is built from what it lists (`apps-listing.ts`).
	 */
	server?: string;
	/** Its extensions beside its MCP server's, by name: the app's own tools that go with it. */
	extensions?: readonly string[];
	/**
	 * The extensions a skill brings into a conversation, which it has only while the connector is on there: the family
	 * apps' builder, once the conversation makes an app (`apps-making.ts`).
	 */
	brings?: readonly string[];
	/** The interface's names for its tools, by the name the model calls them by. */
	tools: Readonly<Record<string, MessageKey>>;
};

/**
 * The built-in connectors, in the order Settings and the composer list them. Adding one is a line here, the copy of its
 * label, sentence and tools in `i18n.ts`, and its icon in `ConnectorIcon` (`ui/icons.tsx`); the app connects an MCP
 * server whose key is set (`connector-host.ts`).
 */
export const BUILT_IN_CONNECTORS: readonly BuiltInConnector[] = [
	{
		id: "web",
		label: "connectorWeb",
		about: "connectorWebAbout",
		mcp: { server: "exa", url: "https://mcp.exa.ai/mcp", header: "x-api-key", key: "exaApiKey" },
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
		id: "calendar",
		label: "connectorCalendar",
		about: "connectorCalendarAbout",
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
		server: FAMILY_APPS,
		extensions: [APPS_EXTENSION],
		brings: [APPS_BUILDER_EXTENSION],
		tools: {},
	},
];

/**
 * The name of the extension that searches the added connectors' tools (`tool-search.ts`), after which what the
 * connectors store is named: fixed, conversations store it.
 */
export const TOOL_SEARCH_EXTENSION = "connectors";

/** Built-in connector `connector`'s MCP server's name, when it has one. */
export function builtInServer(connector: BuiltInConnector): string | undefined {
	return connector.mcp?.server ?? connector.server;
}

/**
 * Whether built-in connector `connector` is set up with a key, which the owner may type: an MCP server's, or the
 * calendar's.
 */
export function takesKey(connector: BuiltInConnector): boolean {
	return connector.mcp !== undefined || connector.id === "calendar";
}

/** The name of connector `id`'s MCP server's extension, when it has one. */
export function connectorServerExtension(id: string): string | undefined {
	const connector = BUILT_IN_CONNECTORS.find((listed) => listed.id === id);
	const server = connector === undefined ? undefined : builtInServer(connector);
	return server === undefined ? undefined : mcpExtensionName(server);
}

/** The names of connector `id`'s extensions: its MCP server's, then the app's own that go with it. */
export function connectorExtensions(id: string): string[] {
	const server = connectorServerExtension(id);
	const own = BUILT_IN_CONNECTORS.find((listed) => listed.id === id)?.extensions ?? [];
	return [...(server === undefined ? [] : [server]), ...own];
}

/**
 * The interface's copy for tool `name`: the app's own (`TOOL_LABEL_KEYS`), or a connector's. `undefined` for a tool
 * neither names: the model names a built-in connector's (`tool-labels.ts`), and one the owner added brings its names.
 */
export function toolLabelKey(name: string): MessageKey | undefined {
	if (Object.hasOwn(TOOL_LABEL_KEYS, name)) {
		return TOOL_LABEL_KEYS[name];
	}
	for (const connector of BUILT_IN_CONNECTORS) {
		if (Object.hasOwn(connector.tools, name)) {
			return connector.tools[name];
		}
	}
	return undefined;
}

/**
 * Each person's choices in Settings, by address:
 * - `people`, by connector: on or off. A connector they never set has the catalog's default.
 * - `modes`, for a connector each person's, by connector then by the name the model calls its tool by: the mode they
 *   set for themselves, which only makes the owner's stricter (`modes.ts`). Kept when they disconnect, forgotten with
 *   the connector (`forgetOwnModes`). Added beside the switches, with no new version: a deployment from before it
 *   ignores it.
 */
type ConnectionsData = {
	people: Record<string, Record<string, boolean>>;
	modes?: Record<string, Record<string, Record<string, Mode>>>;
};

/** A few switches, changed now and then: every change is stored whole. */
export const Connections = defineDoc<ConnectionsData>({
	kind: "connectors.choices",
	version: 1,
	scope: "session",
	initial: () => ({ people: {} }),
	checkpointWhen: () => true,
});

/** The mode `person` set for themselves on tool `tool` of connector `connector`, each person's, when they set one. */
export function ownModeIn(
	doc: ConnectionsData | undefined,
	person: string,
	connector: string,
	tool: string,
): Mode | undefined {
	const set = doc?.modes?.[person]?.[connector];
	return set !== undefined && Object.hasOwn(set, tool) ? set[tool] : undefined;
}

/** Inside `tx`, forget the modes everyone set for themselves on connector `connector`'s tools: it was removed. */
export async function forgetOwnModes(tx: Tx, connector: string): Promise<void> {
	const doc = await tx.doc(Connections);
	for (const theirs of Object.values(doc.modes ?? {})) {
		delete theirs[connector];
	}
}

/**
 * How each person connected the connectors that are each person's, and the other tokens Mamilou keeps:
 * - `people`, by address then connector, one way each (`Connection`): what a sign-in keeps (its tokens), which
 *   `signin.ts` writes, or the key they typed (`key`), which `keepPersonalKey` writes and `forgetPersonalKey` forgets
 *   once its server refuses it at a call and on a connection of its own too; sealed with CONNECTOR_KEY, and whether it
 *   holds a token now, which a key always does. A key typed replaces a sign-in, and a sign-in begun a key;
 * - `pending`, the sign-ins under way, by their OAuth state: whose, for which connector, its PKCE verifier (sealed),
 *   from when, and the review it is for when the owner signs in to read a server;
 * - `cliquet`, the tokens of the accounts Mamilou keeps in the deployment's Cliquet, by login then scope, sealed with
 *   CONNECTOR_KEY, which `cliquet-tokens.ts` alone writes.
 * Apart from the switches, so a token's refresh rewrites no one's choices.
 */
export type SignInsData = {
	people: Record<string, Record<string, Connection>>;
	pending: Record<string, { person: string; connector: string; review?: string; verifier: Sealed; at: number }>;
	cliquet?: Record<string, Record<string, Sealed>>;
};

/**
 * A person's connection to a connector that is each person's: a sign-in's state, sealed for its sign-in
 * (`signInPurpose`), or with `key`, the key they typed, sealed for them (`personalKeyPurpose`).
 */
export type Connection = { sealed: Sealed; connected: boolean; key?: true };

export const SignInsDoc = defineDoc<SignInsData>({
	kind: "connectors.credentials",
	version: 1,
	scope: "session",
	initial: () => ({ people: {}, pending: {} }),
	checkpointWhen: () => true,
});

/**
 * The key `person` typed for `connector`, sealed, when their connection to it is one: `undefined` for a sign-in or
 * none.
 */
export function personalKeyIn(doc: SignInsData | undefined, person: string, connector: string): Sealed | undefined {
	const kept = doc?.people[person]?.[connector];
	return kept?.key === true ? kept.sealed : undefined;
}

/**
 * Whether `person` is connected to `connector` now: with their key, or a sign-in that holds a token, though it may have
 * expired. Not one who never connected it or disconnected, nor a sign-in begun and never finished, or one that ended.
 */
export function connectedIn(doc: SignInsData | undefined, person: string, connector: string): boolean {
	return doc?.people[person]?.[connector]?.connected === true;
}

/** Inside `tx`, keep `sealed`, the key `person` typed for `connector`, as their connection to it, in place of any. */
export async function keepPersonalKey(tx: Tx, person: string, connector: string, sealed: Sealed): Promise<void> {
	const doc = await tx.doc(SignInsDoc);
	doc.people[person] = { ...doc.people[person], [connector]: { sealed, connected: true, key: true } };
}

/**
 * Inside `tx`, forget `sealed`, the key `person` typed for `connector`, which its server refused, on a connection of
 * its own too, while it is still their connection to it: a key typed or a sign-in made since stays. Returns whether
 * they are still connected to it.
 */
export async function forgetPersonalKey(tx: Tx, person: string, connector: string, sealed: Sealed): Promise<boolean> {
	const theirs = (await tx.doc(SignInsDoc)).people[person];
	const kept = theirs?.[connector];
	// Each seal is its own: a key typed or a sign-in made since never matches this one.
	if (kept !== undefined && sameSealed(kept.sealed, sealed)) {
		delete theirs?.[connector];
		return false;
	}
	return kept?.connected === true;
}

/**
 * Inside the commit that removes `person`, who left the family (`leaving.ts`): forget their switches, the modes they
 * set for themselves, their sign-ins and their keys, and their sign-ins under way, which can then no longer be
 * finished. Returns the connections it forgot, by connector, sealed as they were: once the commit is stored, their
 * sign-ins are revoked (`revokeForgotten` in `signin.ts`) and their connections closed (`McpServer.drop`). Both
 * documents are stored whole at every change, so no older revision keeps a token. Run again, it changes nothing and
 * returns none. The Cliquet tokens, kept by login, are `cliquet-leaving.ts`'s to forget (`forgetCliquetTokens`). It
 * reads and writes documents only, so it goes anywhere in its commit.
 */
export async function forgetConnectionsOf(tx: Tx, person: string): Promise<Record<string, Connection>> {
	const signIns = await tx.doc(SignInsDoc);
	const forgotten = plain(signIns.people[person] ?? {});
	if (Object.hasOwn(signIns.people, person)) {
		delete signIns.people[person];
	}
	for (const [state, pending] of Object.entries(signIns.pending)) {
		if (pending.person === person) {
			delete signIns.pending[state];
		}
	}
	const choices = await tx.doc(Connections);
	if (Object.hasOwn(choices.people, person)) {
		delete choices.people[person];
	}
	if (choices.modes !== undefined && Object.hasOwn(choices.modes, person)) {
		delete choices.modes[person];
	}
	return forgotten;
}

/** Inside `tx`, forget the tokens kept for `login`, whose account in the deployment's Cliquet is deleted or will be. */
export async function forgetCliquetTokens(tx: Tx, login: string): Promise<void> {
	delete (await tx.doc(SignInsDoc)).cliquet?.[login];
}

/** Who allowed something in a conversation, by their address, and when. */
export type Allowance = { by: string; at: number };

/**
 * What a conversation was allowed or given, which a fork keeps:
 * - `connectors`, its own switches, on or off whatever its person chooses. Only a switch someone turned there is kept,
 *   so a person's later choice reaches the others.
 * - `tools`, the tools on Ask a person allowed for the rest of the conversation, by name (`modes.ts`).
 * - `held`, the calls the app held for approval, by call id: their tool and their arguments as the tool received them,
 *   which only the app writes, so a card's answer can only allow a call that was really held.
 * - `calls`, the held calls a person allowed once, by call id, until the model makes the same call again.
 * - `brought`, the extensions a skill brought into it, by name, which it has while their connector is on: the family's
 *   builder, once it makes an app (`apps-making.ts`).
 */
type AllowedData = {
	connectors: Record<string, boolean>;
	brought?: string[];
	tools?: Record<string, Allowance>;
	held?: Record<string, HeldCall>;
	calls?: Record<string, Allowance & HeldCall>;
};

/**
 * A call held for approval: its tool, its arguments as one string (`argumentsKey` in `modes.ts`), whether auto mode or
 * a condition of the call asked (`auto`), whose card allows that call only, and whom it would act as (`as`, `AskWhen`),
 * as whom alone the answer lets it go; none for a call that acts as nobody in particular.
 */
type HeldCall = { tool: string; arguments: string; auto?: boolean; as?: string };

export const Allowed = defineDoc<AllowedData>({
	kind: "connectors.allowed",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ connectors: {} }),
	checkpointWhen: () => true,
});

/**
 * Whether a conversation has connector `id`: its own switch, else its person's choice, else the catalog's default
 * (`fallback`).
 */
export function connectorOn(
	id: string,
	own: AllowedData | undefined,
	choices: ConnectionsData | undefined,
	person: string,
	fallback = true,
): boolean {
	const switched = own?.connectors;
	if (switched !== undefined && Object.hasOwn(switched, id)) {
		return switched[id] === true;
	}
	const chosen = choices?.people[person];
	return chosen !== undefined && Object.hasOwn(chosen, id) ? chosen[id] === true : fallback;
}

/**
 * A connector as the interface names it: a built-in one by the interface's copy, one the owner added by the words they
 * gave it, which are never translated.
 */
export type ConnectorView =
	| { id: string; builtIn: true; label: MessageKey; about: MessageKey }
	| { id: string; builtIn: false; label: string; about: string };

/**
 * How each person connects a connector that is each person's: with their own sign-in, with a key of their own in the
 * header the owner named, after the word the owner named, or either way.
 */
export type PersonalWays = { signIn: boolean; key?: PersonalKey };

/**
 * Whether catalog connector `entry`, or a review of one, is each person's: they sign in, or type a key of their own.
 */
export function isPersonal(entry: Pick<CatalogEntry, "signIn" | "personalKey">): boolean {
	return entry.signIn !== undefined || entry.personalKey !== undefined;
}

/** How each person connects catalog connector `entry`, as `{ personal }`; nothing for one that is the family's. */
export function personalOf(entry: Pick<CatalogEntry, "signIn" | "personalKey">): { personal?: PersonalWays } {
	if (!isPersonal(entry)) {
		return {};
	}
	const key = entry.personalKey;
	return { personal: { signIn: entry.signIn !== undefined, ...(key === undefined ? {} : { key }) } };
}

/** A connector as Settings shows it: whether it is set up, and the person's choice. */
export type ConnectorSetting = {
	connector: ConnectorView;
	available: boolean;
	on: boolean;
	/**
	 * For a connector each person's: the ways it offers, and how this person connected it, by their sign-in or their
	 * key, when they did. Until then, Settings offers to connect it, not a switch. Absent for the family's.
	 */
	personal?: PersonalWays & { connected?: "signIn" | "key" };
};

/** A connector's switch as the composer's + shows it: what the conversation, or the draft, has. */
export type ConnectorSwitch = { connector: ConnectorView; on: boolean };

/** Connector `view`'s name and sentence in `language`: the interface's copy, or the owner's own words. */
export function connectorCopy(language: Language, view: ConnectorView): { label: string; about: string } {
	return view.builtIn ? { label: t(language, view.label), about: t(language, view.about) } : view;
}

/** Built-in connector `connector` as the interface names it. */
export function builtInView(connector: BuiltInConnector): ConnectorView {
	return { id: connector.id, builtIn: true, label: connector.label, about: connector.about };
}
