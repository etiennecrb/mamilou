// How a fork of a conversation is made: in one commit that also sets up what the fork keeps of its parent (`forkIn`),
// found again by the request that made it.
//
// What Pi Durable copies is not all right for a fork: a conversation's documents as they are now (its files, the notes
// it saw, the calls held for approval), and its extensions and its tools as they were where the fork starts. The fork
// commit puts each right. The same commit lists a branch on the conversation it was made from
// (`conversations.lineage`'s `branches`, `threads.ts`), which finds it again.
//
// A fork's workspace in the sandbox is a folder of its own, which starts empty. The fork commit lists the files its
// history handed over, and the stored copy of each is put back there before the fork's first command
// (`placing.ts`): what its transcript shows as a card, and none of the other working files.

import type { Context } from "@earendil-works/chord/context";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import {
	type ConversationId,
	type EntryId,
	type EntryRecord,
	type Harness,
	type JsonObject,
	ToolResultEntry,
	type Tx,
} from "@earendil-works/pi-durable";
import { entriesOf } from "../../shared/scan.ts";
import { plain } from "../../shared/stored.ts";
import { NotesSeen } from "../notes/notes.ts";
import { offerRunTools } from "../routines/routines.ts";
import { carrySpend } from "../usage/usage-model.ts";
import { handOvers, inWorkspace } from "./artifacts.ts";
import { Files, type HandedOver, stillListed } from "./files.ts";
import { ForkError } from "./fork-model.ts";
import { MESSAGE, type MessageData } from "./message-model.ts";
import { ModelChoice } from "./model-choice.ts";
import { firstMessage } from "./steps.ts";
import { Fork, type ForkState, Thread, Title, versionRoot } from "./threads.ts";

/** What making a fork works with: the open Harness, and how the fork gets its model and its extensions. */
export type ForkMakingDeps = {
	harness: Harness;
	context: Context;
	/** The Harness clock. */
	now: () => number;
	/**
	 * Inside the fork commit, set the fork's model to its entry of MODELS (`model-choice.ts`): Pi Durable gives it the
	 * agent its parent had where it starts, but the entry as it is now. A fork at an entry (`at`) gives the entry the
	 * last switch up to there names, if any.
	 */
	configureModel(tx: Tx, id: ConversationId, at?: { switched: string | undefined }): Promise<void>;
	/** Inside the fork commit, give the fork its parent's extensions as they are now (`connectors.ts`). */
	inherit(tx: Tx, from: ConversationId, to: ConversationId): Promise<void>;
	/** Inside the fork commit, forget the tools branch `id`'s source was allowed: it asks for them again. */
	branched: (tx: Tx, id: ConversationId) => Promise<void>;
	/** Inside the fork commit, give version `to` of `from` all it was given and allowed, its switches among them. */
	copied: (tx: Tx, from: ConversationId, to: ConversationId) => Promise<void>;
	/** What the calls that wait for an answer in conversation `id` show on their cards, by the call. */
	waitingCalls: (id: ConversationId) => Promise<ReadonlyMap<string, JsonObject>>;
};

/** What a fork's model reads of a call that waited for the person where the fork starts. */
const CUT = "This conversation was branched off before the person answered, so this did not run here.";

