// What is happening right now, under the transcript: the steps of the running turn and the answer being written, and
// the messages that wait.

import type { AssistantMessage, UserMessage } from "@earendil-works/pi-ai";
import type { ConversationId, ConversationView, EntryRecord, InboxState, LiveState } from "@earendil-works/pi-durable";
import type { Child } from "hono/jsx";
import { SCREEN_MESSAGE, type ScreenMessageData } from "../agent/apps-model.ts";
import { ANSWER, type AnswerData } from "../agent/ask.ts";
import { isMessageEntry, MESSAGE, type MessageData } from "../agent/message-model.ts";
import { callStates, retriedErrors } from "../agent/steps.ts";
import type { ToolLabels } from "../agent/tool-labels.ts";
import type { RequestIds } from "../agent/transcript.ts";
import { type Language, t } from "../i18n.ts";
import { RefusalLine } from "./answer-toolbar.tsx";
import { ScreenMessageBubble } from "./apps.tsx";
import { ArrowUpIcon, Spinner } from "./icons.tsx";
import { OwnBubble } from "./message.tsx";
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
	textOf,
	toolResults,
	trailingSteps,
} from "./turn.tsx";

/**
 * A message waiting in the inbox, dimmed. A follow-up waits for the answer to end; its "Send now" has the running
 * answer read it at its next step instead, unless a limit keeps it from the model, which the line under it then says.
 * The id keeps the button the same node while the live part around it is morphed ten times a second, so a tap lands.
 */
function Queued({
	item,
	conversation,
	requestId,
	language,
}: {
	item: InboxState["items"][number];
	conversation: ConversationId;
	/** The request ID it was sent with. */
	requestId?: string;
	language: Language;
}) {
	if (item.mode === "write") {
		return null;
	}
	let bubble: Child;
	if (item.entry?.kind === MESSAGE) {
		const data = item.entry.data as MessageData;
		bubble = (
			<OwnBubble
				text={data.text}
				files={data.files}
				conversation={conversation}
				queued={item.mode}
				requestId={requestId}
				language={language}
			/>
		);
	} else if (item.entry?.kind === ANSWER) {
		bubble = <OwnBubble answer={item.entry.data as AnswerData} queued={item.mode} language={language} />;
	} else if (item.entry?.kind === SCREEN_MESSAGE) {
		bubble = <ScreenMessageBubble data={item.entry.data as ScreenMessageData} language={language} />;
	} else {
		const text = textOf(item.content as UserMessage["content"], language);
		bubble = <OwnBubble text={text} queued={item.mode} language={language} />;
	}
	const refusal = `queued-${item.id}-refusal`;
	return (
		<div id={`queued-${item.id}`} class="flex flex-col items-end gap-1">
			{bubble}
			{item.mode === "followUp" && (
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

/** What the pending line says: a retry, then a running tool, then thinking. */
function statusText(live: LiveState, language: Language, labels?: ToolLabels): string {
	const retry = live.generation?.retry;
	if (retry) {
		return t(language, "retrying", { error: retry.error });
	}
	const running = (live.tools ?? []).find((slot) => slot.status === "running");
	if (running) {
		return t(language, "runningTool", { name: toolLabel(language, running.name, labels) });
	}
	return t(language, "thinkingNow");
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

/** The last turn's entries: those after the person's last message. */
function lastTurnEntries(entries: readonly EntryRecord[]): EntryRecord[] {
	const turn: EntryRecord[] = [];
	for (const entry of entries.toReversed()) {
		if (isMessageEntry(entry)) {
			break;
		}
		turn.unshift(entry);
	}
	return turn;
}

/**
 * What is happening right now: the running turn's trailing steps with the answer being written, queued messages.
 * Re-rendered often. The Stop button is not in here but in the composer (a button replaced 10 times a second is hard
 * to tap on a phone); `data-busy` tells the page whether to show it.
 */
export function Live({
	view,
	language,
	labels,
	requests,
}: {
	view: ConversationView;
	language: Language;
	labels?: ToolLabels;
	/** The request IDs its queued messages were sent with (`requestIdsOf`). */
	requests?: RequestIds;
}) {
	const live = (view.docs["pi.live"] ?? {}) as LiveState;
	const inbox = (view.docs["pi.inbox"] ?? { items: [] }) as InboxState;
	const busy = live.run !== undefined;
	const partial = live.generation?.message as AssistantMessage | undefined;
	const compacting = (live.compactions ?? []).length > 0;
	// The committed steps the transcript leaves to this part while the run goes on, then the response being written.
	const entries = busy ? lastTurnEntries(view.entries) : [];
	const turn = newTurn();
	const hidden = retriedErrors(entries);
	const calls = callStates(entries);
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
			{inbox.items.map((item) => (
				<Queued
					item={item}
					conversation={view.conversation.id}
					requestId={requests?.queued.get(item.id)}
					language={language}
				/>
			))}
			{compacting && <Divider label={t(language, "summarizing")} />}
			{busy && !onBlock && (
				<PendingLine live={live} language={language} labels={labels} writing={writing && retry === undefined} />
			)}
		</div>
	);
}
