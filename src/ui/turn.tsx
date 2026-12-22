// One turn of the assistant: its responses as items (what it wrote, its steps, its cards, what it showed), and the
// items as the page draws them. The transcript and the live part both draw their turns here.

import type { AssistantMessage, ImageContent, TextContent, ThinkingContent, ToolCall } from "@earendil-works/pi-ai";
import type { ConversationId, EntryRecord } from "@earendil-works/pi-durable";
import type { Child } from "hono/jsx";
import type { AnswerData, ApprovalDetails, GrantData } from "../agent/ask.ts";
import { type CalendarAnswerData, proposalOf } from "../agent/calendar.ts";
import { SHOW_IMAGE_TOOL, SHOW_IMAGES_TOOL } from "../agent/commons.ts";
import { excerptDetailsOf, SHOW_NOTE_TOOL } from "../agent/excerpt.ts";
import { artifactOf, assetOf, assetsOf } from "../agent/files.ts";
import type { LibraryRequestDetails } from "../agent/library.ts";
import { MAP_TOOL, mapOf } from "../agent/map.ts";
import type { ModelPicker } from "../agent/model-choice.ts";
import type { NotesData, NoteVersions } from "../agent/note-model.ts";
import { type SchedulingData, scheduleProposalOf } from "../agent/schedules.ts";
import {
	type CallStates,
	firstMessage,
	isCalendarProposal,
	isGrantRequest,
	isHeld,
	isQuestion,
	isScheduleProposal,
	isScreen,
	isShown,
	isStep,
	NOTICE,
	type NoticeData,
	noticeKey,
	runsOf,
	stepId,
} from "../agent/steps.ts";
import type { ToolLabels } from "../agent/tool-labels.ts";
import { WEB_TOOLS } from "../agent/web.ts";
import { isMessageKey, type Language, t } from "../i18n.ts";
import { Activity, type ToolResult } from "./activity.tsx";
import { ApprovalCard } from "./approval.tsx";
import { ScreenChip } from "./apps.tsx";
import { QuestionCard } from "./ask.tsx";
import { CalendarCard } from "./calendar.tsx";
import { ArtifactCard, Gallery, type GalleryPicture } from "./files.tsx";
import { CircleDollarSignIcon } from "./icons.tsx";
import { GrantCard, type GrantDraw } from "./library.tsx";
import { MapEmbed } from "./map.tsx";
import { type Marks, markdown } from "./markdown.ts";
import { NoteExcerpt } from "./notes.tsx";
import { ScheduleCard } from "./scheduled.tsx";
import { type TurnPages, turnPages } from "./sources.tsx";

function Markdown({ text, language, marks }: { text: string; language: Language; marks?: Marks }) {
	return <div class="md" dangerouslySetInnerHTML={{ __html: markdown(text, language, undefined, marks) }} />;
}

export function textOf(content: string | readonly (TextContent | ImageContent)[], language: Language): string {
	if (typeof content === "string") {
		return content;
	}
	return content.map((part) => (part.type === "text" ? part.text : t(language, "image"))).join("\n");
}

/**
 * One thing a turn shows, in order: what the assistant wrote, a step of its work, a question it asks, a map it shows or
 * a file it hands over (`shown`), or an alert.
 */
export type Item =
	| { kind: "text"; text: string }
	| { kind: "step"; id: string; part: ThinkingContent | ToolCall; streaming: boolean }
	| { kind: "question"; call: ToolCall }
	| { kind: "grant"; call: ToolCall }
	| { kind: "approval"; call: ToolCall }
	| { kind: "calendar"; call: ToolCall }
	| { kind: "schedule"; call: ToolCall }
	| { kind: "shown"; call: ToolCall }
	| { kind: "screen"; call: ToolCall }
	| { kind: "alert"; node: Child; failed: boolean };

export type StepItem = Extract<Item, { kind: "step" }>;

export const isStepItem = (item: Item): item is StepItem => item.kind === "step";

