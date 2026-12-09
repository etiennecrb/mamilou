// What is installed for the connectors, as the catalog says, while the app runs (`catalog.ts`). At the start and after
// every change on the owner's page:
// - a built-in MCP connector is connected with the key the owner typed, else the deployment's, and listed again; a new
//   key reconnects it, and none leaves it out;
// - the family calendar is built with the key and calendar the owner typed, else the deployment's;
// - each catalog connector is built from the tools the owner reviewed (`storedMcpServer`), or, for the family's apps
//   service, the ones its endpoint last listed (`follow` in `catalog.ts`), its requests through `publicFetch`
//   (`address.ts`), and installed; one removed is uninstalled, and conversations naming it stop being offered its
//   tools at their next request;
// - the `approvals` extension is installed again, with every tool's mode as the catalog now says (`modes.ts`).
//
// The host's default list follows: the built-in connectors' extensions are in it, so a conversation removes one that
// is off; a catalog connector's is not, so a conversation adds one that is on (`connectors.ts`). This is the only
// module that opens a sealed key.

import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, Extension, Harness, Registry } from "@earendil-works/pi-durable";
import { config, serviceAccountKeyOf } from "../config.ts";
import { publicFetch } from "./address.ts";
import type { AppsServerInstalled } from "./apps.ts";
import { isBuilderTool, splitGuidance } from "./apps-service.ts";
import {
	Catalog,
	type CatalogEntry,
	type CatalogKey,
	type CatalogState,
	familyAppsService,
	keyPurpose,
	type ReadAs,
	toolOf,
} from "./catalog.ts";
import { appsBuilderExtension, BUILT_IN_CONNECTORS, type BuiltInConnector } from "./connectors.ts";
import type { CalendarClient } from "./google-calendar.ts";
import type { Guard } from "./guard.ts";
import {
	type McpConnection,
	type McpHooks,
	type McpListing,
	type McpServer,
	type McpServerOptions,
	mcpToolName,
	openMcpServer,
	personalMcpServer,
	readMcpServer,
	storedMcpServer,
} from "./mcp.ts";
import { type AskWhen, approvalExtension, modeIn } from "./modes.ts";
import type { Sealed, Sealer } from "./seal.ts";
import type { SignIns } from "./signin.ts";
import type { ToolLabels } from "./tool-labels.ts";

/** The family calendar's key and calendar, as the client is built from them. */
type CalendarKey = { calendarId: string; clientEmail: string; privateKey: string };

/** What the host works with. */
type HostDeps = {
	registry: Registry;
	/** The app's own extensions before the connectors' in the default list, and after them. */
	head: readonly Extension[];
	tail: readonly Extension[];
	/** The extensions that go with built-in connector `id` without a key of their own, such as `show_map`. */
	extras: Readonly<Record<string, readonly Extension[]>>;
	guard: Guard;
	sealer?: Sealer;
	/** The connection to use for a catalog address instead of the network, as the faux server's (`dev-mcp.ts`). */
	connectionFor?(address: string): (() => Promise<McpConnection>) | undefined;
	/** The sign-ins of the connectors each person signs in to (`signin.ts`), made once the Harness is open. */
	signIns(): SignIns;
	/**
	 * Whose sign-in a call of conversation `id` carries: its owner's while it is private; none once it is shared, since
	 * nobody signs in for another person.
	 */
	personOf(id: ConversationId): Promise<string | undefined>;
	/** The family calendar's client for `key`, and its extension. */
	calendar(key: CalendarKey): { client: CalendarClient; extension: Extension };
	/** The interface's names for the tools; the host writes a catalog tool's, and asks the model for a built-in one's. */
	labels: ToolLabels;
	name(tools: readonly { name: string; description: string }[]): void;
	/** What the family's apps add around the model's calls of their service (`apps.ts`). */
	appsHooks?(): McpHooks;
	/** When a call of tool `name` asks first whatever its mode, as the family's apps say (`apps.ts`). */
	asksWhen?(name: string): AskWhen | undefined;
};

