// What is installed for the connectors, as the catalog says, while the app runs (`catalog.ts`). At the start and after
// every change on the owner's page:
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
// The family's apps service, the built-in `family-apps`, is there when the deployment has a Cliquet of its own
// (`cliquet-accounts.ts`), at its private address, with plain `fetch`, each call through the connection of the account
// it acts as (`app-callers.ts`). Its tools follow what the service lists to the family's account, which may build
// (`relist`): at the start, at night, when the Apps page opens and when a call names a tool it no longer has
// (`apps.ts`), and again while it could not be listed, on its own too until its first listing works, as when Cliquet
// was not listening yet at the start (`retryFamily`). A new listing builds it again, as `apps-service.ts` defines it:
// its screens drawn, the builder's tools apart, which making an app brings, and the hooks of the family's apps.
//
// The host's default list follows: the built-in connectors' extensions are in it, so a conversation removes one that
// is off; a catalog connector's is not, so a conversation adds one that is on (`connectors.ts`). This is the only
// module that opens a sealed key.

import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, Extension, Harness, Registry } from "@earendil-works/pi-durable";
import type { McpFetch } from "@earendil-works/pi-mcp";
import { config, serviceAccountKeyOf } from "../config.ts";
import { publicFetch } from "./address.ts";
import type { AppsServerInstalled } from "./apps-reach.ts";
import { APPS_BUILDER_EXTENSION, buildsApps, FAMILY_APPS, isBuilderTool, splitGuidance } from "./apps-service.ts";
import {
	Catalog,
	type CatalogEntry,
	CatalogError,
	type CatalogKey,
	type CatalogState,
	catalogToolOf,
	keyPurpose,
	type PersonalKey,
	personalKeyPurpose,
	personalKeyValue,
	type ReadAs,
	reviewed,
	toolOf,
} from "./catalog.ts";
import { type AppsCaller, type AppsConnection, callerKey, callerOfKey } from "./cliquet-accounts.ts";
import { BUILT_IN_CONNECTORS, type BuiltInConnector, isPersonal, takesKey } from "./connectors.ts";
import type { CalendarClient } from "./google-calendar.ts";
import type { Guard } from "./guard.ts";
import {
	bearerAuth,
	bearerConnection,
	keyedFetch,
	type McpConnection,
	type McpHooks,
	type McpListing,
	type McpServer,
	type McpServerOptions,
	mcpToolName,
	openMcpServer,
	PersonalKeyError,
	personalMcpServer,
	type RequestKey,
	readMcpServer,
	storedMcpServer,
	within,
} from "./mcp.ts";
import { type AskWhen, approvalExtension, modeIn } from "./modes.ts";
import { type Sealed, type Sealer, sameSealed } from "./seal.ts";
import type { SignIns } from "./signin.ts";
import type { ToolLabels } from "./tool-labels.ts";

/**
 * How long checking a person's key that its server refused may take (`refuses`): past it, the key is kept. Well within
 * a connection's own time to connect, since the refused request may be its handshake's.
 */
const KEY_CHECK_MS = 5_000;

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
	/**
	 * How requests to a catalog address leave instead of `publicFetch`, as to the faux server that takes each person's
	 * key (`dev-mcp.ts`): the headers go with them, which a connection (`connectionFor`) never sees.
	 */
	fetchFor?(address: string): McpFetch | undefined;
	/** The sign-ins of the connectors each person signs in to (`signin.ts`), made once the Harness is open. */
	signIns(): SignIns;
	/** The key `person` typed for connector `connector`, sealed, when their connection to it is one; read at each request. */
	personalKeyOf(person: string, connector: string): Promise<Sealed | undefined>;
	/**
	 * Forget `sealed`, the key `person` typed for connector `connector`, which its server refused, on a connection of its
	 * own too, while it is still their connection to it; returns whether they are still connected to it
	 * (`forgetPersonalKey` in `connectors.ts`).
	 */
	forgetPersonalKey(person: string, connector: string, sealed: Sealed): Promise<boolean>;
	/** How long checking a person's key that its server refused may take; KEY_CHECK_MS without it. */
	keyCheckMs?: number;
	/** Whether `person` is connected to connector `connector` now, with their key or a sign-in's token; read at each call. */
	isConnected(person: string, connector: string): Promise<boolean>;
	/**
	 * Whose sign-in or key a call of conversation `id` carries: its owner's while it is private; none once it is
	 * shared, since nobody connects for another person.
	 */
	personOf(id: ConversationId): Promise<string | undefined>;
	/** The family calendar's client for `key`, and its extension. */
	calendar(key: CalendarKey): { client: CalendarClient; extension: Extension };
	/** The interface's names for the tools; the host writes a catalog tool's, and asks the model for a built-in one's. */
	labels: ToolLabels;
	name(tools: readonly { name: string; description: string }[]): void;
	/** What the family's apps add around the model's calls of their service (`apps-calls.ts`). */
	appsHooks?(): McpHooks;
	/** When a call of tool `name` asks first whatever its mode, as the family's apps say (`apps-calls.ts`). */
	asksWhen?(name: string): AskWhen | undefined;
	/** The deployment's own Cliquet, when it has one: the family's apps service is reached through it. */
	familyApps?: FamilyAppsReach;
};

