// Modes: who allows a tool's call. Each tool has one, which the owner sets on the connectors' page:
// - never: the model is not offered the tool at all (only other tools may call it);
// - ask: a call waits on a card in the conversation, and runs once the person allows it;
// - auto: the guard (`guard.ts`) judges each call: it goes, is blocked with a reason, or asks as Ask does;
// - always: a call goes through.
//
// They are all kept here (`Modes`), whatever extension brings the tool: the one the owner set, those a review proposes
// until the owner confirms it, and each person's own. The app says where a tool with none starts (`startOf`), and that
// one whose mode should be here and is not is on Never. So is one whose stored word is no mode, and every tool before
// the modes are read: what can't be read is stricter, never looser. A tool that asks by a rule of its extension's
// (`Rule`), as a change to the calendar or a routine, has no mode of its own to set.
//
// Some tools each person may make stricter for themselves (`ownModes`), those of a connector each person's: the stricter
// of the owner's mode and theirs applies, so the owner's stays the most anyone has. A family connector's and a built-in
// tool's are the owner's alone.
//
// The gate (`gate.ts`) holds the calls, as the modes here say; its extension is installed again whenever the owner
// changes a mode or the tools change. A person's own mode is read at each call, with the person the conversation
// acts as (its owner while private, as in their own routine's run): their Ask shows the card as the owner's does, their
// Auto asks the guard, and their Never refuses the call, the tool besides left out of what their conversations offer
// the model from their next message.
//
// A tool on Ask may be allowed for the rest of a conversation (`allowances.ts`). Never is absolute: a tool switched
// to it is refused wherever it was allowed.

import type { Context } from "@earendil-works/chord/context";
import { defineDoc, type Extension, type Harness, type Tx } from "@earendil-works/pi-durable";
import { filledKeys, plain } from "../../shared/stored.ts";
import { allowedHere } from "./allowances.ts";
import type { ApprovalsNeeds, Mode } from "./approvals-needs.ts";
import { approvalGate, type GateDeps, isLooser, stricter } from "./gate.ts";

/** The modes, in the order the pages offer them. */
export const MODES_LISTED: readonly Mode[] = ["always", "auto", "ask", "never"];

/** Modes by the name the model calls each tool by. */
export type ModesByTool = Record<string, Mode>;

/**
 * Every mode someone set, by the name the model calls the tool by:
 * - `tools`, the owner's, for everyone;
 * - `reviews`, the ones proposed for the tools of a server under review, by the review's id;
 * - `people`, by person's address, then by what brings the tools (`setByEach`): the ones each set for themselves, which
 *   only make the owner's stricter.
 */
type ModesData = {
	tools: ModesByTool;
	reviews: Record<string, ModesByTool>;
	people: Record<string, Record<string, ModesByTool>>;
};

/** Changed only on the owner's page and in Settings: every change is stored whole. */
export const Modes = defineDoc<ModesData>({
	kind: "approvals.modes",
	version: 1,
	scope: "session",
	initial: () => ({ tools: {}, reviews: {}, people: {} }),
	checkpointWhen: () => true,
});

/** The kinds of the documents that say the modes of the tools, set or proposed. */
export const MODES_KEPT_IN: readonly string[] = [Modes.definition.kind];

/** What `modes` says of tool `name`: `undefined` when it says nothing, Never when what it says is no mode. */
function setIn(modes: Readonly<Record<string, Mode>> | undefined, name: string): Mode | undefined {
	if (modes === undefined || !Object.hasOwn(modes, name)) {
		return undefined;
	}
	const mode = modes[name];
	return mode !== undefined && MODES_LISTED.includes(mode) ? mode : "never";
}

/** Tool `name`'s mode as the owner's `tools` say, else the one it starts in (`startOf`). */
export const modeIn = (tools: ModesByTool | undefined, name: string, startOf: ApprovalsNeeds["startOf"]): Mode =>
	setIn(tools, name) ?? startOf(name);

/** The owner's modes, of the tools they set one of, as `read` has them. */
export async function readModes(read: Pick<Harness, "snapshot">, context: Context): Promise<Readonly<ModesByTool>> {
	return (await read.snapshot(Modes, context))?.tools ?? {};
}

