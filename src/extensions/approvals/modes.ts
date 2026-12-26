// Modes: who allows a tool's call. Each tool has one, which the owner sets on the connectors' page (`catalog.ts`):
// - never: the model is not offered the tool at all (only other tools may call it);
// - ask: a call waits on a card in the conversation, and runs once the person allows it;
// - auto: the guard (`guard.ts`) judges each call: it goes, is blocked with a reason, or asks as Ask does;
// - always: a call goes through.
//
// Where a tool starts, so only the exceptions are written down: a query to a fixed service, a note, the clock, the
// sandbox (which has no network) are Always; a fetch of an address the model wrote is auto; an act in the world is Ask.
// A catalog connector's tool starts as the owner confirmed it at the review, and one of the family's apps service as
// its table says, Never for a tool it does not know (`apps-service.ts`). What is closed by construction has no mode
// (CLOSED_TOOLS): a calendar change, asking for a document and a routine already wait on their own cards.
//
// A connector each person's (`isPersonal`) is the exception: each person may make each of its tools stricter for
// themselves (`ownModes`), kept in `connectors.choices` (`connector-model.ts`), and the stricter of the owner's mode
// and theirs applies, so the owner's stays the most anyone has. A family connector's and a built-in tool's are the
// owner's alone.
//
// The gate (`gate.ts`) holds the calls, as the modes here say; its extension is installed again whenever the owner
// changes a mode or the catalog changes. A person's own mode is read at each call, with the person the conversation
// acts as (its owner while private, as in their own routine's run): their Ask shows the card as the owner's does, their
// Auto asks the guard, and their Never refuses the call, the tool besides left out of what their conversations offer
// the model from their next message (`select` in `connectors.ts`).
//
// A tool allowed for the rest of a conversation is kept in its `connectors.allowed` (`connector-model.ts`), written by
// the app from the card's POST (`decisions.ts`), never from the model.

import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, Extension, Harness, Tx } from "@earendil-works/pi-durable";
import { mcpToolName } from "../../shared/mcp-names.ts";
import { plain } from "../../shared/stored.ts";
import { familyAppsMode } from "../cliquet-apps/apps-service.ts";
import { Catalog, type CatalogState, catalogToolOf } from "../connectors/catalog-model.ts";
import { type Allowance, Allowed, Connections, isPersonal, ownModeIn } from "../connectors/connector-model.ts";
import type { Mode } from "./approvals-needs.ts";
import { approvalGate, type GateDeps, isLooser, stricter } from "./gate.ts";

/** The tools whose mode starts as other than Always, by the name the model calls them by. */
const MODES: ReadonlyMap<string, Mode> = new Map([
	// It fetches whatever address the model wrote, which a page could have steered to carry the conversation out.
	["mcp__exa__web_fetch_exa", "auto"],
]);

/**
 * The tools closed by construction, which have no mode: a change to the family calendar, asking for a document and a
 * routine's proposal or deletion each wait on a card of their own already.
 */
export const CLOSED_TOOLS: ReadonlySet<string> = new Set([
	"calendar_create",
	"calendar_update",
	"calendar_delete",
	"library_request",
	"schedule_propose",
	"schedule_delete",
]);

/**
 * Tool `name`'s mode before the owner changed it. The family's apps service's tools start as its table says, Never for
 * one it does not name (`apps-service.ts`).
 */
export function modeOf(name: string): Mode {
	return MODES.get(name) ?? familyAppsMode(name) ?? "always";
}

/**
 * Tool `name`'s mode as the catalog `state` says: a catalog connector's tool as the owner confirmed it, another as the
 * owner set it, else as it starts. A closed tool is Always: its own card asks.
 */
export function modeIn(state: CatalogState | undefined, name: string): Mode {
	if (CLOSED_TOOLS.has(name)) {
		return "always";
	}
	const added = catalogToolOf(state, name);
	if (added !== undefined) {
		return added.tool.mode;
	}
	const set = state?.modes;
	return set !== undefined && Object.hasOwn(set, name) ? (set[name] ?? "always") : modeOf(name);
}

/** What the modes work with, beside what the gate does. */
export type ModesDeps = Pick<GateDeps, "tools" | "rules" | "asksWhen" | "judge" | "asked"> & {
	/** The owner's catalog as it is applied now; `undefined` before it is read. */
	catalog: CatalogState | undefined;
	/** The person conversation `id`'s calls act as: its owner while it is private, nobody once it is shared. */
	personOf: (id: ConversationId) => Promise<string | undefined>;
};

/**
 * The gate, as each tool's mode says (`approvalGate`): the code's, unless the catalog says otherwise, made stricter, on
 * a connector each person's, by the one the person a call acts as set for themselves. Installed after the tools' own
 * extensions, in the host's default list, and again whenever the owner changes a mode.
 */
