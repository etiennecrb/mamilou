// What keeps an open page live: streams of whole snapshots of its HTML, sent as what is stored changes.

import { Duplex } from "node:stream";
import { constants, createBrotliCompress, createGzip } from "node:zlib";
import type { Conversation, ConversationView } from "@earendil-works/pi-durable";
import type { Context } from "hono";
import { type SSEStreamingApi, streamSSE } from "hono/streaming";
import { parseAccept } from "hono/utils/accept";
import { context } from "../agent/agent.ts";
import { isBusy, withAsked } from "../agent/open-cards.ts";
import type { ToolLabels } from "../agent/tool-labels.ts";
import { config } from "../config.ts";
import type { AskedState } from "../extensions/approvals/cards.ts";
import { NotYours } from "../extensions/conversations/conversations.ts";
import type { ForkMarks } from "../extensions/conversations/fork-model.ts";
import type { ModelPicker } from "../extensions/conversations/model-choice.ts";
import { inboxOf, type RequestIds, viewState, wholeView } from "../extensions/conversations/transcript.ts";
import type { PanelContext } from "../extensions/library/librarian.ts";
import type { LibraryData } from "../extensions/library/library.ts";
import { shownNotes } from "../extensions/notes/excerpt.ts";
import type { NotesData, NoteVersions } from "../extensions/notes/note-model.ts";
import { editsIn } from "../extensions/notes/notes.ts";
import type { Language } from "../shared/language.ts";
import { entriesKey, type TranscriptBlock, transcriptBlocks, transcriptOf } from "../ui/chat.tsx";
import { Live } from "../ui/live.tsx";
import type { Authors } from "../ui/message.tsx";
import { PanelBody, PanelCount, panelOf } from "../ui/panel-overview.tsx";
import { etagOf } from "../ui/parts.tsx";
import { assetVersion } from "./assets.ts";

/** How often the page is updated while an answer streams in. Pi Durable commits partials every 100 ms. */
const FRAME_MS = 100;
/** Comment sent on idle streams, so proxies (about 100 s) and mobile networks keep them open. */
const KEEPALIVE_MS = 20_000;

/** What a page says it shows as it connects: the ETag of each part of it, and those of its transcript's blocks. */
type Shown = ReadonlyMap<string, string>;

/** What a stream's body sets up with: its one chain of sends, and what to undo when the stream ends. */
type Frames = {
	/** Runs `send` after every send before it, unless the browser went meanwhile; a failure ends the stream. */
	run(send: () => Promise<void>): Promise<void>;
	/**
	 * A listener that runs `send` on the same chain at most once per FRAME_MS, so a burst of commits costs one frame and
	 * the last one sent is always the newest. One `send` waits its turn at most: a browser that stopped reading holds
	 * the chain, and gets the newest snapshot when it reads again, not one per change it missed.
	 */
	coalesce(send: () => Promise<void>): () => void;
	/** Called when the stream ends, the last registered first. */
	cleanup(undo: () => void): void;
};

/**
 * How a stream is compressed for a browser whose `Accept-Encoding` is `header`: brotli when it accepts it, else gzip,
 * else not at all. A coding the header does not name takes the quality of `*`, if any.
 */
export function streamEncoding(header: string | undefined): "br" | "gzip" | "identity" {
	const accepted = parseAccept(header ?? "");
	const quality = (coding: string) =>
		(accepted.find((entry) => entry.type.toLowerCase() === coding) ?? accepted.find((entry) => entry.type === "*"))
			?.q ?? 0;
	if (quality("br") > 0) {
		return "br";
	}
	return quality("gzip") > 0 ? "gzip" : "identity";
}

/**
 * Hono's SSE `response`, compressed with `encoding` by one compressor for the life of the stream. It keeps its window
 * across events, so a snapshot costs on the wire only what changed since the ones before, and every write is flushed,
 * so each event and keepalive reaches the page at once. The browser going cancels the compressed body, and through the
 * pipe Hono's, which ends the stream. `no-transform` asks a proxy to leave the bytes as they are.
 */
