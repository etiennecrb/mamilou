// The connectors' catalog as the app keeps it: what the owner decided about each connector, on their page
// (`/connectors`). The built-in connectors are in the code (`connector-model.ts`); here are their default, the key the
// owner typed for one, and the modes the owner gave the tools that are not a catalog connector's. Beside them are the
// connectors the owner added: a remote MCP server each, at a public https address (`address.ts`). Each is the family's,
// with a key of the family's or none, or each person's (`isPersonal`), which each person connects with their own
// sign-in (`signin.ts`), their own key, sent in the header the owner named after the word they named, or either way.
//
// The interface reads this module for its types and limits, so it reaches no configuration.

import type { Context } from "@earendil-works/chord/context";
import { defineDoc, type Harness, type JsonObject } from "@earendil-works/pi-durable";
import type { AddressProblem } from "../../shared/address.ts";
import { mcpToolName } from "../../shared/mcp-names.ts";
import type { Sealed } from "../../shared/seal.ts";
import { visibleLine } from "../../shared/text.ts";
import { FAMILY_APPS, familyAppsMode, isBuilderTool, PANELS } from "../cliquet-apps/apps-service.ts";
import type { ConnectorView, PersonalWays } from "./connector-model.ts";

/** Who allows a tool's call (`modes.ts`): never offered, asked on a card, judged by the guard, or always allowed. */
export type Mode = "never" | "ask" | "auto" | "always";

/** The modes, in the order the page offers them. */
export const MODES_LISTED: readonly Mode[] = ["always", "auto", "ask", "never"];

/** Longest name of a connector. */
export const CONNECTOR_LABEL_MAX = 40;
/** Longest sentence of a connector: what it is for, in Settings and the prompt. */
export const CONNECTOR_SENTENCE_MAX = 200;
/** Longest header name a key goes in. */
export const KEY_HEADER_MAX = 64;
/** Longest word before each person's key in its header, such as `Bearer`. */
export const KEY_PREFIX_MAX = 32;
/** Longest key: a service account's JSON key, the family calendar's, is the longest kind. */
export const KEY_MAX = 8_000;
/** Longest calendar ID. */
export const CALENDAR_ID_MAX = 300;

/** A connector's id: the namespace of its tools' names, fixed once it is made. */
const CONNECTOR_ID = /^[a-z0-9]{1,20}$/;

/** Whether `id` can be a connector's, built in or added. */
export function isConnectorId(id: string): boolean {
	return CONNECTOR_ID.test(id);
}

/** A tool as the owner reviewed it, and its mode. */
export type CatalogTool = {
	/** Its name on the server, which the model's name is made from (`mcpToolName`). */
	name: string;
	title?: string;
	description: string;
	inputSchema: JsonObject;
	annotations?: Hints;
	/** The `ui://` page that draws the tool's screens, when it shows one (MCP Apps' `_meta.ui.resourceUri`). */
	resourceUri?: string;
	mode: Mode;
};

/** What the server says of a tool (MCP's annotations), as stored. */
export type Hints = {
	readOnlyHint?: boolean;
	destructiveHint?: boolean;
	idempotentHint?: boolean;
	openWorldHint?: boolean;
};

/** A key of the family's, sent in one header, sealed. */
export type CatalogKey = { header: string; sealed: Sealed };

/**
 * How a connector that takes each person's sign-in identifies itself to its server: the client ID the owner typed, with
 * its secret, for a server that does not let a client register itself, else the registration made at the review.
 * Each is sealed (`signInPurpose`).
 */
export type SignInClient = { clientId?: string; clientSecret?: Sealed; registered?: Sealed };

/**
 * The header each person's own key goes in, for a connector each person connects with a key of their own, and the word
 * before the key in it, such as `Bearer`: the owner's, fixed once the connector is added.
 */
export type PersonalKey = { header: string; prefix?: string };

/** A connector the owner added. */
export type CatalogEntry = {
	/** The namespace of its tools (`mcp__<id>__…`) and its extension (`mcp-<id>`): fixed, transcripts name it. */
	id: string;
	label: string;
	/** What it is for: Settings shows it, and it opens the connector's section of the prompt. */
	sentence: string;
	/** The owner's own sentence, when the one kept is Mamilou's tidying of it. */
	sentenceYours?: string;
	address: string;
	key?: CatalogKey;
	/**
	 * Present when each person signs in. With it or `personalKey`, the connector is each person's (`isPersonal`): it
	 * has no key of the family's, and is in their private conversations only.
	 */
	signIn?: SignInClient;
	/** Present when each person types a key of their own, beside a sign-in or alone. */
	personalKey?: PersonalKey;
	/** What a person who never chose has. */
	on: boolean;
	tools: CatalogTool[];
	guidance?: string;
	by: string;
	at: number;
};

