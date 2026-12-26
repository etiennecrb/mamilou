// The SSE streams: a transcript snapshot per new entry, the costly conversation listing only when it can change, a
// page's parts only when they differ, and nothing a page says it shows as it connects.
import "./instance.ts";
import assert from "node:assert/strict";
import { Duplex } from "node:stream";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createBrotliDecompress, createGunzip } from "node:zlib";
import type { Conversation } from "@earendil-works/pi-durable";
import { type Context, Hono } from "hono";
import type { ToolLabels } from "../src/agent/tool-labels.ts";
import { NotYours } from "../src/extensions/conversations/conversations.ts";
import { initialNotes } from "../src/extensions/notes/note-model.ts";
import { assetVersion } from "../src/server/assets.ts";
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
	const drawn = { spend: "", composer: "<div>Attach files</div>" };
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
		asked: async () => undefined,
		model: async () => ({ options: [], current: "Normal" }),
		composer: async () => drawn.composer,
		spend: async () => drawn.spend,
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
	/** Sets the line above the composer, or its menus, then says the chrome changed, as a run starting or ending does. */
	const setChrome = (parts: Partial<typeof drawn>) => {
		Object.assign(drawn, parts);
		for (const listener of chromeListeners) {
			listener();
		}
	};
	return { conversation, chrome, add, setDocs, setChrome, listings: () => listings };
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

/** Opens the conversation's stream, from a page that `shows` what it says, and reads its events as they arrive. */
function open(
	fixtures: ReturnType<typeof fixture>,
	{ encoding, labels = {}, shows }: { encoding?: "br" | "gzip"; labels?: ToolLabels; shows?: string } = {},
) {
	const handler = (c: Context) => streamConversation(c, fixtures.conversation, "en", labels, fixtures.chrome);
	return openStream(handler, encoding, shows);
}

/**
 * Opens the stream `handler` answers with, from a page that `shows` what it says, and reads its events as they arrive:
 * compressed with `encoding` when given, and then decompressed chunk by chunk, so an event is read only once the server
 * has flushed it.
 */
async function openStream(
	handler: (c: Context) => Response | Promise<Response>,
	encoding?: "br" | "gzip",
	shows?: string,
) {
	const app = new Hono();
	app.post("/stream", handler);
	const response = await app.request("/stream", {
		method: "POST",
		headers: encoding && { "Accept-Encoding": encoding },
		body: new URLSearchParams(shows),
	});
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
		/** The last event named `event`: its data, and the ETag it came with. */
		last(event: string) {
			const message = text.split("\n\n").findLast((candidate) => candidate.startsWith(`event: ${event}\n`));
			const field = (name: string) =>
				message
					?.split("\n")
					.filter((line) => line.startsWith(`${name}: `))
					.map((line) => line.slice(name.length + 2))
					.join("\n");
			return { data: field("data") ?? "", etag: field("id") ?? "" };
		},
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

/** The transcript's blocks in `html`, by the id of each: its ETag, and whether it is drawn or only named. */
const blocksIn = (html: string) =>
	new Map(
		[...html.matchAll(/<div id="((?:message|turn|divider)-\d+)" data-etag="([^"]+)"(><\/div>)?/g)].map(
			([, id, etag, named]) => [id, { etag: etag ?? "", drawn: named === undefined }] as const,
		),
	);

/** The blocks drawn in `html`, by their ids: the others are only named. */
const drawnIn = (html: string) => [...blocksIn(html)].flatMap(([id, block]) => (block.drawn ? [id] : []));

/** The events `stream` sent, by name. */
const eventsOf = (stream: { text(): string }) =>
	[...stream.text().matchAll(/^event: (.+)$/gm)].map((match) => match[1] ?? "");

/** What a page says it shows, of what `stream` sent last: the ETag of each part, and those of the transcript's blocks. */
function shownBy(stream: { text(): string; last(event: string): { data: string; etag: string } }): string {
	const parts = new Set(eventsOf(stream));
	const shown = new URLSearchParams();
	for (const part of parts) {
		const { data, etag } = stream.last(part);
		shown.set(part, part === "entries" ? [...blocksIn(data).values()].map((block) => block.etag).join(".") : etag);
	}
	return shown.toString();
}