function compressed(response: Response, encoding: ReturnType<typeof streamEncoding>): Response {
	const headers = new Headers(response.headers);
	headers.set("Cache-Control", "no-cache, no-transform");
	headers.append("Vary", "Accept-Encoding");
	let body: ReadableStream<Uint8Array> | null = response.body;
	if (body !== null && encoding !== "identity") {
		headers.set("Content-Encoding", encoding);
		const compressor =
			encoding === "br"
				? createBrotliCompress({
						flush: constants.BROTLI_OPERATION_FLUSH,
						// Quality 5 brought one long answer's events, 1.3 MB in all, down to 9 KB, cheaply. The snapshot that
						// repeats is `live`, the answer being written (about 11 KB for a long one): a 1 MB window rather than
						// Node's 4 MB holds many of them, in about half the memory per stream.
						params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_LGWIN]: 20 },
					})
				: createGzip({ flush: constants.Z_SYNC_FLUSH });
		body = body.pipeThrough(Duplex.toWeb(compressor) as ReadableWritablePair<Uint8Array, Uint8Array>);
	}
	return new Response(body, { status: response.status, headers });
}

/**
 * An SSE stream whose `body` sets up its sends and returns: the stream then stays open, with a keepalive, until the
 * browser goes, and every timer and `cleanup` is undone. `what` names it in the log when a send fails. It is
 * compressed as the browser allows (`compressed`).
 *
 * The page asks for it with a POST whose fields say what it shows, `body`'s `shown`, and the `build` it came from: they
 * have no limit there that an address has, and stay out of every log. A page from another build than this server's is
 * told so first, by an `outdated` event: it follows still, and loads again when it can.
 */
async function runStream(
	c: Context,
	what: string,
	body: (stream: SSEStreamingApi, frames: Frames, shown: Shown) => Promise<void>,
): Promise<Response> {
	const { build, ...fields } = await c.req.parseBody();
	const shown = new Map(
		Object.entries(fields).flatMap(([part, etag]) => (typeof etag === "string" ? [[part, etag]] : [])),
	);
	const encoding = streamEncoding(c.req.header("Accept-Encoding"));
	const response = streamSSE(c, async (stream) => {
		// Register the disconnect handler before any await: Hono only notifies handlers registered at that moment,
		// and a phone that reloads or switches tabs during setup must not leave a watcher running.
		const closed = new Promise<void>((resolve) => stream.onAbort(resolve));
		// A write fails once the browser has gone, which needs no log line, and so does a page whose reader lost what it
		// shows (a conversation made private or deleted meanwhile, which their agent refuses with NotYours): the stream
		// just ends. Anything else (a rendering bug, say) would otherwise look like a dropped connection.
		const fail = (error: unknown) => {
			if (!stream.aborted && !(error instanceof NotYours)) {
				console.error(`stream of ${what} failed`, error);
			}
			stream.abort();
		};
		const timers = new Set<NodeJS.Timeout>();
		const undo: (() => void)[] = [];
		let sending = Promise.resolve();
		const run = (send: () => Promise<void>) => {
			sending = sending.then(() => (stream.aborted ? undefined : send())).catch(fail);
			return sending;
		};
		const coalesce = (send: () => Promise<void>) => {
			let pending = false;
			return () => {
				if (pending || stream.aborted) {
					return;
				}
				pending = true;
				const timer = setTimeout(() => {
					timers.delete(timer);
					void run(() => {
						pending = false;
						return send();
					});
				}, FRAME_MS);
				timers.add(timer);
			};
		};
		const keepalive = setInterval(() => {
			void stream.write(": keepalive\n\n").catch(fail);
		}, KEEPALIVE_MS);
		try {
			if (build !== undefined && build !== assetVersion()) {
				void run(() => stream.writeSSE({ event: "outdated", data: "" }));
			}
			await body(stream, { run, coalesce, cleanup: (step) => undo.push(step) }, shown);
			await closed;
		} finally {
			clearInterval(keepalive);
			for (const timer of timers) {
				clearTimeout(timer);
			}
			for (const step of undo.reverse()) {
				step();
			}
		}
	});
	return compressed(response, encoding);
}

/** Calls its listener when something may have changed; returns what stops it. */
export type Subscribe = (listener: () => void) => () => void;

/** Says when any of `sources` does. */
export const onAny =
	(...sources: Subscribe[]): Subscribe =>
	(listener) => {
		const undo = sources.map((subscribe) => subscribe(listener));
		return () => {
			for (const step of undo) {
				step();
			}
		};
	};

/**
 * `render`, run again only once `changed` said so, for a part that costs more than those beside it. A change that comes
 * while it renders counts too: what it draws may have been read before.
 */
