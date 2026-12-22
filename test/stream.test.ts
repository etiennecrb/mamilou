// The SSE streams: a transcript snapshot per new entry, the costly conversation listing only when it can change, and a
// page's parts only when they differ.
import "./instance.ts";
import assert from "node:assert/strict";
import { Duplex } from "node:stream";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createBrotliDecompress, createGunzip } from "node:zlib";
import type { Conversation } from "@earendil-works/pi-durable";
import { type Context, Hono } from "hono";
import { NotYours } from "../src/agent/conversations.ts";
import { initialNotes } from "../src/agent/note-model.ts";
import type { ToolLabels } from "../src/agent/tool-labels.ts";
import {
	type ChromeSource,
	keptUntil,
	streamConversation,
	streamEncoding,
	streamSnapshots,
} from "../src/server/stream.ts";

let nextId = 1;
const user = (text: string) => ({
	id: nextId++,
	kind: "pi.user",
	model: [{ role: "user", content: text, timestamp: 0 }],
});

/**
 * A conversation whose transcript the test changes by hand, as Pi Durable shows it: a watch of its view, whose window
 * holds the newest entries, and its active transcript, read from its context. And a sidebar source that counts how
 * often it lists.
 */
function fixture(entries: unknown[]) {
	let value = { conversation: {}, entries, docs: {} };
	const listeners = new Set<(call: { kind: "value"; value: typeof value; ops: []; retired: false }) => Promise<void>>();
	const conversation = {
		id: 1,
		context: async () => ({ entries: value.entries }),
		watch: async () => ({
			get value() {
				return value;
			},
			start(listener: (call: { kind: "value"; value: typeof value; ops: []; retired: false }) => Promise<void>) {
				listeners.add(listener);
			},
			stop: async () => ({ kind: "stopped" }),
		}),
	} as unknown as Conversation;
	let listings = 0;
	let spend = "";
	const chromeListeners = new Set<() => void>();
	const chrome: ChromeSource = {
		panel: async () => ({ removed: [] }),
		render: async () => {
			listings += 1;
			return {
				threads: `<ul data-listing="${listings}"></ul>`,
				title: "<span>Title</span>",
				actions: "<div></div>",
				notes: "<div></div>",
			};
		},
		notes: async () => initialNotes(),
		authors: async () => ({ viewer: "me@localhost", owner: "me@localhost", people: { names: {} } }),
		versions: async () => new Map(),
		forks: async () => ({ branch: true }),
		requests: async () => ({ entries: new Map(), queued: new Map() }),
		model: async () => ({ options: [], current: "Normal" }),
		spend: async () => spend,
		allowed: async () => true,
		subscribe: (listener) => {
			chromeListeners.add(listener);
			return () => chromeListeners.delete(listener);
		},
	};
	/** Commits one more entry, as Pi Durable would. */
	const add = (entry: unknown) => {
		value = { ...value, entries: [...value.entries, entry] };
		for (const listener of listeners) {
			void listener({ kind: "value", value, ops: [], retired: false });
		}
	};
	/** Commits a change to the conversation's documents alone, as a queued message or a streaming answer does. */
	const setDocs = (docs: Record<string, unknown>) => {
		value = { ...value, docs };
		for (const listener of listeners) {
			void listener({ kind: "value", value, ops: [], retired: false });
		}
	};
	/** Sets the line above the composer, then says the chrome changed, as a run starting or ending does. */
	const setSpend = (line: string) => {
		spend = line;
		for (const listener of chromeListeners) {
			listener();
		}
	};
	return { conversation, chrome, add, setDocs, setSpend, listings: () => listings };
}

/** A committed response that sets a plan of `steps`, the first `done` of them completed. */
const plan = (steps: string[], done: number) => ({
	id: nextId++,
	kind: "pi.assistant",
	model: [
		{
			role: "assistant",
			content: [
				{
					type: "toolCall",
					id: `plan-${nextId}`,
					name: "update_plan",
					arguments: {
						steps: steps.map((step, index) => ({ step, status: index < done ? "completed" : "in_progress" })),
					},
				},
			],
			stopReason: "toolUse",
			timestamp: 0,
		},
	],
});

