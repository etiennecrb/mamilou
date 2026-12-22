// Forks of a conversation, which Pi Durable makes: a fork sees its parent's history up to one entry, then goes on its
// own. The app makes them for a branch, a thread of its own made from an answer, and for a version of a thread, made by
// editing one of the person's messages: the thread then has several versions, the sidebar shows one, and arrows beside
// the message go from one to another (`versionsBeside`). Each is made in one commit that also sets up what the fork
// keeps of its parent (`forkIn`), found again by the request that made it.
//
// What Pi Durable copies is not all right for a fork: a conversation's documents as they are now (its files, the notes
// it saw, the calls held for approval), and its extensions as they were where the fork starts. The fork commit puts
// each right. The same commit lists a branch on the conversation it was made from (`app.fork`'s `branches`,
// `threads.ts`), which finds it again.
//
// A fork's workspace in the sandbox is a folder of its own, which starts empty. The fork commit lists the files its
// history handed over, and the stored copy of each is put back there before the fork's first command
// (`workspace.ts`): what its transcript shows as a card, and none of the other working files.

import type { Context } from "@earendil-works/chord/context";
import {
	AgentDoc,
	type Conversation,
	type ConversationId,
	type ConversationRecord,
	type Cursor,
	type EntryId,
	type EntryRecord,
	type Extension,
	type Harness,
	LiveDoc,
	type Tx,
} from "@earendil-works/pi-durable";
import { t } from "../i18n.ts";
import { ANSWER, APPROVAL, GRANT } from "./ask.ts";
import { CALENDAR_ANSWER } from "./calendar.ts";
import { Allowed, toolLabelKey } from "./connectors.ts";
import { Files, type HandedOver, removedKey, stillListed } from "./files.ts";
import type { ForkMarks, VersionSlot } from "./fork-model.ts";
import { isMessageEntry, MESSAGE, type MessageData } from "./message-model.ts";
import { ModelChoice } from "./model-choice.ts";
import { NotesSeen } from "./notes.ts";
import { SCHEDULED_RUN_EXTENSION, SCHEDULING } from "./schedules.ts";
import { firstMessage } from "./steps.ts";
import { Fork, type ForkState, Thread, type ThreadState, Title, threadOwner, versionRoot } from "./threads.ts";
import { carrySpend } from "./usage.ts";
import { handOvers, inWorkspace } from "./workspace.ts";

/** A fork refused, with the reason to show: a run under way, or an entry that is not one to fork at. */
export class ForkError extends Error {}

/**
 * The entries that decide on a card: an answer to a question, a library grant, a connector's approval, a calendar or
 * schedule decision. Each is a message that closes the cards before it.
 */
const DECISIONS: ReadonlySet<string> = new Set([ANSWER, GRANT, APPROVAL, CALENDAR_ANSWER, SCHEDULING]);

/** How many entries one read of a history takes. */
const PAGE = 500;

/**
 * The app's tools that change something beyond their conversation: an answer that called one is not asked again,
 * which would do it twice. The app's other tools, and the built-in connectors', read, propose on a card, or write in
 * the conversation's own workspace, of which a version gets nothing the answers it replaces made; any other tool, an
 * added connector's, counts as a change, since nothing says it is not one.
 */
const CHANGING_TOOLS = new Set(["note_edit", "nothing_to_report", "schedule_pause"]);

/** What the forks are given: the open Harness, a conversation's thread, and how a fork gets its extensions. */
type ForkDeps = {
	harness: Harness;
	context: Context;
	/**
	 * Inside the fork commit, set the fork's model to its entry of MODELS (`model-choice.ts`): Pi Durable gives it the
	 * agent its parent had where it starts, but the entry as it is now. A fork at an entry (`at`) gives the entry the
	 * last switch up to there names, if any.
	 */
	configureModel(tx: Tx, id: ConversationId, at?: { switched: string | undefined }): Promise<void>;
	threadOf(id: ConversationId): Promise<ThreadState>;
	/** Every conversation record, outside a commit. */
	records(): Promise<ConversationRecord[]>;
	/** When someone last wrote in conversation `id`, its parents' part included, as the sidebar sorts by. */
	lastMessageOf(id: ConversationId): Promise<number | undefined>;
	/** Inside the fork commit, give the fork its parent's extensions as they are now, with a change (`connectors.ts`). */
	inherit(tx: Tx, from: ConversationId, to: ConversationId, change: ReadonlyMap<Extension, boolean>): Promise<void>;
	/** The scheduled run's extension, which a fork never has. */
	run: Extension;
};

