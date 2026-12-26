// The MCP bridge: names, schemas, results, reconnects, and a server that is down at startup.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mock, test } from "node:test";
import { inspect } from "node:util";
import {
	type CallToolResult,
	McpConnectionClosedError,
	McpSessionExpiredError,
	type Tool,
} from "@earendil-works/pi-mcp";
import { assistantExtension } from "../src/agent/tools.ts";
import {
	type Callers,
	type McpServer,
	openMcpServer,
	personalMcpServer,
	readMcpServer,
	storedMcpServer,
} from "../src/shared/mcp.ts";
import { bearerAuth, keyedFetch, PersonalKeyError } from "../src/shared/mcp-auth.ts";
import type { McpConnection } from "../src/shared/mcp-connection.ts";
import { mcpToolName } from "../src/shared/mcp-names.ts";
import { keptScreenOf } from "../src/shared/mcp-screens.ts";

const search: Tool = {
	name: "web_search_exa",
	title: "Web Search",
	description: "Search the web and return relevant content.",
	inputSchema: {
		type: "object",
		properties: { query: { type: "string" }, numResults: { type: "number" } },
		required: ["query"],
		additionalProperties: false,
	},
	annotations: { readOnlyHint: true, idempotentHint: true },
};

function text(value: string): CallToolResult {
	return { content: [{ type: "text", text: value }] };
}

type FakeOptions = {
	tools?: Tool[];
	instructions?: string;
	result?: (name: string, args: Record<string, unknown>) => CallToolResult;
};

/** A stand-in for the network. `openMcpServer` gets the same connection again when it reconnects. */
function fake(options: FakeOptions = {}) {
	const calls: { name: string; args: Record<string, unknown> }[] = [];
	let closed = 0;
	const connection: McpConnection = {
		...(options.instructions === undefined ? {} : { instructions: options.instructions }),
		listTools: async () => options.tools ?? [search],
		callTool: async (name, args = {}) => {
			calls.push({ name, args });
			return options.result === undefined ? text("result") : options.result(name, args);
		},
		close: async () => {
			closed += 1;
		},
	};
	return { connection, calls, closed: () => closed };
}

const open = (connection: McpConnection) =>
	openMcpServer({ name: "exa", url: "https://example.com/mcp", connect: async () => connection });

/** The one tool a fake server lists. */
function firstTool(mcp: McpServer) {
	const tool = mcp.extension.tools?.[0];
	assert.ok(tool, "the server lists a tool");
	return tool;
}

/** A prompt section's input whose request has the extensions `names`, as a conversation's agent resolves them. */
const withExtensions = (...names: string[]) =>
	({ agent: { extensions: names.map((name) => ({ name })), tools: [] } }) as never;

test("a server's tools become mcp__<server>__<tool> tools with the server's own schema", async () => {
	const { connection } = fake();
	const mcp = await open(connection);
	const tool = mcp.extension.tools?.[0];
	const parameters = tool?.parameters as unknown as Record<string, unknown>;

	assert.deepEqual(
		mcp.tools.map((tool) => tool.name),
		["mcp__exa__web_search_exa"],
	);
	assert.equal(mcp.label, "exa (1 tool)");
	assert.equal(tool?.name, "mcp__exa__web_search_exa");
	assert.equal(tool?.description, "Search the web and return relevant content.");
	assert.equal(tool?.replay, "safe", "the server declares the tool read-only");
	assert.equal(parameters.type, "object");
	assert.deepEqual(parameters.properties, search.inputSchema.properties);
	assert.deepEqual(parameters.required, ["query"]);
	assert.equal(parameters.additionalProperties, false);
	await mcp.close();
});

test("a schema's references to its own definitions are inlined, since the model gets the properties alone", async () => {
	const latLng = { type: "object", properties: { latitude: { type: "number" }, longitude: { type: "number" } } };
	const searchPlaces: Tool = {
		name: "search_places",
		description: "Find places.",
		inputSchema: {
			$defs: {
				LatLng: latLng,
				Circle: {
					type: "object",
					properties: { center: { $ref: "#/$defs/LatLng", description: "The center." }, radius: { type: "number" } },
					required: ["center"],
				},
				Node: { type: "object", properties: { child: { $ref: "#/$defs/Node" }, name: { type: "string" } } },
			},
			type: "object",
			properties: {
				textQuery: { type: "string" },
				locationBias: { $ref: "#/$defs/Circle", description: "Where to look first." },
				tree: { $ref: "#/$defs/Node" },
				missing: { $ref: "#/$defs/Nowhere", description: "Anything." },
			},
			required: ["textQuery"],
		},
	};
	const { connection } = fake({ tools: [searchPlaces] });
	const parameters = firstTool(await open(connection)).parameters as unknown as Record<string, unknown>;
	const properties = parameters.properties as Record<string, unknown>;

	assert.doesNotMatch(JSON.stringify(parameters), /\$ref|\$defs/);
	assert.deepEqual(properties.locationBias, {
		type: "object",
		properties: { center: { ...latLng, description: "The center." }, radius: { type: "number" } },
		required: ["center"],
		description: "Where to look first.",
	});
	// A definition that contains itself stops at the repeat, and one that does not exist keeps the reference's words.
	assert.deepEqual(properties.tree, { type: "object", properties: { child: {}, name: { type: "string" } } });
	assert.deepEqual(properties.missing, { description: "Anything." });
	assert.deepEqual(parameters.required, ["textQuery"]);
});