/** A person's message, as the composer sends one. */
const typed = (text: string) => ({
	id: nextId++,
	kind: "conversations.message",
	data: { text, files: [], by: "me@localhost" },
	model: [{ role: "user", content: text, timestamp: 0 }],
});

const answer = (text: string) => ({
	id: nextId++,
	kind: "pi.assistant",
	model: [{ role: "assistant", content: [{ type: "text", text }], stopReason: "stop", timestamp: 0 }],
});

const RUNNING = { "pi.live": { run: { id: 1 } } };

test("what the reader may fork is read with the chrome, not per entry, and a change to it sends the transcript again", async () => {
	const fixtures = fixture([typed("hello"), answer("Hi!")]);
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
		// A version made in another tab: the transcript goes again, with its marks, the rest of it by name.
		const [message] = blocksIn(stream.last("entries").data).keys();
		marks = { branch: true, versions: { [Number(message?.split("-")[1])]: { index: 1, count: 2, next: 9 } } };
		changed?.();
		await stream.until("entries", sent + 1);
		assert.deepEqual(drawnIn(stream.last("entries").data), [message]);
	} finally {
		await stream.close();
	}
});

test("a page that connects gets only what it does not show: nothing when it is current, the new alone when it is not", async () => {
	const fixtures = fixture([typed("hello"), answer("Hi!")]);
	// The list is the same at every listing, as when nothing changed.
	const { render } = fixtures.chrome;
	fixtures.chrome.render = async () => ({ ...(await render()), threads: "<ul></ul>" });
	const first = await open(fixtures);
	await first.until("live", 1);
	const shows = shownBy(first);
	await first.close();

	const second = await open(fixtures, { shows });
	try {
		fixtures.add(typed("and again"));
		await second.until("entries", 1);
		assert.deepEqual(eventsOf(second), ["entries"], "only the transcript, once it had something new");
		assert.deepEqual(
			[...blocksIn(second.last("entries").data).values()].map((block) => block.drawn),
			[false, false, true],
			"the blocks the page shows by their names, the new message drawn",
		);
	} finally {
		await second.close();
	}
});

test("a page that shows an older transcript, or none it can name, gets the blocks it lacks", async () => {
	const fixtures = fixture([typed("hello"), answer("Hi!")]);
	const first = await open(fixtures);
	await first.until("entries", 1);
	const [message, turn] = [...blocksIn(first.last("entries").data).values()];
	await first.close();
	assert.ok(message && turn);
	for (const [shows, drawn] of [
		[`entries=${message.etag}`, [false, true]],
		[`entries=${message.etag}.outdated`, [false, true]],
		["entries=", [true, true]],
		["", [true, true]],
	] as const) {
		const stream = await open(fixtures, { shows });
		await stream.until("entries", 1);
		const sent = [...blocksIn(stream.last("entries").data).values()].map((block) => block.drawn);
		assert.deepEqual(sent, drawn, shows);
		await stream.close();
	}
	const none = fixture([]);
	const empty = await open(none, { shows: "entries=" });
	await empty.until("live", 1);
	assert.equal(empty.count("entries"), 0, "an empty transcript is what an empty page shows");
	await empty.close();
});

test("a page that lacks many of a long transcript's blocks gets them a piece at a time, the last first", async () => {
	const fixtures = fixture(
		Array.from({ length: 25 }, (_, index) => [typed(`question ${index}`), answer(`answer ${index}`)]).flat(),
	);
	/** What each transcript sent holds: the blocks drawn, those named, and the places of those that come after. */
	const sent = (stream: { text(): string }) =>
		stream
			.text()
			.split("\n\n")
			.filter((event) => event.startsWith("event: entries\n"))
			.map((event) => {
				const blocks = [...blocksIn(event)];
				return {
					drawn: drawnIn(event),
					named: blocks.filter(([, block]) => !block.drawn).length,
					places: [...event.matchAll(/<div id="([\w-]+)" class="(?:own-message|turn)"><\/div>/g)].map(
						(match) => match[1],
					),
					etags: blocks.map(([, block]) => block.etag),
				};
			});
	const none = await open(fixtures);
	await none.until("live", 1);
	const pieces = sent(none);
	await none.close();
	const ids = pieces
		.map(({ drawn }) => drawn)
		.reverse()
		.flat();
	assert.deepEqual(
		pieces.map(({ drawn, named, places }) => [drawn, named, places]),
		[
			[ids.slice(30), 0, ids.slice(0, 30)],
			[ids.slice(10, 30), 20, ids.slice(0, 10)],
			[ids.slice(0, 10), 40, []],
		],
		"each names what the ones before it brought, and says where the rest goes",
	);
	assert.equal(new Set(ids).size, 50);

	// As a page that just opened, on the last ones.
	const opened = await open(fixtures, { shows: `entries=${pieces[0]?.etags.join(".")}` });
	await opened.until("live", 1);
	assert.deepEqual(
		sent(opened).map(({ drawn }) => drawn),
		[ids.slice(10, 30), ids.slice(0, 10)],
	);
	await opened.close();
});