/** How the family's apps service is reached. */
type FamilyAppsReach = {
	/** Its endpoint's address, and the bearer its requests carry as `caller`, the family's account by default. */
	connection(caller?: AppsCaller): AppsConnection;
	/**
	 * Whom a call of tool `tool` (the service's name) with `args` in conversation `id` acts as, or the sentence the model
	 * reads when nobody may make it (`cliquet-accounts.ts`).
	 */
	callerOf(id: ConversationId, tool: string, args: unknown): Promise<AppsCaller | { refused: string }>;
	/** The connection to open instead of the network, with the headers given: the faux Cliquet's (`dev-apps.ts`). */
	connect?(url: string, headers: Record<string, string>): Promise<McpConnection>;
	/** What to do once the service is listed after it could not be at the start: what failed with it then. */
	listed?(): void;
	/** The first wait before the service, which could not be listed, is listed again: FAMILY_FIRST_RETRY_MS. */
	retryMs?: number;
};

/** How often, at most, the family's apps service is listed again while it could not be. */
const FAMILY_RETRY_MS = 60_000;
/**
 * The first wait before the family's apps service, which could not be listed since the start, is listed again on its
 * own, doubled after each failure up to FAMILY_RETRY_MS.
 */
const FAMILY_FIRST_RETRY_MS = 2_000;

/** What the model reads when a connector each person's is called in a shared conversation. */
const SHARED_REFUSED =
	"This connector acts as one person, with their own sign-in or key, so it is not used in a shared conversation.";

/**
 * What the model reads when a connector each person's is called as a person not connected to it now: they never
 * connected it or disconnected, or their sign-in was never finished or has ended.
 */