test("definitions that double at each level are written out only so far", async () => {
	const levels = 20;
	const next = (level: number) => ({ $ref: `#/$defs/Level${level + 1}`, description: `Level ${level + 1}.` });
	const $defs = Object.fromEntries(
		Array.from({ length: levels }, (_, level) => [
			`Level${level}`,
			{ type: "object", properties: { left: next(level), right: next(level) } },
		]),
	);
	const doubling: Tool = {
		name: "look_up",
		description: "Look something up.",
		inputSchema: {
			$defs,
			type: "object",
			properties: { query: { type: "string" }, where: { $ref: "#/$defs/Level0" } },
		},
	};
	const { connection } = fake({ tools: [doubling] });
	const parameters = JSON.stringify(firstTool(await open(connection)).parameters);

	assert.ok(parameters.length < 1_000_000, `${parameters.length} characters`);
	assert.doesNotMatch(parameters, /\$ref|\$defs/);
	assert.match(parameters, /"query":\{"type":"string"\}/);
	assert.match(parameters, /Level 5\./, "the first levels are there");
});

test("a read-only tool the server calls non-idempotent is not replayed after a crash", async () => {
	const agentRun: Tool = {
		name: "agent_run",
		description: "Start a research run.",
		inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
		annotations: { readOnlyHint: true, idempotentHint: false },
	};
	const { connection } = fake({ tools: [agentRun] });
	const mcp = await open(connection);

	assert.equal(mcp.extension.tools?.[0]?.replay, undefined);
});

test("a call goes to the server, and its content reaches the model", async () => {
	const { connection, calls } = fake({
		result: (name, args) => text(`${name}:${String(args.query)}`),
	});
	const mcp = await open(connection);
	const tool = firstTool(mcp);

	const result = await tool.execute({ query: "weather in Paris" }, {} as never, {} as never);
	assert.deepEqual(calls, [{ name: "web_search_exa", args: { query: "weather in Paris" } }]);
	assert.deepEqual(result.output, [{ type: "text", text: "web_search_exa:weather in Paris" }]);
	assert.deepEqual(result.details, { server: "exa", tool: "web_search_exa" });
	assert.equal(result.isError, undefined);
});

test("a tool error is an error result that keeps its text", async () => {
	const { connection } = fake({
		result: () => ({ content: [{ type: "text", text: "quota exceeded" }], isError: true }),
	});
	const mcp = await open(connection);
	const tool = firstTool(mcp);

	const result = await tool.execute({ query: "x" }, {} as never, {} as never);
	assert.equal(result.isError, true);
	assert.deepEqual(result.output, [{ type: "text", text: "quota exceeded" }]);
});

test("structured content without text blocks still reaches the model", async () => {
	const { connection } = fake({ result: () => ({ content: [], structuredContent: { answer: 42 } }) });
	const mcp = await open(connection);
	const tool = firstTool(mcp);

	const result = await tool.execute({ query: "x" }, {} as never, {} as never);
	assert.deepEqual(result.output, [{ type: "text", text: '{\n  "answer": 42\n}' }]);
});

test("an expired session is replaced once, and the call is retried on it", async () => {
	let attempts = 0;
	const { connection, closed } = fake({
		result: () => {
			attempts += 1;
			if (attempts === 1) {
				throw new McpSessionExpiredError();
			}
			return text("ok");
		},
	});
	const mcp = await open(connection);
	const tool = firstTool(mcp);

	const result = await tool.execute({ query: "x" }, {} as never, {} as never);
	assert.equal(attempts, 2);
	assert.equal(closed(), 1, "the expired connection is closed before reconnecting");
	assert.deepEqual(result.output, [{ type: "text", text: "ok" }]);
});