/** Opens the conversation's stream and reads its events as they arrive. */
function open(fixtures: ReturnType<typeof fixture>, encoding?: "br" | "gzip", labels: ToolLabels = {}) {
	return openStream((c) => streamConversation(c, fixtures.conversation, "en", labels, fixtures.chrome), encoding);
}

/**
 * Opens the stream `handler` answers with and reads its events as they arrive: compressed with `encoding` when given,
 * and then decompressed chunk by chunk, so an event is read only once the server has flushed it.
 */
async function openStream(handler: (c: Context) => Response | Promise<Response>, encoding?: "br" | "gzip") {
	const app = new Hono();
	app.get("/stream", handler);
	const response = await app.request("/stream", encoding && { headers: { "Accept-Encoding": encoding } });
	assert.ok(response.body);
	assert.equal(response.headers.get("content-encoding"), encoding ?? null);
	const body =
		encoding === undefined
			? response.body
			: response.body.pipeThrough(
					Duplex.toWeb(encoding === "br" ? createBrotliDecompress() : createGunzip()) as ReadableWritablePair<
						Uint8Array,
						Uint8Array
					>,
				);
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let text = "";
	const count = (event: string) => text.match(new RegExp(`^event: ${event}$`, "gm"))?.length ?? 0;
	return {
		/** Resolves once `n` events named `event` have arrived. */
		async until(event: string, n: number) {
			const deadline = Date.now() + 3_000;
			while (count(event) < n) {
				// Raced against the deadline: an event the server never flushes would otherwise wait forever.
				const late = sleep(deadline - Date.now(), undefined, { ref: false }).then(() =>
					assert.fail(`expected ${n} ${event} events, got ${count(event)}`),
				);
				const { value, done } = await Promise.race([reader.read(), late]);
				assert.equal(done, false, "the stream ended early");
				text += decoder.decode(value, { stream: true });
			}
		},
		count,
		/** Whether the stream has ended, after reading what comes next. */
		async ended() {
			const { value, done } = await reader.read();
			text += decoder.decode(value, { stream: true });
			return done;
		},
		/** Everything received so far. */
		text: () => text,
		close: () => reader.cancel(),
		headers: response.headers,
	};
}

test("a conversation its reader no longer reads ends the stream quietly, whatever part asked first", async () => {
	const fixtures = fixture([user("hello")]);
	const stream = await open(fixtures);
	const logged: unknown[] = [];
	const error = console.error;
	console.error = (...args: unknown[]) => void logged.push(args);
	try {
		await stream.until("entries", 1);
		// Made private by its owner: the reader's agent refuses its panel before the chrome says so.
		fixtures.chrome.panel = async () => {
			throw new NotYours("conversation 1 is not one you@localhost reads");
		};
		fixtures.add(user("after it went private"));
		const deadline = Date.now() + 3_000;
		let ended = false;
		while (!ended && Date.now() < deadline) {
			ended = await stream.ended();
		}
		assert.ok(ended, "the stream ends");
		assert.deepEqual(logged, [], "with nothing logged");
	} finally {
		console.error = error;
	}
});

test("a new entry in a transcript that already has one does not list the conversations again", async () => {
	const fixtures = fixture([user("hello")]);
	const stream = await open(fixtures);
	try {
		await stream.until("entries", 1);
		await stream.until("sidebar", 1);
		assert.equal(fixtures.listings(), 1, "the first snapshot carries the sidebar");

		fixtures.add(user("and again"));
		await stream.until("entries", 2);
		// A listing would follow the transcript within the same frame: give it the time to show up.
		await sleep(50);
		assert.equal(fixtures.listings(), 1);
	} finally {
		await stream.close();
	}
});

test("the first entry of an empty transcript sends the sidebar again, for its first-message title", async () => {
	const fixtures = fixture([]);
	const stream = await open(fixtures);
	try {
		await stream.until("entries", 1);
		await stream.until("sidebar", 1);
		assert.equal(fixtures.listings(), 1);

		fixtures.add(user("first words"));
		await stream.until("entries", 2);
		await stream.until("sidebar", 2);
		assert.equal(fixtures.listings(), 2);

		fixtures.add(user("second words"));
		await stream.until("entries", 3);
		await sleep(50);
		assert.equal(fixtures.listings(), 2);
	} finally {
		await stream.close();
	}
});

