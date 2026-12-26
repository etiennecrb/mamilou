// What is happening right now, under the transcript: the steps of the running turn and the answer being written, and
// the messages that wait.

import type { AssistantMessage, UserMessage } from "@earendil-works/pi-ai";
import type { ConversationId, ConversationView, EntryRecord, InboxState, LiveState } from "@earendil-works/pi-durable";
import type { Child } from "hono/jsx";
import { messages } from "../agent/messages.ts";
import { isBusy, waitingDetails } from "../agent/open-cards.ts";
import type { ToolLabels } from "../agent/tool-labels.ts";
import { MESSAGE, type MessageData, startsTurn } from "../extensions/conversations/message-model.ts";
import { callStates, retriedErrors, toolCalls } from "../extensions/conversations/steps.ts";
import { inboxOf, type RequestIds } from "../extensions/conversations/transcript.ts";
import type { LibraryData } from "../extensions/library/library.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { workLabel } from "./activity.tsx";
import { RefusalLine } from "./answer-toolbar.tsx";
import { ArrowUpIcon, Spinner } from "./icons.tsx";
import { libraryPaths } from "./library.tsx";
import { type Authors, authorName, OwnBubble } from "./message.tsx";
import { plainBubble, type SentDraw, sentBubble } from "./sent.tsx";
import { toolLabel } from "./tool-name.ts";
import {
	addToTurn,
	Divider,
	type Draw,
	drawItems,
	isStepItem,
	itemsOf,
	newTurn,
	pagesOf,
	toolResults,
	trailingSteps,
	turnUnder,
} from "./turn.tsx";

/** A message in the queue: the entry it will be placed as, and what the model reads of it. */
type QueuedMessage = Extract<InboxState["items"][number], { content: unknown }>;

/**
 * The bubble of a queued message, dimmed, with how it waits: its words and files as the transcript will draw them, but
 * not what the transcript says beside a message once it is placed, such as a change of model.
 */
function waitingBubble(
	{ entry, content }: QueuedMessage,
	conversation: ConversationId,
	requestId: string | undefined,
	sent: SentDraw,
): Child {
	if (entry?.kind !== MESSAGE) {
		return (entry && sentBubble(entry, sent)) ?? plainBubble(content as UserMessage["content"], sent);
	}
	const data = entry.data as MessageData;
	const author = authorName(sent.authors, data.by);
	return (
		<OwnBubble
			text={data.text}
			files={data.files}
			conversation={conversation}
			queued={sent.queued}
			author={author}
			requestId={author === undefined ? requestId : undefined}
			language={sent.language}
		/>
	);
}

/**
 * A message waiting in the inbox, dimmed. A follow-up waits for the answer to end; its "Send now", where it has one
 * (`movesUp`), has it read now instead, unless a limit keeps it from the model, which the line under it then says. The
 * id keeps the button the same node while the live part around it is morphed ten times a second, so a tap lands.
 */
function Queued({
	item,
	conversation,
	requestId,
	movesUp,
	sent,
}: {
	item: QueuedMessage;
	conversation: ConversationId;
	/** The request ID it was sent with. */
	requestId?: string;
	/** Whether it can be read before the answer ends. */
	movesUp: boolean;
	sent: SentDraw;
}) {
	const { language } = sent;
	const refusal = `queued-${item.id}-refusal`;
	return (
		<div id={`queued-${item.id}`} class="flex flex-col items-end gap-1">
			{waitingBubble(item, conversation, requestId, { ...sent, queued: item.mode })}
			{movesUp && item.mode === "followUp" && (
				<>
					<button
						class="btn"
						data-variant="outline"
						data-size="sm"
						type="button"
						hx-post={`/c/${conversation}/queue/${item.id}/steer`}
						hx-swap="none"
						data-tooltip={t(language, "sendNowHint")}
						data-side="bottom"
						data-align="end"
						data-refusal={refusal}
					>
						<ArrowUpIcon />
						<span>{t(language, "sendNow")}</span>
					</button>
					<RefusalLine id={refusal} />
				</>
			)}
		</div>
	);
}

/**
 * Which queued messages "Send now" does something for. The answer under way reads only those of the person it is for
 * (`joins` in `message-kinds.ts`): any other waits for its end, whoever presses. Once it rests on its cards, or is over,
 * each may go.
 */
function movable(view: ConversationView, authors: Authors | undefined): (item: QueuedMessage) => boolean {
	if (authors === undefined || !isBusy(view)) {
		return () => true;
	}
	const started = (view.docs["pi.live"] as LiveState | undefined)?.run?.first;
	const first = view.entries.find(({ id }) => id === started);
	return ({ entry }) => messages.joins(entry, first, authors.owner);
}

