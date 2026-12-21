import type {
	AssistantMessage,
	ImageContent,
	TextContent,
	ThinkingContent,
	ToolCall,
	UserMessage,
} from "@earendil-works/pi-ai";
import type { ConversationId, ConversationView, EntryRecord, InboxState, LiveState } from "@earendil-works/pi-durable";
import type { Child } from "hono/jsx";
import { SCREEN_MESSAGE, type ScreenMessageData } from "../agent/apps-model.ts";
import {
	ANSWER,
	type AnswerData,
	APPROVAL,
	type ApprovalData,
	type ApprovalDetails,
	GRANT,
	type GrantData,
} from "../agent/ask.ts";
import { CALENDAR_ANSWER, type CalendarAnswerData, proposalOf } from "../agent/calendar.ts";
import { SHOW_IMAGE_TOOL, SHOW_IMAGES_TOOL } from "../agent/commons.ts";
import { excerptDetailsOf, SHOW_NOTE_TOOL } from "../agent/excerpt.ts";
import { artifactOf, assetOf, assetsOf, type StoredFile } from "../agent/files.ts";
import type { PageView, VersionSlot } from "../agent/fork-model.ts";
import type { LibraryData, LibraryRequestDetails } from "../agent/library.ts";
import { MAP_TOOL, mapOf } from "../agent/map.ts";
import {
	isMessageEntry,
	MESSAGE,
	type MessageData,
	type ModelSwitch,
	type NoteChangeShown,
} from "../agent/message-model.ts";
import type { ModelPicker } from "../agent/model-choice.ts";
import {
	type EditRevisions,
	editRevisionsOf,
	editState,
	NOTE_EDIT_TOOL,
	type NoteDetails,
	type NotesData,
	notePath,
	type Version,
} from "../agent/note-model.ts";
import { nameOf, type PeopleData, pictureOf } from "../agent/people.ts";
import { RECAP, type RecapData } from "../agent/recap.ts";
import {
	SCHEDULED,
	SCHEDULING,
	type ScheduledData,
	type SchedulingData,
	scheduleProposalOf,
} from "../agent/schedules.ts";
import {
	type CallStates,
	callStates,
	firstMessage,
	GROUP_MIN,
	groupId,
	isCalendarProposal,
	isCard,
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
	retriedErrors,
	runsOf,
	stepId,
} from "../agent/steps.ts";
import type { ToolLabels } from "../agent/tool-labels.ts";
import type { RequestIds } from "../agent/transcript.ts";
import { WEB_TOOLS } from "../agent/web.ts";
import { isMessageKey, type Language, type MessageKey, t } from "../i18n.ts";
import { ApprovalCard, approvalLine } from "./approval.tsx";
import { ScreenChip, ScreenMessageBubble } from "./apps.tsx";
import { AnswerLines, QuestionCard } from "./ask.tsx";
import { CalendarCard, calendarLine } from "./calendar.tsx";
import { dateFormat } from "./dates.ts";
import { ArtifactCard, AssetChip, Gallery, type GalleryPicture, MessageFiles } from "./files.tsx";
import {
	ArrowUpIcon,
	ArrowUpToLineIcon,
	CheckIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	CircleDollarSignIcon,
	CopyIcon,
	GitBranchIcon,
	NotebookIcon,
	PencilIcon,
	RotateCcwIcon,
	Spinner,
	StopIcon,
	UsersIcon,
	Volume2Icon,
} from "./icons.tsx";
import { GrantCard, type GrantDraw, grantLine, libraryPaths } from "./library.tsx";
import { MapEmbed } from "./map.tsx";
import { linkParts, type Marks, markdown } from "./markdown.ts";
import { ActionsMenu } from "./menu.tsx";
import { NoteExcerpt } from "./notes.tsx";
import { PersonMark } from "./person.tsx";
import { ScheduleCard, ScheduledBubble, schedulingLine } from "./scheduled.tsx";
import { AnswerSources, type TurnPages, turnPages } from "./sources.tsx";
import { spokenLanguage } from "./spoken-language.ts";
import { toolKind, toolLabel } from "./tool-name.ts";

/** A call's result: its text, whether it failed, and its details, which say what a map or a file shows. */
type ToolResult = { text: string; isError: boolean; details?: unknown };

type StepStatus = "running" | "error" | "done";

function Markdown({ text, language, marks }: { text: string; language: Language; marks?: Marks }) {
	return <div class="md" dangerouslySetInnerHTML={{ __html: markdown(text, language, undefined, marks) }} />;
}

function textOf(content: string | readonly (TextContent | ImageContent)[], language: Language): string {
	if (typeof content === "string") {
		return content;
	}
	return content.map((part) => (part.type === "text" ? part.text : t(language, "image"))).join("\n");
}

/** A tool's arguments or output, cut for its card; the card says how much was left out. */
function short(value: string, language: Language, max = 2000): string {
	if (value.length <= max) {
		return value;
	}
	return `${value.slice(0, max)}\n${t(language, "toolOutputCut", { count: value.length - max })}`;
}

