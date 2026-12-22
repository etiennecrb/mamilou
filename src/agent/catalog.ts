// The connectors' catalog: what the owner decided about each connector, on their page (`/connectors`). The built-in
// connectors are in the code (`connectors.ts`); here are their default, the key the owner typed for one, and the modes
// the owner gave the tools that are not a catalog connector's. Beside them are the connectors the owner added: a
// remote MCP server each, at a public https address (`address.ts`). Each is the family's, with a key of the family's or
// none, or each person's (`isPersonal`), which each person connects with their own sign-in (`signin.ts`), their own
// key, sent in the header the owner named after the word they named, or either way.
//
// Adding one goes through a review. The app connects once and keeps what the server lists and says, cut and cleaned
// as notes are (`visible`); the owner reads it, with a mode proposed for each tool, and confirms. What they saw is
// what is offered: the stored tools build the connector's extension (`storedMcpServer` in `mcp.ts`), and the server is
// never listed again until the owner reads it again, which shows what changed and is confirmed the same way. The
// family's apps are a built-in connector, whose tools follow the service (`apps-listing.ts`), never an entry here.
//
// A typed key is sealed with CONNECTOR_KEY (`seal.ts`) here, and only `connector-access.ts` opens it, to read a server
// for a review as to install it. A person's own key is sealed for them here too, once the server listed its tools with
// it (`saveKey`), and kept as their connection (`keepPersonalKey`); the owner's own, typed when they add a connector,
// is kept the same way, and goes with its review when it is never confirmed. The interface reads this module for its
// types and limits, so it reaches no configuration: the sealer and the server come in as deps.

import type { Context } from "@earendil-works/chord/context";
import { defineDoc, type Harness, type JsonObject, type Tx } from "@earendil-works/pi-durable";
import type { Tool, ToolAnnotations } from "@earendil-works/pi-mcp";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import { type AddressProblem, publicAddress } from "./address.ts";
import { ACCESS_TOOLS, FAMILY_APPS, familyAppsMode, isBuilderTool, PANELS } from "./apps-service.ts";
import {
	BUILT_IN_CONNECTORS,
	builtInServer,
	type ConnectorView,
	isPersonal,
	keepPersonalKey,
	type PersonalWays,
	takesKey,
} from "./connectors.ts";
import { type McpListing, mcpToolName, PersonalKeyError, SignInHeldError, screenPageOf } from "./mcp.ts";
import type { Sealed, Sealer } from "./seal.ts";
import { cut, plain, visible, visibleLine } from "./text.ts";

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
/** How much of a server's guidance, and of each tool's description, is kept. */
const GUIDANCE_MAX = 4_000;
const TOOL_DESCRIPTION_MAX = 1_000;
const TOOL_TITLE_MAX = 80;
/** The tools a listing may hold, and the size of a tool's schema, beyond which the server is refused. */
const LISTED_MAX = 200;
const SCHEMA_MAX = 20_000;
/** How long a review waits for the owner's answer before it is let go. */
const REVIEW_TTL_MS = 60 * 60_000;
/** A connector's id: the namespace of its tools' names, fixed once it is made. */
const CONNECTOR_ID = /^[a-z0-9]{1,20}$/;

/** Whether `id` can be a connector's, built in or added. */
export function isConnectorId(id: string): boolean {
	return CONNECTOR_ID.test(id);
}

/** A tool as the owner reviewed it, and its mode. */
type CatalogTool = {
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

/** Longest `ui://` address of a tool's screens kept. */
const RESOURCE_URI_MAX = 300;

/** The `ui://` page tool `tool` names for its screens, when it names one that is short and has nothing hidden. */
export function resourceUriOf(tool: Tool): string | undefined {
	const uri = screenPageOf(tool);
	return uri !== undefined && uri.length <= RESOURCE_URI_MAX && visibleLine(uri) === uri ? uri : undefined;
}

/** What the server says of a tool (MCP's annotations), as stored. */
type Hints = {
	readOnlyHint?: boolean;
	destructiveHint?: boolean;
	idempotentHint?: boolean;
	openWorldHint?: boolean;
};

/** The annotations of `tool` that are what they claim to be. */
function hintsOf(annotations: ToolAnnotations | undefined): Hints | undefined {
	const hints: Hints = {};
	for (const name of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const) {
		// A server may send `null` for what it says nothing of.
		const hint = annotations?.[name];
		if (typeof hint === "boolean") {
			hints[name] = hint;
		}
	}
	return Object.keys(hints).length === 0 ? undefined : hints;
}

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
	kind: "app.connectors",
	version: 2,
	scope: "session",
	initial: () => ({ entries: {}, builtIn: {}, modes: {}, reviews: {} }),
	migrate: (value, fromVersion) => (fromVersion >= 2 ? (value as unknown as CatalogState) : catalogToV2(value)),
	checkpointWhen: () => true,
});