/** What the steps and groups of a turn are drawn with. */
export type Draw = {
	language: Language;
	/** The pages the turn's web tools returned that its answer's marks cite, numbered (`sources.tsx`). */
	marks?: Marks;
	/** The files the person deleted, by `removedKey`: the transcript shows them as gone. */
	removed?: ReadonlySet<string>;
	labels?: ToolLabels;
	results: ReadonlyMap<string, ToolResult>;
	/** What running calls have printed so far, by call id: only the live part has any. */
	output?: ReadonlyMap<string, string>;
	/** The recaps written for finished groups, by group id. */
	recaps?: ReadonlyMap<string, string>;
	/** The error a retry follows, while the run retries: only the live part has one. */
	retry?: string;
	/**
	 * The question cards that take an answer, by call id, and where it is sent; the person's answers, by call id. Only
	 * the transcript has them: a card the live part draws is still being written.
	 */
	questions?: { post: string; open: ReadonlySet<string>; answers: ReadonlyMap<string, AnswerData> };
	/**
	 * The requests to read the library, like the questions: those still open, the person's answers, by call id, the
	 * library's files they name, and the calls made after a web tool. Only the transcript has them.
	 */
	grants?: {
		post: string;
		open: ReadonlySet<string>;
		answers: ReadonlyMap<string, GrantData>;
		files: GrantDraw["files"];
		web: ReadonlySet<string>;
	};
	/** The calls held for the person's approval: those still open, by call id, and where an answer goes. */
	approvals?: { post: string; open: ReadonlySet<string> };
	/** The proposed changes to the calendar, like the requests: those still open, the decisions and the calls after web. */
	calendar?: {
		post: string;
		open: ReadonlySet<string>;
		answers: ReadonlyMap<string, CalendarAnswerData>;
		web: ReadonlySet<string>;
	};
	/** The proposed schedules, like the calendar's, with the zone their times are in. */
	schedules?: {
		post: string;
		open: ReadonlySet<string>;
		answers: ReadonlyMap<string, SchedulingData>;
		web: ReadonlySet<string>;
		timeZone: string;
		/** The time now, from which an open card counts the next runs. */
		now: number;
		/** The entries of MODELS, and the conversation's, which a new schedule's card offers. */
		models?: ModelPicker;
	};
	/** The conversation, whose files the cards download from. */
	conversation?: ConversationId;
	/** The browser key the maps are drawn with; without it there is no map to draw. */
	mapsKey?: string;
	/** The notes the reader sees, which the excerpts the assistant showed are drawn from, as they are now. */
	notes?: NotesData;
	/** The versions of the notes the answers changed, as the reader sees them, which say whether a change was undone. */
	versions?: NoteVersions;
};

function StopAlert({ message, language }: { message: AssistantMessage; language: Language }) {
	return (
		<div class="alert" data-variant={message.stopReason === "error" ? "destructive" : undefined}>
			<section>
				{message.stopReason === "aborted"
					? t(language, "stopped")
					: t(language, "error", { message: message.errorMessage ?? t(language, "unknownError") })}
			</section>
		</div>
	);
}

/**
 * A response as the items of its turn, then the alert that says it stopped or failed. `calls` holds the ids of the
 * calls that failed, a question among them showing as a step, and of those held for approval, each a card. `streaming` marks the partial being written, whose last
 * part is the step still under way.
 */
