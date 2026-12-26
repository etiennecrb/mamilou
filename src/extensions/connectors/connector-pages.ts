// What the connectors' pages do: a person's own connections and switches, in Settings, and the owner's catalog. Who
// allows each tool's calls is not the connectors' to say: a page names the tools, and the app adds it.

import { mcpToolName } from "../../shared/mcp-names.ts";
import { plain } from "../../shared/stored.ts";
import type { OwnersCatalog } from "./catalog.ts";
import { CatalogError, type CatalogPage } from "./catalog-model.ts";
import type { ConnectorHost } from "./connector-host.ts";
import { builtInView, personalOf, takesKey } from "./connector-model.ts";
import type { Connectors } from "./connectors.ts";
import type { ConnectorsNeeds } from "./connectors-needs.ts";
import type { SignIns } from "./signin.ts";

type ConnectorPagesDeps = Pick<ConnectorsNeeds, "builtIn"> & {
	/** The owner's catalog, which also keeps the key a person typed for a connector each person's. */
	catalog: OwnersCatalog;
	/** Each person's switches, and their conversations'. */
	connectors: Connectors;
	signIns: SignIns;
	/** What is connected now, whose open connection a changed sign-in or key closes. */
	host: Pick<ConnectorHost, "tools" | "keyOf" | "drop">;
};

export function connectorPages({ builtIn, catalog, connectors, signIns, host }: ConnectorPagesDeps) {
	/** The owner's page: every connector, with its tools, and the app's own tools. */
	async function page(person: string): Promise<CatalogPage> {
		const [state, settings] = await Promise.all([catalog.state(), connectors.of(person).settings()]);
		const tools = host.tools();
		const available = (id: string) => settings.some((listed) => listed.connector.id === id && listed.available);
		return {
			sealing: catalog.sealing,
			// One that takes no key is the deployment's to set up: until it is, there is nothing to show of it.
			builtIn: builtIn
				.filter((connector) => takesKey(connector) || available(connector.id))
				.map((connector) => {
					const calendarId = state.builtIn[connector.id]?.calendarId;
					return {
						connector: builtInView(connector),
						available: available(connector.id),
						on: state.builtIn[connector.id]?.on ?? true,
						keyed: takesKey(connector),
						key: host.keyOf(connector.id),
						calendar: connector.account !== undefined,
						...(calendarId === undefined ? {} : { calendarId }),
						tools: tools.builtIn[connector.id] ?? [],
					};
				}),
			// Never a key or a client's secret: a key's header, and how each person connects one each person's.
			added: Object.values(state.entries).map(({ key, tools: listed, signIn, personalKey, ...entry }) => ({
				...plain(entry),
				...(key === undefined ? {} : { header: key.header }),
				...personalOf(plain({ signIn, personalKey })),
				tools: listed.map((tool) => mcpToolName(entry.id, tool.name)),
			})),
			own: tools.own,
		};
	}

	return {
		/**
		 * `person`'s connectors in Settings, and the switches of the conversations they write in (`connectors.ts`), and
		 * their own connections to the ones each person's: their sign-ins (`signin.ts`) and their keys (`catalog.ts`).
		 */
		of: (person: string) => ({
			...connectors.of(person),
			/** Start their sign-in to connector `id`: the address of the server's sign-in page their browser goes to. */
			connect: (id: string) => signIns.begin({ person, connector: id }),
			/**
			 * Keep `key`, which they typed for connector `id`, as their connection to it, once its server listed its tools
			 * with it: a CatalogError otherwise (`keyRefused`, `unreachable`, `badKey`, `noConnectorKey`, `gone`), and
			 * nothing kept. Their next call goes with it, in place of what they had.
			 */
			async saveKey(id: string, key: string): Promise<void> {
				await catalog.saveKey(person, id, key);
				await host.drop(id, person);
			},
			/**
			 * Forget their connection to connector `id`, a sign-in or a key: their conversations stop having it at their
			 * next message, and a call before that is refused.
			 */
			async disconnect(id: string): Promise<void> {
				await signIns.disconnect(person, id);
				await host.drop(id, person);
			},
			/**
			 * Their browser came back from a server's sign-in: keep what it gave, and, when it was the owner signing in to
			 * read a server for its review, read it. Returns the review it was for, when it was.
			 */
			async signedIn(answer: { state: string; code: string; iss?: string }): Promise<{ review?: string }> {
				const target = await signIns.finish(person, answer);
				await host.drop(target.connector, person);
				if (target.review === undefined) {
					return {};
				}
				await catalog.readSignedIn(target.review, await signIns.registeredOf(target));
				return { review: target.review };
			},
		}),
		/** The connectors' catalog, for the owner alone, `person` (`catalog.ts`). */
		owners: (person: string) => ({
			page: () => page(person),
			/** The owner signs in to review `id`'s server, to read it: the address their browser goes to. */
			async signInFor(id: string): Promise<URL> {
				const review = await catalog.review(id);
				if (review === undefined) {
					throw new CatalogError("gone");
				}
				return signIns.begin({ person, connector: review.connector, review: id });
			},
		}),
	};
}