/**
 * A version made of a thread, and the message to send in it: its text, its files, and what the answers it replaces did
 * (`stepsAfter`), for the model.
 */
export type MadeVersion = {
	id: ConversationId;
	text: string;
	files: { sha: string; name: string }[];
	steps: string[];
};

/** A document's value as plain data, to write into another conversation's. */
function copied<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

/** The request of the version asking message `entry` of conversation `id` again: one, however often it is pressed. */
const retryRequest = (id: ConversationId, entry: EntryId) => `retry:${id}:${entry}`;

/** The forks of conversations: making them, and what the reader may fork. */
export function forkings(deps: ForkDeps) {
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
	 * - what it cost (`usage.ts`), whose ceiling it is held to.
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
		let cursor: Cursor | undefined;
		do {
			const page = await conversation.entries({ order: "ascending", maxEntryId: at }, PAGE, cursor, context);
			for (const entry of page.items) {
				entries.push(entry);
				parts.push(JSON.stringify([entry.data ?? null, entry.model ?? null]));
				if (entry.kind === MESSAGE) {
					switched = (entry.data as MessageData).model?.entry ?? switched;
				}
			}
			cursor = page.next;
		} while (cursor !== undefined);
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

	/** Whether a run is under way in conversation `id`, or a scheduled run has not ended there yet. */
	async function busy(id: ConversationId): Promise<boolean> {
		if ((await harness.snapshot(LiveDoc, id, context))?.run !== undefined) {
			return true;
		}
		const stored = (await harness.snapshot(AgentDoc, id, context))?.extensions;
		return !Array.isArray(stored) && (stored?.add ?? []).includes(SCHEDULED_RUN_EXTENSION);
	}

	/**
	 * The entry a branch from answer `entry` of `conversation` starts after: the last one before the next message, so
	 * what was written about that answer (its recap) comes along, or that message when it is the decision on the
	 * answer's cards (`DECISIONS`): a card decided there is decided in the branch too, never acted on twice. The answer
	 * to the decision stays behind. Refused for an entry that is not an answer there.
	 */
	async function branchPoint(conversation: Conversation, entry: EntryId): Promise<EntryId> {
		const found = (await conversation.entries({ minEntryId: entry, maxEntryId: entry }, 1, undefined, context))
			.items[0];
		if (found?.id !== entry || found.kind !== "pi.assistant") {
			throw new ForkError(`entry ${entry} is not an answer of conversation ${conversation.id}`);
		}
		let at = entry;
		let cursor: Cursor | undefined;
		do {
			const page = await conversation.entries({ order: "ascending", minEntryId: entry }, PAGE, cursor, context);
			for (const later of page.items) {
				if (isMessageEntry(later)) {
					return DECISIONS.has(later.kind) ? later.id : at;
				}
				at = later.id;
			}
			cursor = page.next;
		} while (cursor !== undefined);
		return at;
	}

	/** The calls of `conversation` made since its last message up to entry `at`, whose cards are open there. */
	async function openAt(conversation: Conversation, at: EntryId): Promise<Set<string>> {
		const calls = new Set<string>();
		let cursor: Cursor | undefined;
		do {
			const page = await conversation.entries({ order: "descending", maxEntryId: at }, PAGE, cursor, context);
			for (const entry of page.items) {
				if (isMessageEntry(entry)) {
					return calls;
				}
				for (const part of firstMessage(entry, "assistant")?.content ?? []) {
					if (part.type === "toolCall") {
						calls.add(part.id);
					}
				}
			}
			cursor = page.next;
		} while (cursor !== undefined);
		return calls;
	}

	/**
	 * What the answers after message `entry` of `conversation` did, for the model to read beside the version of that
	 * message that replaces them: the labels of the steps that ran, in the app's words, never the calls' arguments or
	 * anything the model or a server wrote. A tool the app has no label for is named as one of a connector's.
	 */
	async function stepsAfter(conversation: Conversation, entry: EntryId): Promise<string[]> {
		const steps = new Set<string>();
		let cursor: Cursor | undefined;
		do {
			const page = await conversation.entries(
				{ order: "ascending", minEntryId: (entry + 1) as EntryId },
				PAGE,
				cursor,
				context,
			);
			for (const later of page.items) {
				const result = firstMessage(later, "toolResult");
				if (result === undefined || result.isError) {
					continue;
				}
				const key = toolLabelKey(result.toolName);
				steps.add(key === undefined ? "Using a connector's tool" : t("en", key));
			}
			cursor = page.next;
		} while (cursor !== undefined);
		return [...steps];
	}

	/** The conversation thread `id` started as: `id` itself, unless it is a version of another. */
	async function threadRoot(id: ConversationId): Promise<ConversationId> {
		return versionRoot(await harness.snapshot(Fork, id, context), id);
	}

	/**
	 * Where each message of conversation `id` that has other versions stands among them (`VersionSlot`), by its entry.
	 * The versions of a message are the thread's versions forked at the entry just before it (none, for its first
	 * message), and the message they replace. Each arrow goes to the version of the thread, among those that show that
	 * message, that someone last wrote in. A version with nothing of its own yet (the send after its fork failed) is
	 * none.
	 */
	async function versionsBeside(id: ConversationId): Promise<Record<number, VersionSlot>> {
		const root = await threadRoot(id);
		// A thread without versions, which its first conversation says, reads nothing more.
		const listed = new Set((await harness.snapshot(Fork, root, context))?.versions ?? []);
		if (listed.size === 0) {
			return {};
		}
		const records = await deps.records();
		const byId = new Map(records.map((record) => [record.id, record]));
		const versions: ConversationRecord[] = [];
		for (const record of records) {
			if (listed.has(record.id) && (await deps.threadOf(record.id)).visibility === "visible") {
				versions.push(record);
			}
		}
		const conversations = new Map<ConversationId, Conversation>();
		const conversationOf = async (of: ConversationId) => {
			const known = conversations.get(of) ?? (await harness.conversation(of, context));
			if (known === undefined) {
				throw new ForkError(`conversation ${of} is unknown`);
			}
			conversations.set(of, known);
			return known;
		};
		const forkedAt = (record: ConversationRecord) => record.parent?.at ?? 0;
		const own = async (record: ConversationRecord) =>
			(
				await (
					await conversationOf(record.id)
				).entries({ order: "ascending", minEntryId: (forkedAt(record) + 1) as EntryId }, 1, undefined, context)
			).items.length > 0;
		const at = new Map<number, ConversationRecord[]>();
		for (const version of versions) {
			if (await own(version)) {
				at.set(forkedAt(version), [...(at.get(forkedAt(version)) ?? []), version]);
			}
		}
		const slots: Record<number, VersionSlot> = {};
		if (at.size === 0) {
			return slots;
		}
		const rootRecord = byId.get(root);
		const members = [...(rootRecord === undefined ? [] : [rootRecord]), ...[...at.values()].flat()];
		const shows = async (member: ConversationRecord, entry: number) =>
			entry === 0 ||
			(
				await (
					await conversationOf(member.id)
				).entries({ minEntryId: entry as EntryId, maxEntryId: entry as EntryId }, 1, undefined, context)
			).items.length > 0;
		// The version of the message after entry `before` that `member` shows: the first conversation up its parents
		// forked there whose entries it still reads, when it is one of the thread's versions; the message they replace
		// otherwise, `undefined`.
		const versionAt = (member: ConversationRecord, before: number): ConversationId | undefined => {
			let cut = Number.POSITIVE_INFINITY;
			for (let record: ConversationRecord | undefined = member; record !== undefined && cut > before; ) {
				if (forkedAt(record) === before) {
					return at.get(before)?.some((version) => version.id === record?.id) ? record.id : undefined;
				}
				cut = Math.min(cut, forkedAt(record));
				record = record.parent === undefined ? undefined : byId.get(record.parent.conversationId);
			}
			return undefined;
		};
		const conversation = await conversationOf(id);
		const self = byId.get(id);
		for (const [before, forks] of at) {
			if (self === undefined || !(await shows(self, before))) {
				continue;
			}
			const next = (
				await conversation.entries({ order: "ascending", minEntryId: (before + 1) as EntryId }, 1, undefined, context)
			).items[0];
			if (next === undefined || !isMessageEntry(next)) {
				continue;
			}
			// For each version of the message, the member that shows it that someone last wrote in.
			const latest = new Map<ConversationId | undefined, { id: ConversationId; last: number }>();
			for (const member of members) {
				if (!(await shows(member, before))) {
					continue;
				}
				const version = versionAt(member, before);
				const last = (await deps.lastMessageOf(member.id)) ?? 0;
				const known = latest.get(version);
				if (known === undefined || last > known.last || (last === known.last && member.id < known.id)) {
					latest.set(version, { id: member.id, last });
				}
			}
			const order = [undefined, ...forks.map((fork) => fork.id).sort((a, b) => a - b)].filter((version) =>
				latest.has(version),
			);
			const index = order.indexOf(versionAt(self, before));
			if (order.length < 2 || index < 0) {
				continue;
			}
			const target = (version: ConversationId | undefined) => latest.get(version)?.id;
			const slot: VersionSlot = { index: index + 1, count: order.length };
			const previous = index > 0 ? target(order[index - 1]) : undefined;
			const following = index < order.length - 1 ? target(order[index + 1]) : undefined;
			if (previous !== undefined) {
				slot.previous = previous;
			}
			if (following !== undefined) {
				slot.next = following;
			}
			slots[next.id] = slot;
		}
		return slots;
	}

	/**
	 * The last message of `conversation`, when `person` may ask it again: it is theirs, and nothing after it changed
	 * anything beyond the conversation (`CHANGING_TOOLS`). `undefined` otherwise, or when what comes last is not a message
	 * of theirs (a card's answer, a scheduled run's prompt).
	 */
	async function retryable(conversation: Conversation, person: string): Promise<EntryId | undefined> {
		let cursor: Cursor | undefined;
		do {
			const page = await conversation.entries({ order: "descending" }, PAGE, cursor, context);
			for (const entry of page.items) {
				const result = firstMessage(entry, "toolResult");
				if (
					result !== undefined &&
					(toolLabelKey(result.toolName) === undefined || CHANGING_TOOLS.has(result.toolName))
				) {
					return undefined;
				}
				if (isMessageEntry(entry)) {
					const by =
						entry.kind === MESSAGE
							? ((entry.data as MessageData).by ?? threadOwner(await deps.threadOf(conversation.id)))
							: undefined;
					return by === person ? entry.id : undefined;
				}
			}
			cursor = page.next;
		} while (cursor !== undefined);
		return undefined;
	}

	/**
	 * What a version of `person`'s message `entry` of `conversation` would say, `text` or what it said, and its files but
	 * those deleted since. Refused while a run is under way, for an entry that is not their message there, and when it
	 * would say nothing.
	 */
	async function versionOf(conversation: Conversation, entry: EntryId, person: string, text?: string) {
		if (await busy(conversation.id)) {
			throw new ForkError(`conversation ${conversation.id} is busy`);
		}
		const found = (await conversation.entries({ minEntryId: entry, maxEntryId: entry }, 1, undefined, context))
			.items[0];
		if (found?.id !== entry || found.kind !== MESSAGE) {
			throw new ForkError(`entry ${entry} is not a message of conversation ${conversation.id}`);
		}
		const data = found.data as MessageData;
		if ((data.by ?? threadOwner(await deps.threadOf(conversation.id))) !== person) {
			throw new ForkError(`message ${entry} is not ${person}'s`);
		}
		const removed = new Set(((await harness.snapshot(Files, conversation.id, context))?.removed ?? []).map(removedKey));
		const files = data.files.filter((file) => !removed.has(removedKey(file)));
		const said = text ?? data.text;
		if (said.trim() === "" && files.length === 0) {
			throw new ForkError(`message ${entry} would say nothing`);
		}
		return { said, files };
	}

	/** Refuses asking `person`'s message `entry` of `conversation` again unless `retryable` offers it. */
	async function askable(conversation: Conversation, entry: EntryId, person: string): Promise<void> {
		if ((await retryable(conversation, person)) !== entry) {
			throw new ForkError(`message ${entry} of conversation ${conversation.id} cannot be asked again`);
		}
	}

	/**
	 * A version of thread `conversation` from `person`'s message `entry`, with what it carries (`edit`, below): the one
	 * fork `request` names, an edit's, saying `text`, or an ask again's, saying what the message said.
	 */
	async function versionFrom(
		conversation: Conversation,
		entry: EntryId,
		person: string,
		request: string,
		text?: string,
	): Promise<MadeVersion> {
		const { said, files } = await versionOf(conversation, entry, person, text);
		const before = (
			await conversation.entries({ order: "descending", maxEntryId: (entry - 1) as EntryId }, 1, undefined, context)
		).items[0];
		const id = await forkIn(conversation.id, before?.id, {
			kind: "version",
			of: await threadRoot(conversation.id),
			request,
		});
		return {
			id,
			text: said,
			files: files.map((file) => ({ sha: file.sha, name: file.name })),
			steps: await stepsAfter(conversation, entry),
		};
	}

	return {
		forkIn,
		/**
		 * A version of thread `conversation` in which `person`'s message `entry` says something else: forked just before
		 * it, or, for its first message, a new conversation. Its files go with it, but those deleted since. Refused for
		 * an entry that is not their message there, while a run is under way, and when it would say nothing: no `text`,
		 * and none of its files left. Sent twice with `requestId`, it is one version. With what the answers it replaces
		 * did (`stepsAfter`), for the new message to tell the model.
		 */
		edit: (conversation: Conversation, entry: EntryId, person: string, requestId: string, text: string) =>
			versionFrom(conversation, entry, person, `edit:${conversation.id}:${requestId}`, text),
		/**
		 * A version of thread `conversation` in which `person`'s last message `entry` is asked again, as it was: refused
		 * once it is not their last message, or when what answered it changed something beyond the conversation
		 * (`retryable`). Asked twice from one version, it is one version.
		 */
		async retry(conversation: Conversation, entry: EntryId, person: string) {
			await askable(conversation, entry, person);
			return versionFrom(conversation, entry, person, retryRequest(conversation.id, entry));
		},
		/**
		 * What `retry` would do, doing nothing: refuse as it refuses, or find the version it would open again, which
		 * asking twice made (`madeAlready`); `undefined` when it would make one.
		 */
		async retrying(conversation: Conversation, entry: EntryId, person: string): Promise<ConversationId | undefined> {
			await askable(conversation, entry, person);
			await versionOf(conversation, entry, person);
			const of = await threadRoot(conversation.id);
			const request = retryRequest(conversation.id, entry);
			return harness.commit(async (tx) => madeAlready(tx, (await tx.doc(Fork, of)).versions, request), context);
		},
		/**
		 * A branch of `conversation` from its answer `entry`: a thread of its own, its owner's like its source, which
		 * reads the source's history up to that answer. Refused while a run is under way. Clicked twice, it is one branch.
		 */
		async branch(conversation: Conversation, entry: EntryId): Promise<ConversationId> {
			if (await busy(conversation.id)) {
				throw new ForkError(`conversation ${conversation.id} is busy`);
			}
			const at = await branchPoint(conversation, entry);
			return forkIn(
				conversation.id,
				at,
				{ kind: "branch", request: `branch:${conversation.id}:${entry}` },
				await openAt(conversation, at),
			);
		},
		/** What `person` may fork in conversation `id`, which they read, and the versions beside its messages. */
		async marks(id: ConversationId, person: string): Promise<ForkMarks> {
			const free = !(await busy(id));
			const marks: ForkMarks = { branch: free && threadOwner(await deps.threadOf(id)) === person, edit: free };
			const conversation = free ? await harness.conversation(id, context) : undefined;
			const retry = conversation === undefined ? undefined : await retryable(conversation, person);
			if (retry !== undefined) {
				marks.retry = retry;
			}
			const versions = await versionsBeside(id);
			if (Object.keys(versions).length > 0) {
				marks.versions = versions;
			}
			return marks;
		},
	};
}

export type Forks = ReturnType<typeof forkings>;