export function itemsOf(message: AssistantMessage, language: Language, calls: CallStates, streaming = false): Item[] {
	const { failed } = calls;
	const items: Item[] = [];
	for (const [index, part] of message.content.entries()) {
		if (isHeld(part, calls)) {
			items.push({ kind: "approval", call: part });
		} else if (isQuestion(part, failed)) {
			items.push({ kind: "question", call: part });
		} else if (isGrantRequest(part, failed)) {
			items.push({ kind: "grant", call: part });
		} else if (isCalendarProposal(part, failed)) {
			items.push({ kind: "calendar", call: part });
		} else if (isScheduleProposal(part, failed)) {
			items.push({ kind: "schedule", call: part });
		} else if (isShown(part, failed)) {
			items.push({ kind: "shown", call: part });
		} else if (isScreen(part, calls)) {
			items.push({ kind: "screen", call: part });
		} else if (isStep(part, calls)) {
			const last = index === message.content.length - 1;
			items.push({ kind: "step", id: stepId(message, index), part, streaming: streaming && last });
		} else if (part.type === "text" && part.text.trim() !== "") {
			items.push({ kind: "text", text: part.text });
		}
	}
	if (message.stopReason === "error" || message.stopReason === "aborted") {
		items.push({
			kind: "alert",
			node: <StopAlert message={message} language={language} />,
			failed: message.stopReason === "error",
		});
	}
	return items;
}

/** Whether a call shows pictures: `show_images`, or `show_image` in an older conversation. */
const showsPictures = (call: ToolCall) => call.name === SHOW_IMAGES_TOOL || call.name === SHOW_IMAGE_TOOL;

/**
 * The pictures a call showed, once its result is in, each with the id its figure keeps: the call's for the one picture
 * of an older `show_image`, the call's and its place for the others.
 */
function picturesOf(call: ToolCall, draw: Draw): GalleryPicture[] {
	const details = draw.results.get(call.id)?.details;
	if (call.name === SHOW_IMAGE_TOOL) {
		const picture = assetOf(details);
		return picture === undefined ? [] : [{ id: `asset-${call.id}`, details: picture }];
	}
	return assetsOf(details).map((picture, index) => ({ id: `asset-${call.id}-${index}`, details: picture }));
}

/**
 * What a map or file call shows, where the assistant made it: Google's frame for the places the call checked, its id
 * the call's so a morph keeps the frame rather than load the map again, or the card of the file it handed over.
 * Nothing until its result is in, and no map without a key to draw it with. Pictures are drawn in galleries instead
 * (`drawItems`).
 */
function shownResult(call: ToolCall, draw: Draw): Child {
	const details = draw.results.get(call.id)?.details;
	if (call.name === MAP_TOOL) {
		const view = mapOf(details);
		return view === undefined || draw.mapsKey === undefined ? null : (
			<MapEmbed id={`map-${call.id}`} view={view} apiKey={draw.mapsKey} language={draw.language} />
		);
	}
	if (call.name === SHOW_NOTE_TOOL) {
		const shown = excerptDetailsOf(details);
		return shown === undefined ? null : (
			<NoteExcerpt id={`note-${call.id}`} shown={shown} notes={draw.notes} language={draw.language} />
		);
	}
	const file = artifactOf(details);
	return file === undefined || draw.conversation === undefined ? null : (
		<ArtifactCard conversation={draw.conversation} file={file} removed={draw.removed} language={draw.language} />
	);
}

/**
 * A turn's items as the page draws them: text, alerts, maps and files as they are, the pictures of calls made one after
 * another in one gallery, each run of steps as a block, and `null` for what has nothing to show yet. `working` says
 * the run is still on the last of them.
 */
export function drawItems(items: readonly Item[], draw: Draw, working = false): Child[] {
	const runs = runsOf(items, isStepItem);
	const drawn: Child[] = [];
	let pictures: GalleryPicture[] = [];
	const endPictures = () => {
		if (pictures.length > 0 && draw.conversation !== undefined) {
			drawn.push(
				<Gallery
					pictures={pictures}
					conversation={draw.conversation}
					removed={draw.removed}
					language={draw.language}
				/>,
			);
		}
		pictures = [];
	};
	for (const [index, run] of runs.entries()) {
		const [first] = run;
		if (first?.kind === "shown" && showsPictures(first.call)) {
			pictures.push(...picturesOf(first.call, draw));
			continue;
		}
		endPictures();
		drawn.push(drawRun(run, draw, working && index === runs.length - 1));
	}
	endPictures();
	return drawn;
}

