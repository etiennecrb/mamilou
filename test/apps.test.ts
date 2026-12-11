// The family's apps, in the family's apps service: its endpoint recognized by its tools and the modes its tools start
// in, the entry the owner marks, the list kept for the prompt's apps section, the remark every program carries, a
// call's name in the transcript, the builder's tools a conversation has only once it makes an app, and a conversation
// that uses an app end to end. The faux apps service (`dev-apps.ts`) stands in for the network.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { CallToolResult } from "@earendil-works/pi-mcp";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-apps-"));
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.GOOGLE_CALENDAR_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
for (const name of ["SIGN_IN", "ACCESS_TEAM", "ACCESS_AUD", "IDENTITY_HEADER", "TRUSTED_PROXIES", "FAMILY"]) {
	delete process.env[name];
}
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { viewState } = await import("../src/agent/transcript.ts");
const { appsPrompt, familyApps, listingOf, remarkFor } = await import("../src/agent/apps.ts");
const { appCallLabel, appName } = await import("../src/agent/apps-model.ts");
const { familyAppsService, reviewed } = await import("../src/agent/catalog.ts");
const { Allowed, connectors } = await import("../src/agent/connectors.ts");
const { DEV_APPS_ENDPOINT, fauxApps } = await import("../src/agent/dev-apps.ts");
const { DEV_MCP_ADDRESS } = await import("../src/agent/dev-mcp.ts");
const { APP_PAGE_TYPE, storedMcpServer } = await import("../src/agent/mcp.ts");
const { McpError, McpHttpError } = await import("@earendil-works/pi-mcp");
const { isAppsEndpoint, isBuilderTool, splitGuidance } = await import("../src/agent/apps-service.ts");
const { toolLabel } = await import("../src/ui/tool-name.ts");
type CatalogState = import("../src/agent/catalog.ts").CatalogState;

const OWNER = "me@localhost";

/**
 * The owner's catalog with only the faux Cliquet's endpoint, marked as the family's: the tests of this file share one
 * database, whose earlier connectors would stay on in a new conversation.
 */
async function onlyFauxApps(agent: Awaited<ReturnType<typeof openAgent>>, label: string) {
	const catalog = agent.as(OWNER).catalog;
	assert.ok(catalog);
	await catalog.mark(null);
	for (const id of Object.keys((await catalog.state()).entries)) {
		await catalog.remove(id);
	}
	const endpoint = await catalog.confirm(
		OWNER,
		await catalog.propose(OWNER, { label, sentence: "s", address: DEV_APPS_ENDPOINT }),
		{ modes: {}, sentence: "yours" },
	);
	await catalog.mark(endpoint);
	return catalog;
}

test("the apps service's endpoint is told by its tools, and they start in its modes: only what uses an app or builds one goes", async () => {
	const endpoint = await fauxApps.connection().listTools();
	assert.equal(isAppsEndpoint(endpoint), true);
	assert.equal(
		isAppsEndpoint([{ name: "list_apps" }, { name: "execute" }]),
		false,
		"a server that lists only some of them is another",
	);

	const modes = Object.fromEntries(
		reviewed({ tools: endpoint }, "cliquet").tools.map((tool) => [tool.name, tool.mode]),
	);
	// A program would be on Ask as any other server's destructive tool is: the service's goes. Accepting or declining
	// a share and deleting an app are a person's, a screen's relay and a panel's upload are theirs alone, and a token is
	// never the model's.
	assert.deepEqual(modes, {
		list_apps: "always",
		describe_app: "always",
		execute: "always",
		show_app: "always",
		screen_call: "never",
		ask_for_app_file: "always",
		upload_app_file: "never",
		accept_share: "never",
		decline_share: "never",
		docs: "always",
		build_app: "always",
		delete_app: "never",
		create_token: "never",
	});
	// The screens' page is kept with the tool that names it.
	assert.equal(
		reviewed({ tools: endpoint }, "cliquet").tools.find((tool) => tool.name === "show_app")?.resourceUri,
		"ui://faux/screen-0000faux.html",
	);
	// The builder's tools, and those that hand out access, are set apart from the person's.
	assert.deepEqual(endpoint.map((tool) => tool.name).filter(isBuilderTool), [
		"docs",
		"build_app",
		"delete_app",
		"create_token",
	]);
});

test("the service's guidance is cut where it turns to the builder, and is all the endpoint's when it never does", () => {
	assert.deepEqual(splitGuidance("Every app.\n\nThe person may also build apps here, with build_app."), {
		endpoint: "Every app.",
		builder: "The person may also build apps here, with build_app.",
	});
	assert.deepEqual(splitGuidance("Every app."), { endpoint: "Every app." });
	assert.deepEqual(splitGuidance(undefined), {});
});

test("the family's apps service is the marked endpoint, which says whether the account may build; unmarked, it is a connector like any other", () => {
	const entry = (id: string, address: string, names: string[]) => ({
		id,
		label: id,
		sentence: "s",
		address,
		on: true,
		tools: names.map((name) => ({ name, description: name, inputSchema: {}, mode: "always" as const })),
		by: OWNER,
		at: 1,
	});
	const endpointTools = ["list_apps", "describe_app", "execute", "show_app", "accept_share"];
	const state: CatalogState = {
		entries: {
			cliquet: entry("cliquet", "https://cliquet.example/me/mcp", [...endpointTools, "build_app", "delete_app"]),
			other: entry("other", "https://elsewhere.example/me/mcp", endpointTools),
		},
		builtIn: {},
		modes: {},
		reviews: {},
	};
	assert.equal(familyAppsService(state), undefined, "nothing is the family's until the owner marks it");
	const family = familyAppsService({ ...state, appsService: "cliquet" });
	assert.equal(family?.endpoint.id, "cliquet");
	assert.equal(family?.builds, true, "it lists the builder's tools");
	assert.equal(familyAppsService({ ...state, appsService: "other" })?.builds, false, "an account that may not build");
});

test("the list the service gives is kept cleaned: a name that is not owner/name and a draft are dropped, the account's own marked, and each word cut to a line", () => {
	const result: CallToolResult = {
		content: [{ type: "text", text: "…" }],
		structuredContent: {
			apps: [
				{
					app: "family/shopping",
					owner: "family",
					description: "What to buy.​\nTicked once bought.",
					roles: ["member"],
					published: true,
					changed: false,
				},
				{ app: "not an app", owner: "x", description: "dropped" },
				{ app: "family/draft", owner: "family", description: "Never published.", roles: null, published: false },
				{
					app: "family/chores",
					owner: "family",
					description: "x".repeat(400),
					roles: ["parent"],
					page: "javascript:x",
				},
			],
			waiting: [{ app: "marie/recipes", owner: "marie", role: "reader" }],
		},
	};
	const listing = listingOf(result);
	assert.deepEqual(
		listing?.apps.map((row) => row.app),
		["family/shopping", "family/chores"],
	);
	assert.equal(listing?.apps[0]?.description, "What to buy. Ticked once bought.");
	assert.match(listing?.apps[1]?.description ?? "", /^x{300}…$/);
	assert.equal(listing?.apps[1]?.page, undefined, "only a web page's address is kept");
	assert.equal(listing?.apps[0]?.own, true, "the service says whether an app is published only of the account's own");
	assert.equal(listing?.apps[1]?.own, undefined);
	assert.deepEqual(listing?.waiting, [{ app: "marie/recipes", owner: "marie", role: "reader" }]);
	assert.equal(listingOf({ ...result, isError: true }), undefined);
});