test("what the reader may fork is read with the chrome, not per entry, and a change to it sends the transcript again", async () => {
	const fixtures = fixture([user("hello")]);
	let reads = 0;
	let marks: unknown = { branch: true };
	fixtures.chrome.forks = async () => {
		reads += 1;
		return marks as never;
	};
	let changed: (() => void) | undefined;
	fixtures.chrome.subscribe = (listener) => {
		changed = listener;
		return () => {};
	};
	const stream = await open(fixtures);
	try {
		await stream.until("entries", 1);
		await stream.until("progress", 1);
		const first = reads;
		fixtures.add(user("one"));
		fixtures.add(user("two"));
		await stream.until("entries", 2);
		await sleep(50);
		assert.equal(reads, first, "no read per entry");
		const sent = stream.count("entries");

		// The chrome hears of a change that leaves the marks as they were: the transcript stays.
		changed?.();
		await sleep(50);
		assert.equal(stream.count("entries"), sent);
		// A version made in another tab: the transcript goes again, with its marks.
		marks = { branch: true, edit: true };
		changed?.();
		await stream.until("entries", sent + 1);
	} finally {
		await stream.close();
	}
});

test("the transcript that ends a turn draws the message's edit button, so nothing moves beside it a frame later", async () => {
	const message = {
		id: nextId++,
		kind: "app.message",
		data: { text: "check the time", files: [], by: "me@localhost" },
		model: [{ role: "user", content: "check the time", timestamp: 0 }],
	};
	const fixtures = fixture([message]);
	// No edit while a turn runs, as Pi Durable's live document says; the chrome does not hear that it ended.
	let running = true;
	fixtures.chrome.forks = async () => ({ branch: !running, edit: !running });
	const view = (await fixtures.conversation.watch({} as never)).value;
	Object.assign(view, { conversation: { id: 1 }, docs: { "pi.live": { run: { id: 1 } } } });
	const stream = await open(fixtures);
	try {
		await stream.until("progress", 1);
		assert.doesNotMatch(stream.text(), /data-edit-open/, "no edit while the turn runs");

		running = false;
		Object.assign(view, { docs: {} });
		fixtures.add({ id: nextId++, kind: "pi.assistant", model: [{ role: "assistant", content: [], timestamp: 0 }] });
		await stream.until("entries", 2);
		assert.match(stream.text().split("event: entries").at(-1) ?? "", /data-edit-open/);
	} finally {
		await stream.close();
	}
});

test("the line above the composer goes with the first snapshot, empty too, then as a run ends only when it changed", async () => {
	const fixtures = fixture([user("hello")]);
	const stream = await open(fixtures);
	try {
		await stream.until("spend", 1);
		assert.match(stream.text(), /^event: spend\ndata: $/m, "nothing is sent too, over an older line");

		fixtures.setSpend('<p class="spend-warning">Expensive</p>');
		await stream.until("spend", 2);
		assert.match(stream.text(), /^event: spend\ndata: <p class="spend-warning">Expensive<\/p>$/m);

		const listed = fixtures.listings();
		fixtures.setSpend('<p class="spend-warning">Expensive</p>');
		const deadline = Date.now() + 3_000;
		while (fixtures.listings() === listed) {
			assert.ok(Date.now() < deadline, "the chrome is sent again");
			await sleep(10);
		}
		await sleep(50);
		assert.equal(stream.count("spend"), 2, "the same line is not sent again");
	} finally {
		await stream.close();
	}
});

test("the panel and the plan's count go with the first snapshot, then only when a new entry changes them", async () => {
	const fixtures = fixture([user("plan my week")]);
	const stream = await open(fixtures);
	try {
		await stream.until("panel", 1);
		await stream.until("progress", 1);
		assert.match(stream.text(), /^event: progress\ndata: $/m, "an empty count is sent too, over an older one");

		fixtures.add(plan(["Read the calendar", "Draft the week"], 1));
		await stream.until("progress", 2);
		await stream.until("panel", 2);
		assert.match(stream.text(), /data: <span class="panel-count" aria-hidden="true">1\/2<\/span>/);
		assert.match(stream.text(), /Read the calendar/);

		fixtures.add(user("thanks"));
		await stream.until("entries", 3);
		await sleep(50);
		assert.equal(stream.count("progress"), 2, "the same count is not sent again");
		assert.equal(stream.count("panel"), 2, "nor the same overview");
	} finally {
		await stream.close();
	}
});