/** One run of a turn's items as `drawItems` draws it: an item, or a run of steps as a block. */
function drawRun(run: readonly Item[], draw: Draw, working: boolean): Child {
	const [first] = run;
	if (first === undefined) {
		return null;
	}
	if (first.kind === "text") {
		return <Markdown text={first.text} language={draw.language} marks={draw.marks} />;
	}
	if (first.kind === "alert") {
		return first.node;
	}
	if (first.kind === "shown") {
		return shownResult(first.call, draw);
	}
	if (first.kind === "screen") {
		return draw.conversation === undefined ? null : (
			<ScreenChip conversation={draw.conversation} call={first.call} labels={draw.labels} language={draw.language} />
		);
	}
	if (first.kind === "grant") {
		const { grants } = draw;
		const open = grants?.open.has(first.call.id) ?? false;
		const details = draw.results.get(first.call.id)?.details as Partial<LibraryRequestDetails> | undefined;
		const paths = Array.isArray(details?.paths) ? details.paths : undefined;
		return (
			<GrantCard
				call={first.call}
				paths={paths}
				draw={{
					post: open ? grants?.post : undefined,
					answer: grants?.answers.get(first.call.id),
					files: grants?.files ?? new Map(),
					web: grants?.web.has(first.call.id) ?? false,
				}}
				language={draw.language}
			/>
		);
	}
	if (first.kind === "approval") {
		const { approvals } = draw;
		const id = first.call.id;
		const details = draw.results.get(id)?.details as Partial<ApprovalDetails> | undefined;
		return (
			<ApprovalCard
				call={first.call}
				post={approvals?.open.has(id) === true ? approvals.post : undefined}
				auto={details?.auto}
				because={typeof details?.because === "string" && isMessageKey(details.because) ? details.because : undefined}
				labels={draw.labels}
				language={draw.language}
			/>
		);
	}
	if (first.kind === "calendar") {
		// Nothing until its result is in: the card shows the change as the tool checked it, not the call's arguments.
		const proposal = proposalOf(draw.results.get(first.call.id)?.details);
		if (proposal === undefined) {
			return null;
		}
		const { calendar } = draw;
		const id = first.call.id;
		return (
			<CalendarCard
				call={first.call}
				proposal={proposal}
				draw={{
					post: calendar?.open.has(id) === true ? calendar.post : undefined,
					answer: calendar?.answers.get(id),
					web: calendar?.web.has(id) ?? false,
				}}
				language={draw.language}
			/>
		);
	}
	if (first.kind === "schedule") {
		// Nothing until its result is in: the card shows the schedule as the tool checked it.
		const proposal = scheduleProposalOf(draw.results.get(first.call.id)?.details);
		const { schedules } = draw;
		if (proposal === undefined || schedules === undefined) {
			return null;
		}
		const id = first.call.id;
		return (
			<ScheduleCard
				call={first.call}
				proposal={proposal}
				draw={{
					post: schedules.open.has(id) ? schedules.post : undefined,
					answer: schedules.answers.get(id),
					web: schedules.web.has(id),
					now: schedules.now,
					models: schedules.models,
				}}
				language={draw.language}
				timeZone={schedules.timeZone}
			/>
		);
	}
	if (first.kind === "question") {
		const { questions } = draw;
		const open = questions?.open.has(first.call.id) ?? false;
		return (
			<QuestionCard
				call={first.call}
				post={open ? questions?.post : undefined}
				answer={questions?.answers.get(first.call.id)}
				language={draw.language}
			/>
		);
	}
	return <Activity steps={run.filter(isStepItem)} draw={draw} working={working} />;
}

/** The steps at the end of a turn's items, after its last text or alert: what a running turn is working on. */
export function trailingSteps(items: readonly Item[]): StepItem[] {
	const trailing: StepItem[] = [];
	for (const item of items.toReversed()) {
		if (!isStepItem(item)) {
			break;
		}
		trailing.unshift(item);
	}
	return trailing;
}

export function Divider({ label }: { label: string }) {
	return (
		<div class="flex items-center gap-3 text-xs text-muted-foreground">
			<hr class="flex-1" />
			<span>{label}</span>
			<hr class="flex-1" />
		</div>
	);
}

