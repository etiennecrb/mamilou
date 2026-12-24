// The service worker (public/sw.js), run on stand-ins for what a browser gives one: what a push shows, and the page a
// tap on it opens, or goes to.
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

/** The worker with `windows` open: what it showed, what it opened, and `send`, which gives it an event. */
function worker(windows: object[] = []) {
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
		createContext({ self, location, URL, MessageChannel: Channel, setTimeout: soon }),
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
	return { shown, opened, push, tap };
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
