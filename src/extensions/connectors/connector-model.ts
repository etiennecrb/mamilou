// The connectors as the app keeps them and the interface reads them: each person's choices, how each person connected
// those that are each person's, a conversation's switches, and a connector as Settings and the composer show it. The
// catalog of the ones the owner added is in `catalog-model.ts`, and what a conversation runs with in `connectors.ts`.
// The interface reads this module, so it reaches no configuration.

import type { Context } from "@earendil-works/chord/context";
import { type ConversationId, defineDoc, type Harness, type Tx } from "@earendil-works/pi-durable";
import { mcpExtensionName } from "../../shared/mcp-names.ts";
import { type Sealed, sameSealed } from "../../shared/seal.ts";
import { filledKeys, plain } from "../../shared/stored.ts";
import type { CatalogEntry, PersonalKey } from "./catalog-model.ts";
import type { BuiltInConnector } from "./connectors-needs.ts";

/**
 * The name of the extension that searches the added connectors' tools (`tool-search.ts`), after which what the
 * connectors store is named: fixed, conversations store it.
 */
export const TOOL_SEARCH_EXTENSION = "connectors";

/** What of a built-in connector says which extensions are its own. */
type Extended = Pick<BuiltInConnector, "server" | "extensions"> & { mcp: { server: string } | undefined };

/** Built-in connector `connector`'s MCP server's name, when it has one. */
export function builtInServer(connector: Pick<Extended, "mcp" | "server">): string | undefined {
	return connector.mcp?.server ?? connector.server;
}

/** Whether built-in connector `connector` is set up with a key of its MCP server's, which the owner may type. */
export function takesKey(connector: BuiltInConnector): boolean {
	return connector.mcp !== undefined;
}

/** Whether the owner can set built-in connector `connector` up: with its server's key, or an account the app keeps. */
export function ownerSetsUp(connector: BuiltInConnector): boolean {
	return takesKey(connector) || connector.account;
}

/** The names of built-in connector `connector`'s extensions: its MCP server's, then the app's own that go with it. */
export function connectorExtensions(connector: Extended): string[] {
	const server = builtInServer(connector);
	return [...(server === undefined ? [] : [mcpExtensionName(server)]), ...connector.extensions];
}

/**
 * Each person's choices in Settings, `people`, by address then by connector: on or off. A connector they never set has
 * the catalog's default.
 */
type ConnectionsData = { people: Record<string, Record<string, boolean>> };

/** A few switches, changed now and then: every change is stored whole. */
export const Connections = defineDoc<ConnectionsData>({
	kind: "connectors.choices",
	version: 1,
	scope: "session",
	initial: () => ({ people: {} }),
	checkpointWhen: () => true,
});

/**
 * How each person connected the connectors that are each person's:
 * - `people`, by address then connector, one way each (`Connection`): what a sign-in keeps (its tokens), which
 *   `signin.ts` writes, or the key they typed (`key`), which `keepPersonalKey` writes and `forgetPersonalKey` forgets
 *   once its server refuses it at a call and on a connection of its own too; sealed with CONNECTOR_KEY, and whether it
 *   holds a token now, which a key always does. A key typed replaces a sign-in, and a sign-in begun a key;
 * - `pending`, the sign-ins under way, by their OAuth state: whose, for which connector, its PKCE verifier (sealed),
 *   from when, and the review it is for when the owner signs in to read a server.
 * Apart from the switches, so a token's refresh rewrites no one's choices.
 */