/** A tool as the owner's page lists it: its model-facing name, its mode, and whether it has none (CLOSED_TOOLS). */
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

/**
 * Whether a tool takes an address, by its schema's property names: Always would give up the guard's judgment of where
 * it goes.
 */
export function takesAddress(schema: unknown): boolean {
	if (Array.isArray(schema)) {
		return schema.some(takesAddress);
	}
	if (typeof schema !== "object" || schema === null) {
		return false;
	}
	const { properties } = schema as { properties?: unknown };
	const named =
		typeof properties === "object" &&
		properties !== null &&
		Object.keys(properties).some((name) => /url|uri|link|address|href/i.test(name));
	// However deep: an object or a list of them inside the arguments.
	return named || Object.values(schema).some(takesAddress);
}

/**
 * A server's schema as stored and sent to the model: JSON, each string cleaned of what a reader cannot see and cut, so
 * a property's description cannot hide what the owner did not read.
 */
function cleanSchema(value: unknown): JsonObject[string] {
	if (Array.isArray(value)) {
		return value.map(cleanSchema);
	}
	if (typeof value === "string") {
		return cut(visible(value), TOOL_DESCRIPTION_MAX);
	}
	if (typeof value === "object" && value !== null) {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cleanSchema(item)]));
	}
	return typeof value === "number" || typeof value === "boolean" ? value : null;
}

/**
 * Whether tool `tool` is for a screen alone (MCP Apps' `_meta.ui.visibility` lists no `"model"`), as an outside
 * Cliquet's `screen_call` is: a visibility missing or not a list says nothing.
 */
function screenOnly(tool: Pick<Tool, "_meta">): boolean {
	const ui = tool._meta?.ui;
	const visibility = typeof ui === "object" && ui !== null ? (ui as { visibility?: unknown }).visibility : undefined;
	return Array.isArray(visibility) && !visibility.includes("model");
}

/**
 * The mode a tool starts in, from what the server says of it: read-only goes, unless it takes an address, which the
 * guard judges as Exa's page fetch; destructive asks; anything else is judged. Never for its place in the server's list:
 * a large server's tools are found by search, not sent at every request (`tool-search.ts`). That is the server's word,
 * so the owner confirms it.
 */
function proposedMode(tool: Tool): Mode {
	// A tool that hands out access to an account, as an added Cliquet's do, is never the model's to call; nor is one
	// only a screen may call, and an added connector's screens are never drawn.
	if (ACCESS_TOOLS.has(tool.name) || screenOnly(tool)) {
		return "never";
	}
	if (tool.annotations?.readOnlyHint === true && !takesAddress(tool.inputSchema)) {
		return "always";
	}
	return tool.annotations?.destructiveHint === true ? "ask" : "auto";
}

/** A server's words, cleaned of what a reader cannot see and cut to `max`; `undefined` when they are none. */
function kept(text: unknown, max: number): string | undefined {
	const cleaned = cut(visible(typeof text === "string" ? text : "").trim(), max).trim();
	return cleaned === "" ? undefined : cleaned;
}

/**
 * A server's listing as the review keeps it: each tool's words cleaned and cut, a name listed twice kept once, and the
 * modes `before` gave the tools a connector already had, a mode proposed for the others. Throws a CatalogError for a
 * listing too large to review, or one with no tool.
 */
export function reviewed(
	listing: McpListing,
	id: string,
	before?: readonly Pick<CatalogTool, "name" | "mode">[],
): Pick<Review, "tools" | "guidance"> {
	if (listing.tools.length > LISTED_MAX) {
		throw new CatalogError("tooLarge");
	}
	// By the name the model calls a tool, which turns `.`, `-` and `/` into `_`: two names it makes one keep the first.
	const seen = new Set<string>();
	const tools: CatalogTool[] = [];
	for (const tool of listing.tools) {
		const called = mcpToolName(id, tool.name);
		if (seen.has(called) || !/^[A-Za-z0-9_.\-/]{1,128}$/.test(tool.name)) {
			continue;
		}
		seen.add(called);
		if (JSON.stringify(tool.inputSchema ?? {}).length > SCHEMA_MAX) {
			throw new CatalogError("tooLarge");
		}
		const title = kept(tool.title ?? tool.annotations?.title, TOOL_TITLE_MAX);
		const hints = hintsOf(tool.annotations);
		const mode = before?.find((listed) => listed.name === tool.name)?.mode ?? proposedMode(tool);
		const resourceUri = resourceUriOf(tool);
		tools.push({
			name: tool.name,
			...(title === undefined ? {} : { title: visibleLine(title) }),
			description: kept(tool.description, TOOL_DESCRIPTION_MAX) ?? title ?? tool.name,
			// Only JSON comes from the server, which is what a schema is.
			inputSchema: cleanSchema(tool.inputSchema ?? { type: "object" }) as JsonObject,
			...(hints === undefined ? {} : { annotations: hints }),
			...(resourceUri === undefined ? {} : { resourceUri }),
			mode,
		});
	}
	if (tools.length === 0) {
		throw new CatalogError("noTools");
	}
	const guidance = kept(listing.instructions, GUIDANCE_MAX);
	return { tools, ...(guidance === undefined ? {} : { guidance }) };
}

