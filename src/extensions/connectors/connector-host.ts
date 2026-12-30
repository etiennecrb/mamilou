// What is installed for the connectors, as the catalog says (`catalog-model.ts`), while the app runs. At the start and
// after every change on the owner's page:
// - a built-in MCP connector is connected with the key the owner typed, else the deployment's, and listed again; a new
//   key reconnects it, and none leaves it out;
// - one the app builds from an account (`buildAccount`) is built with what the owner typed, else the deployment's;
// - each catalog connector is built from the tools the owner reviewed (`storedMcpServer`), its requests through
//   `publicFetch` (`address.ts`), and installed, its tools deferred: a conversation that has it on finds them by search
//   (`tool-search.ts`); one removed is uninstalled, and conversations naming it stop being offered its tools at their
//   next request. One each person's has a connection per person (`personalMcpServer`), with what their connection to it
//   holds: their key, read again at each request (`keyedFetch`) and forgotten once its server refuses it with a 401,
//   then with a 401 again on a connection of its own, or their sign-in; a call as a person not connected now is refused
//   before any request;
// - who allows each tool's calls is read again (`readModes`), and the extension that holds them installed again over
//   every tool there is now (`approvals`).
//
// A built-in connector's server the app reaches and lists by itself is installed here too (`install`).
//
// The host's default list follows: the built-in connectors' extensions are in it, so a conversation removes one that
// is off; a catalog connector's is not, so a conversation adds one that is on (`connectors.ts`). How each server is
// reached, and with which key, is `connector-access.ts`'s.

import type { Context } from "@earendil-works/chord/context";
import type { Extension, Harness, Registry } from "@earendil-works/pi-durable";
import {
	type McpListing,
	type McpServer,
	openMcpServer,
	personalMcpServer,
	readMcpServer,
	storedMcpServer,
} from "../../shared/mcp.ts";
import type { McpServerOptions } from "../../shared/mcp-connection.ts";
import { refusalIn } from "../../shared/mcp-failures.ts";
import { toolOf } from "../../shared/mcp-listing.ts";
import { mcpToolName } from "../../shared/mcp-names.ts";
import type { ReadAs } from "./catalog-listing.ts";
import { Catalog, type CatalogEntry, type CatalogState, catalogToolOf, type ServerProblem } from "./catalog-model.ts";
import { type AccessDeps, connectorAccess } from "./connector-access.ts";
import { isPersonal, takesKey } from "./connector-model.ts";
import type { BuiltInConnector, ConnectorsNeeds } from "./connectors-needs.ts";

/** What the host works with, beside how servers are reached. */
type HostDeps = AccessDeps &
	Pick<
		ConnectorsNeeds,
		| "builtIn"
		| "head"
		| "tail"
		| "extras"
		| "approvals"
		| "readModes"
		| "modeless"
		| "accounts"
		| "setLabel"
		| "nameTools"
	> & { registry: Registry };

/** A server and what it was built from, such as its key, to tell when it must be built again. */
type Connected = { server: McpServer; fingerprint: string };

/** One connection at startup or after a change; a server that fails is left out, with why, and the reason in the log. */
async function connect(what: string, options: McpServerOptions): Promise<McpServer | ServerProblem> {
	try {
		const server = await openMcpServer(options);
		// A server that lists no tool gives nothing to switch: it is left out.
		if (server.tools.length === 0) {
			await server.close();
			return "noTools";
		}
		return server;
	} catch (error) {
		console.error(`${what} unavailable, continuing without it:`, error);
		return refusalIn(error) === undefined ? "unreachable" : "keyRefused";
	}
}

