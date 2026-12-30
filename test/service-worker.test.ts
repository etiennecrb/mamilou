// The service worker (public/sw.js), run on stand-ins for what a browser gives one: what a push shows, the page a tap on
// it opens, or goes to, and the page that shows in place of one the app does not answer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
import { PUBLIC_DIR } from "../src/server/assets.ts";

const ORIGIN = "https://chat.example.org";

type Shown = { title: string; body: string; data: { navigate?: string } };

/** What the worker asks a page through: a stand-in, since node's own would keep the tests from ending. */
class Channel {
	port1: { onmessage?: (event: { data: unknown }) => void } = {};
	port2 = { postMessage: (data: unknown) => this.port1.onmessage?.({ data }) };
}

/** A window of the app, loaded at `path`: what its page was asked, which it `answers`, and where it was sent instead. */
function openWindow(path: string, answers: boolean) {
	const asked: unknown[] = [];
	const sent: string[] = [];
	const client = {
		url: `${ORIGIN}${path}`,
		focus: async () => client,
		postMessage: (message: unknown, [port]: Channel["port2"][]) => {
			asked.push(structuredClone(message));
			if (answers) {
				port?.postMessage(true);
			}
		},
		navigate: async (url: string) => sent.push(url),
	};
	return { client, asked, sent };
}

/** What the network answers a page: a response, or none at all. */
type Network = () => Promise<Response>;

/** The offline page, as the worker cached it. */
const OFFLINE = new Response("the offline page");

/**
 * The worker with `windows` open, on `network`, the offline page `cached` or not yet: what it showed, what it opened, and
 * `send`, which gives it an event.
 */
function worker(windows: object[] = [], { network, cached = true }: { network?: Network; cached?: boolean } = {}) {
	const handlers = new Map<string, (event: object) => void>();
	const shown: Shown[] = [];
	const opened: string[] = [];
	const location = new URL("/sw.js?v=1", ORIGIN);
	const self = {
		location,
		addEventListener: (type: string, handler: (event: object) => void) => handlers.set(type, handler),
		registration: {
			showNotification: async (title: string, options: Omit<Shown, "title">) => shown.push({ title, ...options }),
		},
		clients: { matchAll: async () => windows, openWindow: async (url: string) => opened.push(url) },
	};
	const soon = (run: (value: unknown) => void, _ms: number, value: unknown) => setTimeout(run, 0, value);
	runInContext(
		readFileSync(join(PUBLIC_DIR, "sw.js"), "utf8"),
		createContext({
			self,
			location,
			URL,
			MessageChannel: Channel,
			setTimeout: soon,
			Response,
			fetch: network,
			caches: {
				match: async (page: string, { cacheName }: { cacheName: string }) =>
					cached && page === "/offline" && cacheName === "offline-1" ? OFFLINE : undefined,
			},
		}),
	);
	const send = async (type: string, event: object) => {
		const until: Promise<unknown>[] = [];
		handlers.get(type)?.({ ...event, waitUntil: (work: Promise<unknown>) => until.push(work) });
		await Promise.all(until);
	};
	/** A push of `message`, as its text. */
	const push = (message: string) => send("push", { data: { json: () => JSON.parse(message) } });
	const tap = (notification: { data: { navigate?: string } }) =>
		send("notificationclick", { notification: { ...notification, close: () => {} } });
	/** What a reader who goes to a page gets, the answer the browser asked for ahead (`preloaded`) or the network's. */
	const load = async (preloaded?: Promise<Response | undefined>) => {
		let answer: Promise<Response> | undefined;
		handlers.get("fetch")?.({
			request: { mode: "navigate", method: "GET", url: `${ORIGIN}/c/12` },
			preloadResponse: preloaded ?? Promise.resolve(undefined),
			respondWith: (response: Promise<Response>) => {
				answer = response;
			},
		});
		assert.ok(answer, "the worker answers a page");
		return answer;
	};
	return { shown, opened, push, tap, load };
}

test("a push shows its notification, and a tap on it opens its conversation, never a page of another site", async () => {
	for (const [navigate, page] of [
		[`${ORIGIN}/c/12`, `${ORIGIN}/c/12`],
		["/c/12", `${ORIGIN}/c/12`],
		["https://elsewhere.example/c/12", `${ORIGIN}/`],
		["//elsewhere.example/c/12", `${ORIGIN}/`],
	]) {
		const { shown, opened, push, tap } = worker();
		await push(
			JSON.stringify({ web_push: 8030, notification: { title: "Mamilou", body: "Dinner is planned", navigate } }),
		);
		const [notification] = shown;
		assert.ok(notification);
		assert.equal(notification.title, "Mamilou");
		assert.equal(notification.body, "Dinner is planned");
		await tap(notification);
		assert.deepEqual(opened, [page]);
	}
});

