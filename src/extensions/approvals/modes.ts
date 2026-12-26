// Modes: who allows a tool's call. Each tool has one, which the owner sets on the connectors' page (`catalog.ts`):
// - never: the model is not offered the tool at all (only other tools may call it);
// - ask: a call waits on a card in the conversation, and goes once the person allows it;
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
// The `approvals` extension wraps every tool whose mode is not Always, and every tool of a connector each person's, and
// is installed again whenever the owner changes a mode or the catalog changes. A person's own mode is read at each
// call, with the person the conversation acts as (its owner while private, as in their own routine's run): their Ask
// shows the card as the owner's does, their Auto asks the guard, and their Never refuses the call, the tool besides
// left out of what their conversations offer the model from their next message (`select` in `connectors.ts`).
//
// A call held for an answer is recorded in the conversation's `connectors.allowed` (`connector-model.ts`), with its
// arguments as the tool received them, then shows the card and ends the turn, as a question does. The person's answer
// goes there too, written by the app from the card's POST, never from the model, and only for a call the app held: this
// call once, the tool for the rest of the conversation (not when auto mode asked, about that call alone), or neither.
// Their answer is their next message; the model then calls again, and an allowed call goes through.

import type { Context } from "@earendil-works/chord/context";
import {
	type Conversation,
	type ConversationId,
	defineExtension,
	type Extension,
	type Harness,
	type ToolRegistration,
	type Tx,
	wrapTool,
} from "@earendil-works/pi-durable";
import type { MessageKey } from "../../i18n.ts";
import type { Language } from "../../shared/language.ts";
import { mcpToolName } from "../../shared/mcp-names.ts";
import { familyAppsMode } from "../cliquet-apps/apps-service.ts";
import { Catalog, type CatalogState, catalogToolOf, MODES_LISTED, type Mode } from "../connectors/catalog-model.ts";
import { type Allowance, Allowed, Connections, isPersonal, ownModeIn } from "../connectors/connector-model.ts";
import type { Messenger } from "../conversations/messaging.ts";
import { oneDecisionAtATime, openCall, sentBefore } from "../conversations/transcript.ts";
import { APPROVAL, type ApprovalAnswer, type ApprovalData, type ApprovalDetails, showCard } from "../questions/ask.ts";
import type { Guard } from "./guard.ts";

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

/** A call's arguments as one string, their keys in order, so the model's next try of the same call matches. */
function argumentsKey(args: unknown): string {
	const sorted = (value: unknown): unknown => {
		if (Array.isArray(value)) {
			return value.map(sorted);
		}
		if (typeof value === "object" && value !== null) {
			return Object.fromEntries(
				Object.entries(value as Record<string, unknown>)
					// Keys are unique, so no two compare equal.
					.sort(([a], [b]) => (a < b ? -1 : 1))
					.map(([key, item]) => [key, sorted(item)]),
			);
		}
		return value;
	};
	return JSON.stringify(sorted(args ?? {}));
}

/**
 * Inside `tx`, what lets conversation `id` make this call of tool `name` now, if anything does: this same call was
 * allowed once (`call`), acting as whom it would now (`as`), which it then uses up, or the tool is for the rest of the
 * conversation (`tool`).
 */
async function allowanceOf(
	tx: Tx,
	id: Conversation["id"],
	name: string,
	args: unknown,
	as: string | undefined,
): Promise<"call" | "tool" | undefined> {
	const doc = await tx.doc(Allowed, id);
	const key = argumentsKey(args);
	const once = Object.entries(doc.calls ?? {}).find(
		// One held before the app kept whom it would act as goes as whoever it acts as now.
		([, allowed]) => allowed.tool === name && allowed.arguments === key && (allowed.as ?? as) === as,
	);
	if (once !== undefined) {
		const [allowedCall] = once;
		doc.calls = withoutKey(doc.calls ?? {}, allowedCall);
		doc.held = withoutKey(doc.held ?? {}, allowedCall);
		return "call";
	}
	return Object.hasOwn(doc.tools ?? {}, name) ? "tool" : undefined;
}

