// The committed transcript: the person's messages, the dividers and the assistant's turns, in order.

import type { UserMessage } from "@earendil-works/pi-ai";
import type { ConversationView, EntryRecord, LiveState } from "@earendil-works/pi-durable";
import type { Child } from "hono/jsx";
import { SCREEN_MESSAGE, type ScreenMessageData } from "../agent/apps-model.ts";
import { ANSWER, type AnswerData, APPROVAL, type ApprovalData, GRANT, type GrantData } from "../agent/ask.ts";
import { CALENDAR_ANSWER, type CalendarAnswerData } from "../agent/calendar.ts";
import type { PageView } from "../agent/fork-model.ts";
import type { LibraryData } from "../agent/library.ts";
import { MESSAGE, type MessageData } from "../agent/message-model.ts";
import type { ModelPicker } from "../agent/model-choice.ts";
import type { NotesData, NoteVersions } from "../agent/note-model.ts";
import { nameOf } from "../agent/people.ts";
import { RECAP, type RecapData } from "../agent/recap.ts";
import { SCHEDULED, SCHEDULING, type ScheduledData, type SchedulingData } from "../agent/schedules.ts";
import { callStates, firstMessage, retriedErrors } from "../agent/steps.ts";
import type { ToolLabels } from "../agent/tool-labels.ts";
import type { RequestIds } from "../agent/transcript.ts";
import { type Language, t } from "../i18n.ts";
import { AnswerToolbar, FailedRetry } from "./answer-toolbar.tsx";
import { approvalLine } from "./approval.tsx";
import { ScreenMessageBubble } from "./apps.tsx";
import { calendarLine } from "./calendar.tsx";
import {
	answersByCall,
	calendarsByCall,
	grantsByCall,
	openQuestions,
	requestsAfterWeb,
	schedulingsByCall,
} from "./cards.tsx";
import { grantLine, libraryPaths } from "./library.tsx";
import { type Authors, authorName, modelSwitchLabel, OwnBubble } from "./message.tsx";
import { NoteReceipts } from "./receipts.tsx";
import { ScheduledBubble, schedulingLine } from "./scheduled.tsx";
import { AnswerSources } from "./sources.tsx";
import {
	addToTurn,
	Divider,
	type Draw,
	drawItems,
	newTurn,
	pagesOf,
	type Turn,
	textOf,
	toolCalls,
	toolResults,
	trailingSteps,
} from "./turn.tsx";

/** The recaps in the transcript, by the id of the group each names. */
function recapsOf(entries: readonly EntryRecord[]): Map<string, string> {
	const recaps = new Map<string, string>();
	for (const entry of entries) {
		if (entry.kind === RECAP) {
			const data = entry.data as RecapData;
			recaps.set(data.group, data.text);
		}
	}
	return recaps;
}

/**
 * The committed transcript. Re-rendered when an entry is added, and when a run starts or ends: while a turn runs, its
 * trailing steps are drawn by the live part instead, with the step under way, so they show as one group rather than
 * split between here and there; they come back here when the run ends.
 */
