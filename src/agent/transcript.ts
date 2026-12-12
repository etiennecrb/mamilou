// What a conversation's transcript says, read from its latest entries: when someone last wrote, the cards still open,
// and how a turn ended. Reads only, for the sidebar's marks, the notifications and the scheduled runs. Also the whole
// transcript the page draws, with what a compaction took out of the model's view.

import { type Context, BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { ToolCall } from "@earendil-works/pi-ai";
import {
	CompactionEntry,
	type Conversation,
	type ConversationId,
	type ConversationView,
	type Cursor,
	type EntryId,
	type EntryRecord,
	type Harness,
	type InboxState,
	ResetEntry,
	type Storage,
	type SubmissionId,
} from "@earendil-works/pi-durable";
import { isMessageEntry } from "./files.ts";
import { firstLineOf } from "./push.ts";
import { failedCalls, firstMessage } from "./steps.ts";
import { oneLine, visible } from "./text.ts";

/** How many of a conversation's latest entries are read for its latest message's time: notes and recaps have none. */
const RECENT_ENTRIES = 20;
/** How many entries one turn is read in at most: far more than a turn's steps. */
export const TURN_ENTRIES_MAX = 1_000;
/** How much of a run's reason is kept. */
const REASON_MAX = 80;
/** How many conversations' entries from before their latest compaction are kept in memory: those open on a page. */
const EARLIER_KEPT = 32;
/** How many entries one read of those takes. */
const EARLIER_PAGE = 500;

/**
 * The entries before each conversation's latest compaction, by conversation, with that compaction's entry. They never
 * change, so they are read once per compaction rather than at every snapshot; a conversation's ID is never given
 * again while the app runs. Latest used last, so the first is the one to drop.
 */
const earlier = new Map<ConversationId, { marker: EntryId; entries: Promise<EntryRecord[]> }>();

/**
 * A conversation's view as the page draws it, followed: its documents, which change with every commit, and its active
 * transcript, as `Conversation.context()` reads it: the latest compaction's or reset's entry, then the entries from
 * where it starts. Pi Durable's own view holds a window over the whole history instead, so its entries only say when
 * the transcript changed, and it is read again then.
 */
type ViewState = {
	/** The latest value; the last one after `dispose()`. */
	readonly value: ConversationView;
	/** Call `listener` after each change of `value`; returns how to stop. */
	subscribe(listener: () => void): () => void;
	/** Stops following the conversation. Idempotent. */
	dispose(): void;
};

/** The newest entry a view's window holds: another one means the transcript changed. */
const newestOf = (view: ConversationView): EntryId | undefined => view.entries.at(-1)?.id;

/** Follow `conversation`'s view (`ViewState`) until `dispose()`. */
export async function viewState(conversation: Conversation, context: Context): Promise<ViewState> {
	// The smallest window: only its newest entry is read.
	const watch = await conversation.watch(context, { min: 1 });
	const of = (view: ConversationView, entries: readonly EntryRecord[]): ConversationView => ({
		conversation: view.conversation,
		entries,
		docs: view.docs,
	});
	let newest = newestOf(watch.value);
	let value: ConversationView;
	try {
		value = of(watch.value, (await conversation.context(context)).entries);
	} catch (error) {
		void watch.stop();
		throw error;
	}
	const listeners = new Set<() => void>();
	watch.start(async (call) => {
		if (call.kind !== "value") {
			return;
		}
		let entries = value.entries;
		if (newestOf(call.value) !== newest) {
			newest = newestOf(call.value);
			entries = (await conversation.context(context)).entries;
		}
		value = of(call.value, entries);
		for (const listener of listeners) {
			listener();
		}
	});
	return {
		get value() {
			return value;
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		dispose() {
			void watch.stop();
		},
	};
}

/**
 * `view` with the entries its latest compaction took out of it, as the page showed them before: Pi Durable's view
 * starts at the compaction's entry, which holds the summary the model reads, then the entries it kept. The summary's
 * divider stays where it starts, and an earlier compaction's goes back before the first entry it kept. What the model
 * reads is the view's alone.
 */
export async function wholeView<View extends { readonly entries: readonly EntryRecord[] }>(
	conversation: Conversation,
	view: View,
): Promise<View> {
	const marker = view.entries[0];
	if (!CompactionEntry.is(marker) || marker.head === undefined) {
		return view;
	}
	let known = earlier.get(conversation.id);
	if (known?.marker !== marker.id) {
		known = { marker: marker.id, entries: entriesBefore(conversation, marker.id, marker.head) };
		known.entries.catch(() => {
			if (earlier.get(conversation.id) === known) {
				earlier.delete(conversation.id);
			}
		});
	}
	earlier.delete(conversation.id);
	earlier.set(conversation.id, known);
	for (const id of earlier.keys()) {
		if (earlier.size <= EARLIER_KEPT) {
			break;
		}
		earlier.delete(id);
	}
	return { ...view, entries: [...(await known.entries), ...view.entries] };
}

/**
 * The entries of `conversation` that the view of compaction `marker`, which kept the entries from `head` on, leaves
 * out, in the order the page showed them: those before `head`, from the latest reset, which started what the page
 * showed then; and the earlier compactions' entries, which may come after `head`, each before the first entry it kept.
 */
async function entriesBefore(conversation: Conversation, marker: EntryId, head: EntryId): Promise<EntryRecord[]> {
	const read: EntryRecord[] = [];
	// Entry IDs are numbers, so the last one before the marker is at most one less.
	const query = { order: "ascending", maxEntryId: (marker - 1) as EntryId } as const;
	let cursor: Cursor | undefined;
	do {
		const page = await conversation.entries(query, EARLIER_PAGE, cursor, context);
		read.push(...page.items.filter((entry) => entry.id < head || CompactionEntry.is(entry)));
		cursor = page.next;
	} while (cursor !== undefined);
	const reset = read.findLastIndex((entry) => ResetEntry.is(entry));
	const shown: EntryRecord[] = [];
	for (const entry of reset === -1 ? read : read.slice(reset)) {
		const kept = CompactionEntry.is(entry) ? shown.findIndex((candidate) => candidate.id === entry.head) : -1;
		shown.splice(kept === -1 ? shown.length : kept, 0, entry);
	}
	return shown;
}

/** When the model last read something of `conversation`: its latest message's time, none for a new one. */
export async function lastMessageAt(conversation: Conversation): Promise<number | undefined> {
	const recent = await conversation.entries({ order: "descending" }, RECENT_ENTRIES, undefined, context);
	for (const entry of recent.items) {
		const times = (entry.model ?? []).map((message) => message.timestamp);
		if (times.length > 0) {
			return Math.max(...times);
		}
	}
	return undefined;
}

/** Whether `conversation` already holds the message a request ID names: a card's decision posted again finds it. */
export async function sentBefore(harness: Harness, conversation: ConversationId, requestId: string): Promise<boolean> {
	return (await harness.commit((tx) => tx.submissionByRequest(conversation, requestId), context)) !== undefined;
}

/**
 * One decision per card at a time, by its call: a second tap while the first is being written answers as sent at
 * once, and the first one's message follows.
 */
export function oneDecisionAtATime() {
	const deciding = new Set<string>();
	return async <T>(call: string, decide: () => Promise<T>): Promise<T | "sent"> => {
		if (deciding.has(call)) {
			return "sent";
		}
		deciding.add(call);
		try {
			return await decide();
		} finally {
			deciding.delete(call);
		}
	};
}

/**
 * The request IDs a conversation's messages were sent with, which the page finds the message it shows as pending by:
 * by the entry each became, and by the submission of each still queued.
 */
export type RequestIds = {
	readonly entries: ReadonlyMap<EntryId, string>;
	readonly queued: ReadonlyMap<SubmissionId, string>;
};

/** The messages waiting in `view`'s inbox. */
export const inboxOf = (view: ConversationView): InboxState["items"] =>
	((view.docs["pi.inbox"] ?? { items: [] }) as InboxState).items;

/** How many submissions one read of a conversation's takes. */
const REQUESTS_PAGE = 100;

/**
 * The request IDs of conversation `id`'s latest messages, queued or placed, read from its newest REQUESTS_PAGE
 * submissions, writes placed included: Pi Durable keeps each input's request ID with its submission, never with its entry. The page needs them
 * only to find a message it showed as pending, always among the latest, so an older message, or one a fork inherited
 * from its parent, has none.
 */
export async function requestIdsOf(storage: Storage, id: ConversationId): Promise<RequestIds> {
	const entries = new Map<EntryId, string>();
	const queued = new Map<SubmissionId, string>();
	const page = await storage.scanSubmissions(
		{ conversationId: id, order: "descending" },
		REQUESTS_PAGE,
		undefined,
		context,
	);
	for (const { type, id: submission, entry, requestId } of page.items) {
		// A message a limit kept from the model is written, not sent (`caps.ts`), with the request ID it was sent with.
		if (requestId === undefined || (type !== "input" && (type !== "write" || entry === undefined))) {
			continue;
		}
		if (entry === undefined) {
			queued.set(submission, requestId);
		} else {
			entries.set(entry, requestId);
		}
	}
	return { entries, queued };
}

/** One entry of a conversation's transcript, as its pages give it. */
type TranscriptEntry = Awaited<ReturnType<Conversation["entries"]>>["items"][number];

/** Who wrote an entry, by their address, when it says: the person's messages and answers do. */
export function byOf(entry: { data?: unknown } | undefined): string | undefined {
	const by = (entry?.data as { by?: unknown } | undefined)?.by;
	return typeof by === "string" ? by : undefined;
}

/**
 * The first of `conversation`'s entries, read from its end, that `pick` turns into something, looked for at most
 * `limit` entries back.
 */
async function lookBack<T>(
	conversation: Conversation,
	limit: number,
	pick: (entry: TranscriptEntry) => T | undefined,
): Promise<T | undefined> {
	let cursor: Cursor | undefined;
	let read = 0;
	do {
		const page = await conversation.entries({ order: "descending" }, 100, cursor, context);
		for (const entry of page.items) {
			const found = pick(entry);
			if (found !== undefined) {
				return found;
			}
		}
		read += page.items.length;
		cursor = page.next;
	} while (cursor !== undefined && read < limit);
	return undefined;
}

/** The latest message of `conversation`, a person's or a card's answer, at most `limit` entries back. */
export function latestMessage(conversation: Conversation, limit: number): Promise<TranscriptEntry | undefined> {
	return lookBack(conversation, limit, (entry) => (isMessageEntry(entry) ? entry : undefined));
}

/** The model's call `call` in `conversation`, as the transcript keeps it, at most `limit` entries back. */
export function toolCallIn(conversation: Conversation, call: string, limit: number): Promise<ToolCall | undefined> {
	return lookBack(conversation, limit, (entry) =>
		firstMessage(entry, "assistant")?.content.find(
			(part): part is ToolCall => part.type === "toolCall" && part.id === call,
		),
	);
}

/** The result of call `call`, read back from the transcript's end over `limit` entries at most. */
export function toolResultIn(
	conversation: Conversation,
	call: string,
	limit: number,
): Promise<ReturnType<typeof firstMessage<"toolResult">> | undefined> {
	return lookBack(conversation, limit, (entry) => {
		const result = firstMessage(entry, "toolResult");
		return result?.toolCallId === call ? result : undefined;
	});
}

/**
 * Call `call` of `tool`, a card's (a question, a request to read the library), while it is open: its card was shown,
 * and the person has sent nothing since. The transcript is read from its end, so this stops at the person's last
 * message.
 */
export async function openCall(conversation: Conversation, call: string, tool: string): Promise<ToolCall | undefined> {
	let shown = false;
	let cursor: Cursor | undefined;
	do {
		const page = await conversation.entries({ order: "descending" }, 100, cursor, context);
		for (const entry of page.items) {
			if (isMessageEntry(entry)) {
				return undefined;
			}
			const result = firstMessage(entry, "toolResult");
			if (result?.toolCallId === call) {
				shown = !result.isError;
			}
			const asked = firstMessage(entry, "assistant")?.content.find(
				(part): part is ToolCall => part.type === "toolCall" && part.id === call,
			);
			if (asked !== undefined) {
				return shown && asked.name === tool ? asked : undefined;
			}
		}
		cursor = page.next;
	} while (cursor !== undefined);
	return undefined;
}

/**
 * The proposals of `tools` whose cards are open, latest first: changes to the calendar or schedules, shown since the
 * person's last message, each with what its result carries.
 */
export async function openProposals(
	conversation: Conversation,
	tools: ReadonlySet<string>,
): Promise<{ call: string; details: unknown }[]> {
	const shown = new Map<string, unknown>();
	const open: { call: string; details: unknown }[] = [];
	let cursor: Cursor | undefined;
	do {
		const page = await conversation.entries({ order: "descending" }, 100, cursor, context);
		for (const entry of page.items) {
			if (isMessageEntry(entry)) {
				return open;
			}
			const result = firstMessage(entry, "toolResult");
			if (result !== undefined && !result.isError) {
				shown.set(result.toolCallId, result.details);
			}
			for (const part of firstMessage(entry, "assistant")?.content ?? []) {
				if (part.type === "toolCall" && tools.has(part.name) && shown.has(part.id)) {
					open.push({ call: part.id, details: shown.get(part.id) });
				}
			}
		}
		cursor = page.next;
	} while (cursor !== undefined);
	return open;
}

/**
 * How a turn ended, from its message (`from`) to its answer (`to`): failed, when its answer is an error, or with the
 * first line of its last text.
 */
export async function turnEnd(
	conversation: Conversation,
	from: EntryId,
	to: EntryId,
): Promise<{ failed: boolean; error?: string; line?: string }> {
	const query = { order: "descending", minEntryId: from, maxEntryId: to } as const;
	const messages = (await conversation.entries(query, TURN_ENTRIES_MAX, undefined, context)).items.flatMap(
		(entry) => firstMessage(entry, "assistant") ?? [],
	);
	if (messages[0]?.stopReason === "error") {
		return { failed: true, ...(messages[0].errorMessage === undefined ? {} : { error: messages[0].errorMessage }) };
	}
	for (const message of messages) {
		const line = firstLineOf(message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"));
		if (line !== undefined) {
			return { failed: false, line };
		}
	}
	return { failed: false };
}

/**
 * The reason a turn gave with its call of `tool` that did not fail, `nothing_to_report` or `schedule_pause`;
 * `undefined` when it made none.
 */
export async function reasonOf(
	conversation: Conversation,
	from: EntryId,
	to: EntryId,
	tool: string,
): Promise<string | undefined> {
	const query = { order: "ascending", minEntryId: from, maxEntryId: to } as const;
	const entries = (await conversation.entries(query, TURN_ENTRIES_MAX, undefined, context)).items;
	const failed = failedCalls(entries);
	for (const entry of entries) {
		for (const part of firstMessage(entry, "assistant")?.content ?? []) {
			if (part.type === "toolCall" && part.name === tool && !failed.has(part.id)) {
				const reason = (part.arguments as { reason?: unknown }).reason;
				return typeof reason === "string" ? oneLine(visible(reason), REASON_MAX) : "";
			}
		}
	}
	return undefined;
}
