// The connectors' catalog as the app keeps it: what the owner decided about each connector, on their page
// (`/connectors`). The built-in connectors are the app's list (`BuiltInConnector`); here are their default and the key
// the owner typed for one. Beside them are the connectors the owner added: a remote MCP server each, at a public https
// address (`address.ts`). Each is the family's, with a key of the family's or none, or each person's (`isPersonal`),
// which each person connects with their own sign-in (`signin.ts`), their own key, sent in the header the owner named
// after the word they named, or either way.
//
// The interface reads this module for its types and limits, so it reaches no configuration.

import type { Context } from "@earendil-works/chord/context";
import { defineDoc, type Harness, type Tx } from "@earendil-works/pi-durable";
import type { AddressProblem } from "../../shared/address.ts";
import type { ListedTool } from "../../shared/mcp-listing.ts";
import { mcpToolName } from "../../shared/mcp-names.ts";
import type { Sealed } from "../../shared/seal.ts";
import { plain } from "../../shared/stored.ts";
import { visibleLine } from "../../shared/text.ts";
import { type ConnectorView, isPersonal, type PersonalWays } from "./connector-model.ts";

/** Longest name of a connector. */
export const CONNECTOR_LABEL_MAX = 40;
/** Longest sentence of a connector: what it is for, in Settings and the prompt. */
export const CONNECTOR_SENTENCE_MAX = 200;
/** Longest header name a key goes in. */
export const KEY_HEADER_MAX = 64;
/** Longest word before each person's key in its header, such as `Bearer`. */
export const KEY_PREFIX_MAX = 32;
/** Longest key. */
export const KEY_MAX = 8_000;

/** A connector's id: the namespace of its tools' names, fixed once it is made. */
const CONNECTOR_ID = /^[a-z0-9]{1,20}$/;

/** Whether `id` can be a connector's, built in or added. */
export function isConnectorId(id: string): boolean {
	return CONNECTOR_ID.test(id);
}

/** A tool as the owner reviewed it. Who allows its calls is kept apart, by whoever keeps the modes. */
export type CatalogTool = ListedTool;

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
};

/** The catalog as stored. */
export type CatalogState = {
	entries: Record<string, CatalogEntry>;
	builtIn: Record<string, BuiltInChoice>;
	reviews: Record<string, Review>;
	/**
	 * The ids of the connectors removed, never given again: what a conversation allowed of one, its switches and its
	 * transcripts name it, and must not reach another server.
	 */
	retired?: string[];
};

/**
 * Changed only on the owner's page: every change is stored whole. The app converts the versions before 3, whose tools
 * had their modes in them, before it opens the database.
 */
export const Catalog = defineDoc<CatalogState>({
	kind: "connectors.catalog",
	version: 3,
	scope: "session",
	initial: () => ({ entries: {}, builtIn: {}, reviews: {} }),
	checkpointWhen: () => true,
});

/** The kinds of the documents that say what the catalog has. */
export const CATALOG_KEPT_IN: readonly string[] = [Catalog.definition.kind];

/** The catalog as it is now, outside any commit. */
export async function readCatalog(read: Pick<Harness, "snapshot">, context: Context): Promise<CatalogState> {
	return (await read.snapshot(Catalog, context)) ?? Catalog.definition.initial();
}

/** A built-in connector as the owner's page shows it, with where its key comes from when it takes one. */
export type BuiltInRow = {
	connector: ConnectorView;
	available: boolean;
	on: boolean;
	/** Whether the owner may type a key for its server here. */
	keyed: boolean;
	key: "typed" | "deployment" | "none";
	/** Why it is not available, for one that has its key. */
	problem?: ServerProblem;
	/** Its tools, by the name the model calls them by. */
	tools: string[];
};

/** A connector the owner added, as their page shows it: never its key, only the header it goes in. */
export type AddedRow = Omit<CatalogEntry, "key" | "tools" | "signIn" | "personalKey"> & {
	/** The header the family's key goes in, when it has one. */
	header?: string;
	/** For a connector each person's: how each connects it. Absent for the family's. */
	personal?: PersonalWays;
	tools: string[];
};

/** The owner's page: whether keys can be typed, the built-in connectors, the ones added, the app's own tools. */
export type CatalogPage = { sealing: boolean; builtIn: BuiltInRow[]; added: AddedRow[]; own: string[] };

/** Why a built-in connector's server is not connected, though it has its key. */
export type ServerProblem = Extract<CatalogProblem, "keyRefused" | "noTools" | "unreachable">;

/** Why the catalog refused something, as the owner's page says it (`catalog…` copy in `i18n.ts`). */
export type CatalogProblem =
	| AddressProblem
	| "noLabel"
	| "noSentence"
	| "badHeader"
	| "badKey"
	| "noConnectorKey"
	| "noAppUrl"
	| "notConnected"
	| "notSignedIn"
	| "notRegistered"
	| "refused"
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

/** Whether the model calls a catalog connector's tool `name`, inside a commit, before its first table write. */
export async function isCatalogTool(tx: Tx, name: string): Promise<boolean> {
	return catalogToolOf(plain<CatalogState>(await tx.doc(Catalog)), name) !== undefined;
}

/**
 * The tools of connector `id`, each by the name the model calls it by and what it is called, inside a commit, before its
 * first table write: only a connector each person's gives them. `gone` when there is none by that id, and `family` when
 * it is the family's.
 */
export async function personalTools(
	tx: Tx,
	id: string,
): Promise<{ name: string; label: string }[] | "gone" | "family"> {
	const entry = entryOf(await tx.doc(Catalog), id);
	if (entry === undefined) {
		return "gone";
	}
	return isPersonal(entry)
		? entry.tools.map((tool) => ({ name: mcpToolName(entry.id, tool.name), label: tool.title ?? tool.name }))
		: "family";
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