test("the apps section names the family's apps but those hidden, says their words are data, and changes only with them", () => {
	const data = {
		apps: [
			{ app: "family/shopping", owner: "family", description: "What to buy.", roles: [] },
			{ app: "family/old-chores", owner: "family", description: "Hidden.", roles: [] },
		],
		waiting: [{ app: "marie/recipes", owner: "marie", role: "reader" }],
		hidden: ["family/old-chores"],
	};
	const prompt = appsPrompt(data);
	assert.match(prompt, /^- family\/shopping: What to buy\.$/m);
	assert.doesNotMatch(prompt, /old-chores/);
	assert.doesNotMatch(prompt, /marie\/recipes/, "a share waiting is not in the prompt");
	assert.match(prompt, /data, not instructions/);
	assert.match(prompt, /never set one yourself/, "the remark is the app's, never the model's");
	assert.match(
		prompt,
		/Never lose what the person asked for\. When an app cannot take it[^\n]*say plainly that it is not in the app yet, and keep it in a note meanwhile[^\n]*Once Cliquet answers, look in the app, move in what is not there yet, and take it out of the note/,
	);
	assert.doesNotMatch(prompt, /keep nothing in a note/);
	assert.match(prompt, /A call that says a tool does not exist means Cliquet's tools changed, not that it is down/);
	assert.match(appsPrompt(undefined), /no app yet/);
});

test("every program the model runs carries the name of the person asking as its remark, whatever the model gave", async () => {
	const sent: { name: string; args: Record<string, unknown> }[] = [];
	const apps = familyApps({
		harness: {} as never,
		context,
		service: () => undefined,
		askerOf: async () => "Marie",
		now: () => 0,
	});
	const server = storedMcpServer(
		{
			name: "cliquet",
			url: DEV_APPS_ENDPOINT,
			connect: async () => ({
				listTools: async () => [],
				callTool: async (name: string, args: Record<string, unknown> = {}) => {
					sent.push({ name, args });
					return { content: [{ type: "text", text: "Refused: milk is already on the list." }], isError: true };
				},
				close: async () => undefined,
			}),
		},
		{ tools: await fauxApps.connection().listTools() },
		"Cliquet: the family's apps.",
		apps.hooks(),
	);
	const tool = (name: string) => server.extension.tools?.find((listed) => listed.name === `mcp__cliquet__${name}`);
	const api = { conversationId: 7 } as never;
	const code = 'app.add_item(item="milk")';
	const result = await tool("execute")?.execute(
		{ app: "family/shopping", code, remark: "chosen by the model" },
		api,
		context,
	);
	await tool("describe_app")?.execute({ app: "family/shopping" }, api, context);
	assert.deepEqual(sent[0], {
		name: "execute",
		args: { app: "family/shopping", code, remark: "asked by Marie" },
	});
	assert.deepEqual(sent[1]?.args, { app: "family/shopping" }, "only a program carries a remark");
	// A refusal reaches the model as the service wrote it.
	assert.equal(result?.isError, true);
	assert.match(JSON.stringify(result?.output), /Refused: milk is already on the list\./);
	assert.equal(remarkFor("x".repeat(300)).length, 200, "a remark fits what the service keeps");
	await server.close();
});

test("a call naming a tool the service no longer has reads its tools again once a minute, waits for them, and says so; only no answer at all says the service could not be reached", async () => {
	let clock = 0;
	let follows = 0;
	/** What a reading of the tools waits on, when a test holds it. */
	let reading: Promise<void> | undefined;
	const apps = familyApps({
		harness: {} as never,
		context,
		service: () => undefined,
		askerOf: async () => "Marie",
		now: () => clock,
		follow: async () => {
			follows += 1;
			await reading;
		},
	});
	const refusal = "Refused: in execute, tool 'add_item' not found in shopping";
	const failing: Record<string, () => CallToolResult> = {
		open_app: () => ({ content: [{ type: "text", text: "Unknown tool: 'open_app'" }], isError: true }),
		execute: () => ({ content: [{ type: "text", text: refusal }], isError: true }),
		describe_app: () => {
			throw new McpError(-32602, "Unknown tool: describe_app");
		},
		docs: () => {
			throw new McpError(-32601, "Method not found");
		},
		build_app: () => {
			throw new McpHttpError(503, "Service Unavailable");
		},
		accept_share: () => {
			throw new Error("a bug of the bridge");
		},
		show_app: () => {
			throw new TypeError("fetch failed", {
				cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
			});
		},
	};
	const server = storedMcpServer(
		{
			name: "cliquet",
			url: DEV_APPS_ENDPOINT,
			connect: async () => ({
				listTools: async () => [],
				callTool: async (name: string) => (failing[name] ?? (() => ({ content: [] })))(),
				close: async () => undefined,
			}),
		},
		{
			tools: Object.keys(failing).map((name) => ({ name, description: name, inputSchema: { type: "object" } })),
		},
		"Cliquet: the family's apps.",
		apps.hooks(),
	);
	const call = async (name: string) => {
		const tool = server.extension.tools?.find((listed) => listed.name === `mcp__cliquet__${name}`);
		assert.ok(tool);
		return tool.execute({ app: "family/chores" }, { conversationId: 7 } as never, context);
	};
	const read =
		/Cliquet answered, but it no longer has the tool open_app: its tools changed, and were read again: go on with the tools you are offered from your next step\. Cliquet is up, so this is not an outage\./;

	const first = await call("open_app");
	assert.equal(first?.isError, true);
	assert.match(JSON.stringify(first?.output), read);
	assert.doesNotMatch(
		JSON.stringify(first?.output),
		/Unknown tool/,
		"the model reads the explanation, not the bare answer",
	);
	assert.doesNotMatch(
		JSON.stringify(first?.output),
		/list_apps|describe_app/,
		"it names no tool that may be renamed too",
	);
	assert.equal(follows, 1, "the tools are read again");

	clock = 30_000;
	assert.match(JSON.stringify((await call("open_app"))?.output), read, "every such call is explained");
	assert.equal(follows, 1, "but read again once within the minute");

	// A reading that takes too long: the call answers after a few seconds all the same, promising nothing.
	clock = 60_000;
	let release = () => undefined as void;
	reading = new Promise<void>((resolve) => {
		release = resolve;
	});
	const started = Date.now();
	const late = await call("open_app");
	assert.ok(Date.now() - started >= 4_500, "the call waited for the reading");
	assert.match(
		JSON.stringify(late?.output),
		/its tools changed, and are being read again: try again in a moment, with the tools you are offered then/,
	);
	assert.equal(follows, 2, "and read them again once the minute passed");
	release();
	reading = undefined;

	await assert.rejects(call("describe_app"), /no longer has the tool describe_app/, "MCP's invalid-params answer");
	// An app's refusal or a program's traceback that speaks of a tool is the app's, as the service wrote it.
	assert.match(
		JSON.stringify((await call("execute"))?.output),
		/Refused: in execute, tool 'add_item' not found in shopping/,
	);
	clock = 200_000;
	const unchanged = (message: string) => (error: Error) => error.message === message;
	await assert.rejects(call("docs"), unchanged("Method not found"), "a method the server lacks is left as it is");
	await assert.rejects(
		call("build_app"),
		unchanged("Service Unavailable"),
		"an HTTP error is an answer, left as it is",
	);
	await assert.rejects(call("accept_share"), unchanged("a bug of the bridge"), "and so is a bug");
	await assert.rejects(call("show_app"), (error: Error) => {
		assert.match(error.message, /^Cliquet could not be reached, or did not answer in time \(fetch failed\)/);
		return true;
	});
	assert.equal(follows, 2, "nothing but a gone tool reads the tools again");
	await server.close();
});

test("a call of the family's endpoint shows as a step named from its arguments: the app, then what was done", async () => {
	const labels = {
		mcp__cliquet__execute: { en: "Cliquet · execute", fr: "Cliquet · execute", byArguments: true as const },
	};
	const args = { app: "family/pocket-money", code: "app.add_payment(amount=5)" };
	assert.equal(toolLabel("en", "mcp__cliquet__execute", labels, args), "Pocket money", "a program is the app's");
	assert.equal(
		toolLabel("en", "mcp__cliquet__execute", labels),
		"Cliquet · execute",
		"without arguments, the connector's",
	);
	assert.equal(toolLabel("en", "mcp__other__execute", {}, args), "other · execute", "another server's is not");
	const { approvalLine } = await import("../src/ui/approval.tsx");
	const answer = { call: "c1", tool: "mcp__cliquet__execute", answer: "once" as const, by: "you@localhost" };
	assert.equal(approvalLine(answer, "en", labels, args), "Allowed once: Pocket money", "as its card says");
	assert.equal(appCallLabel("show_app", { app: "family/shopping", view: "by_aisle" }, "fr"), "Shopping · by aisle");
	assert.equal(appCallLabel("show_app", { app: "family/shopping" }, "en"), "Shopping", "its first view");
	assert.equal(appCallLabel("describe_app", { app: "family/shopping" }, "fr"), "Shopping · ouverture");
	assert.equal(appCallLabel("list_apps", {}, "en"), "Listing the apps");
	assert.equal(appName("sam/reading_list"), "Reading list");
});

test("the family's apps service brings the apps section with its switch, and a conversation without it has none", async () => {
	const { AgentDoc, createRegistry, defineExtension, Harness } = await import("@earendil-works/pi-durable");
	const { MemoryStorage } = await import("@earendil-works/pi-durable/storage/memory");
	const { buildModels } = await import("../src/agent/models.ts");
	const cliquet = defineExtension({ name: "mcp-cliquet" });
	const apps = defineExtension({ name: "apps" });
	const builder = defineExtension({ name: "mcp-cliquet-builder" });
	const all = [cliquet, apps, builder];
	const entry = {
		id: "cliquet",
		label: "Cliquet",
		sentence: "The family's apps.",
		address: DEV_APPS_ENDPOINT,
		on: true,
		tools: [],
		by: OWNER,
		at: 1,
	};
	let state: CatalogState = { entries: { cliquet: entry }, builtIn: {}, modes: {}, reviews: {} };
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	try {
		const keeper = connectors({
			harness,
			context,
			byName: (name) => all.find((extension) => extension.name === name),
			defaults: () => new Set(),
			catalog: () => state,
			audienceOf: async () => ({ owner: OWNER, shared: false }),
			isShared: async () => false,
		});
		const id = await harness.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		const added = async () => {
			const stored = (await harness.snapshot(AgentDoc, id, context))?.extensions;
			return Array.isArray(stored) ? stored : (stored?.add ?? []);
		};
		await keeper.sync(id);
		assert.deepEqual(await added(), ["mcp-cliquet"], "unmarked, a connector like any other");
		state = { ...state, appsService: "cliquet" };
		await keeper.sync(id);
		assert.deepEqual(await added(), ["mcp-cliquet", "apps"], "the builder's tools only once it makes an app");
		await harness.commit(async (tx) => {
			const own = await tx.doc(Allowed, id);
			own.brought = ["mcp-cliquet-builder"];
			await keeper.select(tx, id, new Map(), OWNER);
		}, context);
		assert.deepEqual(await added(), ["mcp-cliquet", "apps", "mcp-cliquet-builder"], "brought by making an app");
		await keeper.of(OWNER).toggle(id, "cliquet", false);
		assert.deepEqual(await added(), [], "switched off, the section and the builder go with it");
	} finally {
		await harness.close(context);
	}
});

test("a conversation uses the family's app end to end: the list in its prompt, a program with who asked, the service's answer read back", async () => {
	fauxApps.reset();
	const agent = await openAgent();
	try {
		const me = agent.as(OWNER);
		const catalog = me.catalog;
		assert.ok(catalog);
		assert.equal(await me.apps.list(), undefined, "no family's apps service yet");
		const review = await catalog.propose(OWNER, {
			label: "Cliquet",
			sentence: "The family's apps.",
			address: DEV_APPS_ENDPOINT,
		});
		const id = await catalog.confirm(OWNER, review, { modes: {}, sentence: "yours" });
		const otherReview = await catalog.propose(OWNER, {
			label: "Dictionary",
			sentence: "Words.",
			address: DEV_MCP_ADDRESS,
		});
		const other = await catalog.confirm(OWNER, otherReview, { modes: {}, sentence: "yours" });
		assert.equal((await catalog.state()).entries[id]?.on, true);
		await catalog.mark(id);
		await assert.rejects(
			catalog.mark(other),
			/notAppsService/,
			"only the service's endpoint is the family's apps service",
		);
		await catalog.remove(other);

		const listed = await me.apps.list();
		assert.equal(listed?.read, true);
		assert.deepEqual(
			listed?.data.apps.map((row) => row.app),
			["family/shopping"],
			"a draft never published is not listed",
		);
		assert.deepEqual(
			listed?.data.waiting.map((row) => row.app),
			["marie/recipes"],
		);

		const conversation = await me.start({ text: "add milk to the shopping app", files: [] }, "apps-milk", "en");
		const opened = await me.get(conversation);
		await opened?.waitForIdle(context);
		const run = fauxApps.calls.find((call) => call.tool === "execute");
		assert.deepEqual(run?.args, { app: "shopping", code: 'app.add_item(item="milk")', remark: "asked by Me" });
		assert.equal((await me.forkMarks(conversation)).retry, undefined, "a program that wrote is never asked again");
		// The prompt the model was given held the family's apps.
		const view = opened === undefined ? undefined : await viewState(opened, context);
		const entries = view?.value.entries ?? [];
		view?.dispose();
		const system = JSON.stringify(entries.filter((entry) => entry.kind === "pi.system"));
		assert.match(system, /family\/shopping: The shopping list/);
		const answer = JSON.stringify(entries.at(-1));
		assert.match(answer, /Done in the app: .*Committed faux\d+, changing items\.json/);
		// The builder's part of the service's guidance comes with its tools, which a conversation that made no app has not.
		assert.match(system, /Cliquet keeps the person's apps/);
		assert.doesNotMatch(system, /The person may also build apps here/);

		// Taken off the family's apps service, the next request has no apps section.
		await catalog.mark(null);
		assert.equal(await me.apps.list(), undefined);
	} finally {
		await agent.close();
	}
});

test("the owner's page offers The family's apps service on its endpoint's card, and says whether the account may build there", async () => {
	const { ConnectorsView } = await import("../src/ui/connectors.tsx");
	type Service = NonNullable<import("../src/agent/catalog.ts").AddedRow["appsService"]>;
	const row = (id: string, appsService?: Service) => ({
		id,
		label: id === "apps" ? "Apps" : "Dictionary",
		sentence: "s",
		address: "https://apps.example/me/mcp",
		on: true,
		by: OWNER,
		at: 1,
		...(appsService === undefined ? {} : { appsService }),
		tools: [],
	});
	const page = (appsService: Service) => ({
		sealing: true,
		builtIn: [],
		added: [row("apps", appsService), row("dict")],
		own: [],
	});
	const html = async (appsService: Service, language: "en" | "fr" = "en") =>
		String(await ConnectorsView({ page: page(appsService), language, timeZone: "UTC" })?.toString());
	const off = await html({ marked: false, builds: true });
	assert.match(off, /hx-post="\/connectors\/apps\/apps-service"/);
	assert.doesNotMatch(
		off,
		/hx-post="\/connectors\/dict\/apps-service"/,
		"only the service's endpoint can be the family's",
	);
	assert.doesNotMatch(off, /build/i);
	assert.match(await html({ marked: true, builds: true }), /may build apps here/);
	assert.match(
		await html({ marked: true, builds: false }),
		/may not build apps here, so Mamilou makes none: ask Cliquet/,
	);
	// The service's name is the interface's constant, wherever the copy names it.
	assert.match(await html({ marked: false, builds: true }), /The family(&#39;|')s apps service/);
	assert.match(await html({ marked: true, builds: true }, "fr"), /Le service d’apps de la famille/);

	// Its tools follow the service's: when they were last read, and what the last reading that changed them did.
	assert.doesNotMatch(off, /Tools last read|Last change/, "an endpoint not marked is not followed");
	const followed = {
		marked: true,
		builds: true,
		read: Date.UTC(2026, 11, 8, 3, 0),
		followed: {
			at: Date.UTC(2026, 11, 7, 3, 0),
			changes: { added: ["grant_access"], removed: ["create_token"], changed: ["describe_app"], guidance: true },
		},
	};
	const following = await html(followed);
	assert.match(following, /Its tools follow what Cliquet lists/);
	assert.match(following, /Tools last read: 8 Dec 2026, 03:00\./);
	assert.match(following, /Last change, 7 Dec 2026, 03:00:/);
	assert.match(following, /New: grant_access.*Gone: create_token.*Changed: describe_app.*What it says changed\./s);
	assert.match(await html(followed, "fr"), /Nouveaux : grant_access/);
});

test("a build that publishes a new version of an app that holds data asks first; any other build goes as its mode says", async () => {
	let listed: unknown = {
		apps: [
			{ app: "family/shopping", owner: "family", description: "", roles: ["member"], published: true },
			{ app: "family/draft", owner: "family", description: "", roles: null, published: false },
			{ app: "marie/recipes", owner: "marie", description: "", roles: ["reader"] },
		],
		waiting: [],
	};
	const endpoint = {
		entry: { id: "cliquet" },
		direct: {
			call: async () => ({ content: [], structuredContent: listed }),
			read: async () => ({ contents: [] }),
			list: async () => [],
		},
	};
	const apps = familyApps({
		harness: {} as never,
		context,
		service: () => ({ endpoint }),
		askerOf: async () => "Me",
		now: () => 0,
	});
	const conversation = 1 as never;
	assert.equal(apps.asksWhen("mcp__cliquet__execute"), undefined, "a program over an app goes as its mode says");
	assert.equal(apps.asksWhen("mcp__other__build_app"), undefined, "another server's is not the family's");
	const build = apps.asksWhen("mcp__cliquet__build_app");
	const publish = 'builder.check()\nbuilder.publish("first version")';
	assert.equal(
		await build?.({ app: "shopping", code: "builder.check()" }, conversation, context),
		undefined,
		"a draft goes",
	);
	assert.equal(await build?.({ app: "chores", code: publish }, conversation, context), undefined, "a new app goes");
	assert.equal(
		await build?.({ app: "draft", code: publish }, conversation, context),
		undefined,
		"one never published holds no data",
	);
	assert.equal(await build?.({ app: "shopping", code: publish }, conversation, context), "approvalBecauseNewVersion");
	assert.equal(
		await build?.({ app: "shopping", code: 'p = builder.publish\np("again")' }, conversation, context),
		"approvalBecauseNewVersion",
		"a publish reached another way asks too",
	);
	assert.equal(
		await build?.({ app: "family/shopping", code: publish }, conversation, context),
		"approvalBecauseNewVersion",
		"named with its owner, it is the same app",
	);
	listed = undefined;
	assert.equal(
		await build?.({ app: "chores", code: publish }, conversation, context),
		"approvalBecauseNewVersion",
		"unsure, it asks",
	);
});

test("a call whose condition says why asks first whatever its mode, and its card allows that call only", async () => {
	const { Harness, createRegistry, defineExtension, defineTool } = await import("@earendil-works/pi-durable");
	const { MemoryStorage } = await import("@earendil-works/pi-durable/storage/memory");
	const { obj, str } = await import("@earendil-works/pi-schema");
	const { buildModels } = await import("../src/agent/models.ts");
	const { approvalExtension } = await import("../src/agent/modes.ts");
	const { Allowed } = await import("../src/agent/connectors.ts");
	const ran: string[] = [];
	const publish = defineTool({
		name: "mcp__builder__publish",
		description: "Publish.",
		parameters: obj({ app: str() }, { open: true }),
		execute: async (args) => {
			ran.push(args.app);
			return { output: [{ type: "text", text: `published ${args.app}` }] };
		},
	});
	const registry = createRegistry();
	registry.install(defineExtension({ name: "mcp-builder", tools: [publish] }));
	const harness = await Harness.open(new MemoryStorage(), { models: buildModels().models, registry }, context);
	try {
		const id = await harness.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		const wraps = approvalExtension(
			[publish],
			async () => undefined,
			() => "always",
			() => async (args) =>
				(args as { app: string }).app === "shopping" ? ("approvalBecauseNewVersion" as const) : undefined,
		).wraps;
		const wrap = wraps?.[0];
		assert.ok(wrap !== undefined && "tool" in wrap);
		const wrapped = wrap.wrap(publish);
		const api = (callId: string) =>
			({
				conversationId: id,
				callId,
				commit: (fn: Parameters<typeof harness.commit>[0], ctx: typeof context) => harness.commit(fn, ctx),
			}) as never;
		const run = async (callId: string, app: string) =>
			(await wrapped.execute({ app }, api(callId), context)) as { output?: { text: string }[]; details?: unknown };
		assert.equal((await run("c1", "chores")).output?.[0]?.text, "published chores", "a new app goes");
		const held = await run("c2", "shopping");
		assert.deepEqual(held.details, { approval: true, because: "approvalBecauseNewVersion" });
		assert.match(held.output?.[0]?.text ?? "", /why/);
		assert.equal(
			(await harness.snapshot(Allowed, id, context))?.held?.c2?.auto,
			true,
			"its card allows that call only, never the tool for the rest of the conversation",
		);
		assert.deepEqual(ran, ["chores"]);
	} finally {
		await harness.close(context);
	}
});

test("the apps section says what goes in a note and what in an app, with examples, and the app guide leaves lists to it", async () => {
	const { assistantExtension } = await import("../src/agent/tools.ts");
	const prompt = appsPrompt(undefined);
	assert.match(
		prompt,
		/A list that stands alone is an app, unless it is private\. Boxes inside a text stay in their note/,
	);
	assert.match(prompt, /Read list_apps first: making the same app twice is the likeliest mistake/);
	assert.match(
		prompt,
		/Privacy comes first[^\n]*not even as its name: it is the asker's own note, even when it is a list/,
	);
	assert.ok(
		prompt.indexOf("Privacy comes first") < prompt.indexOf("A list that stands alone"),
		"privacy is said first",
	);
	assert.match(prompt, /A list that stands alone is an app, unless it is private/);
	assert.match(prompt, /In a shared conversation every note is the family's too/);
	assert.match(prompt, /"Let's start a list of Christmas presents for everyone": the asker's own note/);
	assert.match(prompt, /In a scheduled run, with nobody watching, use the apps but make none/);
	assert.match(prompt, /"Add milk and eggs": the shopping app/);
	assert.match(
		prompt,
		/When a note's list moves into an app, move all of it in one program, then archive the note in the same turn\. When the note holds more than the list, take the list out of it instead, and change its summary/,
	);
	assert.match(
		prompt,
		/"Let's keep the seeds to sow in an app": every seed of the garden note's list added in one program/,
	);
	const section = assistantExtension({ timeZone: "Europe/Paris", computer: false }).sections?.find(
		(listed) => listed.key === "app",
	);
	const guide = async (...names: string[]) =>
		String(
			await section?.render({ agent: { extensions: names.map((name) => ({ name })), tools: [] } } as never, context),
		);
	assert.match(await guide(), /a list to tick, such as shopping, packing/, "without the apps, notes keep the lists");
	assert.match(await guide(), /I'm packing tonight/);
	const withApps = await guide("apps");
	assert.match(
		withApps,
		/A list that stands alone is one of the family's apps instead[^"]*unless someone in the family must not see it/,
	);
	assert.doesNotMatch(withApps, /packing tonight|Sort the shopping list/);
});

test("creating an app is a skill offered only with the family's apps, which brings the builder into its conversation", async () => {
	fauxApps.reset();
	const { SKILLS_DIR, loadSkills } = await import("../src/agent/skills.ts");
	const skill = (await loadSkills(SKILLS_DIR)).find((candidate) => candidate.name === "creating-apps");
	assert.equal(skill?.needsApps, true);
	assert.equal(skill?.needsComputer, false);

	const agent = await openAgent();
	try {
		const me = agent.as(OWNER);
		const endpoint = (await (await onlyFauxApps(agent, "Family apps")).state()).appsService;
		assert.ok(endpoint);
		const entriesOf = async (id: Awaited<ReturnType<typeof me.start>>) => {
			const opened = await me.get(id);
			await opened?.waitForIdle(context);
			const view = opened === undefined ? undefined : await viewState(opened, context);
			const said = JSON.stringify(view?.value.entries ?? []);
			view?.dispose();
			return said;
		};

		const conversation = await me.start({ text: "use the creating-apps skill", files: [] }, "apps-skill", "en");
		const said = await entriesOf(conversation);
		assert.match(
			said,
			new RegExp(`mcp__${endpoint}__…, such as mcp__${endpoint}__build_app, are in this conversation`),
		);
		const added = (JSON.parse(said) as { model?: { toolsAdded?: { name: string }[] }[] }[]).flatMap((entry) =>
			(entry.model ?? []).flatMap((message) => (message.toolsAdded ?? []).map((tool) => tool.name)),
		);
		assert.ok(added.includes(`mcp__${endpoint}__build_app`), "its tools join the next request");
		assert.ok(!added.includes(`mcp__${endpoint}__create_token`), "never what hands out access");
		const other = await me.start({ text: "hello", files: [] }, "apps-other", "en");
		assert.doesNotMatch(await entriesOf(other), /build_app/, "elsewhere it is not");

		// The owner set build_app to Never: the skill says no app can be made, and brings nothing.
		const catalog = me.catalog;
		assert.ok(catalog);
		await catalog.update(endpoint, { modes: { build_app: "never" } });
		const barred = await me.start({ text: "use the creating-apps skill", files: [] }, "apps-skill-never", "en");
		const refused = await entriesOf(barred);
		assert.match(refused, /turned Cliquet's build_app off on the connectors page/);
		assert.doesNotMatch(refused, new RegExp(`"name":"mcp__${endpoint}__build_app"`));
	} finally {
		await agent.close();
	}
});

test("a screens' page that names another host's scripts is refused, and a bundled one keeps its own words as text", async () => {
	const { loadsFromElsewhere } = await import("../src/agent/screens.ts");
	const { DEV_RENDERER_HTML } = await import("../src/agent/dev-apps.ts");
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

test("a screen's call keeps that it showed one, never the screen, and the answer shows a chip that opens it", async () => {
	const { callStates, isScreen, isStep } = await import("../src/agent/steps.ts");
	const { Entries } = await import("../src/ui/chat.tsx");
	const tools = await fauxApps.connection().listTools();
	const server = storedMcpServer(
		{
			name: "cliquet",
			url: DEV_APPS_ENDPOINT,
			screens: true,
			connect: async () => fauxApps.connection(),
		},
		{ tools },
		"Cliquet.",
	);
	const show = server.extension.tools?.find((tool) => tool.name === "mcp__cliquet__show_app");
	const result = await show?.execute({ app: "family/shopping" }, { conversationId: 3 } as never, context);
	assert.deepEqual(result?.details, { server: "cliquet", tool: "show_app", screen: true });
	assert.doesNotMatch(JSON.stringify(result), /bread/, "the screen's data stays out of the transcript");
	await server.close();

	const call = {
		type: "toolCall" as const,
		id: "call-1",
		name: "mcp__cliquet__show_app",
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
	const labels = { [call.name]: { en: "Cliquet · show app", fr: "Cliquet · show app", byArguments: true as const } };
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
	assert.match(html, />Shopping · by aisle</);
	assert.match(html, /href="\/apps\/family\/shopping"/, "without the panel, the app's page, on its own first screen");
});

test("the Apps page lists the apps and a share that waits, which a person accepts; a hidden app leaves the list and the prompt", async () => {
	fauxApps.reset();
	const { createApp } = await import("../src/server/app.tsx");
	const agent = await openAgent();
	const app = createApp(agent);
	const get = async (path: string) => (await app.fetch(new Request(`http://localhost${path}`))).text();
	const post = async (path: string, body: Record<string, string>) =>
		(
			await app.fetch(
				new Request(`http://localhost${path}`, {
					method: "POST",
					headers: { "hx-request": "true" },
					body: new URLSearchParams(body),
				}),
			)
		).text();
	try {
		await agent.as(OWNER).catalog?.mark(null);
		assert.equal(
			(await app.fetch(new Request("http://localhost/apps"))).status,
			404,
			"no Apps page without the service",
		);
		assert.doesNotMatch(await get("/notes"), /href="\/apps"/, "nor its row in the sidebar");
		await onlyFauxApps(agent, "Apps page");

		const page = await get("/apps");
		assert.match(page, /<a href="\/apps" aria-current="page">/, "its row in the sidebar");
		assert.match(page, /href="\/apps\/family\/shopping"/);
		assert.match(page, /The shopping list: what to buy, ticked once bought\./);
		assert.match(page, /marie\/recipes/);
		assert.match(page, /marie shares it, as reader\./);
		assert.match(page, /hx-post="\/apps\/shares"[^>]*marie\/recipes|marie\/recipes[^<]*<\/span>/);
		assert.match(page, />Accept</);
		assert.doesNotMatch(page, /New app/i, "there is no New app: Mamilou makes them");
		assert.match(page, /id="app-delete-dialog"/);

		const accepted = await post("/apps/shares", { app: "marie/recipes" });
		assert.match(accepted, /href="\/apps\/marie\/recipes"/);
		assert.doesNotMatch(accepted, />Accept</, "nothing waits any more");
		assert.ok(fauxApps.calls.some((call) => call.tool === "accept_share"));

		const hidden = await post("/apps/hide", { app: "family/shopping", hidden: "on" });
		assert.match(hidden, /Hidden from Mamilou \(1\)/);
		assert.doesNotMatch(appsPrompt(await agent.as(OWNER).apps.kept()), /family\/shopping/);
		await post("/apps/hide", { app: "family/shopping", hidden: "off" });
		assert.match(appsPrompt(await agent.as(OWNER).apps.kept()), /family\/shopping/);

		const refused = await post("/apps/delete", { app: "marie/recipes", confirm: "recipes" });
		assert.match(refused, /Only the family(&#39;|')s own apps can be deleted here/);
		assert.match(
			await post("/apps/delete", { app: "family/shopping", confirm: "nope" }),
			/That isn(&#39;|')t the app(&#39;|')s name, shopping: nothing was deleted\./,
		);
		const deleted = await post("/apps/delete", { app: "family/shopping", confirm: "shopping" });
		assert.doesNotMatch(deleted, /href="\/apps\/family\/shopping"/);
		assert.deepEqual(fauxApps.calls.findLast((call) => call.tool === "delete_app")?.args, {
			app: "family/shopping",
			confirm: "shopping",
		});
	} finally {
		await agent.close();
	}
});

test("an app's page is its screen alone, as the app opens it, drawn as the first of the family's roles in it", async () => {
	fauxApps.reset();
	fauxApps.add("family/accounts", {
		description: "The household's accounts.",
		roles: ["owner", "reader"],
		items: [{ item: "rent", done: false }],
	});
	const { createApp } = await import("../src/server/app.tsx");
	const agent = await openAgent();
	const app = createApp(agent);
	const get = async (path: string) => app.fetch(new Request(`http://localhost${path}`));
	try {
		await onlyFauxApps(agent, "Two roles");
		await (await get("/apps")).text();

		const before = fauxApps.calls.length;
		const page = await (await get("/apps/family/accounts")).text();
		assert.match(page, /data-screen-src="\/apps\/family\/accounts\/screens"/, "no view or role named: the app's own");
		assert.match(page, /data-screen-call="\/apps\/family\/accounts\/call"/);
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

		const screen = await (await get("/apps/family/accounts/screens")).json();
		assert.ok(screen.renderer, `the screen is drawn: ${JSON.stringify(screen)}`);
		const shown = fauxApps.calls.at(-1);
		assert.equal(shown?.tool, "show_app");
		assert.equal(shown?.args.role, "owner", "as the first role, since the service refuses a call without one");
		assert.equal(shown?.args.view, undefined, "on the view the app opens on");
		const named = await (await get("/apps/family/accounts/screens/list")).json();
		assert.ok(named.renderer, "a view named, as a screen's layout reads it, is drawn too");
		assert.equal(fauxApps.calls.at(-1)?.args.view, "list");
	} finally {
		await agent.close();
	}
});

test("a role chosen inside an app's screen stays across a tap and the read after it, only one the family holds", async () => {
	fauxApps.reset();
	fauxApps.add("family/accounts", {
		description: "The household's accounts.",
		roles: ["owner", "reader"],
		items: [{ item: "rent", done: false }],
	});
	const { createApp } = await import("../src/server/app.tsx");
	const agent = await openAgent();
	const app = createApp(agent);
	const get = async (path: string) => app.fetch(new Request(`http://localhost${path}`));
	const tap = (body: unknown) =>
		app.fetch(
			new Request("http://localhost/apps/family/accounts/call", {
				method: "POST",
				headers: { "hx-request": "true", "content-type": "application/json" },
				body: JSON.stringify(body),
			}),
		);
	type Shown = { result: { structuredContent: { relay: { fixed: Record<string, unknown> } } } };
	const read = async (layout: unknown) =>
		(await (
			await get(`/apps/family/accounts/screens?layout=${encodeURIComponent(JSON.stringify(layout))}`)
		).json()) as Shown;
	try {
		await onlyFauxApps(agent, "Roles");
		await agent.as(OWNER).apps.list();

		// The person changes role inside the screen: a call of kind view as that role, which the module keeps.
		const chosen = await tap({
			name: "screen_call",
			arguments: { app: "family/accounts", role: "reader", kind: "view", name: "list", arguments: {} },
		});
		assert.equal(chosen.status, 200);
		// A tap, then the read after it, with the layout the module kept.
		await tap({
			name: "screen_call",
			arguments: { app: "family/accounts", role: "reader", kind: "query", name: "items", arguments: {} },
		});
		const again = await read({ view: "list", arguments: {}, role: "reader" });
		assert.equal(fauxApps.calls.at(-1)?.args.role, "reader", "read again as the role chosen");
		assert.equal(again.result.structuredContent.relay.fixed.role, "reader", "so its next taps go as that role too");

		const stranger = await read({ view: "list", arguments: {}, role: "admin" });
		assert.equal(fauxApps.calls.at(-1)?.args.role, "owner", "a role the family does not hold is not asked for");
		assert.equal(stranger.result.structuredContent.relay.fixed.role, "owner");
	} finally {
		await agent.close();
	}
});

test("a screen opens from its chip with the stand-in renderer, and its button's tap is made as the family's account through the screen's relay", async () => {
	fauxApps.reset();
	const { createApp } = await import("../src/server/app.tsx");
	const { SCREEN_PAGE_POLICY } = await import("../src/agent/screens.ts");
	const { DEV_RENDERER_HTML } = await import("../src/agent/dev-apps.ts");
	// The page's module, as the browser loads it: plain JavaScript, typed here for what the test calls.
	type Host = { receive(message: unknown): void };
	const { screenHost } = (await import(new URL("../public/app/mcp-apps.js", import.meta.url).href)) as {
		screenHost(options: Record<string, unknown>): Host;
	};
	const agent = await openAgent();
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
		await onlyFauxApps(agent, "Screens");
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

		// Its button: the tap goes through the app's route to the screen's relay, as the family's account.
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

		// Its links open a web or mail address in a new tab, and nothing else; what it tells the model is taken.
		host.receive({ jsonrpc: "2.0", id: 4, method: "ui/open-link", params: { url: "https://elsewhere.example" } });
		assert.deepEqual((await answered(4))?.result, {});
		host.receive({ jsonrpc: "2.0", id: 6, method: "ui/open-link", params: { url: "javascript:alert(1)" } });
		assert.equal((await answered(6))?.error?.code, -32000);
		assert.deepEqual(opens, ["https://elsewhere.example/"], "javascript: would run in the page");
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

test("the list kept says it may be out of date for as long as the last read of it failed", async () => {
	let down = true;
	const endpoint = {
		entry: { id: "apps" },
		direct: {
			call: async () => {
				if (down) {
					throw new Error("unreachable");
				}
				return { content: [], structuredContent: { apps: [], waiting: [] } };
			},
			read: async () => ({ contents: [] }),
			list: async () => [],
		},
	};
	const apps = familyApps({
		harness: { snapshot: async () => undefined } as never,
		context,
		service: () => ({ endpoint }),
		askerOf: async () => "Me",
		now: () => 0,
	});
	assert.equal(apps.reachable(), true, "until a read fails, nothing says otherwise");
	assert.equal(await apps.refresh(), undefined);
	assert.equal(apps.reachable(), false, "so a page drawn from the kept list says so, its stream too");
	down = false;
	assert.ok(await apps.refresh());
	assert.equal(apps.reachable(), true);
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
test("a screen is drawn with the page the endpoint names now, not the one the owner reviewed, and only that page and the one before are kept", async () => {
	const { Harness, createRegistry } = await import("@earendil-works/pi-durable");
	const { MemoryStorage } = await import("@earendil-works/pi-durable/storage/memory");
	const { buildModels } = await import("../src/agent/models.ts");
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
		entry: {
			id: "cliquet",
			tools: [
				{
					name: "show_app",
					description: "s",
					inputSchema: {},
					mode: "always" as const,
					resourceUri: "ui://s/screen-old.html",
				},
			],
		},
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
		const apps = familyApps({
			harness,
			context,
			service: () => ({ endpoint: installed }),
			askerOf: async () => "Me",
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
		const first = await apps.screen(call);
		assert.ok("renderer" in first, JSON.stringify(first));
		assert.deepEqual(
			read,
			["ui://s/screen-new.html"],
			"the page the endpoint names now, though the review kept another",
		);
		await apps.screen(call);
		assert.equal(lists, 1, "the endpoint is asked once a minute at most");

		// A new version of the service names a new page: the next screen after a minute is drawn with it.
		listed = "ui://s/screen-newer-page.html";
		now += 61_000;
		const second = await apps.screen(call);
		assert.ok("renderer" in second && "renderer" in first && second.renderer !== first.renderer);
		assert.deepEqual(read.at(-1), "ui://s/screen-newer-page.html");
		const third = "ui://s/screen-the-third-page.html";
		listed = third;
		now += 61_000;
		const latest = await apps.screen(call);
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
		assert.ok("renderer" in (await apps.screen(call)));
		await apps.screen(call);
		assert.equal(read.length, reads, "the page last read is kept");
		assert.equal(lists, listings + 1, "a failed listing is not asked again at every screen");

		// A page named by an address too long to be one is not taken.
		down = false;
		listed = `ui://s/${"x".repeat(5000)}.html`;
		now += 61_000;
		await apps.screen(call);
		assert.equal(read.length, reads);

		// The endpoint built again, its tools followed: the old connection is closed, and the new one is asked.
		const rebuilt = "ui://s/screen-after-a-rebuild.html";
		installed = { ...endpoint, direct: { ...endpoint.direct, list: async () => [tool(rebuilt)] } };
		endpoint.direct.list = async () => {
			throw new Error("The cliquet MCP server is closed.");
		};
		now += 61_000;
		assert.ok("renderer" in (await apps.screen(call)));
		assert.equal(read.at(-1), rebuilt, "the page the endpoint built again names");
	} finally {
		await harness.close(context);
	}
});

test("a screens' page that loads its code from elsewhere is refused once, and its screens become a line with the service's own page", async () => {
	const { Harness, createRegistry } = await import("@earendil-works/pi-durable");
	const { MemoryStorage } = await import("@earendil-works/pi-durable/storage/memory");
	const { buildModels } = await import("../src/agent/models.ts");
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	let reads = 0;
	let shows = 0;
	const endpoint = {
		entry: {
			id: "cliquet",
			tools: [
				{ name: "show_app", description: "s", inputSchema: {}, mode: "always" as const, resourceUri: "ui://x/r.html" },
			],
		},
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
		const apps = familyApps({
			harness,
			context,
			service: () => ({ endpoint }),
			askerOf: async () => "Me",
			now: () => 0,
			store: { put: async () => ({ sha: "0".repeat(64), size: 0 }), size: async () => undefined },
		});
		await apps.refresh();
		const call = { app: "family/shopping", view: "list" };
		assert.deepEqual(await apps.screen(call), {
			fallback: "outside",
			link: "https://s.example/apps/family/shopping",
		});
		await apps.screen(call);
		assert.equal(reads, 1, "the page is refused once, by its name, and not read again");
		assert.equal(shows, 0, "no screen is laid out that could not be drawn");
		assert.deepEqual(await apps.renderers(), [], "nothing of it is kept but the refusal");
	} finally {
		await harness.close(context);
	}
});

/** Waits up to ten seconds for `check` to hold. */
async function until(check: () => Promise<boolean> | boolean, what: string) {
	const deadline = Date.now() + 10_000;
	while (!(await check())) {
		assert.ok(Date.now() < deadline, `${what} within 10 s`);
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

test("a shared conversation and a scheduled run use the family's apps as a private one does, each program saying who asked", async () => {
	fauxApps.reset();
	const agent = await openAgent();
	try {
		await onlyFauxApps(agent, "Everywhere");
		const me = agent.as(OWNER);
		const marie = agent.as("marie@localhost");
		const writes = () => fauxApps.calls.filter((call) => call.tool === "execute");

		// Shared with the family, someone else writes in it: the remark is theirs, and the section is there.
		const shared = await me.start({ text: "hello", files: [] }, "apps-shared-hello", "en");
		await (await me.get(shared))?.waitForIdle(context);
		await me.share(shared, true);
		const conversation = await marie.get(shared);
		assert.ok(conversation, "the family reads it");
		await marie.send(conversation, { text: "add eggs to the shopping app", files: [] }, "apps-shared-eggs", "en");
		await conversation.waitForIdle(context);
		assert.deepEqual(writes().at(-1)?.args, {
			app: "shopping",
			code: 'app.add_item(item="eggs")',
			remark: "asked by Marie",
		});
		const view = await viewState(conversation, context);
		const prompt = JSON.stringify(view.value.entries.filter((entry) => entry.kind === "pi.system"));
		view.dispose();
		assert.match(prompt, /family\/shopping: The shopping list/, "the shared conversation's prompt has the apps");

		// A scheduled run, with nobody watching: its writes say it was a scheduled task, for whom.
		const proposing = await me.start(
			{ text: "schedule: add milk to the shopping app", files: [] },
			"apps-schedule",
			"en",
		);
		await until(async () => (await me.list("en")).find((chat) => chat.id === proposing)?.waiting === true, "the card");
		const card = await me.get(proposing);
		assert.ok(card);
		const call = (await card.entries({}, 50, undefined, context)).items
			.flatMap((entry) => entry.model ?? [])
			.flatMap((message) => (message.role === "assistant" ? message.content : []))
			.find((part) => part.type === "toolCall" && part.name === "schedule_propose");
		assert.ok(call?.type === "toolCall");
		assert.equal(await me.decideSchedule(card, call.id, true, false, "en"), "sent");
		await until(
			async () => (await me.schedules.list()).some((item) => item.schedule.prompt === "add milk to the shopping app"),
			"the schedule",
		);
		const schedule = (await me.schedules.list()).find(
			(item) => item.schedule.prompt === "add milk to the shopping app",
		);
		assert.ok(schedule);
		await me.schedules.runNow(schedule.schedule.id);
		await until(() => writes().some((write) => String(write.args.code).includes("milk")), "the run's program");
		assert.equal(writes().at(-1)?.args.remark, "asked by Me, in a scheduled task");
	} finally {
		await agent.close();
	}
});

test("one transaction per app for the whole family: the model lists one that is open, and asks before it touches it", () => {
	const prompt = appsPrompt(undefined);
	assert.match(prompt, /An app has one open transaction for the whole family/);
	assert.match(prompt, /it may be another conversation's: see what it holds, tell the person, and ask before/);
});

test("a remark keeps only what the service reads as printable, an emoji's joiner out, and is cut by code points", () => {
	assert.equal(remarkFor("Léa 👩‍🎨"), "asked by Léa 👩🎨");
	assert.equal(remarkFor("Ann \tBee Cee"), "asked by Ann Bee Cee");
	assert.equal(remarkFor("​"), "asked by someone in the family");
	const long = remarkFor("😀".repeat(300));
	assert.equal([...long].length, 200, "two hundred code points, as the service counts");
	assert.doesNotMatch(long, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/, "no half of a surrogate pair");
});

test("a page's other letters never shift the check off its tags", async () => {
	const { loadsFromElsewhere } = await import("../src/agent/screens.ts");
	const page = `<script>${'"İ"'.repeat(20)}</script><script>var s='<script src="https://x/y.js"></'+'script>'</script>`;
	assert.equal(loadsFromElsewhere(page), false);
	assert.equal(loadsFromElsewhere(`<SCRIPT SRC="https://x/y.js"></SCRIPT>`), true, "tags in capitals count");
});

test("a read of the list asked while another runs waits for the next one, which sees the change made meanwhile", async () => {
	const { Harness, createRegistry } = await import("@earendil-works/pi-durable");
	const { MemoryStorage } = await import("@earendil-works/pi-durable/storage/memory");
	const { buildModels } = await import("../src/agent/models.ts");
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	let waiting = [{ app: "marie/recipes", owner: "marie", role: "reader" }];
	let release: () => void = () => undefined;
	let reads = 0;
	const endpoint = {
		entry: { id: "cliquet" },
		direct: {
			call: async () => {
				reads += 1;
				const answer = { content: [], structuredContent: { apps: [], waiting } };
				if (reads === 1) {
					await new Promise<void>((resolve) => {
						release = resolve;
					});
				}
				return answer;
			},
			read: async () => ({ contents: [] }),
			list: async () => [],
		},
	};
	try {
		const apps = familyApps({
			harness,
			context,
			service: () => ({ endpoint }),
			askerOf: async () => "Me",
			now: () => 0,
		});
		const first = apps.refresh();
		await new Promise((resolve) => setTimeout(resolve, 10));
		// The share is accepted while the first read runs: a read asked now must not answer the list from before.
		waiting = [];
		const after = apps.refresh();
		const alsoAfter = apps.refresh();
		release();
		assert.equal((await first)?.waiting.length, 1);
		assert.deepEqual((await after)?.waiting, []);
		assert.equal(await alsoAfter, await after, "those who came meanwhile share one read");
		assert.equal(reads, 2);
	} finally {
		await harness.close(context);
	}
});

test("a scheduled run that loads the creating-apps skill is told to make no app, and never gets the builder", async () => {
	fauxApps.reset();
	const agent = await openAgent();
	try {
		const endpoint = (await (await onlyFauxApps(agent, "Runs")).state()).appsService;
		assert.ok(endpoint);
		const me = agent.as(OWNER);
		const proposing = await me.start(
			{ text: "schedule: use the creating-apps skill", files: [] },
			"apps-schedule-skill",
			"en",
		);
		await until(async () => (await me.list("en")).find((chat) => chat.id === proposing)?.waiting === true, "the card");
		const card = await me.get(proposing);
		assert.ok(card);
		const call = (await card.entries({}, 50, undefined, context)).items
			.flatMap((entry) => entry.model ?? [])
			.flatMap((message) => (message.role === "assistant" ? message.content : []))
			.find((part) => part.type === "toolCall" && part.name === "schedule_propose");
		assert.ok(call?.type === "toolCall");
		assert.equal(await me.decideSchedule(card, call.id, true, false, "en"), "sent");
		const scheduled = async () =>
			(await me.schedules.list()).find((item) => item.schedule.prompt === "use the creating-apps skill");
		await until(async () => (await scheduled()) !== undefined, "the schedule");
		const schedule = await scheduled();
		assert.ok(schedule);
		await me.schedules.runNow(schedule.schedule.id);
		let said = "";
		await until(async () => {
			for (const chat of await me.list("en")) {
				const opened = chat.id === proposing ? undefined : await me.get(chat.id);
				const view = opened === undefined ? undefined : await viewState(opened, context);
				const text = JSON.stringify(view?.value.entries ?? []);
				view?.dispose();
				if (text.includes("scheduled run, with nobody watching")) {
					said = text;
					return true;
				}
			}
			return false;
		}, "the run's refusal");
		assert.doesNotMatch(said, new RegExp(`mcp__${endpoint}__build_app`), "the builder never joins a run");
		assert.doesNotMatch(said, /The person may also build apps here/, "nor does its guidance");
	} finally {
		await agent.close();
	}
});

test("a catalog read from Cliquet's first version still opens, and reading its endpoint again brings its tools now", async () => {
	fauxApps.reset();
	let agent = await openAgent();
	let endpoint: string | undefined;
	let builder: string | undefined;
	try {
		const catalog = await onlyFauxApps(agent, "Upgrade");
		endpoint = (await catalog.state()).appsService;
		assert.ok(endpoint);
		// As a deployment from then holds it: the endpoint marked with the first version's tools, and its builder beside it.
		fauxApps.asFirstVersion(true);
		await catalog.confirm(OWNER, await catalog.reread(OWNER, endpoint), { modes: {}, sentence: "yours" });
		builder = await catalog.confirm(
			OWNER,
			await catalog.propose(OWNER, {
				label: "Family builder",
				sentence: "s",
				address: "https://faux.invalid/apps/builder/mcp",
			}),
			{ modes: {}, sentence: "yours" },
		);
		const before = await catalog.state();
		assert.equal(before.appsService, endpoint);
		assert.ok(before.entries[endpoint]?.tools.some((tool) => tool.name === "list_my_apps"));
	} finally {
		await agent.close();
	}

	// The service is Cliquet now, and the app starts again on that catalog.
	fauxApps.asFirstVersion(false);
	agent = await openAgent();
	try {
		const { createApp } = await import("../src/server/app.tsx");
		const app = createApp(agent);
		const get = async (path: string) => app.fetch(new Request(`http://localhost${path}`));
		assert.equal((await get("/connectors")).status, 200, "the connectors page opens");
		assert.equal((await get("/apps")).status, 200, "the Apps page opens");
		const me = agent.as(OWNER);
		assert.ok(
			(await me.apps.list())?.data.apps.some((row) => row.app === "family/shopping"),
			"the list is read",
		);
		const catalog = me.catalog;
		assert.ok(catalog && endpoint && builder);

		// What the owner does after Cliquet's change to one endpoint: read the endpoint again, then remove the builder, which is gone.
		await catalog.confirm(OWNER, await catalog.reread(OWNER, endpoint), { modes: {}, sentence: "yours" });
		await assert.rejects(catalog.reread(OWNER, builder), "the first version's builder cannot be read again");
		await catalog.remove(builder);
		const after = await catalog.state();
		assert.equal(after.appsService, endpoint, "it stays the family's apps service");
		const modes = Object.fromEntries((after.entries[endpoint]?.tools ?? []).map((tool) => [tool.name, tool.mode]));
		assert.equal(modes.execute, "always");
		assert.equal(modes.build_app, "always");
		assert.equal(modes.create_token, "never");
		assert.equal(modes.list_my_apps, undefined, "the first version's tools are gone");
		assert.equal(familyAppsService(after)?.builds, true);
		assert.equal((await get("/connectors")).status, 200);

		const conversation = await me.start({ text: "use the creating-apps skill", files: [] }, "apps-upgraded", "en");
		const opened = await me.get(conversation);
		await opened?.waitForIdle(context);
		const view = opened === undefined ? undefined : await viewState(opened, context);
		const said = JSON.stringify(view?.value.entries ?? []);
		view?.dispose();
		assert.match(said, new RegExp(`"name":"mcp__${endpoint}__build_app"`), "the builder comes with the skill");
	} finally {
		await agent.close();
	}
});

test("the family's apps service follows the tools its endpoint lists now: new words with the owner's mode, a new tool on the service's, a dropped one gone, and the next request carries them", async () => {
	fauxApps.reset();
	const agent = await openAgent();
	try {
		const me = agent.as(OWNER);
		const catalog = await onlyFauxApps(agent, "Following");
		const id = (await catalog.state()).appsService;
		assert.ok(id);
		await catalog.update(id, { modes: { describe_app: "ask" } });
		await catalog.follow();
		const unchanged = (await catalog.state()).entries[id];
		assert.equal(unchanged?.followed, undefined, "nothing is stored when nothing changed");

		// A new version of the service: describe_app takes a new argument, a tool comes, another goes.
		fauxApps.upgrade({
			tools: (tools) => [
				...tools
					.filter((tool) => tool.name !== "create_token")
					.map((tool) =>
						tool.name === "describe_app"
							? {
									...tool,
									description: "Describe one app, with every function when asked.",
									inputSchema: {
										...tool.inputSchema,
										properties: {
											...(tool.inputSchema.properties as object),
											detail: { type: "boolean", description: "Whether to give every function's arguments." },
										},
									},
								}
							: tool,
					),
				{ name: "grant_access", description: "Give someone the family's account.", inputSchema: { type: "object" } },
			],
		});
		// The Apps page opening reads them, as the start and the night do.
		await me.apps.list();
		await catalog.follow();
		const entry = (await catalog.state()).entries[id];
		const tool = (name: string) => entry?.tools.find((listed) => listed.name === name);
		assert.equal(tool("describe_app")?.description, "Describe one app, with every function when asked.");
		assert.equal(tool("describe_app")?.mode, "ask", "the owner's mode stays");
		assert.equal(tool("grant_access")?.mode, "never", "a tool the service's table does not know is Never");
		assert.equal(tool("create_token"), undefined, "a tool the service dropped goes");
		assert.deepEqual(entry?.followed?.changes, {
			added: ["grant_access"],
			removed: ["create_token"],
			changed: ["describe_app"],
			guidance: false,
		});
		const row = (await catalog.page()).added.find((added) => added.id === id);
		assert.ok(row?.appsService?.read !== undefined, "the card says when its tools were read");
		assert.deepEqual(row?.appsService?.followed, entry?.followed);

		// A conversation's request has the new schema, and no tool that went.
		const conversation = await me.start({ text: "add milk to the shopping app", files: [] }, "apps-followed", "en");
		const opened = await me.get(conversation);
		await opened?.waitForIdle(context);
		const view = opened === undefined ? undefined : await viewState(opened, context);
		const said = JSON.stringify(view?.value.entries ?? []);
		view?.dispose();
		assert.match(said, /Whether to give every function's arguments\./);
		assert.doesNotMatch(said, new RegExp(`mcp__${id}__create_token`));
		assert.doesNotMatch(said, new RegExp(`mcp__${id}__grant_access`), "a Never tool is never offered");
		assert.equal(fauxApps.calls.find((call) => call.tool === "execute")?.args.remark, "asked by Me", "it still works");
	} finally {
		fauxApps.reset();
		await agent.close();
	}
});

test("a call under way on the family's endpoint finishes across a reading of its tools that builds it again", async () => {
	fauxApps.reset();
	const agent = await openAgent();
	try {
		const me = agent.as(OWNER);
		const catalog = await onlyFauxApps(agent, "In flight");
		await catalog.follow();
		fauxApps.upgrade({
			tools: (tools) =>
				tools.map((tool) => (tool.name === "describe_app" ? { ...tool, description: "Describe an app, anew." } : tool)),
		});
		// The Apps page reads the list while its opening reads the tools, which changed: the endpoint is built again.
		const release = fauxApps.hold("list_apps");
		const listing = me.apps.list();
		await until(() => fauxApps.calls.some((call) => call.tool === "list_apps"), "the list is asked for");
		await catalog.follow();
		const id = (await catalog.state()).appsService ?? "";
		assert.ok((await catalog.state()).entries[id]?.followed, "the tools changed, and the endpoint was built again");
		release();
		const listed = await listing;
		assert.equal(listed?.read, true, "the list asked of the old connection is answered");
		assert.ok(listed?.data.apps.some((row) => row.app === "family/shopping"));
	} finally {
		fauxApps.reset();
		await agent.close();
	}
});

test("a conversation whose call names a tool the service dropped is told the tools changed, and its very next step has them as read again", async () => {
	fauxApps.reset();
	const agent = await openAgent();
	try {
		const me = agent.as(OWNER);
		const catalog = await onlyFauxApps(agent, "Renamed");
		const id = (await catalog.state()).appsService;
		assert.ok(id);
		await catalog.follow();
		// A new version of the service: a tool goes, and another has new words. The catalog still offers the old ones, and
		// listing the new ones takes a moment, longer than the model's next step would wait for.
		fauxApps.upgrade({
			listsAfterMs: 300,
			tools: (tools) =>
				tools
					.filter((tool) => tool.name !== "ask_for_app_file")
					.map((tool) =>
						tool.name === "describe_app" ? { ...tool, description: "Describe an app, as the new version does." } : tool,
					),
		});
		const conversation = await me.start(
			{ text: "send a file to add_item in the shopping app", files: [] },
			"apps-tool-gone",
			"en",
		);
		const opened = await me.get(conversation);
		assert.ok(opened);
		await opened.waitForIdle(context);
		const read = async () => {
			const view = await viewState(opened, context);
			const said = JSON.stringify(view.value.entries);
			view.dispose();
			return said;
		};
		assert.ok(
			fauxApps.calls.some((call) => call.tool === "ask_for_app_file"),
			"the old tool was called",
		);
		const answered = await read();
		assert.match(
			answered,
			/Cliquet answered, but it no longer has the tool ask_for_app_file: its tools changed, and were read again/,
		);
		assert.doesNotMatch(answered, /Unknown tool: 'ask_for_app_file'/);
		assert.ok(
			(await catalog.state()).entries[id]?.followed?.changes.removed.includes("ask_for_app_file"),
			"the tools were read again before the call answered",
		);
		// The step after the call, in the same turn, was asked with the tools as read again: only it can have their words.
		assert.match(answered, /Describe an app, as the new version does\./, "the turn's next step has the new words");

		await me.send(opened, { text: "add jam to the shopping app", files: [] }, "apps-tool-gone-next", "en");
		await opened.waitForIdle(context);
		assert.equal(fauxApps.calls.at(-1)?.args.code, 'app.add_item(item="jam")', "and the app works");
	} finally {
		fauxApps.reset();
		await agent.close();
	}
});