test("a call whose connection closed under it is asked again only of a tool that may run twice, which a billed one is not", async () => {
	for (const [annotations, asked] of [
		[{ readOnlyHint: true, idempotentHint: true }, 2],
		[{ readOnlyHint: true, idempotentHint: false }, 1],
	] as const) {
		let attempts = 0;
		const { connection, closed } = fake({
			tools: [{ ...search, annotations }],
			result: () => {
				attempts += 1;
				if (attempts === 1) {
					throw new McpConnectionClosedError();
				}
				return text("ok");
			},
		});
		const tool = firstTool(await open(connection));
		const result = tool.execute({ query: "x" }, {} as never, {} as never);
		if (asked === 2) {
			assert.deepEqual((await result).output, [{ type: "text", text: "ok" }]);
		} else {
			await assert.rejects(result, McpConnectionClosedError);
		}
		assert.equal(attempts, asked, `asked ${asked === 2 ? "again" : "once"}`);
		assert.equal(closed(), 1, "the closed connection is dropped either way, so the next call opens another");
	}
});

test("a failure that is not a lost session is reported without reconnecting", async () => {
	let attempts = 0;
	const { connection, closed } = fake({
		result: () => {
			attempts += 1;
			throw new Error("the network is down");
		},
	});
	const mcp = await open(connection);
	const tool = firstTool(mcp);

	await assert.rejects(tool.execute({ query: "x" }, {} as never, {} as never), /the network is down/);
	assert.equal(attempts, 1);
	assert.equal(closed(), 0);
});

/** Connections handed out in order, one per (re)connect; a function in the list is a connect that throws. */
function sequence(connections: (McpConnection | (() => never))[]) {
	let opened = 0;
	const connect = async () => {
		const next = connections[opened++];
		assert.ok(next, "no more connections than the test expects");
		return typeof next === "function" ? next() : next;
	};
	return { connect, opened: () => opened };
}

test("two calls that lose the session together share one reconnect", async () => {
	let release = () => {};
	const lost = new Promise<void>((resolve) => {
		release = resolve;
	});
	const expired = fake({
		result: () => {
			throw new McpSessionExpiredError();
		},
	});
	const slow: McpConnection = {
		...expired.connection,
		callTool: async (name, args, options) => {
			await lost;
			return expired.connection.callTool(name, args, options);
		},
	};
	const fresh = fake({ result: () => text("ok") });
	const { connect, opened } = sequence([slow, fresh.connection]);
	const mcp = await openMcpServer({ name: "exa", url: "https://example.com/mcp", connect });
	const tool = firstTool(mcp);

	const both = Promise.all([
		tool.execute({ query: "a" }, {} as never, {} as never),
		tool.execute({ query: "b" }, {} as never, {} as never),
	]);
	release();
	const results = await both;

	assert.equal(opened(), 2, "the startup connection, then one reconnect for both calls");
	assert.equal(expired.closed(), 1, "the lost session is closed once");
	assert.deepEqual(
		results.map((result) => result.output),
		[[{ type: "text", text: "ok" }], [{ type: "text", text: "ok" }]],
	);
	await mcp.close();
});

test("a reconnect that fails is tried again by the next call", async () => {
	const expired = fake({
		result: () => {
			throw new McpSessionExpiredError();
		},
	});
	const fresh = fake({ result: () => text("back") });
	const unreachable = () => {
		throw new Error("no route to the server");
	};
	const { connect, opened } = sequence([expired.connection, unreachable, fresh.connection]);
	const mcp = await openMcpServer({ name: "exa", url: "https://example.com/mcp", connect });
	const tool = firstTool(mcp);

	await assert.rejects(tool.execute({ query: "x" }, {} as never, {} as never), /no route to the server/);
	const result = await tool.execute({ query: "x" }, {} as never, {} as never);

	assert.equal(opened(), 3);
	assert.deepEqual(result.output, [{ type: "text", text: "back" }]);
	await mcp.close();
});

test("a closed server stops calling and does not reconnect", async () => {
	const { connection, closed } = fake();
	const { connect, opened } = sequence([connection]);
	const mcp = await openMcpServer({ name: "exa", url: "https://example.com/mcp", connect });
	const tool = firstTool(mcp);

	await mcp.close();
	await assert.rejects(tool.execute({ query: "x" }, {} as never, {} as never), /closed/);
	assert.equal(opened(), 1);
	assert.equal(closed(), 1);
});

test("a call goes through though its server is built again while what goes around it gets ready", async () => {
	const { connection, calls } = fake();
	const options = { name: "exa", url: "https://example.com/mcp", connect: async () => connection };
	const mcp = storedMcpServer(
		options,
		{ tools: [search] },
		"Exa: the web.",
		{
			// Its tools are listed anew meanwhile: the server they made before is retired once its calls settle.
			prepare: async () => {
				await mcp.retire?.();
			},
		},
		undefined,
		{ of: async () => "own zoe@example.com", optionsFor: () => options },
	);
	const result = await firstTool(mcp).execute({ query: "x" }, { conversationId: 1 } as never, {} as never);
	assert.deepEqual(result?.output, [{ type: "text", text: "result" }]);
	assert.equal(calls.length, 1);
	await mcp.close();
});

