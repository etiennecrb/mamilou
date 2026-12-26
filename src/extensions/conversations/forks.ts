// Forks of a conversation, which Pi Durable makes: a fork sees its parent's history up to one entry, then goes on its
// own. The app makes them for a branch, a thread of its own made from an answer, and for a version of a thread, made by
// editing one of the person's messages: the thread then has several versions, the sidebar shows one, and arrows beside
// the message go from one to another (`thread-versions.ts`). Here is what a person may fork, and from where;
// `fork-making.ts` makes the fork.

import { AgentDoc, type Conversation, type ConversationId, type EntryId, LiveDoc } from "@earendil-works/pi-durable";
import { t } from "../../i18n.ts";
import { entriesOf, entryOf, firstEntry } from "../../shared/scan.ts";
import { CALENDAR_ANSWER } from "../calendar/calendar-model.ts";
import { toolLabelKey } from "../connectors/connector-model.ts";
import { ANSWER, APPROVAL, GRANT } from "../questions/ask.ts";
import { offersRunTools, ROUTINE_DECISION } from "../routines/routines.ts";
import { Files, removedKey } from "./files.ts";
import { type ForkMakingDeps, forkMaking } from "./fork-making.ts";
import { ForkError, type ForkMarks } from "./fork-model.ts";
import { isMessageEntry, MESSAGE, type MessageData } from "./message-model.ts";
import { firstMessage } from "./steps.ts";
import { type ThreadVersionsDeps, threadVersions } from "./thread-versions.ts";
import { Fork, threadOwner } from "./threads.ts";

/**
 * The entries that decide on a card: an answer to a question, a library grant, a connector's approval, a calendar or
 * routine decision. Each is a message that closes the cards before it.
 */
const DECISIONS: ReadonlySet<string> = new Set([ANSWER, GRANT, APPROVAL, CALENDAR_ANSWER, ROUTINE_DECISION]);

/**
 * The app's tools that change something beyond their conversation: an answer that called one is not asked again,
 * which would do it twice. The app's other tools, and the built-in connectors', read, propose on a card, or write in
 * the conversation's own workspace, of which a version gets nothing the answers it replaces made; any other tool, an
 * added connector's, counts as a change, since nothing says it is not one.
 */
const CHANGING_TOOLS = new Set(["note_edit", "nothing_to_report", "schedule_pause"]);

/** What the forks are given: what makes them (`fork-making.ts`), and what their versions are read from. */
type ForkDeps = ForkMakingDeps & ThreadVersionsDeps;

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

/** The request of the version asking message `entry` of conversation `id` again: one, however often it is pressed. */
const retryRequest = (id: ConversationId, entry: EntryId) => `retry:${id}:${entry}`;

/** The forks of conversations: making them, and what the reader may fork. */
export function forkings(deps: ForkDeps) {
	const { harness, context } = deps;
	const { forkIn, madeAlready } = forkMaking(deps);
	const { threadRoot, versionsBeside } = threadVersions(deps);

	/** Whether an answer is being written in conversation `id`. */
	const answering = async (id: ConversationId) => (await harness.snapshot(LiveDoc, id, context))?.run !== undefined;

	/** Whether a routine's run has not ended yet in conversation `id`: it may wait for an answer of its person's. */
	async function inRun(id: ConversationId): Promise<boolean> {
		// Of a routine's conversation only: another tool search than the app's may load a run's tools anywhere.
		const { routine } = await deps.threadOf(id);
		return routine !== undefined && offersRunTools(await harness.snapshot(AgentDoc, id, context));
	}

	const busy = async (id: ConversationId) => (await answering(id)) || (await inRun(id));

	/**
	 * The entry a branch from answer `entry` of `conversation` starts after: the last one before the next message, so
	 * what was written about that answer (its recap) comes along, or that message when it is the decision on the
	 * answer's cards (`DECISIONS`): a card decided there is decided in the branch too, never acted on twice. The answer
	 * to the decision stays behind. Refused for an entry that is not an answer there.
	 */
	async function branchPoint(conversation: Conversation, entry: EntryId): Promise<EntryId> {
		if ((await entryOf(conversation, entry, context))?.kind !== "pi.assistant") {
			throw new ForkError(`entry ${entry} is not an answer of conversation ${conversation.id}`);
		}
		let at = entry;
		for await (const later of entriesOf(conversation, { order: "ascending", minEntryId: entry }, context)) {
			if (isMessageEntry(later)) {
				return DECISIONS.has(later.kind) ? later.id : at;
			}
			at = later.id;
		}
		return at;
	}

	/** The calls of `conversation` made since its last message up to entry `at`, whose cards are open there. */
	async function openAt(conversation: Conversation, at: EntryId): Promise<Set<string>> {
		const calls = new Set<string>();
		for await (const entry of entriesOf(conversation, { order: "descending", maxEntryId: at }, context)) {
			if (isMessageEntry(entry)) {
				break;
			}
			for (const part of firstMessage(entry, "assistant")?.content ?? []) {
				if (part.type === "toolCall") {
					calls.add(part.id);
				}
			}
		}
		return calls;
	}

	/**
	 * What the answers after message `entry` of `conversation` did, for the model to read beside the version of that
	 * message that replaces them: the labels of the steps that ran, in the app's words, never the calls' arguments or
	 * anything the model or a server wrote. A tool the app has no label for is named as one of a connector's.
	 */
	async function stepsAfter(conversation: Conversation, entry: EntryId): Promise<string[]> {
		const steps = new Set<string>();
		const after = { order: "ascending", minEntryId: (entry + 1) as EntryId } as const;
		for await (const later of entriesOf(conversation, after, context)) {
			const result = firstMessage(later, "toolResult");
			if (result === undefined || result.isError) {
				continue;
			}
			const key = toolLabelKey(result.toolName);
			steps.add(key === undefined ? "Using a connector's tool" : t("en", key));
		}
		return [...steps];
	}

	/**
	 * The last message of `conversation`, when `person` may ask it again: it is theirs, and nothing after it changed
	 * anything beyond the conversation (`CHANGING_TOOLS`). `undefined` otherwise, or when what comes last is not a
	 * message of theirs (a card's answer, a routine's prompt).
	 */
	async function retryable(conversation: Conversation, person: string): Promise<EntryId | undefined> {
		for await (const entry of entriesOf(conversation, { order: "descending" }, context)) {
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
		const found = await entryOf(conversation, entry, context);
		if (found?.kind !== MESSAGE) {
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
		const before = await firstEntry(conversation, { maxEntryId: (entry - 1) as EntryId }, context);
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
			const free = !(await inRun(id));
			const marks: ForkMarks = { branch: free && threadOwner(await deps.threadOf(id)) === person, edit: free };
			const conversation = free && !(await answering(id)) ? await harness.conversation(id, context) : undefined;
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
