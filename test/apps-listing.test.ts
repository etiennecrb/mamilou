// The family's apps service while the app runs: its tools read again as they change, its token minted again when
// refused, and a service that cannot be reached at the start.
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { type CallToolResult, McpError, McpHttpError } from "@earendil-works/pi-mcp";
import { context, openAgent } from "../src/agent/agent.ts";
import { DEV_APPS_ENDPOINT, devCliquet, fauxApps } from "../src/agent/dev-apps.ts";
import { appsExtension, appsUnreachablePrompt } from "../src/extensions/cliquet-apps/apps-prompt.ts";
import { FAMILY_APPS } from "../src/extensions/cliquet-apps/apps-service.ts";
import { viewState } from "../src/extensions/conversations/transcript.ts";
import { APPS_SERVICE } from "../src/i18n.ts";
import { storedMcpServer } from "../src/shared/mcp.ts";
import { appsOver, family, OWNER, openApps, upgrade } from "./apps-fixture.ts";
import { until } from "./until.ts";

test("a call naming a tool the service no longer has reads its tools again once a minute, waits for them, and says so; only no answer at all says the service could not be reached", async () => {
	let clock = 0;
	let follows = 0;
	/** What a reading of the tools waits on, when a test holds it. */
	let reading: Promise<void> | undefined;
	const apps = appsOver({
		service: () => undefined,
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
	let release: () => void = () => undefined;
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

/** The modes of the family's apps service's tools the owner's page lists now, by the name the model calls them. */
async function familyModes(agent: Awaited<ReturnType<typeof openApps>>): Promise<Record<string, string>> {
	const page = await agent.as(OWNER).catalog?.page();
	const row = page?.builtIn.find((listed) => listed.connector.id === FAMILY_APPS);
	return Object.fromEntries((row?.tools ?? []).map((tool) => [tool.name, tool.mode]));
}

test("the family's apps service's tools follow what it lists now: new words with the owner's mode, a new tool on Never, a dropped one gone, and the next request carries them", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const me = agent.as(OWNER);
		await me.catalog?.setMode(family("describe_app"), "ask");
		upgrade({ added: "grant_access", removed: "create_token" });
		// The Apps page opening lists them again, as the start, the night and a call of a gone tool do.
		await me.apps.list();
		await until(async () => (await familyModes(agent))[family("grant_access")] !== undefined, "the new tool");
		const modes = await familyModes(agent);
		assert.equal(modes[family("describe_app")], "ask", "the owner's mode stays");
		assert.equal(modes[family("grant_access")], "never", "a tool the service's table does not know is Never");
		assert.equal(modes[family("create_token")], undefined, "a tool the service dropped goes");

		// A conversation's request has the new schema, and no tool that went.
		const conversation = await me.start({ text: "add milk to the shopping app", files: [] }, "apps-followed", "en");
		const opened = await me.get(conversation);
		await opened?.waitForIdle(context);
		const view = opened === undefined ? undefined : await viewState(opened, context);
		const said = JSON.stringify(view?.value.entries ?? []);
		view?.dispose();
		assert.match(said, /Whether to give every function's arguments\./);
		assert.doesNotMatch(said, /mcp__family_apps__create_token/);
		assert.doesNotMatch(said, /mcp__family_apps__grant_access/, "a Never tool is never offered");
		assert.ok(
			fauxApps.calls.some((call) => call.tool === "execute"),
			"it still works",
		);
	} finally {
		fauxApps.reset();
		await agent.close();
	}
});

test("a token Cliquet refuses is minted again, and the call it refused goes through with the new one", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const me = agent.as(OWNER);
		assert.equal((await me.apps.list())?.read, true);
		// As after a dev restart: the faux Cliquet forgot every token, the family's among them.
		fauxApps.reset();
		const listed = await me.apps.list();
		assert.equal(listed?.read, true, "read with a token minted again");
		assert.ok(listed?.view.family.some((row) => row.app === "family/shopping"));
	} finally {
		await agent.close();
	}
});

test("a Cliquet that cannot be reached at the start leaves the family's apps there, listed once the Apps page opens", async () => {
	fauxApps.reset();
	const setup = devCliquet();
	const reach = setup.connect;
	assert.ok(reach);
	let refusals = 1;
	const agent = await openAgent(undefined, undefined, undefined, {
		...setup,
		connect: async (url, headers) => {
			if (refusals > 0) {
				refusals -= 1;
				throw new TypeError("fetch failed");
			}
			return reach(url, headers);
		},
		// Not listed again on its own before the page opens.
		retryMs: 60_000,
	});
	try {
		assert.equal(agent.appsOn(), true, "the Apps page is there all the same");
		assert.deepEqual(await familyModes(agent), {}, "with no tool yet");
		const listed = await agent.as(OWNER).apps.list();
		assert.equal(listed?.read, true, "its opening lists the service first, then reads the list");
		assert.equal((await familyModes(agent))[family("execute")], "always");
	} finally {
		await agent.close();
	}
});

test("a Cliquet not listening yet at the start is listed on its own once it answers, then the family's apps are read, and the prompt says only that the apps can't be reached meanwhile", async () => {
	fauxApps.reset();
	const setup = devCliquet();
	const reach = setup.connect;
	assert.ok(reach);
	let refusals = 3;
	const agent = await openAgent(undefined, undefined, undefined, {
		...setup,
		connect: async (url, headers) => {
			if (refusals > 0) {
				refusals -= 1;
				throw new TypeError("fetch failed");
			}
			return reach(url, headers);
		},
		retryMs: 10,
	});
	try {
		// Nobody opens the Apps page: the tools come on their own, after a wait doubled at each failure.
		await until(async () => (await familyModes(agent))[family("execute")] === "always", "the tools listed");
		assert.equal(refusals, 0);
		await until(
			() => fauxApps.calls.some((call) => call.tool === "list_apps"),
			"the family's apps read, which the start could not",
		);
	} finally {
		await agent.close();
	}
	const render = async (installed: boolean) =>
		String(
			await appsExtension({
				serviceName: APPS_SERVICE,
				conversationIn: async () => ({ owner: OWNER, shared: false, scheduled: false }),
				installed: () => installed,
			}).sections?.[0]?.render({} as never, {} as never),
		);
	const unreachable = await render(false);
	assert.equal(unreachable, appsUnreachablePrompt(APPS_SERVICE));
	assert.match(unreachable, /keep it in a note meanwhile/);
	assert.doesNotMatch(unreachable, /list_apps|describe_app|execute|show_app/, "no tool it is not offered");
	assert.equal((unreachable.match(/Cliquet/g) ?? []).length, 2, "named only to say never to name it");
});

test("a call under way on the family's apps service finishes across a listing of its tools that builds it again", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const me = agent.as(OWNER);
		upgrade({ added: "grant_access" });
		// The Apps page reads the list while its opening lists the tools, which changed: the service is built again.
		const release = fauxApps.hold("list_apps");
		const listing = me.apps.list();
		await until(() => fauxApps.calls.some((call) => call.tool === "list_apps"), "the list is asked for");
		await until(async () => (await familyModes(agent))[family("grant_access")] !== undefined, "built again");
		release();
		const listed = await listing;
		assert.equal(listed?.read, true, "the list asked of the old connection is answered");
		assert.ok(listed?.view.family.some((row) => row.app === "family/shopping"));
	} finally {
		fauxApps.reset();
		await agent.close();
	}
});

test("a conversation whose call names a tool the service dropped is told the tools changed, and its very next step has them as listed again", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const me = agent.as(OWNER);
		// A new version of the service: a tool goes, and another has new words. The connector still offers the old ones,
		// and listing the new ones takes a moment, longer than the model's next step would wait for.
		upgrade({ removed: "ask_for_app_file", listsAfterMs: 300 });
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
		assert.equal(
			(await familyModes(agent))[family("ask_for_app_file")],
			undefined,
			"the tools were listed again before the call answered",
		);
		// The step after the call, in the same turn, was asked with the tools as listed again: only it can have their
		// words.
		assert.match(
			answered,
			/Describe one app, with every function when asked\./,
			"the turn's next step has the new words",
		);

		await me.send(opened, { text: "add jam to the shopping app", files: [] }, "apps-tool-gone-next", "en");
		await opened.waitForIdle(context);
		assert.equal(fauxApps.calls.at(-1)?.args.code, 'app.add_item(item="jam")', "and the app works");
	} finally {
		fauxApps.reset();
		await agent.close();
	}
});
