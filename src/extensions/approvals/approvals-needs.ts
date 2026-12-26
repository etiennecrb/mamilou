// What the approvals need of the app they are in: the tools that ask, when and how each does, and what an answer does
// around them. The gate (`gate.ts`) holds the calls; the decisions (`decisions.ts`) take the answers.

import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
	Conversation,
	ConversationId,
	EntryRecord,
	JsonObject,
	TaskId,
	ToolRegistration,
	Tx,
} from "@earendil-works/pi-durable";
import type { Charge } from "../../shared/complete.ts";
import type { JoinsTurn } from "../../shared/waiting-calls.ts";

/**
 * Who allows a tool's calls: nobody can (`never`), each waits for a person (`ask`), a judge says which wait (`auto`),
 * or each goes (`always`).
 */
export type Mode = "never" | "ask" | "auto" | "always";

/** What a rule makes of a call before anybody is asked: what to show and what to run on, or what to say at once. */
export type Prepared =
	| {
			/** What the card shows, and the call's result keeps for it. */
			shown: JsonObject;
			/** What the call runs on once allowed, all of it, before the person leaves anything out. */
			runs: JsonValue;
	  }
	| {
			/** What the model reads at once: the call does not run and nobody is asked. */
			said: string;
			/** Whether that is a refusal of the call as wrong, rather than an answer to it. */
			failed: boolean;
	  };

/** What a person's yes lets a call run on, and what the line of their answer keeps of what they picked. */
export type Chosen = { runs: JsonValue; choice?: JsonValue };

/**
 * How a tool that changes something asks a person first. The extension that brings the tool says it; the tool itself
 * asks nobody, and refuses to run without the note (`allowed`).
 */
export type Rule = {
	/** The least that is asked of its calls: a person's yes to each, whatever its mode, and for that call only. */
	atLeast: "ask";
	/**
	 * Checks the call, whose arguments fit the tool's schema, and says what to show. A wrong one is refused here, or by
	 * throwing, and nobody is asked. It may run again when a restart cuts it off, so it changes nothing.
	 */
	prepare: (args: unknown, call: { conversation: ConversationId; now: number }, context: Context) => Promise<Prepared>;
	/**
	 * What the call runs on once `by` said yes with `choice`, what they picked on the card: never more than `runs`, what
	 * `prepare` made. `undefined` when they picked nothing, which is a no; it throws for a choice that is none.
	 */
	choose: (runs: JsonValue, choice: JsonValue | undefined, by: string) => Chosen | undefined;
};

/** When a call of a tool asks first whatever its mode, and whom it acts as. */
export type AskWhen = {
	/**
	 * The code of the reason a call's card gives, or `undefined` for one that goes as its mode says. Its card allows that
	 * call only, since the reason is the call's.
	 */
	because: (args: unknown, id: ConversationId, context: Context) => Promise<string | undefined>;
	/** Whom a call would act as now, as plain data. */
	actsAs: (args: unknown, id: ConversationId) => Promise<JsonValue>;
	/** Whether two of those are one: a yes lets the call go as whom it was asked about alone. */
	same: (asked: JsonValue, now: JsonValue) => boolean;
	/** Told just before the call runs with `args`: it acts as `as`, what `actsAs` said when the gate let it go. */
	goesAs: (args: unknown, as: JsonValue) => void;
};

/** What a judge says of a call on auto mode, with its reason when it gave one. */
export type Verdict = { decision: "allow" | "block" | "ask"; reason?: string };

/** A call as the judge reads it: `declared` names the arguments its tool has. */
export type JudgedCall = {
	conversationId: ConversationId;
	tool: string;
	arguments: unknown;
	declared: readonly string[];
};

/** A call that asks a person, for the app to keep and to show. */
export type Asking = {
	conversation: ConversationId;
	task: TaskId;
	call: string;
	tool: string;
	details: JsonObject;
	runs?: JsonValue;
	once?: true;
};

/** What the app gives the gate and the decisions on its cards. */
export type ApprovalsNeeds = {
	/** Every tool a conversation may be offered. */
	tools: readonly ToolRegistration[];
	/** How the tools that change something ask first, by the tool's name. */
	rules: Readonly<Record<string, Rule>>;
	/**
	 * The mode tool `name` has while the owner set none: `never` for one whose mode is always set, as a reviewed
	 * server's, so one that went missing lets nothing go. A tool with a rule asks at least, whatever this says.
	 */
	startOf: (name: string) => Mode;
	/** When a call of tool `name` asks whatever its mode; `undefined` for a tool with no such condition. */
	asksWhen: (name: string) => AskWhen | undefined;
	/** Whom the calls of conversation `id` act as: `undefined` where they act as nobody, as in a shared one. */
	personOf: (id: ConversationId) => Promise<string | undefined>;
	/**
	 * What brings tool `name`, when it is a tool each person may set a stricter mode of for themselves: their modes are
	 * kept by it. `undefined` for a tool whose mode is the owner's alone.
	 */
	setByEach: (name: string) => string | undefined;
	/**
	 * Inside a commit, the tools `group` brings that each person may set for themselves, by the name the model calls
	 * them by and what they are called; `gone` when nothing is `group`, and `family` when its tools are the owner's
	 * alone to set.
	 */
	settable: (tx: Tx, group: string) => Promise<readonly { name: string; label: string }[] | "gone" | "family">;
	/** Judges a call on auto mode; without a verdict (`undefined`), the call asks. */
	judge: (call: JudgedCall, context: Context) => Promise<Verdict | undefined>;
	/**
	 * What a person typed in entry `entry` of a conversation, which is all the judge takes for their words: `undefined`
	 * for any other entry, such as an answer on a card, whose words the model or the app wrote.
	 */
	typed: (entry: EntryRecord) => string | undefined;
	/** What a judgement made in conversation `id` is charged with. */
	chargeJudge: (id: ConversationId) => Charge;
	/**
	 * Whether a limit keeps `person`'s answer to call `call` from the model: the card then stays open, and the app says
	 * why. Asked before anything is written.
	 */
	withheld: (conversation: Conversation, person: string, call: string) => Promise<boolean>;
	/** Told once `person` answered a card of `conversation`, whose turn goes on. */
	answered: (conversation: Conversation, person: string) => void;
	/** Which messages a conversation's turn under way reads: one that waits keeps its calls from asking. */
	joinsTurn: JoinsTurn;
};
