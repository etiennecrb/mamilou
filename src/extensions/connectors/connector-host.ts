// What is installed for the connectors, as the catalog says (`catalog-model.ts`), while the app runs. At the start and
// after every change on the owner's page:
// - a built-in MCP connector is connected with the key the owner typed, else the deployment's, and listed again; a new
//   key reconnects it, and none leaves it out;
// - the family calendar is built with the key and calendar the owner typed, else the deployment's;
// - each catalog connector is built from the tools the owner reviewed (`storedMcpServer`), its requests through
//   `publicFetch` (`address.ts`), and installed, its tools deferred: a conversation that has it on finds them by search
//   (`tool-search.ts`); one removed is uninstalled, and conversations naming it stop being offered its tools at their
//   next request. One each person's has a connection per person (`personalMcpServer`), with what their connection to it
//   holds: their key, read again at each request (`keyedFetch`) and forgotten once its server refuses it with a 401,
//   then with a 401 again on a connection of its own, or their sign-in; a call as a person not connected now is refused
//   before any request;
// - the `approvals` extension is installed again, with every tool's mode as the catalog now says (`modes.ts`), and
//   every tool of a connector each person's wrapped, to read at each call the mode its person set for themselves.
//
// The family's apps service, the built-in `family-apps`, is listed and built apart (`apps-listing.ts`), and installed
// here.
//
// The host's default list follows: the built-in connectors' extensions are in it, so a conversation removes one that
// is off; a catalog connector's is not, so a conversation adds one that is on (`connectors.ts`). How each server is
// reached, and with which key, is `connector-access.ts`'s.

import type { Context } from "@earendil-works/chord/context";
import type { Extension, Harness, Registry } from "@earendil-works/pi-durable";
import type { ToolLabels } from "../../agent/tool-labels.ts";
import { config, serviceAccountKeyOf } from "../../config.ts";
import {
	type McpHooks,
	type McpListing,
	type McpServer,
	openMcpServer,
	personalMcpServer,
	readMcpServer,
	storedMcpServer,
} from "../../shared/mcp.ts";
import type { McpServerOptions } from "../../shared/mcp-connection.ts";
import { mcpToolName } from "../../shared/mcp-names.ts";
import type { Guard } from "../approvals/guard.ts";
import { type AskWhen, approvalExtension, modeIn } from "../approvals/modes.ts";
import type { CalendarClient } from "../calendar/google-calendar.ts";
import { appsListing, type FamilyAppsReach } from "../cliquet-apps/apps-listing.ts";
import { FAMILY_APPS } from "../cliquet-apps/apps-service.ts";
import { RUN_TOOLS } from "../routines/routines.ts";
import { type ReadAs, toolOf } from "./catalog-listing.ts";
import { Catalog, type CatalogEntry, type CatalogState, catalogToolOf } from "./catalog-model.ts";
import { type AccessDeps, connectorAccess } from "./connector-access.ts";
import { BUILT_IN_CONNECTORS, type BuiltInConnector, isPersonal, takesKey } from "./connector-model.ts";

/** The family calendar's key and calendar, as the client is built from them. */
type CalendarKey = { calendarId: string; clientEmail: string; privateKey: string };

/** What the host works with, beside how servers are reached. */
type HostDeps = AccessDeps & {
	registry: Registry;
	/** The app's own extensions before the connectors' in the default list, and after them. */
	head: readonly Extension[];
	tail: readonly Extension[];
	/** The extensions that go with built-in connector `id` without a key of their own, such as `show_map`. */
	extras: Readonly<Record<string, readonly Extension[]>>;
	guard: Guard;
	/** The family calendar's client for `key`, and its extension. */
	calendar(key: CalendarKey): { client: CalendarClient; extension: Extension };
	/** The interface's names for the tools; the host writes a catalog tool's, and asks the model for a built-in one's. */
	labels: ToolLabels;
	name(tools: readonly { name: string; description: string }[]): void;
	/** When a call of tool `name` asks first whatever its mode, as the family's apps say (`apps-calls.ts`). */
	asksWhen?(name: string): AskWhen | undefined;
	/** What the family's apps add around the model's calls of their service (`apps-calls.ts`). */
	appsHooks?(): McpHooks;
	/** The deployment's own Cliquet, when it has one: the family's apps service is reached through it. */
	familyApps?: FamilyAppsReach;
};

/** A server and the key it was connected with, to tell when it must connect again. */
type Connected = { server: McpServer; fingerprint: string };

