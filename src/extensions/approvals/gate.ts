// The gate: before a call of the model runs, it goes, is blocked, or waits until a person answers. A call that waits is
// asleep on Pi Durable (`beforeTool`), in a turn still under way, so a restart loses nothing, and once the person says
// yes it runs, with no other word of the model's. The gate runs again from the top at each wake, a change of the
// extensions and a restart included, and says the same each time: what it asked is kept with the call.
//
// What a call that asked runs on is what its card showed: what its rule made of it (`Rule.prepare`), less what the
// person left out (`Rule.choose`), or the arguments the card shows for a tool with no rule.
//
// A call the gate lets go carries a note, which the gate alone writes. A tool that must ask reads it itself
// (`allowed`), and does nothing without one: with the gate gone, as after a restart that leaves it out, a call that
// waited would run otherwise.

import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
	defineExtension,
	defineSignal,
	defineTask,
	type Extension,
	type HookApi,
	hook,
	type JsonObject,
	type ToolExecutionApi,
	type ToolExecutionResult,
	type ToolHookCall,
	type ToolRegistration,
	ToolTask,
	wrapTool,
} from "@earendil-works/pi-durable";
import { bool, obj, oneOf, opt, str, unknown } from "@earendil-works/pi-schema";
import { endingTurn, type Keeping, turnEnd } from "../../shared/waiting-calls.ts";
import type { ApprovalsNeeds, Asking, AskWhen, Mode, Prepared, Rule } from "./approvals-needs.ts";
import { type ApprovalAnswer, type ApprovalDetails, AskedCalls, type AskedMark } from "./cards.ts";

/** The modes from the loosest to the strictest. */
const STRICTNESS: readonly Mode[] = ["always", "auto", "ask", "never"];

/** The stricter of two modes; the first alone without a second. */
export function stricter(mode: Mode, other: Mode | undefined): Mode {
	return other !== undefined && STRICTNESS.indexOf(other) > STRICTNESS.indexOf(mode) ? other : mode;
}

/** Whether `mode` lets more go than `other`; a word that is no mode does. */
export const isLooser = (mode: Mode, other: Mode) => STRICTNESS.indexOf(mode) < STRICTNESS.indexOf(other);

/** What the gate works with: what the app gives, who allows each tool's calls (`modes.ts`), and what keeps the cards. */
export type GateDeps = Pick<ApprovalsNeeds, "tools" | "rules" | "asksWhen" | "judge"> & {
	/** Tool `name`'s mode, for everyone. A tool with a rule asks at least, whatever this says. */
	mode: (name: string) => Mode;
	/**
	 * The mode of tool `name` for the person a conversation's calls act as, read at each call; it only makes the tool
	 * stricter. `undefined` for a tool nobody sets for themselves.
	 */
	ownMode: (name: string) => ((api: HookApi, context: Context) => Promise<Mode | undefined>) | undefined;
	/** Whether a person allowed tool `name` for the rest of the call's conversation. */
	allowedHere: (api: HookApi, name: string, context: Context) => Promise<boolean>;
	/**
	 * Keeps the call's card and shows it, once however often it is told, and says it is `open`. `written` when a message
	 * for the turn waits already in the conversation: the card is then not kept, and the person is not asked.
	 */
	asked: (call: Asking, context: Context) => Promise<Keeping>;
};

/** The person's answer to a call that waits, by the call's id: what they said, or nobody (`by` empty) when they wrote back instead. */
export const Decision = defineSignal({
	name: "approvals.answered",
	version: 1,
	schema: obj({
		answer: oneOf(["once", "always", "refuse"]),
		/** Who answered; empty when the call was refused for another reason than an answer. */
		by: str(),
		/** Whether the message written instead is read after the turn, not in it. */
		apart: opt(bool()),
		choice: opt(unknown()),
	}),
});

/** What the gate keeps with a call that asked, from its first pass: the card, what it runs on, and whom it acts as. */
type Asked = { details: JsonObject; runs?: JsonValue; once?: true; as?: JsonValue };

/** The note on a call the gate let go: whom it acts as, and who said yes to what, when someone was asked. */
type Passed = { as?: JsonValue; by?: string; runs?: JsonValue };