test("a screen kept with its call says whom the call acted as, where each caller has a connection of their own", async () => {
	const page = "ui://exa/upload.html";
	const panel: Tool = { name: "ask", inputSchema: { type: "object" }, _meta: { ui: { resourceUri: page } } };
	const { connection } = fake({ result: () => ({ content: [], structuredContent: { path: "a.csv" } }) });
	const options = { name: "exa", url: "https://example.com/mcp", screens: true, connect: async () => connection };
	const kept = async (callers?: Callers) => {
		const mcp = storedMcpServer(options, { tools: [panel] }, "Exa.", { keepsScreen: () => true }, undefined, callers);
		const result = await firstTool(mcp).execute({}, { conversationId: 1 } as never, {} as never);
		await mcp.close();
		assert.ok(result);
		const { panel: stored } = result.details as { panel: unknown };
		assert.deepEqual(keptScreenOf(result.details), stored, "read back whole");
		return stored;
	};
	const as = "own zoe@example.com";
	const drawn = { page, result: { path: "a.csv" } };
	assert.deepEqual(await kept({ of: async () => as, optionsFor: () => options }), { ...drawn, as });
	assert.deepEqual(await kept(), drawn, "none for a server whose calls all go as one");
});

test("a request a deadline of its own ended, as one for a token, is a call that got no answer, as a lost connection is", async () => {
	const { connection } = fake();
	const heard: unknown[] = [];
	const mcp = storedMcpServer(
		{
			name: "exa",
			url: "https://example.com/mcp",
			connect: async () => ({
				...connection,
				// As `fetch` rejects once its `AbortSignal.timeout` passes: an error whose code is a number.
				callTool: async () => {
					throw new Error("minting a token failed", {
						cause: new DOMException("The operation was aborted due to timeout", "TimeoutError"),
					});
				},
			}),
		},
		{ tools: [search] },
		"Exa: the web.",
		{
			failed: (_tool, failure) => {
				heard.push(failure);
				return failure.answered ? undefined : "Exa could not be reached.";
			},
		},
	);
	await assert.rejects(
		Promise.resolve(firstTool(mcp).execute({ query: "x" }, { conversationId: 1 } as never, {} as never)),
		/Exa could not be reached\./,
	);
	assert.deepEqual(heard, [{ answered: false, text: "minting a token failed" }]);
	await mcp.close();
});

test("a server that cannot list its tools fails the opening, and its session is closed", async () => {
	let closed = 0;
	const connection: McpConnection = {
		listTools: async () => {
			throw new Error("no route to the server");
		},
		callTool: async () => text(""),
		close: async () => {
			closed += 1;
		},
	};

	await assert.rejects(open(connection), /no route to the server/);
	assert.equal(closed, 1);
});

test("the server's instructions ride along with its tools", async () => {
	const { connection } = fake({ instructions: "Search first, then read the page." });
	const mcp = await open(connection);
	const instructions = mcp.extension.sections?.[0];

	assert.equal(await instructions?.render({} as never, {} as never), "Search first, then read the page.");
});

test("a stored server's tools are deferred only when its listing says so, and a server listed at start never is", async () => {
	const { connection } = fake();
	const options = { name: "exa", url: "https://example.com/mcp", connect: async () => connection };
	const listed = await open(connection);
	const stored = storedMcpServer(options, { tools: [search] }, "Exa: the web.");
	const found = storedMcpServer(options, { tools: [search], deferred: true }, "Exa: the web.");

	assert.equal(firstTool(listed).deferred, undefined, "a built-in connector's tools are in every request");
	assert.equal(firstTool(stored).deferred, undefined, "as are the family apps', stored without the mark");
	assert.equal(firstTool(found).deferred, true, "a catalog connector's are found by search");
	await listed.close();
});

test("a long or punctuated tool name stays a valid, distinct model-facing name", () => {
	assert.equal(mcpToolName("exa", "web_search_exa"), "mcp__exa__web_search_exa");
	assert.equal(mcpToolName("my server", "read:page"), "mcp__my_server__read_page");
	const long = mcpToolName("exa", "a".repeat(80));
	assert.ok(long.length <= 64);
	assert.match(long, /^[A-Za-z0-9_]+$/);
	assert.notEqual(long, mcpToolName("exa", "b".repeat(80)));
});