/** The installed connectors and what the catalog says, kept as one. */
export function connectorHost(deps: HostDeps) {
	const { registry } = deps;
	const builtIn = new Map<string, Connected>();
	/** Why the built-in connectors that have a key and no server have none, as of the last try. */
	const problems = new Map<string, ServerProblem>();
	const added = new Map<string, Connected>();
	/** The extensions the app builds from an account it keeps, by their connector's id, as installed. */
	let accounts: ReadonlyMap<string, Extension> = new Map();
	let state: CatalogState | undefined;
	const { opened, opens, optionsOf, personalOptions, readOptions, connectedPersonOf } = connectorAccess({
		...deps,
		entryOf: (id) => state?.entries[id],
	});
	/** The host's default list, made again whenever what is installed changes. */
	let listed: Extension[] = [...deps.head, ...deps.tail];
	let queue: Promise<void> = Promise.resolve();

	/** The key the owner typed for built-in connector `id`, opened. */
	function typedKey(id: string): string | undefined {
		const sealed = state?.builtIn[id]?.key;
		return sealed === undefined ? undefined : opened(sealed, id);
	}

	/** Built-in connector `connector`'s extensions installed now: its server's, the app's own that go with it. */
	function extensionsOf(connector: BuiltInConnector): Extension[] {
		const server = builtIn.get(connector.id)?.server.extension;
		const own = accounts.get(connector.id);
		return [
			...(server === undefined ? [] : [server]),
			...(deps.extras[connector.id] ?? []),
			...(own === undefined ? [] : [own]),
		];
	}

	/**
	 * Every extension of built-in connector `connector` installed now, those it brings into a conversation included: its
	 * server's, its tools set apart (`McpPart`), the app's own that go with it.
	 */
	function allExtensionsOf(connector: BuiltInConnector): Extension[] {
		const server = builtIn.get(connector.id)?.server;
		return [...extensionsOf(connector), ...(server === undefined ? [] : apartOf(server))];
	}

	/** The extensions of `server`'s tools set apart from its own (`McpPart`). */
	function apartOf(server: McpServer): readonly Extension[] {
		return server.extensions.filter((extension) => extension !== server.extension);
	}

	/** The tools of `extensions` whose calls someone allows or not: all but the ones `modeless` names. */
	const toolsOf = (extensions: readonly Extension[]) =>
		extensions.flatMap((extension) => extension.tools ?? []).filter((tool) => !deps.modeless.includes(tool.name));

	/** The connector that brings tool `name`, when it is one each person's. */
	function setByEach(name: string): string | undefined {
		const entry = catalogToolOf(state, name)?.entry;
		return entry !== undefined && isPersonal(entry) ? entry.id : undefined;
	}

	/** Install `approvals` again over every tool there is now, with the modes read last, and make the default list. */
	function reinstallApprovals(): void {
		const connectors = deps.builtIn.flatMap(extensionsOf);
		const extensions = [...deps.head, ...connectors, ...deps.tail];
		// The tools a connector set apart in an extension of their own, which a conversation adds (`McpPart`), and a
		// catalog connector's.
		const apart = [...builtIn.values()].flatMap(({ server }) => apartOf(server));
		const catalogExtensions = [...added.values()].flatMap(({ server }) => server.extensions);
		const approvals = deps.approvals(toolsOf([...extensions, ...apart, ...catalogExtensions]), setByEach);
		registry.install(approvals);
		listed = [...extensions, approvals];
	}

	/**
	 * Connect built-in MCP connector `connector` again when its key changed, the typed one, else the deployment's, or when
	 * it could not be connected.
	 */
	async function applyBuiltIn(connector: BuiltInConnector): Promise<void> {
		const { id, mcp } = connector;
		if (mcp === undefined) {
			return;
		}
		const key = typedKey(id) ?? mcp.key;
		const fingerprint = key ?? "";
		const before = builtIn.get(id);
		if (before?.fingerprint === fingerprint) {
			return;
		}
		if (before !== undefined) {
			registry.uninstall(before.server.extension);
			builtIn.delete(id);
			await before.server.close();
		}
		problems.delete(id);
		if (key === undefined) {
			return;
		}
		const server = await connect(`${mcp.server} MCP server`, {
			name: mcp.server,
			url: mcp.url,
			headers: { [mcp.header]: key },
		});
		if (typeof server === "string") {
			problems.set(id, server);
			return;
		}
		registry.install(server.extension);
		builtIn.set(id, { server, fingerprint });
		deps.nameTools(server.tools);
	}

	/** Install `next`, what the app builds from its accounts now, in place of what is. */
	function applyAccounts(next: ReadonlyMap<string, Extension>): void {
		for (const [id, before] of accounts) {
			if (next.get(id) !== before) {
				registry.uninstall(before);
			}
		}
		for (const [id, built] of next) {
			if (accounts.get(id) !== built) {
				registry.install(built);
			}
		}
		accounts = next;
	}

	/** Servers built again, closing once the calls still on them have settled. */
	const retiring = new Set<McpServer>();

	/**
	 * Close `server`, built again: once its calls under way have settled, when it can tell, so a call that began on it, a
	 * model's or the app's own, finishes rather than fails; at once otherwise.
	 */
	function retireServer(server: McpServer): void {
		if (server.retire === undefined) {
			void server.close();
			return;
		}
		retiring.add(server);
		void server
			.retire()
			.catch(() => undefined)
			.finally(() => retiring.delete(server));
	}

	/** Install the catalog's connectors as they are now, and uninstall the ones removed. */
	async function applyCatalog(): Promise<void> {
		const entries = state?.entries ?? {};
		for (const [id, installed] of added) {
			if (!Object.hasOwn(entries, id)) {
				for (const extension of installed.server.extensions) {
					registry.uninstall(extension);
				}
				added.delete(id);
				await installed.server.close();
				for (const tool of installed.server.tools) {
					deps.setLabel(tool.name, undefined);
				}
			}
		}
		for (const entry of Object.values(entries)) {
			try {
				await applyEntry(entry);
			} catch (error) {
				console.error(`installing the ${entry.id} connector failed; it is left out`, error);
			}
		}
	}

	/** Install catalog connector `entry`, unless it is installed as it is. */
	async function applyEntry(entry: CatalogEntry): Promise<void> {
		const fingerprint = JSON.stringify({
			address: entry.address,
			key: entry.key,
			signIn: entry.signIn,
			personalKey: entry.personalKey,
			label: entry.label,
			sentence: entry.sentence,
			guidance: entry.guidance,
			tools: entry.tools,
		});
		const before = added.get(entry.id);
		if (before?.fingerprint === fingerprint) {
			return;
		}
		// Found by search, whichever way it is reached: an added server's tools are in no request until then.
		const listing: McpListing = {
			tools: entry.tools.map(toolOf),
			...(entry.guidance === undefined ? {} : { instructions: entry.guidance }),
			deferred: true,
		};
		const opening = `${entry.label}: ${entry.sentence}`;
		const options = optionsOf(entry.id, entry.address, entry.key);
		// One each person's never goes with the family's options: its calls carry their person's own sign-in or key.
		const server = isPersonal(entry)
			? personalMcpServer(entry.id, listing, opening, {
					personOf: (id) => connectedPersonOf(entry.id, id),
					optionsFor: (person) => personalOptions(entry, person),
				})
			: storedMcpServer(options, listing, opening);
		swapServer(before?.server, server);
		added.set(entry.id, { server, fingerprint });
		for (const tool of entry.tools) {
			deps.setLabel(mcpToolName(entry.id, tool.name), `${entry.label} · ${tool.title ?? tool.name}`);
		}
	}

	/** Install `server`'s extensions in place of `before`'s, which is retired once its calls under way settle. */
	function swapServer(before: McpServer | undefined, server: McpServer): void {
		const installing = new Set(server.extensions.map((extension) => extension.name));
		for (const extension of before?.extensions ?? []) {
			if (!installing.has(extension.name)) {
				registry.uninstall(extension);
			}
		}
		for (const extension of server.extensions) {
			registry.install(extension);
		}
		if (before !== undefined) {
			retireServer(before);
		}
	}

	/** Who hears that what is installed changed (`subscribe`). */
	const listeners = new Set<() => void>();
	const tell = () => {
		for (const listener of listeners) {
			listener();
		}
	};

	/** Bring what is installed in line with the catalog `next`, and with what the app builds from its accounts, `built`. */
	async function apply(next: CatalogState | undefined, built: ReadonlyMap<string, Extension>): Promise<void> {
		state = next;
		try {
			await Promise.all(deps.builtIn.map(applyBuiltIn));
			applyAccounts(built);
			await applyCatalog();
		} finally {
			// Whatever failed, the modes hold over what is installed: a call never goes unchecked.
			reinstallApprovals();
		}
	}

	/** What the page lists of built-in connector `connector`: the tools it has now, or the ones the code names. */
	function builtInTools(connector: BuiltInConnector): string[] {
		const names = allExtensionsOf(connector).flatMap((extension) => (extension.tools ?? []).map((tool) => tool.name));
		return names.length > 0 ? names : [...connector.tools];
	}

	// The modes hold from the start, before the catalog is read.
	reinstallApprovals();

	return {
		/** The tools the owner's page lists: each built-in connector's, then the app's own, by name. */
		tools: () => ({
			builtIn: Object.fromEntries(deps.builtIn.map((connector) => [connector.id, builtInTools(connector)])),
			own: toolsOf([...deps.head, ...deps.tail]).map((tool) => tool.name),
		}),
		/**
		 * Where the key built-in connector `id` goes with comes from: typed in the catalog, the deployment's, or none. One
		 * typed that no longer opens is left out (`opened`), as if none was.
		 */
		keyOf(id: string): "typed" | "deployment" | "none" {
			const connector = deps.builtIn.find((listed) => listed.id === id);
			if (connector === undefined || !takesKey(connector)) {
				return "none";
			}
			const typed = state?.builtIn[id]?.key;
			if (typed !== undefined && opens(typed, id)) {
				return "typed";
			}
			return connector.mcp?.key === undefined ? "none" : "deployment";
		},
		/** Why built-in connector `id`, which has a key, is not connected; `undefined` for one that is, or that has none. */
		problemOf: (id: string): ServerProblem | undefined => problems.get(id),
		/** The catalog as last applied, which the connectors read. */
		state: () => state,
		/** Built-in connector `id`'s server as installed now. */
		installed: (id: string): Connected | undefined => builtIn.get(id),
		/** Install built-in connector `id`'s server, which the app reached and listed by itself, in place of what is. */
		install(id: string, service: Connected): void {
			swapServer(builtIn.get(id)?.server, service.server);
			builtIn.set(id, service);
			deps.nameTools(service.server.tools);
			reinstallApprovals();
			tell();
		},
		/** The host's default list: the app's own, the built-in connectors', and the approvals last. */
		defaults: () => listed,
		/** The built-in MCP servers connected now, for the startup log. */
		servers: () => [...builtIn.values()].map((connected) => connected.server),
		/** Whether any connector is set up, so the prompt can send a person to its switch. */
		any: () => builtIn.size > 0 || accounts.size > 0 || added.size > 0 || Object.keys(deps.extras).length > 0,
		/**
		 * Read the catalog again and apply it, one change at a time: once the Harness opens, before a resumed run can call
		 * a tool, which connects the built-in servers, and after each change.
		 */
		refresh(harness: Harness, context: Context): Promise<void> {
			queue = queue
				.then(async () => {
					const next = await harness.snapshot(Catalog, context);
					await deps.readModes();
					await apply(next, await deps.accounts());
				})
				.catch((error) => {
					console.error("applying the connectors' catalog failed", error);
				})
				.then(tell);
			return queue;
		},
		/**
		 * Call `listener` when what is installed changed: the catalog applied, or a server installed (`install`). It must
		 * return at once. Returns how to stop.
		 */
		subscribe(listener: () => void): () => void {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		/** Read the server at `address` once, for the owner's review, or to check a person's key before it is kept. */
		async read(address: string, as: ReadAs, id: string): Promise<McpListing> {
			return readMcpServer(await readOptions(address, as, id));
		},
		/**
		 * Close `caller`'s connection to connector `id`, a person's to one each person's or whoever calls a built-in one
		 * as, once what it holds changed (a key saved, a sign-in made, a disconnect) or they left: their next call opens a
		 * new one, with what there is then.
		 */
		async drop(id: string, caller: string): Promise<void> {
			await (added.get(id) ?? builtIn.get(id))?.server.drop?.(caller);
		},
		async close(): Promise<void> {
			await Promise.all(
				[...[...builtIn.values(), ...added.values()].map((connected) => connected.server), ...retiring].map((server) =>
					server.close(),
				),
			);
		},
	};
}

export type ConnectorHost = ReturnType<typeof connectorHost>;