/** What changed since the last review, for a connector read again. */
export type ReviewChanges = { added: string[]; removed: string[]; changed: string[]; guidance: boolean };

/** A server read for the owner's review, waiting for their answer. */
export type Review = {
	id: string;
	/** The id the connector has, or takes once confirmed: its key is sealed for it. */
	connector: string;
	/** Whether it is one already there, read again. */
	again?: boolean;
	label: string;
	sentence: string;
	/** The sentence as Mamilou tidied it, when she did. */
	tidied?: string;
	address: string;
	key?: CatalogKey;
	/**
	 * For a server each person signs in to, its client. It is read as the owner once they signed in to it
	 * (`readSignedIn`): until then it has no tools (`waitsForSignIn`), and its page sends the owner to sign in.
	 */
	signIn?: SignInClient;
	/** For a server each person types a key of their own for: the header it goes in, and the word before it. */
	personalKey?: PersonalKey;
	tools: CatalogTool[];
	guidance?: string;
	changes?: ReviewChanges;
	by: string;
	at: number;
};

/** What the owner chose for a built-in connector. */
type BuiltInChoice = {
	on?: boolean;
	/** A key typed in place of the deployment's, sealed. */
	key?: Sealed;
	/** The family calendar's ID, typed with its key. */
	calendarId?: string;
};

/** The catalog as stored. */
export type CatalogState = {
	entries: Record<string, CatalogEntry>;
	builtIn: Record<string, BuiltInChoice>;
	/** The modes the owner gave the tools that are not a catalog connector's, by the name the model calls them by. */
	modes: Record<string, Mode>;
	reviews: Record<string, Review>;
	/**
	 * The ids of the connectors removed, never given again: what a conversation allowed of one, its switches and its
	 * transcripts name it, and must not reach another server.
	 */
	retired?: string[];
};

/**
 * A catalog as version 1 stored it, when the owner marked an entry as the family's apps service, `appsService`, whose
 * tools followed what the service listed (`followed`), keeping the modes of those it dropped (`modesKept`).
 */
type CatalogV1 = Omit<CatalogState, "entries"> & {
	entries: Record<string, CatalogEntry & { followed?: unknown; modesKept?: Record<string, Mode> }>;
	appsService?: string;
};

/**
 * A tool of the entry that was marked as the family's apps service, as the plain connector it becomes keeps it: the
 * builder's, deleting an app, and the panels' uploads go Never. Marked, the builder's came only to a conversation
 * making an app, and a publish over an app's data asked first; a plain connector's tools go to every conversation, and
 * only the built-in connector's publish asks. The owner may set them again on their page.
 */
function unmarkedTool(tool: CatalogTool): CatalogTool {
	const uploads = Object.values(PANELS).some((panel) => panel.calls === tool.name);
	return isBuilderTool(tool.name) || uploads ? { ...tool, mode: "never" } : tool;
}

/**
 * A version 1 catalog as version 2: the entry marked as the family's apps service is a plain connector, with its id,
 * its builder's tools Never (`unmarkedTool`); and the modes the owner gave its tools, but those the service's table
 * gives them, go with the built-in connector's tools of the same name (`family-apps`), unless the owner set one of
 * those already.
 */
function catalogToV2(value: JsonObject): CatalogState {
	const { appsService, ...old } = value as unknown as CatalogV1;
	const entries = Object.fromEntries(
		Object.entries(old.entries).map(([id, { followed: _followed, modesKept: _kept, ...entry }]) => [
			id,
			id === appsService ? { ...entry, tools: entry.tools.map(unmarkedTool) } : entry,
		]),
	);
	const marked = appsService === undefined ? undefined : old.entries[appsService];
	const modes = { ...old.modes };
	const owners: [string, Mode][] = [
		...(marked?.tools ?? []).map((tool): [string, Mode] => [tool.name, tool.mode]),
		...Object.entries(marked?.modesKept ?? {}),
	];
	for (const [tool, mode] of owners) {
		const name = mcpToolName(FAMILY_APPS, tool);
		if (mode !== familyAppsMode(name) && !Object.hasOwn(modes, name)) {
			modes[name] = mode;
		}
	}
	return { ...old, entries, modes };
}

/** Changed only on the owner's page: every change is stored whole. Version 2 ended marking an entry (`catalogToV2`). */
export const Catalog = defineDoc<CatalogState>({
	kind: "connectors.catalog",
	version: 2,
	scope: "session",
	initial: () => ({ entries: {}, builtIn: {}, modes: {}, reviews: {} }),
	migrate: (value, fromVersion) => (fromVersion >= 2 ? (value as unknown as CatalogState) : catalogToV2(value)),
	checkpointWhen: () => true,
});