/** What differs between a connector's stored tools and guidance and a new reading. */
function changesOf(entry: CatalogEntry, next: Pick<Review, "tools" | "guidance">): ReviewChanges {
	const names = (tools: readonly CatalogTool[]) => new Set(tools.map((tool) => tool.name));
	const before = names(entry.tools);
	const after = names(next.tools);
	const same = (a: CatalogTool, b: CatalogTool) =>
		a.description === b.description &&
		a.title === b.title &&
		// Whether a tool draws screens, not with which page: the service names a page by its content, and the app reads
		// the one it names now (`rendererUri` in `apps-screens.ts`), so a new version of it is no change to review.
		(a.resourceUri === undefined) === (b.resourceUri === undefined) &&
		JSON.stringify(a.inputSchema) === JSON.stringify(b.inputSchema) &&
		// What the server says a call does, which its mode was proposed from.
		JSON.stringify(a.annotations ?? {}) === JSON.stringify(b.annotations ?? {});
	return {
		added: next.tools.filter((tool) => !before.has(tool.name)).map((tool) => tool.name),
		removed: entry.tools.filter((tool) => !after.has(tool.name)).map((tool) => tool.name),
		changed: next.tools
			.filter((tool) => {
				const old = entry.tools.find((listed) => listed.name === tool.name);
				return old !== undefined && !same(old, tool);
			})
			.map((tool) => tool.name),
		guidance: (entry.guidance ?? "") !== (next.guidance ?? ""),
	};
}

/**
 * The ids a catalog connector cannot take: the built-in connectors' and their servers', the words that the owner's page
 * has where an id goes (`/connectors/reviews/…`, `/connectors/modes`, `connector-add`), and the one name in lower case
 * that every object already has.
 */
const RESERVED_IDS = new Set([
	...BUILT_IN_CONNECTORS.flatMap((connector) => [connector.id, builtInServer(connector) ?? connector.id]),
	"reviews",
	"modes",
	"add",
	"constructor",
]);

/** The connector `id` names, an id a request may make up: never a name that every object has. */
function entryOf(state: Pick<CatalogState, "entries">, id: string): CatalogEntry | undefined {
	return Object.hasOwn(state.entries, id) ? state.entries[id] : undefined;
}

/** A new connector's id, from its label: lower-case letters and digits, unique among `taken`. */
function connectorId(label: string, taken: ReadonlySet<string>): string {
	const base =
		label
			.normalize("NFKD")
			.toLowerCase()
			.replace(/[^a-z0-9]/g, "")
			// Room for a number after it.
			.slice(0, 18) || "connector";
	for (let n = 1; ; n++) {
		const id = n === 1 ? base : `${base}${n}`;
		if (!taken.has(id) && !RESERVED_IDS.has(id)) {
			return id;
		}
	}
}

/**
 * The purpose a sign-in is sealed for: a person's for one connector, or the connector's client (`person` absent), so
 * neither opens anywhere else.
 */
export function signInPurpose(connector: string, person?: string): string {
	return person === undefined ? `sign-in-client:${connector}` : `sign-in:${connector}:${person}`;
}

/** The purpose a key is sealed for: which connector, so a sealed key moved to another does not open there. */
export function keyPurpose(id: string): string {
	return `connector-key:${id}`;
}

/**
 * The purpose a person's own key is sealed for: whose, for which connector, so it opens for no one else, nowhere else,
 * and never as a sign-in.
 */
export function personalKeyPurpose(connector: string, person: string): string {
	return `person-key:${connector}:${person}`;
}

/** What the header of each person's key carries: the word the owner named, a space, then the key. */
export function personalKeyValue(personalKey: PersonalKey, key: string): string {
	return personalKey.prefix === undefined ? key : `${personalKey.prefix} ${key}`;
}

/**
 * What the owner types for a new connector. With none of `signIn` and `personalKey`, it is the family's, with the key
 * typed in `header`, or none. With either, it is each person's, and `key` is the owner's own.
 */
type ConnectorForm = {
	label: string;
	sentence: string;
	address: string;
	/** The header the family's key goes in, or, with `personalKey`, each person's. */
	header?: string;
	/** The family's key, or, for one each person's, the owner's own, which the server is read with. */
	key?: string;
	/** Each person signs in, rather than a key of the family's; with a client ID for a server that registers none. */
	signIn?: boolean;
	clientId?: string;
	clientSecret?: string;
	/**
	 * Each person types a key of their own, sent in `header` after `prefix`, such as `Bearer`; beside `signIn`, either
	 * way. The owner types theirs in `key`; with a sign-in too, they may type none and sign in instead.
	 */
	personalKey?: boolean;
	prefix?: string;
};

