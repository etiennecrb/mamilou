// How a fork of a conversation is made: in one commit that also sets up what the fork keeps of its parent (`forkIn`),
// found again by the request that made it.
//
// What Pi Durable copies is not all right for a fork: a conversation's documents as they are now (its files, the notes
// it saw, the calls held for approval), and its extensions as they were where the fork starts. The fork commit puts
// each right. The same commit lists a branch on the conversation it was made from (`app.fork`'s `branches`,
// `threads.ts`), which finds it again.
//
// A fork's workspace in the sandbox is a folder of its own, which starts empty. The fork commit lists the files its
// history handed over, and the stored copy of each is put back there before the fork's first command
// (`placing.ts`): what its transcript shows as a card, and none of the other working files.

import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, EntryId, EntryRecord, Extension, Harness, Tx } from "@earendil-works/pi-durable";
import { handOvers, inWorkspace } from "./artifacts.ts";
import { Allowed } from "./connectors.ts";
import { Files, type HandedOver, stillListed } from "./files.ts";
import { ForkError } from "./fork-model.ts";
import { MESSAGE, type MessageData } from "./message-model.ts";
import { ModelChoice } from "./model-choice.ts";
import { NotesSeen } from "./notes.ts";
import { entriesOf } from "./scan.ts";
import { Fork, type ForkState, Thread, Title, versionRoot } from "./threads.ts";
import { carrySpend } from "./usage-model.ts";

/** What making a fork works with: the open Harness, and how the fork gets its model and its extensions. */
export type ForkMakingDeps = {
	harness: Harness;
	context: Context;
	/**
	 * Inside the fork commit, set the fork's model to its entry of MODELS (`model-choice.ts`): Pi Durable gives it the
	 * agent its parent had where it starts, but the entry as it is now. A fork at an entry (`at`) gives the entry the
	 * last switch up to there names, if any.
	 */
	configureModel(tx: Tx, id: ConversationId, at?: { switched: string | undefined }): Promise<void>;
	/** Inside the fork commit, give the fork its parent's extensions as they are now, with a change (`connectors.ts`). */
	inherit(tx: Tx, from: ConversationId, to: ConversationId, change: ReadonlyMap<Extension, boolean>): Promise<void>;
	/** The scheduled run's extension, which a fork never has. */
	run: Extension;
};

/** A document's value as plain data, to write into another conversation's. */
function copied<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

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
	 * - its thread, but a branch is starred and archived by nobody, and is no scheduled run;
	 * - its connectors' switches, but of the calls held for approval only those still open where it starts (`open`),
	 *   whose cards it shows, and for a branch none of the tools allowed for the rest of the conversation: they were
	 *   allowed there;
	 * - of its files, the library's and those its history up to `at` names; and to put back in its workspace, which
	 *   starts empty, those that history handed over (`historyOf`), but the ones deleted since;
	 * - none of what it saw of the notes, which the next message reads again from the history (`notesSeen`);
	 * - its extensions as they are now, without a scheduled run's;
	 * - its entry of MODELS, and the model it gives;
	 * - what it cost (`usage-model.ts`), whose ceiling it is held to.
	 */
	async function forkIn(
		source: ConversationId,
		at: EntryId | undefined,
		fork: Required<Pick<ForkState, "kind" | "request">> & Pick<ForkState, "of">,
		open: ReadonlySet<string> = new Set(),
	): Promise<ConversationId> {
		// Read before the commit, through the fork-aware history: what a fork's own entries leave out is its parent's.
		const history = at === undefined ? undefined : await historyOf(source, at);
		const named = history?.text ?? "";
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
				delete thread.schedule;
				delete thread.quiet;
			}
			const allowed = await tx.doc(Allowed, id);
			const held = Object.entries(allowed.held ?? {}).filter(([call]) => open.has(call));
			if (held.length === 0) {
				delete allowed.held;
			} else {
				allowed.held = Object.fromEntries(held.map(([call, kept]) => [call, { ...kept }]));
			}
			delete allowed.calls;
			if (fork.kind === "branch") {
				delete allowed.tools;
			}
			const files = await tx.doc(Files, id);
			files.files = files.files
				.filter((file) => file.origin === "library" || named.includes(file.sha))
				.map((file) => ({ ...file }));
			// Set or deleted every time: the list copied with the source's files is the source's own, still to put back there.
			const restore = (history?.handedOver ?? []).filter((made) => stillListed(files.files, made));
			if (restore.length === 0) {
				delete files.restore;
			} else {
				files.restore = restore;
			}
			await tx.retireDoc(NotesSeen, id);
			await deps.inherit(tx, source, id, new Map([[deps.run, false]]));
			await deps.configureModel(tx, id, history);
			return id;
		}, context);
	}

	/**
	 * Inside the commit that creates conversation `id` as a version of `source`'s first message, what a fork would have
	 * copied: its thread, its title, its switches, its files, its entry of MODELS and its spend. It is a new
	 * conversation, whose first message goes out on that entry with no line before it, as if it had been picked for it.
	 */
	async function copyOf(tx: Tx, source: ConversationId, id: ConversationId): Promise<void> {
		Object.assign(await tx.doc(Thread, id), copied(await tx.doc(Thread, source)));
		Object.assign(await tx.doc(Title, id), copied(await tx.doc(Title, source)));
		Object.assign(await tx.doc(Allowed, id), copied(await tx.doc(Allowed, source)));
		Object.assign(await tx.doc(Files, id), copied(await tx.doc(Files, source)));
		await carrySpend(tx, source, id);
		const { sent: _, ...choice } = copied(await tx.doc(ModelChoice, source));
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
	): Promise<{ text: string; switched: string | undefined; handedOver: HandedOver[] }> {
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
		return { text: parts.join("\n"), switched, handedOver: [...last.values()] };
	}

	return { forkIn, madeAlready };
}