/**
 * Inside `tx`, record call `callId` as held, for the card's answer to allow: its tool, its arguments as the tool
 * received them, and whom it would act as; `once` when its card allows that call only: auto mode asked, or a condition
 * of the call did.
 */
async function hold(
	tx: Tx,
	id: Conversation["id"],
	callId: string,
	call: { tool: string; args: unknown; as: string | undefined; once: boolean },
) {
	const doc = await tx.doc(Allowed, id);
	const held = {
		tool: call.tool,
		arguments: argumentsKey(call.args),
		...(call.once ? { auto: true } : {}),
		...(call.as === undefined ? {} : { as: call.as }),
	};
	doc.held = { ...doc.held, [callId]: held };
}

/** When a call of a tool asks first whatever its mode, as a new version of an app that holds data does. */
export type AskWhen = {
	/**
	 * The reason a call's card gives, or `undefined` for one that goes as its mode says. Its card allows that call only,
	 * since the reason is the call's.
	 */
	because(args: unknown, id: ConversationId, context: Context): Promise<MessageKey | undefined>;
	/**
	 * Whom a call would act as now, as a key: an answer to its card lets it go as them alone, since the same call made as
	 * someone else is another.
	 */
	actsAs(args: unknown, id: ConversationId): Promise<string>;
};

/** A copy of `record` without `key`, its values copied out of the draft. */
function withoutKey<T extends object>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
	return Object.fromEntries(
		Object.entries(record)
			.filter(([listed]) => listed !== key)
			.map(([listed, value]) => [listed, { ...value }]),
	);
}

/**
 * Inside `tx`, record that `allowance.by` allowed call `call`, held in conversation `id`: its tool for the rest of the
 * conversation (`always`), or once, that call with the same arguments (`once`), which the model's next try uses up.
 * Recorded by the call, so an answer sent again stores nothing new. `false` when the app held no such call.
 */
export async function allow(
	tx: Tx,
	id: Conversation["id"],
	call: string,
	answer: "once" | "always",
	allowance: Allowance,
): Promise<boolean> {
	const doc = await tx.doc(Allowed, id);
	const held = doc.held?.[call];
	if (held === undefined) {
		return false;
	}
	if (answer === "always") {
		doc.tools = { ...doc.tools, [held.tool]: allowance };
	} else {
		const { tool, arguments: given, as } = held;
		doc.calls = {
			...doc.calls,
			[call]: { ...allowance, tool, arguments: given, ...(as === undefined ? {} : { as }) },
		};
	}
	return true;
}

/** What the model reads of a call held for approval: no result yet, and what to do once the person answers. */
const HELD =
	"Not run yet: this tool asks the person first, and they see a card with this call. Their answer comes as their next message; if they allow it, make the same call again.";
/** The same, for a call whose card says why this one asks. */
const HELD_ONCE =
	"Not run yet: this call asks the person first, and they see a card with it and why. Their answer comes as their next message; if they allow it, make the same call again.";

/** What the model reads when auto mode blocked its call: the reason, and that it is not to try again as it is. */
function blocked(reason: string | undefined) {
	const why = reason ?? "it did not plainly serve what the person asked";
	return {
		output: [{ type: "text" as const, text: `Auto mode blocked this call: ${why}. Do not make it again as it is.` }],
		isError: true,
	};
}

/** What the model reads when it calls a tool its person turned off for themselves. */
function turnedOff() {
	const text = "The person turned this tool off for themselves in Settings, so it did not run. Do not call it again.";
	return { output: [{ type: "text" as const, text }], isError: true };
}

/** The modes from the loosest to the strictest: a person only moves a tool further along for themselves. */
function strictness(mode: Mode): number {
	return MODES_LISTED.indexOf(mode);
}