/** `ms` as the interface says a length of time: "34 seconds", "2 minutes", "2 min 5 sec". */
function durationOf(ms: number, language: Language): string {
	const unit = (value: number, name: string, unitDisplay: "long" | "short") =>
		new Intl.NumberFormat(language, { style: "unit", unit: name, unitDisplay }).format(value);
	const seconds = Math.max(1, Math.round(ms / 1000));
	if (seconds < 60) {
		return unit(seconds, "second", "long");
	}
	const minutes = Math.floor(seconds / 60);
	const rest = seconds % 60;
	return rest === 0
		? unit(minutes, "minute", "long")
		: `${unit(minutes, "minute", "short")} ${unit(rest, "second", "short")}`;
}

/**
 * Under an answered turn: a button back to its start (app/transcript.js puts the question it answers at the top, where
 * following stops), then the answer's actions. A wide screen shows each as a button of its own, then a note of when the
 * answer was written and how long the work took; a phone, which has the room for two buttons, gathers them in a menu,
 * with that note atop it (the CSS shows one or the other). The work is timed from the person's message (`since`, or the
 * first request's start when the turn follows a divider instead) to the end of the last response, through every
 * response, retry and tool call between; an answer from before pi-ai measured responses gives only its time. The
 * actions: Copy answer, which copies its text (app/transcript.js), Read aloud, which reads it with a voice of the
 * device in the language it is written in (app/speech.js), Ask again, under the last answer, and Branch from here. The
 * menu, and the buttons' tooltips, open above their button, over the answer, so the last answer's do not run past the
 * transcript's end, where the composer cuts them; on a phone the menu is a sheet. With a pointer the toolbar shows on
 * hover; a touch screen, which has no hover, always shows it. Ask again refused for a limit says why beside the
 * toolbar (`RefusalLine`).
 */