/** The model's tool calls by id, so a card's answer names the step as its card did, from the call's arguments. */
export function toolCalls(entries: readonly EntryRecord[]): Map<string, ToolCall> {
	const calls = new Map<string, ToolCall>();
	for (const entry of entries) {
		for (const message of entry.model ?? []) {
			if (message.role === "assistant") {
				for (const part of message.content) {
					if (part.type === "toolCall") {
						calls.set(part.id, part);
					}
				}
			}
		}
	}
	return calls;
}

export function toolResults(entries: readonly EntryRecord[], language: Language): Map<string, ToolResult> {
	const results = new Map<string, ToolResult>();
	for (const entry of entries) {
		for (const message of entry.model ?? []) {
			if (message.role === "toolResult") {
				results.set(message.toolCallId, {
					text: textOf(message.content, language),
					isError: message.isError,
					details: message.details,
				});
			}
		}
	}
	return results;
}

/** One turn: the answers since the person's last message, as items, with what its toolbar and its sources need. */
export type Turn = {
	/** When the person's message that opened it was taken up; a turn after a divider has none. */
	since?: number;
	items: Item[];
	text: string[];
	first?: AssistantMessage;
	last?: AssistantMessage;
	/** The entry `last` was committed as. */
	entry?: number;
	/** Its calls to web tools, whose results list the pages under its answer. */
	web: ToolCall[];
};

export const newTurn = (since?: number): Turn => ({ since, items: [], text: [], web: [] });

/**
 * A turn's entry as items: a response's parts and alert, or a notice. Anything else adds nothing: a map or a file
 * shows where its call is, from the result `draw` finds. `calls` holds the ids of the calls that failed or are held.
 */
export function addToTurn(turn: Turn, entry: EntryRecord, language: Language, calls: CallStates) {
	if (entry.kind === NOTICE) {
		const notice = entry.data as NoticeData;
		// A limit's notice is no error: calm, in the amber and with the $ of the line that warns of a conversation's cost
		// (`SpendWarning`), in the reader's language, and the owner's links to where they raise it.
		turn.items.push({
			kind: "alert",
			node:
				notice.limit === undefined ? (
					<div class="alert" data-variant="destructive">
						<section>{notice.text}</section>
					</div>
				) : (
					<div class="alert" data-limit={notice.limit}>
						<CircleDollarSignIcon />
						<section>
							<p>{t(language, noticeKey(notice.limit, notice.owner === true, notice.stopped === true))}</p>
							{notice.owner === true && (
								<p>
									<a href="/usage">{t(language, "noticeUsageLink")}</a>
								</p>
							)}
						</section>
					</div>
				),
			// A message a limit kept is offered again once it is raised; a stopped run is not: its conversation is spent.
			failed: notice.stopped !== true,
		});
		return;
	}
	const message = entry.kind === "pi.assistant" ? firstMessage(entry, "assistant") : undefined;
	if (message === undefined) {
		return;
	}
	turn.items.push(...itemsOf(message, language, calls));
	turn.first ??= message;
	turn.last = message;
	turn.entry = entry.id;
	for (const part of message.content) {
		if (part.type === "text" && part.text.trim() !== "") {
			turn.text.push(part.text);
		}
		if (part.type === "toolCall" && part.name.startsWith(WEB_TOOLS)) {
			turn.web.push(part);
		}
	}
}

/**
 * A turn's pages, from its web calls that did not fail, and the numbers of those its answer marks, with `writing`, the
 * answer still being written, after the rest of its text.
 */
export function pagesOf(turn: Turn, draw: Draw, writing: readonly string[] = []): TurnPages {
	const calls = turn.web.flatMap((call) => {
		const result = draw.results.get(call.id);
		return result === undefined || result.isError ? [] : [{ name: call.name, result: result.text }];
	});
	return turnPages([...turn.text, ...writing].join("\n\n"), calls);
}