/** The messages that wait, in the order the model will read them. */
function Queue({ view, language, labels, requests, authors, library }: LiveProps) {
	const waiting = inboxOf(view).filter((item) => item.mode !== "write");
	if (waiting.length === 0) {
		return null;
	}
	const sent = { language, labels, authors, files: libraryPaths(library), asked: toolCalls(view.entries) };
	const conversation = view.conversation.id;
	const movesUp = movable(view, authors);
	return (
		<>
			{waiting.map((item) => (
				<Queued
					item={item}
					conversation={conversation}
					requestId={requests?.queued.get(item.id)}
					movesUp={movesUp(item)}
					sent={sent}
				/>
			))}
		</>
	);
}

/** What the pending line says: a retry, then a running tool, then thinking. */
function statusText(live: LiveState, language: Language, labels?: ToolLabels): string {
	const running = (live.tools ?? []).find((slot) => slot.status === "running");
	const tool = running === undefined ? undefined : toolLabel(language, running.name, labels);
	return workLabel(language, live.generation?.retry?.error, tool);
}

/**
 * A run with no block to say what it does, as a block's line would say it: before its first step, for one. Under an
 * answer being written, the spinner alone says the agent is still at it.
 */
function PendingLine({
	live,
	language,
	labels,
	writing,
}: {
	live: LiveState;
	language: Language;
	labels?: ToolLabels;
	writing: boolean;
}) {
	return (
		<div class="activity-pending">
			<Spinner />
			{!writing && <span class="activity-label label-shimmer">{statusText(live, language, labels)}</span>}
		</div>
	);
}

/** The last turn's entries: those after the person's last message, or their answer to a card, which goes `under`. */
function lastTurnEntries(entries: readonly EntryRecord[]): { under?: EntryRecord; entries: readonly EntryRecord[] } {
	const at = entries.findLastIndex(startsTurn);
	return at === -1 ? { entries } : { under: entries[at], entries: entries.slice(at + 1) };
}

type LiveProps = {
	view: ConversationView;
	language: Language;
	labels?: ToolLabels;
	/** The request IDs its queued messages were sent with (`requestIdsOf`). */
	requests?: RequestIds;
	/** Who wrote its messages, for the reader; without it, every message is theirs. */
	authors?: Authors;
	/** The family's library, whose files an answer to a request to read it names. */
	library?: LibraryData;
};

/**
 * What is happening right now: the running turn's trailing steps with the answer being written, queued messages.
 * Re-rendered often. The Stop button is not in here but in the composer (a button replaced 10 times a second is hard
 * to tap on a phone); `data-busy` tells the page whether to show it.
 */
export function Live(props: LiveProps) {
	const { view, language, labels } = props;
	const live = (view.docs["pi.live"] ?? {}) as LiveState;
	const busy = isBusy(view);
	const partial = live.generation?.message as AssistantMessage | undefined;
	const compacting = (live.compactions ?? []).length > 0;
	// The committed steps the transcript leaves to this part while the run goes on, then the response being written.
	const { under, entries } = busy ? lastTurnEntries(view.entries) : { under: undefined, entries: [] };
	const hidden = retriedErrors(entries);
	const calls = callStates(entries, waitingDetails(view));
	const ran = under === undefined || !calls.asked.size ? undefined : turnUnder(under, toolCalls(view.entries), calls);
	const turn = ran ?? newTurn();
	for (const entry of entries) {
		if (!hidden.has(entry)) {
			addToTurn(turn, entry, language, calls);
		}
	}
	const written = partial ? itemsOf(partial, language, calls, true) : [];
	const items = [...trailingSteps(turn.items), ...written];
	const output = new Map<string, string>();
	for (const slot of live.tools ?? []) {
		if (slot.status === "running" && slot.output) {
			output.set(slot.callId, slot.output);
		}
	}
	const retry = live.generation?.retry?.error;
	const draw: Draw = {
		language,
		labels,
		results: toolResults(entries, language),
		output,
		retry,
		conversation: view.conversation.id,
	};
	// Numbered as the transcript will number them once the answer is committed, so a mark keeps its number.
	if (turn.web.length > 0) {
		const writing = written.flatMap((item) => (item.kind === "text" ? [item.text] : []));
		draw.marks = pagesOf(turn, draw, writing).marks;
	}
	// A block the run is on says what is under way; the pending line says it otherwise, a retry included, or shows its
	// spinner alone under an answer being written.
	const last = items.at(-1);
	const onBlock = last !== undefined && isStepItem(last);
	const writing = written.at(-1)?.kind === "text";
	return (
		<div class="space-y-5" data-busy={busy ? "true" : "false"}>
			{/* Always there, hidden while empty: a container appearing in front of the queued messages makes the morph take
			    them out of the page and put them back, under a pointer that may be on their Send now. */}
			<div class="space-y-3 empty:hidden">{drawItems(items, draw, busy)}</div>
			<Queue {...props} />
			{compacting && <Divider label={t(language, "summarizing")} />}
			{busy && !onBlock && (
				<PendingLine live={live} language={language} labels={labels} writing={writing && retry === undefined} />
			)}
		</div>
	);
}