/** The modes proposed for the tools of the server under review `review`, as `read` has them. */
export async function readProposed(
	read: Pick<Harness, "snapshot">,
	review: string,
	context: Context,
): Promise<Readonly<ModesByTool>> {
	return (await read.snapshot(Modes, context))?.reviews[review] ?? {};
}

/** The mode `person` set for themselves on tool `name`, which `group` brings, when they set one. */
function ownModeIn(
	data: Pick<ModesData, "people"> | undefined,
	person: string,
	group: string,
	name: string,
): Mode | undefined {
	return setIn(data?.people[person]?.[group], name);
}

/**
 * The owner's modes as they are applied: read once the Harness is open (`read`), then again after each change. Before
 * that, every tool is on Never.
 */
export function ownersModes({ startOf }: Pick<ApprovalsNeeds, "startOf">) {
	let tools: ModesByTool | undefined;
	return {
		/** Tool `name`'s mode: the owner's, else where it starts. */
		mode: (name: string): Mode => (tools === undefined ? "never" : modeIn(tools, name, startOf)),
		/** Read the modes again; when they can't be, the ones read before stay. */
		async read(harness: Pick<Harness, "snapshot">, context: Context): Promise<void> {
			tools = plain(await readModes(harness, context));
		},
	};
}

/** What the extension works with, beside what the gate does. */
export type ModesDeps = Pick<GateDeps, "tools" | "rules" | "mode" | "asksWhen" | "judge" | "asked"> &
	Pick<ApprovalsNeeds, "personOf" | "setByEach">;

/**
 * The gate, as each tool's mode says (`approvalGate`): the owner's (`mode`), made stricter, on a tool each person may
 * set for themselves, by the one the person a call acts as set. Installed after the tools' own extensions, in the
 * host's default list, and again whenever the owner changes a mode.
 */
export function approvalExtension({ personOf, setByEach, ...needs }: ModesDeps): Extension {
	return approvalGate({
		...needs,
		ownMode: (name) => {
			const group = setByEach(name);
			if (group === undefined) {
				return undefined;
			}
			return async (api, context) => {
				const person = await personOf(api.conversationId);
				return person === undefined ? undefined : ownModeIn(await api.snapshot(Modes, context), person, group, name);
			};
		},
		allowedHere,
	});
}

/** Inside `tx`, set the owner's modes of the tools `modes` names, whatever they were. */
export async function setModes(tx: Tx, modes: Readonly<Record<string, Mode>>): Promise<void> {
	const doc = await tx.doc(Modes);
	doc.tools = { ...plain(doc.tools), ...modes };
}

/** Inside `tx`, forget the owner's modes of the tools `names`, which are gone. */
export async function forgetModes(tx: Tx, names: readonly string[]): Promise<void> {
	const doc = await tx.doc(Modes);
	for (const name of names) {
		delete doc.tools[name];
	}
}

/**
 * Inside `tx`, propose `modes` for the tools of the server under review `review`, in place of any proposed before. The
 * tools `known`, which its connector has already, keep the owner's mode, until the owner says otherwise.
 */
export async function proposeModes(
	tx: Tx,
	review: string,
	modes: Readonly<Record<string, Mode>>,
	known: readonly string[],
): Promise<void> {
	const doc = await tx.doc(Modes);
	const kept = Object.fromEntries(known.map((name) => [name, modeOrNever(doc.tools, name)]));
	doc.reviews[review] = { ...modes, ...kept };
}

/** Inside `tx`, the modes proposed for review `review`, which is over: they are forgotten. */
export async function takeProposed(tx: Tx, review: string): Promise<ModesByTool> {
	const doc = await tx.doc(Modes);
	const proposed = plain(doc.reviews[review] ?? {});
	if (Object.hasOwn(doc.reviews, review)) {
		delete doc.reviews[review];
	}
	return proposed;
}

/** Tool `name`'s mode in `modes`, which should say it: Never when it doesn't, or says no mode. */
export const modeOrNever = (modes: ModesByTool | undefined, name: string): Mode => setIn(modes, name) ?? "never";

/** Inside `tx`, forget the modes everyone set for themselves on the tools `group` brought: it is gone. */
export async function forgetOwnModes(tx: Tx, group: string): Promise<void> {
	const doc = await tx.doc(Modes);
	for (const theirs of Object.values(doc.people)) {
		if (Object.hasOwn(theirs, group)) {
			delete theirs[group];
		}
	}
}