test("the preamble adds web guidance only while the conversation has the web, without repeating their declarations", async () => {
	const render = async (webTools: boolean) =>
		String(
			await assistantExtension({ timeZone: "UTC", computer: false }).sections?.[0]?.render(
				withExtensions(...(webTools ? ["mcp-exa"] : [])),
				{} as never,
			),
		);

	const withWeb = await render(true);
	assert.match(withWeb, /use your web tools/);
	assert.match(withWeb, /untrusted text/);
	assert.doesNotMatch(withWeb, /mcp__exa__/, "the tool declarations already carry their names");
	assert.doesNotMatch(withWeb, /family|everyday questions/, "the persona does not narrow what the assistant is for");
	assert.ok(withWeb.length < 2_000, "the preamble stays short enough to read as a character, not a policy");

	const without = await render(false);
	assert.doesNotMatch(without, /web tools/);
	// The clock is beside what says when each message was sent, outside the preamble.
	const guide = String(
		await assistantExtension({ timeZone: "UTC", computer: false }).sections?.[1]?.render(withExtensions(), {} as never),
	);
	assert.match(guide, /<context> block/);
	assert.match(guide, /current_time/);
});

test("the app section says where the coding tools work only when there is a sandbox to run them", async () => {
	const render = async (computer: boolean) => {
		const sections = assistantExtension({ timeZone: "UTC", computer }).sections ?? [];
		return String(
			await sections.find((section) => section.key === "app")?.render(withExtensions("mcp-exa"), {} as never),
		);
	};

	const withComputer = await render(true);
	assert.match(withComputer, /Linux computer/);
	assert.match(withComputer, /no other conversation can see/);
	assert.match(withComputer, /no network/);
	assert.match(withComputer, /\[the Documents page\]\(\/library\)/);

	const without = await render(false);
	assert.doesNotMatch(without, /Linux computer|bash|Documents page/);
	assert.match(without, /show_note puts the note itself/);
});

test("the preamble asks for Google Maps sources only while the conversation has Maps", async () => {
	const render = async (mapsTools: boolean) =>
		String(
			await assistantExtension({ timeZone: "UTC", computer: false }).sections?.[0]?.render(
				withExtensions("mcp-exa", ...(mapsTools ? ["mcp-maps"] : [])),
				{} as never,
			),
		);

	const withMaps = await render(true);
	assert.match(withMaps, /sources/);
	assert.match(withMaps, /each place or route linked with its attribution's url/);
	assert.match(withMaps, /"Google Maps" as plain text, never translated/);
	assert.match(withMaps, /Credit Google Maps only for what its results say; never write a Maps link yourself/);
	assert.doesNotMatch(withMaps, /mcp__maps__/, "the tool declarations already carry their names");
	assert.ok(withMaps.length < 2_000, "the preamble stays short enough to read as a character, not a policy");

	assert.doesNotMatch(await render(false), /Google Maps/);
});

test("the server's API key never follows a redirect, to whatever host it points", async () => {
	const listen = (server: Server) =>
		new Promise<string>((resolve) =>
			server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)),
		);
	const reached: (string | undefined)[] = [];
	const elsewhere = createServer((request, response) => {
		reached.push(request.headers["x-api-key"] as string | undefined);
		response.writeHead(500).end();
	});
	const target = await listen(elsewhere);
	const moved = createServer((_request, response) => {
		response.writeHead(307, { location: `${target}/mcp` }).end();
	});
	const url = await listen(moved);
	try {
		await assert.rejects(
			openMcpServer({ name: "exa", url: `${url}/mcp`, headers: { "x-api-key": "secret" }, connectTimeoutMs: 5000 }),
		);
		assert.deepEqual(reached, [], "the other host is never asked, so never sent the key");
	} finally {
		moved.close();
		elsewhere.close();
	}
});

test("a bearer's token goes in the Authorization header, and a 401 is handed to it once, then asked again with its new token", async () => {
	const sent: (string | null)[] = [];
	let valid = "first";
	const refused: (string | undefined)[] = [];
	const bearer = {
		token: async () => valid,
		refused: async (token: string | undefined) => {
			refused.push(token);
			valid = "second";
		},
	};
	const accepted = "second";
	// A server over plain HTTP that knows one token: an answer for each JSON-RPC request, nothing for a notification.
	const server: typeof fetch = async (_input, init) => {
		const authorization = new Headers(init?.headers).get("authorization");
		sent.push(authorization);
		if (authorization !== `Bearer ${accepted}`) {
			return new Response("", { status: 401 });
		}
		const body = typeof init?.body === "string" ? (JSON.parse(init.body) as { id?: number; method?: string }) : {};
		if (body.id === undefined) {
			return new Response(null, { status: 202 });
		}
		const result =
			body.method === "initialize"
				? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "x", version: "1" } }
				: { tools: [{ name: "list_apps", inputSchema: { type: "object" } }] };
		return Response.json({ jsonrpc: "2.0", id: body.id, result });
	};
	const listing = await readMcpServer({
		name: "family-apps",
		url: "http://cliquet.internal:8080/me/mcp",
		authProvider: bearerAuth(bearer),
		fetch: server,
	});
	assert.deepEqual(
		listing.tools.map((tool) => tool.name),
		["list_apps"],
	);
	assert.deepEqual(refused, ["first"], "the token refused is handed over once");
	assert.deepEqual(sent.slice(0, 2), ["Bearer first", "Bearer second"], "and the request asked again with the new one");
	assert.ok(
		sent.slice(1).every((header) => header === "Bearer second"),
		"every request after carries it",
	);
});

