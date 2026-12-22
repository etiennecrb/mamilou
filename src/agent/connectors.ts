// Connectors: the services beyond the app a conversation can reach, each switched on or off. The built-in ones are a
// line each in BUILT_IN_CONNECTORS: Exa's and Google Maps' MCP servers, the family calendar, whose tools are the app's
// own (`google-calendar.ts`) but which a person may want a conversation without all the same, and the family's apps in
// the deployment's own Cliquet (`apps-service.ts`). The others are the MCP servers the owner added to the catalog
// (`catalog.ts`).
//
// A connector is on or off at three levels, and the nearest wins: a conversation's own switch, in the composer's +,
// then its person's choice in Settings, then the catalog's default, which the owner sets; on when none said. A
// conversation's person is its owner, a shared one's too, and a scheduled run's the schedule's owner (`runConversation`
// in `scheduled-runs.ts`). Before each message the conversation's agent is set to what that gives, so a person's later
// choice reaches the conversations they already started, except where one has a switch of its own. A conversation that
// has a connector off has its extensions removed from its `pi.agent` (`extensions: { add, remove }`), as one without
// the library has the library's (`takesLibraryAway`): its tools leave the next request, and the prompt's sections that
// speak of them with them (`tools.ts`), while the transcript keeps the calls already made. A tool of a connector each
// person's that its person turned off for themselves (`modes.ts`) leaves only the tools offered to the model
// (`modelTools: { remove }`).
//
// The tools of a connector the owner added are deferred (`mcp.ts`): no request holds them until the conversation's
// search found them (`tool-search.ts`), which Pi Durable records in the same filter (`modelTools: { add }`). The
// search's extension is in a conversation while it has such a connector on with a tool the search may find: one neither
// on the owner's Never nor turned off by its person. A found tool stays found while its connector is off, so switching
// it back on offers it again.
//
// The interface reads this module, so it reaches no configuration: the keys come in through `ConnectorKeys`.

import type { Context } from "@earendil-works/chord/context";
import {
	type AgentChange,
	AgentDoc,
	type AgentState,
	type ConversationId,
	configure,
	defineDoc,
	type Extension,
	type Harness,
	type ToolRegistration,
	type Tx,
} from "@earendil-works/pi-durable";
import { type Language, type MessageKey, TOOL_LABEL_KEYS, t } from "../i18n.ts";
import { APPS_BUILDER_EXTENSION, APPS_EXTENSION, FAMILY_APPS } from "./apps-service.ts";
import type { CatalogEntry, CatalogState, Mode, PersonalKey } from "./catalog-model.ts";
import { type Sealed, sameSealed } from "./seal.ts";
import { plain } from "./text.ts";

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
		extensions: ["map"],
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
 * The name of the extension that searches the added connectors' tools (`tool-search.ts`), Pi Durable's own: fixed,
 * conversations name it.
 */
export const TOOL_SEARCH_EXTENSION = "tool-search";