test("the panel it sends names an allowed tool of a connector as the connector's labels do", async () => {
	const fixtures = fixture([user("Add milk")]);
	const tool = "mcp__todoist__create_task";
	const chrome = { ...fixtures.chrome, panel: async () => ({ removed: [], allowed: [tool] }) };
	const labels = { [tool]: { en: "Creating a task", fr: "Création d’une tâche" } };
	const stream = await open({ ...fixtures, chrome }, undefined, labels);
	try {
		await stream.until("panel", 1);
		assert.match(stream.text(), /<span class="panel-item-name">Creating a task<\/span>/);
	} finally {
		await stream.close();
	}
});

test("a page's stream sends every part first, then only the parts that changed, one frame for a burst", async () => {
	let renders = 0;
	let second = "<p>1</p>";
	const listeners = new Set<() => void>();
	let unsubscribed = false;
	const stream = await openStream((c) =>
		streamSnapshots(c, "the test page", {
			render: async () => {
				renders += 1;
				return { first: "<p>same</p>", second };
			},
			subscribe(listener) {
				listeners.add(listener);
				return () => {
					listeners.delete(listener);
					unsubscribed = true;
				};
			},
		}),
	);
	await stream.until("second", 1);
	assert.equal(stream.count("first"), 1);

	second = "<p>2</p>";
	for (let i = 0; i < 3; i++) {
		for (const listener of listeners) {
			listener();
		}
	}
	await stream.until("second", 2);
	assert.equal(stream.count("first"), 1, "an unchanged part is not sent again");
	assert.equal(renders, 2, "three changes in one frame render once");

	await stream.close();
	const deadline = Date.now() + 3_000;
	while (!unsubscribed) {
		assert.ok(Date.now() < deadline, "the stream stopped listening when the browser went");
		await sleep(10);
	}
});

for (const next of ["reads again", "goes"] as const) {
	test(`a browser that stopped reading and then ${next} has not cost a render per change`, async () => {
		let version = 1;
		let renders = 0;
		let change = () => {};
		const stream = await openStream((c) =>
			streamSnapshots(c, "the test page", {
				render: async () => {
					renders += 1;
					return { part: `<p>${version}</p>` };
				},
				subscribe(listener) {
					change = listener;
					return () => {};
				},
			}),
		);
		await stream.until("part", 1);
		// Nothing is read from here on: a phone in a tunnel, while an answer is written.
		while (version < 8) {
			version += 1;
			change();
			await sleep(110);
		}
		const before = renders;
		if (next === "reads again") {
			await stream.until("part", before + 1);
			assert.match(stream.text(), /<p>8<\/p>/, "the newest snapshot");
		} else {
			await stream.close();
		}
		await sleep(50);
		assert.equal(renders - before, next === "reads again" ? 1 : 0);
		await stream.close();
	});
}

test("a HEAD of a stream says what it is and opens none", async () => {
	let listening = false;
	const app = new Hono();
	app.get("/stream", (c) =>
		streamSnapshots(c, "the test page", {
			render: async () => ({ part: "" }),
			subscribe() {
				listening = true;
				return () => {
					listening = false;
				};
			},
		}),
	);
	const response = await app.request("/stream", { method: "HEAD" });
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("content-type"), "text/event-stream");
	await sleep(20);
	assert.equal(listening, false);
});

test("a part kept until its source changes is rendered again after a change that came while it rendered", async () => {
	let change = () => {};
	let content = "one";
	const waiting: (() => void)[] = [];
	const part = keptUntil(
		(listener) => {
			change = listener;
			return () => {};
		},
		async () => {
			const read = content;
			await new Promise<void>((resolve) => waiting.push(resolve));
			return read;
		},
	);
	part.subscribe(() => {});
	const first = part.read();
	content = "two";
	change();
	waiting.shift()?.();
	assert.equal(await first, "one");
	const second = part.read();
	waiting.shift()?.();
	assert.equal(await second, "two");
	assert.equal(await part.read(), "two", "kept until the next change");
	assert.equal(waiting.length, 0);
});

