// What a conversation's transcript says, read from its latest entries: when someone last wrote, the cards still open,
// and how a turn ended. Reads only, for the sidebar's marks, the notifications and the routines' runs. Also the whole
// transcript the page draws, with what a compaction took out of the model's view.

import { type Context, BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { ToolCall } from "@earendil-works/pi-ai";
import {
	CompactionEntry,
	type Conversation,
	type ConversationId,
	type ConversationView,
	type EntryId,
	type EntryRecord,
	type Harness,
	type InboxState,
	ResetEntry,
	type Storage,
	type SubmissionId,
} from "@earendil-works/pi-durable";
import { entriesOf } from "../../shared/scan.ts";
import { oneLine, visible } from "../../shared/text.ts";
import { firstLineOf } from "../notifications/push.ts";
import { isMessageEntry } from "./message-model.ts";
import { failedCalls, firstMessage } from "./steps.ts";

/** How much of a run's reason is kept. */
const REASON_MAX = 80;
/** How many conversations' entries from before their latest compaction are kept in memory: those open on a page. */
const EARLIER_KEPT = 32;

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
	const before = { order: "ascending", maxEntryId: (marker - 1) as EntryId } as const;
	for await (const entry of entriesOf(conversation, before, context)) {
		if (entry.id < head || CompactionEntry.is(entry)) {
			read.push(entry);
		}
	}
	const reset = read.findLastIndex((entry) => ResetEntry.is(entry));
	const shown: EntryRecord[] = [];
	for (const entry of reset === -1 ? read : read.slice(reset)) {
		const kept = CompactionEntry.is(entry) ? shown.findIndex((candidate) => candidate.id === entry.head) : -1;
		shown.splice(kept === -1 ? shown.length : kept, 0, entry);
	}
	return shown;
}

/**
 * When the model last read something of `conversation`: its latest message's time, none for a new one. Notices, recaps
 * and the messages a limit kept from the model have none, however many there are.
 */
export function lastMessageAt(conversation: Conversation): Promise<number | undefined> {
	return lookBack(conversation, (entry) => {
		const times = (entry.model ?? []).map((message) => message.timestamp);
		return times.length === 0 ? undefined : Math.max(...times);
	});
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
 * submissions, writes placed included: Pi Durable keeps each input's request ID with its submission, never with its
 * entry. The page needs them only to find a message it showed as pending, always among the latest, so an older message,
 * or one a fork inherited from its parent, has none.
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

/** Who wrote an entry, by their address, when it says: the person's messages and answers do. */
export function byOf(entry: { data?: unknown } | undefined): string | undefined {
	const by = (entry?.data as { by?: unknown } | undefined)?.by;
	return typeof by === "string" ? by : undefined;
}

/** What `pick` first makes of `conversation`'s entries, read from its end, at most `most` entries back. */
async function lookBack<T>(
	conversation: Conversation,
	pick: (entry: EntryRecord) => T | undefined,
	most?: number,
): Promise<T | undefined> {
	for await (const entry of entriesOf(conversation, { order: "descending" }, context, most)) {
		const found = pick(entry);
		if (found !== undefined) {
			return found;
		}
	}
	return undefined;
}

/** The model's call `call`, when entry `entry` is the answer that made it. */
function callIn(entry: EntryRecord, call: string): ToolCall | undefined {
	return firstMessage(entry, "assistant")?.content.find(
		(part): part is ToolCall => part.type === "toolCall" && part.id === call,
	);
}

/** The model's call `call` in `conversation`, as the transcript keeps it, at most `most` entries back. */
export function toolCallIn(conversation: Conversation, call: string, most: number): Promise<ToolCall | undefined> {
	return lookBack(conversation, (entry) => callIn(entry, call), most);
}

/** The result of call `call`, read back from the transcript's end over `most` entries at most. */
export function toolResultIn(
	conversation: Conversation,
	call: string,
	most: number,
): Promise<ReturnType<typeof firstMessage<"toolResult">> | undefined> {
	return lookBack(
		conversation,
		(entry) => {
			const result = firstMessage(entry, "toolResult");
			return result?.toolCallId === call ? result : undefined;
		},
		most,
	);
}

/**
 * A card's call while it is open: what the model asked of its tool, and what the result that shows the card carries.
 */
type OpenCall = Pick<ToolCall, "arguments"> & { details: unknown };

/**
 * Call `call` of `tool`, a card's (a question, a request to read the library), while it is open: its card was shown,
 * and the person has sent nothing since. The transcript is read from its end, so this stops at the person's last
 * message.
 */
export async function openCall(conversation: Conversation, call: string, tool: string): Promise<OpenCall | undefined> {
	let shown: { details: unknown } | undefined;
	for await (const entry of entriesOf(conversation, { order: "descending" }, context)) {
		if (isMessageEntry(entry)) {
			return undefined;
		}
		const result = firstMessage(entry, "toolResult");
		if (result?.toolCallId === call && !result.isError) {
			shown = { details: result.details };
		}
		const asked = callIn(entry, call);
		if (asked !== undefined) {
			return shown !== undefined && asked.name === tool ? { arguments: asked.arguments, ...shown } : undefined;
		}
	}
	return undefined;
}

/**
 * The proposals of `tools` whose cards are open, latest first: changes to the calendar or routines, shown since the
 * person's last message, each with what its result carries.
 */
export async function openProposals(
	conversation: Conversation,
	tools: ReadonlySet<string>,
): Promise<{ call: string; details: unknown }[]> {
	const shown = new Map<string, unknown>();
	const open: { call: string; details: unknown }[] = [];
	for await (const entry of entriesOf(conversation, { order: "descending" }, context)) {
		if (isMessageEntry(entry)) {
			break;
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
	return open;
}

/** The entries of one turn of `conversation`, from its message (`from`) to its answer (`to`), oldest first. */
export async function turnEntries(conversation: Conversation, from: EntryId, to: EntryId): Promise<EntryRecord[]> {
	const entries: EntryRecord[] = [];
	const turn = { order: "ascending", minEntryId: from, maxEntryId: to } as const;
	for await (const entry of entriesOf(conversation, turn, context)) {
		entries.push(entry);
	}
	return entries;
}

/**
 * How a turn ended: failed, when its answer is an error, or with the first line of its last text; and who wrote the
 * messages moved up into it (`joined`), which have the same answer.
 */
type TurnEnd = { failed: boolean; error?: string; line?: string; joined: string[] };

/** How the turn from message `from` to answer `to` ended. */
export async function turnEnd(conversation: Conversation, from: EntryId, to: EntryId): Promise<TurnEnd> {
	const entries = await turnEntries(conversation, from, to);
	const joined = entries.flatMap((entry) => (entry.id !== from && isMessageEntry(entry) ? (byOf(entry) ?? []) : []));
	const messages = entries.flatMap((entry) => firstMessage(entry, "assistant") ?? []);
	const last = messages.at(-1);
	if (last?.stopReason === "error") {
		return { failed: true, ...(last.errorMessage === undefined ? {} : { error: last.errorMessage }), joined };
	}
	for (const message of messages.reverse()) {
		const line = firstLineOf(message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"));
		if (line !== undefined) {
			return { failed: false, line, joined };
		}
	}
	return { failed: false, joined };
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
	const entries = await turnEntries(conversation, from, to);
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
