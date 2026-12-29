// What keeps an open page current: the streams of its parts, and the drawing of what they bring, once a frame.
//
// An element with `data-stream` connects to that address, and the parts inside it (`data-live`) are drawn again as the
// server sends them (src/server/stream.ts). The page says what it shows as it connects, by the ETag of each part and of
// each block of the transcript, and the server sends only what differs: a page that opens gets nothing twice, and one
// that was away, on a phone that slept say, connects again for what it missed, with all the reader left in it.
//
// It says what it does as events, which bubble: `live:open` and `live:down` on the element that has the stream, the
// second with the `status` it was answered, if it was; `live:before` on a part about to be drawn, which a listener may
// keep from it, then `live:drawn` on it; `live:frame` on the document, once every part that came is drawn; and
// `live:outdated` when the server is no longer the one the page came from.
import { request, SIGN_IN_ENDED } from "./requests.js";
import { view } from "./view.js";

/** How long after a stream went down its first try waits, then each next one twice as long, up to the last. */
const RETRY_MS = 500;
const RETRY_MAX_MS = 30_000;
/** A stream that says nothing for this long is gone, without a word: the server writes every 20 s (`KEEPALIVE_MS`). */
const SILENT_MS = 45_000;

/** Says `name` on `target` as an event, which bubbles; whether no listener cancelled it. */
export const say = (name, target, options) =>
	target.dispatchEvent(new CustomEvent(name, { bubbles: true, ...options }));

// --- Streams --------------------------------------------------------------------------------------------------
/** The streams going on, by the element that has each: the page's view, and the note open in its panel. */
const streams = new Map();

/** Whose stream draws `part`: the page's view's, for one of the shell, as the sidebar's list. */
const holderOf = (part) => part.closest("[data-stream]") ?? view();
const partsOf = (holder) => [...document.querySelectorAll("[data-live]")].filter((part) => holderOf(part) === holder);
/** Whether `part` is the transcript, which comes in blocks that have an ETag each. */
const isTranscript = (part) => part.dataset.live === "entries";
const blocksOf = (transcript) => [...transcript.querySelectorAll(":scope > .transcript > [data-etag]")];
/** A block the server names that the page does not have: it came empty. */
const isMissing = (block) => !block.hasChildNodes();

/** What `parts` show, as their stream is asked for. */
function shown(parts) {
	const fields = new URLSearchParams({ build: document.body.dataset.build });
	for (const part of parts) {
		if (isTranscript(part)) {
			const blocks = blocksOf(part).filter((block) => !isMissing(block));
			fields.set("entries", blocks.map((block) => block.dataset.etag).join("."));
		} else if (part.dataset.etag !== undefined) {
			fields.set(part.dataset.live, part.dataset.etag);
		}
	}
	return fields;
}

/** The event a stream's `message` is: its name, its data, and the ETag of what it draws. */
function eventOf(message) {
	const lines = message.split("\n");
	const field = (name) =>
		lines
			.filter((line) => line.startsWith(`${name}: `))
			.map((line) => line.slice(name.length + 2))
			.join("\n");
	return { name: field("event"), data: field("data"), etag: field("id") };
}

/**
 * Reads the stream at `address`, asked for with `fields`, calling `opened` once it answers and `came` with each event,
 * until it ends, or `connection` is aborted: a long silence does it too. Gives the status of one that was refused; an
 * answer that sends the page elsewhere asks for a new sign-in, and counts as one that ended. An EventSource would say
 * neither why it failed nor that it went silent, and would have its fields in its address.
 */
async function read(address, fields, connection, { opened, came }) {
	let silence;
	const heard = () => {
		clearTimeout(silence);
		silence = setTimeout(() => connection.abort(), SILENT_MS);
	};
	try {
		heard();
		const response = await request(address, {
			method: "POST",
			headers: { "HX-Request": "true" },
			body: fields,
			redirect: "manual",
			signal: connection.signal,
		});
		if (!response.ok) {
			return response.type === "opaqueredirect" ? SIGN_IN_ENDED : response.status;
		}
		opened();
		const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
		let rest = "";
		for (let read = await reader.read(); !read.done; read = await reader.read()) {
			heard();
			const messages = (rest + read.value).split("\n\n");
			rest = messages.pop();
			// One that starts with a colon only keeps the stream open.
			for (const message of messages.filter((candidate) => !candidate.startsWith(":"))) {
				came(eventOf(message));
			}
		}
	} catch {
		// The network's: no answer, or one cut short.
	} finally {
		clearTimeout(silence);
	}
}

