// The service's panels (`PANELS`): a call that shows one keeps its page and its few fields, the chip draws it as it
// was with its own page, kept apart from the screens', and the panel calls only its one tool, naming again what its
// request named. A screen's message for the person goes to the conversation as the app's.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-panels-"));
process.env.MODEL = "faux/faux-1";
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { DEV_APPS_ENDPOINT } = await import("../src/agent/dev-apps.ts");
const { SCREEN_MESSAGE } = await import("../src/agent/apps-model.ts");

const OWNER = "me@localhost";
const { familyApps } = await import("../src/agent/apps.ts");
const { APP_PAGE_TYPE, keptScreenOf } = await import("../src/agent/mcp.ts");
const { isPanelTool } = await import("../src/agent/apps-service.ts");

const PANEL = "ui://cliquet/upload-1234.html";
const RENDERER = "ui://cliquet/screen-1234.html";
const ASKED = {
	app: "family/compta",
	path: "data/book.beancount",
	link: "https://cliquet.example/apps/family/compta/upload?path=data/book.beancount",
	limit: 50_000_000,
	files: [],
};

/** The family's apps over a stand-in endpoint, which records what it was asked. */
async function panelApps() {
	const { Harness, createRegistry } = await import("@earendil-works/pi-durable");
	const { MemoryStorage } = await import("@earendil-works/pi-durable/storage/memory");
	const { buildModels } = await import("../src/agent/models.ts");
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	const calls: { name: string; args: Record<string, unknown> }[] = [];
	const read: string[] = [];
	const stored = new Map<string, string>();
	const endpoint = {
		entry: { id: "cliquet" },
		direct: {
			call: async (name: string, args: Record<string, unknown>) => {
				calls.push({ name, args });
				return { content: [{ type: "text" as const, text: "taken" }], structuredContent: { done: true, files: [] } };
			},
			read: async (uri: string) => {
				read.push(uri);
				return { contents: [{ uri, mimeType: APP_PAGE_TYPE, text: `<p>${uri}</p>` }] };
			},
			list: async () => [
				{ name: "show_app", inputSchema: { type: "object" as const }, _meta: { ui: { resourceUri: RENDERER } } },
			],
		},
	};
	const apps = familyApps({
		harness,
		context,
		service: () => ({ endpoint }),
		askerOf: async () => "Me",
		now: () => 0,
		store: {
			put: async (chunks: Uint8Array[]) => {
				const text = new TextDecoder().decode(chunks[0]);
				const sha = [...text]
					.reduce((sum, char) => sum + char.charCodeAt(0), 0)
					.toString(16)
					.padStart(64, "0");
				stored.set(sha, text);
				return { sha, size: text.length };
			},
			size: async (sha: string) => (stored.has(sha) ? 1 : undefined),
		},
	});
	return { apps, calls, read, harness };
}

test("only the service's panels are kept with their call, and a kept panel reads back whole", () => {
	assert.ok(isPanelTool("ask_for_data_file"));
	assert.ok(isPanelTool("ask_for_app_file"));
	assert.ok(!isPanelTool("show_app"), "a view is laid out again, never kept");
	assert.ok(!isPanelTool("upload_file"), "nor is the panel's own call a panel");
	assert.deepEqual(keptScreenOf({ screen: true, panel: { page: PANEL, result: ASKED } }), {
		page: PANEL,
		result: ASKED,
	});
	assert.equal(keptScreenOf({ screen: true }), undefined, "a call from before panels were kept has none");
	assert.equal(keptScreenOf({ panel: { page: "https://elsewhere/x.html", result: ASKED } }), undefined);
	assert.equal(keptScreenOf({ panel: { page: PANEL, result: [1] } }), undefined);
});

test("a panel is drawn as its call kept it, with its own page, which never stands for the screens' renderer", async () => {
	const { apps, calls, read } = await panelApps();
	const call = {
		app: "family/compta",
		panel: {
			tool: "ask_for_data_file",
			input: { app: "compta", path: ASKED.path },
			kept: { page: PANEL, result: ASKED },
		},
	};
	const drawn = await apps.screen(call);
	assert.ok("renderer" in drawn, JSON.stringify(drawn));
	assert.equal(drawn.layout, undefined, "a panel never lays itself out again");
	assert.deepEqual(drawn.result.structuredContent, ASKED, "with the result its call was handed");
	assert.deepEqual(drawn.input, call.panel.input);
	assert.deepEqual(read, [PANEL]);
	assert.deepEqual(calls, [], "and no call of the service: show_app would draw something else");
	assert.ok(await apps.isRenderer(drawn.renderer), "its page is served and swept as a screens' page is");

	// A view drawn after it reads the renderer the endpoint names, not the panel's page.
	const view = await apps.screen({ app: "family/compta" });
	assert.ok("renderer" in view);
	assert.notEqual(view.renderer, drawn.renderer);
	assert.deepEqual(read, [PANEL, RENDERER]);
	// And the panel's page is read once.
	await apps.screen(call);
	assert.deepEqual(read, [PANEL, RENDERER]);
});

