// The family's apps service, the built-in connector `family-apps`, as the connector host installs it
// (`connector-host.ts`). It is there when the deployment has a Cliquet of its own (`cliquet-accounts.ts`), at its
// private address, with plain `fetch`, each call through the connection of the account it acts as (`apps-callers.ts`).
// Its tools follow what the service lists to the family's account, which may build (`relist`): at the start, at night,
// when the Apps page opens and when a call names a tool it no longer has (`apps.ts`), and again while it could not be
// listed, on its own too until its first listing works, as when Cliquet was not listening yet at the start
// (`retryFamily`). A new listing builds it again, as `apps-service.ts` defines it: its screens drawn, the builder's
// tools apart, which making an app brings, and the hooks of the family's apps.

import type { ConversationId } from "@earendil-works/pi-durable";
import { type McpHooks, type McpServer, readMcpServer, storedMcpServer } from "../../shared/mcp.ts";
import { bearerAuth, bearerConnection } from "../../shared/mcp-auth.ts";
import type { McpConnection, McpServerOptions } from "../../shared/mcp-connection.ts";
import { reviewed, toolOf } from "../connectors/catalog-listing.ts";
import type { CatalogEntry } from "../connectors/catalog-model.ts";
import type { AppsInstalled } from "./apps-reach.ts";
import { APPS_BUILDER_EXTENSION, buildsApps, FAMILY_APPS, isBuilderTool, splitGuidance } from "./apps-service.ts";
import { type AppsCaller, type AppsConnection, callerKey, callerOfKey } from "./cliquet-accounts.ts";

/** How the family's apps service is reached. */
export type FamilyAppsReach = {
	/** Its endpoint's address, and the bearer its requests carry as `caller`, the family's account by default. */
	connection(caller?: AppsCaller): AppsConnection;
	/**
	 * Whom a call of tool `tool` (the service's name) with `args` in conversation `id` acts as, or the sentence the model
	 * reads when nobody may make it (`apps-callers.ts`).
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

/** The service as installed: its server, and what tells whether a listing changes it. */
type Installed = { server: McpServer; fingerprint: string };

/** What the listings work with: how the service is reached, when there is one, and the host that installs it. */
type AppsListingDeps = {
	reach: FamilyAppsReach | undefined;
	/** What the family's apps add around the model's calls of their service (`apps-calls.ts`). */
	hooks(): McpHooks | undefined;
	/** The service as the host has it installed now. */
	installed(): Installed | undefined;
	/** Install it in place of what is. */
	install(service: Installed): void;
};

export function appsListing({ reach, hooks, installed, install }: AppsListingDeps) {
	/** The family's apps service's tools as last listed, cleaned as a review cleans them, while it is installed. */
	let familyTools: CatalogEntry["tools"] = [];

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
		const before = installed();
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
			hooks(),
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
		install({ server, fingerprint });
	}

	/**
	 * The listing of the family's apps service under way, which a second asker shares, and when the last began: never
	 * before the start's.
	 */
	let relisting: Promise<void> | undefined;
	let relistedAt: number | undefined;

	/**
	 * The next listing on its own while the family's apps service was never listed, and the wait before the one after.
	 */
	let retrying: ReturnType<typeof setTimeout> | undefined;
	let retryWait: number | undefined;
	let closed = false;

	/** Whether the family's apps service is installed, as once it was listed. */
	const familyInstalled = () => installed() !== undefined;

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

	/**
	 * The family's apps service as installed now, and whether it lists the builder's tools, which it does only for an
	 * account that may build; `undefined` while it is not. One that could not be listed is listed again, once a
	 * minute at most, besides on its own (`retryFamily`).
	 */
	function service(): (AppsInstalled & { builds: boolean }) | undefined {
		const direct = installed()?.server.direct;
		if (direct === undefined) {
			if (relistedAt !== undefined && relistedAt <= Date.now() - FAMILY_RETRY_MS) {
				void relist();
			}
			return undefined;
		}
		return { direct, tools: familyTools, builds: buildsApps(familyTools) };
	}

	/** List it no more on its own: the app closes. */
	function stop(): void {
		closed = true;
		clearTimeout(retrying);
	}

	return { relist, service, stop };
}