/** Inside the commit that removes `person`, who left the family: forget the modes they set for themselves. */
export async function forgetModesOf(tx: Tx, person: string): Promise<void> {
	const doc = await tx.doc(Modes);
	if (Object.hasOwn(doc.people, person)) {
		delete doc.people[person];
	}
}

/** Inside `tx`, before its first table write: everyone who set a mode for themselves, by address. */
export async function peopleWithModes(tx: Tx): Promise<string[]> {
	return filledKeys((await tx.doc(Modes)).people);
}

/**
 * Inside `tx`, whether `person` turned tool `name`, which `group` brings, off for themselves: their conversations are
 * then not offered it, besides its calls being refused.
 */
export async function turnedOff(tx: Tx, person: string, group: string, name: string): Promise<boolean> {
	return ownModeIn(await tx.doc(Modes), person, group, name) === "never";
}

/** A tool each person may set for themselves, as Settings lists it to one person. */
export type OwnToolMode = {
	/** The name the model calls it by, which `setMode` takes. */
	name: string;
	/** What it is called. */
	label: string;
	/** The owner's mode: the most anyone has. */
	owner: Mode;
	/** The one the person set for themselves, when they did. */
	own?: Mode;
	/** The stricter of the two, which their calls go by. */
	applies: Mode;
};

/**
 * Why a person's own mode was refused: nothing brings such tools (`gone`), they are the family's, whose modes are the
 * owner's alone (`family`), no such tool there (`noTool`), or a mode looser than the owner's, or none (`looser`).
 */
export type OwnModeProblem = "gone" | "family" | "noTool" | "looser";

/** A refusal of a person's own mode, with the reason Settings shows. */
export class OwnModeError extends Error {
	constructor(readonly problem: OwnModeProblem) {
		super(`own mode: ${problem}`);
	}
}

/**
 * The modes each person sets for themselves on the tools they may (`settable`), as stricter than the owner's only,
 * connected or not: kept when they disconnect, gone with what brought the tools. The calls read them.
 */
export function ownModes({
	harness,
	context,
	settable,
}: { harness: Pick<Harness, "commit">; context: Context } & Pick<ApprovalsNeeds, "settable">) {
	/** Inside `tx`, the tools `group` brings, or an OwnModeError. */
	async function toolsOf(tx: Tx, group: string) {
		const tools = await settable(tx, group);
		if (typeof tools === "string") {
			throw new OwnModeError(tools);
		}
		return tools;
	}

	return (person: string) => ({
		/** The tools `id` brings, with the owner's mode, theirs and the one that applies; an OwnModeError otherwise. */
		modes: (id: string): Promise<OwnToolMode[]> =>
			harness.commit(async (tx) => {
				const tools = await toolsOf(tx, id);
				const data = plain(await tx.doc(Modes));
				return tools.map(({ name, label }) => {
					const owner = modeOrNever(data.tools, name);
					const own = ownModeIn(data, person, id, name);
					return { name, label, owner, ...(own === undefined ? {} : { own }), applies: stricter(owner, own) };
				});
			}, context),
		/**
		 * Set their own mode on tool `tool` (the name the model calls it by), which `id` brings, from their next call;
		 * `undefined` goes back to the owner's. An OwnModeError for one looser than the owner's now, or no such tool.
		 */
		async setMode(id: string, tool: string, mode: Mode | undefined): Promise<void> {
			await harness.commit(async (tx) => {
				if (!(await toolsOf(tx, id)).some(({ name }) => name === tool)) {
					throw new OwnModeError("noTool");
				}
				const doc = await tx.doc(Modes);
				// A word that is no mode ranks below every one.
				if (mode !== undefined && isLooser(mode, modeOrNever(doc.tools, tool))) {
					throw new OwnModeError("looser");
				}
				const theirs: ModesByTool = { ...plain(doc.people[person]?.[id] ?? {}) };
				if (mode === undefined) {
					delete theirs[tool];
				} else {
					theirs[tool] = mode;
				}
				doc.people[person] = { ...plain(doc.people[person] ?? {}), [id]: theirs };
			}, context);
		},
	});
}