test("a tap with the app open has its page go to the conversation, wherever it was loaded, or sends it there", async () => {
	for (const loadedAt of ["/", "/c/12"]) {
		const { client, asked, sent } = openWindow(loadedAt, true);
		const { opened, tap } = worker([client]);
		await tap({ data: { navigate: "/c/12" } });
		assert.deepEqual(asked, [{ type: "go", url: `${ORIGIN}/c/12` }]);
		assert.deepEqual([...sent, ...opened], [], "the page goes there by itself");
	}
	const { client, sent } = openWindow("/", false);
	const { opened, tap } = worker([client]);
	await tap({ data: { navigate: "/c/12" } });
	assert.deepEqual(sent, [`${ORIGIN}/c/12`], "a page of an older build, which says nothing, is loaded there");
	assert.deepEqual(opened, []);
});

test("a push that does not read as a notification still shows, under the app's address, and a tap opens the app", async () => {
	const { shown, opened, push, tap } = worker();
	await push("not JSON");
	const [notification] = shown;
	assert.ok(notification);
	assert.equal(notification.title, "chat.example.org");
	await tap(notification);
	assert.deepEqual(opened, [`${ORIGIN}/`]);
});

/** The statuses `file` takes for a proxy's answer in the app's place. */
function gatewaysIn(file: string): number[] {
	const list = /const UNANSWERED = new Set\(\[([\d, ]+)\]\);/.exec(readFileSync(join(PUBLIC_DIR, file), "utf8"))?.[1];
	assert.ok(list, `${file} has its list`);
	return list.split(",").map(Number);
}

test("a page the app does not answer, or a proxy does in its place, is the offline page", async () => {
	const down = async () => Promise.reject(new TypeError("Failed to fetch"));
	const gone = async () => Response.error();
	const proxies = gatewaysIn("sw.js").map(
		(status) => async () => new Response("<html>a proxy's page</html>", { status }),
	);
	assert.equal(proxies.length, 11);
	for (const network of [down, gone, ...proxies]) {
		assert.equal(await worker([], { network }).load(), OFFLINE, "from the network");
		assert.equal(await worker([], { network: down }).load(network()), OFFLINE, "asked for ahead");
	}
	// Not cached yet, there is nothing better to show than what came.
	const early = await worker([], { network: proxies[0], cached: false }).load();
	assert.equal(early.status, 502);
	assert.equal(
		(await worker([], { network: down, cached: false }).load()).type,
		"error",
		"the browser's own error page",
	);
});

test("a page the app answers goes through as it came: an error of its own, a refusal, or a sign-in it asks for", async () => {
	for (const status of [200, 303, 401, 403, 404, 429, 500]) {
		const answer = new Response(status === 303 ? null : "a page", { status });
		assert.equal(await worker([], { network: async () => answer }).load(), answer, `${status}`);
		const ahead = worker([], { network: () => assert.fail("asked for twice") });
		assert.equal(await ahead.load(Promise.resolve(answer)), answer, `${status}, asked for ahead`);
	}
});

test("the page, its service worker and the offline page take the same statuses for a proxy's", () => {
	const proxies = gatewaysIn("sw.js");
	assert.deepEqual(gatewaysIn("offline.js"), proxies);
	assert.deepEqual(
		gatewaysIn("app/connection.js"),
		[0, ...proxies],
		"a request of the page's has no answer at all too",
	);
});

test("the offline page loads its reader's page again once the app answers, not while a proxy does in its place", async () => {
	const proxy = async () => new Response("a proxy's page", { status: 502 });
	const down = async () => Promise.reject(new TypeError("Failed to fetch"));
	const back = async () => new Response("ok");
	const signIn = async () => new Response(null, { status: 302 });
	let network: Network = down;
	let loads = 0;
	const document = Object.assign(new EventTarget(), { visibilityState: "visible", querySelector: () => null });
	runInContext(
		readFileSync(join(PUBLIC_DIR, "offline.js"), "utf8"),
		createContext({
			document,
			addEventListener: () => {},
			setInterval: () => {},
			fetch: (path: string) => (path === "/healthz" ? network() : assert.fail(`asked for ${path}`)),
			location: { reload: () => loads++ },
		}),
	);
	for (const [answers, loaded] of [
		[down, 0],
		[proxy, 0],
		[back, 1],
		[signIn, 2],
	] as const) {
		network = answers;
		document.dispatchEvent(new Event("visibilitychange"));
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(loads, loaded);
	}
});