/** Longest client ID or secret the owner types for a server that lets no client register itself. */
export const CLIENT_MAX = 500;

/**
 * How a server is read: with a key of the family's or none; as a person who signed in to it, the owner reading it for
 * its review (`review`); with a person's own key, just typed and not kept yet (`typed`); or as a person's connection to
 * catalog connector `id` as it is kept, their sign-in or their key (`own`).
 */
export type ReadAs =
	| { key?: CatalogKey }
	| { signIn: { person: string; review?: string } }
	| { typed: PersonalKey & { value: string } }
	| { own: string };

/** What the catalog works with: the open Harness, the sealer when CONNECTOR_KEY is set, and how a server is read. */
type CatalogDeps = {
	harness: Harness;
	context: Context;
	sealer?: Sealer;
	now: () => number;
	/**
	 * Connects to the server at `address` for connector `id`, as `as` says, once: what it lists and says. A person's
	 * own key that is gone or refused throws a PersonalKeyError; the one they keep is forgotten once the server refuses
	 * it with a 401 and on a connection of its own too.
	 */
	read(address: string, as: ReadAs, id: string): Promise<McpListing>;
	/** Whether a connector can take each person's sign-in: CONNECTOR_KEY and APP_URL are set, or what is missing. */
	signIn(): CatalogProblem | undefined;
	/** Mamilou's tidying of a connector's sentence, or `undefined` when she gave none. */
	tidy(label: string, sentence: string): Promise<string | undefined>;
	/** Whether `value` is a key built-in connector `id` takes: the family calendar's is a service account's JSON key. */
	validKey(id: string, value: string): boolean;
	/** Called after every change, outside the commit: the app installs and uninstalls what it now says. */
	changed(): Promise<void>;
	/** Inside `tx`, forget everyone's sign-in to connector `id` (`signin.ts`): it is removed, or was never kept. */
	forgetSignIns(tx: Tx, id: string): Promise<void>;
};

/** A label as the owner typed it, cleaned, or a CatalogError when it is empty or too long. */
function labelOf(text: string): string {
	const label = visibleLine(text).trim();
	if (label === "" || label.length > CONNECTOR_LABEL_MAX) {
		throw new CatalogError("noLabel");
	}
	return label;
}

/** A sentence as the owner typed it, cleaned, or a CatalogError when it is empty or too long. */
function sentenceOf(text: string): string {
	const sentence = visibleLine(text).trim();
	if (sentence === "" || sentence.length > CONNECTOR_SENTENCE_MAX) {
		throw new CatalogError("noSentence");
	}
	return sentence;
}

/** A header name a key may go in. */
const HEADER = new RegExp(`^[A-Za-z0-9-]{1,${KEY_HEADER_MAX}}$`);
/** What a header can carry: Latin-1, with no control character but the tab. */
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]+$/;
/** A word that may come before each person's key in its header. */
const PREFIX = new RegExp(`^[A-Za-z0-9._-]{1,${KEY_PREFIX_MAX}}$`);

/** The header and the word before the key the owner named for each person's key, checked; a CatalogError otherwise. */
function personalKeyOf(header: string | undefined, prefix: string | undefined): PersonalKey {
	const name = header?.trim() ?? "";
	const word = prefix?.trim() ?? "";
	if (!HEADER.test(name) || (word !== "" && !PREFIX.test(word))) {
		throw new CatalogError("badKey");
	}
	return { header: name, ...(word === "" ? {} : { prefix: word }) };
}