const NOT_CONNECTED =
	"The person is not connected to this connector right now, so the call was not made. Tell them they can connect it in Settings, Connectors, then try again.";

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
	/** The family's apps service's tools as last listed, cleaned as a review cleans them, while it is installed. */
	let familyTools: CatalogEntry["tools"] = [];
	/** The host's default list, made again whenever what is installed changes. */
	let listed: Extension[] = [...deps.head, ...deps.tail];
	let queue: Promise<void> = Promise.resolve();
	/** The checks of a person's key under way, by connector and person (`forgetRefused`). */
	const checking = new Map<string, Promise<boolean>>();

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

	/** Install `approvals` again over every tool there is now, with the catalog's modes, and make the default list. */
	function reinstallApprovals(): void {
		const connectors = BUILT_IN_CONNECTORS.flatMap(extensionsOf);
		const extensions = [...deps.head, ...connectors, ...deps.tail];
		// The tools a connector set apart in an extension of their own, which a conversation adds (`McpPart`), and a
		// catalog connector's.
		const apart = [...builtIn.values()].flatMap(({ server }) => apartOf(server));
		const catalogExtensions = [...added.values()].flatMap(({ server }) => server.extensions);
		const tools = [...extensions, ...apart, ...catalogExtensions].flatMap((extension) => extension.tools ?? []);
		const approvals = approvalExtension(
			tools,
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

	/** Server options for catalog connector `id` at `address`: through `publicFetch`, with its key opened. */
	function optionsOf(id: string, address: string, key: CatalogKey | undefined): McpServerOptions {
		const connect = deps.connectionFor?.(address);
		return {
			name: id,
			url: address,
			headers: headersOf(key, id),
			fetch: deps.fetchFor?.(address) ?? publicFetch,
			...(connect === undefined ? {} : { connect }),
		};
	}

	/**
	 * Server options for connector `id` at `address` with a person's own key: `personalKey`'s header carries what `key`
	 * gives, read again at each request. Never through a connection that skips the headers (`connectionFor`).
	 */
	function keyedOptions(
		id: string,
		address: string,
		personalKey: PersonalKey,
		key: () => Promise<RequestKey | undefined>,
	): McpServerOptions {
		const { connect: _connect, fetch: send = publicFetch, ...options } = optionsOf(id, address, undefined);
		return {
			...options,
			fetch: keyedFetch(send, personalKey.header, async () => {
				const sent = await key();
				return sent === undefined ? undefined : { ...sent, value: personalKeyValue(personalKey, sent.value) };
			}),
		};
	}

	/**
	 * The key `person` keeps for connector `id` at `address`, opened, with how to forget it once its server refuses it;
	 * `undefined` for none, or one that does not open, which the log says.
	 */
	async function personalKey(
		person: string,
		id: string,
		address: string,
		keyed: PersonalKey,
	): Promise<RequestKey | undefined> {
		const sealed = await deps.personalKeyOf(person, id);
		if (sealed === undefined) {
			return undefined;
		}
		const value = deps.sealer?.open(sealed, personalKeyPurpose(id, person));
		if (value === undefined) {
			console.error(`a key typed for the ${id} connector does not open with CONNECTOR_KEY; its calls are refused`);
			return undefined;
		}
		const refused = () => refuses(person, id, address, keyed, sealed, value);
		return { value, forget: () => forgetRefused(person, id, sealed, refused) };
	}

	/**
	 * Forget `sealed`, the key `person` keeps for connector `id`, which its server refused, if `refused` finds it refused
	 * on a connection of its own too, while it is still their connection; returns whether they are still connected. Their
	 * refusals at the same time share one check: one of a key typed meanwhile reads it kept, and its next call checks it.
	 */
	function forgetRefused(
		person: string,
		id: string,
		sealed: Sealed,
		refused: () => Promise<boolean>,
	): Promise<boolean> {
		const at = JSON.stringify([id, person]);
		const under = checking.get(at);
		if (under !== undefined) {
			return under;
		}
		const held = (async () => {
			if (!(await refused())) {
				return true;
			}
			return deps.forgetPersonalKey(person, id, sealed).catch((error: unknown) => {
				// Not forgotten: it is still their connection, which Settings shows.
				console.error(`forgetting a key the ${id} connector refused failed`, error);
				return true;
			});
		})();
		checking.set(at, held);
		void held.finally(() => checking.delete(at));
		return held;
	}

	/**
	 * Whether the server at `address` refuses `value`, the key `person` keeps for connector `id`, sealed as `sealed`, with
	 * a 401, read once on a connection of its own, as when they typed it (`readOptions`). Not when it lists its tools, nor
	 * when it answers with a 403, which a firewall or a rate limit may, fails any other way, or takes longer than
	 * KEY_CHECK_MS: it may well take the key later. Once this is over, or the key is not their connection any more, it
	 * sends nothing more; in the second case `forgetPersonalKey` says whether they are still connected.
	 */
	async function refuses(
		person: string,
		id: string,
		address: string,
		keyed: PersonalKey,
		sealed: Sealed,
		value: string,
	): Promise<boolean> {
		const ms = deps.keyCheckMs ?? KEY_CHECK_MS;
		let over = false;
		const options = keyedOptions(id, address, keyed, async () => {
			const kept = await deps.personalKeyOf(person, id);
			return !over && kept !== undefined && sameSealed(kept, sealed) ? { value } : undefined;
		});
		try {
			await within(readMcpServer(options), ms, `checking a key of the ${id} connector`);
			return false;
		} catch (error) {
			return error instanceof PersonalKeyError && (error.status === 401 || error.outcome === "gone");
		} finally {
			over = true;
		}
	}

	/**
	 * Server options for connector `entry`, each person's, as `person`, by what their connection to it holds: their key,
	 * when it is one or the connector takes no sign-in, else their sign-in. One or the other, never both.
	 */
	async function personalOptions(
		entry: Pick<CatalogEntry, "id" | "address" | "signIn" | "personalKey">,
		person: string,
	): Promise<McpServerOptions> {
		const { id, address, personalKey: keyed } = entry;
		if (keyed !== undefined && (entry.signIn === undefined || (await deps.personalKeyOf(person, id)) !== undefined)) {
			return keyedOptions(id, address, keyed, () => personalKey(person, id, address, keyed));
		}
		return signedInOptions(id, address, { person });
	}

	/** Server options to read the server at `address` once for connector `id`, as `as` says. */
	async function readOptions(address: string, as: ReadAs, id: string): Promise<McpServerOptions> {
		// A key typed is no one's connection yet: one the server refuses ends nothing, so it is never checked again.
		if ("typed" in as) {
			const { value, ...keyed } = as.typed;
			return keyedOptions(id, address, keyed, async () => ({ value }));
		}
		if ("own" in as) {
			const entry = state?.entries[id];
			if (entry === undefined) {
				throw new CatalogError("gone");
			}
			return personalOptions(entry, as.own);
		}
		return "signIn" in as ? signedInOptions(id, address, as.signIn) : optionsOf(id, address, as.key);
	}

	/**
	 * The person whose connection a call of conversation `id` to connector `connector`, each person's, carries; else the
	 * sentence the model reads, before any request: nobody's in a shared conversation, and nothing for a person not
	 * connected to it now, whose call would reach the server with no key or token.
	 */
	async function connectedPersonOf(connector: string, id: ConversationId): Promise<string | { refused: string }> {
		const person = await deps.personOf(id);
		if (person === undefined) {
			return { refused: SHARED_REFUSED };
		}
		return (await deps.isConnected(person, connector)) ? person : { refused: NOT_CONNECTED };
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

	/**
	 * The family's apps service's options as `caller`, the family's account by default: its endpoint, as the bearer of
	 * that account, with plain `fetch`, since its address is private by design, and its screens drawn.
	 */
	function familyOptions(reach: FamilyAppsReach, caller?: AppsCaller): McpServerOptions {
		const connection = reach.connection(caller);
		const { url } = connection;
		const open = reach.connect;
		return {
			name: FAMILY_APPS,
			url,
			screens: true,
			authProvider: bearerAuth(connection),
			...(open === undefined ? {} : { connect: bearerConnection(connection, (headers) => open(url, headers)) }),
		};
	}

	/**
	 * List the family's apps service's tools as the family's account, which may build, and build it again when they or
	 * its guidance changed: cleaned as a review cleans them, the builder's apart, with the hooks of the family's apps,
	 * each call made as whom it acts as. Throws when it cannot be listed.
	 */
	async function listFamily(reach: FamilyAppsReach): Promise<void> {
		const options = familyOptions(reach);
		const read = reviewed(await readMcpServer(options), FAMILY_APPS);
		// Their modes are the approvals' business, and a tool's screens' page changes with each version of the service.
		const fingerprint = JSON.stringify({
			guidance: read.guidance,
			tools: read.tools.map(({ mode: _mode, resourceUri, ...tool }) => ({
				...tool,
				screens: resourceUri !== undefined,
			})),
		});
		const before = builtIn.get(FAMILY_APPS);
		familyTools = read.tools;
		if (before?.fingerprint === fingerprint) {
			return;
		}
		const guidance = splitGuidance(read.guidance);
		const server = storedMcpServer(
			options,
			{
				tools: read.tools.map(toolOf),
				...(guidance.endpoint === undefined ? {} : { instructions: guidance.endpoint }),
			},
			"",
			deps.appsHooks?.(),
			{
				name: APPS_BUILDER_EXTENSION,
				tools: isBuilderTool,
				...(guidance.builder === undefined ? {} : { instructions: guidance.builder }),
			},
			{
				of: async (id, tool, args) => {
					const caller = await reach.callerOf(id, tool, args);
					return "refused" in caller ? caller : callerKey(caller);
				},
				optionsFor: (key) => familyOptions(reach, callerOfKey(key)),
			},
		);
		swapServer(before?.server, server);
		builtIn.set(FAMILY_APPS, { server, fingerprint });
		deps.name(server.tools);
		reinstallApprovals();
		tell();
	}

	/** Who hears that what is installed changed (`subscribe`). */
	const listeners = new Set<() => void>();
	const tell = () => {
		for (const listener of listeners) {
			listener();
		}
	};

	/**
	 * The listing of the family's apps service under way, which a second asker shares, and when the last began: never
	 * before the start's.
	 */
	let relisting: Promise<void> | undefined;
	let relistedAt: number | undefined;

	/** The next listing on its own while the family's apps service was never listed, and the wait before the one after. */
	let retrying: ReturnType<typeof setTimeout> | undefined;
	let retryWait: number | undefined;
	let closed = false;

	/** Whether the family's apps service is installed, as once it was listed. */
	const familyInstalled = () => builtIn.has(FAMILY_APPS);

	/**
	 * List the family's apps service again on its own, while it was never listed, as when Cliquet was not listening yet
	 * at the start: after a wait doubled each time, until a listing works, then what failed with it (`listed`).
	 */
	function retryFamily(reach: FamilyAppsReach): void {
		if (retrying !== undefined || closed || familyInstalled()) {
			return;
		}
		const wait = retryWait ?? reach.retryMs ?? FAMILY_FIRST_RETRY_MS;
		retryWait = Math.min(wait * 2, FAMILY_RETRY_MS);
		retrying = setTimeout(() => {
			retrying = undefined;
			void (async () => {
				// A listing that fails tries again on its own (`relist`).
				await relist();
				if (familyInstalled() && !closed) {
					retryWait = undefined;
					reach.listed?.();
				}
			})();
		}, wait);
		retrying.unref?.();
	}

	/**
	 * List the family's apps service's tools again (`listFamily`), or share the listing under way. Never throws: while
	 * it was never listed, it is listed again on its own (`retryFamily`).
	 */
	function relist(): Promise<void> {
		const reach = deps.familyApps;
		if (reach === undefined) {
			return Promise.resolve();
		}
		relisting ??= (async () => {
			relistedAt = Date.now();
			try {
				await listFamily(reach);
			} catch (error) {
				console.error("listing the family's apps service failed; its tools stay as they were", error);
			}
			retryFamily(reach);
		})().finally(() => {
			relisting = undefined;
		});
		return relisting;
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
		const names = allExtensionsOf(connector).flatMap((extension) => (extension.tools ?? []).map((tool) => tool.name));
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
			if (typed !== undefined && deps.sealer?.open(typed, keyPurpose(id)) !== undefined) {
				return "typed";
			}
			const mcp = connector.mcp;
			const deployed = mcp === undefined ? config.googleCalendar : config[mcp.key];
			return deployed === undefined ? "none" : "deployment";
		},
		/** The catalog as last applied, which the connectors and the modes read. */
		state: () => state,
		/**
		 * The family's apps service as installed now: its endpoint, and whether it lists the builder's tools, which it
		 * does only for an account that may build; `undefined` while it is not. One there could not be listed is listed
		 * again, once a minute at most, besides on its own (`retryFamily`).
		 */
		appsService(): { endpoint: AppsServerInstalled; builds: boolean } | undefined {
			const direct = builtIn.get(FAMILY_APPS)?.server.direct;
			if (direct === undefined) {
				if (relistedAt !== undefined && relistedAt <= Date.now() - FAMILY_RETRY_MS) {
					void relist();
				}
				return undefined;
			}
			return { endpoint: { entry: { id: FAMILY_APPS, tools: familyTools }, direct }, builds: buildsApps(familyTools) };
		},
		/** Whether the deployment has a Cliquet of its own, which the family's apps come from, reachable or not. */
		appsOn: () => deps.familyApps !== undefined,
		/** List the family's apps service's tools again, as the night and the Apps page do; settles once listed. */
		relist,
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
			closed = true;
			clearTimeout(retrying);
			await Promise.all(
				[...[...builtIn.values(), ...added.values()].map((connected) => connected.server), ...retiring].map((server) =>
					server.close(),
				),
			);
		},
	};
}

export type ConnectorHost = ReturnType<typeof connectorHost>;