/** The stricter of the owner's mode `owner` and `own`, the one a person set for themselves, when they set one. */
function stricter(owner: Mode, own: Mode | undefined): Mode {
	return own !== undefined && strictness(own) > strictness(owner) ? own : owner;
}

/**
 * How the tools of a connector each person's take the mode each person set for themselves, read at each call
 * (`connector-model.ts`), so a change of theirs applies from their next call with nothing installed again.
 */
type OwnModes = {
	/** The connector each person's that tool `name` is of; `undefined` for any other tool. */
	connectorOf(name: string): string | undefined;
	/** The person conversation `id`'s calls act as: its owner while it is private, nobody once it is shared. */
	personOf(id: ConversationId): Promise<string | undefined>;
};

/**
 * Tool `tool` as its mode says: never offered to the model, or holding the model's calls until allowed. A call `when`
 * gives a reason for asks first, on whatever mode but Never. A tool of a connector each person's (`own`) goes by the
 * stricter of `mode`, the owner's, and the one the person its call acts as set for themselves; theirs on Never refuses
 * it.
 */
function inMode(
	tool: ToolRegistration,
	mode: Mode,
	guard: Guard,
	when?: AskWhen,
	own?: OwnModes & { connector: string },
): ToolRegistration {
	if (mode === "never") {
		// Other tools may still call it; the model is never offered it.
		return { ...tool, callers: ["tools"] };
	}
	const declared = Object.keys((tool.parameters as { properties?: object }).properties ?? {});
	return {
		...tool,
		// The model's calls only: a card is for the person, and only the model's calls reach the transcript.
		callers: ["model"],
		execute: async (args, api, context) => {
			const id = api.conversationId;
			const person = own === undefined ? undefined : await own.personOf(id);
			const as = await when?.actsAs(args, id);
			// Their own mode first: a tool they turned off since it was allowed in this conversation stays off.
			const { set, allowed } = await api.commit(async (tx) => {
				const theirs =
					own === undefined || person === undefined
						? undefined
						: ownModeIn(await tx.doc(Connections), person, own.connector, tool.name);
				const applies = stricter(mode, theirs);
				const allowance = applies === "never" ? undefined : await allowanceOf(tx, id, tool.name, args, as);
				return { set: applies, allowed: allowance };
			}, context);
			if (set === "never") {
				return turnedOff();
			}
			if (allowed === "call") {
				return tool.execute(args, api, context);
			}
			// A reason of the call's own asks whatever the mode says or was allowed for the rest, and its card allows that
			// call only.
			const because = await when?.because(args, id, context);
			if (because === undefined && (set === "always" || allowed === "tool")) {
				return tool.execute(args, api, context);
			}
			// Auto mode: the call goes, is blocked, or asks, as the guard says; without a verdict, it asks.
			const auto = because === undefined && set === "auto";
			const verdict = auto
				? await guard({ conversationId: id, tool: tool.name, arguments: args, declared }, context)
				: undefined;
			if (verdict?.decision === "allow") {
				return tool.execute(args, api, context);
			}
			if (verdict?.decision === "block") {
				return blocked(verdict.reason);
			}
			const once = auto || because !== undefined;
			await api.commit((tx) => hold(tx, id, api.callId, { tool: tool.name, args, as, once }), context);
			const details: ApprovalDetails = auto
				? { approval: true, auto: { reason: verdict?.reason } }
				: { approval: true, ...(because === undefined ? {} : { because }) };
			return showCard(api, because === undefined ? HELD : HELD_ONCE, details, context);
		},
	};
}

/**
 * The extension that applies each tool's mode, as `mode` gives it (the code's, unless the catalog says otherwise):
 * every tool of `tools` whose mode is not Always is wrapped, a tool on auto mode judged by `guard`, and every tool of a
 * connector each person's (`own`) but one the owner set on Never, since the mode its person set is read at each call.
 * Installed after the tools' own extensions, in the host's default list, and again whenever the owner changes a mode.
 */