/** The name of MCP server `server`'s extension, which a conversation removes when its connector is off. */
export function mcpExtensionName(server: string): string {
	return `mcp-${server}`;
}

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
	kind: "app.connections",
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
type SignInsData = {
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
	kind: "app.sign-ins",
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
 * Inside the commit that removes `person`, who left the family (`removePerson` in `agent.ts`): forget their switches,
 * the modes they set for themselves, their sign-ins and their keys, and their sign-ins under way, which can then no
 * longer be finished. Returns the connections it forgot, by connector, sealed as they were: once the commit is stored,
 * their sign-ins are revoked (`revokeForgotten` in `signin.ts`) and their connections closed (`McpServer.drop`). Both
 * documents are stored whole at every change, so no older revision keeps a token. Run again, it changes nothing and
 * returns none. The Cliquet tokens, kept by login, are `cliquet-leaving.ts`'s to forget. It reads and writes
 * documents only, so it goes anywhere in its commit.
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
	kind: "app.allowed",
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

/** Every connector in the order Settings lists them: the built-in ones, then the catalog's, with their default. */
function listedOf(state: CatalogState | undefined): Listed[] {
	return [
		...BUILT_IN_CONNECTORS.map((connector) => ({
			view: builtInView(connector),
			extensions: connectorExtensions(connector.id),
			brought: [...(connector.brings ?? [])],
			fallback: state?.builtIn[connector.id]?.on ?? true,
			// One that takes no key is set up by the deployment alone: until it is, there is nothing to show of it.
			shownUnset: takesKey(connector),
		})),
		...Object.values(state?.entries ?? {}).map((entry) => ({
			view: { id: entry.id, builtIn: false as const, label: entry.label, about: entry.sentence },
			extensions: [mcpExtensionName(entry.id)],
			brought: [],
			fallback: entry.on,
			...personalOf(entry),
			shownUnset: true,
		})),
	];
}

/**
 * A connector as the list gives it: how it is named, its extensions, those a skill brings into a conversation, its
 * default, how each person connects it when it is each person's, and whether Settings shows it while it is not set up.
 */
type Listed = {
	view: ConnectorView;
	extensions: string[];
	brought: string[];
	fallback: boolean;
	personal?: PersonalWays;
	shownUnset: boolean;
};

/** How `person` connected connector `id`, when they did. */
function connectedBy(signIns: SignInsData | undefined, person: string, id: string): { connected?: "signIn" | "key" } {
	if (!connectedIn(signIns, person, id)) {
		return {};
	}
	return { connected: personalKeyIn(signIns, person, id) === undefined ? "signIn" : "key" };
}

/**
 * The selection change that gives a conversation each extension of `wanted` or takes it away, keeping every other
 * choice it stored, a scheduled run's extension and the library's switch among them: one in the host's default list
 * (`defaults`) is removed when off, any other added when on. `undefined` when the stored selection already says so,
 * since a change costs the prompt's cache.
 */
export function reselect(
	stored: AgentState["extensions"] | null | undefined,
	wanted: ReadonlyMap<Extension, boolean>,
	defaults: ReadonlySet<string>,
	byName: (name: string) => Extension | undefined,
): AgentChange["extensions"] | undefined {
	// The app stores only edits of the host's selection, never a list of its own.
	if (Array.isArray(stored)) {
		return undefined;
	}
	const before = { add: stored?.add ?? [], remove: stored?.remove ?? [] };
	let add = [...before.add];
	let remove = [...before.remove];
	for (const [extension, on] of wanted) {
		const name = extension.name;
		if (defaults.has(name)) {
			remove = on ? remove.filter((listed) => listed !== name) : [...new Set([...remove, name])];
		} else {
			add = on ? [...new Set([...add, name])] : add.filter((listed) => listed !== name);
		}
	}
	const same = (a: readonly string[], b: readonly string[]) =>
		a.length === b.length && a.every((name, i) => name === b[i]);
	if (same(add, before.add) && same(remove, before.remove)) {
		return undefined;
	}
	return add.length === 0 && remove.length === 0
		? null
		: { add: installedOf(add, byName), remove: installedOf(remove, byName) };
}

/**
 * The filter of the tools a conversation offers the model that leaves out `hidden`, and only them, keeping the tools a
 * search loaded (its `add`, which Pi Durable writes), by name: one whose connector is off now is offered again once it
 * is back on. `null` for no filter, and `undefined` when the stored one already says so, since a change costs the
 * prompt's cache.
 */
function hiding(
	stored: AgentState["modelTools"] | null | undefined,
	hidden: readonly ToolRegistration[],
): { remove?: string[]; add?: string[] } | null | undefined {
	// The app never stores a list of its own.
	if (Array.isArray(stored)) {
		return undefined;
	}
	const before = new Set(stored?.remove ?? []);
	if (before.size === hidden.length && hidden.every((tool) => before.has(tool.name))) {
		return undefined;
	}
	const add = [...(stored?.add ?? [])];
	if (hidden.length === 0 && add.length === 0) {
		return null;
	}
	return {
		...(hidden.length === 0 ? {} : { remove: hidden.map((tool) => tool.name) }),
		...(add.length === 0 ? {} : { add }),
	};
}

/** The extensions of `names` that are installed, in order. */
function installedOf(names: readonly string[], byName: (name: string) => Extension | undefined): Extension[] {
	return names.map(byName).filter((extension): extension is Extension => extension !== undefined);
}

/** What the connectors are given to work with: the open Harness and its registry, and whose a conversation is. */
type ConnectorDeps = {
	harness: Harness;
	context: Context;
	/** Every installed extension by name: a connector none of whose extensions is installed is not set up. */
	byName: (name: string) => Extension | undefined;
	/** The names of the host's default extensions now, which a conversation removes; it adds any other. */
	defaults: () => ReadonlySet<string>;
	/** The catalog as it is now: the connectors the owner added, and the defaults they set. */
	catalog: () => CatalogState | undefined;
	/** Tool `name`'s mode as the owner set it (`modeIn` in `modes.ts`): no search finds one on Never. */
	mode(name: string): Mode;
	/** Inside `tx`, whether conversation `id` is shared with the family. */
	isShared(tx: Tx, id: ConversationId): Promise<boolean>;
	/**
	 * Whose conversation `id` is, the person its connectors follow, and whether it is shared with the family, where no
	 * one's sign-in or key goes. Given a `reader`, throws NotYours unless they read it.
	 */
	audienceOf(id: ConversationId, reader?: string): Promise<{ owner: string; shared: boolean }>;
};

/** The connectors: a person's choices, a conversation's switches, and what a conversation runs with. */
export function connectors(deps: ConnectorDeps) {
	const { harness, context, byName, defaults, audienceOf } = deps;

	/** Each set-up connector, with its installed extensions and its default, in the list's order. */
	const installed = () =>
		listedOf(deps.catalog()).flatMap(({ view, extensions, brought, fallback, personal }) => {
			const present = installedOf(extensions, byName);
			return present.length === 0
				? []
				: [{ connector: view, extensions: present, brought: installedOf(brought, byName), fallback, personal }];
		});

	/**
	 * The connectors `person`'s conversations can have: every one set up, but one each person's only once they connected
	 * it, and never in a shared conversation, where nobody's own sign-in or key may go.
	 */
	const offered = (
		listed: ReturnType<typeof installed>,
		signIns: SignInsData | undefined,
		person: string,
		shared: boolean,
	) =>
		listed.filter(
			({ connector, personal }) => personal === undefined || (!shared && connectedIn(signIns, person, connector.id)),
		);
	const isAvailable = (id: string) => installed().some(({ connector }) => connector.id === id);

	/**
	 * What `person`'s conversation `id` has of the connectors, inside `tx`: each extension of theirs, with whether it is
	 * on (`wanted`), and the tools of a connector each person's that its person turned off for themselves (`hidden`): not
	 * offered to the model, besides being refused at the call (`modes.ts`).
	 */
	async function connectorsFor(
		tx: Tx,
		id: ConversationId,
		person: string,
	): Promise<{ wanted: Map<Extension, boolean>; hidden: ToolRegistration[] }> {
		const wanted = new Map<Extension, boolean>();
		const hidden: ToolRegistration[] = [];
		let searched = false;
		const own = await tx.doc(Allowed, id);
		const choices = await tx.doc(Connections);
		const listed = installed();
		// Whether it is shared matters only for a connector each person's.
		const signing = listed.some(({ personal }) => personal !== undefined);
		const shared = signing && (await deps.isShared(tx, id));
		const signIns = signing ? await tx.doc(SignInsDoc) : undefined;
		const allowed = new Set(offered(listed, signIns, person, shared).map(({ connector }) => connector.id));
		for (const { connector, extensions, brought, fallback, personal } of listed) {
			const on = allowed.has(connector.id) && connectorOn(connector.id, own, choices, person, fallback);
			for (const extension of extensions) {
				wanted.set(extension, on);
			}
			for (const extension of brought) {
				wanted.set(extension, on && (own.brought ?? []).includes(extension.name));
			}
			// Only a connector the owner added is each person's, and has its tools found by search.
			if (!on || connector.builtIn) {
				continue;
			}
			const tools = extensions.flatMap((extension) => extension.tools ?? []);
			const off =
				personal === undefined
					? []
					: tools.filter((tool) => ownModeIn(choices, person, connector.id, tool.name) === "never");
			hidden.push(...off);
			// The search is there while it may find a tool: one neither on the owner's Never nor turned off by its person.
			searched ||= tools.some((tool) => !off.includes(tool) && deps.mode(tool.name) !== "never");
		}
		const search = byName(TOOL_SEARCH_EXTENSION);
		if (search !== undefined) {
			wanted.set(search, searched);
		}
		return { wanted, hidden };
	}

	/**
	 * Inside commit `tx`, select or drop each extension of `change` for conversation `id` and, given its `person`, each
	 * connector's as its own switches and that person's choices say, and the search of the added connectors' tools
	 * while one of them is on with a tool to find; nothing when the stored selection already says so. Every change to a
	 * conversation's extensions goes through here, so the library's switch, a scheduled run's extension and the
	 * connectors keep each other.
	 */
	async function select(
		tx: Tx,
		id: ConversationId,
		change: ReadonlyMap<Extension, boolean>,
		person?: string,
	): Promise<void> {
		const connectors = person === undefined ? undefined : await connectorsFor(tx, id, person);
		const wanted = new Map([...change, ...(connectors?.wanted ?? [])]);
		const stored = await tx.doc(AgentDoc, id);
		const selection = reselect(stored.extensions, wanted, defaults(), byName);
		if (selection !== undefined) {
			await configure(tx, id, { extensions: selection });
		}
		// Written by name, as Pi Durable writes the tools a search loads: a found tool whose connector is off now, so
		// not installed for this conversation, keeps its place.
		const modelTools = connectors === undefined ? undefined : hiding(stored.modelTools, connectors.hidden);
		if (modelTools === null) {
			delete stored.modelTools;
		} else if (modelTools !== undefined) {
			stored.modelTools = modelTools;
		}
	}

	/**
	 * Inside the commit that makes fork `to` of conversation `from`, give it `from`'s extensions as they are now, with
	 * `change` made: Pi Durable copies them as they were where the fork starts, a scheduled run's or a library switched
	 * since among them.
	 */
	async function inherit(
		tx: Tx,
		from: ConversationId,
		to: ConversationId,
		change: ReadonlyMap<Extension, boolean>,
	): Promise<void> {
		const stored = (await tx.doc(AgentDoc, from)).extensions;
		if (Array.isArray(stored)) {
			return;
		}
		const selection =
			reselect(stored, change, defaults(), byName) ??
			(stored === null || stored === undefined
				? null
				: { add: installedOf(stored.add ?? [], byName), remove: installedOf(stored.remove ?? [], byName) });
		await configure(tx, to, { extensions: selection });
	}

	return {
		/** Set conversation `id`'s agent to what its switches and its person's choices give, before a message of theirs. */
		async sync(id: ConversationId): Promise<void> {
			if (installed().length === 0) {
				// Nothing to select, but the search a connector since removed left in this conversation.
				const stored = (await harness.snapshot(AgentDoc, id, context))?.extensions;
				if (Array.isArray(stored) || stored?.add?.includes(TOOL_SEARCH_EXTENSION) !== true) {
					return;
				}
			}
			const person = (await audienceOf(id)).owner;
			await harness.commit((tx) => select(tx, id, new Map(), person), context);
		},
		select,
		inherit,
		/** What `person` sees and does with the connectors. */
		of(person: string) {
			return {
				/**
				 * The connectors with their choice, for Settings: the built-in ones, not set up included unless only the
				 * deployment can set one up, then the ones the owner added.
				 */
				async settings(): Promise<ConnectorSetting[]> {
					const [choices, signIns] = await Promise.all([
						harness.snapshot(Connections, context),
						harness.snapshot(SignInsDoc, context),
					]);
					const set = new Set(installed().map(({ connector }) => connector.id));
					return listedOf(deps.catalog())
						.filter(({ view, shownUnset }) => shownUnset || set.has(view.id))
						.map(({ view, fallback, personal }) => ({
							connector: view,
							available: set.has(view.id),
							on: connectorOn(view.id, undefined, choices, person, fallback),
							...(personal === undefined
								? {}
								: { personal: { ...personal, ...connectedBy(signIns, person, view.id) } }),
						}));
				},
				/** Their choice for connector `id`, which their conversations follow from their next message. */
				async choose(id: string, on: boolean): Promise<boolean> {
					if (!isAvailable(id)) {
						return false;
					}
					await harness.commit(async (tx) => {
						const doc = await tx.doc(Connections);
						doc.people[person] = { ...doc.people[person], [id]: on };
					}, context);
					return true;
				},
				/** What a new chat's draft starts with: their choices. */
				async draft(): Promise<ConnectorSwitch[]> {
					const [choices, signIns] = await Promise.all([
						harness.snapshot(Connections, context),
						harness.snapshot(SignInsDoc, context),
					]);
					return offered(installed(), signIns, person, false).map(({ connector, fallback }) => ({
						connector,
						on: connectorOn(connector.id, undefined, choices, person, fallback),
					}));
				},
				/** What conversation `id`, which they read, has: its own switches, else its owner's choices. */
				async conversation(id: ConversationId): Promise<ConnectorSwitch[]> {
					const { owner, shared } = await audienceOf(id, person);
					const [own, choices, signIns] = await Promise.all([
						harness.snapshot(Allowed, id, context),
						harness.snapshot(Connections, context),
						harness.snapshot(SignInsDoc, context),
					]);
					return offered(installed(), signIns, owner, shared).map(({ connector, fallback }) => ({
						connector,
						on: connectorOn(connector.id, own, choices, owner, fallback),
					}));
				},
				/**
				 * Turn connector `id` on or off in conversation `id`, which they write in, from its next request: the
				 * switch is the conversation's own from now on.
				 */
				async toggle(conversation: ConversationId, id: string, on: boolean): Promise<boolean> {
					if (!isAvailable(id)) {
						return false;
					}
					const { owner } = await audienceOf(conversation, person);
					await harness.commit(async (tx) => {
						const doc = await tx.doc(Allowed, conversation);
						doc.connectors = { ...doc.connectors, [id]: on };
						await select(tx, conversation, new Map(), owner);
					}, context);
					return true;
				},
				/**
				 * A new chat's switches, from its draft: those that differ from their choices become the conversation's own,
				 * and the others follow them. The conversation may have been opened for another draft, so all are set. Its
				 * first message then sets its agent to what they give.
				 */
				async start(conversation: ConversationId, drafted: Readonly<Record<string, boolean>>): Promise<void> {
					await harness.commit(async (tx) => {
						const choices = await tx.doc(Connections);
						const own: Record<string, boolean> = {};
						for (const { connector, fallback } of installed()) {
							const on = drafted[connector.id];
							if (on !== undefined && on !== connectorOn(connector.id, undefined, choices, person, fallback)) {
								own[connector.id] = on;
							}
						}
						(await tx.doc(Allowed, conversation)).connectors = own;
					}, context);
				},
			};
		},
	};
}

export type Connectors = ReturnType<typeof connectors>;