/** The catalog as it is now, outside any commit. */
export async function readCatalog(read: Pick<Harness, "snapshot">, context: Context): Promise<CatalogState> {
	return (await read.snapshot(Catalog, context)) ?? Catalog.definition.initial();
}

/** A tool as the owner's page lists it: its model-facing name, its mode, and whether it has none, each of its calls asking. */
export type ToolRow = { name: string; mode: Mode; closed: boolean };

/** A built-in connector as the owner's page shows it, with where its key comes from when it takes one. */
export type BuiltInRow = {
	connector: ConnectorView;
	available: boolean;
	on: boolean;
	/** Whether the owner may type a key for it: none for the family's apps, which the deployment's Cliquet sets up. */
	keyed: boolean;
	key: "typed" | "deployment" | "none";
	/** Whether its key is a service account's JSON key, with a calendar ID beside it. */
	calendar: boolean;
	calendarId?: string;
	tools: ToolRow[];
};

/** A connector the owner added, as their page shows it: never its key, only the header it goes in. */
export type AddedRow = Omit<CatalogEntry, "key" | "tools" | "signIn" | "personalKey"> & {
	/** The header the family's key goes in, when it has one. */
	header?: string;
	/** For a connector each person's: how each connects it. Absent for the family's. */
	personal?: PersonalWays;
	tools: ToolRow[];
};

/** The owner's page: whether keys can be typed, the built-in connectors, the ones added, the app's own tools. */
export type CatalogPage = { sealing: boolean; builtIn: BuiltInRow[]; added: AddedRow[]; own: ToolRow[] };

/** Why the catalog refused something, as the owner's page says it (`catalog…` copy in `i18n.ts`). */
export type CatalogProblem =
	| AddressProblem
	| "noLabel"
	| "noSentence"
	| "badKey"
	| "noConnectorKey"
	| "noAppUrl"
	| "notConnected"
	| "notSignedIn"
	| "signInRefused"
	| "keyRefused"
	| "keyHeld"
	| "unreachable"
	| "tooLarge"
	| "noTools"
	| "gone";

/** A refusal of the catalog's, with the reason the page shows. */
export class CatalogError extends Error {
	constructor(readonly problem: CatalogProblem) {
		super(`catalog: ${problem}`);
	}
}

/** The connector `id` names, an id a request may make up: never a name that every object has. */
export function entryOf(state: Pick<CatalogState, "entries">, id: string): CatalogEntry | undefined {
	return Object.hasOwn(state.entries, id) ? state.entries[id] : undefined;
}

/** Longest client ID or secret the owner types for a server that lets no client register itself. */
export const CLIENT_MAX = 500;

/** Each catalog connector's tool by the name the model calls it, for each catalog state, made once per state. */
const toolsByName = new WeakMap<CatalogState, ReadonlyMap<string, { entry: CatalogEntry; tool: CatalogTool }>>();

/** The catalog connector's tool the model calls `name`, with its connector, or `undefined` for any other tool. */
export function catalogToolOf(
	state: CatalogState | undefined,
	name: string,
): { entry: CatalogEntry; tool: CatalogTool } | undefined {
	if (state === undefined) {
		return undefined;
	}
	let byName = toolsByName.get(state);
	if (byName === undefined) {
		byName = new Map(
			Object.values(state.entries).flatMap((entry) =>
				entry.tools.map((tool) => [mcpToolName(entry.id, tool.name), { entry, tool }] as const),
			),
		);
		toolsByName.set(state, byName);
	}
	return byName.get(name);
}

/** Whether review `review` waits for the owner to sign in to its server before it can be read and confirmed. */
export function waitsForSignIn(review: Review): boolean {
	return review.signIn !== undefined && review.tools.length === 0;
}

/** A label as the owner typed it, cleaned, or a CatalogError when it is empty or too long. */
export function checkedLabel(text: string): string {
	const label = visibleLine(text).trim();
	if (label === "" || label.length > CONNECTOR_LABEL_MAX) {
		throw new CatalogError("noLabel");
	}
	return label;
}

/** A sentence as the owner typed it, cleaned, or a CatalogError when it is empty or too long. */
export function checkedSentence(text: string): string {
	const sentence = visibleLine(text).trim();
	if (sentence === "" || sentence.length > CONNECTOR_SENTENCE_MAX) {
		throw new CatalogError("noSentence");
	}
	return sentence;
}