function openStream(holder) {
	let connection;
	let timer;
	let wait = RETRY_MS;
	const stream = {
		down: false,
		/** Connects, again when it was, saying what the page shows now: what had come and is not drawn yet comes again. */
		async connect() {
			stream.close();
			const parts = new Map(partsOf(holder).map((part) => [part.dataset.live, part]));
			for (const part of parts.values()) {
				arrived.delete(part);
			}
			const own = new AbortController();
			connection = own;
			const status = await read(holder.dataset.stream, shown(parts.values()), own, {
				opened() {
					stream.down = false;
					wait = RETRY_MS;
					say("live:open", holder);
				},
				came({ name, data, etag }) {
					if (name === "outdated") {
						say("live:outdated", holder);
					} else if (parts.has(name)) {
						arrive(parts.get(name), data, etag);
					}
				},
			});
			// Closed meanwhile, or connected again.
			if (connection !== own) {
				return;
			}
			stream.down = true;
			timer = setTimeout(stream.connect, wait);
			wait = Math.min(wait * 2, RETRY_MAX_MS);
			say("live:down", holder, { detail: { status } });
		},
		close() {
			clearTimeout(timer);
			const own = connection;
			connection = undefined;
			own?.abort();
		},
	};
	stream.connect();
	return stream;
}

/** Has a stream for each element that wants one, and no other: called as such an element comes or goes. */
export function syncStreams() {
	const holders = new Set(document.querySelectorAll("[data-stream]"));
	for (const [holder, stream] of streams) {
		if (!holders.has(holder)) {
			stream.close();
			streams.delete(holder);
		}
	}
	for (const holder of holders) {
		if (!streams.has(holder)) {
			streams.set(holder, openStream(holder));
		}
	}
}

/** Connects every stream again at once, or only those that are `down`. */
export function reconnect({ down = false } = {}) {
	for (const stream of streams.values()) {
		if (!down || stream.down) {
			stream.connect();
		}
	}
}

// --- Drawing --------------------------------------------------------------------------------------------------
/** What came for each part since the last frame. */
const arrived = new Map();

// A part's newest version is the only one drawn, but for the transcript's: each leaves out what the ones before brought.
function arrive(part, html, etag) {
	const before = isTranscript(part) ? (arrived.get(part) ?? []) : [];
	arrived.set(part, [...before, { html, etag }]);
	drawSoon();
}

let asked = false;
let restUntil = 0;

function drawSoon() {
	if (asked) {
		return;
	}
	asked = true;
	// A hidden page has no frames, and still has a title to change and an answer to follow.
	const next = () => (document.hidden ? draw() : requestAnimationFrame(draw));
	setTimeout(next, Math.max(0, restUntil - performance.now()));
}
document.addEventListener("visibilitychange", () => {
	if (document.hidden) {
		draw();
	}
});

function draw() {
	if (!asked) {
		return;
	}
	asked = false;
	const started = performance.now();
	// In the page's order, whichever came last: an answer that ends is in the transcript before the live part lets it go.
	const parts = [...arrived].sort(([one], [other]) =>
		one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
	);
	arrived.clear();
	// A long transcript comes in pieces, and is drawn one a frame while the live part, which goes with it, has nothing new.
	const whole = document.hidden || parts.some(([part]) => part.dataset.live === "live");
	for (const [part, versions] of parts) {
		const later = whole ? [] : versions.splice(1);
		if (later.length > 0) {
			arrived.set(part, later);
		}
		// One of a view left meanwhile comes again as that view shows again: its ETag says what it has.
		if (document.contains(part) && say("live:before", part, { cancelable: true })) {
			if (isTranscript(part)) {
				drawTranscript(part, versions);
			} else {
				drawPart(part, versions[0]);
			}
			say("live:drawn", part);
		}
	}
	say("live:frame", document);
	// Once the frame is on the screen: a device it took long keeps twice that long for its reader before the next one,
	// rather than spend all its time on the answer being written.
	setTimeout(() => {
		restUntil = performance.now() + 2 * (performance.now() - started);
		if (arrived.size > 0) {
			drawSoon();
		}
	});
}

const morph = (part, html) => window.Idiomorph.morph(part, html, { morphStyle: "innerHTML" });

function drawPart(part, { html, etag }) {
	morph(part, html);
	part.dataset.etag = etag;
	window.htmx.process(part);
}

/** Draws the `pieces` of the transcript that came, one over the other, and has htmx look at the blocks that are new. */
function drawTranscript(part, pieces) {
	const had = new Set(blocksOf(part).map((block) => block.dataset.etag));
	for (const { html } of pieces) {
		morph(part, html);
	}
	const now = blocksOf(part);
	for (const block of now) {
		if (!had.has(block.dataset.etag)) {
			window.htmx.process(block);
		}
	}
	// A block the server takes the page to have and it has not, which nothing should bring about: it says again.
	if (now.some(isMissing)) {
		console.warn("the transcript came with blocks this page does not have");
		streams.get(holderOf(part))?.connect();
	}
}

// A change of the reader's own, and what it answers with, take a part past what its ETag says: it has none until its
// stream draws it again, at the next connection for a change that was lost on the way.
document.addEventListener("htmx:beforeSend", ({ detail: { elt, requestConfig } }) => {
	if (requestConfig.verb !== "get") {
		elt.closest("[data-live]")?.removeAttribute("data-etag");
	}
});
// One such an answer draws whole says so as one the stream brings does.
document.addEventListener("htmx:afterSwap", (event) => {
	const { target } = event.detail;
	target?.closest?.("[data-etag]")?.removeAttribute("data-etag");
	if (target?.matches?.("[data-live]")) {
		say("live:drawn", target);
	}
});