export function Entries({
	view,
	language,
	labels,
	timeZone,
	mapsKey,
	library,
	removed,
	authors,
	notes,
	versions,
	requests,
	now,
	model,
}: {
	view: PageView;
	language: Language;
	labels?: ToolLabels;
	/** The zone answers are dated in; the process's own when absent. */
	timeZone?: string;
	/** The browser key the maps are drawn with; without it a turn shows none. */
	mapsKey?: string;
	/** The family's library, whose files the requests to read it name. */
	library?: LibraryData;
	/** The files the person deleted, by `removedKey`. */
	removed?: readonly string[];
	/** Who wrote its messages, for the reader; without it, every message is theirs. */
	authors?: Authors;
	/** The notes the reader sees, which the excerpts the assistant showed are drawn from. */
	notes?: NotesData;
	/** The versions of the notes the answers changed, for their chips' undo. */
	versions?: NoteVersions;
	/** The request IDs its messages were sent with (`requestIdsOf`). */
	requests?: RequestIds;
	/** The time now, which a proposed schedule's next runs count from; the clock's when absent. */
	now?: number;
	/** The entries of MODELS, and the one the conversation answers with, which a new schedule's card offers. */
	model?: ModelPicker;
}) {
	const busy = isBusy(view);
	const conversation = view.conversation.id;
	const calls = callStates(view.entries);
	const asked = toolCalls(view.entries);
	const open = openQuestions(view.entries, calls);
	const files = libraryPaths(library);
	const afterWeb = requestsAfterWeb(view.entries, calls);
	const draw: Draw = {
		language,
		removed: new Set(removed),
		labels,
		results: toolResults(view.entries, language),
		recaps: recapsOf(view.entries),
		questions: {
			post: `/c/${conversation}/answers`,
			open,
			answers: answersByCall(view.entries),
		},
		approvals: { post: `/c/${conversation}/approvals`, open },
		grants: {
			post: `/c/${conversation}/grants`,
			open,
			answers: grantsByCall(view.entries),
			files,
			web: afterWeb,
		},
		calendar: {
			post: `/c/${conversation}/calendar`,
			open,
			answers: calendarsByCall(view.entries),
			web: afterWeb,
		},
		schedules: {
			post: `/c/${conversation}/schedule`,
			open,
			answers: schedulingsByCall(view.entries),
			web: afterWeb,
			timeZone: timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
			now: now ?? Date.now(),
			...(model === undefined ? {} : { models: model }),
		},
		conversation,
		mapsKey,
		notes,
		versions,
	};
	const hidden = retriedErrors(view.entries);
	// The transcript as messages, dividers and turns, in order.
	const blocks: ({ kind: "node"; node: Child } | { kind: "turn"; turn: Turn })[] = [];
	let turn: Turn | undefined;
	// When the person's last message was taken up: the work it asked for is timed from there, past any divider.
	let messageAt: number | undefined;
	// A summary's divider waits for the entries after it: a compaction can cut a turn, which then stays one turn, drawn
	// after the divider, as it was drawn before the compaction.
	let cut: { at: number; turn: Turn | undefined; items: number } | undefined;
	const summarized = (inTurn: boolean) => {
		if (cut === undefined) {
			return;
		}
		const at = inTurn ? blocks.findIndex((block) => block.kind === "turn" && block.turn === cut?.turn) : cut.at;
		blocks.splice(at, 0, { kind: "node", node: <Divider label={t(language, "summarized")} /> });
		cut = undefined;
	};
	for (const entry of view.entries) {
		if (hidden.has(entry)) {
			continue;
		}
		if (entry.kind === "pi.compaction") {
			summarized(false);
			cut = { at: blocks.length, turn, items: turn?.items.length ?? 0 };
			continue;
		}
		switch (entry.kind) {
			case "pi.user": {
				turn = undefined;
				const message = firstMessage(entry, "user") as UserMessage | undefined;
				messageAt = message?.timestamp;
				if (message) {
					blocks.push({
						kind: "node",
						node: (
							<OwnBubble
								text={textOf(message.content, language)}
								author={authorName(authors, undefined)}
								language={language}
							/>
						),
					});
				}
				break;
			}
			case MESSAGE: {
				turn = undefined;
				messageAt = firstMessage(entry, "user")?.timestamp;
				const data = entry.data as MessageData;
				const author = authorName(authors, data.by);
				// A message that went out on another entry of MODELS than the one before it says so above it.
				if (data.model !== undefined) {
					blocks.push({ kind: "node", node: <Divider label={modelSwitchLabel(data.model, authors, language)} /> });
				}
				blocks.push({
					kind: "node",
					node: (
						<OwnBubble
							text={data.text}
							files={data.files}
							removed={draw.removed}
							conversation={conversation}
							author={author}
							requestId={author === undefined ? requests?.entries.get(entry.id) : undefined}
							since={data.since}
							edit={
								view.forks?.edit === true && !busy && author === undefined
									? { post: `/c/${view.conversation.id}/messages/${entry.id}/edit`, entry: entry.id }
									: undefined
							}
							slot={view.forks?.versions?.[entry.id]}
							entry={entry.id}
							language={language}
						/>
					),
				});
				break;
			}
			case ANSWER:
				turn = undefined;
				messageAt = firstMessage(entry, "user")?.timestamp;
				blocks.push({
					kind: "node",
					node: (
						<OwnBubble
							answer={entry.data as AnswerData}
							author={authorName(authors, (entry.data as AnswerData).by)}
							language={language}
						/>
					),
				});
				break;
			case APPROVAL: {
				turn = undefined;
				messageAt = firstMessage(entry, "user")?.timestamp;
				const data = entry.data as ApprovalData;
				blocks.push({
					kind: "node",
					node: (
						<OwnBubble
							text={approvalLine(data, language, labels, asked.get(data.call)?.arguments)}
							author={authorName(authors, data.by)}
							language={language}
						/>
					),
				});
				break;
			}
			case GRANT:
				turn = undefined;
				messageAt = firstMessage(entry, "user")?.timestamp;
				blocks.push({
					kind: "node",
					node: (
						<OwnBubble
							text={grantLine(entry.data as GrantData, files, language)}
							author={authorName(authors, (entry.data as GrantData).by)}
							language={language}
						/>
					),
				});
				break;
			case CALENDAR_ANSWER:
				turn = undefined;
				messageAt = firstMessage(entry, "user")?.timestamp;
				blocks.push({
					kind: "node",
					node: (
						<OwnBubble
							text={calendarLine(entry.data as CalendarAnswerData, language)}
							author={authorName(authors, (entry.data as CalendarAnswerData).by)}
							language={language}
						/>
					),
				});
				break;
			case SCREEN_MESSAGE: {
				turn = undefined;
				messageAt = firstMessage(entry, "user")?.timestamp;
				const data = entry.data as ScreenMessageData;
				blocks.push({
					kind: "node",
					node: <ScreenMessageBubble data={data} by={authorName(authors, data.by)?.name} language={language} />,
				});
				break;
			}
			case SCHEDULED: {
				turn = undefined;
				messageAt = firstMessage(entry, "user")?.timestamp;
				const data = entry.data as ScheduledData;
				blocks.push({
					kind: "node",
					node: (
						<ScheduledBubble
							data={data}
							by={data.by === undefined || authors === undefined ? undefined : nameOf(authors.people, data.by)}
							language={language}
						/>
					),
				});
				break;
			}
			case SCHEDULING:
				turn = undefined;
				messageAt = firstMessage(entry, "user")?.timestamp;
				blocks.push({
					kind: "node",
					node: (
						<OwnBubble
							text={schedulingLine(entry.data as SchedulingData, language)}
							author={authorName(authors, (entry.data as SchedulingData).by)}
							language={language}
						/>
					),
				});
				break;
			case "pi.reset":
				turn = undefined;
				blocks.push({ kind: "node", node: <Divider label={t(language, "newTopic")} /> });
				break;
			default:
				if (turn === undefined) {
					turn = newTurn(messageAt);
					blocks.push({ kind: "turn", turn });
				}
				addToTurn(turn, entry, language, calls);
		}
		// The divider goes before the turn the entry went on with, once it shows something, else where the cut was.
		if (cut !== undefined && (turn !== cut.turn || turn === undefined || turn.items.length > cut.items)) {
			summarized(turn !== undefined && turn === cut.turn);
		}
	}
	// A run goes on with the turn the cut was in.
	summarized(busy && turn !== undefined && turn === cut?.turn);
	// The turn a run is still answering: its trailing steps are the live part's, and it has no toolbar yet.
	const last = blocks.at(-1);
	const running = busy && last?.kind === "turn" ? last.turn : undefined;
	const items = blocks.map((block) => {
		if (block.kind === "node") {
			return block.node;
		}
		const { turn } = block;
		const shown =
			turn === running ? turn.items.slice(0, turn.items.length - trailingSteps(turn.items).length) : turn.items;
		const firstWeb = turn.web[0];
		const pages = firstWeb === undefined ? undefined : pagesOf(turn, draw);
		const drawn = drawItems(shown, { ...draw, marks: pages?.marks });
		if (drawn.every((node) => node === null)) {
			return null;
		}
		const answered = turn !== running && turn.first !== undefined && turn.last !== undefined && turn.text.length > 0;
		// The message is asked again from under the last answer, or, when the last turn failed before writing one, from
		// under its error. A turn the reader stopped did not fail: a notice after it is about a queued message withdrawn
		// with it, not the last one.
		const retry =
			block === blocks.at(-1) && view.forks?.retry !== undefined && !busy
				? { post: `/c/${view.conversation.id}/retry`, entry: view.forks.retry }
				: undefined;
		const lastItem = turn.items.at(-1);
		const failed =
			!answered &&
			turn !== running &&
			lastItem?.kind === "alert" &&
			lastItem.failed &&
			!turn.items.some((item) => item.kind === "alert" && !item.failed);
		return (
			<div class="turn space-y-3">
				{drawn}
				{failed && retry !== undefined && <FailedRetry retry={retry} language={language} />}
				{answered && <NoteReceipts items={turn.items} draw={draw} />}
				{answered && firstWeb !== undefined && pages !== undefined && (
					<AnswerSources id={firstWeb.id} pages={pages} language={language} />
				)}
				{answered && turn.first !== undefined && turn.last !== undefined && turn.entry !== undefined && (
					<AnswerToolbar
						entry={turn.entry}
						text={turn.text.join("\n\n")}
						since={turn.since}
						first={turn.first}
						last={turn.last}
						retry={retry}
						branch={
							// None while a run is under way.
							view.forks?.branch === true && !busy ? `/c/${view.conversation.id}/branch` : undefined
						}
						language={language}
						timeZone={timeZone}
					/>
				)}
			</div>
		);
	});
	if (items.every((item) => item === null)) {
		return <div class="space-y-5" data-empty="true" />;
	}
	return (
		<div class="space-y-5" data-empty="false">
			{items}
		</div>
	);
}

/** Whether a run is going, which shows the Stop button. */
export function isBusy(view: ConversationView): boolean {
	return (view.docs["pi.live"] as LiveState | undefined)?.run !== undefined;
}

/**
 * Signature of the transcript, to send it again only when it changed: when an entry is added, and when a run starts
 * or ends, which moves the running turn's trailing steps between the transcript and the live part.
 */
export function entriesKey(view: ConversationView): string {
	return `${view.entries.length}:${view.entries.at(-1)?.id ?? ""}:${isBusy(view) ? "busy" : "idle"}`;
}
