// One turn of the assistant: its responses as items (what it wrote, its steps, its cards, what it showed), and the
// items as the page draws them. The transcript and the live part both draw their turns here.

import type { AssistantMessage, ImageContent, TextContent, ToolCall } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import type { Child } from "hono/jsx";
import { type Card, cardOf, isShown, isStep } from "../agent/messages.ts";
import { artifactOf, assetOf, assetsOf } from "../extensions/conversations/files.ts";
import {
	type CallStates,
	callStepId,
	firstMessage,
	isScreen,
	letRun,
	NOTICE,
	type NoticeData,
	noticeKey,
	ranCall,
	runsOf,
	stepId,
} from "../extensions/conversations/steps.ts";
import { SHOW_IMAGE_TOOL, SHOW_IMAGES_TOOL } from "../extensions/images/commons.ts";
import { MAP_TOOL, mapOf } from "../extensions/maps/map.ts";
import { excerptDetailsOf, SHOW_NOTE_TOOL } from "../extensions/notes/excerpt.ts";
import type { NotesData, NoteVersions } from "../extensions/notes/note-model.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { WEB_TOOLS } from "../shared/web.ts";
import { Activity, type StepDraw, type StepItem, type ToolResult } from "./activity.tsx";
import type { Answer } from "./answer-toolbar.tsx";
import { ScreenChip } from "./apps.tsx";
import { type Cards, drawCard } from "./cards.tsx";
import { ArtifactCard } from "./files.tsx";
import { CircleDollarSignIcon } from "./icons.tsx";
import { MapEmbed } from "./map.tsx";
import { type Marks, markdown } from "./markdown.ts";
import { modelErrorText } from "./model-error.ts";
import { NoteExcerpt } from "./note-excerpt.tsx";
import { Gallery, type GalleryPicture } from "./pictures.tsx";
import { type TurnPages, turnPages } from "./sources.tsx";

/**
 * One thing a turn shows, in order: what the assistant wrote, a step of its work, a card the person answers, a map,
 * pictures, a note or a file it shows (`shown`), a screen it opened, or an alert.
 */
export type Item =
	| StepItem
	| Card
	| { kind: "text"; text: string }
	| { kind: "shown"; call: ToolCall }
	| { kind: "screen"; call: ToolCall }
	| { kind: "alert"; node: Child; failed: boolean };

export const isStepItem = (item: Item): item is StepItem => item.kind === "step";

/** What a turn is drawn with, beside what its steps are. */
export type Draw = StepDraw & {
	/** The pages the turn's web tools returned that its answer's marks cite, numbered (`sources.tsx`). */
	marks?: Marks;
	/** What its cards are drawn with: only the transcript has it. */
	cards?: Cards;
	/** The browser key the maps are drawn with; without it there is no map to draw. */
	mapsKey?: string;
	/** The notes the reader sees, which the excerpts the assistant showed are drawn from, as they are now. */
	notes?: NotesData;
	/** The versions of the notes the answers changed, as the reader sees them, which say whether a change was undone. */
	versions?: NoteVersions;
};

function Markdown({ text, language, marks }: { text: string; language: Language; marks?: Marks }) {
	return <div class="md" dangerouslySetInnerHTML={{ __html: markdown(text, language, undefined, marks) }} />;
}

export function textOf(content: string | readonly (TextContent | ImageContent)[], language: Language): string {
	if (typeof content === "string") {
		return content;
	}
	return content.map((part) => (part.type === "text" ? part.text : t(language, "image"))).join("\n");
}

function StopAlert({ message, language }: { message: AssistantMessage; language: Language }) {
	return (
		<div class="alert" data-variant={message.stopReason === "error" ? "destructive" : undefined}>
			<section>
				{message.stopReason === "aborted"
					? t(language, "stopped")
					: t(language, "error", { message: modelErrorText(language, message.errorMessage) })}
			</section>
		</div>
	);
}

/**
 * A notice in its turn. A limit's is no error: calm, in the amber and with the $ of the line that warns of a
 * conversation's cost (`SpendWarning`), in the reader's language, and the owner's links to where they raise it.
 */
