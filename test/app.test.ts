// Routes: a POST body is bounded before it is read, a message within the limit still goes through, and static files
// are served from the app's own folder.
import "./instance.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createBrotliDecompress, gunzipSync } from "node:zlib";
import type { Agent } from "../src/agent/agent.ts";
import { NotYours } from "../src/extensions/conversations/conversations.ts";
import { BadFile, type StoredFile } from "../src/extensions/conversations/files.ts";
import { ForkError } from "../src/extensions/conversations/fork-model.ts";
import { UnknownEntry } from "../src/extensions/conversations/model-choice.ts";
import { LimitReached } from "../src/extensions/conversations/withholding.ts";
import { addToLibrary, emptyLibrary } from "../src/extensions/library/library.ts";
import { initialNotes } from "../src/extensions/notes/note-model.ts";
import { createApp } from "../src/server/app.tsx";
import { assetVersion, PUBLIC_DIR } from "../src/server/assets.ts";
import { FILE_MAX } from "../src/shared/file-size.ts";
import { PREVIEW_BYTES } from "../src/ui/preview.tsx";

/**
 * A fake agent from `parts`, which stand for the agent and for every person's (`agent.as`) at once: these tests have
 * one person, the owner, as without Cloudflare Access.
 */
function fake(parts: Record<string, unknown>): Agent {
	const agent = {
		person: "me@localhost",
		people: async () => ({ names: {} }),
		push: { key: "BPushKey" },
		spend: async () => 0,
		// No connector is set up: Settings and the composer have no switch, and there are no apps. MODELS has one entry,
		// so the composer has no model picker.
		connectors: { settings: async () => [], draft: async () => [], conversation: async () => [] },
		model: { draft: async () => ({ options: [{ name: "faux", model: "faux-1", thinking: "max" }], current: "faux" }) },
		appsOn: () => false,
		...parts,
		as: () => agent,
	};
	return agent as unknown as Agent;
}

/** A summary's own fields: the person's, not shared, last written in now, as a list read today shows it. */
const MINE = { mine: true, owner: { email: "me@localhost", name: "Me" }, shared: false, lastMessageAt: Date.now() };

/** An agent that only records the drafts it is asked to start; the body limit must refuse before reaching it. */
function fakeAgent() {
	const started: string[] = [];
	const agent = fake({
		start: async (message: { text: string }) => {
			started.push(message.text);
			return 7;
		},
	});
	return { agent, started };
}

const post = (text: string) =>
	new Request("http://localhost/new/messages", {
		method: "POST",
		headers: { "hx-request": "true" },
		body: new URLSearchParams({ text, requestId: "body-limit-test" }),
	});

test("a body larger than any valid message is refused before it is read", async () => {
	const { agent, started } = fakeAgent();
	const response = await createApp(agent).fetch(post("x".repeat(300_000)));
	assert.equal(response.status, 413);
	assert.deepEqual(started, []);
});

test("a message with too much in it, or a file no longer kept, is refused with a sentence for its writer", async () => {
	const { agent, started } = fakeAgent();
	const app = createApp(agent);
	const send = async (fields: [string, string][], language: string, to = app) => {
		const answer = await to.fetch(
			new Request("http://localhost/new/messages", {
				method: "POST",
				headers: { "hx-request": "true", Cookie: `lang=${language}` },
				body: new URLSearchParams([["requestId", "too-much-test"], ...fields]),
			}),
		);
		return [answer.status, answer.headers.get("app-reason"), await answer.text()];
	};
	const text = "x".repeat(20_001);
	assert.deepEqual(await send([["text", text]], "en"), [
		413,
		"1",
		"A message is 20,000 characters at most, and this one has 20,001.",
	]);
	const [, , french] = await send([["text", text]], "fr");
	assert.match(String(french), /20.000 caractères au plus.*20.001/);
	const files = Array.from({ length: 21 }, (): [string, string] => ["file", "{}"]);
	assert.deepEqual((await send(files, "en")).slice(0, 2), [413, "1"]);
	assert.deepEqual(started, []);

	const lost = createApp(
		fake({
			start: async () => {
				throw new BadFile("no stored file");
			},
		}),
	);
	const [status, marked, words] = await send([["text", "hello"]], "en", lost);
	assert.deepEqual([status, marked], [409, "1"]);
	assert.doesNotMatch(String(words), /stored file/);
});

test("the longest valid message fits under the limit, even with characters that encode to 9 bytes", async () => {
	const { agent, started } = fakeAgent();
	const text = "€".repeat(20_000);
	const response = await createApp(agent).fetch(post(text));
	assert.equal(response.status, 204);
	assert.equal(response.headers.get("hx-redirect"), "/c/7");
	assert.deepEqual(started, [text]);
});

test("assets are served from the app's folder, whichever directory it was started from", async (t) => {
	const started = process.cwd();
	process.chdir(mkdtempSync(join(tmpdir(), "mamilou-elsewhere-")));
	t.after(() => process.chdir(started));

	const { agent } = fakeAgent();
	const response = await createApp(agent).fetch(new Request(`http://localhost/icon.svg?v=${assetVersion()}`));
	assert.equal(response.status, 200);
	assert.match(await response.text(), /<title>Mamilou<\/title>/);
	assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
});

test("PDF.js's own files come from a folder whose path carries the version, cached like the other assets", async (t) => {
	// The folder is generated by the build: a file of the test's own stands in for a decoder.
	const folder = join(PUBLIC_DIR, "vendor", "pdfjs", "wasm");
	const name = `test-${process.pid}.wasm`;
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, name), "decoder");
	t.after(() => rmSync(join(folder, name)));

	const { agent } = fakeAgent();
	const app = createApp(agent);
	const current = await app.fetch(new Request(`http://localhost/vendor/pdfjs/${assetVersion()}/wasm/${name}`));
	assert.equal(current.status, 200);
	assert.equal(await current.text(), "decoder");
	assert.equal(current.headers.get("cache-control"), "public, max-age=31536000, immutable");
	// The worker that fetches them may compile WebAssembly, and nothing else it could not before.
	assert.match(current.headers.get("content-security-policy") ?? "", /script-src 'self' 'wasm-unsafe-eval';/);
	// A page from before a deploy still gets the file, revalidated rather than kept.
	const stale = await app.fetch(new Request(`http://localhost/vendor/pdfjs/0123456789ab/wasm/${name}`));
	assert.equal(stale.status, 200);
	assert.equal(stale.headers.get("cache-control"), "no-cache");
	// A file that is not there is never kept for a year under the current version.
	const missing = await app.fetch(new Request(`http://localhost/vendor/pdfjs/${assetVersion()}/wasm/none.wasm`));
	assert.equal(missing.status, 404);
	assert.doesNotMatch(missing.headers.get("cache-control") ?? "", /immutable/);
});