/** The names the gate keeps things under with a call; the call itself reads the note. */
const ASKED = "approvals.asked";
const PASSED = "approvals.passed";
const SAID = "approvals.said";
const OUTCOME = "approvals.outcome";

/** Ends a turn whose cards a message that is not its own closed. */
const TurnEnd = defineTask({ name: "approvals.turn-end", ...turnEnd });

const REFUSED = "The person refused this call, so it did not run. Do not make it again unless they ask.";
const NOTHING_PICKED = "The person allowed none of it, so it did not run. Do not make it again unless they ask.";
/** What the model reads when the person wrote rather than answer. */
const WROTE_BACK = "The person wrote back instead of answering, so this did not run: read their message.";
/** The same when the turn does not read the message, which is another person's. */
const WROTE_APART = "Someone wrote instead of answering, so this did not run: their message comes after this turn.";
const WRITTEN_MEANWHILE =
	"The person wrote again meanwhile, so they were not asked and this did not run: their message comes next. Make the call again after it if it is still wanted.";
const TURNED_OFF =
	"The person turned this tool off for themselves in Settings, so it did not run. Do not call it again.";
const OTHER_NOW =
	"It would no longer act as the person's card said, so it did not run. Make the same call again to ask them again.";
const NO_NOTE = "This call was not allowed as it would go now, so it did not run. Make it again to ask again.";

/** What the model reads when auto mode blocked its call: the reason, and that it is not to try again as it is. */
function blockedText(reason: string | undefined): string {
	const why = reason ?? "it did not plainly serve what the person asked";
	return `Auto mode blocked this call: ${why}. Do not make it again as it is.`;
}

/**
 * Who said yes to call `api`'s, and what it runs on (`runs`, what its rule's `choose` gave), for a tool that must ask
 * to read before it does anything. `undefined` when nobody did: it then does nothing.
 */
export async function allowed(
	api: Pick<ToolExecutionApi, "memo">,
	context: Context,
): Promise<{ by: string; runs: JsonValue } | undefined> {
	const passed = await api.memo<Passed>(PASSED, context);
	return passed?.by === undefined || passed.runs === undefined ? undefined : { by: passed.by, runs: passed.runs };
}

/** What the gate knows of one tool. */
type Gated = {
	mode: Mode;
	rule: Rule | undefined;
	when: AskWhen | undefined;
	own: ReturnType<GateDeps["ownMode"]>;
	declared: readonly string[];
};

/** What the gate's first pass over a call says: it goes, the model reads something instead, or a person is asked. */
type First = { goes: true; as?: JsonValue } | { said: string; failed: boolean } | { asks: Asked };

const isObject = (value: JsonValue | undefined): value is JsonObject =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Tool `tool` for the model alone, its call let run only with the gate's note, as whom the note says. */
function behindGate(tool: ToolRegistration, when: AskWhen | undefined): ToolRegistration {
	return {
		...tool,
		// The model's calls only: a card is for the person, and only the model's calls reach the transcript.
		callers: ["model"],
		execute: async (args, api, context) => {
			const passed = await api.memo<Passed>(PASSED, context);
			if (passed === undefined) {
				return { output: [{ type: "text" as const, text: NO_NOTE }], isError: true };
			}
			if (passed.as !== undefined) {
				when?.goesAs(args, passed.as);
			}
			return tool.execute(args, api, context);
		},
	};
}

/**
 * The extension that asks before a call runs: a gate before every call of the model, and every tool it may hold behind
 * it (`behindGate`). A tool on Never is not offered to the model. Installed after the tools' own extensions, and again
 * whenever a mode or the tools change.
 */