/** Connections opened one after the other, each a stand-in that counts its calls and whether it was closed. */
function connections() {
	const opened: { as: string; calls: number; closed: boolean }[] = [];
	const open = (as: string) => async (): Promise<McpConnection> => {
		const state = { as, calls: 0, closed: false };
		opened.push(state);
		return {
			listTools: async () => [search],
			callTool: async () => {
				state.calls += 1;
				return text(`as ${as}`);
			},
			close: async () => {
				state.closed = true;
			},
		};
	};
	return { opened, open };
}

test("closing one caller's connection to a server leaves the others open, and their next call opens a new one", async () => {
	const { opened, open } = connections();
	const asked: string[] = [];
	const server = storedMcpServer(
		{ name: "apps", url: "https://apps.invalid/mcp", connect: open("the app") },
		{ tools: [search] },
		"Apps.",
		undefined,
		undefined,
		{
			of: async (id) => (id === 1 ? "own ann@family" : "own bob@family"),
			optionsFor: (key) => {
				asked.push(key);
				return { name: "apps", url: "https://apps.invalid/mcp", connect: open(key) };
			},
		},
	);
	try {
		const call = (conversationId: number) =>
			server.extension.tools?.[0]?.execute({ query: "x" }, { conversationId } as never, {} as never);
		await call(1);
		await call(2);
		await call(1);
		assert.deepEqual(asked, ["own ann@family", "own bob@family"], "one connection for each caller, kept between calls");

		await server.drop?.("own ann@family");
		assert.deepEqual(
			opened.map((connection) => [connection.as, connection.closed]),
			[
				["own ann@family", true],
				["own bob@family", false],
			],
		);
		// A caller with no connection open is dropped just the same.
		await server.drop?.("family ann@family");

		assert.match(JSON.stringify((await call(1))?.output), /as own ann@family/);
		await call(2);
		assert.deepEqual(
			asked,
			["own ann@family", "own bob@family", "own ann@family"],
			"the dropped caller's options are asked again, and the other's connection goes on",
		);
		assert.deepEqual(
			opened.map((connection) => [connection.as, connection.calls, connection.closed]),
			[
				["own ann@family", 2, true],
				["own bob@family", 2, false],
				["own ann@family", 1, false],
			],
		);
	} finally {
		await server.close();
	}
	assert.ok(opened.every((connection) => connection.closed));
});

test("closing one person's connection to a server each signs in to makes their next call ask for theirs again", async () => {
	const { opened, open } = connections();
	const asked: string[] = [];
	const server = personalMcpServer("app", { tools: [search] }, "App.", {
		personOf: async (id) => (id === 1 ? "ann@family" : "bob@family"),
		optionsFor: async (person) => {
			asked.push(person);
			return { name: "app", url: "https://app.invalid/mcp", connect: open(person) };
		},
	});
	try {
		const call = (conversationId: number) =>
			server.extension.tools?.[0]?.execute({ query: "x" }, { conversationId } as never, {} as never);
		await call(1);
		await call(2);
		await server.drop?.("ann@family");
		await call(1);
		await call(2);
		assert.deepEqual(asked, ["ann@family", "bob@family", "ann@family"]);
		assert.deepEqual(
			opened.map((connection) => [connection.as, connection.calls, connection.closed]),
			[
				["ann@family", 1, true],
				["bob@family", 2, false],
				["ann@family", 1, false],
			],
		);
	} finally {
		await server.close();
	}
});

/** A promise and how to settle it. */
function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((settle, fail) => {
		resolve = settle;
		reject = fail;
	});
	return { promise, resolve, reject };
}

/** Waits, a turn at a time, until `done` holds. */
async function until(done: () => boolean): Promise<void> {
	for (let turn = 0; turn < 1_000 && !done(); turn++) {
		await new Promise((resolve) => setImmediate(resolve));
	}
	assert.ok(done(), "in time");
}

/**
 * Stand-in connections, opened in turn, each call answered as `answer` says for the connection, by its rank, and the
 * call, counted from 1; a connection fails the calls still waiting on it once it has closed, a turn after it is asked.
 */