test("the page's modules are served from the versioned folder their relative imports stay in", async () => {
	const { agent } = fakeAgent();
	const app = createApp(agent);
	for (const name of ["main.js", "composer.js"]) {
		const current = await app.fetch(new Request(`http://localhost/app/${assetVersion()}/${name}`));
		assert.equal(current.status, 200, name);
		assert.match(current.headers.get("content-type") ?? "", /javascript/, name);
		assert.equal(current.headers.get("cache-control"), "public, max-age=31536000, immutable", name);
	}
	// A page from before a deploy still gets the modules, revalidated rather than kept.
	const stale = await app.fetch(new Request("http://localhost/app/0123456789ab/main.js"));
	assert.equal(stale.status, 200);
	assert.equal(stale.headers.get("cache-control"), "no-cache");
	const missing = await app.fetch(new Request(`http://localhost/app/${assetVersion()}/none.js`));
	assert.equal(missing.status, 404);
	assert.doesNotMatch(missing.headers.get("cache-control") ?? "", /immutable/);
});

test("pages, styles and scripts come compressed to a browser that accepts it, and whole to any other", async () => {
	const app = createApp(fake({ list: async () => [], toolLabels: {}, notes: { read: async () => initialNotes() } }));
	for (const path of ["/", `/app/${assetVersion()}/main.js`, `/icon.svg?v=${assetVersion()}`]) {
		const get = (headers: Record<string, string>) => app.fetch(new Request(`http://localhost${path}`, { headers }));
		const whole = await get({});
		assert.equal(whole.headers.get("content-encoding"), null, path);
		const small = await get({ "Accept-Encoding": "gzip, deflate, br, zstd" });
		assert.equal(small.headers.get("content-encoding"), "gzip", path);
		assert.match(small.headers.get("vary") ?? "", /Accept-Encoding/, path);
		assert.equal(gunzipSync(await small.arrayBuffer()).toString(), await whole.text(), path);
	}
});

test("the language switch is a page's link: a picture in an answer that points at it switches nothing", async () => {
	const { agent } = fakeAgent();
	const app = createApp(agent);
	const get = (headers: HeadersInit) => app.fetch(new Request("http://localhost/lang/fr?next=%2Fnotes", { headers }));
	const drawn = await get({ "sec-fetch-dest": "image", accept: "image/avif,image/webp,*/*;q=0.8" });
	assert.equal(drawn.status, 404);
	assert.equal(drawn.headers.get("set-cookie"), null);
	const followed = await get({ "sec-fetch-dest": "document", accept: "text/html" });
	assert.equal(followed.headers.get("location"), "/notes");
	assert.match(followed.headers.get("set-cookie") ?? "", /^lang=fr;/);
	assert.match(
		(await get({})).headers.get("set-cookie") ?? "",
		/^lang=fr;/,
		"a browser that does not say still switches",
	);
});

test("the language switch only returns to the app's own pages", async () => {
	const { agent } = fakeAgent();
	const app = createApp(agent);
	const next = async (path: string) =>
		(await app.fetch(new Request(`http://localhost/lang/fr?next=${encodeURIComponent(path)}`))).headers.get("location");
	// Every page the sidebar and Settings open: Settings is a dialog over each of them.
	const sidebar = ["/c/12", "/", "/notes", "/notes/4", "/library", "/scheduled", "/projects", "/projects/3", "/apps"];
	const project = "/projects/3/new";
	const settings = [
		"/usage",
		"/usage/2026-11",
		"/connectors",
		"/connectors/reviews/0f8fad5b-d9cb-469f-a165-70867728950e",
	];
	for (const page of [...sidebar, project, "/apps/family/shopping", "/apps/ana-k-4k2/garden_plan", ...settings]) {
		assert.equal(await next(page), page);
	}
	assert.equal(await next("/new"), "/");
	assert.equal(await next("/apps/family"), "/", "an app's page names its owner and its name");
	assert.equal(await next("/apps/family/shopping/screens"), "/");
	// A segment a browser resolves is no name: each of these would land on another page.
	for (const dotted of ["/apps/../new", "/apps/x/..", "/apps/%2e%2e/new", "/apps/family/%2E"]) {
		assert.equal(await next(dotted), "/", dotted);
	}
	assert.equal(await next("/usage/main"), "/", "a page's parts are not pages");
	assert.equal(await next("/connectors/reviews/../../x"), "/");
	assert.equal(await next("https://example.com/"), "/");
	assert.equal(await next("//example.com"), "/");
});

test("Send now steers a queued message by its id, has nothing to say of one no longer queued, and says a limit that keeps it", async () => {
	const steered: number[] = [];
	const agent = fake({
		get: async (id: number) => ({ id }),
		steer: async (_conversation: unknown, id: number) => {
			steered.push(id);
			if (id === 5) {
				throw new LimitReached("family", false, "steer");
			}
			if (id === 6) {
				throw new LimitReached("ceiling", true, "steer");
			}
			return id === 3 ? "steered" : "gone";
		},
	});
	const app = createApp(agent);
	const steer = (path: string, language = "en") =>
		app.fetch(
			new Request(`http://localhost${path}`, {
				method: "POST",
				headers: { "hx-request": "true", cookie: `lang=${language}` },
			}),
		);
	assert.equal((await steer("/c/1/queue/3/steer")).status, 204);
	assert.equal((await steer("/c/1/queue/4/steer")).status, 204, "it was sent, or taken back: the page shows which");
	assert.equal((await steer("/c/1/queue/x/steer")).status, 404);
	assert.equal((await steer("/c/1/queue/0/steer")).status, 404);
	const capped = await steer("/c/1/queue/5/steer", "fr");
	assert.deepEqual(
		[capped.status, capped.headers.get("limit-reached"), await capped.text()],
		[
			409,
			"family",
			"La limite de ce mois est atteinte : ceci ne peut pas être envoyé maintenant. Demande à l’administrateur de l’augmenter.",
		],
	);
	const ceiling = await steer("/c/1/queue/6/steer");
	assert.deepEqual(
		[ceiling.status, ceiling.headers.get("limit-reached"), await ceiling.text()],
		[
			409,
			"ceiling",
			"This conversation has reached its spending limit, so this can't be sent now. You can raise it on the usage page.",
		],
	);
	assert.deepEqual(steered, [3, 4, 5, 6]);
});