export function keptUntil(changed: Subscribe, render: () => Promise<string>) {
	let kept: Promise<string> | undefined;
	const read = () => {
		kept ??= render();
		return kept;
	};
	const subscribe: Subscribe = (listener) =>
		changed(() => {
			kept = undefined;
			listener();
		});
	return { read, subscribe };
}

/**
 * Sends a part of a page as its event, with its ETag, unless the page shows it already: as it was sent last, or as the
 * page said when it connected. One it did not name goes whatever it holds, nothing too.
 */
function partSender(stream: SSEStreamingApi, shown: Shown) {
	const sent = new Map(shown);
	return async (event: string, data: string) => {
		const etag = etagOf(data);
		if (sent.get(event) !== etag) {
			sent.set(event, etag);
			await stream.writeSSE({ event, data, id: etag });
		}
	};
}

/** How many blocks of a transcript an event draws at most, so that a phone stays free as it draws a long one. */
const PIECE = 20;

/**
 * Sends a conversation's transcript as its `entries` event, the blocks the page shows already by their names alone, and
 * nothing at all when it shows them all, in order. The page names those it has as it connects, with a dot between. A
 * page that lacks many, as one that just opened on the end of a long conversation, gets them a piece at a time, the
 * last first: an event for each, whole too, with the places of those that come after.
 */
function transcriptSender(stream: SSEStreamingApi, shown: Shown) {
	let sent = shown.get("entries");
	return async (blocks: readonly TranscriptBlock[]) => {
		const etags = blocks.map((block) => block.etag).join(".");
		if (etags !== sent) {
			const had = new Set(sent?.split("."));
			const lacking = blocks.filter(({ etag }) => !had.has(etag));
			do {
				const piece = new Set(lacking.splice(-PIECE));
				await stream.writeSSE({ event: "entries", data: transcriptOf(blocks, had, piece) });
				for (const { etag } of piece) {
					had.add(etag);
				}
			} while (lacking.length > 0);
		}
		sent = etags;
	};
}

/**
 * The page chrome outside the transcript: the conversation list in the sidebar and the open conversation's title in
 * the header, and how the stream hears that they changed. A title is stored as a document, not as an entry, so it
 * does not show up in a transcript snapshot at all.
 */
export type ChromeSource = {
	/** The rendered conversation list, header title and the conversation's actions menu, all from one listing. */
	render(): Promise<{ threads: string; title: string; actions: string }>;
	/** The rendered menus of its composer. */
	composer(): Promise<string>;
	/** The notes, which name those the panel lists. */
	notes(): Promise<NotesData>;
	/**
	 * The conversation's project, and with a sandbox its libraries: what the panel shows of them, and the family's
	 * files the transcript's requests name.
	 */
	panel(): Promise<PanelContext>;
	/** Who wrote what, for the transcript: the reader, the conversation's owner, and everyone's names. */
	authors(): Promise<Authors>;
	/** The versions of the notes the transcript's answers changed, which their chips read. */
	versions(entries: ConversationView["entries"]): Promise<NoteVersions>;
	/** What the reader may fork in the conversation, for the transcript's buttons. */
	forks(): Promise<ForkMarks>;
	/** What the calls that asked the person keep, which the transcript draws their cards from. */
	asked(): Promise<AskedState | undefined>;
	/** The request IDs of the latest messages, which the page finds the one it shows as pending by. */
	requests(): Promise<RequestIds>;
	/** The entries of MODELS, and the one the conversation answers with, which a new routine's card offers. */
	model(): Promise<ModelPicker>;
	/**
	 * The line above the composer once the conversation has become expensive (`SpendWarning`), empty below its warning's
	 * amount: read once the requests answered so far are recorded.
	 */
	spend(): Promise<string>;
	/** Whether the reader still reads the conversation: one made private or deleted meanwhile ends the stream. */
	allowed(): Promise<boolean>;
	/** Calls `listener` when the list may have changed; returns an unsubscribe function. */
	subscribe: Subscribe;
};

/**
 * What the transcript draws from the notes: each note it shows an excerpt of, and each its answers changed, whose chip
 * says whether the change was undone, as `notes` hold it now, or gone.
 */