test("a panel shown before panels were kept says so, with the link its call gave when there is one", async () => {
	const { apps } = await panelApps();
	assert.deepEqual(
		await apps.screen({ app: "family/compta", panel: { tool: "ask_for_data_file", input: { app: "compta" } } }),
		{ fallback: "gone" },
	);
	const kept = { page: PANEL, result: { ...ASKED, link: "javascript:alert(1)" } };
	const unreadable = await apps.screen({
		app: "family/compta",
		panel: { tool: "ask_for_data_file", input: {}, kept },
	});
	assert.ok(!("link" in unreadable && unreadable.link), "only a web address is offered as a link");
});

test("a panel calls only its one tool, naming again the draft or the reference its request named", async () => {
	const { apps, calls } = await panelApps();
	const upload = {
		app: "family/compta",
		panel: { tool: "ask_for_data_file", input: {}, kept: { page: PANEL, result: ASKED } },
	};
	const part = { app: ASKED.app, path: ASKED.path, size: 10, offset: 0, data: "aGVsbG8=" };
	const answer = await apps.click(upload, "upload_file", part);
	assert.deepEqual(answer.structuredContent, { done: true, files: [] });
	assert.deepEqual(calls.at(-1), { name: "upload_file", args: part });

	const refusedOf = async (name: string, args: unknown) => {
		const before = calls.length;
		await assert.rejects(apps.click(upload, name, args), /panel/);
		assert.equal(calls.length, before, `${name} reached the service`);
	};
	await refusedOf("upload_file", { ...part, path: "data/other.csv" });
	await refusedOf("upload_file", { ...part, app: "marie/recipes" });
	await refusedOf("issue_token", { name: "x" });
	await refusedOf("preview_call", { preview: "p", tool: "t" });
	await refusedOf("screen_call", { app: ASKED.app, kind: "action", name: "x" });
	await refusedOf("upload_app_file", { reference: "r", name: "f", size: 1, offset: 0, data: "" });

	const file = {
		app: "family/compta",
		panel: {
			tool: "ask_for_app_file",
			input: { app: "compta", action: "import" },
			kept: { page: PANEL, result: { app: "compta", reference: "ref-1", link: ASKED.link } },
		},
	};
	await apps.click(file, "upload_app_file", { reference: "ref-1", name: "bank.csv", size: 1, offset: 0, data: "" });
	assert.equal(calls.at(-1)?.name, "upload_app_file");
	await assert.rejects(
		apps.click(file, "upload_app_file", { reference: "ref-2", name: "bank.csv", size: 1, offset: 0, data: "" }),
		/reference/,
	);
	await assert.rejects(apps.click(file, "upload_file", part), /upload_app_file/);
	// A panel kept from before panels were kept calls nothing.
	await assert.rejects(
		apps.click({ app: "family/compta", panel: { tool: "ask_for_data_file", input: {} } }, "upload_file", part),
	);
});