/** The owner's catalog: what they add, review, change and remove. Only the owner reaches it (`agent.as`). */
export function catalog(deps: CatalogDeps) {
	const { harness, context, sealer, now } = deps;

	/** The ids of the connectors being proposed, whose servers are read before their reviews are stored. */
	const proposing = new Set<string>();

	/** Reads the server, as a CatalogError when it cannot be reached or listed. */
	async function readServer(address: string, as: ReadAs, id: string) {
		try {
			return await deps.read(address, as, id);
		} catch (error) {
			if (error instanceof CatalogError) {
				throw error;
			}
			// Read with a sign-in that still holds, which the server refused all the same (its renewal failed for now,
			// say): they try again later, not connect it.
			if (error instanceof SignInHeldError) {
				throw new CatalogError("signInRefused");
			}
			// Read as the owner's own connection, a sign-in that ended, or none, or no key kept: they connect it in
			// Settings first. Read for a review, with the sign-in they just made for it: the server refused it.
			if (error instanceof McpOAuthAuthorizationRequiredError) {
				throw new CatalogError("signIn" in as ? "signInRefused" : "notConnected");
			}
			// A key typed, or the owner's own that the server refused on a connection of its own too, forgotten now: they type
			// it again. Their own that is kept, refused for this read only maybe: they try again later. None: they connect it
			// in Settings first.
			if (error instanceof PersonalKeyError) {
				const problems = { gone: "notConnected", refused: "keyRefused", held: "keyHeld" } as const;
				throw new CatalogError(problems[error.outcome]);
			}
			console.error(`reading the MCP server at ${new URL(address).host} for the catalog failed`, error);
			throw new CatalogError("unreachable");
		}
	}

	/**
	 * Store `review`, letting go of the ones that waited too long, with the owner's own connection made for one when no
	 * connector keeps it; and keep `ownKey`, the key the owner typed to read it, as their connection to it.
	 */
	async function keep(review: Review, ownKey?: Sealed): Promise<void> {
		await harness.commit(async (tx) => {
			const doc = await tx.doc(Catalog);
			for (const [id, listed] of Object.entries(doc.reviews)) {
				if (listed.at <= now() - REVIEW_TTL_MS) {
					delete doc.reviews[id];
					if (
						isPersonal(listed) &&
						!Object.hasOwn(doc.entries, listed.connector) &&
						listed.connector !== review.connector
					) {
						await deps.forgetSignIns(tx, listed.connector);
					}
				}
			}
			doc.reviews[review.id] = review;
			if (ownKey !== undefined) {
				await keepPersonalKey(tx, review.by, review.connector, ownKey);
			}
		}, context);
	}

	/** The client the owner typed for connector `id`, its secret sealed; none when they typed no ID. */
	function clientOf(id: string, clientId: string | undefined, secret: string | undefined): SignInClient {
		const typedId = clientId?.trim() ?? "";
		const typedSecret = secret?.trim() ?? "";
		if (typedId === "") {
			return {};
		}
		if (sealer === undefined) {
			throw new CatalogError("noConnectorKey");
		}
		if (typedId.length > CLIENT_MAX || typedSecret.length > CLIENT_MAX) {
			throw new CatalogError("badKey");
		}
		return {
			clientId: typedId,
			...(typedSecret === "" ? {} : { clientSecret: sealer.seal(typedSecret, signInPurpose(id)) }),
		};
	}

	/** What a review of a server each person signs in to starts with: its client, and no tool until the owner signs in. */
	function signInRead(id: string, form: ConnectorForm): Pick<Review, "signIn" | "tools"> {
		const missing = deps.signIn();
		if (missing !== undefined) {
			throw new CatalogError(missing);
		}
		// One each person signs in to takes no key of the family's.
		if ((form.key?.trim() ?? "") !== "") {
			throw new CatalogError("badKey");
		}
		return { signIn: clientOf(id, form.clientId, form.clientSecret), tools: [] };
	}

	/** What a review of a server with a key of the family's, or none, starts with: the key, and the server read with it. */
	async function keyRead(
		id: string,
		address: string,
		form: ConnectorForm,
	): Promise<Partial<Review> & Pick<Review, "tools">> {
		const key = sealedKey(id, form.header, form.key);
		const read = reviewed(await readServer(address, { ...(key === undefined ? {} : { key }) }, id), id);
		return { ...(key === undefined ? {} : { key }), ...read };
	}

	/**
	 * What a review of a server each person types a key for starts with: the header and word the owner named, and the
	 * server read with the owner's own key, which is kept as theirs (`ownKey`). With a sign-in too, the owner may type
	 * none: the review then waits for them to sign in, as one each person signs in to does.
	 */
	async function personalKeyRead(
		id: string,
		address: string,
		by: string,
		form: ConnectorForm,
	): Promise<{ read: Partial<Review> & Pick<Review, "tools">; ownKey?: Sealed }> {
		const personalKey = personalKeyOf(form.header, form.prefix);
		const signIn = form.signIn === true ? signInRead(id, { ...form, key: "" }) : undefined;
		const typed = (form.key ?? "").trim();
		if (typed === "") {
			if (signIn === undefined) {
				throw new CatalogError("badKey");
			}
			return { read: { personalKey, ...signIn } };
		}
		const value = checkedKey(personalKey.header, typed);
		const seal = sealing();
		const listing = await readServer(address, { typed: { ...personalKey, value } }, id);
		return {
			read: { personalKey, ...(signIn === undefined ? {} : { signIn: signIn.signIn }), ...reviewed(listing, id) },
			ownKey: seal.seal(value, personalKeyPurpose(id, by)),
		};
	}

	/** The sealer, or a CatalogError without CONNECTOR_KEY. */
	function sealing(): Sealer {
		if (sealer === undefined) {
			throw new CatalogError("noConnectorKey");
		}
		return sealer;
	}

	/** A key typed for header `header`, trimmed; a CatalogError for a header or a key that cannot be sent. */
	function checkedKey(header: string, typed: string): string {
		const value = typed.trim();
		if (!HEADER.test(header) || value.length > KEY_MAX || !HEADER_VALUE.test(value)) {
			throw new CatalogError("badKey");
		}
		return value;
	}

	/** A key typed with a header, checked and sealed for connector `id`; `undefined` for none. */
	function sealedKey(id: string, header: string | undefined, value: string | undefined): CatalogKey | undefined {
		const typed = value?.trim() ?? "";
		if (typed === "") {
			return undefined;
		}
		const name = header?.trim() ?? "";
		return { header: name, sealed: sealing().seal(checkedKey(name, typed), keyPurpose(id)) };
	}

	return {
		/** The catalog as it is: the connectors added, the built-in ones' choices, the modes, the reviews waiting. */
		async state(): Promise<CatalogState> {
			return (await harness.snapshot(Catalog, context)) ?? Catalog.definition.initial();
		},

		/** Whether keys can be typed: CONNECTOR_KEY is set. */
		sealing: sealer !== undefined,

		/**
		 * A new connector from the owner's form: its address checked, the server read with its key, and its review stored
		 * for the owner to confirm. Returns the review's id.
		 */
		async propose(by: string, form: ConnectorForm): Promise<string> {
			const label = labelOf(form.label);
			const sentence = sentenceOf(form.sentence);
			const address = publicAddress(form.address);
			if (typeof address === "string") {
				throw new CatalogError(address);
			}
			const state = await this.state();
			// Not one an entry, a review waiting or being made, or a connector removed has.
			const taken = [
				...Object.keys(state.entries),
				...Object.values(state.reviews).map((listed) => listed.connector),
				...(state.retired ?? []),
				...proposing,
			];
			const id = connectorId(label, new Set(taken));
			proposing.add(id);
			try {
				// Tidied while the server is read: the two wait on nothing of each other.
				const tidying = deps.tidy(label, sentence).catch(() => undefined);
				const { read, ownKey } =
					form.personalKey === true
						? await personalKeyRead(id, address.href, by, form)
						: { read: form.signIn === true ? signInRead(id, form) : await keyRead(id, address.href, form) };
				const tidied = await tidying;
				const review: Review = {
					id: crypto.randomUUID(),
					connector: id,
					label,
					sentence,
					...(tidied === undefined || tidied === sentence ? {} : { tidied }),
					address: address.href,
					...read,
					by,
					at: now(),
				};
				await keep(review, ownKey);
				return review.id;
			} finally {
				proposing.delete(id);
			}
		},

		/**
		 * Read connector `id` again, for a review of what changed: as the owner's own connection to it when it is each
		 * person's. Returns the review's id.
		 */
		async reread(by: string, id: string): Promise<string> {
			const entry = entryOf(await this.state(), id);
			if (entry === undefined) {
				throw new CatalogError("gone");
			}
			const as: ReadAs = isPersonal(entry) ? { own: by } : { ...(entry.key === undefined ? {} : { key: entry.key }) };
			const next = reviewed(await readServer(entry.address, as, id), id, entry.tools);
			const review: Review = {
				id: crypto.randomUUID(),
				connector: id,
				again: true,
				label: entry.label,
				sentence: entry.sentence,
				address: entry.address,
				...(entry.key === undefined ? {} : { key: plain(entry.key) }),
				...(entry.signIn === undefined ? {} : { signIn: plain(entry.signIn) }),
				...(entry.personalKey === undefined ? {} : { personalKey: plain(entry.personalKey) }),
				...next,
				changes: changesOf(entry, next),
				by,
				at: now(),
			};
			await keep(review);
			return review.id;
		},

		/** Review `id`, while it waits. */
		async review(id: string): Promise<Review | undefined> {
			const review = (await this.state()).reviews[id];
			return review !== undefined && review.at > now() - REVIEW_TTL_MS ? review : undefined;
		},

		/**
		 * Read review `id`'s server as its owner, who just signed in to it, with the client registered then
		 * (`registered`): its review then shows the tools.
		 */
		async readSignedIn(id: string, registered?: Sealed): Promise<void> {
			const review = await this.review(id);
			if (review?.signIn === undefined) {
				throw new CatalogError("gone");
			}
			const listing = await readServer(review.address, { signIn: { person: review.by, review: id } }, review.connector);
			const next = reviewed(listing, review.connector);
			await harness.commit(async (tx) => {
				const waiting = (await tx.doc(Catalog)).reviews[id];
				if (waiting?.signIn === undefined) {
					throw new CatalogError("gone");
				}
				waiting.tools = next.tools;
				if (next.guidance === undefined) {
					delete waiting.guidance;
				} else {
					waiting.guidance = next.guidance;
				}
				if (registered !== undefined && waiting.signIn.clientId === undefined) {
					waiting.signIn.registered = registered;
				}
			}, context);
		},

		/**
		 * The owner confirms review `id`, with a mode for each tool and the sentence they keep: the connector is stored as
		 * it was read, and installed. Returns its id.
		 */
		async confirm(
			by: string,
			id: string,
			choice: { modes: Readonly<Record<string, Mode>>; sentence: "tidied" | "yours" },
		): Promise<string> {
			let made: string | undefined;
			await harness.commit(async (tx) => {
				const doc = await tx.doc(Catalog);
				const review = doc.reviews[id];
				if (review === undefined || review.at <= now() - REVIEW_TTL_MS) {
					throw new CatalogError("gone");
				}
				// A server each person signs in to is read only once the owner did, on its review: it is in no Settings yet.
				if (waitsForSignIn(review)) {
					throw new CatalogError("notSignedIn");
				}
				const entryId = review.connector;
				const before = doc.entries[entryId];
				// A connector read again must still be there, and a new one's id must still be free.
				if ((review.again === true) !== (before !== undefined)) {
					throw new CatalogError("gone");
				}
				// One read again keeps the key it has now, which the owner may have changed while the review waited.
				const kept = before === undefined ? review.key : before.key;
				const key = kept === undefined ? undefined : plain(kept);
				const tools = review.tools.map((tool) => ({
					...plain(tool),
					mode: (Object.hasOwn(choice.modes, tool.name) ? choice.modes[tool.name] : undefined) ?? tool.mode,
				}));
				// A connector read again keeps its words; a new one takes Mamilou's sentence, keeping the owner's beside it,
				// or the owner's own.
				const tidied = choice.sentence === "tidied" ? review.tidied : undefined;
				const words =
					before === undefined
						? {
								sentence: tidied ?? review.sentence,
								...(tidied === undefined ? {} : { sentenceYours: review.sentence }),
							}
						: {
								sentence: before.sentence,
								...(before.sentenceYours === undefined ? {} : { sentenceYours: before.sentenceYours }),
							};
				doc.entries[entryId] = {
					id: entryId,
					label: before?.label ?? review.label,
					...words,
					address: review.address,
					...(key === undefined ? {} : { key }),
					...(review.signIn === undefined ? {} : { signIn: plain(review.signIn) }),
					...(review.personalKey === undefined ? {} : { personalKey: plain(review.personalKey) }),
					on: before?.on ?? true,
					tools,
					...(review.guidance === undefined ? {} : { guidance: review.guidance }),
					by,
					at: now(),
				};
				delete doc.reviews[id];
				made = entryId;
			}, context);
			await deps.changed();
			return made ?? "";
		},

		/**
		 * Keep `value`, the key `person` typed for connector `id`, which takes each person's own, as their connection to
		 * it, in place of a sign-in: only once its server listed its tools with it. A key it refuses, or a server it cannot
		 * reach, throws a CatalogError and keeps nothing. It needs CONNECTOR_KEY alone.
		 */
		async saveKey(person: string, id: string, value: string): Promise<void> {
			const entry = entryOf(await this.state(), id);
			const personalKey = entry?.personalKey;
			if (entry === undefined || personalKey === undefined) {
				throw new CatalogError("gone");
			}
			const checked = checkedKey(personalKey.header, value);
			const seal = sealing();
			await readServer(entry.address, { typed: { ...plain(personalKey), value: checked } }, id);
			const sealed = seal.seal(checked, personalKeyPurpose(id, person));
			await harness.commit(async (tx) => {
				// Removed while it was read: nothing to keep it for.
				if ((await tx.doc(Catalog)).entries[id]?.personalKey === undefined) {
					throw new CatalogError("gone");
				}
				await keepPersonalKey(tx, person, id, sealed);
			}, context);
		},

		/**
		 * Let review `id` go unconfirmed: the owner's own connection made for it, a sign-in or a key, goes too, when no
		 * connector keeps it.
		 */
		async cancel(id: string): Promise<void> {
			await harness.commit(async (tx) => {
				const doc = await tx.doc(Catalog);
				const review = doc.reviews[id];
				delete doc.reviews[id];
				if (review !== undefined && isPersonal(review) && !Object.hasOwn(doc.entries, review.connector)) {
					await deps.forgetSignIns(tx, review.connector);
				}
			}, context);
		},

		/**
		 * Change connector `id` in place: its label, its sentence, its default, its tools' modes, or its key (`null`
		 * drops it). A new address is a new connector, read and reviewed.
		 */
		async update(
			id: string,
			change: {
				label?: string;
				sentence?: string;
				on?: boolean;
				modes?: Readonly<Record<string, Mode>>;
				key?: { header: string; value: string } | null;
			},
		): Promise<void> {
			const label = change.label === undefined ? undefined : labelOf(change.label);
			const sentence = change.sentence === undefined ? undefined : sentenceOf(change.sentence);
			// An empty key is a mistake, not a removal, which is its own button.
			const key =
				change.key === undefined || change.key === null
					? change.key
					: sealedKey(id, change.key.header, change.key.value);
			if (key === undefined && change.key !== undefined) {
				throw new CatalogError("badKey");
			}
			await harness.commit(async (tx) => {
				const doc = await tx.doc(Catalog);
				const entry = entryOf(doc, id);
				if (entry === undefined) {
					throw new CatalogError("gone");
				}
				// One each person's takes no key of the family's.
				if (isPersonal(entry) && key !== undefined && key !== null) {
					throw new CatalogError("badKey");
				}
				if (label !== undefined) {
					entry.label = label;
				}
				if (sentence !== undefined && sentence !== entry.sentence) {
					entry.sentence = sentence;
					delete entry.sentenceYours;
				}
				if (change.on !== undefined) {
					entry.on = change.on;
				}
				for (const tool of entry.tools) {
					if (change.modes !== undefined && Object.hasOwn(change.modes, tool.name)) {
						tool.mode = change.modes[tool.name] ?? tool.mode;
					}
				}
				if (key === null) {
					delete entry.key;
				} else if (key !== undefined) {
					entry.key = key;
				}
			}, context);
			await deps.changed();
		},

		/** Remove connector `id`: its extension is uninstalled, and conversations stop being offered its tools. */
		async remove(id: string): Promise<void> {
			await harness.commit(async (tx) => {
				const doc = await tx.doc(Catalog);
				if (Object.hasOwn(doc.entries, id)) {
					delete doc.entries[id];
					doc.retired = [...(doc.retired ?? []), id];
					// Everyone's sign-in to it goes with it.
					await deps.forgetSignIns(tx, id);
				}
			}, context);
			await deps.changed();
		},

		/**
		 * Change built-in connector `id`: its default, or the key typed in place of the deployment's (`null` drops it, and
		 * the deployment's is used again), with the family calendar's ID.
		 */
		async builtIn(
			id: string,
			change: { on?: boolean; key?: { value: string; calendarId?: string } | null },
		): Promise<void> {
			const connector = BUILT_IN_CONNECTORS.find((listed) => listed.id === id);
			if (connector === undefined) {
				throw new CatalogError("gone");
			}
			// The family's apps take no key: the deployment's Cliquet sets them up.
			if (change.key !== undefined && change.key !== null && !takesKey(connector)) {
				throw new CatalogError("badKey");
			}
			let key: { sealed: Sealed; calendarId?: string } | null | undefined;
			if (change.key === null) {
				key = null;
			} else if (change.key !== undefined) {
				const value = change.key.value.trim();
				const calendarId = change.key.calendarId?.trim();
				// The family calendar's key is a JSON file, sent in no header, and goes with the calendar it opens.
				const needsCalendar = id === "calendar";
				const typed = needsCalendar ? value !== "" : HEADER_VALUE.test(value);
				if (!typed || value.length > KEY_MAX || !deps.validKey(id, value)) {
					throw new CatalogError("badKey");
				}
				if (
					(needsCalendar && calendarId === undefined) ||
					(calendarId !== undefined && (calendarId === "" || calendarId.length > CALENDAR_ID_MAX))
				) {
					throw new CatalogError("badKey");
				}
				if (sealer === undefined) {
					throw new CatalogError("noConnectorKey");
				}
				key = {
					sealed: sealer.seal(value, keyPurpose(id)),
					...(calendarId === undefined ? {} : { calendarId }),
				};
			}
			await harness.commit(async (tx) => {
				const doc = await tx.doc(Catalog);
				const choice = { ...plain(doc.builtIn[id] ?? {}) };
				if (change.on !== undefined) {
					choice.on = change.on;
				}
				if (key === null) {
					delete choice.key;
					delete choice.calendarId;
				} else if (key !== undefined) {
					choice.key = key.sealed;
					if (key.calendarId === undefined) {
						delete choice.calendarId;
					} else {
						choice.calendarId = key.calendarId;
					}
				}
				doc.builtIn[id] = choice;
			}, context);
			await deps.changed();
		},

		/**
		 * The modes of tools that are not a catalog connector's, by name. Always is kept too: it overrides a tool that
		 * starts on another mode, as Exa's page fetch does.
		 */
		async modes(change: Readonly<Record<string, Mode>>): Promise<void> {
			await harness.commit(async (tx) => {
				const doc = await tx.doc(Catalog);
				doc.modes = { ...doc.modes, ...change };
			}, context);
			await deps.changed();
		},
	};
}

export type OwnersCatalog = ReturnType<typeof catalog>;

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

/** A stored tool as the MCP bridge takes it. */
export function toolOf(tool: CatalogTool): Tool {
	return {
		name: tool.name,
		...(tool.title === undefined ? {} : { title: tool.title }),
		description: tool.description,
		inputSchema: tool.inputSchema,
		...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
		...(tool.resourceUri === undefined ? {} : { _meta: { ui: { resourceUri: tool.resourceUri } } }),
	};
}