function shownKey(view: ConversationView, notes: NotesData): string {
	return [...new Set([...shownNotes(view.entries), ...editsIn(view.entries).keys()])]
		.map((id) => {
			const note = notes.notes.find((candidate) => candidate.id === id);
			return note === undefined ? `${id}:gone` : `${id}:${note.revision}:${note.state}:${note.title}`;
		})
		.join(",");
}

/**
 * Streams one conversation to a browser as rendered HTML snapshots.
 *
 * - `entries` carries the committed transcript, sent when an entry is added: the blocks the page has already by their
 *   names alone (`transcriptOf`).
 * - `live` carries what is happening now (the answer being written, running tools, queued messages).
 * - `sidebar` carries the conversation list, and `title` the header title, so a stored title appears in both at once;
 *   `thread-actions` the header's actions menu, which says whether the conversation is starred or archived.
 * - `composer` carries the composer's menus, its switches and the model the next message goes out on, sent with the
 *   chrome, so as a connector is set up, or something picked there on another device.
 * - `spend` carries the line above the composer once the conversation has become expensive, sent with the chrome, so
 *   as a run starts and ends.
 * - `panel` carries the panel's overview (the plan, files, notes and sources), and `progress` the plan's count on the
 *   header's button: sent when an entry is added or a run starts or ends, with the transcript, and when the notes may
 *   have changed, with the chrome. A file the person deleted sends the transcript again too, which shows it gone.
 *
 * Every event is a complete snapshot of its part, never a delta, and a page that connects says what it shows, by its
 * ETags: it receives what differs from the current state first, nothing when it is up to date, whether it has just
 * opened or slept for a day. That is also how Pi Durable's views work. Each is drawn from the whole transcript, the
 * entries before a compaction included, which are read once (`wholeView`). The stream's one compressor (`compressed`)
 * keeps what it sent, so a snapshot nearly the same as the one before costs little more than what changed.
 */
