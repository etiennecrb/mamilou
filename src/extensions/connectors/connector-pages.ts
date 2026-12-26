// What the connectors' pages do: a person's own connections and switches, in Settings, and the owner's catalog.

import { mcpToolName } from "../../shared/mcp-names.ts";
import { plain } from "../../shared/stored.ts";
import { modeIn, type ownModes } from "../approvals/modes.ts";
import type { OwnersCatalog } from "./catalog.ts";
import { CatalogError, type CatalogPage, catalogToolOf, type Mode, type ToolRow } from "./catalog-model.ts";
import type { ConnectorHost } from "./connector-host.ts";
import { BUILT_IN_CONNECTORS, builtInView, personalOf, takesKey } from "./connector-model.ts";
import type { Connectors } from "./connectors.ts";
import type { SignIns } from "./signin.ts";

type ConnectorPagesDeps = {
	/** The owner's catalog, which also keeps the key a person typed for a connector each person's. */
	catalog: OwnersCatalog;
	/** Each person's switches, and their conversations'. */
	connectors: Connectors;
	/** The modes each person sets for themselves on the tools of the connectors each person's. */
	ownModes: ReturnType<typeof ownModes>;
	signIns: SignIns;
	/** What is connected now, whose open connection a changed sign-in or key closes. */
	host: Pick<ConnectorHost, "tools" | "keyOf" | "drop">;
	/** Whether each call of tool `tool` asks a person first whatever its mode, so that it has none to set. */
	alwaysAsks: (tool: string) => boolean;
};

export function connectorPages({ catalog, connectors, ownModes, signIns, host, alwaysAsks }: ConnectorPagesDeps) {
	// What the owner's page reaches of it: everything but a person's own key, which only that person saves
	// (`connectors.saveKey`), closing their open connection as it does.
	const { saveKey: _personsOwn, ...ownersCatalog } = catalog;

	/** The owner's page: every connector, with its tools' modes, and the app's own tools. */
	async function page(person: string): Promise<CatalogPage> {
		const [state, settings] = await Promise.all([catalog.state(), connectors.of(person).settings()]);
		const tools = host.tools();
		const row = (name: string): ToolRow => ({ name, mode: modeIn(state, name), closed: alwaysAsks(name) });
		const available = (id: string) => settings.some((listed) => listed.connector.id === id && listed.available);
		return {
			sealing: catalog.sealing,
			// One that takes no key is the deployment's to set up: until it is, there is nothing to show of it.
			builtIn: BUILT_IN_CONNECTORS.filter((connector) => takesKey(connector) || available(connector.id)).map(
				(connector) => {
					const calendarId = state.builtIn[connector.id]?.calendarId;
					return {
						connector: builtInView(connector),
						available: available(connector.id),
						on: state.builtIn[connector.id]?.on ?? true,
						keyed: takesKey(connector),
						key: host.keyOf(connector.id),
						calendar: connector.id === "calendar",
						...(calendarId === undefined ? {} : { calendarId }),
						tools: (tools.builtIn[connector.id] ?? []).map(row),
					};
				},
			),
			// Never a key or a client's secret: a key's header, and how each person connects one each person's.
			added: Object.values(state.entries).map(({ key, tools: listed, signIn, personalKey, ...entry }) => ({
				...plain(entry),
				...(key === undefined ? {} : { header: key.header }),
				...personalOf(plain({ signIn, personalKey })),
				tools: listed.map((tool) => ({ name: mcpToolName(entry.id, tool.name), mode: tool.mode, closed: false })),
			})),
			own: tools.own.map(row),
		};
	}

	/** Set tool `name`'s mode: a catalog connector's in its entry, any other's beside them. */
	async function setMode(name: string, mode: Mode): Promise<void> {
		const added = catalogToolOf(await catalog.state(), name);
		if (added !== undefined) {
			await catalog.update(added.entry.id, { modes: { [added.tool.name]: mode } });
			return;
		}
		if (alwaysAsks(name)) {
			throw new CatalogError("gone");
		}
		await catalog.modes({ [name]: mode });
	}

	return {
		/**
		 * `person`'s connectors in Settings, and the switches of the conversations they write in (`connectors.ts`), and
		 * their own connections to the ones each person's: their sign-ins (`signin.ts`) and their keys (`catalog.ts`).
		 */
		of: (person: string) => ({
			...connectors.of(person),
			/**
			 * The tools of connector `id`, each person's, with the modes they set for themselves, stricter than the
			 * owner's (`modes`), and setting one (`setMode`): an OwnModeError for a connector that is the family's, a tool
			 * not of it or a mode looser than the owner's. Their next call goes by it.
			 */
			...ownModes(person),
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
			...ownersCatalog,
			page: () => page(person),
			/** The owner signs in to review `id`'s server, to read it: the address their browser goes to. */
			async signInFor(id: string): Promise<URL> {
				const review = await catalog.review(id);
				if (review === undefined) {
					throw new CatalogError("gone");
				}
				return signIns.begin({ person, connector: review.connector, review: id });
			},
			setMode,
		}),
	};
}