test("an edited message goes to the version it makes, with no text when its files go, and a bad edit or one refused is answered so", async () => {
	const asked: [number, string, string][] = [];
	const agent = fake({
		get: async (id: number) => ({ id }),
		edit: async (conversation: { id: number }, entry: number, text: string, requestId: string) => {
			asked.push([entry, text, requestId]);
			if (conversation.id === 3 || (text === "" && conversation.id === 4)) {
				throw new ForkError("busy, or a message that would say nothing");
			}
			return 12;
		},
	});
	const app = createApp(agent);
	const edit = (path: string, fields: Record<string, string>) =>
		app.fetch(
			new Request(`http://localhost${path}`, {
				method: "POST",
				headers: { "hx-request": "true" },
				body: new URLSearchParams(fields),
			}),
		);
	const made = await edit("/c/1/messages/5/edit", { text: " for six ", requestId: "edit-request-1" });
	assert.equal(made.status, 204);
	assert.equal(made.headers.get("hx-redirect"), "/c/12");
	assert.equal((await edit("/c/3/messages/5/edit", { text: "for six", requestId: "edit-request-2" })).status, 409);
	// No text: the agent sends the message's files alone, or refuses when it has none left.
	assert.equal((await edit("/c/1/messages/5/edit", { text: "  ", requestId: "edit-request-3" })).status, 204);
	assert.equal((await edit("/c/4/messages/5/edit", { text: "", requestId: "edit-request-5" })).status, 409);
	assert.equal((await edit("/c/1/messages/5/edit", { text: "for six", requestId: "short" })).status, 400);
	assert.equal((await edit("/c/1/messages/x/edit", { text: "for six", requestId: "edit-request-4" })).status, 400);
	assert.deepEqual(asked, [
		[5, "for six", "edit-request-1"],
		[5, "for six", "edit-request-2"],
		[5, "", "edit-request-3"],
		[5, "", "edit-request-5"],
	]);
});

test("Ask again goes to the version it makes, and is refused for a message that is no longer the last, or at a limit", async () => {
	const asked: number[] = [];
	const agent = fake({
		get: async (id: number) => ({ id }),
		retry: async (_conversation: unknown, entry: number) => {
			asked.push(entry);
			if (entry === 30) {
				throw new LimitReached("person", false, "retry");
			}
			if (entry === 31) {
				throw new LimitReached("ceiling", true, "retry");
			}
			if (entry !== 21) {
				throw new ForkError("not the last message");
			}
			return 13;
		},
	});
	const app = createApp(agent);
	const retry = (entry: string, language = "en") =>
		app.fetch(
			new Request("http://localhost/c/1/retry", {
				method: "POST",
				headers: { "hx-request": "true", cookie: `lang=${language}` },
				body: new URLSearchParams({ entry }),
			}),
		);
	const made = await retry("21");
	assert.equal(made.status, 204);
	assert.equal(made.headers.get("hx-redirect"), "/c/13");
	// A stale page's conflict is not for the page: it names no limit.
	const stale = await retry("20");
	assert.equal(stale.status, 409);
	assert.equal(stale.headers.get("limit-reached"), null);
	assert.equal((await retry("x")).status, 400);
	// A limit's says so in the reader's language, the owner's pointing to the usage page.
	const capped = await retry("30");
	assert.deepEqual(
		[capped.status, capped.headers.get("limit-reached"), await capped.text()],
		[409, "person", "This month's limit is still reached. Ask the administrator for more."],
	);
	const ceiling = await retry("31", "fr");
	assert.deepEqual(
		[ceiling.status, ceiling.headers.get("limit-reached"), await ceiling.text()],
		[
			409,
			"ceiling",
			"La limite de dépense de cette conversation est toujours atteinte. Augmente-la d’abord sur la page Consommation.",
		],
	);
	assert.deepEqual(asked, [21, 20, 30, 31]);
});

test("Branch goes to the branch an answer makes, and is refused to a reader who is not the owner or while a run goes on", async () => {
	const asked: number[] = [];
	const agent = fake({
		get: async (id: number) => ({ id }),
		branch: async (conversation: { id: number }, entry: number) => {
			asked.push(entry);
			if (conversation.id === 2) {
				throw new NotYours();
			}
			if (conversation.id === 3) {
				throw new ForkError("busy");
			}
			return 9;
		},
	});
	const app = createApp(agent);
	const branch = (path: string, entry: string) =>
		app.fetch(
			new Request(`http://localhost${path}`, {
				method: "POST",
				headers: { "hx-request": "true" },
				body: new URLSearchParams({ entry }),
			}),
		);
	const made = await branch("/c/1/branch", "14");
	assert.equal(made.status, 204);
	assert.equal(made.headers.get("hx-redirect"), "/c/9");
	assert.equal((await branch("/c/2/branch", "14")).status, 403);
	assert.equal((await branch("/c/3/branch", "14")).status, 409);
	assert.equal((await branch("/c/1/branch", "x")).status, 400);
	assert.equal((await branch("/c/1/branch", "0")).status, 400);
	assert.deepEqual(asked, [14, 14, 14]);
});

test("the routes kept for pages opened before the draft page existed are gone", async () => {
	const { agent } = fakeAgent();
	const app = createApp(agent);
	assert.equal((await app.fetch(new Request("http://localhost/new"))).status, 404);
	const post = new Request("http://localhost/c/new", { method: "POST", headers: { "hx-request": "true" } });
	assert.equal((await app.fetch(post)).status, 404);
});