export function forkMaking(deps: ForkMakingDeps) {
	const { harness, context } = deps;

	/** Inside `tx`, the fork among `forks` that request `request` made, while its thread is visible: it is made once. */
	async function madeAlready(
		tx: Tx,
		forks: readonly ConversationId[] | undefined,
		request: string,
	): Promise<ConversationId | undefined> {
		for (const made of forks ?? []) {
			if ((await tx.doc(Fork, made)).request === request && (await tx.doc(Thread, made)).visibility === "visible") {
				return made;
			}
		}
		return undefined;
	}

	/**
	 * Fork conversation `source` at entry `at`, as `fork` says, in one commit, or find the live fork that request made
	 * already: a request sent twice makes one fork. Without `at`, a version of the first message, which has nothing
	 * before it to fork at, is a new conversation that takes what a fork would. What the fork keeps of its source:
	 *
	 * - its thread, but a branch is starred and archived by nobody, and is no routine's run;
	 * - its connectors' switches, and for a branch none of the tools allowed for the rest of the conversation: they were
	 *   allowed there;
	 * - the cards that wait where it starts, closed: their calls wait in the source, for the answers given there, and
	 *   the fork's end without one (`cutCalls`);
	 * - of its files, the library's and those its history up to `at` names; and to put back in its workspace, which
	 *   starts empty, those that history handed over (`historyOf`), but the ones deleted since;
	 * - none of what it saw of the notes, which the next message reads again from the history (`notesSeen`);
	 * - its extensions as they are now, and the tools a search loaded, without those of a routine's run;
	 * - its entry of MODELS, and the model it gives;
	 * - what it cost (`usage-model.ts`), whose ceiling it is held to.
	 */
	async function forkIn(
		source: ConversationId,
		at: EntryId | undefined,
		fork: Required<Pick<ForkState, "kind" | "request">> & Pick<ForkState, "of">,
	): Promise<ConversationId> {
		// Read before the commit, through the fork-aware history: what a fork's own entries leave out is its parent's.
		const history = at === undefined ? undefined : await historyOf(source, at);
		const named = history?.text ?? "";
		const cut = history === undefined ? [] : await cutCalls(source, history.entries);
		return harness.commit(async (tx) => {
			// The forks already made from where this one comes from: a version's thread, or a branch's source.
			const from = await tx.doc(Fork, versionRoot(fork, source));
			const made = await madeAlready(tx, fork.kind === "version" ? from.versions : from.branches, fork.request);
			if (made !== undefined) {
				return made;
			}
			const { id } =
				at === undefined
					? await tx.createConversation({ ownership: { kind: "ownerless" } })
					: await tx.forkConversation(source, at, { ownership: { kind: "ownerless" } });
			Object.assign(await tx.doc(Fork, id), fork);
			if (fork.kind === "version") {
				from.versions = [...(from.versions ?? []), id];
			} else {
				from.branches = [...(from.branches ?? []), id];
			}
			if (at === undefined) {
				await copyOf(tx, source, id);
			}
			if (fork.kind === "branch") {
				const thread = await tx.doc(Thread, id);
				thread.pinnedBy = [];
				thread.archivedBy = [];
				delete thread.routine;
				delete thread.quiet;
			}
			if (fork.kind === "branch") {
				await deps.branched(tx, id);
			}
			const files = await tx.doc(Files, id);
			files.files = files.files
				.filter((file) => file.origin === "library" || named.includes(file.sha))
				.map((file) => ({ ...file }));
			// Set or deleted every time: the list copied with the source's files is the source's own, still to put back
			// there.
			const restore = (history?.handedOver ?? []).filter((made) => stillListed(files.files, made));
			if (restore.length === 0) {
				delete files.restore;
			} else {
				files.restore = restore;
			}
			await tx.retireDoc(NotesSeen, id);
			await deps.inherit(tx, source, id);
			await offerRunTools(tx, id, false);
			await deps.configureModel(tx, id, history);
			for (const message of cut) {
				await tx.appendEntry(ToolResultEntry, id, { model: [message], data: { diagnostics: [] } });
			}
			return id;
		}, context);
	}

	/**
	 * What ends, in a fork that starts at the last of `entries`, the calls that had no result there: they wait in its
	 * source, conversation `source`. Each keeps what its card shows, answered by nobody.
	 */
	async function cutCalls(source: ConversationId, entries: readonly EntryRecord[]): Promise<ToolResultMessage[]> {
		const last = entries.findLastIndex((entry) => firstMessage(entry, "assistant") !== undefined);
		const answer = entries[last];
		const made = answer === undefined ? [] : (firstMessage(answer, "assistant")?.content ?? []);
		const ended = new Set(entries.slice(last + 1).map((entry) => firstMessage(entry, "toolResult")?.toolCallId));
		const cut = made.filter((part) => part.type === "toolCall").filter((call) => !ended.has(call.id));
		if (cut.length === 0) {
			return [];
		}
		const waiting = await deps.waitingCalls(source);
		return cut.map(({ id, name }) => ({
			role: "toolResult",
			toolCallId: id,
			toolName: name,
			content: [{ type: "text", text: CUT }],
			details: { ...waiting.get(id), asked: {} },
			isError: true,
			timestamp: deps.now(),
		}));
	}

	/**
	 * Inside the commit that creates conversation `id` as a version of `source`'s first message, what a fork would have
	 * copied: its thread, its title, its switches, its files, its entry of MODELS and its spend. It is a new
	 * conversation, whose first message goes out on that entry with no line before it, as if it had been picked for it.
	 */
	async function copyOf(tx: Tx, source: ConversationId, id: ConversationId): Promise<void> {
		Object.assign(await tx.doc(Thread, id), plain(await tx.doc(Thread, source)));
		Object.assign(await tx.doc(Title, id), plain(await tx.doc(Title, source)));
		await deps.copied(tx, source, id);
		Object.assign(await tx.doc(Files, id), plain(await tx.doc(Files, source)));
		await carrySpend(tx, source, id);
		const { sent: _, ...choice } = plain(await tx.doc(ModelChoice, source));
		if (choice.entry !== undefined) {
			Object.assign(await tx.doc(ModelChoice, id), choice);
		}
	}

	/**
	 * Conversation `source`'s history up to entry `at`, its parents' part included, as text to look for file hashes in,
	 * the entry of MODELS the last message there that switched went out on, and the files it handed over
	 * (`handedOver`): for each path in the workspace, the last one, at that path relative to a conversation's
	 * directory, and none whose path a later one made a folder of or put under a file. One handed over from outside
	 * the directory of the conversation it was made in is left out. Entries never change, so it is read outside the
	 * commit that forks.
	 */
	async function historyOf(
		source: ConversationId,
		at: EntryId,
	): Promise<{ entries: EntryRecord[]; text: string; switched: string | undefined; handedOver: HandedOver[] }> {
		const conversation = await harness.conversation(source, context);
		if (conversation === undefined) {
			throw new ForkError(`conversation ${source} is unknown`);
		}
		const entries: EntryRecord[] = [];
		const parts: string[] = [];
		let switched: string | undefined;
		for await (const entry of entriesOf(conversation, { order: "ascending", maxEntryId: at }, context)) {
			entries.push(entry);
			parts.push(JSON.stringify([entry.data ?? null, entry.model ?? null]));
			if (entry.kind === MESSAGE) {
				switched = (entry.data as MessageData).model?.entry ?? switched;
			}
		}
		const last = new Map<string, HandedOver>();
		for (const { file, path, conversationId } of handOvers(entries)) {
			const inside = inWorkspace(path, conversationId);
			if (inside === undefined) {
				continue;
			}
			// A file handed over where a folder was, or under what was a file, says the earlier ones were gone by then.
			for (const earlier of last.keys()) {
				if (earlier.startsWith(`${inside}/`) || inside.startsWith(`${earlier}/`)) {
					last.delete(earlier);
				}
			}
			last.set(inside, { sha: file.sha, name: file.name, path: inside });
		}
		return { entries, text: parts.join("\n"), switched, handedOver: [...last.values()] };
	}

	return { forkIn, madeAlready };
}