export function approvalGate(needs: GateDeps): Extension {
	const { rules, asked: keep, judge, allowedHere } = needs;
	const gated = new Map<string, Gated>();
	const never: string[] = [];
	for (const { name, parameters } of needs.tools) {
		const rule = Object.hasOwn(rules, name) ? rules[name] : undefined;
		const mode = stricter(needs.mode(name), rule?.atLeast);
		if (mode === "never") {
			never.push(name);
			continue;
		}
		const when = needs.asksWhen(name);
		const own = needs.ownMode(name);
		if (mode !== "always" || when !== undefined || own !== undefined) {
			const declared = Object.keys((parameters as { properties?: object }).properties ?? {});
			gated.set(name, { mode, rule, when, own, declared });
		}
	}

	/** The first pass over a call of a tool the gate holds, now on `mode`. */
	async function firstPass(
		{ rule, when, declared }: Gated,
		mode: Mode,
		call: ToolHookCall,
		api: HookApi,
		context: Context,
	): Promise<First> {
		const { conversationId: id } = api;
		const args = call.arguments;
		if (rule !== undefined) {
			let prepared: Prepared;
			try {
				prepared = await rule.prepare(args, { conversation: id, now: api.now() }, context);
			} catch (error) {
				prepared = { said: error instanceof Error ? error.message : String(error), failed: true };
			}
			return "said" in prepared
				? prepared
				: { asks: { details: prepared.shown, runs: prepared.runs, once: true as const } };
		}
		const acting = when === undefined ? {} : { as: await when.actsAs(args, id) };
		// A reason of the call's own asks whatever the mode says or was allowed for the rest, and its card allows that call
		// only.
		const because = await when?.because(args, id, context);
		if (because !== undefined) {
			const details: ApprovalDetails = { approval: true, because };
			return { asks: { details, once: true, ...acting } };
		}
		if (mode === "always" || (await allowedHere(api, call.name, context))) {
			return { goes: true, ...acting };
		}
		if (mode === "ask") {
			return { asks: { details: { approval: true } satisfies ApprovalDetails, ...acting } };
		}
		// Auto mode: the call goes, is blocked, or asks, as the judge says; without a verdict, it asks. It asks because of
		// what this call carries, which says nothing of the next: its card allows that call only.
		const verdict = await judge({ conversationId: id, tool: call.name, arguments: args, declared }, context);
		if (verdict?.decision === "allow") {
			return { goes: true, ...acting };
		}
		if (verdict?.decision === "block") {
			return { said: blockedText(verdict.reason), failed: true };
		}
		const auto: Record<string, string> = verdict?.reason === undefined ? {} : { reason: verdict.reason };
		return { asks: { details: { approval: true, auto } satisfies ApprovalDetails, once: true, ...acting } };
	}

	/** End call `call` with what the model reads instead: Pi Durable words a block its own way, which `said` undoes. */
	async function saying(text: string, failed: boolean, api: HookApi, context: Context): Promise<{ block: string }> {
		await api.memo(SAID, { text, failed }, context);
		return { block: text };
	}

	/** What becomes of a call that `asked`, once the person answered: it goes with the note, or the model reads why not. */
	async function answered(
		{ rule, when }: Pick<Gated, "rule" | "when">,
		asked: Asked,
		given: { answer: ApprovalAnswer; by: string; choice?: unknown; apart?: boolean },
		call: ToolHookCall,
		api: HookApi,
		context: Context,
	): Promise<{ block: string } | undefined> {
		const { answer, by } = given;
		const outcome: Record<string, string> = by === "" ? {} : { answer, by };
		if (answer === "refuse") {
			await api.memo(OUTCOME, outcome, context);
			const wrote = given.apart === true ? WROTE_APART : WROTE_BACK;
			return saying(by === "" ? wrote : REFUSED, true, api, context);
		}
		// The yes was to the call as its card said: as someone else, it is another call.
		const as = await when?.actsAs(call.arguments, api.conversationId);
		const asAsked = asked.as === undefined || as === undefined ? asked.as === as : when?.same(asked.as, as) === true;
		// A rule's card shows what will be done, and names nobody.
		if (rule === undefined && !asAsked) {
			return saying(OTHER_NOW, true, api, context);
		}
		let runs: JsonValue | undefined;
		if (rule !== undefined) {
			const chosen = asked.runs === undefined ? undefined : rule.choose(asked.runs, given.choice as JsonValue, by);
			if (chosen === undefined) {
				await api.memo(OUTCOME, { answer: "refuse", by }, context);
				return saying(NOTHING_PICKED, true, api, context);
			}
			runs = chosen.runs;
		} else if (asked.runs !== undefined) {
			// It asked by a rule that is gone: nothing says what the yes was to any more.
			return saying(NO_NOTE, true, api, context);
		}
		await api.memo(OUTCOME, outcome, context);
		const note: Passed = { by, ...(as === undefined ? {} : { as }), ...(runs === undefined ? {} : { runs }) };
		await api.memo(PASSED, note, context);
		return undefined;
	}

	/** Before call `call` of the model runs. */
	async function pass(call: ToolHookCall, api: HookApi, context: Context) {
		// A call that asked waits for its answer, even when its tool is on Always since.
		const known = gated.get(call.name);
		let asked = await api.memo<Asked>(ASKED, context);
		if (known === undefined && asked === undefined) {
			return undefined;
		}
		const tool: Gated = known ?? { mode: "always", rule: undefined, when: undefined, own: undefined, declared: [] };
		// Their own mode first: a tool they turned off since it was allowed, or since it asked, stays off.
		const mode = stricter(tool.mode, await tool.own?.(api, context));
		if (mode === "never") {
			return saying(TURNED_OFF, true, api, context);
		}
		if (asked === undefined) {
			const first = await firstPass(tool, mode, call, api, context);
			if ("said" in first) {
				return saying(first.said, first.failed, api, context);
			}
			if ("goes" in first) {
				await api.memo(PASSED, first.as === undefined ? {} : { as: first.as }, context);
				return undefined;
			}
			asked = await api.memo(ASKED, first.asks, context);
		}
		const answer = await api.readSignal(Decision, call.id, context);
		if (answer?.kind === "value") {
			return answered(tool, asked, answer.value, call, api, context);
		}
		const { details, runs, once } = asked;
		const kept = await keep(
			{
				conversation: api.conversationId,
				task: api.taskId,
				call: call.id,
				tool: call.name,
				details,
				...(runs === undefined ? {} : { runs }),
				...(once === undefined ? {} : { once }),
			},
			context,
		);
		if (kept === "written") {
			return saying(WRITTEN_MEANWHILE, true, api, context);
		}
		if (kept !== "open") {
			return answered(tool, asked, { answer: "refuse", by: "", apart: kept === "apart" }, call, api, context);
		}
		return { sleep: { signals: [Decision.key(call.id)] } };
	}

	/**
	 * The result of a call the gate saw: in its own words when it said them, and, for one that asked, with its card's
	 * details, under those of the tool, and how it was answered.
	 */
	async function told(
		result: ToolExecutionResult,
		api: HookApi,
		context: Context,
	): Promise<ToolExecutionResult | undefined> {
		const said = await api.memo<{ text: string; failed: boolean }>(SAID, context);
		const asked = await api.memo<Asked>(ASKED, context);
		const blocked = said !== undefined && result.diagnostics?.some((diagnostic) => diagnostic.code === "blocked");
		if (!blocked && asked === undefined) {
			return undefined;
		}
		const outcome = await api.memo<AskedMark["asked"]>(OUTCOME, context);
		const own = isObject(result.details) ? result.details : {};
		return {
			...result,
			...(blocked
				? {
						output: [{ type: "text" as const, text: said.text }],
						isError: said.failed,
						// Its block's, whose words the model would read a second time.
						diagnostics: result.diagnostics?.filter((diagnostic) => diagnostic.code !== "blocked") ?? [],
					}
				: {}),
			...(asked === undefined
				? {}
				: { details: { ...asked.details, ...own, asked: outcome ?? {} } satisfies JsonObject & AskedMark }),
		};
	}

	return defineExtension({
		name: "approvals",
		tasks: [TurnEnd],
		hooks: [
			endingTurn(TurnEnd, (api, context) => api.snapshot(AskedCalls, api.conversationId, context)),
			hook(ToolTask, {
				// A call another tool makes reaches no card: a tool the gate holds takes the model's calls only.
				beforeTool: (call, api, context) => (call.parent === undefined ? pass(call, api, context) : undefined),
				afterTool: (call, result, api, context) => (call.parent === undefined ? told(result, api, context) : undefined),
			}),
		],
		wraps: needs.tools.flatMap((registered) => {
			const held = gated.get(registered.name);
			if (held !== undefined) {
				return [wrapTool(registered, (tool) => behindGate(tool, held.when))];
			}
			// Other tools may still call one on Never; the model is never offered it.
			return never.includes(registered.name)
				? [wrapTool(registered, (tool) => ({ ...tool, callers: ["tools" as const] }))]
				: [];
		}),
	});
}