function AnswerToolbar({
	entry,
	text,
	since,
	first,
	last,
	retry,
	branch,
	language,
	timeZone,
}: {
	/** The entry its last response is, which names its menu on the page and is where a branch from it starts. */
	entry: number;
	text: string;
	since?: number;
	first: AssistantMessage;
	last: AssistantMessage;
	/** Where the message this last answer answers is asked again, and its entry, when the reader may. */
	retry?: { post: string; entry: number };
	/** Where a branch from this answer is made, when the reader may make one. */
	branch?: string;
	language: Language;
	timeZone?: string;
}) {
	const spoken = spokenLanguage(text, language);
	const ended = last.timestamp + (last.durationMs ?? 0);
	// A message is taken up before its first request; a time after it is not one to measure from.
	const started = since !== undefined && since <= first.timestamp ? since : first.timestamp;
	// A message without a time (none should lack one) says nothing of when in its menu.
	const parts: string[] = [];
	if (Number.isFinite(ended)) {
		if (last.durationMs !== undefined && Number.isFinite(started)) {
			parts.push(t(language, "workedFor", { duration: durationOf(ended - started, language) }));
		}
		const when = dateFormat(language, { timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
		parts.push(when.format(ended));
	}
	// What each action does, the same as a button and as a menu item. Read aloud's names the answer it reads.
	const speakAttributes = {
		"data-speak": `answer-${entry}`,
		"data-lang": spoken,
		"data-code-label": t(spoken, "spokenCodeBlock"),
	};
	const askAttributes = retry === undefined ? undefined : retryAttributes(retry);
	const branchAttributes =
		branch === undefined
			? undefined
			: {
					"hx-post": branch,
					"hx-vals": JSON.stringify({ entry }),
					"hx-confirm": t(language, "branchQuestion"),
					"data-confirm-detail": t(language, "branchDetail"),
					"data-confirm-label": t(language, "branchConfirm"),
					"data-confirm-variant": "primary",
					"hx-disabled-elt": "this",
				};
	return (
		<div class="answer-toolbar">
			<button
				class="btn"
				data-variant="ghost"
				data-size="icon-sm"
				type="button"
				data-to-start
				aria-label={t(language, "backToStart")}
				data-tooltip={t(language, "backToStart")}
				data-side="top"
				data-align="start"
			>
				<ArrowUpToLineIcon />
			</button>
			{/* Copy answer takes the text from the menu's item, which holds it. Read aloud names its answer as the menu's
			    item does (data-speak), so either stops it (app/speech.js); Ask again and Branch from here come and go,
			    and their ids let the morphs match them. */}
			<div class="answer-actions">
				<button
					class="btn copy-button"
					data-variant="ghost"
					data-size="icon-sm"
					type="button"
					data-copy-answer
					aria-label={t(language, "copyAnswer")}
					data-tooltip={t(language, "copyAnswer")}
					data-copied-label={t(language, "copied")}
					data-side="top"
				>
					<CopyIcon />
					<CheckIcon />
				</button>
				<button
					class="btn"
					data-variant="ghost"
					data-size="icon-sm"
					type="button"
					id={`answer-${entry}-read`}
					{...speakAttributes}
					data-tooltip={t(language, "readAloud")}
					data-reading-tooltip={t(language, "stopReading")}
					data-side="top"
				>
					<span class="speak-start">
						<Volume2Icon />
						<span class="sr-only">{t(language, "readAloud")}</span>
					</span>
					<span class="speak-stop">
						<StopIcon />
						<span class="sr-only">{t(language, "stopReading")}</span>
					</span>
				</button>
				{askAttributes !== undefined && (
					<button
						class="btn"
						data-variant="ghost"
						data-size="icon-sm"
						type="button"
						id={`answer-${entry}-retry`}
						{...askAttributes}
						aria-label={t(language, "retryAnswer")}
						data-tooltip={t(language, "retryAnswer")}
						data-side="top"
					>
						<RotateCcwIcon />
					</button>
				)}
				{branchAttributes !== undefined && (
					<button
						class="btn"
						data-variant="ghost"
						data-size="icon-sm"
						type="button"
						id={`answer-${entry}-branch`}
						{...branchAttributes}
						aria-label={t(language, "branchFromHere")}
						data-tooltip={t(language, "branchFromHere")}
						data-side="top"
					>
						<GitBranchIcon />
					</button>
				)}
				{parts.length > 0 && <p class="answer-note">{parts.join(" · ")}</p>}
			</div>
			<ActionsMenu
				id={`answer-${entry}`}
				menu={`answer-${entry}-menu`}
				label={t(language, "answerActions")}
				tooltip={t(language, "answerActions")}
				align="start"
				side="top"
				note={parts.length > 0 ? parts.join("\n") : undefined}
			>
				<button type="button" role="menuitem" data-copy={text} data-copied-label={t(language, "copied")}>
					<CopyIcon />
					{t(language, "copyAnswer")}
				</button>
				{/* Hidden until the device has a voice of its own for the answer's language (app/speech.js, app.css). */}
				<button type="button" role="menuitem" id={`answer-${entry}-speak`} {...speakAttributes}>
					<Volume2Icon />
					<span class="speak-start">{t(language, "readAloud")}</span>
					<span class="speak-stop">{t(language, "stopReading")}</span>
				</button>
				{askAttributes !== undefined && (
					<button type="button" role="menuitem" {...askAttributes}>
						<RotateCcwIcon />
						{t(language, "retryAnswer")}
					</button>
				)}
				{branchAttributes !== undefined && (
					<button type="button" role="menuitem" {...branchAttributes}>
						<GitBranchIcon />
						{t(language, "branchFromHere")}
					</button>
				)}
			</ActionsMenu>
			{retry !== undefined && <RefusalLine id={refusalId(retry)} />}
		</div>
	);
}

/** The id of the line that says why Ask again of `retry`'s message was refused. */
const refusalId = (retry: { entry: number }) => `retry-refusal-${retry.entry}`;

/** What makes a button ask `retry`'s message again, and names the line that says why a limit refused it. */
const retryAttributes = (retry: { post: string; entry: number }) => ({
	"hx-post": retry.post,
	"hx-vals": JSON.stringify({ entry: retry.entry }),
	"hx-disabled-elt": "this",
	"data-refusal": refusalId(retry),
});

/**
 * Where the page says why a limit refused what a button asked (`data-refusal` names it): hidden and empty until then,
 * when app/transcript.js writes the server's words in it, and calm, in the amber of a limit's notice.
 */
function RefusalLine({ id }: { id: string }) {
	return <p id={id} class="limit-refusal" hidden />;
}

/**
 * Under a last turn that failed before it answered (its response's error, or the notice that the message got none):
 * Ask again, which makes a version with the same message, as the last answer's toolbar does, and the line that says
 * why a limit refused it.
 */
function FailedRetry({ retry, language }: { retry: { post: string; entry: number }; language: Language }) {
	return (
		<div class="failed-retry">
			<button class="btn" data-variant="outline" data-size="sm" type="button" {...retryAttributes(retry)}>
				<RotateCcwIcon />
				{t(language, "retryAnswer")}
			</button>
			<RefusalLine id={refusalId(retry)} />
		</div>
	);
}

/**
 * The person's text as they wrote it, but for its web addresses: links that open in a new tab, as in answers, and
 * show only the site and the start of the path, since pasted addresses run to hundreds of characters of tracking.
 */
function OwnText({ text }: { text: string }) {
	return (
		<div class="whitespace-pre-wrap break-words">
			{linkParts(text).map((part) =>
				"href" in part ? (
					<a href={part.href} target="_blank" rel="noopener noreferrer">
						{part.label}
					</a>
				) : (
					part.text
				),
			)}
		</div>
	);
}

/**
 * Who wrote a conversation's messages, for one reader: the reader, the conversation's owner, whose are the messages
 * that name nobody, and everyone's names and pictures. A message someone else wrote shows them above it.
 */
export type Authors = { viewer: string; owner: string; people: PeopleData };

/** Who wrote a message, above it: their name, and their picture when they have one. */
type Author = { name: string; picture?: string };

/** Who to show above a message by `by` (the owner when it names nobody), or nobody for the reader's own. */
function authorName(authors: Authors | undefined, by: string | undefined): Author | undefined {
	if (authors === undefined) {
		return undefined;
	}
	const email = by ?? authors.owner;
	if (email === authors.viewer) {
		return undefined;
	}
	return { name: nameOf(authors.people, email), picture: pictureOf(authors.people, email) };
}

/** A note's change in a few words: its title, then its boxes ticked and unticked and its lines changed, or "changed". */
function changeLabel(change: NoteChangeShown, language: Language): string {
	const counted = (count: number, one: MessageKey, many: MessageKey) =>
		count === 0 ? [] : [t(language, count === 1 ? one : many, { count })];
	const parts =
		change.lines < 0
			? [t(language, "changeUnknown")]
			: [
					...counted(change.ticked, "changeTickedOne", "changeTickedMany"),
					...counted(change.unticked, "changeUntickedOne", "changeUntickedMany"),
					...counted(change.lines, "changeLinesOne", "changeLinesMany"),
				];
	return parts.length === 0 ? change.title : `${change.title} (${parts.join(", ")})`;
}

/**
 * A message from the person reading, on the right, under the files it came with: its text, or an answer to a question
 * card (`answer`). A message of files alone has no bubble. `own-message` marks the whole of it, files included: app/transcript.js
 * follows a new one only until it reaches the top. The request ID it was sent with lets the page tell it is the one it
 * showed as pending (`PendingMessageTemplate`).
 */
function OwnBubble({
	text = "",
	answer,
	files = [],
	removed,
	conversation,
	queued,
	requestId,
	author,
	since,
	edit,
	slot,
	entry,
	language,
}: {
	text?: string;
	answer?: AnswerData;
	files?: readonly StoredFile[];
	/** The files the person deleted since. */
	removed?: ReadonlySet<string>;
	conversation?: ConversationId;
	/**
	 * How a queued message waits: for the answer to end (`followUp`), or for the agent's next step (`steer`). A `pending`
	 * one is the page's own copy of a message on its way, empty for app/composer.js to fill, and says nothing of it.
	 */
	queued?: "followUp" | "steer" | "pending";
	/** The request ID the reader sent it with: on their own messages only. */
	requestId?: string;
	/** Who wrote it, when it is not the reader: someone in a conversation shared with the family. */
	author?: Author;
	/** The notes changed meanwhile that it told the model of, said above it: what the model was told, in counts. */
	since?: readonly NoteChangeShown[];
	/** Where the reader sends a version of it, when it is theirs to edit, and the entry it is. */
	edit?: { post: string; entry: number };
	/** Where it stands among the versions of it, when the thread has others. */
	slot?: VersionSlot;
	/**
	 * The entry it is, when it is a message of the transcript, which names it on the page: on a touch screen, which has
	 * no hover to show its pencil, holding it opens the page's message menu (`MessageMenu`) to copy it, and to edit it
	 * when that is the reader's to do. The bubble keeps its text as written for the copy, since links show shortened.
	 */
	entry?: number;
	language: Language;
}) {
	const said = text !== "" || answer !== undefined;
	// A message of files alone has no text to hold: its pencil shows on a touch screen too (the CSS).
	const held = entry !== undefined && text !== "";
	return (
		<div
			class={`own-message flex flex-col items-end gap-2 ${queued ? "opacity-60" : ""}`}
			id={entry === undefined ? undefined : `message-${entry}`}
			data-request-id={requestId}
		>
			{since !== undefined && since.length > 0 && (
				<p class="message-since">
					{t(language, "notesChangedMeanwhile", {
						notes: since.map((change) => changeLabel(change, language)).join(", "),
					})}
				</p>
			)}
			{author !== undefined && (
				<div class="message-author">
					<PersonMark name={author.name} picture={author.picture} class="person-mark size-5 text-[0.625rem]" />
					{author.name}
				</div>
			)}
			{files.length > 0 && conversation !== undefined && (
				<MessageFiles conversation={conversation} files={files} removed={removed} language={language} />
			)}
			{queued === "pending" && <ul class="message-files" data-pending-files />}
			{(said || queued) && (
				<div class="bubble-own" data-hold={held || undefined} data-text={held ? text : undefined}>
					{answer !== undefined && <AnswerLines data={answer} language={language} />}
					{text !== "" && <OwnText text={text} />}
					{queued === "pending" && <div class="whitespace-pre-wrap break-words" data-pending-text />}
					{queued !== undefined && queued !== "pending" && (
						<div class={said ? "mt-1 text-xs opacity-80" : "text-xs opacity-80"}>
							{t(language, queued === "steer" ? "queuedSteer" : "queued")}
						</div>
					)}
				</div>
			)}
			{edit !== undefined && (
				<MessageEditor post={edit.post} text={text} files={files.length > 0} language={language} />
			)}
			{(edit !== undefined || slot !== undefined || held) && (
				<div class="message-toolbar">
					{slot !== undefined && <VersionArrows slot={slot} language={language} />}
					{edit !== undefined && (
						<button
							class="btn"
							data-variant="ghost"
							data-size="icon-sm"
							type="button"
							data-edit-open
							aria-label={t(language, "editMessage")}
							data-tooltip={t(language, "editMessage")}
							data-side="bottom"
							data-align="end"
						>
							<PencilIcon />
						</button>
					)}
					{held && (
						<button
							type="button"
							class="message-actions"
							data-message-actions
							aria-haspopup="menu"
							aria-controls="message-menu"
							aria-expanded="false"
							aria-label={t(language, "messageActions")}
						/>
					)}
				</div>
			)}
		</div>
	);
}

/**
 * The page's one menu for the reader's messages, beside the transcript rather than in each message, which every
 * snapshot would morph: a touch screen opens it by holding a message, and a screen reader from the message's button.
 * app/transcript.js fills it for the message it opens on, to copy it, and to open its editor when the message has one.
 */
export function MessageMenu({ language }: { language: Language }) {
	return (
		<ActionsMenu id="message-actions" menu="message-menu" label={t(language, "messageActions")} class="message-menu">
			<button type="button" role="menuitem" data-copy="" data-copied-label={t(language, "copied")}>
				<CopyIcon />
				{t(language, "copyMessage")}
			</button>
			<button type="button" role="menuitem" data-message-edit>
				<PencilIcon />
				{t(language, "editMessage")}
			</button>
		</ActionsMenu>
	);
}

/**
 * The reader's message as it leaves, before the transcript has it: app/composer.js fills a copy with its text and its
 * files' chips and shows it at the end of the transcript, faded like a queued message, until a snapshot brings the
 * message with the same request ID, or the send fails.
 */
export function PendingMessageTemplate({ language }: { language: Language }) {
	return (
		<template id="pending-message">
			<OwnBubble queued="pending" language={language} />
		</template>
	);
}

/**
 * A message's editor, in place of its bubble while it is open (`public/app/transcript.js` opens it, and keeps it open
 * and what is typed in it through the transcript's updates). Sending it makes a version of the thread from there.
 */
function MessageEditor({
	post,
	text,
	files,
	language,
}: {
	post: string;
	text: string;
	/** Whether the message has files, which go with its version: it may then say nothing, as the composer's may. */
	files: boolean;
	language: Language;
}) {
	return (
		<form class="message-editor" data-edit hx-post={post} hx-disabled-elt="find button[type=submit]">
			<textarea class="textarea" name="text" rows={3} required={!files} aria-label={t(language, "editMessage")}>
				{text}
			</textarea>
			<input type="hidden" name="requestId" value="" />
			<p class="message-editor-hint">{t(language, "editKeepsChanges")}</p>
			<div class="message-editor-actions">
				<button class="btn" data-variant="ghost" data-size="sm" type="button" data-edit-cancel>
					{t(language, "cancel")}
				</button>
				<button class="btn" data-size="sm" type="submit">
					{t(language, "send")}
				</button>
			</div>
		</form>
	);
}

/** "‹ 2/3 ›" beside a message with other versions: each arrow opens the version before or after it. */
function VersionArrows({ slot, language }: { slot: VersionSlot; language: Language }) {
	const arrow = (to: number | undefined, label: string, icon: Child) =>
		to === undefined ? (
			<span class="btn" data-variant="ghost" data-size="icon-sm" aria-disabled="true" aria-hidden="true">
				{icon}
			</span>
		) : (
			<a
				class="btn"
				data-variant="ghost"
				data-size="icon-sm"
				href={`/c/${to}`}
				aria-label={label}
				data-tooltip={label}
				data-side="bottom"
				data-align="center"
			>
				{icon}
			</a>
		);
	return (
		<span class="version-arrows">
			{arrow(slot.previous, t(language, "previousVersion"), <ChevronLeftIcon />)}
			<span class="version-count">
				<span aria-hidden="true">
					{slot.index}/{slot.count}
				</span>
				<span class="sr-only">{t(language, "versionOf", { index: slot.index, count: slot.count })}</span>
			</span>
			{arrow(slot.next, t(language, "nextVersion"), <ChevronRightIcon />)}
		</span>
	);
}

/**
 * What a tool call was given and returned, or has printed so far while it runs, and the asset it saved for the
 * workspace without showing it, as a small card.
 */
function ToolBody({
	call,
	result,
	output,
	conversation,
	removed,
	language,
}: {
	call: ToolCall;
	result?: ToolResult;
	/** What a running call has printed so far; the result replaces it. */
	output?: string;
	conversation?: ConversationId;
	removed?: ReadonlySet<string>;
	language: Language;
}) {
	const args = JSON.stringify(call.arguments, null, 2);
	const saved = result === undefined || result.isError ? undefined : assetOf(result.details);
	return (
		<div class="tool-body">
			{/* The pretty name is what a reader needs; the id is here when they want to know exactly what ran. */}
			<div class="font-mono text-xs break-all text-muted-foreground">{call.name}</div>
			{args !== "{}" && <pre class="tool-pre">{short(args, language)}</pre>}
			{saved?.shown === false && conversation !== undefined && (
				<AssetChip
					id={`asset-${call.id}`}
					conversation={conversation}
					details={saved}
					removed={removed}
					language={language}
				/>
			)}
			{result !== undefined && <pre class="tool-pre">{short(result.text, language)}</pre>}
			{result === undefined && output && <pre class="tool-pre">{short(output, language, 4000)}</pre>}
		</div>
	);
}

/**
 * One thing a turn shows, in order: what the assistant wrote, a step of its work, a question it asks, a map it shows or
 * a file it hands over (`shown`), or an alert.
 */
type Item =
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

type StepItem = Extract<Item, { kind: "step" }>;

const isStepItem = (item: Item): item is StepItem => item.kind === "step";

/** What the steps and groups of a turn are drawn with. */
type Draw = {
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

/** The versions of notes, by note id. */
export type NoteVersions = ReadonlyMap<number, readonly Version[]>;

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
function itemsOf(message: AssistantMessage, language: Language, calls: CallStates, streaming = false): Item[] {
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

/** A thought is under way while it is written; a tool call, until its result comes back. */
function stepStatus(step: StepItem, draw: Draw): StepStatus {
	if (step.part.type === "thinking") {
		return step.streaming ? "running" : "done";
	}
	const result = draw.results.get(step.part.id);
	if (result === undefined) {
		return "running";
	}
	return result.isError ? "error" : "done";
}

function stepLabel(step: StepItem, draw: Draw): string {
	return step.part.type === "thinking"
		? t(draw.language, "thinking")
		: toolLabel(draw.language, step.part.name, draw.labels, step.part.arguments);
}

function ErrorBadge({ language }: { language: Language }) {
	return (
		<span class="badge" data-variant="destructive">
			{t(language, "toolError")}
		</span>
	);
}

/** What a step holds, in full: the thought, or what the tool was given and returned. */
function StepBody({ step, draw }: { step: StepItem; draw: Draw }) {
	const part = step.part;
	if (part.type === "thinking") {
		return <div class="activity-thought-text">{part.thinking}</div>;
	}
	return (
		<ToolBody
			call={part}
			result={draw.results.get(part.id)}
			output={draw.output?.get(part.id)}
			conversation={draw.conversation}
			removed={draw.removed}
			language={draw.language}
		/>
	);
}

/**
 * One step on an open group's line, as a row that opens in place on what it holds: its name, and for a tool call
 * whether it failed; done is how steps end, so it goes unsaid. What a step holds stays inside,
 * never on its line. The step under way shimmers. app/transcript.js keeps the rows the reader opened open for the tab's session.
 */
function StepRow({ step, draw, working }: { step: StepItem; draw: Draw; working: boolean }) {
	const status = stepStatus(step, draw);
	return (
		<details class="activity-step" id={step.id}>
			<summary>
				<span class={working && status === "running" ? "activity-step-label label-shimmer" : "activity-step-label"}>
					{stepLabel(step, draw)}
				</span>
				{status === "error" && <ErrorBadge language={draw.language} />}
				<ChevronRightIcon />
			</summary>
			<StepBody step={step} draw={draw} />
		</details>
	);
}

/**
 * The icons of the kinds of tool a group of steps called, in the order first called, at most three, so its line says
 * at a glance what the work touched: the web, a map, the calendar, a note. Thinking has none; an unknown tool a plug.
 */
function ToolIcons({ steps }: { steps: readonly StepItem[] }) {
	const kinds = new Map<string, () => Child>();
	for (const step of steps) {
		if (step.part.type !== "toolCall") {
			continue;
		}
		const { kind, icon } = toolKind(step.part.name);
		if (!kinds.has(kind)) {
			kinds.set(kind, icon);
		}
	}
	if (kinds.size === 0) {
		return null;
	}
	return (
		<span class="activity-icons" aria-hidden="true">
			{[...kinds.values()].slice(0, 3).map((icon) => icon())}
		</span>
	);
}

/**
 * The work between two things the assistant writes, one step or several, as one quiet line that opens on its steps, or
 * straight on what a single step holds. While the run is on it (`working`), the line spins and says what is under way,
 * shimmering: "Thinking…", the tool that runs, "Thinking…" again between two steps while the model starts its next
 * response, or the retry. Once done, it names a group by the recap the model wrote for it, or by its latest step until
 * then, and a single step by itself, with its output's size for a tool. What the steps hold stays inside, never on the
 * line. A group says how many steps it holds and how many failed, so a failure is never folded out of sight. A recap
 * wraps across the line's width, the counts following its last words. The id comes from the first step, so the block
 * stays the same, open or closed, while the run adds steps and when it moves from the live part to the transcript.
 */
function Activity({ steps, draw, working }: { steps: StepItem[]; draw: Draw; working: boolean }) {
	const [first] = steps;
	const latest = steps.at(-1);
	if (first === undefined || latest === undefined) {
		return null;
	}
	const { language } = draw;
	const id = groupId(first.id);
	const latestStatus = stepStatus(latest, draw);
	let label = stepLabel(latest, draw);
	if (working) {
		const running = latestStatus === "running";
		if (draw.retry !== undefined) {
			label = t(language, "retrying", { error: draw.retry });
		} else if (!running || latest.part.type === "thinking") {
			label = t(language, "thinkingNow");
		} else {
			label = t(language, "runningTool", { name: label });
		}
	}
	const failedLast = !working && latestStatus === "error";
	const failed = steps.filter((step) => stepStatus(step, draw) === "error").length;
	const recap = working ? undefined : draw.recaps?.get(id);
	const counts = steps.length >= GROUP_MIN && (
		<span class="activity-counts">
			<span>{t(language, "stepCount", { count: steps.length })}</span>
			{failed > 0 && !(failedLast && failed === 1) && (
				<span class="text-destructive">{t(language, "stepsFailed", { count: failed })}</span>
			)}
		</span>
	);
	return (
		<details class="activity" id={id}>
			<summary>
				{working ? <Spinner /> : <ToolIcons steps={steps} />}
				{recap === undefined ? (
					<>
						<span class={working ? "activity-label label-shimmer" : "activity-label"}>{label}</span>
						{counts}
					</>
				) : (
					<span class="activity-recap">
						{recap}
						{counts}
					</span>
				)}
				{failedLast && <ErrorBadge language={language} />}
				<ChevronRightIcon />
			</summary>
			<div class="activity-steps">
				{steps.length < GROUP_MIN ? (
					<StepBody step={latest} draw={draw} />
				) : (
					steps.map((step) => <StepRow step={step} draw={draw} working={working} />)
				)}
			</div>
		</details>
	);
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
function drawItems(items: readonly Item[], draw: Draw, working = false): Child[] {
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
function trailingSteps(items: readonly Item[]): StepItem[] {
	const trailing: StepItem[] = [];
	for (const item of items.toReversed()) {
		if (!isStepItem(item)) {
			break;
		}
		trailing.unshift(item);
	}
	return trailing;
}

function Divider({ label }: { label: string }) {
	return (
		<div class="flex items-center gap-3 text-xs text-muted-foreground">
			<hr class="flex-1" />
			<span>{label}</span>
			<hr class="flex-1" />
		</div>
	);
}

/**
 * The line where a conversation goes on with another entry of MODELS: the entry's name, the owner's own words, and who
 * picked it when that is someone else than the reader, as a message of theirs names them.
 */
function modelSwitchLabel(data: ModelSwitch, authors: Authors | undefined, language: Language): string {
	const person = data.by === undefined ? undefined : authorName(authors, data.by);
	return person === undefined
		? t(language, "modelSwitched", { entry: data.entry })
		: t(language, "modelSwitchedBy", { entry: data.entry, person: person.name });
}

/** The model's tool calls by id, so a card's answer names the step as its card did, from the call's arguments. */
function toolCalls(entries: readonly EntryRecord[]): Map<string, ToolCall> {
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

function toolResults(entries: readonly EntryRecord[], language: Language): Map<string, ToolResult> {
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
type Turn = {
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

const newTurn = (since?: number): Turn => ({ since, items: [], text: [], web: [] });

/**
 * A turn's entry as items: a response's parts and alert, or a notice. Anything else adds nothing: a map or a file
 * shows where its call is, from the result `draw` finds. `calls` holds the ids of the calls that failed or are held.
 */
function addToTurn(turn: Turn, entry: EntryRecord, language: Language, calls: CallStates) {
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
function pagesOf(turn: Turn, draw: Draw, writing: readonly string[] = []): TurnPages {
	const calls = turn.web.flatMap((call) => {
		const result = draw.results.get(call.id);
		return result === undefined || result.isError ? [] : [{ name: call.name, result: result.text }];
	});
	return turnPages([...turn.text, ...writing].join("\n\n"), calls);
}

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

/** The person's answers to question cards, by the call that asked. */
function answersByCall(entries: readonly EntryRecord[]): Map<string, AnswerData> {
	const answers = new Map<string, AnswerData>();
	for (const entry of entries) {
		if (entry.kind === ANSWER) {
			const data = entry.data as AnswerData;
			answers.set(data.call, data);
		}
	}
	return answers;
}

/** The person's answers to requests to read the library, by the call that asked. */
function grantsByCall(entries: readonly EntryRecord[]): Map<string, GrantData> {
	const grants = new Map<string, GrantData>();
	for (const entry of entries) {
		if (entry.kind === GRANT) {
			const data = entry.data as GrantData;
			grants.set(data.call, data);
		}
	}
	return grants;
}

/** The decisions on proposed changes to the calendar, by the call that proposed. */
function calendarsByCall(entries: readonly EntryRecord[]): Map<string, CalendarAnswerData> {
	const decisions = new Map<string, CalendarAnswerData>();
	for (const entry of entries) {
		if (entry.kind === CALENDAR_ANSWER) {
			const data = entry.data as CalendarAnswerData;
			decisions.set(data.call, data);
		}
	}
	return decisions;
}

/** The decisions on proposed schedules, by the call that proposed. */
function schedulingsByCall(entries: readonly EntryRecord[]): Map<string, SchedulingData> {
	const decisions = new Map<string, SchedulingData>();
	for (const entry of entries) {
		if (entry.kind === SCHEDULING) {
			const data = entry.data as SchedulingData;
			decisions.set(data.call, data);
		}
	}
	return decisions;
}

/** The tools a request made after one of them could have been steered by what they brought back: MCP servers'. */
const OUTSIDE_TOOLS = "mcp__";

/**
 * The requests to read the library and the proposed changes to the calendar made after the conversation called a web or
 * maps tool, by call id. A call held for approval did not run, so it called nothing.
 */
function requestsAfterWeb(entries: readonly EntryRecord[], calls: CallStates): Set<string> {
	const { failed } = calls;
	const after = new Set<string>();
	let web = false;
	for (const entry of entries) {
		for (const part of firstMessage(entry, "assistant")?.content ?? []) {
			if (part.type !== "toolCall") {
				continue;
			}
			if (
				(isGrantRequest(part, failed) || isCalendarProposal(part, failed) || isScheduleProposal(part, failed)) &&
				web
			) {
				after.add(part.id);
			}
			if (part.name.startsWith(OUTSIDE_TOOLS) && !isHeld(part, calls)) {
				web = true;
			}
		}
	}
	return after;
}

/**
 * The question cards that still take an answer, by call id: those shown since the person's last message, their call
 * answered without error. Writing something else instead closes them, as an answer does. Requests to read the library
 * and proposed changes to the calendar are cards too, and are among them.
 */
function openQuestions(entries: readonly EntryRecord[], calls: CallStates): Set<string> {
	const open = new Set<string>();
	const shown = new Set<string>();
	for (const entry of entries.toReversed()) {
		if (isMessageEntry(entry)) {
			break;
		}
		const result = firstMessage(entry, "toolResult");
		if (result !== undefined && !result.isError) {
			shown.add(result.toolCallId);
		}
		for (const part of firstMessage(entry, "assistant")?.content ?? []) {
			if (isCard(part, calls) && shown.has(part.id)) {
				open.add(part.id);
			}
		}
	}
	return open;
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

/** A note an answer changed, as its chip shows it: the first call that changed it, and the revisions around its calls. */
type Receipt = { call: string; title: string; edit?: EditRevisions };

/**
 * What an answer saved, at its end: a chip for each note its steps changed, in the order first changed, which opens the
 * note in the panel (app/panel.js opens every `/notes/<id>` link there). A failed edit changed nothing and has none.
 */
function NoteReceipts({ items, draw }: { items: readonly Item[]; draw: Draw }) {
	const notes = new Map<number, Receipt>();
	for (const item of items) {
		if (item.kind !== "step" || item.part.type !== "toolCall" || item.part.name !== NOTE_EDIT_TOOL) {
			continue;
		}
		const result = draw.results.get(item.part.id);
		const note = (result?.details as Partial<NoteDetails> | undefined)?.note;
		if (result === undefined || result.isError || typeof note?.id !== "number" || typeof note.title !== "string") {
			continue;
		}
		const revisions = editRevisionsOf(result.details);
		const was = notes.get(note.id);
		if (was === undefined) {
			notes.set(note.id, { call: item.part.id, title: note.title, edit: revisions });
		} else {
			// The chip undoes all its calls, from the first's before to the last's after, unless one cannot be undone.
			was.title = note.title;
			was.edit =
				was.edit === undefined || revisions === undefined ? undefined : { ...was.edit, after: revisions.after };
		}
	}
	if (notes.size === 0) {
		return null;
	}
	return (
		<p class="receipts">
			{[...notes].map(([id, receipt]) => (
				<NoteReceipt id={id} receipt={receipt} draw={draw} />
			))}
		</p>
	);
}

/**
 * One note's chip: "Saved to" with Undo, which asks first once the note changed since, or "Undone in" with Redo, read
 * from what the note holds now (`editState`). Without its versions, or for an edit that cannot be undone, the chip only
 * opens the note. A note of the reader's own the answer started, a topic's, has Give to the family too, which asks as
 * the Notes page does: the reader sees only their own notes and the family's (`notesFor`), so one with an owner is
 * theirs, and the server checks it all again.
 */
function NoteReceipt({ id, receipt, draw }: { id: number; receipt: Receipt; draw: Draw }) {
	const { language } = draw;
	const note = draw.notes?.notes.find((candidate) => candidate.id === id);
	const versions = draw.versions?.get(id);
	const state =
		receipt.edit === undefined || versions === undefined || draw.conversation === undefined
			? undefined
			: editState(note, versions, receipt.edit);
	const { title } = receipt;
	const values =
		state === undefined || note === undefined || receipt.edit === undefined
			? undefined
			: {
					action: state === "undone" ? "redo" : "undo",
					...(receipt.edit.before === undefined ? {} : { before: String(receipt.edit.before) }),
					after: String(receipt.edit.after),
					seen: String(note.revision),
				};
	const giving =
		note !== undefined &&
		draw.conversation !== undefined &&
		receipt.edit !== undefined &&
		receipt.edit.before === undefined &&
		note.owner !== undefined &&
		note.project !== true &&
		note.state !== "trashed";
	return (
		<span class="receipt" id={`receipt-${receipt.call}`} data-state={state}>
			<a class="receipt-link" href={notePath(id)}>
				<NotebookIcon />
				<span class="receipt-text">{t(language, state === "undone" ? "undoneInNote" : "savedToNote", { title })}</span>
			</a>
			{values !== undefined && (
				<button
					type="button"
					class="receipt-action"
					hx-post={`/c/${draw.conversation}/notes/${id}/undo`}
					hx-vals={JSON.stringify(values)}
					hx-swap="none"
					{...(state === "changed"
						? {
								"hx-confirm": t(language, "noteUndoQuestion", { title }),
								"data-confirm-detail": t(
									language,
									receipt.edit?.before === undefined ? "noteUndoCreated" : "noteUndoChanged",
									{ title },
								),
								"data-confirm-label": t(language, "noteUndoConfirm"),
							}
						: {})}
				>
					{t(language, state === "undone" ? "noteRedo" : "noteUndo")}
				</button>
			)}
			{giving && (
				<button
					type="button"
					class="receipt-action"
					hx-post={`/c/${draw.conversation}/notes/${id}/share`}
					hx-vals={JSON.stringify({ seen: String(note.revision) })}
					hx-swap="none"
					hx-confirm={t(language, "shareNoteQuestion", { title: note.title })}
					data-confirm-label={t(language, "shareNoteConfirm")}
					data-confirm-variant="primary"
				>
					<UsersIcon />
					<span class="receipt-action-label">{t(language, "shareNote")}</span>
				</button>
			)}
		</span>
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