test("a screen given `message` says so when it starts, and its messages go there in text, the person's role only", async () => {
	type Sent = { id?: unknown; result?: unknown; error?: { code: number } };
	const { screenHost } = (await import(new URL("../public/app/mcp-apps.js", import.meta.url).href)) as {
		screenHost(options: Record<string, unknown>): { receive(message: unknown): void };
	};
	const hostOf = (message?: (text: string) => Promise<void>) => {
		const sent: Sent[] = [];
		const host = screenHost({
			post: (posted: Sent) => sent.push(posted),
			context: () => ({}),
			input: {},
			result: {},
			call: async () => ({}),
			resize: () => {},
			open: () => {},
			host: { name: "Mamilou", version: "1" },
			...(message === undefined ? {} : { message }),
		});
		const answered = async (id: number) => {
			for (let tries = 0; tries < 100 && !sent.some((posted) => posted.id === id); tries++) {
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
			return sent.find((posted) => posted.id === id);
		};
		return { host, answered };
	};

	const told: string[] = [];
	const { host, answered } = hostOf(async (text) => {
		told.push(text);
	});
	host.receive({ jsonrpc: "2.0", id: 1, method: "ui/initialize", params: {} });
	assert.deepEqual((await answered(1))?.result, {
		protocolVersion: "2026-01-26",
		hostInfo: { name: "Mamilou", version: "1" },
		hostCapabilities: { serverTools: {}, message: { text: {} } },
		hostContext: {},
	});
	const text = "I uploaded data/book.beancount to the draft of compta: 1.9 MB.";
	host.receive({
		jsonrpc: "2.0",
		id: 2,
		method: "ui/message",
		params: { role: "user", content: [{ type: "text", text }] },
	});
	assert.deepEqual((await answered(2))?.result, {});
	assert.deepEqual(told, [text]);
	host.receive({
		jsonrpc: "2.0",
		id: 3,
		method: "ui/message",
		params: { role: "assistant", content: [{ type: "text", text: "x" }] },
	});
	assert.equal((await answered(3))?.error?.code, -32000, "only as the person's message");
	host.receive({
		jsonrpc: "2.0",
		id: 4,
		method: "ui/message",
		params: { role: "user", content: [{ type: "image", data: "x" }] },
	});
	assert.equal((await answered(4))?.error?.code, -32000, "and in text");
	assert.deepEqual(told, [text]);

	// A message that could not go says so, so the panel asks the person instead.
	const failing = hostOf(async () => {
		throw new Error("Bad request");
	});
	failing.host.receive({
		jsonrpc: "2.0",
		id: 1,
		method: "ui/message",
		params: { role: "user", content: [{ type: "text", text }] },
	});
	assert.equal(((await failing.answered(1))?.result as { isError?: boolean } | undefined)?.isError, true);

	// Without `message`, the Apps page's screens: none is offered.
	const bare = hostOf();
	bare.host.receive({ jsonrpc: "2.0", id: 1, method: "ui/initialize", params: {} });
	assert.deepEqual(((await bare.answered(1))?.result as { hostCapabilities?: unknown } | undefined)?.hostCapabilities, {
		serverTools: {},
	});
	bare.host.receive({
		jsonrpc: "2.0",
		id: 2,
		method: "ui/message",
		params: { role: "user", content: [{ type: "text", text }] },
	});
	assert.equal((await bare.answered(2))?.error?.code, -32601);
});

test("a chip's screen sends a message for the person: it starts a turn as the app's, once, and nobody else's goes", async () => {
	const { createApp } = await import("../src/server/app.tsx");
	const agent = await openAgent();
	const app = createApp(agent);
	const stranger = createApp(agent, { identify: async () => "you@localhost" });
	const post = (via: typeof app, path: string, body: unknown, headers: Record<string, string> = {}) =>
		via.fetch(
			new Request(`http://localhost${path}`, {
				method: "POST",
				headers: { "hx-request": "true", "content-type": "application/json", ...headers },
				body: JSON.stringify(body),
			}),
		);
	try {
		const me = agent.as(OWNER);
		const catalog = me.catalog;
		assert.ok(catalog);
		const endpoint = await catalog.confirm(
			OWNER,
			await catalog.propose(OWNER, { label: "Screens", sentence: "s", address: DEV_APPS_ENDPOINT }),
			{ modes: {}, sentence: "yours" },
		);
		await catalog.mark(endpoint);
		await me.apps.list();
		const conversation = await me.start({ text: "show the shopping app", files: [] }, "panel-message", "en");
		await (await me.get(conversation))?.waitForIdle(context);
		const page = await (await app.fetch(new Request(`http://localhost/c/${conversation}`))).text();
		const target = /data-screen-message="([^"]+)"/.exec(page)?.[1] ?? "";
		assert.match(target, new RegExp(`^/c/${conversation}/screens/[^/]+/message$`), "the chip names where it goes");

		const text = "I uploaded data/book.beancount to the draft of compta: 1.9 MB.";
		assert.equal((await post(app, target, { text })).status, 204);
		await (await me.get(conversation))?.waitForIdle(context);
		assert.equal((await post(app, target, { text })).status, 204, "a retried message is the same message");
		await (await me.get(conversation))?.waitForIdle(context);
		const handle = await me.get(conversation);
		assert.ok(handle);
		const entries = (await handle.entries({ order: "ascending" }, 200, undefined, context)).items;
		const sent = entries.filter((entry) => entry.kind === SCREEN_MESSAGE);
		assert.equal(sent.length, 1, "it went once");
		assert.deepEqual(
			{ ...(sent[0]?.data as object) },
			{ call: decodeURIComponent(target.split("/")[4] ?? ""), app: "shopping", text, by: OWNER },
		);
		const input = JSON.stringify(sent[0]?.model ?? []);
		assert.match(input, /<app_message app=\\"shopping\\">/, "the model reads it as the app's");
		assert.match(input, /not the person's/);
		const index = entries.indexOf(sent[0] as (typeof entries)[number]);
		assert.ok(
			entries.slice(index + 1).some((entry) => entry.model?.some((message) => message.role === "assistant")),
			"and answers it",
		);
		const after = await (await app.fetch(new Request(`http://localhost/c/${conversation}`))).text();
		assert.match(after, /Sent by Shopping for Me</, "the transcript shows it as the app's");

		assert.equal((await post(app, target, { text: "" })).status, 400);
		assert.equal((await post(app, target, { text: "x".repeat(2_001) })).status, 400);
		assert.equal((await post(app, target, { words: text })).status, 400);
		assert.equal((await post(stranger, target, { text })).status, 404, "someone who does not read it sends nothing");
		assert.equal(
			(await post(app, `/c/${conversation}/screens/nope/message`, { text })).status,
			404,
			"nor a call that showed no screen",
		);
	} finally {
		await agent.close();
	}
});
