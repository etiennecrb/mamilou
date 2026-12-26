// The committed transcript: the person's messages, the dividers and the assistant's turns, in order.

import type { ConversationView, EntryRecord } from "@earendil-works/pi-durable";
import { raw } from "hono/html";
import type { Child } from "hono/jsx";
import { isBusy, keptIn, openCardsIn, waitingDetails } from "../agent/open-cards.ts";
import type { ToolLabels } from "../agent/tool-labels.ts";
import type { PageView } from "../extensions/conversations/fork-model.ts";
import { cardAnswerOf, MESSAGE, type MessageData, startsTurn } from "../extensions/conversations/message-model.ts";
import type { ModelPicker } from "../extensions/conversations/model-choice.ts";
import { RECAP, type RecapData } from "../extensions/conversations/recap.ts";
import {
	type CallStates,
	callStates,
	firstMessage,
	retriedErrors,
	toolCalls,
} from "../extensions/conversations/steps.ts";
import type { RequestIds } from "../extensions/conversations/transcript.ts";
import type { LibraryData } from "../extensions/library/library.ts";
import type { NotesData, NoteVersions } from "../extensions/notes/note-model.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { AnswerToolbar, FailedRetry, type Retry } from "./answer-toolbar.tsx";
import { cardState, cardsOf } from "./cards.tsx";
import { libraryPaths } from "./library.tsx";
import { type Authors, authorName, modelSwitchLabel, OwnBubble } from "./message.tsx";
import { etagOf, htmlOf } from "./parts.tsx";
import { NoteReceipts } from "./receipts.tsx";
import { plainBubble, type SentDraw, sentBubble } from "./sent.tsx";
import { AnswerSources } from "./sources.tsx";
import {
	addToTurn,
	Divider,
	type Draw,
	drawItems,
	newTurn,
	pagesOf,
	type Turn,
	toolResults,
	trailingSteps,
	turnUnder,
} from "./turn.tsx";

type EntriesProps = {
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
	/** The time now, which a proposed routine's next runs count from; the clock's when absent. */
	now?: number;
	/** The entries of MODELS, and the one the conversation answers with, which a new routine's card offers. */
	model?: ModelPicker;
};

/**
 * A block of the transcript as the page holds it, one element: a message, a divider or a turn, with the id it keeps as
 * it grows, and the ETag of what it holds now. Its `place` is what a page has of it that gets it later.
 */
export type TranscriptBlock = { id: string; etag: string; html: string; place: string };

/**
 * The committed transcript's blocks. Drawn again when an entry is added, and when a run starts or ends: while a turn
 * runs, its trailing steps are drawn by the live part instead, with the step under way, so they show as one group
 * rather than split between here and there; they come back here when the run ends. A block says nothing of the others,
 * or of a run they have no part in, so that only those that did change have another ETag: what no one may do while a run
 * goes on, the page hides (the CSS). Before the `last` ones, only their places are drawn.
 */
export function transcriptBlocks(props: EntriesProps, last = Number.POSITIVE_INFINITY): TranscriptBlock[] {
	const { view, timeZone } = props;
	const calls = callStates(view.entries, waitingDetails(view));
	const draw = drawOf(props, calls);
	const blocks = blocksOf(props, draw, calls);
	const page = `/c/${view.conversation.id}`;
	const busy = isBusy(view);
	const newest = blocks.at(-1);
	return blocks.flatMap((block, index) => {
		if (block.kind === "divider") {
			return named(block.id, block.node);
		}
		const place = `<div id="${block.id}" class="${block.kind === "turn" ? "turn" : "own-message"}"></div>`;
		if (index < blocks.length - last) {
			return [{ id: block.id, etag: "", html: place, place }];
		}
		if (block.kind !== "turn") {
			return named(block.id, block.node, place);
		}
		const asked = view.forks?.retry;
		const turn = drawTurn(block.turn, draw, {
			running: busy && block === newest,
			retry: asked !== undefined && !busy && block === newest ? { post: `${page}/retry`, entry: asked } : undefined,
			branch: view.forks?.branch === true ? `${page}/branch` : undefined,
			timeZone,
		});
		return named(block.id, turn, place);
	});
}

/** `node`, one element, as the block that goes by `id`; none when it draws nothing. Without a `place`, it is its own. */
function named(id: string, node: Child, place?: string): TranscriptBlock[] {
	const html = htmlOf(node);
	const [tag] = /^<[a-z]+/.exec(html) ?? [];
	if (tag === undefined) {
		return [];
	}
	const etag = etagOf(`${id} ${html}`);
	const drawn = `${tag} id="${id}" data-etag="${etag}"${html.slice(tag.length)}`;
	return [{ id, etag, html: drawn, place: place ?? drawn }];
}

/**
 * The whole transcript, of `blocks`. One whose ETag is in `shown`, which the page shows already, is an empty element
 * with its names alone, and one not `drawn` yet its place: the page leaves its own as it is (`public/app/morph.js`).
 */
