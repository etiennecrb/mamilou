// The screens of the family's apps: the chip that opens one, whom it opens as, its page and what it may load, and how a
// screen already open is laid out again.
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { context, openAgent } from "../src/agent/agent.ts";
import { buildModels } from "../src/agent/build-models.ts";
import { DEV_APPS_ENDPOINT, DEV_RENDERER_HTML, devCliquet, fauxApps } from "../src/agent/dev-apps.ts";
import { isStep } from "../src/agent/messages.ts";
import { FAMILY_APPS } from "../src/extensions/cliquet-apps/apps-service.ts";
import { callStates, isScreen } from "../src/extensions/conversations/steps.ts";
import { createApp } from "../src/server/app.tsx";
import { storedMcpServer } from "../src/shared/mcp.ts";
import { APP_PAGE_TYPE } from "../src/shared/mcp-connection.ts";
import { loadsFromElsewhere, SCREEN_PAGE_POLICY } from "../src/shared/screens.ts";
import { Entries } from "../src/ui/chat.tsx";
import { appsOver, family, listedApp, loginOf, OWNER, openApps, screensOf, ZOE } from "./apps-fixture.ts";

test("a screens' page that names another host's scripts is refused, and a bundled one keeps its own words as text", async () => {
	const cdn =
		'<!doctype html><html><head><link rel="stylesheet" crossorigin href="https://cdn.jsdelivr.net/npm/x/renderer.css"></head><body><div id="root"></div><script type="module" crossorigin src="https://cdn.jsdelivr.net/npm/x/renderer.js"></script></body></html>';
	assert.equal(loadsFromElsewhere(cdn), true);
	assert.equal(loadsFromElsewhere(DEV_RENDERER_HTML), false);
	// A page that bundles its code keeps tags as strings in its scripts, which load nothing.
	const bundled =
		'<html><head><script type="module">const t = `<script src="{url}"><\\/script><link rel="stylesheet" href="{url}">`;</script><style>a::after{content:"<base href=x>"}</style></head><body></body></html>';
	assert.equal(loadsFromElsewhere(bundled), false);
	// As HTML reads it, a script ends at its first closing tag: what follows is markup again.
	assert.equal(loadsFromElsewhere('<script>const a = "</script><script src=https://x.example/y.js></script>";'), true);
	assert.equal(loadsFromElsewhere('<html><head><base href="https://elsewhere.example/"></head></html>'), true);
	assert.equal(loadsFromElsewhere('<meta http-equiv="refresh" content="0;url=https://x.example">'), true);
	assert.equal(loadsFromElsewhere("<!-- <script src=x></script> --><p>fine</p>"), false);
});

test("a screens' page is read as a browser reads it, whatever hides a script from a hasty eye, or looks like one", async () => {
	const script = "<script src=https://x.example/y.js></script>";
	// What a browser finds in each, checked in Chromium.
	for (const loads of [
		`<!-->${script}`,
		`<!--->${script}`,
		`<!-- a --!>${script}`,
		`<p title=it's>${script}`,
		`<p title=5">${script}`,
		`<p title="a>b">${script}`,
		`<title>a</titles></title >${script}`,
		`</p title="${script}">${script}`,
		"<script\n\tsrc = 'https://x.example/y.js'/>",
	]) {
		assert.equal(loadsFromElsewhere(loads), true, loads);
	}
	for (const text of [
		`<!-- ${script}`,
		`<!-- -- > ${script} -->`,
		`<p title="${script}">`,
		`<p title='${script}`,
		`<title>${script}</title>`,
		`<style>a::after{content:"</styles>${script}"}</style>`,
		`<?xml ${script}`.replace("</script>", ""),
		`</p title="${script}">`,
		"<base",
		"<link-list href=x rel=stylesheet>",
	]) {
		assert.equal(loadsFromElsewhere(text), false, text);
	}
});