export type SignInsData = {
	people: Record<string, Record<string, Connection>>;
	pending: Record<string, { person: string; connector: string; review?: string; verifier: Sealed; at: number }>;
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

/** The kinds of the documents that say who connected what, and what each person turned on or off for themselves. */
export const CONNECTIONS_KEPT_IN: readonly string[] = [Connections.definition.kind, SignInsDoc.definition.kind];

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

/** The key `person` typed for `connector`, sealed (`personalKeyIn`), as `read` has it. */
export async function personalKeyOf(
	read: Pick<Harness, "snapshot">,
	person: string,
	connector: string,
	context: Context,
): Promise<Sealed | undefined> {
	return personalKeyIn(await read.snapshot(SignInsDoc, context), person, connector);
}

/** Whether `person` is connected to `connector` (`connectedIn`), as `read` has it. */
export async function isConnected(
	read: Pick<Harness, "snapshot">,
	person: string,
	connector: string,
	context: Context,
): Promise<boolean> {
	return connectedIn(await read.snapshot(SignInsDoc, context), person, connector);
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

/** Inside `tx`, forget everyone's sign-in or key to connector `id`, and the sign-ins under way: it was removed. */
export async function forgetSignIns(tx: Tx, id: string): Promise<void> {
	const doc = await tx.doc(SignInsDoc);
	for (const theirs of Object.values(doc.people)) {
		delete theirs[id];
	}
	for (const [state, pending] of Object.entries(doc.pending)) {
		if (pending.connector === id) {
			delete doc.pending[state];
		}
	}
}

/**
 * Inside the commit that removes `person`, who left the family: forget their switches, their sign-ins and their keys,
 * and their sign-ins under way, which can then no longer be finished. Returns the connections it forgot, by connector,
 * sealed as they were: once the commit is stored, their sign-ins are revoked (`revokeForgotten` in `signin.ts`) and
 * their connections closed (`McpServer.drop`). Both documents are stored whole at every change, so no older revision
 * keeps a token. Run again, it changes nothing and returns none. It reads and writes documents only, so it goes
 * anywhere in its commit.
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
	return forgotten;
}

/**
 * Inside a commit, before its first table write: everyone `forgetConnectionsOf` takes out, by address, with a choice, a
 * sign-in or a key, or a sign-in under way.
 */
export async function peopleWithConnections(tx: Tx): Promise<string[]> {
	const signIns = await tx.doc(SignInsDoc);
	const choices = await tx.doc(Connections);
	return [
		...filledKeys(signIns.people),
		...Object.values(signIns.pending).map((pending) => pending.person),
		...filledKeys(choices.people),
	];
}

/**
 * The connectors someone turned on or off in a conversation, whatever its person chooses. Only a switch someone turned
 * there is kept, so a person's later choice reaches the others.
 */
type SwitchesData = { connectors: Record<string, boolean> };

export const Switches = defineDoc<SwitchesData>({
	kind: "connectors.switches",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ connectors: {} }),
	checkpointWhen: () => true,
});

/** The kinds of the documents that say what someone turned on or off in a conversation. */
export const SWITCHES_KEPT_IN: readonly string[] = [Switches.definition.kind];

/** Inside the commit that makes conversation `to` a version of `from`, give it the switches `from` has now. */
export async function copySwitches(tx: Tx, from: ConversationId, to: ConversationId): Promise<void> {
	(await tx.doc(Switches, to)).connectors = plain((await tx.doc(Switches, from)).connectors);
}

/**
 * Whether a conversation has connector `id`: its own switch, else its person's choice, else the catalog's default
 * (`fallback`).
 */
export function connectorOn(
	id: string,
	own: SwitchesData | undefined,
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
 * A connector as the interface names it: a built-in one by the interface's own copy for its id, one the owner added by
 * the words they gave it, which are never translated.
 */
export type ConnectorView =
	{ id: string; builtIn: true } | { id: string; builtIn: false; label: string; about: string };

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

/** A connector as Settings shows it: whether conversations can have it now, and the person's choice. */
export type ConnectorSetting = {
	connector: ConnectorView;
	available: boolean;
	/** For one not available: whether it was never set up, not only out for now, as when its server is down. */
	unset?: true;
	on: boolean;
	/**
	 * For a connector each person's: the ways it offers, and how this person connected it, by their sign-in or their
	 * key, when they did. Until then, Settings offers to connect it, not a switch. Absent for the family's.
	 */
	personal?: PersonalWays & { connected?: "signIn" | "key" };
};

/** A connector's switch as the composer's + shows it: what the conversation, or the draft, has. */
export type ConnectorSwitch = { connector: ConnectorView; on: boolean };

/** Built-in connector `connector` as the interface names it. */
export function builtInView(connector: BuiltInConnector): ConnectorView {
	return { id: connector.id, builtIn: true };
}
