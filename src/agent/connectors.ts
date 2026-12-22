// Connectors: the services beyond the app a conversation can reach, each switched on or off. The built-in ones are a
// line each in BUILT_IN_CONNECTORS (`connector-model.ts`): Exa's and Google Maps' MCP servers, the family calendar,
// whose tools are the app's own (`google-calendar.ts`) but which a person may want a conversation without all the same,
// and the family's apps in the deployment's own Cliquet (`apps-service.ts`). The others are the MCP servers the owner
// added to the catalog (`catalog.ts`).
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

import type { Context } from "@earendil-works/chord/context";
import {
	type AgentChange,
	AgentDoc,
	type AgentState,
	type ConversationId,
	configure,
	type Extension,
	type Harness,
	type ToolRegistration,
	type Tx,
} from "@earendil-works/pi-durable";
import type { CatalogState, Mode } from "./catalog-model.ts";
import {
	Allowed,
	BUILT_IN_CONNECTORS,
	builtInView,
	Connections,
	type ConnectorSetting,
	type ConnectorSwitch,
	type ConnectorView,
	connectedIn,
	connectorExtensions,
	connectorOn,
	ownModeIn,
	type PersonalWays,
	personalKeyIn,
	personalOf,
	type SignInsData,
	SignInsDoc,
	TOOL_SEARCH_EXTENSION,
	takesKey,
} from "./connector-model.ts";
import { mcpExtensionName } from "./mcp-names.ts";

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
