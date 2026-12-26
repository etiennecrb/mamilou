// The connectors' catalog as the owner has it, for the tests that build it without the whole app: what the app gives
// the connectors, nothing unless a test says otherwise, and the owner's catalog with its tools' modes in place, as
// `connector-modes.ts` keeps the two in step.
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import { builtInConnectors } from "../src/agent/built-in-connectors.ts";
import { ownersCatalog, reviewKeeper, startsOn } from "../src/agent/connector-modes.ts";
import type { Mode } from "../src/extensions/approvals/approvals-needs.ts";
import {
	Modes,
	type ModesByTool,
	modeIn,
	ownersModes,
	setModes,
	turnedOff,
} from "../src/extensions/approvals/modes.ts";
import { calendarAccount } from "../src/extensions/calendar/calendar-account.ts";
import { builderGiven } from "../src/extensions/cliquet-apps/apps-builder.ts";
import { ACCESS_TOOLS } from "../src/extensions/cliquet-apps/apps-service.ts";
import { catalog } from "../src/extensions/connectors/catalog.ts";
import {
	Catalog,
	type CatalogEntry,
	type CatalogState,
	type CatalogTool,
	type Review,
} from "../src/extensions/connectors/catalog-model.ts";
import { builtInServer } from "../src/extensions/connectors/connector-model.ts";
import type { ConnectorsNeeds } from "../src/extensions/connectors/connectors-needs.ts";
import { publicFetch } from "../src/shared/address.ts";
import { mcpToolName } from "../src/shared/mcp-names.ts";
import { plain } from "../src/shared/stored.ts";

/** A connector the owner added, or its review, each of its tools with its mode. */
type WithModes<T extends { tools: CatalogTool[] }> = Omit<T, "tools"> & { tools: (CatalogTool & { mode: Mode })[] };
export type EntryWithModes = WithModes<CatalogEntry>;
/** The catalog and every mode the owner set, `modes` being those of the tools that are not an added connector's. */
export type StateWithModes = Omit<CatalogState, "entries" | "reviews"> & {
	entries: Record<string, EntryWithModes>;
	reviews: Record<string, WithModes<Review>>;
	modes: Record<string, Mode>;
};

/** The app's own connectors, with no key of the deployment's. */
export const BUILT_IN = builtInConnectors({ keys: {}, builderGiven });
const SERVERS = BUILT_IN.flatMap((connector) => builtInServer(connector) ?? []);
/** The mode a tool starts in, as the app says it. */
export const startOf = (name: string): Mode => startsOn(name, SERVERS);

/** The owner's modes on `harness`, read again as the app reads them: when what the owner changed is installed. */
export const modesOf = () => ownersModes({ startOf });

/** What the app gives the connectors on `harness`, but for what `given` says: nobody and nothing of its own. */
export function connectorNeeds(
	harness: () => Harness,
	modes: ReturnType<typeof modesOf>,
	given: Partial<ConnectorsNeeds> = {},
): ConnectorsNeeds {
	return {
		builtIn: BUILT_IN,
		head: [],
		tail: [],
		extras: {},
		approvals: () => {
			throw new Error("no approvals here");
		},
		readModes: () => modes.read(harness(), context),
		modeless: [],
		accounts: async () => new Map(),
		setLabel: () => undefined,
		nameTools: () => undefined,
		clientName: () => "Mamilou",
		handsOutAccess: (tool) => ACCESS_TOOLS.has(tool),
		offered: (name) => modes.mode(name) !== "never",
		turnedOff,
		keepReview: reviewKeeper(harness, context),
		audienceOf: async () => ({ owner: "me@localhost", shared: false }),
		isShared: async () => false,
		personOf: async () => undefined,
		connectionFor: () => undefined,
		fetchFor: () => undefined,
		signInFetchFor: () => publicFetch,
		tidy: async () => undefined,
		...given,
	};
}

/** Inside `tx`, store `entries` as connectors the owner confirmed, their tools' modes with the owner's. */
export async function addEntries(tx: Tx, entries: readonly EntryWithModes[]): Promise<void> {
	const doc = await tx.doc(Catalog);
	for (const { tools, ...entry } of entries) {
		doc.entries[entry.id] = { ...entry, tools: tools.map(({ mode: _mode, ...tool }) => tool) };
		await setModes(tx, Object.fromEntries(tools.map(({ name, mode }) => [mcpToolName(entry.id, name), mode])));
	}
}

type OwnedDeps = Omit<Parameters<typeof catalog>[0], keyof ConnectorsNeeds | "context"> & {
	needs: ConnectorsNeeds;
	/** Told once a change is stored, for it to be installed. */
	changed: () => Promise<void>;
	alwaysAsks?: (name: string) => boolean;
};

/** The owner's catalog, with its tools' modes, and what a person's page and a sign-in do in it. */
export function ownedCatalog({ needs, changed, alwaysAsks = () => false, ...deps }: OwnedDeps) {
	const { harness } = deps;
	const owned = catalog({ ...needs, ...deps, context });
	const calendar = calendarAccount({
		deployed: undefined,
		sealer: deps.sealer,
		timeZone: "Europe/Paris",
		allowed: async () => undefined,
	});
	const theirs = ownersCatalog({
		harness,
		context,
		catalog: owned,
		calendar,
		startOf,
		alwaysAsks,
		changed,
	});
	return {
		...theirs,
		readSignedIn: owned.readSignedIn,
		saveKey: owned.saveKey,
		/** The catalog with every mode of the owner's, each where the connectors' page shows it. */
		async state(): Promise<StateWithModes> {
			const [state, stored] = await Promise.all([owned.state(), harness.snapshot(Modes, context)]);
			const { tools, reviews: proposed } = plain(stored ?? { tools: {}, reviews: {} });
			const added = new Set<string>();
			const withModes = <T extends { tools: CatalogTool[] }>(of: T, id: string, modes = tools): WithModes<T> => ({
				...of,
				tools: of.tools.map((tool) => {
					const called = mcpToolName(id, tool.name);
					added.add(called);
					return { ...tool, mode: modeIn(modes, called, startOf) };
				}),
			});
			const { entries, reviews, ...rest } = plain(state);
			return {
				...rest,
				entries: Object.fromEntries(Object.entries(entries).map(([id, entry]) => [id, withModes(entry, id)])),
				reviews: Object.fromEntries(
					Object.entries(reviews).map(([id, review]) => [
						id,
						withModes(review, review.connector, (proposed as Record<string, ModesByTool>)[id] ?? {}),
					]),
				),
				modes: Object.fromEntries(Object.entries(tools).filter(([name]) => !added.has(name))),
			};
		},
	};
}

export type OwnedCatalog = ReturnType<typeof ownedCatalog>;