test("a run that starts or ends draws no message again but the turn it is in: what waits for its end is hidden by the page", async () => {
	const [question, first, next] = [typed("hello"), answer("Hi!"), typed("and again")];
	const fixtures = fixture([question, first]);
	fixtures.chrome.forks = async () => ({ branch: true, edit: true });
	const stream = await open(fixtures);
	try {
		await stream.until("live", 1);
		const { data } = stream.last("entries");
		assert.match(data, /data-edit-open="[^"]+" data-at-rest="true"/);
		assert.match(data, /hx-post="\/c\/undefined\/branch"[^>]*data-at-rest="true"/);
		const drawn = () => drawnIn(stream.last("entries").data);

		fixtures.setDocs(RUNNING);
		fixtures.add(next);
		await stream.until("entries", 2);
		assert.deepEqual(drawn(), [`message-${next.id}`], "the message that starts it");
		const said = answer("Hi again!");
		fixtures.add(said);
		await stream.until("entries", 3);
		assert.deepEqual(drawn(), [`turn-${said.id}`], "the answer to it");
		fixtures.setDocs({});
		await stream.until("entries", 4);
		assert.deepEqual(drawn(), [`turn-${said.id}`], "the answer again, now that it is over");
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

		fixtures.setChrome({ spend: '<p class="spend-warning">Expensive</p>' });
		await stream.until("spend", 2);
		assert.match(stream.text(), /^event: spend\ndata: <p class="spend-warning">Expensive<\/p>$/m);

		const listed = fixtures.listings();
		fixtures.setChrome({ spend: '<p class="spend-warning">Expensive</p>' });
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

test("the composer's menus go with the first snapshot, then only as what they offer changes", async () => {
	const fixtures = fixture([user("hello")]);
	const stream = await open(fixtures);
	try {
		await stream.until("spend", 1);
		assert.equal(stream.count("composer"), 1);
		fixtures.setChrome({ spend: '<p class="spend-warning">Expensive</p>' });
		await stream.until("spend", 2);
		assert.equal(stream.count("composer"), 1, "the same menus are not sent again");

		fixtures.setChrome({ composer: "<div>Attach files, Almanac</div>" });
		await stream.until("composer", 2);
		assert.match(stream.text(), /^event: composer\ndata: <div>Attach files, Almanac<\/div>$/m);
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
	const stream = await open({ ...fixtures, chrome }, { labels });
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

test("a page from another build than the server's is told so first, and followed still", async () => {
	const source = { render: async () => ({ part: "<p>1</p>" }), subscribe: () => () => {} };
	const page = (build: string) =>
		openStream((c) => streamSnapshots(c, "the test page", source), undefined, `build=${build}`);
	const older = await page("another");
	await older.until("part", 1);
	assert.match(older.text(), /^event: outdated\ndata: \n\nevent: part\n/);
	await older.close();
	const current = await page(assetVersion());
	await current.until("part", 1);
	assert.equal(current.count("outdated"), 0);
	await current.close();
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
	const fixtures = fixture([typed("hello"), answer("Hi!")]);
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
		const write = { id: 50, mode: "write", entry: { kind: "conversations.steps-recap", data: {} } };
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
	const stream = await open(fixtures, { encoding: "br" });
	await stream.until("entries", 1);
	while (!(await stream.ended())) {}
	assert.match(stream.text(), /\n\n$/, "the last event whole");
});