function NoticeAlert({ notice, language }: { notice: NoticeData; language: Language }) {
	if (notice.limit === undefined) {
		return (
			<div class="alert" data-variant="destructive">
				<section>{notice.text}</section>
			</div>
		);
	}
	const owner = notice.owner === true;
	return (
		<div class="alert" data-limit={notice.limit}>
			<CircleDollarSignIcon />
			<section>
				<p>{t(language, noticeKey(notice.limit, owner, notice.stopped === true))}</p>
				{owner && (
					<p>
						<a href="/usage">{t(language, "noticeUsageLink")}</a>
					</p>
				)}
			</section>
		</div>
	);
}

/** One part of a response as an item of its turn, or none for one that shows nothing; `id` is its step's. */
function itemOf(
	part: AssistantMessage["content"][number],
	id: string,
	calls: CallStates,
	streaming: boolean,
): Exclude<Item, { kind: "alert" }>[] {
	const card = cardOf(part, calls);
	if (card !== undefined) {
		return [card];
	}
	if (isShown(part, calls.failed)) {
		return [{ kind: "shown", call: part }];
	}
	if (isScreen(part, calls)) {
		return [{ kind: "screen", call: part }];
	}
	if (isStep(part, calls)) {
		return [{ kind: "step", id, part, streaming }];
	}
	return part.type === "text" && part.text.trim() !== "" ? [{ kind: "text", text: part.text }] : [];
}

/**
 * A response as the items of its turn, then the alert that says it stopped or failed. `calls` says which of its calls
 * failed, are held for approval or showed a screen. `streaming` marks the partial being written, whose last part is the
 * step still under way.
 */
export function itemsOf(message: AssistantMessage, language: Language, calls: CallStates, streaming = false): Item[] {
	const items: Item[] = [];
	for (const [index, part] of message.content.entries()) {
		const last = index === message.content.length - 1;
		items.push(...itemOf(part, stepId(message, index), calls, streaming && last));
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

/** One item other than a step, or `null` while it has nothing to show. */
function drawItem(item: Exclude<Item, StepItem>, draw: Draw): Child {
	switch (item.kind) {
		case "text":
			return <Markdown text={item.text} language={draw.language} marks={draw.marks} />;
		case "alert":
			return item.node;
		case "shown":
			return shownResult(item.call, draw);
		case "screen":
			return draw.conversation === undefined ? null : (
				<ScreenChip conversation={draw.conversation} call={item.call} labels={draw.labels} language={draw.language} />
			);
		default:
			return drawCard(item, draw);
	}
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
		if (first?.kind === "step") {
			const last = index === runs.length - 1;
			drawn.push(<Activity steps={run.filter(isStepItem)} draw={draw} working={working && last} />);
		} else if (first !== undefined) {
			drawn.push(drawItem(first, draw));
		}
	}
	endPictures();
	return drawn;
}

/** The steps at the end of a turn's items, after its last item of another kind: what a running turn is working on. */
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

/** What the calls answered, by call id. */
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

/** One turn: the answers since the person's last message or answer to a card, as items, with what its toolbar and its sources need. */
export type Turn = {
	/** When the person's message that opened it was taken up; a turn after a divider has none. */
	since?: number;
	items: Item[];
	text: string[];
	/** Its responses, once it has one. */
	answer?: Answer;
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
		turn.items.push({
			kind: "alert",
			node: <NoticeAlert notice={notice} language={language} />,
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
	turn.answer = { first: turn.answer?.first ?? message, last: message, entry: entry.id };
	for (const part of message.content) {
		if (part.type === "text" && part.text.trim() !== "") {
			turn.text.push(part.text);
		}
		// One the person was asked about brings its pages where it runs, under their answer (`turnUnder`).
		if (part.type === "toolCall" && part.name.startsWith(WEB_TOOLS) && !calls.held.has(part.id)) {
			turn.web.push(part);
		}
	}
}

/**
 * The turn that goes on under entry `entry`, the person's answer to a card, taken up `since`: it starts with the call
 * the answer let run, among `made`. `undefined` when it let none run that shows there.
 */
export function turnUnder(
	entry: EntryRecord,
	made: ReadonlyMap<string, ToolCall>,
	calls: CallStates,
	since?: number,
): Turn | undefined {
	const call = letRun(entry, made, calls);
	if (call === undefined) {
		return undefined;
	}
	const turn = newTurn(since);
	turn.items.push(...itemOf(call, callStepId(call.id), ranCall(call.id, calls), false));
	if (call.name.startsWith(WEB_TOOLS)) {
		turn.web.push(call);
	}
	return turn;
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
	return turnPages([...turn.text, ...writing], calls);
}
