// The entry of MODELS each conversation answers with (`models.ts`). A person picks one in the composer, for a new chat
// or a conversation they write in; a conversation nobody switched follows `default`, as an untouched connector switch
// follows Settings. A conversation keeps the entry's name, never its model, so a change to MODELS moves it along, and
// one whose entry left MODELS runs on `default` until the entry comes back.
//
// Picking only stores the name. Its next message goes out on it: in the commit that admits the message, the
// conversation's `pi.agent` is set to the entry's model and thinking level, and when that is another entry than the
// last message went out on, the message says so (`MessageData.model`), above it in the transcript, which the model
// never reads. A message that waits behind a run is taken in with that run's entry, as Pi Durable reads the agent again
// at each request: the pick waits for the next message sent while nothing runs. Between messages, at a start or a fork,
// a conversation goes on with the entry its last message went out on, so a card answered meanwhile is answered as its
// question was asked.
//
// A routine keeps an entry the same way (`Routine.entry`): each run's conversation starts on it, as if nobody
// had picked it and its first message had gone out on it, so a restart and the composer see the same entry.

import type { Context } from "@earendil-works/chord/context";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai/providers/model-schema";
import {
	AgentDoc,
	type ConversationId,
	configure,
	defineDoc,
	type Harness,
	InboxDoc,
	LiveDoc,
	type Tx,
} from "@earendil-works/pi-durable";
import { agentOf, type BuiltModels, entryOf, type ModelEntry } from "../../shared/models.ts";
import { goesOn } from "../../shared/run-steps.ts";
import type { ModelSwitch } from "./message-model.ts";

/**
 * A conversation's entry: `entry`, the name a person picked, and `by`, who; `sent`, the entry its last message went
 * out on, `false` for a fork that cannot tell, which runs `default` until its next message says what it goes out on;
 * `switched`, whether a message of its history went out on another than the one before, and says so. A conversation
 * nobody switched has no `entry`, and one with no message yet no `sent`.
 */
type ModelChoiceData = { entry?: string; by?: string; sent?: string | false; switched?: true };

/** Changed by a person now and then, and by a message when it goes on another entry: every change is stored whole. */
export const ModelChoice = defineDoc<ModelChoiceData>({
	kind: "conversations.model",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({}),
	checkpointWhen: () => true,
});

/** The kinds of the documents that say which model is picked for a conversation. */
export const MODEL_KEPT_IN: readonly string[] = [ModelChoice.definition.kind];

/** A name that is no entry of MODELS, asked for by a page: a forged or stale request. */
export class UnknownEntry extends Error {}

/** An entry as the composer's menu lists it: its name, its model's name in the catalog, and its thinking level. */
type ModelOption = { name: string; model: string; thinking: ModelThinkingLevel; default?: true };

/**
 * The composer's menu of entries, in MODELS's order: `current`, the entry the next message goes out on, and `missing`,
 * the name a person picked while MODELS lacks it, which runs on `default` meanwhile.
 */
export type ModelPicker = { options: ModelOption[]; current: string; missing?: string };