export function approvalExtension({ catalog, personOf, ...needs }: ModesDeps): Extension {
	return approvalGate({
		...needs,
		mode: (name) => modeIn(catalog, name),
		ownMode: (name) => {
			const entry = catalogToolOf(catalog, name)?.entry;
			if (entry === undefined || !isPersonal(entry)) {
				return undefined;
			}
			return async (api, context) => {
				const person = await personOf(api.conversationId);
				return person === undefined
					? undefined
					: ownModeIn(await api.snapshot(Connections, context), person, entry.id, name);
			};
		},
		allowedHere: async (api, name, context) =>
			Object.hasOwn((await api.snapshot(Allowed, api.conversationId, context))?.tools ?? {}, name),
	});
}

/** Inside `tx`, allow tool `tool` for the rest of conversation `id`, as `allowance` says. */
export async function allowTool(tx: Tx, id: ConversationId, tool: string, allowance: Allowance): Promise<void> {
	const doc = await tx.doc(Allowed, id);
	doc.tools = { ...plain(doc.tools ?? {}), [tool]: allowance };
}

/** Inside `tx`, take back tool `tool`, allowed for the rest of conversation `id`: its next call asks again. */
export async function takeBack(tx: Tx, id: ConversationId, tool: string): Promise<void> {
	const doc = await tx.doc(Allowed, id);
	if (doc.tools !== undefined && Object.hasOwn(doc.tools, tool)) {
		const { [tool]: _, ...others } = plain(doc.tools);
		doc.tools = others;
	}
}

/** A tool of a connector each person's as Settings lists it to one person. */
export type OwnToolMode = {
	/** The name the model calls it by, which `setMode` takes. */
	name: string;
	/** Its title on its server, else its name there, as the owner reviewed it. */
	label: string;
	/** The owner's mode: the most anyone has. */
	owner: Mode;
	/** The one the person set for themselves, when they did. */
	own?: Mode;
	/** The stricter of the two, which their calls go by. */
	applies: Mode;
};

/**
 * Why a person's own mode was refused: no such connector (`gone`), one that is the family's, whose modes are the
 * owner's alone (`family`), no such tool of it (`noTool`), or a mode looser than the owner's, or none (`looser`).
 */
export type OwnModeProblem = "gone" | "family" | "noTool" | "looser";

/** A refusal of a person's own mode, with the reason Settings shows. */
export class OwnModeError extends Error {
	constructor(readonly problem: OwnModeProblem) {
		super(`own mode: ${problem}`);
	}
}

/** Catalog connector `id` in `state`, each person's, or an OwnModeError. */
function personalEntry(state: CatalogState | undefined, id: string) {
	const entry = state === undefined || !Object.hasOwn(state.entries, id) ? undefined : state.entries[id];
	if (entry === undefined) {
		throw new OwnModeError("gone");
	}
	if (!isPersonal(entry)) {
		throw new OwnModeError("family");
	}
	return entry;
}

/**
 * The modes each person sets for themselves on the tools of the connectors each person's, as stricter than the owner's
 * only, connected or not: kept when they disconnect, gone with the connector. The calls read them (`inMode`).
 */
export function ownModes(deps: { harness: Harness; context: Context }) {
	const { harness, context } = deps;
	return (person: string) => ({
		/** Connector `id`'s tools, with the owner's mode, theirs and the one that applies; an OwnModeError otherwise. */
		async modes(id: string): Promise<OwnToolMode[]> {
			const [state, choices] = await Promise.all([
				harness.snapshot(Catalog, context),
				harness.snapshot(Connections, context),
			]);
			const entry = personalEntry(state, id);
			return entry.tools.map((tool) => {
				const name = mcpToolName(id, tool.name);
				const own = ownModeIn(choices, person, id, name);
				return {
					name,
					label: tool.title ?? tool.name,
					owner: tool.mode,
					...(own === undefined ? {} : { own }),
					applies: stricter(tool.mode, own),
				};
			});
		},
		/**
		 * Set their own mode on tool `tool` (the name the model calls it by) of connector `id`, from their next call;
		 * `undefined` goes back to the owner's. An OwnModeError for one looser than the owner's now, or no such tool.
		 */
		async setMode(id: string, tool: string, mode: Mode | undefined): Promise<void> {
			await harness.commit(async (tx) => {
				const entry = personalEntry(await tx.doc(Catalog), id);
				const owner = entry.tools.find((listed) => mcpToolName(id, listed.name) === tool)?.mode;
				if (owner === undefined) {
					throw new OwnModeError("noTool");
				}
				// A word that is no mode ranks below every one.
				if (mode !== undefined && isLooser(mode, owner)) {
					throw new OwnModeError("looser");
				}
				const doc = await tx.doc(Connections);
				const theirs: Record<string, Mode> = { ...doc.modes?.[person]?.[id] };
				if (mode === undefined) {
					delete theirs[tool];
				} else {
					theirs[tool] = mode;
				}
				doc.modes = { ...doc.modes, [person]: { ...doc.modes?.[person], [id]: theirs } };
			}, context);
		},
	});
}