/** One connection at startup or after a change; a server that fails is left out, with the reason in the log. */
async function connect(what: string, options: McpServerOptions): Promise<McpServer | undefined> {
	try {
		const server = await openMcpServer(options);
		// A server that lists no tool gives nothing to switch: it is left out, and its connector is not set up.
		if (server.tools.length === 0) {
			await server.close();
			return undefined;
		}
		return server;
	} catch (error) {
		console.error(`${what} unavailable, continuing without it:`, error);
		return undefined;
	}
}

/** The installed connectors and what the catalog says, kept as one. */
export function connectorHost(deps: HostDeps) {
	const { registry } = deps;
	const builtIn = new Map<string, Connected>();
	const added = new Map<string, Connected>();
	let calendar: { extension: Extension; fingerprint: string; client: CalendarClient } | undefined;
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
		const own = connector.id === "calendar" && calendar !== undefined ? [calendar.extension] : [];
		return [...(server === undefined ? [] : [server]), ...(deps.extras[connector.id] ?? []), ...own];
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

	/** The tools of `extensions` that have a mode: those of a routine's run have none, being of no use elsewhere. */
	const toolsOf = (extensions: readonly Extension[]) =>
		extensions.flatMap((extension) => extension.tools ?? []).filter((tool) => !RUN_TOOLS.includes(tool.name));

	/** Install `approvals` again over every tool there is now, with the catalog's modes, and make the default list. */
	function reinstallApprovals(): void {
		const connectors = BUILT_IN_CONNECTORS.flatMap(extensionsOf);
		const extensions = [...deps.head, ...connectors, ...deps.tail];
		// The tools a connector set apart in an extension of their own, which a conversation adds (`McpPart`), and a
		// catalog connector's.
		const apart = [...builtIn.values()].flatMap(({ server }) => apartOf(server));
		const catalogExtensions = [...added.values()].flatMap(({ server }) => server.extensions);
		const approvals = approvalExtension(
			toolsOf([...extensions, ...apart, ...catalogExtensions]),
			deps.guard,
			(name) => modeIn(state, name),
			(name) => deps.asksWhen?.(name),
			{
				connectorOf: (name) => {
					const entry = catalogToolOf(state, name)?.entry;
					return entry !== undefined && isPersonal(entry) ? entry.id : undefined;
				},
				personOf: deps.personOf,
			},
		);
		registry.install(approvals);
		listed = [...extensions, approvals];
	}

	/** Connect built-in MCP connector `connector` again when its key changed: the typed one, else the deployment's. */
	async function applyBuiltIn(connector: BuiltInConnector): Promise<void> {
		const { id, mcp } = connector;
		if (mcp === undefined) {
			return;
		}
		const key = typedKey(id) ?? config[mcp.key];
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
		if (key === undefined) {
			return;
		}
		const server = await connect(`${mcp.server} MCP server`, {
			name: mcp.server,
			url: mcp.url,
			headers: { [mcp.header]: key },
		});
		if (server !== undefined) {
			registry.install(server.extension);
			builtIn.set(id, { server, fingerprint });
			deps.name(server.tools);
		}
	}

	/** Build the family calendar again when its key changed. */
	function applyCalendar(): void {
		const choice = state?.builtIn.calendar;
		const typed = typedKey("calendar");
		const parsed = typed === undefined ? undefined : serviceAccountKeyOf(typed);
		const key: CalendarKey | undefined =
			parsed !== undefined && choice?.calendarId !== undefined
				? { ...parsed, calendarId: choice.calendarId }
				: config.googleCalendar;
		const fingerprint = key === undefined ? "" : JSON.stringify(key);
		if ((calendar?.fingerprint ?? "") === fingerprint) {
			return;
		}
		if (calendar !== undefined) {
			registry.uninstall(calendar.extension);
			calendar = undefined;
		}
		if (key !== undefined) {
			const built = deps.calendar(key);
			registry.install(built.extension);
			calendar = { ...built, fingerprint };
		}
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
					delete deps.labels[tool.name];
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
		// Its modes are the approvals' business: a change of them alone builds nothing again.
		const fingerprint = JSON.stringify({
			address: entry.address,
			key: entry.key,
			signIn: entry.signIn,
			personalKey: entry.personalKey,
			label: entry.label,
			sentence: entry.sentence,
			guidance: entry.guidance,
			tools: entry.tools.map(({ mode: _mode, ...tool }) => tool),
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
			const label = `${entry.label} · ${tool.title ?? tool.name}`;
			deps.labels[mcpToolName(entry.id, tool.name)] = { en: label, fr: label };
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

	const apps = appsListing({
		reach: deps.familyApps,
		hooks: () => deps.appsHooks?.(),
		installed: () => builtIn.get(FAMILY_APPS),
		install(service) {
			swapServer(builtIn.get(FAMILY_APPS)?.server, service.server);
			builtIn.set(FAMILY_APPS, service);
			deps.name(service.server.tools);
			reinstallApprovals();
			tell();
		},
	});

	/** Bring what is installed in line with the catalog `next`. */
	async function apply(next: CatalogState | undefined): Promise<void> {
		state = next;
		try {
			await Promise.all(BUILT_IN_CONNECTORS.map(applyBuiltIn));
			applyCalendar();
			await applyCatalog();
		} finally {
			// Whatever failed, the modes hold over what is installed: a call never goes unchecked.
			reinstallApprovals();
		}
	}

	/** What the page lists of built-in connector `connector`: the tools it has now, or the ones the code names. */
	function builtInTools(connector: BuiltInConnector): string[] {
		const names = allExtensionsOf(connector).flatMap((extension) => (extension.tools ?? []).map((tool) => tool.name));
		return names.length > 0 ? names : Object.keys(connector.tools);
	}

	// The modes hold from the start, before the catalog is read.
	reinstallApprovals();

	return {
		/** The tools the owner's page lists: each built-in connector's, then the app's own, by name. */
		tools: () => ({
			builtIn: Object.fromEntries(BUILT_IN_CONNECTORS.map((connector) => [connector.id, builtInTools(connector)])),
			own: toolsOf([...deps.head, ...deps.tail]).map((tool) => tool.name),
		}),
		/**
		 * Where the key built-in connector `id` goes with comes from: typed in the catalog, the deployment's, or none. One
		 * typed that no longer opens is left out (`opened`), as if none was.
		 */
		keyOf(id: string): "typed" | "deployment" | "none" {
			const connector = BUILT_IN_CONNECTORS.find((listed) => listed.id === id);
			if (connector === undefined || !takesKey(connector)) {
				return "none";
			}
			const typed = state?.builtIn[id]?.key;
			if (typed !== undefined && opens(typed, id)) {
				return "typed";
			}
			const mcp = connector.mcp;
			const deployed = mcp === undefined ? config.googleCalendar : config[mcp.key];
			return deployed === undefined ? "none" : "deployment";
		},
		/** The catalog as last applied, which the connectors and the modes read. */
		state: () => state,
		/** Whether the deployment has a Cliquet of its own, which the family's apps come from, reachable or not. */
		appsOn: () => deps.familyApps !== undefined,
		/** The family's apps service as installed now (`service` in `apps-listing.ts`). */
		appsService: apps.service,
		/** List the family's apps service's tools again, as the night and the Apps page do; settles once listed. */
		relist: apps.relist,
		/** The host's default list: the app's own, the built-in connectors', and the approvals last. */
		defaults: () => listed,
		/** The built-in MCP servers connected now, for the startup log. */
		servers: () => [...builtIn.values()].map((connected) => connected.server),
		/** The family calendar's client now, when it is connected. */
		calendar: () => calendar?.client,
		/** Whether any connector is set up, so the prompt can send a person to its switch. */
		any: () => builtIn.size > 0 || calendar !== undefined || added.size > 0 || Object.keys(deps.extras).length > 0,
		/**
		 * Read the catalog again and apply it, one change at a time: once the Harness opens, before a resumed run can call
		 * a tool, which connects the built-in servers, and after each change.
		 */
		refresh(harness: Harness, context: Context): Promise<void> {
			queue = queue
				.then(async () => apply(await harness.snapshot(Catalog, context)))
				.catch((error) => {
					console.error("applying the connectors' catalog failed", error);
				})
				.then(tell);
			return queue;
		},
		/**
		 * Call `listener` when what is installed changed: the catalog applied, or the family's apps service listed anew. It
		 * must return at once. Returns how to stop.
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
		 * Close `person`'s connection to catalog connector `id`, once theirs changed (a key saved, a sign-in made, a
		 * disconnect): their next call opens a new one, with what theirs holds then.
		 */
		async drop(id: string, person: string): Promise<void> {
			await added.get(id)?.server.drop?.(person);
		},
		/** Close the connection to the family's apps service of the caller `key` names (`callerKey`), who was removed. */
		async dropCaller(key: string): Promise<void> {
			await builtIn.get(FAMILY_APPS)?.server.drop?.(key);
		},
		async close(): Promise<void> {
			apps.stop();
			await Promise.all(
				[...[...builtIn.values(), ...added.values()].map((connected) => connected.server), ...retiring].map((server) =>
					server.close(),
				),
			);
		},
	};
}

export type ConnectorHost = ReturnType<typeof connectorHost>;