test("the queued messages' request IDs are read once each, not at every frame, and never for an entry the inbox writes", async () => {
	const fixtures = fixture([user("hello")]);
	let reads = 0;
	fixtures.chrome.requests = async () => {
		reads += 1;
		return { entries: new Map(), queued: new Map() };
	};
	const stream = await open(fixtures);
	const frame = async (items: unknown[], frameNumber: number) => {
		fixtures.setDocs({ "pi.inbox": { items }, frame: { frameNumber } });
		await sleep(250);
	};
	try {
		await stream.until("live", 1);
		assert.equal(reads, 1, "read with the transcript");
		const write = { id: 50, mode: "write", entry: { kind: "app.recap", data: {} } };
		await frame([write], 1);
		await frame([write], 2);
		assert.equal(reads, 1, "an entry the inbox writes has no request ID to read");
		const followUp = { id: 51, mode: "followUp", content: "and then" };
		await frame([write, followUp], 3);
		await stream.until("live", 2);
		assert.equal(reads, 2, "a message queued is read once");
		await frame([write, followUp], 4);
		await frame([write, followUp], 5);
		assert.equal(reads, 2, "and not again at the frames after, even when it has no request ID");
	} finally {
		await stream.close();
	}
});

test("a stream is compressed with brotli when the browser accepts it, else gzip, else not at all", () => {
	assert.equal(streamEncoding("gzip, deflate, br, zstd"), "br", "brotli whatever the browser's order");
	assert.equal(streamEncoding("GZIP;q=1, BR;q=0.1"), "br", "and whatever its weight");
	assert.equal(streamEncoding("gzip, deflate"), "gzip");
	assert.equal(streamEncoding("br;q=0, gzip"), "gzip", "brotli refused");
	assert.equal(streamEncoding("br;q=0, *"), "gzip", "the wildcard stands only for what the header does not name");
	assert.equal(streamEncoding("*"), "br");
	assert.equal(streamEncoding("gzip;q=0"), "identity");
	assert.equal(streamEncoding("br;q=0, gzip;q=0, *"), "identity");
	assert.equal(streamEncoding("*;q=0"), "identity");
	assert.equal(streamEncoding("deflate, identity"), "identity");
	assert.equal(streamEncoding(""), "identity");
	assert.equal(streamEncoding(undefined), "identity");
});

test("a stream says it depends on the browser's encodings, and asks proxies to leave it as it is, compressed or not", async () => {
	for (const encoding of ["br", "gzip", undefined] as const) {
		const stream = await openStream(
			(c) => streamSnapshots(c, "the test page", { render: async () => ({}), subscribe: () => () => {} }),
			encoding,
		);
		try {
			assert.equal(stream.headers.get("content-type"), "text/event-stream");
			assert.equal(stream.headers.get("cache-control"), "no-cache, no-transform");
			assert.equal(stream.headers.get("vary"), "Accept-Encoding");
		} finally {
			await stream.close();
		}
	}
});

for (const encoding of ["br", "gzip"] as const) {
	test(`a page's stream compressed with ${encoding} stops listening when the browser goes, with events still unread`, async () => {
		let version = 1;
		const listeners = new Set<() => void>();
		let unsubscribed = false;
		const stream = await openStream(
			(c) =>
				streamSnapshots(c, "the test page", {
					render: async () => ({ part: `<p>${version}</p>`.repeat(200) }),
					subscribe(listener) {
						listeners.add(listener);
						return () => {
							listeners.delete(listener);
							unsubscribed = true;
						};
					},
				}),
			encoding,
		);
		try {
			await stream.until("part", 1);
			assert.match(stream.text(), /^event: part\ndata: <p>1<\/p>/);
			for (; version <= 5; version++) {
				for (const listener of listeners) {
					listener();
				}
				await sleep(120);
			}
		} finally {
			await stream.close();
		}
		const deadline = Date.now() + 3_000;
		while (!unsubscribed) {
			assert.ok(Date.now() < deadline, "the stream stopped listening when the browser went");
			await sleep(10);
		}
	});
}

test("a compressed stream the server ends ends whole, every event before it decoded", async () => {
	const fixtures = fixture([user("hello")]);
	fixtures.chrome.allowed = async () => false;
	const stream = await open(fixtures, "br");
	await stream.until("entries", 1);
	while (!(await stream.ended())) {}
	assert.match(stream.text(), /\n\n$/, "the last event whole");
});