test("a screen's call keeps that it showed one, never the screen, and the answer shows a chip that opens it", async () => {
	const tools = await fauxApps.connection().listTools();
	const server = storedMcpServer(
		{
			name: FAMILY_APPS,
			url: DEV_APPS_ENDPOINT,
			screens: true,
			connect: async () => fauxApps.connection(),
		},
		{ tools },
		"Cliquet.",
	);
	const show = server.extension.tools?.find((tool) => tool.name === family("show_app"));
	const result = await show?.execute({ app: "family/shopping" }, { conversationId: 3 } as never, context);
	assert.deepEqual(result?.details, { server: FAMILY_APPS, tool: "show_app", screen: true });
	assert.doesNotMatch(JSON.stringify(result), /bread/, "the screen's data stays out of the transcript");
	await server.close();

	const call = {
		type: "toolCall" as const,
		id: "call-1",
		name: family("show_app"),
		arguments: { app: "family/shopping", view: "by_aisle" },
	};
	const entries = [
		{
			kind: "pi.assistant",
			model: [{ role: "assistant", content: [call], stopReason: "toolUse", timestamp: 1 }],
		},
		{
			kind: "pi.tool-result",
			model: [
				{
					role: "toolResult",
					toolCallId: "call-1",
					toolName: call.name,
					content: [{ type: "text", text: "The person now sees the screen." }],
					details: result?.details,
					isError: false,
					timestamp: 2,
				},
			],
		},
	];
	const calls = callStates(entries as never);
	assert.equal(isScreen(call, calls), true);
	assert.equal(isStep(call, calls), false, "not a step: a chip in the answer");
	const labels = { [call.name]: { en: "Family apps · show app", fr: "Apps de la famille · show app" } };
	const html = String(
		await Entries({
			// biome-ignore lint/suspicious/noExplicitAny: a fixture stands in for the transcript's view.
			view: { conversation: { id: 5 }, entries, docs: {} } as any,
			language: "en",
			labels,
		})?.toString(),
	);
	assert.match(html, /class="screen-chip"/);
	assert.match(html, /data-screen-src="\/c\/5\/screens\/call-1"/);
	assert.match(html, /data-screen-call="\/c\/5\/screens\/call-1\/call"/);
	assert.doesNotMatch(html, /data-screen-message/, "only a panel sends messages");
	assert.match(html, />Shopping · by aisle</);
	assert.match(html, /href="\/apps\/family\/shopping"/, "without the panel, the app's page, on its own first screen");
});