test("a page open since before its stream was a POST is sent an element that has it load again", async () => {
	const app = createApp(fakeAgent().agent);
	const get = (path: string, headers: Record<string, string>) =>
		app.fetch(new Request(`http://localhost${path}`, { headers }));
	const stream = await get("/c/7/stream", { Accept: "text/event-stream" });
	assert.equal(stream.headers.get("content-type"), "text/event-stream");
	const [, asked = ""] =
		/^event: sidebar\ndata: <i hx-get="([^"]+)" hx-trigger="load"><\/i>\n\n$/.exec(await stream.text()) ?? [];
	assert.equal((await get(asked, { "HX-Request": "true" })).headers.get("hx-refresh"), "true");
	assert.equal((await get("/c/7/abort", { "HX-Request": "true" })).status, 404);
});

test("the draft page renders, and a conversation route 404s for a malformed or unknown id", async () => {
	const asked: unknown[] = [];
	const agent = fake({
		list: async () => [],
		toolLabels: {},
		appsOn: () => false,
		notes: { read: async () => initialNotes() },
		get: async (id: unknown) => {
			asked.push(id);
			return undefined;
		},
	});
	const app = createApp(agent);

	const draft = await app.fetch(new Request("http://localhost/"));
	assert.equal(draft.status, 200);
	assert.equal(draft.headers.get("cache-control"), "no-store");
	assert.match(await draft.text(), /hx-post="\/new\/messages"/);

	for (const path of ["/c/abc", "/c/0", "/c/7"]) {
		assert.equal((await app.fetch(new Request(`http://localhost${path}`))).status, 404, path);
	}
	for (const path of ["/c/7/stream", "/c/7/abort"]) {
		assert.equal((await app.fetch(action(path))).status, 404, path);
	}
	assert.deepEqual(asked, [7, 7, 7], "a malformed id never reaches the agent");
});

test("a page's stream comes compressed with brotli, each event decoded as it arrives, and stops listening when the page goes", async () => {
	const conversations: unknown[] = [];
	const listeners = new Set<() => void>();
	// The threads and the notes each subscribe the same listener.
	let subscriptions = 0;
	const subscribe = (listener: () => void) => {
		listeners.add(listener);
		subscriptions += 1;
		return () => {
			listeners.delete(listener);
			subscriptions -= 1;
		};
	};
	const app = createApp(
		fake({
			list: async () => [...conversations],
			notes: { read: async () => initialNotes() },
			subscribeThreads: subscribe,
			subscribeNotes: subscribe,
		}),
	);
	const response = await app.fetch(
		new Request("http://localhost/notes/stream", {
			method: "POST",
			headers: { "HX-Request": "true", "Accept-Encoding": "gzip, deflate, br, zstd" },
		}),
	);
	assert.equal(response.headers.get("content-encoding"), "br");
	assert.ok(response.body);
	// Decompressed as it comes, chunk by chunk: an event is read only once the server has flushed it, and the stream
	// stays open throughout.
	const reader = response.body
		.pipeThrough(Duplex.toWeb(createBrotliDecompress()) as ReadableWritablePair<Uint8Array, Uint8Array>)
		.getReader();
	const decoder = new TextDecoder();
	let text = "";
	const until = async (pattern: RegExp) => {
		// Raced against a deadline: an event the server never flushes would otherwise wait forever.
		const late = sleep(3_000, undefined, { ref: false }).then(() => assert.fail(`expected ${pattern}`));
		while (!pattern.test(text)) {
			const { value, done } = await Promise.race([reader.read(), late]);
			assert.equal(done, false, "the stream ended early");
			text += decoder.decode(value, { stream: true });
		}
	};
	try {
		await until(/^event: notes$/m);
		assert.match(text, /^event: sidebar$/m, "every part first");

		conversations.push({ id: 4, title: "Films for the weekend", pinned: false, archived: false, ...MINE });
		for (const listener of listeners) {
			listener();
		}
		await until(/Films for the weekend/);
		assert.equal(text.match(/^event: sidebar$/gm)?.length, 2, "the changed part, decoded with the window before it");
	} finally {
		await reader.cancel();
	}
	const deadline = Date.now() + 3_000;
	while (subscriptions > 0) {
		assert.ok(Date.now() < deadline, "the stream stopped listening when the page went");
		await sleep(10);
	}
});

/** An agent with three threads that records what the thread routes ask of it. */
function threadAgent() {
	const calls: unknown[][] = [];
	const conversations = [
		{ id: 3, title: "Third", pinned: true, archived: false, ...MINE },
		{ id: 2, title: "Second", pinned: false, archived: false, ...MINE },
		{ id: 1, title: "First", pinned: false, archived: false, ...MINE },
	];
	const agent = fake({
		toolLabels: {},
		appsOn: () => false,
		notes: { read: async () => initialNotes() },
		list: async () => [...conversations],
		get: async (id: number) => (conversations.some((chat) => chat.id === id) ? { id } : undefined),
		changeThread: async (id: number, change: string) => void calls.push(["change", id, change]),
		rename: async (id: number, title: string) => void calls.push(["rename", id, title]),
		remove: async (conversation: { id: number }) => {
			calls.push(["remove", conversation.id]);
			conversations.splice(
				conversations.findIndex((chat) => chat.id === conversation.id),
				1,
			);
		},
	});
	return { agent, calls };
}

const action = (path: string, body: Record<string, string> = {}, from = "http://localhost/") =>
	new Request(`http://localhost${path}`, {
		method: "POST",
		headers: { "hx-request": "true", "hx-current-url": from },
		body: new URLSearchParams(body),
	});