/** The entries of `built`, and what each conversation answers with. */
export function modelChoices(deps: {
	harness: Harness;
	context: Context;
	built: Pick<BuiltModels, "entries" | "roles">;
}) {
	const { harness, context, built } = deps;

	/** What `pi.agent` stores for entry `name`, `default` when MODELS lacks it or none is given. */
	const agentFor = (name?: string) => agentOf(entryOf(built, name));
	/** The agent of a conversation between its messages: the entry its last one went out on, else the one picked. */
	const between = (choice: ModelChoiceData | undefined) =>
		agentFor(choice?.sent === false ? undefined : (choice?.sent ?? choice?.entry));

	/**
	 * The entry conversation `id`'s agent runs, inside commit `tx`: the one `choice` says last went out when it is one of
	 * those with that model and thinking level, else one of them its next message does not go out on.
	 */
	async function rewound(tx: Tx, id: ConversationId, choice: ModelChoiceData): Promise<string | undefined> {
		const { model, thinkingLevel } = await tx.doc(AgentDoc, id);
		const matching = [...built.entries.values()]
			.filter(
				(entry) =>
					entry.model.provider === model?.provider &&
					entry.model.id === model.modelId &&
					entry.thinking === thinkingLevel,
			)
			.map((entry) => entry.entry);
		if (typeof choice.sent === "string" && matching.includes(choice.sent)) {
			return choice.sent;
		}
		const next = entryOf(built, choice.entry).entry;
		return matching.find((entry) => entry !== next) ?? matching[0];
	}

	/** Refuses `name` unless it is an entry of MODELS. */
	function check(name: string): void {
		if (!built.entries.has(name)) {
			throw new UnknownEntry(`"${name}" is no entry of MODELS`);
		}
	}

	return {
		agentFor,
		check,
		/** The entry conversation `id`'s next message goes out on. */
		async next(id: ConversationId): Promise<ModelEntry> {
			return entryOf(built, (await harness.snapshot(ModelChoice, id, context))?.entry);
		},
		/**
		 * Inside commit `tx`, which made conversation `id` as a fork at an entry (`at`) or as a copy, set its agent to the
		 * entry its last message went out on, else the one picked. Pi Durable gives a fork the agent its parent had at
		 * that entry but the choice as it is now, whose `sent` may be a later message's: a fork's is the entry in force
		 * there, the one the last switch up to it names (`at.switched`). When no message ever switched (`switched`, read
		 * in this commit, so that one switching meanwhile counts), every one went out on the one `sent` names, kept even
		 * while MODELS lacks it. Else, or with no `sent` (a conversation from before the entries were kept), the one
		 * whose model and thinking level its agent has; when several have them, one its next message does not go out
		 * on, and when none has, none, so that message says which it is. The fork has switched only if its history up
		 * to `at` did.
		 */
		async forkIn(tx: Tx, id: ConversationId, at?: { switched: string | undefined }): Promise<void> {
			const choice = await tx.doc(ModelChoice, id);
			if (at !== undefined && (at.switched !== undefined || choice.switched === true || choice.sent === undefined)) {
				const sent = at.switched ?? (await rewound(tx, id, choice)) ?? false;
				if (choice.sent !== sent) {
					choice.sent = sent;
				}
			}
			if (at?.switched === undefined) {
				delete choice.switched;
			} else {
				choice.switched = true;
			}
			await configure(tx, id, between(choice));
		},
		/** The entry picked for conversation `id`, inside commit `tx`: none when nobody picked one. */
		async pickedIn(tx: Tx, id: ConversationId): Promise<string | undefined> {
			return (await tx.doc(ModelChoice, id)).entry;
		},
		/**
		 * Inside commit `tx`, which made conversation `id` of a routine's run, set it on the routine's entry `name`, none
		 * following `default`: its agent from the entry, the name kept as picked by nobody, and the entry its first
		 * message goes out on, which the run sends itself, so a later message on another one says so.
		 */
		async runIn(tx: Tx, id: ConversationId, name: string | undefined): Promise<void> {
			const entry = entryOf(built, name);
			await configure(tx, id, agentOf(entry));
			const choice = await tx.doc(ModelChoice, id);
			if (name !== undefined) {
				choice.entry = name;
			}
			choice.sent = entry.entry;
		},
		/** The agent conversation `id` goes on with at a start: the one it has between its messages. */
		async atStart(id: ConversationId) {
			return between(await harness.snapshot(ModelChoice, id, context));
		},
		/**
		 * Inside the commit that admits a message to conversation `id`, before the admission: set its agent to the entry it
		 * goes out on, and when the last message went out on another, say which, with who picked it when someone did, for
		 * the message to carry. Nothing while a run goes on or a message waits, which this one then waits behind and
		 * is taken in with. A conversation with messages (`earlier`) from before the entries were kept went out on
		 * `default`.
		 */
		async switchIn(tx: Tx, id: ConversationId, earlier: boolean): Promise<ModelSwitch | undefined> {
			const live = await tx.doc(LiveDoc, id);
			const inbox = await tx.doc(InboxDoc, id);
			if (goesOn(live) || inbox.items.some((item) => item.mode !== "write")) {
				return undefined;
			}
			const choice = await tx.doc(ModelChoice, id);
			const entry = entryOf(built, choice.entry);
			const agent = agentOf(entry);
			const stored = await tx.doc(AgentDoc, id);
			if (
				stored.model?.provider !== agent.model.provider ||
				stored.model.modelId !== agent.model.modelId ||
				stored.thinkingLevel !== agent.thinkingLevel
			) {
				await configure(tx, id, agent);
			}
			const sent = choice.sent ?? (earlier ? built.roles.default.entry : undefined);
			if (choice.sent !== entry.entry) {
				choice.sent = entry.entry;
			}
			if (sent === undefined || sent === entry.entry) {
				return undefined;
			}
			choice.switched = true;
			const by = choice.entry === entry.entry ? choice.by : undefined;
			return { entry: entry.entry, ...(by === undefined ? {} : { by }) };
		},
		/**
		 * A new chat's entry, from its draft: `name`, picked by `person`, or none, which follows `default`. The
		 * conversation may have been opened for another draft, so a choice left there goes.
		 */
		async start(id: ConversationId, name: string | undefined, person: string): Promise<void> {
			if (name === undefined && (await harness.snapshot(ModelChoice, id, context)) === undefined) {
				return;
			}
			await harness.commit(async (tx) => {
				const choice = await tx.doc(ModelChoice, id);
				delete choice.sent;
				if (name === undefined) {
					delete choice.entry;
					delete choice.by;
				} else {
					choice.entry = name;
					choice.by = person;
				}
			}, context);
		},
		/** `person` picks entry `name` for conversation `id`, from its next message; UnknownEntry for another name. */
		async choose(id: ConversationId, name: string, person: string): Promise<void> {
			check(name);
			await harness.commit(async (tx) => {
				const choice = await tx.doc(ModelChoice, id);
				choice.entry = name;
				choice.by = person;
			}, context);
		},
		/** The composer's menu for conversation `id`, or for a new chat without one. */
		async picker(id?: ConversationId): Promise<ModelPicker> {
			const picked = id === undefined ? undefined : (await harness.snapshot(ModelChoice, id, context))?.entry;
			const options = [...built.entries.values()].map(({ entry, model, thinking }) => ({
				name: entry,
				model: model.name,
				thinking,
				...(entry === built.roles.default.entry ? { default: true as const } : {}),
			}));
			const missing = picked !== undefined && !built.entries.has(picked) ? { missing: picked } : {};
			return { options, current: entryOf(built, picked).entry, ...missing };
		},
	};
}