test("an app's page is its screen alone, as the app opens it, drawn as the first of the viewer's roles in it", async () => {
	fauxApps.reset();
	const agent = await openApps();
	const app = createApp(agent);
	const get = async (path: string) => app.fetch(new Request(`http://localhost${path}`));
	try {
		// The person's own app, of which they hold every role.
		const login = await loginOf(agent, OWNER);
		fauxApps.add(`${login}/accounts`, {
			description: "The household's accounts.",
			roles: ["owner", "reader"],
			items: [{ item: "rent", done: false }],
		});
		await (await get("/apps")).text();

		const before = fauxApps.calls.length;
		const page = await (await get(`/apps/${login}/accounts`)).text();
		assert.ok(
			page.includes(`data-screen-src="/apps/${login}/accounts/screens"`),
			"no view or role named: the app's own",
		);
		assert.ok(page.includes(`data-screen-call="/apps/${login}/accounts/call"`));
		assert.match(
			page,
			/<header class="panel-header app-bar"><h1 class="panel-title">App<\/h1><a [^>]*href="\/apps" aria-label="Close the app">/,
			"on a phone, a bar that says App, never the app's name, and closes it back to the Apps page",
		);
		assert.doesNotMatch(page, /The household's accounts\./, "the screen names the app: the page says nothing of it");
		assert.deepEqual(
			fauxApps.calls.slice(before).map((call) => call.tool),
			[],
			"the page reads nothing of the app: its screen shows its views and roles",
		);

		const screen = await (await get(`/apps/${login}/accounts/screens`)).json();
		assert.ok(screen.renderer, `the screen is drawn: ${JSON.stringify(screen)}`);
		const shown = fauxApps.calls.at(-1);
		assert.equal(shown?.tool, "show_app");
		assert.equal(shown?.args.role, "owner", "as the first role, since the service refuses a call without one");
		assert.equal(shown?.args.view, undefined, "on the view the app opens on");
		const named = await (await get(`/apps/${login}/accounts/screens/list`)).json();
		assert.ok(named.renderer, "a view named, as a screen's layout reads it, is drawn too");
		assert.equal(fauxApps.calls.at(-1)?.args.view, "list");
	} finally {
		await agent.close();
	}
});

test("a screen opens as the roles its app has since the publish or the deletion that just went", async () => {
	let roles = ["member"];
	const { service, shown } = screensOf(() => [listedApp("family/plan", roles)]);
	const apps = appsOver({ service });
	const roleOpened = async () => {
		const drawn = await apps.screen({ app: "family/plan", shared: true }, ZOE);
		assert.ok("renderer" in drawn);
		return shown.at(-1)?.role;
	};
	const settled = (tool: string, args: Record<string, unknown>) =>
		apps.hooks().settled?.(tool, args, { content: [] }, 1 as never);
	assert.equal(await roleOpened(), undefined, "its one role, which the service takes by itself");
	roles = ["member", "owner"];
	assert.equal(await roleOpened(), undefined, "read a minute at most");
	await settled("build_app", { app: "plan", code: "builder.publish('An owner')" });
	assert.equal(await roleOpened(), "member", "the first of two, since the service refuses a call without one then");
	roles = ["member"];
	await settled("delete_app", { app: "plan" });
	assert.equal(await roleOpened(), undefined);
});

test("a chip opens as the role its call named only for someone who holds it, else as one of theirs", async () => {
	const roleFor = async (listed: ReturnType<typeof listedApp>[] | undefined, role?: string) => {
		const { service, shown } = screensOf(() => listed);
		await appsOver({ service }).screen({ app: "family/chores", ...(role === undefined ? {} : { role }) }, ZOE);
		return shown.at(-1)?.role;
	};
	const chores = (...roles: string[]) => [listedApp("family/chores", roles)];
	assert.equal(await roleFor(chores("child", "parent"), "parent"), "parent");
	assert.equal(await roleFor(chores("child", "reader"), "parent"), "child", "the first of theirs, as with none named");
	assert.equal(await roleFor(chores("child"), "parent"), undefined, "their one role, which the service takes itself");
	for (const unknown of [undefined, []]) {
		assert.equal(await roleFor(unknown, "parent"), "parent", "it cannot be told what they hold: the service says");
	}
});

test("a role chosen inside an app's screen stays across a tap and the read after it, only one the viewer holds", async () => {
	fauxApps.reset();
	const agent = await openApps();
	const app = createApp(agent);
	const get = async (path: string) => app.fetch(new Request(`http://localhost${path}`));
	const login = await loginOf(agent, OWNER);
	fauxApps.add(`${login}/accounts`, {
		description: "The household's accounts.",
		roles: ["owner", "reader"],
		items: [{ item: "rent", done: false }],
	});
	const tap = (body: unknown) =>
		app.fetch(
			new Request(`http://localhost/apps/${login}/accounts/call`, {
				method: "POST",
				headers: { "hx-request": "true", "content-type": "application/json" },
				body: JSON.stringify(body),
			}),
		);
	type Shown = { result: { structuredContent: { relay: { fixed: Record<string, unknown> } } } };
	const read = async (layout: unknown) =>
		(await (
			await get(`/apps/${login}/accounts/screens?layout=${encodeURIComponent(JSON.stringify(layout))}`)
		).json()) as Shown;
	try {
		await agent.as(OWNER).apps.list();

		// The person changes role inside the screen: a call of kind view as that role, which the module keeps.
		const chosen = await tap({
			name: "screen_call",
			arguments: { app: `${login}/accounts`, role: "reader", kind: "view", name: "list", arguments: {} },
		});
		assert.equal(chosen.status, 200);
		// A tap, then the read after it, with the layout the module kept.
		await tap({
			name: "screen_call",
			arguments: { app: `${login}/accounts`, role: "reader", kind: "query", name: "items", arguments: {} },
		});
		const again = await read({ view: "list", arguments: {}, role: "reader" });
		assert.equal(fauxApps.calls.at(-1)?.args.role, "reader", "read again as the role chosen");
		assert.equal(again.result.structuredContent.relay.fixed.role, "reader", "so its next taps go as that role too");

		const stranger = await read({ view: "list", arguments: {}, role: "admin" });
		assert.equal(fauxApps.calls.at(-1)?.args.role, "owner", "a role the viewer does not hold is not asked for");
		assert.equal(stranger.result.structuredContent.relay.fixed.role, "owner");
	} finally {
		await agent.close();
	}
});

test("a tap on a screen, or an app deleted, while Cliquet is down says that the apps can't be reached, not that Mamilou can't", async (t) => {
	t.mock.method(console, "error", () => {});
	fauxApps.reset();
	const setup = devCliquet();
	/** While on: Cliquet answers no call. */
	let down = false;
	const agent = await openAgent(undefined, undefined, undefined, {
		...setup,
		connect: async (url, headers) => {
			const connection = await setup.connect?.(url, headers);
			assert.ok(connection);
			return {
				...connection,
				callTool: async (name, args) => {
					if (down) {
						throw new TypeError("fetch failed");
					}
					return connection.callTool(name, args);
				},
			};
		},
	});
	const app = createApp(agent);
	const tap = () =>
		app.fetch(
			new Request("http://localhost/apps/family/shopping/call", {
				method: "POST",
				headers: { "hx-request": "true", "content-type": "application/json" },
				body: JSON.stringify({
					name: "screen_call",
					arguments: { app: "family/shopping", kind: "query", name: "items", arguments: {} },
				}),
			}),
		);
	const deletes = () =>
		app.fetch(
			new Request("http://localhost/apps/delete", {
				method: "POST",
				headers: { "hx-request": "true" },
				body: new URLSearchParams({ app: "family/shopping", confirm: "shopping" }),
			}),
		);
	try {
		assert.equal((await tap()).status, 200);
		down = true;
		for (const failed of [await tap(), await deletes()]) {
			assert.equal(await failed.text(), "The apps can't be reached right now. Try again in a moment.");
			assert.equal(failed.headers.get("app-reason"), "1");
			assert.equal(failed.status, 424, "never a gateway's 502, which the page takes for Mamilou being out of reach");
		}
	} finally {
		await agent.close();
	}
});

test("a screen opens from its chip with the stand-in renderer, and its button's tap is made as the viewer through the screen's relay", async () => {
	fauxApps.reset();
	// The page's module, as the browser loads it: plain JavaScript, typed here for what the test calls.
	type Host = { receive(message: unknown): void };
	const { screenHost } = (await import(new URL("../public/app/mcp-apps.js", import.meta.url).href)) as {
		screenHost(options: Record<string, unknown>): Host;
	};
	const agent = await openApps();
	const app = createApp(agent);
	const stranger = createApp(agent, { identify: async () => "you@localhost" });
	const call = (path: string, body: unknown) =>
		app.fetch(
			new Request(`http://localhost${path}`, {
				method: "POST",
				headers: { "hx-request": "true", "content-type": "application/json" },
				body: JSON.stringify(body),
			}),
		);
	try {
		const me = agent.as(OWNER);
		await me.apps.list();

		const conversation = await me.start({ text: "show the shopping app", files: [] }, "apps-screen", "en");
		await (await me.get(conversation))?.waitForIdle(context);
		const transcript = await (await app.fetch(new Request(`http://localhost/c/${conversation}`))).text();
		const src = /data-screen-src="([^"]+)"/.exec(transcript)?.[1] ?? "";
		assert.match(src, new RegExp(`^/c/${conversation}/screens/`), "the answer has the screen's chip");
		assert.match(transcript, /data-panel-screen/, "and the panel a pane for it");

		const opened = await app.fetch(new Request(`http://localhost${src}`));
		assert.equal(opened.status, 200, `${src}: ${await opened.clone().text()}`);
		const screen = (await opened.json()) as {
			renderer: string;
			input: Record<string, unknown>;
			result: {
				structuredContent: { rows: { label: string; call: { name: string; arguments: unknown } }[] };
				_meta?: Record<string, unknown>;
			};
			layout: unknown;
		};
		assert.match(screen.renderer, /^\/screens\/renderer\/[0-9a-f]{64}$/);
		assert.deepEqual(
			screen.layout,
			{ tool: "screen_call", match: { kind: "view" }, view: "name", role: "role" },
			"the frame is told which call lays its screen out again",
		);
		assert.equal(screen.result.structuredContent.rows[0]?.label, "bread", "laid out afresh from the service");
		assert.ok(screen.result._meta?.["cliquet/bar"], "with the app's bar, which the service sends in _meta");
		const renderer = await app.fetch(new Request(`http://localhost${screen.renderer}`));
		assert.equal(renderer.headers.get("content-security-policy"), SCREEN_PAGE_POLICY);
		assert.equal(await renderer.text(), DEV_RENDERER_HTML, "the page as the service served it, read once and kept");
		assert.equal(
			(await stranger.fetch(new Request(`http://localhost${src}`))).status,
			404,
			"someone who does not read the conversation has no screen of it",
		);

		// The stand-in renderer speaks MCP Apps with the frame's module, as it does in its frame.
		const sent: { id?: unknown; method?: string; params?: unknown; result?: unknown; error?: { code: number } }[] = [];
		const heights: number[] = [];
		const opens: string[] = [];
		const host = screenHost({
			post: (message: (typeof sent)[number]) => sent.push(message),
			context: () => ({ theme: "dark", locale: "en" }),
			input: screen.input,
			result: screen.result,
			call: async (name: string, args: unknown) => {
				const response = await call(`${src}/call`, { name, arguments: args });
				if (!response.ok) {
					throw new Error(await response.text());
				}
				return response.json();
			},
			resize: (height: number) => heights.push(height),
			open: (url: string) => opens.push(url) > 0,
			host: { name: "Mamilou", version: "1" },
		});
		const answered = async (id: number) => {
			for (let tries = 0; tries < 100 && !sent.some((message) => message.id === id); tries++) {
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
			return sent.find((message) => message.id === id);
		};
		host.receive({ jsonrpc: "2.0", id: 1, method: "ui/initialize", params: { protocolVersion: "2026-01-26" } });
		assert.deepEqual((await answered(1))?.result, {
			protocolVersion: "2026-01-26",
			hostInfo: { name: "Mamilou", version: "1" },
			hostCapabilities: { serverTools: {} },
			hostContext: { theme: "dark", locale: "en" },
		});
		host.receive({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
		assert.deepEqual(
			sent.slice(1).map((message) => message.method),
			["ui/notifications/tool-input", "ui/notifications/tool-result"],
		);
		host.receive({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: 1_000_000 } });
		assert.deepEqual(heights, [8000], "a screen grows only so tall");

		// Its button: the tap goes through the app's route to the screen's relay, as the viewer.
		const button = screen.result.structuredContent.rows[0]?.call;
		const relay = { app: "family/shopping", role: "member" };
		host.receive({
			jsonrpc: "2.0",
			id: 2,
			method: "tools/call",
			params: { name: "screen_call", arguments: { ...relay, kind: "action", ...button } },
		});
		assert.match(JSON.stringify((await answered(2))?.result), /Done\. Committed/);
		assert.deepEqual(fauxApps.calls.at(-1), {
			tool: "screen_call",
			args: { ...relay, kind: "action", name: "tick_item", arguments: { item: "bread" } },
		});

		// Anything else it asks is refused: another tool, another app, another request.
		host.receive({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "accept_share", arguments: {} } });
		assert.ok((await answered(3))?.error, "a screen cannot accept a share");
		const program = await call(`${src}/call`, {
			name: "execute",
			arguments: { app: "family/shopping", code: 'app.add_item(item="x")' },
		});
		assert.equal(program.status, 409, "nor run a program");
		const other = await call(`${src}/call`, {
			name: "screen_call",
			arguments: { app: "marie/recipes", kind: "action", name: "x", arguments: {} },
		});
		assert.equal(other.status, 409, "nor call another app");
		const bare = await call("/apps/family/shopping/call", {
			name: "screen_call",
			arguments: { app: "shopping", kind: "query", name: "items", arguments: {} },
		});
		assert.equal(bare.status, 200);
		assert.equal(fauxApps.calls.at(-1)?.args.app, "family/shopping", "a name alone reaches the screen's own app");
		assert.equal((await call(`${src}/call`, null)).status, 400, "a call that is no object is a bad request");
		// It lays itself out again, or opens another view, as a call of kind view: of its own app only.
		host.receive({
			jsonrpc: "2.0",
			id: 5,
			method: "tools/call",
			params: { name: "screen_call", arguments: { ...relay, kind: "view", name: "list", arguments: { show: "open" } } },
		});
		const relaid = (await answered(5))?.result as { structuredContent?: { rows: { label: string }[] } } | undefined;
		assert.deepEqual(relaid?.structuredContent?.rows, [], "the ticked bread is filtered out");
		assert.deepEqual(fauxApps.calls.at(-1), {
			tool: "screen_call",
			args: { ...relay, kind: "view", name: "list", arguments: { show: "open" } },
		});
		const elsewhere = await call(`${src}/call`, {
			name: "screen_call",
			arguments: { app: "marie/recipes", kind: "view", name: "list", arguments: {} },
		});
		assert.equal(elsewhere.status, 409, "nor show another app's screen");
		// The screen read where it laid itself out last: a view of its own app, with its arguments.
		const there = await app.fetch(
			new Request(`http://localhost${src}?layout=${encodeURIComponent('{"view":"list","arguments":{"show":"open"}}')}`),
		);
		const laidOut = (await there.json()) as { renderer?: string; result?: { structuredContent?: { rows: unknown[] } } };
		assert.ok(laidOut.renderer, "with its page, so a new one is noticed there too");
		assert.deepEqual(laidOut.result?.structuredContent?.rows, []);
		assert.deepEqual(fauxApps.calls.at(-1)?.args.arguments, { show: "open" }, "of the chip's own app");
		assert.equal((await app.fetch(new Request(`http://localhost${src}?layout=nope`))).status, 400);

		// Its links open a web, mail or phone address in a new tab, and nothing else; what it tells the model is taken.
		host.receive({ jsonrpc: "2.0", id: 4, method: "ui/open-link", params: { url: "https://elsewhere.example" } });
		assert.deepEqual((await answered(4))?.result, {});
		host.receive({ jsonrpc: "2.0", id: 6, method: "ui/open-link", params: { url: "javascript:alert(1)" } });
		assert.equal((await answered(6))?.error?.code, -32000);
		host.receive({ jsonrpc: "2.0", id: 10, method: "ui/open-link", params: { url: "tel:+33612345678" } });
		assert.deepEqual((await answered(10))?.result, {});
		assert.deepEqual(opens, ["https://elsewhere.example/", "tel:+33612345678"], "javascript: would run in the page");
		host.receive({ jsonrpc: "2.0", id: 7, method: "ui/update-model-context", params: { content: [] } });
		assert.deepEqual((await answered(7))?.result, {});
		host.receive({ jsonrpc: "2.0", id: 8, method: "ping" });
		assert.deepEqual((await answered(8))?.result, {});
		host.receive({ jsonrpc: "2.0", id: 9, method: "ui/request-display-mode", params: { mode: "fullscreen" } });
		assert.equal((await answered(9))?.error?.code, -32601, "anything else is not offered");
		assert.equal(
			(
				await app.fetch(
					new Request(`http://localhost${src}/call`, {
						method: "POST",
						body: JSON.stringify({ name: "screen_call", arguments: {} }),
					}),
				)
			).status,
			400,
			"a call without htmx's header is refused before it is read",
		);
	} finally {
		await agent.close();
	}
});