/** What the model reads when a connector each person signs in to is called in a shared conversation. */
const SHARED_REFUSED =
	"This connector acts as one person, with their own sign-in, so it is not used in a shared conversation.";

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
	/** The family's apps service as the catalog last applied says, worked out once for that catalog. */
	let familyOf: { state: CatalogState | undefined; service: ReturnType<typeof familyAppsService> } | undefined;
	/** The host's default list, made again whenever what is installed changes. */
	let listed: Extension[] = [...deps.head, ...deps.tail];
	let queue: Promise<void> = Promise.resolve();

	/** `sealed`, a key for connector `id`, opened; `undefined` when it does not open, which the log says. */
	function opened(sealed: Sealed, id: string): string | undefined {
		const value = deps.sealer?.open(sealed, keyPurpose(id));
		if (value === undefined) {
			console.error(`the key typed for the ${id} connector does not open with CONNECTOR_KEY; it is left out`);
		}
		return value;
	}

	/** Catalog connector `id`'s key, as the header it goes in. */
	function headersOf(key: CatalogKey | undefined, id: string): Record<string, string> {
		const value = key === undefined ? undefined : opened(key.sealed, id);
		return key === undefined || value === undefined ? {} : { [key.header]: value };
	}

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

	/** Install `approvals` again over every tool there is now, with the catalog's modes, and make the default list. */
	function reinstallApprovals(): void {
		const connectors = BUILT_IN_CONNECTORS.flatMap(extensionsOf);
		const extensions = [...deps.head, ...connectors, ...deps.tail];
		// A catalog connector's tools, those it set apart in an extension of their own included (`McpPart`).
		const catalogExtensions = [...added.values()].flatMap(({ server }) => server.extensions);
		const tools = [...extensions, ...catalogExtensions].flatMap((extension) => extension.tools ?? []);
		const approvals = approvalExtension(
			tools,
			deps.guard,
			(name) => modeIn(state, name),
			(name) => deps.asksWhen?.(name),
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

	/** Server options for catalog connector `id` at `address`: through `publicFetch`, with its key opened. */
	function optionsOf(id: string, address: string, key: CatalogKey | undefined): McpServerOptions {
		const connect = deps.connectionFor?.(address);
		return {
			name: id,
			url: address,
			headers: headersOf(key, id),
			fetch: publicFetch,
			...(connect === undefined ? {} : { connect }),
		};
	}

	/** Server options for connector `id` at `address` as a person who signed in to it, with their sign-in. */
	async function signedInOptions(
		id: string,
		address: string,
		as: { person: string; review?: string },
	): Promise<McpServerOptions> {
		const target = { connector: id, ...as };
		return { ...optionsOf(id, address, undefined), authProvider: await deps.signIns().authProvider(target) };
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
		// The family's apps service: its builder's tools go in an extension of their own, which making an app brings.
		const family = familyAppsService(state)?.endpoint.id === entry.id;
		// Its modes are the approvals' business: a change of them alone builds nothing again.
		const fingerprint = JSON.stringify({
			family,
			address: entry.address,
			key: entry.key,
			signIn: entry.signIn,
			label: entry.label,
			sentence: entry.sentence,
			guidance: entry.guidance,
			tools: entry.tools.map(({ mode: _mode, ...tool }) => tool),
		});
		const before = added.get(entry.id);
		if (before?.fingerprint === fingerprint) {
			return;
		}
		const guidance = family ? splitGuidance(entry.guidance) : { endpoint: entry.guidance };
		const listing: McpListing = {
			tools: entry.tools.map(toolOf),
			...(guidance.endpoint === undefined ? {} : { instructions: guidance.endpoint }),
		};
		const opening = `${entry.label}: ${entry.sentence}`;
		// The family's endpoint is the one server whose screens the app draws.
		const options = family
			? { ...optionsOf(entry.id, entry.address, entry.key), screens: true }
			: optionsOf(entry.id, entry.address, entry.key);
		const part = family
			? {
					name: appsBuilderExtension(entry.id),
					tools: isBuilderTool,
					...(guidance.builder === undefined ? {} : { instructions: guidance.builder }),
				}
			: undefined;
		const server =
			entry.signIn === undefined
				? storedMcpServer(options, listing, opening, family ? deps.appsHooks?.() : undefined, part)
				: personalMcpServer(entry.id, listing, opening, {
						personOf: async (id) => (await deps.personOf(id)) ?? { refused: SHARED_REFUSED },
						optionsFor: (person) => signedInOptions(entry.id, entry.address, { person }),
					});
		const installing = new Set(server.extensions.map((extension) => extension.name));
		for (const extension of before?.server.extensions ?? []) {
			if (!installing.has(extension.name)) {
				registry.uninstall(extension);
			}
		}
		for (const extension of server.extensions) {
			registry.install(extension);
		}
		added.set(entry.id, { server, fingerprint });
		if (before !== undefined) {
			retireServer(before.server);
		}
		for (const tool of entry.tools) {
			const label = `${entry.label} · ${tool.title ?? tool.name}`;
			// A call of the family's apps is named from its arguments: the app, then what was done (`apps-model.ts`).
			deps.labels[mcpToolName(entry.id, tool.name)] = {
				en: label,
				fr: label,
				...(family && !isBuilderTool(tool.name) ? { byArguments: true as const } : {}),
			};
		}
	}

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
		const names = extensionsOf(connector).flatMap((extension) => (extension.tools ?? []).map((tool) => tool.name));
		return names.length > 0 ? names : Object.keys(connector.tools);
	}

	// The modes hold from the start, before the catalog is read.
	reinstallApprovals();

	return {
		/** The tools the owner's page lists: each built-in connector's, then the app's own, by name. */
		tools: () => ({
			builtIn: Object.fromEntries(BUILT_IN_CONNECTORS.map((connector) => [connector.id, builtInTools(connector)])),
			own: [...deps.head, ...deps.tail].flatMap((extension) => (extension.tools ?? []).map((tool) => tool.name)),
		}),
		/** Where built-in connector `id`'s key comes from: typed in the catalog, the deployment's, or none. */
		keyOf(id: string): "typed" | "deployment" | "none" {
			const connector = BUILT_IN_CONNECTORS.find((listed) => listed.id === id);
			if (state?.builtIn[id]?.key !== undefined) {
				return "typed";
			}
			const mcp = connector?.mcp;
			const deployed = mcp === undefined ? config.googleCalendar : config[mcp.key];
			return deployed === undefined ? "none" : "deployment";
		},
		/** The catalog as last applied, which the connectors and the modes read. */
		state: () => state,
		/**
		 * The family's apps service as installed now: its endpoint, and whether it lists the builder's tools; `undefined`
		 * when none.
		 */
		appsService(): { endpoint: AppsServerInstalled; builds: boolean } | undefined {
			// Worked out once for each catalog applied: pages and screens ask for it on every request.
			if (familyOf === undefined || familyOf.state !== state) {
				familyOf = { state, service: familyAppsService(state) };
			}
			const { service } = familyOf;
			const installed = (entry: CatalogEntry | undefined): AppsServerInstalled | undefined => {
				const direct = entry === undefined ? undefined : added.get(entry.id)?.server.direct;
				return entry === undefined || direct === undefined ? undefined : { entry, direct };
			};
			const endpoint = installed(service?.endpoint);
			return endpoint === undefined || service === undefined ? undefined : { endpoint, builds: service.builds };
		},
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
				});
			return queue;
		},
		/** Read the server at `address` once, for the owner's review. */
		async read(address: string, as: ReadAs, id: string): Promise<McpListing> {
			return readMcpServer(
				as.signIn === undefined ? optionsOf(id, address, as.key) : await signedInOptions(id, address, as.signIn),
			);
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
