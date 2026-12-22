// The service's panels (`PANELS`): a call that shows one keeps its page and its few fields, the chip draws it as it
// was with its own page, kept apart from the screens', and the panel calls only its one tool, naming again what its
// request named. A screen's message for the person goes to the conversation as the app's.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-panels-"));
delete process.env.MODELS;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { DEV_PANEL_HTML, devCliquet, fauxApps } = await import("../src/agent/dev-apps.ts");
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
async function panelApps(listed: Record<string, string> = {}, gone: readonly string[] = []) {
	const { Harness, createRegistry } = await import("@earendil-works/pi-durable");
	const { MemoryStorage } = await import("@earendil-works/pi-durable/storage/memory");
	const { buildModels } = await import("../src/agent/models.ts");
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	const calls: { name: string; args: Record<string, unknown> }[] = [];
	/** Whom each call went as: the family's account (`undefined`), or a caller's key. */
	const callers: (string | undefined)[] = [];
	const read: string[] = [];
	const stored = new Map<string, string>();
	const endpoint = {
		tools: [],
		direct: {
			call: async (name: string, args: Record<string, unknown>, as?: string) => {
				calls.push({ name, args });
				callers.push(as);
				return { content: [{ type: "text" as const, text: "taken" }], structuredContent: { done: true, files: [] } };
			},
			read: async (uri: string) => {
				read.push(uri);
				if (gone.includes(uri)) {
					throw new Error(`there is no resource ${uri}`);
				}
				return { contents: [{ uri, mimeType: APP_PAGE_TYPE, text: `<p>${uri}</p>` }] };
			},
			list: async () => [
				{ name: "show_app", inputSchema: { type: "object" as const }, _meta: { ui: { resourceUri: RENDERER } } },
				...Object.entries(listed).map(([name, uri]) => ({
					name,
					inputSchema: { type: "object" as const },
					_meta: { ui: { resourceUri: uri } },
				})),
			],
		},
	};
	const apps = familyApps({
		harness,
		context,
		service: () => endpoint,
		conversations: {} as never,
		now: () => 0,
		follow: async () => {},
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
	return { apps, calls, callers, read, harness };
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
	const drawn = await apps.screen(call, OWNER);
	assert.ok("renderer" in drawn, JSON.stringify(drawn));
	assert.equal(drawn.layout, undefined, "a panel never lays itself out again");
	assert.deepEqual(drawn.result.structuredContent, ASKED, "with the result its call was handed");
	assert.deepEqual(drawn.input, call.panel.input);
	assert.deepEqual(read, [PANEL]);
	assert.deepEqual(calls, [], "and no call of the service: show_app would draw something else");
	assert.ok(await apps.isRenderer(drawn.renderer), "its page is served and swept as a screens' page is");

	// A view drawn after it reads the renderer the endpoint names, not the panel's page.
	const view = await apps.screen({ app: "family/compta" }, OWNER);
	assert.ok("renderer" in view);
	assert.notEqual(view.renderer, drawn.renderer);
	assert.deepEqual(read, [PANEL, RENDERER]);
	// And the panel's page is read once.
	await apps.screen(call, OWNER);
	assert.deepEqual(read, [PANEL, RENDERER]);
});

test("a panel is drawn with the page its tool names now: the service serves only its latest", async () => {
	const NEWER = "ui://cliquet/upload-5678.html";
	const { apps, read } = await panelApps({ ask_for_data_file: NEWER }, [PANEL]);
	const drawn = await apps.screen(
		{
			app: "family/compta",
			panel: { tool: "ask_for_data_file", input: {}, kept: { page: PANEL, result: ASKED } },
		},
		OWNER,
	);
	assert.ok("renderer" in drawn, JSON.stringify(drawn));
	assert.deepEqual(read, [NEWER], "never the one its call named, gone since");
	assert.deepEqual(drawn.result.structuredContent, ASKED, "with the result its call was handed");
});

test("a panel shown before panels were kept says so, with the link its call gave when there is one", async () => {
	const { apps } = await panelApps();
	assert.deepEqual(
		await apps.screen({ app: "family/compta", panel: { tool: "ask_for_data_file", input: { app: "compta" } } }, OWNER),
		{ fallback: "gone" },
	);
	const kept = { page: PANEL, result: { ...ASKED, link: "javascript:alert(1)" } };
	const unreadable = await apps.screen(
		{
			app: "family/compta",
			panel: { tool: "ask_for_data_file", input: {}, kept },
		},
		OWNER,
	);
	assert.ok(!("link" in unreadable && unreadable.link), "only a web address is offered as a link");
});

test("a panel calls only its one tool, naming again the draft or the reference its request named", async () => {
	const { apps, calls } = await panelApps();
	const upload = {
		app: "family/compta",
		panel: { tool: "ask_for_data_file", input: {}, kept: { page: PANEL, result: ASKED } },
	};
	const part = { app: ASKED.app, path: ASKED.path, size: 10, offset: 0, data: "aGVsbG8=" };
	const answer = await apps.click(upload, "upload_file", part, OWNER);
	assert.deepEqual(answer.structuredContent, { done: true, files: [] });
	assert.deepEqual(calls.at(-1), { name: "upload_file", args: part });

	const refusedOf = async (name: string, args: unknown) => {
		const before = calls.length;
		await assert.rejects(apps.click(upload, name, args, OWNER), /panel/);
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
	await apps.click(
		file,
		"upload_app_file",
		{ reference: "ref-1", name: "bank.csv", size: 1, offset: 0, data: "" },
		OWNER,
	);
	assert.equal(calls.at(-1)?.name, "upload_app_file");
	await assert.rejects(
		apps.click(file, "upload_app_file", { reference: "ref-2", name: "bank.csv", size: 1, offset: 0, data: "" }, OWNER),
		/reference/,
	);
	await assert.rejects(apps.click(file, "upload_file", part, OWNER), /upload_app_file/);
	// A panel kept from before panels were kept calls nothing.
	await assert.rejects(
		apps.click({ app: "family/compta", panel: { tool: "ask_for_data_file", input: {} } }, "upload_file", part, OWNER),
	);
});

test("a draft's upload panel in a private conversation sends as the family's account for one of the family's apps, as its call went, else as the viewer", async () => {
	const { AppsDoc } = await import("../src/agent/apps-model.ts");
	const { apps, calls, callers, harness } = await panelApps();
	await harness.commit(async (tx) => {
		const doc = await tx.doc(AppsDoc);
		doc.family = [{ app: "family/compta", owner: "family", description: "", roles: ["member"], own: true }];
	}, context);
	// As Cliquet answers: the call names the app as the model did, the answer, which the upload names again, alone.
	const upload = (app: string) => ({
		screen: {
			app,
			panel: {
				tool: "ask_for_data_file",
				input: { app, path: ASKED.path },
				kept: { page: PANEL, result: { ...ASKED, app: "compta" } },
			},
		},
		part: { app: "compta", path: ASKED.path, size: 10, offset: 0, data: "aGVsbG8=" },
	});
	const family = upload("family/compta");
	await apps.click(family.screen, "upload_file", family.part, OWNER);
	assert.deepEqual(calls.at(-1), { name: "upload_file", args: family.part });
	assert.equal(callers.at(-1), undefined, "the family's draft, as the family's account");

	const before = calls.length;
	for (const app of ["compta", "me/compta"]) {
		const { screen, part } = upload(app);
		await apps.click(screen, "upload_file", part, OWNER);
		assert.equal(callers.at(-1), `own ${OWNER}`, `${app}: their own draft, as them`);
	}
	// A call that named one of the family's apps went as the family's account, or drew no panel: the list kept, which
	// no longer has it, does not change whose draft the file goes to.
	const other = upload("family/other");
	await apps.click(other.screen, "upload_file", other.part, OWNER);
	assert.equal(callers.at(-1), undefined, "the family's draft, as the family's account");
	assert.equal(calls.length, before + 3, "and the family's list is not read again");
});

test("a draft's upload panel goes on as its call went, though its conversation is shared or made private meanwhile", async () => {
	const { apps, callers } = await panelApps();
	const part = { app: ASKED.app, path: ASKED.path, size: 10, offset: 0, data: "aGVsbG8=" };
	const sentAs = async (as: string, shared?: true) => {
		await apps.click(
			{
				app: "compta",
				panel: { tool: "ask_for_data_file", input: { app: "compta" }, kept: { page: PANEL, result: ASKED, as } },
				...(shared === undefined ? {} : { shared }),
			},
			"upload_file",
			part,
			OWNER,
		);
		return callers.at(-1);
	};
	assert.equal(
		await sentAs(`own ${OWNER}`, true),
		`family ${OWNER}`,
		"their own draft's, shared since: never the family's draft of that name, whatever the family's group may take",
	);
	assert.equal(await sentAs("family"), undefined, "the family's draft's, private since: still the family's account");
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

test("the model's request for a file leaves a chip whose panel uploads in parts through the app, then starts a turn as the app's", async () => {
	const { createApp } = await import("../src/server/app.tsx");
	const agent = await openAgent(undefined, undefined, undefined, devCliquet());
	const app = createApp(agent);
	const stranger = createApp(agent, { identify: async () => "you@localhost" });
	const post = (via: typeof app, path: string, body: string) =>
		via.fetch(
			new Request(`http://localhost${path}`, {
				method: "POST",
				headers: { "hx-request": "true", "content-type": "application/json" },
				body,
			}),
		);
	const json = (via: typeof app, path: string, body: unknown) => post(via, path, JSON.stringify(body));
	try {
		const me = agent.as(OWNER);
		await me.apps.list();
		const conversation = await me.start(
			{ text: "send a file to import_items in the shopping app", files: [] },
			"panel-upload",
			"en",
		);
		await (await me.get(conversation))?.waitForIdle(context);
		const page = await (await app.fetch(new Request(`http://localhost/c/${conversation}`))).text();
		const src = /data-screen-src="([^"]+)"/.exec(page)?.[1] ?? "";
		assert.match(src, new RegExp(`^/c/${conversation}/screens/`), "the request left a chip");
		assert.equal(/data-screen-message="([^"]+)"/.exec(page)?.[1], `${src}/message`, "which names where it says so");

		// Drawn as its call kept it, with the panel's own page.
		const opened = await app.fetch(new Request(`http://localhost${src}`));
		assert.equal(opened.status, 200, await opened.clone().text());
		const screen = (await opened.json()) as {
			renderer: string;
			layout?: unknown;
			result: { structuredContent: { reference: string; action: string; link: string } };
		};
		assert.equal(screen.layout, undefined);
		assert.equal(screen.result.structuredContent.action, "import_items");
		const reference = screen.result.structuredContent.reference;
		assert.match(reference, /^faux-file-/);
		assert.equal(await (await app.fetch(new Request(`http://localhost${screen.renderer}`))).text(), DEV_PANEL_HTML);
		assert.equal((await stranger.fetch(new Request(`http://localhost${src}`))).status, 404);

		// A part of a file, past the app's usual limit for a request, goes to the panel's one tool.
		const data = Buffer.alloc(1536 * 1024, 7).toString("base64");
		const part = { reference, name: "items.csv", size: 2 * 1536 * 1024, offset: 0, data };
		const first = await json(app, `${src}/call`, { name: "upload_app_file", arguments: part });
		assert.equal(first.status, 200, await first.clone().text());
		assert.deepEqual(((await first.json()) as { structuredContent: unknown }).structuredContent, {
			done: false,
			upload: "faux-upload",
			received: 1536 * 1024,
		});
		assert.deepEqual(fauxApps.calls.at(-1), { tool: "upload_app_file", args: part }, "as the panel sent it");
		const last = await json(app, `${src}/call`, {
			name: "upload_app_file",
			arguments: { ...part, offset: 1536 * 1024, upload: "faux-upload" },
		});
		assert.equal(((await last.json()) as { structuredContent: { done: boolean } }).structuredContent.done, true);

		const calls = fauxApps.calls.length;
		const other = await json(app, `${src}/call`, {
			name: "upload_app_file",
			arguments: { ...part, reference: "faux-file-0" },
		});
		assert.equal(other.status, 409, "nor to another request's reference");
		const relay = await json(app, `${src}/call`, {
			name: "screen_call",
			arguments: { app: "shopping", kind: "action", name: "add_item", arguments: { item: "x" } },
		});
		assert.equal(relay.status, 409, "nor any other tool");
		assert.equal(fauxApps.calls.length, calls, "neither reached the service");
		const huge = await post(app, `${src}/call`, "x".repeat(3 * 1024 * 1024 + 1));
		assert.equal(huge.status, 413, "and nothing past a part's size is read");
		const big = await json(app, `/c/${conversation}/messages`, { text: "x".repeat(300 * 1024) });
		assert.equal(big.status, 413, "while every other route keeps its limit");

		// Its message: a turn, as the app's, once for a retry, again for a new one.
		const target = `${src}/message`;
		const text = "I uploaded items.csv for import_items. Call import_items with file <faux>.";
		assert.equal((await json(app, target, { text, sent: "message-0001" })).status, 204);
		await (await me.get(conversation))?.waitForIdle(context);
		assert.equal((await json(app, target, { text, sent: "message-0001" })).status, 204, "a retry is the same");
		await (await me.get(conversation))?.waitForIdle(context);
		const handle = await me.get(conversation);
		assert.ok(handle);
		let entries = (await handle.entries({ order: "ascending" }, 200, undefined, context)).items;
		const sent = entries.filter((entry) => entry.kind === SCREEN_MESSAGE);
		assert.equal(sent.length, 1, "it went once");
		assert.deepEqual(
			{ ...(sent[0]?.data as object) },
			{ call: decodeURIComponent(src.split("/").at(-1) ?? ""), app: "shopping", text, by: OWNER },
		);
		const input = JSON.stringify(sent[0]?.model ?? []);
		assert.match(input, /<app_message app=\\"shopping\\">/, "the model reads it as the app's");
		assert.match(input, /file ‹faux>/, "its words can't close the tag");
		assert.match(input, /not the person's/);
		const index = entries.indexOf(sent[0] as (typeof entries)[number]);
		assert.ok(
			entries.slice(index + 1).some((entry) => entry.model?.some((message) => message.role === "assistant")),
			"and answers it",
		);
		const after = await (await app.fetch(new Request(`http://localhost/c/${conversation}`))).text();
		assert.match(after, /Sent by Shopping</, "the transcript shows it as the app's, never naming its reader");
		assert.equal((await json(app, target, { text, sent: "message-0002" })).status, 204, "the same words, sent again");
		await (await me.get(conversation))?.waitForIdle(context);
		entries = (await handle.entries({ order: "ascending" }, 200, undefined, context)).items;
		assert.equal(entries.filter((entry) => entry.kind === SCREEN_MESSAGE).length, 2, "go again");

		assert.equal((await json(app, target, { text: "", sent: "message-0003" })).status, 400);
		assert.equal((await json(app, target, { text: "x".repeat(2_001), sent: "message-0003" })).status, 400);
		assert.equal((await json(app, target, { text })).status, 400, "a message the page did not name");
		assert.equal((await post(app, target, "nope")).status, 400, "a body that is no JSON");
		assert.equal((await json(stranger, target, { text, sent: "message-0003" })).status, 404);

		// A view's chip sends none: only a panel says so, for now.
		const shown = await me.start({ text: "show the shopping app", files: [] }, "panel-view", "en");
		await (await me.get(shown))?.waitForIdle(context);
		const view = /data-screen-src="([^"]+)"/.exec(
			await (await app.fetch(new Request(`http://localhost/c/${shown}`))).text(),
		)?.[1];
		assert.equal((await json(app, `${view}/message`, { text, sent: "message-0004" })).status, 404);
	} finally {
		await agent.close();
	}
});
