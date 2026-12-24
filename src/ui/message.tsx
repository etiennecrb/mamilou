// The person's messages in the transcript, on the right: the bubble with who wrote it, its editor and the versions of
// it, the page's one menu for them, and its own copy of one on its way.

import type { ConversationId } from "@earendil-works/pi-durable";
import type { Child } from "hono/jsx";
import type { AnswerData } from "../agent/ask.ts";
import type { StoredFile } from "../agent/files.ts";
import type { VersionSlot } from "../agent/fork-model.ts";
import type { ModelSwitch, NoteChangeShown } from "../agent/message-model.ts";
import { nameOf, type PeopleData, pictureOf } from "../agent/people.ts";
import { type Language, type MessageKey, t } from "../i18n.ts";
import { AnswerLines } from "./ask.tsx";
import { MessageFiles } from "./files.tsx";
import { ChevronLeftIcon, ChevronRightIcon, CopyIcon, PencilIcon } from "./icons.tsx";
import { linkParts } from "./markdown.ts";
import { ActionsMenu } from "./menu.tsx";
import { PersonMark } from "./person.tsx";

/**
 * Who wrote a conversation's messages, for one reader: the reader, the conversation's owner, whose are the messages
 * that name nobody, and everyone's names and pictures. A message someone else wrote shows them above it.
 */
export type Authors = { viewer: string; owner: string; people: PeopleData };

/** Who wrote a message, above it: their name, and their picture when they have one. */
type Author = { name: string; picture?: string };

/** Who to show above a message by `by` (the owner when it names nobody), or nobody for the reader's own. */
export function authorName(authors: Authors | undefined, by: string | undefined): Author | undefined {
	if (authors === undefined) {
		return undefined;
	}
	const email = by ?? authors.owner;
	if (email === authors.viewer) {
		return undefined;
	}
	return { name: nameOf(authors.people, email), picture: pictureOf(authors.people, email) };
}

/**
 * The line where a conversation goes on with another entry of MODELS: the entry's name, the owner's own words, and who
 * picked it when that is someone else than the reader, as a message of theirs names them.
 */
export function modelSwitchLabel(data: ModelSwitch, authors: Authors | undefined, language: Language): string {
	const person = data.by === undefined ? undefined : authorName(authors, data.by);
	return person === undefined
		? t(language, "modelSwitched", { entry: data.entry })
		: t(language, "modelSwitchedBy", { entry: data.entry, person: person.name });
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
 * A note's change in a few words: its title, then its boxes ticked and unticked and its lines changed, or "changed".
 */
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

/** How a queued message waits: for the answer to end (`followUp`), or for the agent's next step (`steer`). */
export type Waiting = "followUp" | "steer";

/** What the bubble and what goes around it are in, dimmed while the message waits. */
const messageClass = (queued: Waiting | undefined) =>
	`own-message flex flex-col items-end gap-2 ${queued === undefined ? "" : "opacity-60"}`;

/** How a queued message waits, in its bubble: `under` what it says, when it says anything. */
function WaitingLine({ queued, under, language }: { queued: Waiting; under: boolean; language: Language }) {
	return (
		<div class={under ? "mt-1 text-xs opacity-80" : "text-xs opacity-80"}>
			{t(language, queued === "steer" ? "queuedSteer" : "queued")}
		</div>
	);
}

/**
 * A message sent where the person would have written, a schedule's or an app's screen's: its text, under a line that
 * says whose it is, after its icon.
 */
export function RelayedBubble({
	icon,
	from,
	text,
	queued,
	language,
}: {
	icon: Child;
	from: string;
	text: string;
	queued?: Waiting;
	language: Language;
}) {
	return (
		<div class={messageClass(queued)}>
			<div class="message-author">
				{icon}
				{from}
			</div>
			<div class="bubble-own scheduled-prompt">
				{text}
				{queued !== undefined && <WaitingLine queued={queued} under language={language} />}
			</div>
		</div>
	);
}

/**
 * A message from the person reading, on the right, under the files it came with: its text, or an answer to a question
 * card (`answer`). A message of files alone has no bubble. `own-message` marks the whole of it, files included:
 * app/transcript.js follows a new one only until it reaches the top. The request ID it was sent with lets the page tell
 * it is the one it showed as pending (`PendingMessageTemplate`).
 */
export function OwnBubble({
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
	/** How it waits, while it is in the queue. */
	queued?: Waiting;
	/** The request ID the reader sent it with: on their own messages only. */
	requestId?: string;
	/** Who wrote it, when it is not the reader: someone in a conversation shared with the family. */
	author?: Author;
	/** The notes changed meanwhile that it told the model of, said above it: what the model was told, in counts. */
	since?: readonly NoteChangeShown[];
	/** Where the reader sends a version of it, when it is theirs to edit. */
	edit?: string;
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
			class={messageClass(queued)}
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
			{(said || queued) && (
				<div class="bubble-own" data-hold={held || undefined} data-text={held ? text : undefined}>
					{answer !== undefined && <AnswerLines data={answer} language={language} />}
					{text !== "" && <OwnText text={text} />}
					{queued !== undefined && <WaitingLine queued={queued} under={said} language={language} />}
				</div>
			)}
			{edit !== undefined && <MessageEditor post={edit} text={text} files={files.length > 0} language={language} />}
			<MessageToolbar editable={edit !== undefined} slot={slot} held={held} language={language} />
		</div>
	);
}

/** Under a message: the arrows to its other versions, its pencil, and the button a held one opens its menu from. */
function MessageToolbar({
	editable,
	slot,
	held,
	language,
}: {
	editable: boolean;
	slot?: VersionSlot;
	held: boolean;
	language: Language;
}) {
	if (!editable && slot === undefined && !held) {
		return null;
	}
	return (
		<div class="message-toolbar">
			{slot !== undefined && <VersionArrows slot={slot} language={language} />}
			{editable && (
				<button
					class="btn"
					data-variant="ghost"
					data-size="icon-sm"
					type="button"
					data-edit-open
					data-at-rest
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
	);
}

/**
 * A message's editor, in place of its bubble while it is open (`public/app/messages.js` opens it, and
 * `public/app/morph.js` keeps it open and what is typed in it through the transcript's updates). Sending it makes a
 * version of the thread from there.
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
 * The page's one menu for the reader's messages, beside the transcript rather than in each message, which every
 * snapshot would morph: a touch screen opens it by holding a message, and a screen reader from the message's button.
 * app/messages.js fills it for the message it opens on, to copy it, and to open its editor when the message has one.
 */
export function MessageMenu({ language }: { language: Language }) {
	return (
		<ActionsMenu
			id="message-actions"
			menu="message-menu"
			label={t(language, "messageActions")}
			class="held-menu message-menu"
		>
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
export function PendingMessageTemplate() {
	return (
		<template id="pending-message">
			<div class="own-message flex flex-col items-end gap-2 opacity-60">
				<ul class="message-files" data-pending-files />
				<div class="bubble-own">
					<div class="whitespace-pre-wrap break-words" data-pending-text />
				</div>
			</div>
		</template>
	);
}
