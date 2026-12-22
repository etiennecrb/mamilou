// The committed transcript: the person's messages, the dividers and the assistant's turns, in order.

import type { ConversationView, EntryRecord, LiveState } from "@earendil-works/pi-durable";
import type { Child } from "hono/jsx";
import type { PageView } from "../agent/fork-model.ts";
import type { LibraryData } from "../agent/library.ts";
import { isMessageEntry, MESSAGE, type MessageData } from "../agent/message-model.ts";
import type { ModelPicker } from "../agent/model-choice.ts";
import type { NotesData, NoteVersions } from "../agent/note-model.ts";
import { RECAP, type RecapData } from "../agent/recap.ts";
import { type CallStates, callStates, firstMessage, retriedErrors } from "../agent/steps.ts";
import type { ToolLabels } from "../agent/tool-labels.ts";
import type { RequestIds } from "../agent/transcript.ts";
import { type Language, t } from "../i18n.ts";
import { AnswerToolbar, FailedRetry, type Retry } from "./answer-toolbar.tsx";
import { cardsOf } from "./cards.tsx";
import { libraryPaths } from "./library.tsx";
import { type Authors, authorName, modelSwitchLabel, OwnBubble } from "./message.tsx";
import { NoteReceipts } from "./receipts.tsx";
import { type SentDraw, sentBubble } from "./sent.tsx";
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
	/** The time now, which a proposed schedule's next runs count from; the clock's when absent. */
	now?: number;
	/** The entries of MODELS, and the one the conversation answers with, which a new schedule's card offers. */
	model?: ModelPicker;
};

/**
 * The committed transcript. Re-rendered when an entry is added, and when a run starts or ends: while a turn runs, its
 * trailing steps are drawn by the live part instead, with the step under way, so they show as one group rather than
 * split between here and there; they come back here when the run ends.
 */
export function Entries(props: EntriesProps) {
	const { view, timeZone } = props;
	const calls = callStates(view.entries);
	const draw = drawOf(props, calls);
	const blocks = blocksOf(props, draw, calls);
	const page = `/c/${view.conversation.id}`;
	const busy = isBusy(view);
	const last = blocks.at(-1);
	const nodes = blocks.map((block) => {
		if (block.kind === "node") {
			return block.node;
		}
		const asked = view.forks?.retry;
		return drawTurn(block.turn, draw, {
			running: busy && block === last,
			retry: asked !== undefined && !busy && block === last ? { post: `${page}/retry`, entry: asked } : undefined,
			branch: view.forks?.branch === true && !busy ? `${page}/branch` : undefined,
			timeZone,
		});
	});
	if (nodes.every((node) => node === null)) {
		return <div class="space-y-5" data-empty="true" />;
	}
	return (
		<div class="space-y-5" data-empty="false">
			{nodes}
		</div>
	);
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

/** A piece of the transcript: a message or a divider, drawn, or a turn, drawn once it is whole. */
type Block = { kind: "node"; node: Child } | { kind: "turn"; turn: Turn };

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
	};
	const blocks: Block[] = [];
	const add = (...nodes: Child[]) => blocks.push(...nodes.map((node) => ({ kind: "node" as const, node })));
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
		if (isMessageEntry(entry)) {
			turn = undefined;
			messageAt = firstMessage(entry, "user")?.timestamp;
			add(...messageNodes(entry, props, draw, sent));
		} else if (entry.kind === "pi.reset") {
			turn = undefined;
			add(<Divider label={t(language, "newTopic")} />);
		} else {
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
	summarized(isBusy(view) && turn !== undefined && turn === cut?.turn);
	return blocks;
}

/** A message of the person, or what was sent for them, under a divider when it went out on another entry of MODELS. */
function messageNodes(entry: EntryRecord, props: EntriesProps, draw: Draw, sent: SentDraw): Child[] {
	const { authors, language } = props;
	if (entry.kind === MESSAGE) {
		const { model } = entry.data as MessageData;
		const bubble = typedBubble(entry, props, draw);
		return model === undefined ? [bubble] : [<Divider label={modelSwitchLabel(model, authors, language)} />, bubble];
	}
	const bubble = sentBubble(entry, sent);
	if (bubble !== undefined) {
		return [bubble];
	}
	// Pi's own message, which names nobody.
	const message = firstMessage(entry, "user");
	return message === undefined
		? []
		: [
				<OwnBubble
					text={textOf(message.content, language)}
					author={authorName(authors, undefined)}
					language={language}
				/>,
			];
}

/** A message typed in the composer; one of the reader's own has its request ID, and its editor while no turn runs. */
function typedBubble(entry: EntryRecord, { view, authors, requests, language }: EntriesProps, draw: Draw): Child {
	const data = entry.data as MessageData;
	const conversation = view.conversation.id;
	const author = authorName(authors, data.by);
	const own = author === undefined;
	const editable = own && view.forks?.edit === true && !isBusy(view);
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
			entry={entry.id}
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
 * A turn, with what comes under its answer once it is written: what it saved, its pages and its toolbar. `null` while
 * it has nothing to show.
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
		/** Where a branch from its answer is made, when the reader may make one and no run goes. */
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
			{answer === undefined && retry !== undefined && failedLast(turn) && (
				<FailedRetry retry={retry} language={language} />
			)}
			{answer !== undefined && (
				<>
					<NoteReceipts items={turn.items} draw={draw} />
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