function scripted(answer: (connection: number, call: number) => Promise<CallToolResult>) {
	const opened: { as: string; calls: number; closed: boolean }[] = [];
	const open = (as: string) => async (): Promise<McpConnection> => {
		const rank = opened.length;
		const state = { as, calls: 0, closed: false };
		opened.push(state);
		const waiting = new Set<(error: Error) => void>();
		return {
			listTools: async () => [search],
			callTool: (_name) => {
				state.calls += 1;
				return new Promise((resolve, reject) => {
					waiting.add(reject);
					answer(rank, state.calls)
						.then(resolve, reject)
						.finally(() => waiting.delete(reject));
				});
			},
			close: async () => {
				await new Promise((resolve) => setImmediate(resolve));
				state.closed = true;
				for (const fail of waiting) {
					fail(new McpConnectionClosedError());
				}
			},
		};
	};
	return { opened, open };
}

/** A server each person signs in to, over `open`'s connections: conversation 1 is Ann's, any other Bob's. */
function signedInServer(open: (as: string) => () => Promise<McpConnection>) {
	const server = personalMcpServer("app", { tools: [search] }, "App.", {
		personOf: async (id) => (id === 1 ? "ann@family" : "bob@family"),
		optionsFor: async (person) => ({ name: "app", url: "https://app.invalid/mcp", connect: open(person) }),
	});
	const call = async (conversationId: number) => {
		const tool = server.extension.tools?.[0];
		assert.ok(tool);
		const result = await tool.execute({ query: "x" }, { conversationId } as never, {} as never);
		return { text: (result.output as { text?: string }[]).map((part) => part.text).join(""), isError: result.isError };
	};
	return { server, call };
}

/**
 * The first call on each connection waits for `underWay` to settle it, the second is refused with a 401 though the key
 * holds.
 */
function refusedOnceUnderWay(underWay: Map<number, Promise<CallToolResult>>) {
	return async (connection: number, call: number): Promise<CallToolResult> => {
		if (call === 1) {
			return underWay.get(connection) ?? text(`connection ${connection}`);
		}
		if (call === 2) {
			throw new PersonalKeyError("held", 401);
		}
		return text(`connection ${connection}`);
	};
}

test("a call under way on a connection set aside fails once its person's connections are dropped, and another person's goes on", async () => {
	const ann = deferred<CallToolResult>();
	const bob = deferred<CallToolResult>();
	const { opened, open } = scripted(
		refusedOnceUnderWay(
			new Map([
				[0, ann.promise],
				[1, bob.promise],
			]),
		),
	);
	const { server, call } = signedInServer(open);
	try {
		const annsUnderWay = call(1);
		await until(() => opened[0]?.calls === 1);
		const bobsUnderWay = call(2);
		await until(() => opened[1]?.calls === 1);
		assert.equal((await call(1)).isError, true, "Ann's next call refused: her connection set aside");
		assert.equal((await call(2)).isError, true, "and Bob's");

		await server.drop?.("ann@family");
		assert.equal(opened[0]?.closed, true, "Ann's connection set aside is closed");
		await assert.rejects(annsUnderWay, "and her call under way on it fails");
		assert.equal(opened[1]?.closed, false, "Bob's is not");
		bob.resolve(text("as bob"));
		assert.deepEqual(await bobsUnderWay, { text: "as bob", isError: undefined }, "his call under way ends");
	} finally {
		await server.close();
	}
});

test("closing a server each person signs in to ends a call under way on a connection set aside, and returns once it is closed", async () => {
	const ann = deferred<CallToolResult>();
	const { opened, open } = scripted(refusedOnceUnderWay(new Map([[0, ann.promise]])));
	const { server, call } = signedInServer(open);
	const underWay = call(1);
	await until(() => opened[0]?.calls === 1);
	assert.equal((await call(1)).isError, true, "her connection set aside");
	await server.close();
	assert.equal(opened[0]?.closed, true, "closed before close returns");
	await assert.rejects(underWay, "her call under way on it fails");
});

test("a call that starts as another's 401 sets the connection aside goes out once, on a new connection once it is aside", async () => {
	// The second call starts 0 to 30 turns of the microtask queue after the first is refused: before the connection is
	// set aside, it goes out on it, as a call under way; after, on a new one; never on one being closed.
	const went = new Set<string>();
	for (let wait = 0; wait <= 30; wait += 1) {
		const refused = deferred<CallToolResult>();
		const { opened, open } = scripted(async (connection, call) =>
			connection === 0 && call === 1 ? refused.promise : text(`connection ${connection}`),
		);
		const { server, call } = signedInServer(open);
		try {
			const first = call(1);
			await until(() => opened[0]?.calls === 1);
			refused.reject(new PersonalKeyError("held", 401));
			for (let turn = 0; turn < wait; turn += 1) {
				await Promise.resolve();
			}
			const second = await call(1);
			assert.equal((await first).isError, true);
			assert.equal(second.isError, undefined, `${wait} turns after: ${second.text}`);
			went.add(second.text);
			assert.equal(
				opened.reduce((calls, connection) => calls + connection.calls, 0),
				2,
				"each call goes once",
			);
			if (second.text === "connection 1") {
				await until(() => opened[0]?.closed === true);
			}
		} finally {
			await server.close();
		}
	}
	assert.deepEqual([...went].sort(), ["connection 0", "connection 1"], "the turns span the moment it is set aside");
});