export function transcriptOf(
	blocks: readonly TranscriptBlock[],
	shown?: ReadonlySet<string>,
	drawn: ReadonlySet<TranscriptBlock> = new Set(blocks),
): string {
	const parts = blocks.map((block) => {
		if (shown?.has(block.etag)) {
			return `<div id="${block.id}" data-etag="${block.etag}"></div>`;
		}
		return drawn.has(block) ? block.html : block.place;
	});
	return `<div class="transcript" data-empty="${blocks.length === 0}">${parts.join("")}</div>`;
}

/** How many of a transcript's last blocks its page opens with: some screens' worth. */
const OPENING = 20;

/**
 * The committed transcript, as its page opens: at its end, so with its last blocks only, and the places of those
 * before, which its stream then brings. A conversation opens as fast however long it is.
 */
export function Entries(props: EntriesProps) {
	return raw(transcriptOf(transcriptBlocks(props, OPENING)));
}

/** What the transcript's turns are drawn with. */
function drawOf(props: EntriesProps, calls: CallStates): Draw {
	const { view, language } = props;
	const { entries } = view;
	const conversation = view.conversation.id;
	return {
		language,
		labels: props.labels,
		results: toolResults(entries, language),
		recaps: recapsOf(entries),
		conversation,
		removed: new Set(props.removed),
		cards: cardsOf(entries, calls, {
			conversation,
			files: libraryPaths(props.library),
			timeZone: props.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
			now: props.now ?? Date.now(),
			models: props.model,
			waiting: waitingDetails(view),
			waits: openCardsIn(keptIn(view)),
		}),
		mapsKey: props.mapsKey,
		notes: props.notes,
		versions: props.versions,
	};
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

/**
 * A piece of the transcript: a message or a divider, or a turn, which is drawn once it is whole. Its id is of the entry
 * it is, or of the first one of the turn.
 */
type Block = { id: string } & ({ kind: "message" | "divider"; node: Child } | { kind: "turn"; turn: Turn });

/** The transcript as messages, dividers and turns, in order. */
function blocksOf(props: EntriesProps, draw: Draw, calls: CallStates): Block[] {
	const { view, language } = props;
	const hidden = retriedErrors(view.entries);
	const sent: SentDraw = {
		language,
		labels: props.labels,
		authors: props.authors,
		files: libraryPaths(props.library),
		asked: toolCalls(view.entries),
		card: (id) => cardState(id, draw),
	};
	const blocks: Block[] = [];
	let turn: Turn | undefined;
	// When the person's last message was taken up: the work it asked for is timed from there, past any divider.
	let messageAt: number | undefined;
	// A summary's divider waits for the entries after it: a compaction can cut a turn, which then stays one turn, drawn
	// after the divider, as it was drawn before the compaction.
	let cut: { id: string; at: number; turn: Turn | undefined; items: number } | undefined;
	const summarized = (inTurn: boolean) => {
		if (cut === undefined) {
			return;
		}
		const at = inTurn ? blocks.findIndex((block) => block.kind === "turn" && block.turn === cut?.turn) : cut.at;
		blocks.splice(at, 0, { id: cut.id, kind: "divider", node: <Divider label={t(language, "summarized")} /> });
		cut = undefined;
	};
	for (const entry of view.entries) {
		if (hidden.has(entry)) {
			continue;
		}
		if (entry.kind === "pi.compaction") {
			summarized(false);
			cut = { id: dividerId(entry), at: blocks.length, turn, items: turn?.items.length ?? 0 };
			continue;
		}
		if (startsTurn(entry)) {
			messageAt = firstMessage(entry, "user")?.timestamp ?? answeredAt(entry);
			blocks.push(...messageNodes(entry, props, draw, sent));
			turn = turnUnder(entry, sent.asked, calls, messageAt);
			if (turn !== undefined) {
				blocks.push({ id: `turn-${entry.id}`, kind: "turn", turn });
			}
		} else if (entry.kind === "pi.reset") {
			turn = undefined;
			blocks.push({ id: dividerId(entry), kind: "divider", node: <Divider label={t(language, "newTopic")} /> });
		} else {
			if (turn === undefined) {
				turn = newTurn(messageAt);
				blocks.push({ id: `turn-${entry.id}`, kind: "turn", turn });
			}
			addToTurn(turn, entry, language, calls);
		}
		// The divider goes before the turn the entry went on with, once it shows something, else where the cut was.
		if (cut !== undefined && (turn !== cut.turn || turn === undefined || turn.items.length > cut.items)) {
			summarized(turn !== undefined && turn === cut.turn);
		}
	}
	// A run goes on with the turn the cut was in.
	summarized(isBusy(view) && turn !== undefined && turn === cut?.turn);
	return blocks;
}

/** When a card was answered, as the line that says so keeps it. */
function answeredAt(entry: EntryRecord): number | undefined {
	const { at } = (entry.data ?? {}) as { at?: unknown };
	return cardAnswerOf(entry) !== undefined && typeof at === "number" ? at : undefined;
}

/** The id of the divider that `entry` is, or that shows above it. */
const dividerId = (entry: EntryRecord) => `divider-${entry.id}`;

/** A message of the person, or what was sent for them, under a divider when it went out on another entry of MODELS. */
function messageNodes(entry: EntryRecord, props: EntriesProps, draw: Draw, sent: SentDraw): Block[] {
	const { authors, language } = props;
	const message = (node: Child): Block => ({ id: `message-${entry.id}`, kind: "message", node });
	if (entry.kind === MESSAGE) {
		const { model } = entry.data as MessageData;
		const bubble = message(typedBubble(entry, props, draw));
		if (model === undefined) {
			return [bubble];
		}
		const divider = <Divider label={modelSwitchLabel(model, authors, language)} />;
		return [{ id: dividerId(entry), kind: "divider", node: divider }, bubble];
	}
	const said = firstMessage(entry, "user");
	const bubble = sentBubble(entry, sent) ?? (said === undefined ? undefined : plainBubble(said.content, sent));
	return bubble === undefined ? [] : [message(bubble)];
}

/** A message typed in the composer; one of the reader's own has its request ID, and its editor. */
function typedBubble(entry: EntryRecord, { view, authors, requests, language }: EntriesProps, draw: Draw): Child {
	const data = entry.data as MessageData;
	const conversation = view.conversation.id;
	const author = authorName(authors, data.by);
	const own = author === undefined;
	const editable = own && view.forks?.edit === true;
	return (
		<OwnBubble
			text={data.text}
			files={data.files}
			removed={draw.removed}
			conversation={conversation}
			author={author}
			requestId={own ? requests?.entries.get(entry.id) : undefined}
			since={data.since}
			edit={editable ? `/c/${conversation}/messages/${entry.id}/edit` : undefined}
			slot={view.forks?.versions?.[entry.id]}
			placed
			language={language}
		/>
	);
}

/** Whether a turn ended on an error or on the notice that its message got no answer. */
function failedLast({ items }: Turn): boolean {
	const last = items.at(-1);
	// A turn the reader stopped did not fail: a notice after it is about a queued message withdrawn with it, not the
	// last one.
	return last?.kind === "alert" && last.failed && !items.some((item) => item.kind === "alert" && !item.failed);
}

/**
 * A turn, with what comes under it once it is over: what it saved, and under an answer, its pages and its toolbar.
 * `null` while it has nothing to show.
 */
function drawTurn(
	turn: Turn,
	draw: Draw,
	{
		running,
		retry,
		branch,
		timeZone,
	}: {
		/** Whether a run is still answering it: its trailing steps are then the live part's, and nothing comes under it. */
		running: boolean;
		/**
		 * Where its message is asked again, for the last turn, when the reader may and no run goes: from under its answer,
		 * or, when it failed before writing one, from under its error.
		 */
		retry?: Retry;
		/** Where a branch from its answer is made, when the reader may make one. */
		branch?: string;
		timeZone?: string;
	},
): Child {
	const { language } = draw;
	const shown = running ? turn.items.slice(0, turn.items.length - trailingSteps(turn.items).length) : turn.items;
	const [firstWeb] = turn.web;
	const pages = firstWeb === undefined ? undefined : pagesOf(turn, draw);
	const drawn = drawItems(shown, { ...draw, marks: pages?.marks });
	if (drawn.every((node) => node === null)) {
		return null;
	}
	const answer = running || turn.text.length === 0 ? undefined : turn.answer;
	return (
		<div class="turn space-y-3">
			{drawn}
			{!running && <NoteReceipts items={turn.items} draw={draw} />}
			{answer === undefined && retry !== undefined && failedLast(turn) && (
				<FailedRetry retry={retry} language={language} />
			)}
			{answer !== undefined && (
				<>
					{firstWeb !== undefined && pages !== undefined && (
						<AnswerSources id={firstWeb.id} pages={pages} language={language} />
					)}
					<AnswerToolbar
						answer={answer}
						text={turn.text.join("\n\n")}
						since={turn.since}
						retry={retry}
						branch={branch}
						language={language}
						timeZone={timeZone}
					/>
				</>
			)}
		</div>
	);
}

/**
 * Signature of the transcript, to send it again only when it changed: when an entry is added, and when a run starts
 * or ends, which moves the running turn's trailing steps between the transcript and the live part, and when a card of
 * its turn opens or closes.
 */
export function entriesKey(view: ConversationView): string {
	const open = [...openCardsIn(keptIn(view))].join(",");
	return `${view.entries.length}:${view.entries.at(-1)?.id ?? ""}:${isBusy(view) ? "busy" : "idle"}:${open}`;
}