test("a screen laid out again gets its result only when its data changed elsewhere, so what the person does on it stays", async () => {
	type Host = { receive(message: unknown): void; update(next: unknown): boolean; known(next: unknown): void };
	const { screenHost } = (await import(new URL("../public/app/mcp-apps.js", import.meta.url).href)) as {
		screenHost(options: Record<string, unknown>): Host;
	};
	const sent: { method?: string; params?: unknown }[] = [];
	const results = () =>
		sent.filter((message) => message.method === "ui/notifications/tool-result").map((message) => message.params);
	const shown = (...rows: string[]) => ({ content: [], structuredContent: { rows } });
	const host = screenHost({
		post: (message: (typeof sent)[number]) => sent.push(message),
		context: () => ({}),
		input: { app: "family/shopping", view: "list" },
		result: shown("bread"),
		call: async () => ({ content: [] }),
		resize: () => undefined,
		host: { name: "Mamilou", version: "1" },
	});
	assert.equal(host.update(shown("bread")), false, "read again before it drew, the same screen is no news");
	assert.equal(host.update(shown("bread", "milk")), true);
	assert.deepEqual(results(), [], "a screen gets its result once it initialized");
	host.receive({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
	assert.deepEqual(results(), [shown("bread", "milk")], "the latest");
	assert.equal(host.update(shown("bread", "milk")), false, "a turn that left its app alone hands it nothing");
	host.known(shown("bread", "milk", "figs"));
	assert.equal(host.update(shown("bread", "milk", "figs")), false, "nor its own button's change, which it read itself");
	assert.equal(host.update(shown("milk", "figs")), true, "a change made elsewhere is handed over");
	assert.deepEqual(results(), [shown("bread", "milk"), shown("milk", "figs")]);
});

test("a screen is drawn with the page the service names now, not the one its tools named when last listed, and only that page and the one before are kept", async () => {
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	const tool = (uri: string) => ({
		name: "show_app",
		inputSchema: { type: "object" as const },
		_meta: { ui: { resourceUri: uri } },
	});
	let now = 0;
	let listed = "ui://s/screen-new.html";
	let lists = 0;
	let down = false;
	const read: string[] = [];
	const stored = new Set<string>();
	const endpoint = {
		tools: [
			{
				name: "show_app",
				description: "s",
				inputSchema: {},
				mode: "always" as const,
				resourceUri: "ui://s/screen-old.html",
			},
		],
		direct: {
			call: async () => ({ content: [], structuredContent: { screen: 1, view: "list", body: [] } }),
			read: async (uri: string) => {
				read.push(uri);
				return { contents: [{ uri, mimeType: APP_PAGE_TYPE, text: `<p>${uri}</p>` }] };
			},
			list: async () => {
				lists += 1;
				if (down) {
					throw new Error("unreachable");
				}
				return [tool(listed)];
			},
		},
	};
	let installed = endpoint;
	try {
		const apps = appsOver({
			harness,
			service: () => installed,
			now: () => now,
			store: {
				put: async (chunks: Uint8Array[]) => {
					const sha = new TextDecoder().decode(chunks[0]).length.toString(16).padStart(64, "0");
					stored.add(sha);
					return { sha, size: 0 };
				},
				size: async (sha: string) => (stored.has(sha) ? 1 : undefined),
			},
		});
		const call = { app: "family/shopping", view: "list" };
		const first = await apps.screen(call, OWNER);
		assert.ok("renderer" in first, JSON.stringify(first));
		assert.deepEqual(
			read,
			["ui://s/screen-new.html"],
			"the page the service names now, not the one kept from the last listing",
		);
		await apps.screen(call, OWNER);
		assert.equal(lists, 1, "the endpoint is asked once a minute at most");

		// A new version of the service names a new page: the next screen after a minute is drawn with it.
		listed = "ui://s/screen-newer-page.html";
		now += 61_000;
		const second = await apps.screen(call, OWNER);
		assert.ok("renderer" in second && "renderer" in first && second.renderer !== first.renderer);
		assert.deepEqual(read.at(-1), "ui://s/screen-newer-page.html");
		const third = "ui://s/screen-the-third-page.html";
		listed = third;
		now += 61_000;
		const latest = await apps.screen(call, OWNER);
		assert.deepEqual(
			await apps.renderers(),
			[second, latest].map((answer) => ("renderer" in answer ? answer.renderer : "")),
			"a screen drawn a moment ago may still load the page before",
		);

		// When the endpoint cannot be listed, the page last read draws, and the listing waits a minute.
		down = true;
		now += 61_000;
		const reads = read.length;
		const listings = lists;
		assert.ok("renderer" in (await apps.screen(call, OWNER)));
		await apps.screen(call, OWNER);
		assert.equal(read.length, reads, "the page last read is kept");
		assert.equal(lists, listings + 1, "a failed listing is not asked again at every screen");

		// A page named by an address too long to be one is not taken.
		down = false;
		listed = `ui://s/${"x".repeat(5000)}.html`;
		now += 61_000;
		await apps.screen(call, OWNER);
		assert.equal(read.length, reads);

		// The endpoint built again, its tools followed: the old connection is closed, and the new one is asked.
		const rebuilt = "ui://s/screen-after-a-rebuild.html";
		installed = { ...endpoint, direct: { ...endpoint.direct, list: async () => [tool(rebuilt)] } };
		endpoint.direct.list = async () => {
			throw new Error("The cliquet MCP server is closed.");
		};
		now += 61_000;
		assert.ok("renderer" in (await apps.screen(call, OWNER)));
		assert.equal(read.at(-1), rebuilt, "the page the endpoint built again names");
	} finally {
		await harness.close(context);
	}
});

test("a screens' page that loads its code from elsewhere is refused once, and its screens become a line, with nothing to open in the service", async () => {
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	let reads = 0;
	let shows = 0;
	const endpoint = {
		tools: [
			{ name: "show_app", description: "s", inputSchema: {}, mode: "always" as const, resourceUri: "ui://x/r.html" },
		],
		direct: {
			call: async (name: string) => {
				if (name === "show_app") {
					shows += 1;
				}
				return name === "list_apps"
					? {
							content: [],
							structuredContent: {
								apps: [
									{
										app: "family/shopping",
										owner: "family",
										description: "d",
										roles: [],
										published: true,
										page: "https://s.example/apps/family/shopping",
									},
								],
								waiting: [],
							},
						}
					: { content: [{ type: "text" as const, text: "shown" }], structuredContent: { view: {} } };
			},
			list: async () => [],
			read: async (uri: string) => {
				reads += 1;
				return {
					contents: [{ uri, mimeType: APP_PAGE_TYPE, text: '<script src="https://cdn.example/r.js"></script>' }],
				};
			},
		},
	};
	try {
		const apps = appsOver({ harness, service: () => endpoint });
		await apps.refresh();
		const call = { app: "family/shopping", view: "list" };
		assert.deepEqual(
			await apps.screen(call, OWNER),
			{ fallback: "outside" },
			"no link to the page its listing gives: there is no Cliquet to open",
		);
		await apps.screen(call, OWNER);
		assert.equal(reads, 1, "the page is refused once, by its name, and not read again");
		assert.equal(shows, 0, "no screen is laid out that could not be drawn");
		assert.deepEqual(await apps.renderers(), [], "nothing of it is kept but the refusal");
	} finally {
		await harness.close(context);
	}
});

test("a page's other letters never shift the check off its tags", async () => {
	const page = `<script>${'"İ"'.repeat(20)}</script><script>var s='<script src="https://x/y.js"></'+'script>'</script>`;
	assert.equal(loadsFromElsewhere(page), false);
	assert.equal(loadsFromElsewhere(`<SCRIPT SRC="https://x/y.js"></SCRIPT>`), true, "tags in capitals count");
});