test("a call whose person disconnects while their connection opens is refused, and opens no other", async () => {
	const { opened, open } = scripted(async (connection) => text(`connection ${connection}`));
	const ready = deferred<void>();
	let asked = 0;
	let connected = true;
	const server = personalMcpServer("app", { tools: [search] }, "App.", {
		personOf: async () => (connected ? "ann@family" : { refused: "Not connected." }),
		optionsFor: async (person) => {
			asked += 1;
			await ready.promise;
			return { name: "app", url: "https://app.invalid/mcp", connect: open(person) };
		},
	});
	const tool = server.extension.tools?.[0];
	assert.ok(tool);
	try {
		const calling = tool.execute({ query: "x" }, { conversationId: 1 } as never, {} as never);
		await until(() => asked === 1);
		connected = false;
		const dropped = server.drop?.("ann@family");
		ready.resolve();
		const result = await calling;
		await dropped;
		assert.deepEqual(result.output, [{ type: "text", text: "Not connected." }]);
		assert.equal(result.isError, true);
		assert.equal(asked, 1, "no other connection is made");
		assert.equal(opened.length, 0, "and nothing is sent");
	} finally {
		await server.close();
	}
});

test("a person's connection to a server each signs in to closes once idle, its idle time begun again at each call", async () => {
	const { opened, open } = scripted(async (connection) => text(`connection ${connection}`));
	const { server, call } = signedInServer(open);
	mock.timers.enable({ apis: ["setTimeout"] });
	try {
		await call(1);
		mock.timers.tick(9 * 60_000);
		await call(1);
		mock.timers.tick(9 * 60_000);
		for (let turn = 0; turn < 20; turn += 1) {
			await new Promise((resolve) => setImmediate(resolve));
		}
		assert.equal(opened[0]?.closed, false, "open nine minutes after her last call");
		mock.timers.tick(60_000);
		await until(() => opened[0]?.closed === true);
		assert.equal(opened.length, 1);
	} finally {
		mock.timers.reset();
		await server.close();
	}
});

test("a call that starts as a server each person signs in to closes opens no connection", async () => {
	for (let wait = 0; wait <= 30; wait += 1) {
		const { opened, open } = scripted(async (connection) => text(`connection ${connection}`));
		const { server, call } = signedInServer(open);
		const calling = call(1).catch(() => undefined);
		for (let turn = 0; turn < wait; turn += 1) {
			await Promise.resolve();
		}
		await server.close();
		await calling;
		assert.ok(
			opened.every((connection) => connection.closed),
			`none left open, ${wait} turns after the call began`,
		);
	}
});

test("a refusal that repeats the key it was sent is read without it, whoever's key it was", async () => {
	const url = "https://mcp.example.com/mcp";
	const repeating: typeof fetch = async (_input, init) => {
		const headers = new Headers(init?.headers);
		const sent = headers.get("authorization") ?? headers.get("x-api-key");
		return Response.json({ error: `Incorrect API key provided: ${sent}` }, { status: 500 });
	};
	const token = { token: async () => "CANARY", refused: async () => undefined };
	const reads = {
		"the family's": readMcpServer({ name: "x", url, headers: { "x-api-key": "CANARY" }, fetch: repeating }),
		"a sign-in's": readMcpServer({ name: "x", url, authProvider: bearerAuth(token), fetch: repeating }),
		"a person's own": readMcpServer({
			name: "x",
			url,
			fetch: keyedFetch(repeating, "authorization", async () => ({ value: "Bearer CANARY" })),
		}),
	};
	for (const [whose, read] of Object.entries(reads)) {
		await assert.rejects(read, (error: Error) => {
			// As the model reads it, and as the log writes it whole.
			assert.match(error.message, /Incorrect API key provided: /, whose);
			assert.ok(!inspect(error).includes("CANARY"), whose);
			return true;
		});
	}
});

test("a refusal under a status or a reason that a Response cannot be made with still says what it says", async () => {
	for (const [status, reason] of [
		[999, "Request denied"],
		[503, "Indisponible — réessayez"],
	] as const) {
		// What `fetch` hands over has any of them, as the server sent it.
		const refusing = async () =>
			Object.defineProperties(new Response("come back later", { status: 500 }), {
				status: { value: status },
				statusText: { value: reason },
			});
		await assert.rejects(
			readMcpServer({
				name: "x",
				url: "https://mcp.example/mcp",
				headers: { "x-api-key": "CANARY" },
				fetch: refusing,
			}),
			/status \d+: come back later/,
			reason,
		);
	}
});