export function approvalExtension(
	tools: readonly ToolRegistration[],
	guard: Guard,
	mode: (name: string) => Mode = modeOf,
	asksWhen?: (name: string) => AskWhen | undefined,
	own?: OwnModes,
): Extension {
	return defineExtension({
		name: "approvals",
		wraps: tools.flatMap((registered) => {
			const set = mode(registered.name);
			const when = set === "never" ? undefined : asksWhen?.(registered.name);
			const connector = set === "never" ? undefined : own?.connectorOf(registered.name);
			const theirs = own === undefined || connector === undefined ? undefined : { ...own, connector };
			return set === "always" && when === undefined && theirs === undefined
				? []
				: [wrapTool(registered, (tool) => inMode(tool, set, guard, when, theirs))];
		}),
	});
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
				if (mode !== undefined && strictness(mode) < strictness(owner)) {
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

/** What the model reads of the person's answer. */
function answerText(answer: ApprovalAnswer, tool: string): string {
	if (answer === "refuse") {
		return `I refused the call of ${tool}. Do not call it again unless I ask.`;
	}
	return answer === "always"
		? `I allowed ${tool} for the rest of this conversation. Make the call again.`
		: `I allowed this call of ${tool} once. Make the same call again.`;
}

/** What the person decides on approval cards, one decision per card. */
export function approvals(
	deps: { harness: Harness; context: Context; now: () => number } & Pick<Messenger, "sendDecision" | "withheld">,
) {
	const { harness, context, now, sendDecision, withheld } = deps;
	/** A second tap while the first answer is being written: it would allow the call twice. */
	const onlyOnce = oneDecisionAtATime();

	return {
		/**
		 * Answer the card of call `call` held for approval in `conversation`: the app records what `person` allowed, then
		 * their answer is the conversation's next message. Only an open card takes one, once: the request ID is the call's.
		 */
		async decide(
			conversation: Conversation,
			call: string,
			tool: string,
			asked: ApprovalAnswer,
			language: Language,
			person: string,
		): Promise<"sent" | "closed"> {
			const requestId = `approval:${call}`;
			return onlyOnce(call, async () => {
				if (await sentBefore(harness, conversation.id, requestId)) {
					return "sent";
				}
				// Only a call the app held, still open: never one that ran, whatever a page posts.
				const held = (await harness.snapshot(Allowed, conversation.id, context))?.held?.[call];
				if (held?.tool !== tool || (await openCall(conversation, call, tool)) === undefined) {
					return "closed";
				}
				// Nothing is allowed while a limit keeps the answer from the model: the card waits for it to be raised.
				if (await withheld(conversation, person, requestId)) {
					return "sent";
				}
				// Auto mode, or a condition of the call, asked because of what this call carries, which says nothing of the
				// next: that call only.
				const answer = held.auto === true && asked === "always" ? "once" : asked;
				if (answer !== "refuse") {
					const allowance = { by: person, at: now() };
					await harness.commit((tx) => allow(tx, conversation.id, call, answer, allowance), context);
				}
				const data: ApprovalData = { call, tool, answer, by: person };
				return sendDecision(conversation, person, language, {
					requestId,
					text: answerText(answer, tool),
					entry: { kind: APPROVAL, data },
				});
			});
		},
		/**
		 * Take back a tool allowed in conversation `id`, for the rest of it and for the calls allowed once and not made
		 * yet: its next call asks again.
		 */
		async revoke(id: Conversation["id"], tool: string): Promise<void> {
			await harness.commit(async (tx) => {
				const doc = await tx.doc(Allowed, id);
				if (doc.tools !== undefined && Object.hasOwn(doc.tools, tool)) {
					doc.tools = withoutKey(doc.tools, tool);
				}
				const calls = Object.entries(doc.calls ?? {});
				if (calls.some(([, allowed]) => allowed.tool === tool)) {
					doc.calls = Object.fromEntries(
						calls.filter(([, allowed]) => allowed.tool !== tool).map(([call, allowed]) => [call, { ...allowed }]),
					);
				}
			}, context);
		},
	};
}