export function streamConversation(
	c: Context,
	conversation: Conversation,
	language: Language,
	labels: ToolLabels,
	chrome: ChromeSource,
) {
	return runStream(c, `conversation ${conversation.id}`, async (stream, frames, shown) => {
		const view = await viewState(conversation, context);
		frames.cleanup(() => view.dispose());
		if (stream.aborted) {
			return;
		}
		// The whole transcript, with what the calls that asked keep for their cards: read after the view it goes with, whose
		// next change sends it again.
		const viewNow = async () => {
			const whole = await wholeView(conversation, view.value);
			return withAsked(whole, await chrome.asked());
		};
		const sendPart = partSender(stream, shown);
		const sendTranscript = transcriptSender(stream, shown);
		let lastEntries = "";
		// The files the person deleted, which the transcript draws as gone: when they change, it is sent again.
		let lastRemoved: string | undefined;
		// The notes the transcript shows excerpts of, as they are: when one changes, a box ticked anywhere, it is sent
		// again.
		let lastShown: string | undefined;
		let hadEntries: boolean | undefined;
		// What the reader may fork, which the transcript's buttons and arrows draw. It changes only with what the chrome
		// hears of (a message anywhere, a run starting or ending), so it is read with the chrome, never per entry; when
		// it changes, the transcript is sent again: a version made in another tab gets its arrows here too. The transcript
		// that says a run started or ended reads them itself, since they change with it (no Ask again while an answer is
		// being written): it then comes with the end of the turn, not a frame later, beside buttons a pointer is on its way
		// to.
		let forks: ForkMarks | undefined;
		let forksBusy: boolean | undefined;
		let lastForks: string | undefined;
		const forksNow = async (busy: boolean) => {
			if (forks === undefined || busy !== forksBusy) {
				forks = await chrome.forks();
				forksBusy = busy;
				lastForks = JSON.stringify(forks);
			}
			return forks;
		};

		// The request IDs of the messages drawn: read again with the transcript, and when a message is queued that the last
		// read did not see, not at every frame of the live part. An entry the inbox writes (a recap, a notice) has none.
		let requests: RequestIds | undefined;
		let seen = new Set<number>();
		const requestsNow = async (value: ConversationView, transcript: boolean) => {
			const waiting = inboxOf(value).flatMap((item) => (item.mode === "write" ? [] : [item.id]));
			if (transcript || requests === undefined || waiting.some((id) => !seen.has(id))) {
				requests = await chrome.requests();
				seen = new Set(waiting);
			}
			return requests;
		};

		// What a message is drawn with, read with the transcript, before any frame of the live part: the queued ones are
		// drawn as it will draw them.
		let drawn: { authors?: Authors; library?: LibraryData } = {};

		const sendPanel = async (value: ConversationView) => {
			const data = panelOf(value.entries);
			const panel = PanelBody({
				conversation: conversation.id,
				data,
				notes: await chrome.notes(),
				context: await chrome.panel(),
				busy: isBusy(value),
				labels,
				language,
			});
			await sendPart("panel", await panel.toString());
			await sendPart("progress", (await PanelCount({ plan: data.plan, language })?.toString()) ?? "");
		};

		// The list and the title come from the same listing, so one render answers both snapshots. A thread's state
		// changing sends the chrome: one its reader no longer reads ends here, and its page's next connection 404s.
		const sendChrome = async () => {
			if (!(await chrome.allowed())) {
				stream.abort();
				return;
			}
			const { threads, title, actions } = await chrome.render();
			await sendPart("sidebar", threads);
			await sendPart("title", title);
			await sendPart("thread-actions", actions);
			await sendPart("composer", await chrome.composer());
			await sendPart("spend", await chrome.spend());
			const value = await viewNow();
			const removed = (await chrome.panel()).removed.join("\n");
			const excerpts = shownKey(value, await chrome.notes());
			forks = await chrome.forks();
			const forked = JSON.stringify(forks);
			if (
				(lastRemoved !== undefined && removed !== lastRemoved) ||
				(lastShown !== undefined && excerpts !== lastShown) ||
				(lastForks !== undefined && forked !== lastForks)
			) {
				lastRemoved = removed;
				lastShown = excerpts;
				lastForks = forked;
				lastEntries = "";
				await send(value);
				return;
			}
			lastForks = forked;
			lastRemoved = removed;
			lastShown = excerpts;
			await sendPanel(value);
		};

		const send = async (value: ConversationView) => {
			const key = entriesKey(value);
			if (key !== lastEntries) {
				lastEntries = key;
				const context = await chrome.panel();
				const notes = await chrome.notes();
				lastShown = shownKey(value, notes);
				drawn = { authors: await chrome.authors(), library: context.library?.family.data };
				await sendTranscript(
					transcriptBlocks({
						view: { ...value, forks: await forksNow(isBusy(value)) },
						language,
						labels,
						timeZone: config.timeZone,
						mapsKey: config.googleMapsEmbedKey,
						removed: context.removed,
						...drawn,
						notes,
						versions: await chrome.versions(value.entries),
						requests: await requestsNow(value, true),
						model: await chrome.model(),
					}),
				);
				// Listing every conversation is the costly part of a frame. This transcript only changes the list
				// through its first-message title, which appears with the first entry; stored titles arrive through
				// `chrome.subscribe`. So the chrome goes with the first snapshot (it may have changed while the page
				// was away) and when the first entry lands, not with every entry after that.
				const hasEntries = value.entries.length > 0;
				if (hasEntries === hadEntries) {
					await sendPanel(value);
				} else {
					await sendChrome();
				}
				hadEntries = hasEntries;
			}
			const live = Live({ view: value, language, labels, requests: await requestsNow(value, false), ...drawn });
			await sendPart("live", await live.toString());
		};
		const sendWhole = async () => send(await viewNow());
		frames.cleanup(view.subscribe(frames.coalesce(sendWhole)));
		// A title lands while the answer is streaming, so the chrome is sent on its own, not with the transcript.
		frames.cleanup(chrome.subscribe(frames.coalesce(sendChrome)));
		await frames.run(sendWhole);
	});
}

/**
 * Streams a page that is not a conversation (the Notes page, a project's) or a note in the panel, as rendered HTML
 * snapshots: `render` gives every part by its event name, and each part is sent when it differs from what the page
 * shows. `subscribe` says when they may have changed. Like a conversation's stream, a page that connects gets first
 * what it does not have.
 */
export function streamSnapshots(
	c: Context,
	what: string,
	source: { render(): Promise<Record<string, string>>; subscribe: Subscribe },
) {
	return runStream(c, what, async (stream, frames, shown) => {
		const sendPart = partSender(stream, shown);
		const send = async () => {
			for (const [event, data] of Object.entries(await source.render())) {
				await sendPart(event, data);
			}
		};
		frames.cleanup(source.subscribe(frames.coalesce(send)));
		await frames.run(send);
	});
}