test("pin, unpin, archive and unarchive change the thread and answer with the list", async () => {
	const { agent, calls } = threadAgent();
	const app = createApp(agent);
	for (const change of ["pin", "unpin", "archive", "unarchive"]) {
		const response = await app.fetch(action(`/c/2/${change}`, {}, "http://localhost/c/2"));
		assert.equal(response.status, 200, change);
		const list = await response.text();
		assert.match(list, /^<div class="thread-list/);
		// The same for every page, which marks its open row itself.
		assert.match(list, /href="\/c\/2"/);
		assert.doesNotMatch(list, /aria-current/);
	}
	assert.deepEqual(calls, [
		["change", 2, "pin"],
		["change", 2, "unpin"],
		["change", 2, "archive"],
		["change", 2, "unarchive"],
	]);
	assert.equal((await app.fetch(action("/c/9/pin"))).status, 404);
	const plain = new Request("http://localhost/c/2/pin", { method: "POST" });
	assert.equal((await app.fetch(plain)).status, 400, "a thread action is a write like any other");
});

test("rename needs a title", async () => {
	const { agent, calls } = threadAgent();
	const app = createApp(agent);
	assert.equal((await app.fetch(action("/c/2/rename", { title: "   " }))).status, 400);
	assert.equal((await app.fetch(action("/c/2/rename", { title: "  Holidays  " }))).status, 200);
	assert.deepEqual(calls, [["rename", 2, "Holidays"]]);
});

test("deleting another thread answers with the list; deleting the open one opens the next, or a new chat", async () => {
	const { agent, calls } = threadAgent();
	const app = createApp(agent);
	const other = await app.fetch(action("/c/1/delete", {}, "http://localhost/c/3"));
	assert.equal(other.status, 200);
	assert.ok(!(await other.text()).includes('href="/c/1"'));

	// The open thread is the pinned one at the top: the next one down the list opens.
	const open = await app.fetch(action("/c/3/delete", {}, "http://localhost/c/3"));
	assert.equal(open.status, 204);
	assert.equal(open.headers.get("hx-redirect"), "/c/2");

	// The last thread leaves a new chat.
	const last = await app.fetch(action("/c/2/delete", {}, "http://localhost/c/2"));
	assert.equal(last.headers.get("hx-redirect"), "/");
	assert.deepEqual(calls, [
		["remove", 1],
		["remove", 3],
		["remove", 2],
	]);
});

/**
 * An agent with one conversation, 5, on the entry Deep, listing an image and an HTML page, that records the uploads,
 * with the entry each is checked against, and the messages it gets.
 */
function fileAgent() {
	const dir = mkdtempSync(join(tmpdir(), "mamilou-downloads-"));
	const image = { sha: "a".repeat(64), name: "photo.png", size: 4, type: "image/png", origin: "upload" };
	const page = { sha: "b".repeat(64), name: "page été.html", size: 25, type: "text/html", origin: "artifact" };
	const notes = { sha: "8".repeat(64), name: "notes.md", size: 31, type: "text/markdown", origin: "upload" };
	writeFileSync(join(dir, image.sha), new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
	writeFileSync(join(dir, page.sha), "<script>alert(1)</script>");
	writeFileSync(join(dir, notes.sha), "# Courses\n\n- pain\n- <b>lait</b>");
	const uploads: string[] = [];
	const sent: unknown[] = [];
	const agent = fake({
		toolLabels: {},
		appsOn: () => false,
		notes: { read: async () => initialNotes() },
		get: async (id: number) => (id === 5 ? { id } : undefined),
		model: {
			of: async (id: number) => {
				if (id !== 5) {
					throw new NotYours(`conversation ${id} is not one me@localhost reads`);
				}
				return { options: [], current: "Deep" };
			},
		},
		file: async (id: number, sha: string) =>
			id === 5 ? [image, page, notes].find((file) => file.sha === sha) : undefined,
		filePath: (sha: string) => join(dir, sha),
		upload: async (source: AsyncIterable<Uint8Array>, name: string, entry?: string) => {
			let size = 0;
			for await (const chunk of source) {
				size += chunk.byteLength;
			}
			uploads.push(`${name}:${size}${entry === undefined ? "" : ` on ${entry}`}`);
			return name.endsWith(".pdf")
				? { ok: false, reason: "needs_computer" }
				: { ok: true, file: { sha: "c".repeat(64), name, size, type: "text/plain" } };
		},
		send: async (_conversation: unknown, message: unknown) => void sent.push(message),
		start: async (message: unknown) => {
			sent.push(message);
			return 5;
		},
	});
	return { agent, uploads, sent, image, page, notes, dir };
}

const upload = (name: string, body: BodyInit, headers: Record<string, string> = { "hx-request": "true" }) =>
	new Request("http://localhost/files", {
		method: "POST",
		headers: { ...headers, "x-file-name": encodeURIComponent(name) },
		body,
	});

test("the model picker's pick reaches a conversation and a new chat, and an unknown entry or someone else's conversation is refused", async () => {
	const calls: unknown[] = [];
	const known = (name: string | undefined) => {
		if (name !== undefined && name !== "Quick" && name !== "Deep") {
			throw new UnknownEntry(`"${name}" is no entry of MODELS`);
		}
	};
	const app = createApp(
		fake({
			get: async (id: number) => (id === 4 ? { id } : undefined),
			model: {
				choose: async (id: number, name: string) => {
					known(name);
					calls.push(["choose", id, name]);
				},
			},
			start: async (_message: unknown, _requestId: string, _language: string, options: { model?: string }) => {
				known(options.model);
				calls.push(["start", options.model]);
				return 7;
			},
		}),
	);
	const send = (path: string, body: Record<string, string>) => app.fetch(action(path, body));
	assert.equal((await send("/c/4/model", { model: "Deep" })).status, 204);
	assert.equal((await send("/c/4/model", { model: "Gone" })).status, 400, "no entry of MODELS");
	assert.equal((await send("/c/4/model", {})).status, 400);
	assert.equal((await send("/c/5/model", { model: "Deep" })).status, 404, "not theirs to read");
	const started = await send("/new/messages", { text: "hi", requestId: "model-picked", model: "Deep" });
	assert.equal(started.status, 204);
	assert.equal(started.headers.get("hx-redirect"), "/c/7");
	assert.equal((await send("/new/messages", { text: "hi", requestId: "model-untouched" })).status, 204);
	assert.equal((await send("/new/messages", { text: "hi", requestId: "model-gone", model: "Gone" })).status, 400);
	assert.deepEqual(calls, [
		["choose", 4, "Deep"],
		["start", "Deep"],
		// A draft whose picker nobody touched sends no name, and follows `default`.
		["start", undefined],
	]);
});

test("an upload streams past the message limit to the agent, and answers with the chip that sends it", async () => {
	const { agent, uploads } = fileAgent();
	const response = await createApp(agent).fetch(upload("notes été.txt", new Uint8Array(300_000)));
	assert.equal(response.status, 200);
	const chip = await response.text();
	assert.ok(chip.includes(`name="file" value="${"c".repeat(64)}/notes été.txt"`));
	assert.deepEqual(uploads, ["notes été.txt:300000"]);
});

test("an upload needs htmx's header, is refused past the limit before it is read, and a refusal says why", async () => {
	const { agent, uploads } = fileAgent();
	const app = createApp(agent);
	assert.equal((await app.fetch(upload("a.txt", new Uint8Array(3), {}))).status, 400);

	// A browser says how large the body is: past the limit, the body is never read.
	const big = await app.fetch(
		upload("film.mov", new Uint8Array(3), { "hx-request": "true", "content-length": String(FILE_MAX + 1) }),
	);
	assert.equal(big.status, 413);
	assert.match(await big.text(), /data-refused/);

	const pdf = await app.fetch(upload("facture.pdf", new Uint8Array(3)));
	assert.equal(pdf.status, 415);
	assert.match(await pdf.text(), /can&#39;t be attached here|can't be attached here/);
	assert.deepEqual(uploads, ["facture.pdf:3"], "the large file never reached the agent");
});

test("an upload is checked against the model its message would go out on: the conversation's, else the draft's pick", async () => {
	const { agent, uploads } = fileAgent();
	const app = createApp(agent);
	const from = (page: string, model?: string) => ({
		"hx-request": "true",
		"hx-current-url": `http://localhost${page}`,
		...(model === undefined ? {} : { "x-model": encodeURIComponent(model) }),
	});
	for (const headers of [
		from("/c/5"),
		// The conversation's own entry, whatever a page says it picked.
		from("/c/5", "Quick"),
		from("/", "Rapide été"),
		from("/projects/3", "Quick"),
		// A draft nobody picked for, a conversation the person does not read, and a name that does not decode: `default`.
		from("/"),
		from("/c/6"),
		{ ...from("/"), "x-model": "%E0%A4%A" },
	]) {
		assert.equal((await app.fetch(upload("a.txt", new Uint8Array(1), headers))).status, 200);
	}
	assert.deepEqual(uploads, [
		"a.txt:1 on Deep",
		"a.txt:1 on Deep",
		"a.txt:1 on Rapide été",
		"a.txt:1 on Quick",
		"a.txt:1",
		"a.txt:1",
		"a.txt:1",
	]);
});

test("a message carries its files to the agent, may have no text, and a malformed file is refused", async () => {
	const { agent, sent } = fileAgent();
	const app = createApp(agent);
	const sha = "c".repeat(64);
	const send = (fields: [string, string][]) =>
		app.fetch(
			new Request("http://localhost/c/5/messages", {
				method: "POST",
				headers: { "hx-request": "true" },
				body: new URLSearchParams([["requestId", "files-message-1"], ...fields]),
			}),
		);
	assert.equal(
		(
			await send([
				["text", ""],
				["file", `${sha}/a.txt`],
				["file", `${sha}/b/c.txt`],
			])
		).status,
		204,
	);
	assert.deepEqual(sent, [
		{
			text: "",
			files: [
				{ sha, name: "a.txt" },
				{ sha, name: "b/c.txt" },
			],
			requestId: "files-message-1",
		},
	]);
	assert.equal(
		(
			await send([
				["text", "hi"],
				["file", "not-a-hash/a.txt"],
			])
		).status,
		400,
	);
	assert.equal((await send([["text", ""]])).status, 400, "nothing to send");
	assert.equal(sent.length, 1);
});

test("a listed image opens in the page under a sandbox, and any other file only downloads", async () => {
	const { agent, image, page } = fileAgent();
	const app = createApp(agent);

	const shown = await app.fetch(new Request(`http://localhost/c/5/files/${image.sha}/photo.png`));
	assert.equal(shown.status, 200);
	assert.equal(shown.headers.get("content-type"), "image/png");
	assert.match(shown.headers.get("content-disposition") ?? "", /^inline;/);
	assert.match(shown.headers.get("content-security-policy") ?? "", /sandbox/);
	assert.equal(shown.headers.get("x-content-type-options"), "nosniff");
	assert.deepEqual(new Uint8Array(await shown.arrayBuffer()), new Uint8Array([0x89, 0x50, 0x4e, 0x47]));

	const html = await app.fetch(new Request(`http://localhost/c/5/files/${page.sha}/anything.png`));
	assert.equal(html.headers.get("content-type"), "application/octet-stream");
	assert.equal(
		html.headers.get("content-disposition"),
		`attachment; filename="page _t_.html"; filename*=UTF-8''page%20%C3%A9t%C3%A9.html`,
	);
	assert.match(html.headers.get("content-security-policy") ?? "", /sandbox/);

	for (const path of [`/c/5/files/${"d".repeat(64)}/x`, `/c/6/files/${image.sha}/photo.png`, "/c/5/files/abc/x"]) {
		assert.equal((await app.fetch(new Request(`http://localhost${path}`))).status, 404, path);
	}
});

test("a HEAD request for a file answers its headers without opening it", async () => {
	const { agent, image } = fileAgent();
	const opened: string[] = [];
	Object.assign(agent, {
		filePath: (sha: string) => {
			opened.push(sha);
			return "/nonexistent";
		},
	});
	const app = createApp(agent);
	const head = await app.fetch(new Request(`http://localhost/c/5/files/${image.sha}/photo.png`, { method: "HEAD" }));
	assert.equal(head.status, 200);
	assert.equal(head.headers.get("content-length"), "4");
	assert.equal(head.body, null);
	assert.deepEqual(opened, []);
});

test("a stored name with a lone surrogate still downloads, its half character replaced", async () => {
	const { agent, image } = fileAgent();
	Object.assign(agent, { file: async () => ({ ...image, name: "photo\ud83d.png" }) });
	const response = await createApp(agent).fetch(new Request(`http://localhost/c/5/files/${image.sha}/photo.png`));
	assert.equal(response.status, 200);
	assert.match(response.headers.get("content-disposition") ?? "", /filename\*=UTF-8''photo%EF%BF%BD\.png$/);
});

test("a listed text file is rendered for the viewer, from at most PREVIEW_BYTES of it; other files have no preview", async () => {
	const { agent, image, page, notes, dir } = fileAgent();
	const app = createApp(agent);
	const shown = await app.fetch(
		new Request(`http://localhost/c/5/previews/${notes.sha}`, { headers: { cookie: "lang=fr" } }),
	);
	assert.equal(shown.status, 200);
	const body = await shown.text();
	assert.match(body, /<h1>Courses<\/h1>/);
	assert.ok(!body.includes("<b>lait</b>"), "the file's HTML is shown as text, never rendered");
	assert.ok(!body.includes("file-preview-cut"));

	// A file larger than the preview reads is cut, and says so; a character split by the cut is dropped.
	const big = { ...notes, sha: "9".repeat(64), size: PREVIEW_BYTES + 10 };
	writeFileSync(join(dir, big.sha), `${"é".repeat(PREVIEW_BYTES / 2 + 5)}`);
	const mine = agent.as("me@localhost");
	const file = mine.file;
	mine.file = async (id, sha) => (sha === big.sha ? (big as StoredFile) : file(id, sha));
	const cut = await (
		await app.fetch(new Request(`http://localhost/c/5/previews/${big.sha}`, { headers: { cookie: "lang=fr" } }))
	).text();
	assert.match(cut, /Seul le début du fichier est affiché/);
	assert.ok(!cut.includes("\uFFFD"));

	for (const path of [
		`/c/5/previews/${image.sha}`,
		`/c/5/previews/${page.sha}`,
		`/c/6/previews/${notes.sha}`,
		"/c/5/previews/abc",
	]) {
		assert.equal((await app.fetch(new Request(`http://localhost${path}`))).status, 404, path);
	}
});

test("the manifest is in the language the cookie picks, and says it varies with it", async () => {
	const { agent } = fakeAgent();
	const response = await createApp(agent).fetch(
		new Request("http://localhost/manifest.webmanifest", { headers: { cookie: "lang=fr" } }),
	);
	assert.equal(response.headers.get("content-type"), "application/manifest+json");
	assert.equal(response.headers.get("vary"), "Cookie, Accept-Language, Accept-Encoding");
	const manifest = await response.json();
	assert.equal(manifest.lang, "fr");
	assert.equal(manifest.icons[1].src, `/icon-192.png?v=${assetVersion()}`);
});

test("the offline page answers under the app's CSP and names the preferences it was rendered with", async () => {
	const { agent } = fakeAgent();
	const response = await createApp(agent).fetch(
		new Request("http://localhost/offline", { headers: { cookie: "lang=fr; theme=dark" } }),
	);
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("app-preferences"), "fr dark");
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.match(response.headers.get("content-security-policy") ?? "", /script-src 'self'/);
	assert.match(await response.text(), /^<!doctype html><html lang="fr" data-theme="dark"/);
});

test("the service worker and the offline page's script are served as scripts", async () => {
	const { agent } = fakeAgent();
	const app = createApp(agent);
	for (const path of ["/sw.js", "/offline.js"]) {
		const response = await app.fetch(new Request(`http://localhost${path}?v=${assetVersion()}`));
		assert.equal(response.status, 200, path);
		assert.match(response.headers.get("content-type") ?? "", /javascript/, path);
	}
});

test("an answer's fields are checked before it reaches the agent, and a question no longer open is a conflict", async () => {
	const answers: unknown[] = [];
	let outcome = "sent";
	const agent = fake({
		get: async (id: number) => ({ id }),
		answer: async (_conversation: unknown, call: string, reply: unknown) => {
			answers.push({ call, reply });
			return outcome;
		},
	});
	const app = createApp(agent);
	const answer = (fields: [string, string][]) =>
		app.fetch(
			new Request("http://localhost/c/5/answers", {
				method: "POST",
				headers: { "hx-request": "true" },
				body: new URLSearchParams(fields),
			}),
		);

	const sent = await answer([
		["call", "toolu_01|fc_2"],
		["q0", "1"],
		["q1", "0"],
		["q1", "2"],
		["t1", " mornings "],
	]);
	assert.equal(sent.status, 204);
	assert.deepEqual(answers, [
		{ call: "toolu_01|fc_2", reply: { picked: [[1], [0, 2], [], []], texts: ["", " mornings ", "", ""] } },
	]);

	// A position that is not a digit, a call ID with a space, or none at all never reach the agent.
	assert.equal(
		(
			await answer([
				["call", "c1"],
				["q0", "-1"],
			])
		).status,
		400,
	);
	assert.equal(
		(
			await answer([
				["call", "c 1"],
				["q0", "1"],
			])
		).status,
		400,
	);
	assert.equal((await answer([["q0", "1"]])).status, 400);
	assert.equal(answers.length, 1);

	outcome = "closed";
	assert.equal(
		(
			await answer([
				["call", "c1"],
				["q0", "1"],
			])
		).status,
		409,
	);
	outcome = "empty";
	assert.equal((await answer([["call", "c1"]])).status, 400);
});

test("the Documents page lists every library with a sandbox, and a description edited there comes back to it", async () => {
	const notes = initialNotes();
	const you = notes.notes[0];
	assert.ok(you !== undefined);
	notes.notes.push({ ...you, id: 9, special: undefined, title: "Kitchen", project: true });
	const lease = { sha: "a".repeat(64), name: "lease.pdf", size: 20, type: "application/pdf" };
	const library = addToLibrary(emptyLibrary(), lease, { by: "page", at: 1 }, "separate", "en").data;
	const described: unknown[] = [];
	const agent = fake({
		computer: true,
		list: async () => [],
		notes: { read: async () => notes },
		library: {
			read: async () => library,
			describe: async (...args: unknown[]) => {
				described.push(args);
			},
		},
	});
	const app = createApp(agent);
	const from = (path: string, url: string, init: RequestInit = {}) =>
		app.fetch(
			new Request(`http://localhost${path}`, {
				...init,
				headers: { "hx-request": "true", "hx-current-url": `http://localhost${url}`, "hx-target": "notes-main" },
			}),
		);
	const page = await (await app.fetch(new Request("http://localhost/library"))).text();
	assert.match(page, /<div id="notes-main"[^>]*data-refresh="\/library\/main" data-live="notes"/);
	assert.match(page, /<input id="page-search" type="search" placeholder="Search documents"/);
	assert.match(page, /id="library-title-2"/);
	assert.match(page, /<a href="\/projects\/9">Kitchen<\/a>/);
	assert.match(page, /href="\/library" aria-current="page"/);
	// The form opened here cancels to this page's content, and one opened on the project's page to that page's.
	const form = await (await from("/notes/9/files/1/edit", "/library")).text();
	assert.match(form, /hx-get="\/library\/main"/);
	assert.match(await (await from("/notes/9/files/1/edit", "/projects/9")).text(), /hx-get="\/projects\/9\/main"/);
	const saved = await from("/notes/9/files/1/description", "/library", {
		method: "POST",
		body: new URLSearchParams({ description: "The lease" }),
	});
	assert.equal(described.length, 1);
	assert.match(await saved.text(), /^<div class="notes">.*id="library-title-9"/s, "the Documents page's content");
});

/** An agent that records what the notification routes ask of it; `test` answers `sent`. */
function pushAgent(sent: string | undefined) {
	const calls: unknown[][] = [];
	const agent = fake({
		push: {
			key: "BPushKey",
			add: async (fields: unknown, language: unknown, origin: unknown) => {
				calls.push(["add", fields, language, origin]);
				return (fields as { endpoint: string }).endpoint.startsWith("https://fcm.googleapis.com/");
			},
			remove: async (endpoint: unknown) => calls.push(["remove", endpoint]),
			test: async (endpoint: unknown) => {
				calls.push(["test", endpoint]);
				return sent;
			},
		},
		reading: (id: unknown, page: unknown, shown: unknown) => calls.push(["reading", id, page, shown]),
		get: async (id: number) => (id === 7 ? { id } : undefined),
	});
	return { agent, calls };
}

const pushPost = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
	new Request(`http://localhost${path}`, {
		method: "POST",
		headers: { "hx-request": "true", origin: "https://mamilou.example", cookie: "lang=fr", ...headers },
		body: new URLSearchParams(fields),
	});

test("a device's subscription reaches the agent with the page's origin and language, and a bad one is refused", async () => {
	const { agent, calls } = pushAgent("sent");
	const app = createApp(agent);
	const fields = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", p256dh: "key", auth: "secret" };
	assert.equal((await app.fetch(pushPost("/push/devices", fields))).status, 204);
	assert.deepEqual(calls.at(-1), ["add", fields, "fr", "https://mamilou.example"]);
	const elsewhere = { ...fields, endpoint: "https://example.com/collect" };
	assert.equal((await app.fetch(pushPost("/push/devices", elsewhere))).status, 400);
	// Without the page's origin there is nowhere for a notification to open: it never reaches the agent.
	const before = calls.length;
	const noOrigin = new Request("http://localhost/push/devices", {
		method: "POST",
		headers: { "hx-request": "true" },
		body: new URLSearchParams(fields),
	});
	assert.equal((await app.fetch(noOrigin)).status, 400);
	assert.equal((await app.fetch(pushPost("/push/devices", fields, { origin: "null" }))).status, 400);
	assert.equal(calls.length, before);
});

test("turning a device off and testing it answer by what became of it", async () => {
	const endpoint = { endpoint: "https://fcm.googleapis.com/fcm/send/abc" };
	const { agent, calls } = pushAgent("sent");
	const app = createApp(agent);
	assert.equal((await app.fetch(pushPost("/push/devices/remove", endpoint))).status, 204);
	assert.deepEqual(calls.at(-1), ["remove", endpoint.endpoint]);
	assert.equal((await app.fetch(pushPost("/push/test", endpoint))).status, 204);
	const failed = await createApp(pushAgent("failed").agent).fetch(pushPost("/push/test", endpoint));
	assert.equal(failed.status, 424, "the push service's failure, never a gateway's status, which says the app is down");
	assert.equal((await createApp(pushAgent("gone").agent).fetch(pushPost("/push/test", endpoint))).status, 404);
	assert.equal((await createApp(pushAgent(undefined).agent).fetch(pushPost("/push/test", endpoint))).status, 404);
});

test("a conversation's page says whether it shows it, only for one its reader reads", async () => {
	const { agent, calls } = pushAgent("sent");
	const app = createApp(agent);
	const page = "0b5c6e8e-0b39-4a8b-9b8e-0e6f6d7f8a9b";
	assert.equal((await app.fetch(pushPost("/c/7/reading", { page, shown: "true" }))).status, 204);
	assert.deepEqual(calls.at(-1), ["reading", 7, page, true]);
	assert.equal((await app.fetch(pushPost("/c/7/reading", { page, shown: "false" }))).status, 204);
	assert.deepEqual(calls.at(-1), ["reading", 7, page, false]);
	assert.equal((await app.fetch(pushPost("/c/8/reading", { page, shown: "true" }))).status, 404);
	assert.equal((await app.fetch(pushPost("/c/7/reading", { page: "x", shown: "true" }))).status, 400);
	assert.equal(calls.length, 2);
});

test("a page that stays is sent the next one as a browser that loads it is, but for the sidebar it has and the caret", async () => {
	const app = createApp(
		fake({
			list: async () => [{ id: 1, title: "Groceries", ...MINE, pinned: false, archived: false }],
			toolLabels: {},
			notes: { read: async () => initialNotes() },
		}),
	);
	const get = async (headers: Record<string, string>) =>
		(await app.fetch(new Request("http://localhost/", { headers }))).text();
	const loaded = await get({});
	assert.match(loaded, /<div id="threads"[^>]*>.*Groceries/s);
	assert.equal(
		await get({ "App-Shell": "kept" }),
		loaded.replace(/<aside id="sidebar".*?<\/aside>/s, "").replace(' autofocus=""', ""),
	);
});

test("a missing page a person opens shows the app's error page, and a request of a page's gets a sentence to show", async () => {
	const app = createApp(fakeAgent().agent);
	const page = await app.fetch(
		new Request("http://localhost/nowhere", { headers: { Accept: "text/html", Cookie: "lang=fr" } }),
	);
	assert.equal(page.status, 404);
	const body = await page.text();
	assert.match(body, /^<!doctype html>/);
	assert.ok(body.includes("Cette page n’existe pas"));
	assert.ok(body.includes('href="/"'));
	const htmx = await app.fetch(
		new Request("http://localhost/nowhere", { headers: { Accept: "text/html", "HX-Request": "true" } }),
	);
	assert.equal(htmx.status, 404);
	assert.deepEqual(
		[htmx.headers.get("app-reason"), await htmx.text()],
		["1", "This is no longer there. Reload the page."],
	);
	const other = await app.fetch(new Request("http://localhost/nowhere", { headers: { Cookie: "lang=fr" } }));
	assert.equal(other.status, 404);
	assert.equal(await other.text(), "Ce n’est plus là. Recharge la page.");
});
