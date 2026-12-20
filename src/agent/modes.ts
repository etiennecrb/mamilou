// Modes: who allows a tool's call. Each tool has one, which the owner sets on the connectors' page (`catalog.ts`):
// - never: the model is not offered the tool at all (only other tools may call it);
// - ask: a call waits on a card in the conversation, and goes once the person allows it;
// - auto: the guard (`guard.ts`) judges each call: it goes, is blocked with a reason, or asks as Ask does;
// - always: a call goes through.
//
// Where a tool starts, so only the exceptions are written down: a query to a fixed service, a note, the clock, the
// sandbox (which has no network) are Always; a fetch of an address the model wrote is auto; an act in the world is Ask.
// A catalog connector's tool starts as the owner confirmed it at the review, and one of the family's apps service as its
// table says, Never for a tool it does not know (`apps-service.ts`). What is closed by construction has no
// mode (CLOSED_TOOLS): a calendar change, asking for a document and a schedule already wait on their own cards.
//
// The `approvals` extension wraps every tool whose mode is not Always, and is installed again whenever a mode or the
// catalog changes. A call held for an answer is recorded in the conversation's `app.allowed` (`connectors.ts`), with
// its arguments as the tool received them, then shows the card and ends the turn, as a question does. The person's
// answer goes there too, written by the app from the card's POST, never from the model, and only for a call the app
// held: this call once, the tool for the rest of the conversation (not when auto mode asked, about that call alone),
// or neither. Their answer is their next message; the model then calls again, and an allowed call goes through.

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
import { type Language, type MessageKey, t } from "../i18n.ts";
import { familyAppsMode } from "./apps-service.ts";
import {
	APPROVAL,
	APPROVAL_LINES,
	type ApprovalAnswer,
	type ApprovalData,
	type ApprovalDetails,
	showCard,
} from "./ask.ts";
import { type CatalogState, catalogToolOf, type Mode } from "./catalog.ts";
import { type Allowance, Allowed, toolLabelKey } from "./connectors.ts";
import type { Guard } from "./guard.ts";
import type { Messenger } from "./messaging.ts";
import { oneDecisionAtATime, openCall, sentBefore } from "./transcript.ts";

/** The tools whose mode starts as other than Always, by the name the model calls them by. */
const MODES: ReadonlyMap<string, Mode> = new Map([
	// It fetches whatever address the model wrote, which a page could have steered to carry the conversation out.
	["mcp__exa__web_fetch_exa", "auto"],
]);

/**
 * The tools closed by construction, which have no mode: a change to the family calendar, asking for a document and a
 * schedule's proposal or deletion each wait on a card of their own already.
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
 * Inside `tx`, whether conversation `id` may make this call of tool `name` now: the tool is allowed for the rest of the
 * conversation, or this same call was allowed once, which it then uses up.
 */
async function allowedNow(tx: Tx, id: Conversation["id"], name: string, args: unknown): Promise<boolean> {
	const doc = await tx.doc(Allowed, id);
	if (doc.tools !== undefined && Object.hasOwn(doc.tools, name)) {
		return true;
	}
	const key = argumentsKey(args);
	const once = Object.entries(doc.calls ?? {}).find(
		([, allowed]) => allowed.tool === name && allowed.arguments === key,
	);
	if (once === undefined) {
		return false;
	}
	const [allowedCall] = once;
	doc.calls = withoutKey(doc.calls ?? {}, allowedCall);
	doc.held = withoutKey(doc.held ?? {}, allowedCall);
	return true;
}

/**
 * Inside `tx`, record call `callId` of tool `name` as held, with its arguments as the tool received them, for the
 * card's answer to allow; `once` when its card allows that call only: auto mode asked, or a condition of the call did.
 */
async function hold(tx: Tx, id: Conversation["id"], callId: string, name: string, args: unknown, once: boolean) {
	const doc = await tx.doc(Allowed, id);
	const held = { tool: name, arguments: argumentsKey(args), ...(once ? { auto: true } : {}) };
	doc.held = { ...doc.held, [callId]: held };
}

/**
 * When a call of a tool asks first whatever its mode, as a new version of an app that holds data does: the reason its
 * card gives, or `undefined` for a call that goes as its mode says. Its card allows that call only, since the reason is
 * the call's.
 */
export type AskWhen = (args: unknown, id: ConversationId, context: Context) => Promise<MessageKey | undefined>;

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
		doc.calls = { ...doc.calls, [call]: { ...allowance, tool: held.tool, arguments: held.arguments } };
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

/**
 * Tool `tool` as its mode says: never offered to the model, or holding the model's calls until allowed. A call `when`
 * gives a reason for asks first, on whatever mode but Never.
 */
function inMode(tool: ToolRegistration, mode: Mode, guard: Guard, when?: AskWhen): ToolRegistration {
	if (mode === "never") {
		// Other tools may still call it; the model is never offered it.
		return { ...tool, callers: ["tools"] };
	}
	return {
		...tool,
		// The model's calls only: a card is for the person, and only the model's calls reach the transcript.
		callers: ["model"],
		execute: async (args, api, context) => {
			const id = api.conversationId;
			if (await api.commit((tx) => allowedNow(tx, id, tool.name, args), context)) {
				return tool.execute(args, api, context);
			}
			// A reason of the call's own asks whatever the mode says, and its card allows that call only.
			const because = when === undefined ? undefined : await when(args, id, context);
			if (because === undefined && mode === "always") {
				return tool.execute(args, api, context);
			}
			// Auto mode: the call goes, is blocked, or asks, as the guard says; without a verdict, it asks.
			const auto = because === undefined && mode === "auto";
			const verdict = auto ? await guard({ conversationId: id, tool: tool.name, arguments: args }, context) : undefined;
			if (verdict?.decision === "allow") {
				return tool.execute(args, api, context);
			}
			if (verdict?.decision === "block") {
				return blocked(verdict.reason);
			}
			await api.commit((tx) => hold(tx, id, api.callId, tool.name, args, auto || because !== undefined), context);
			const details: ApprovalDetails = auto
				? { approval: true, auto: { reason: verdict?.reason } }
				: { approval: true, ...(because === undefined ? {} : { because }) };
			return showCard(api, because === undefined ? HELD : HELD_ONCE, details, context);
		},
	};
}

/**
 * The extension that applies each tool's mode, as `mode` gives it (the code's, unless the catalog says otherwise): every
 * tool of `tools` whose mode is not Always is wrapped, a tool on auto mode judged by `guard`. Installed after the
 * tools' own extensions, in the host's default list, and again whenever a mode changes.
 */
export function approvalExtension(
	tools: readonly ToolRegistration[],
	guard: Guard,
	mode: (name: string) => Mode = modeOf,
	asksWhen?: (name: string) => AskWhen | undefined,
): Extension {
	return defineExtension({
		name: "approvals",
		wraps: tools.flatMap((registered) => {
			const set = mode(registered.name);
			const when = set === "never" ? undefined : asksWhen?.(registered.name);
			return set === "always" && when === undefined
				? []
				: [wrapTool(registered, (tool) => inMode(tool, set, guard, when))];
		}),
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
				const named = toolLabelKey(tool);
				return sendDecision(conversation, person, language, {
					requestId,
					text: answerText(answer, tool),
					entry: { kind: APPROVAL, data },
					preview: t(language, APPROVAL_LINES[answer], { tool: named === undefined ? tool : t(language, named) }),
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
