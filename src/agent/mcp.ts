// Third-party services arrive through MCP. This bridge knows nothing about what a server offers: it exposes each tool
// a server lists as a Pi Durable tool named `mcp__<server>__<tool>`, the way pi itself does. The server of a built-in
// connector with a key is listed at every start (`openMcpServer`), so a provider adding, renaming or re-scheming a tool
// is picked up then, and the app never drifts from a hand-written client. The family's apps service is listed again
// while the app runs too (`apps-listing.ts`), and built from its last listing. A catalog connector's is built from
// the tools the owner reviewed (`storedMcpServer`), and connects only at its first call: what the owner saw is what is
// offered. Its tools are deferred (`McpListing.deferred`): a conversation's requests hold them only once a search found
// them (`tool-search.ts`), so a large server does not fill every request.

import {
	type ConversationId,
	defineExtension,
	defineTool,
	type Extension,
	section,
	type ToolRegistration,
} from "@earendil-works/pi-durable";
import { type CallToolResult, type ReadResourceResult, type Tool, toLlmContent } from "@earendil-works/pi-mcp";
import { PersonalKeyError } from "./mcp-auth.ts";
import { CONNECT_TIMEOUT_MS, type Keeper, keeper, type McpServerOptions, within } from "./mcp-connection.ts";
import { connectionLost, failureOf, type McpFailure } from "./mcp-failures.ts";
import { mcpExtensionName, mcpToolName } from "./mcp-names.ts";
import { parametersOf } from "./mcp-schema.ts";
import { keptScreen, screenPageOf } from "./mcp-screens.ts";

/**
 * What the app adds around the model's calls of a server's tools, without the model choosing it: a call of `tool` with
 * `args` in conversation `id` waits for `prepare` before it goes, and `settled` hears how it went, outside any commit:
 * no `result` for one that got none, whatever came of it.
 */
export type McpHooks = {
	prepare?(tool: string, args: Record<string, unknown>, id: ConversationId): Promise<void>;
	settled?(
		tool: string,
		args: Record<string, unknown>,
		result: CallToolResult | undefined,
		id: ConversationId,
	): Promise<void>;
	/**
	 * Whether the screen a call of `tool` showed is kept with the call, its page and its result, to draw as it was: a
	 * panel such as an upload's, which no later call lays out again. Otherwise the page draws it again when opened.
	 */
	keepsScreen?(tool: string): boolean;
	/**
	 * What the model reads instead of a call of `tool` that failed, or `undefined` to keep the failure as it is: an
	 * error result the server answered replaces its content, and an error thrown before or instead of an answer is
	 * thrown again with that text, its cause kept. The call's answer waits for it, so it may do something first.
	 */
	failed?(tool: string, failure: McpFailure): Promise<string | undefined> | string | undefined;
};

/**
 * A server the app itself calls, outside any conversation: a page's list or a person's click. Each goes through the
 * server's own connection, or the one of caller `as` (`Callers`), and is never retried after a lost connection unless
 * the tool may run twice.
 */
export type McpDirect = {
	call(name: string, args: Record<string, unknown>, as?: string): Promise<CallToolResult>;
	read(uri: string, as?: string): Promise<ReadResourceResult>;
	/** The tools the server lists now, which may differ from those the owner reviewed. */
	list(as?: string): Promise<Tool[]>;
};

export type McpServer = {
	/** The extension to install, carrying the server's tools and its instructions. */
	extension: Extension;
	/**
	 * The model-facing names with the descriptions the server gives them, for naming a tool the interface has no copy
	 * for.
	 */
	tools: readonly { name: string; description: string }[];
	/** For the startup log. */
	label: string;
	/** The server as the app calls it itself, for one whose connection is the family's rather than a person's. */
	direct?: McpDirect;
	/** Every extension of the server: `extension`, then the one of the tools set apart (`McpPart`), when some were. */
	extensions: readonly Extension[];
	close(): Promise<void>;
	/**
	 * Close once the requests under way have settled, for a server built again while calls may still be on it: they
	 * finish on the old connection rather than fail. Only a server with one connection has it.
	 */
	retire?(): Promise<void>;
	/**
	 * Close one connection of a server that keeps several: person `of`'s, for a server whose calls carry each person's
	 * own sign-in or key, once theirs changed, with those set aside after a refusal; or caller `of`'s, by its key
	 * (`Callers`), once that account is gone. A call under way on it fails, and their next call opens a new one, never
	 * going on with the old one's session.
	 */
	drop?(of: string): Promise<void>;
};

/** Whether the server says tool `tool` only reads and is idempotent, so that a call to it may run twice. */
function mayRunTwice(tool: Pick<Tool, "annotations"> | undefined): boolean {
	return tool?.annotations?.readOnlyHint === true && tool.annotations.idempotentHint === true;
}

/** The text of `result`'s content. */
function textOf(result: CallToolResult): string {
	return result.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n");
}

/**
 * A server's tools and guidance, as a keeper's connection lists them. With `deferred`, its tools are not offered to the
 * model until a search finds them (`tool-search.ts`): a catalog connector's, never a built-in one's.
 */
export type McpListing = { tools: Tool[]; instructions?: string; deferred?: true };

/**
 * How a call of tool `tool` (the server's name) with `args` in conversation `id` goes: through its connection, with
 * whom it acts as when each caller has their own (`Callers`), or the sentence the model reads when there is none.
 */
type KeeperOf = (
	id: ConversationId,
	tool: string,
	args: unknown,
) => Promise<{ keep: Pick<Keeper, "call">; as?: string } | { refused: string }>;

/** `text` as a tool's result carries it. */
const textPart = (text: string) => ({ type: "text" as const, text });

/** The result of a call that was not made: why, for the model. */
const notMade = (why: string) => ({ output: [textPart(why)], isError: true });

/**
 * Some of a server's tools set apart in an extension of their own, `name`, over the same connection, so that a
 * conversation can have them or not apart from the rest: the tools `tools` picks, with the part of the server's
 * guidance about them, `instructions`. Their names the model calls are the server's all the same.
 */
export type McpPart = { name: string; tools: (name: string) => boolean; instructions?: string };

/** The startup log's name for `server` with `count` tools. */
function toolsLabel(server: string, count: number): string {
	return `${server} (${count} tool${count === 1 ? "" : "s"})`;
}

/**
 * Extension `mcp-<server>` of `tools`, or `extensionName` when given, each called through the connection `keeperOf`
 * gives for its conversation; its section is `opening`, then the server's `instructions`, when there is either.
 */
function mcpExtension(
	server: string,
	listing: McpListing,
	keeperOf: KeeperOf,
	{
		opening,
		hooks,
		screens = false,
		extensionName = mcpExtensionName(server),
	}: { opening?: string; hooks?: McpHooks; screens?: boolean; extensionName?: string } = {},
) {
	const registrations: ToolRegistration[] = listing.tools.map((tool) => {
		const safe = mayRunTwice(tool);
		return defineTool({
			name: mcpToolName(server, tool.name),
			description:
				tool.description?.trim() || tool.title?.trim() || `The ${tool.name} tool of the ${server} MCP server.`,
			parameters: parametersOf(tool),
			// Rerun a crashed call only when the server says it only reads and is idempotent: Exa's research agent
			// is read-only but starts a new billed run, so it stays unsafe.
			...(safe ? { replay: "safe" as const } : {}),
			...(listing.deferred === true ? { deferred: true as const } : {}),
			execute: async (args, api) => {
				// Its connection is chosen last: the server may be built again while `prepare` waits, its old ones closed.
				await hooks?.prepare?.(tool.name, args, api.conversationId);
				const through = await keeperOf(api.conversationId, tool.name, args);
				if ("refused" in through) {
					return notMade(through.refused);
				}
				let result: CallToolResult;
				try {
					result = await through.keep.call(tool.name, args, safe);
				} catch (error) {
					const lost = connectionLost(error);
					if (lost !== undefined) {
						return notMade(lost);
					}
					await hooks?.settled?.(tool.name, args, undefined, api.conversationId);
					const failure = failureOf(error);
					const instead = failure === undefined ? undefined : await hooks?.failed?.(tool.name, failure);
					throw instead === undefined ? error : new Error(instead, { cause: error });
				}
				await hooks?.settled?.(tool.name, args, result, api.conversationId);
				const failed = result.isError === true;
				const instead = failed ? await hooks?.failed?.(tool.name, { answered: true, text: textOf(result) }) : undefined;
				const content = instead === undefined ? toLlmContent(result) : [textPart(instead)];
				// A screen the server drew for this call, for a connection that said the app draws them: the page draws it
				// again from the call's arguments when the person opens it, and the transcript keeps that there is one,
				// never what it showed; but a panel the hooks keep is kept, its page and its few fields, to draw as it was.
				const screen = screens && !failed && screenPageOf(tool) !== undefined && result.structuredContent !== undefined;
				const panel =
					screen && hooks?.keepsScreen?.(tool.name) === true ? keptScreen(tool, result, through.as) : undefined;
				const nothing = `${server}/${tool.name} ${failed ? "reported an error" : "returned nothing"}.`;
				return {
					output: content.length > 0 ? content : [textPart(nothing)],
					...(failed ? { isError: true } : {}),
					details: {
						server,
						tool: tool.name,
						...(screen ? { screen: true } : {}),
						...(panel === undefined ? {} : { panel }),
					},
				};
			},
		});
	});

	const said = [opening?.trim(), listing.instructions?.trim()].filter((text) => text !== undefined && text !== "");
	const extension = defineExtension({
		name: extensionName,
		sections: said.length === 0 ? [] : [section(extensionName, () => said.join("\n\n"))],
		tools: registrations,
	});
	return {
		extension,
		extensions: [extension],
		tools: registrations.map((tool) => ({ name: tool.name, description: tool.description })),
		label: toolsLabel(server, registrations.length),
	};
}

/** What the server open on `keep` lists and says, within the connect timeout, so a silent server holds nothing up. */
async function listingOf(keep: Keeper, options: McpServerOptions): Promise<McpListing> {
	const first = await keep.current();
	const tools = await within(
		first.listTools(),
		options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS,
		`listing the ${options.name} MCP server's tools`,
	);
	const instructions = first.instructions?.trim();
	return { tools, ...(instructions === undefined || instructions === "" ? {} : { instructions }) };
}

/**
 * Connects to one MCP server and turns the tools it lists into an extension. Throws when the server cannot be reached
 * or listed: the caller decides whether to go on without it.
 */
export async function openMcpServer(options: McpServerOptions): Promise<McpServer> {
	const keep = keeper(options);
	// A server that cannot list its tools is not a half-working one: close it and let the caller go on without, rather
	// than keep a session nothing can call.
	try {
		const listing = await listingOf(keep, options);
		return { ...mcpExtension(options.name, listing, async () => ({ keep })), close: () => keep.close() };
	} catch (error) {
		await keep.close();
		throw error;
	}
}

/** Connects to one MCP server once, for the owner's review: what it lists and says, then the connection closes. */
export async function readMcpServer(options: McpServerOptions): Promise<McpListing> {
	const keep = keeper(options);
	try {
		return await listingOf(keep, options);
	} finally {
		await keep.close();
	}
}

/** How long a person's connection stays open after its last call. */
const IDLE_MS = 10 * 60_000;

/**
 * Whom a server's calls act as, for a server each of whose callers has a connection of their own: the key of the one a
 * call of tool `tool` (the server's name) with `args` in conversation `id` acts as, or the sentence the model reads
 * when nobody may make it; and the server's options as caller `key`.
 */
export type Callers = {
	of(id: ConversationId, tool: string, args: unknown): Promise<string | { refused: string }>;
	optionsFor(key: string): McpServerOptions;
};

/**
 * An MCP server built from the tools and guidance the catalog stored, which it never lists again; it connects at its
 * first call. Its section opens with `opening`, what the connector is for. `hooks` add to the model's calls what the
 * app gives them; the app's own calls (`direct`) go as the app sends them. The tools `part` picks are in an extension
 * of their own, `part`, over the same connections. With `callers`, each call goes through its caller's connection,
 * opened at their first call and closed when idle (IDLE_MS), or when that caller is gone (`drop`); the app's own calls
 * too when they name one, else `options`'.
 */
export function storedMcpServer(
	options: McpServerOptions,
	listing: McpListing,
	opening: string,
	hooks?: McpHooks,
	part?: McpPart,
	callers?: Callers,
): McpServer {
	const keep = keeper(options);
	/** Each caller's connection, opened at their first call, and when it closes once idle. */
	const kept = new Map<string, { keep: Keeper; idle?: NodeJS.Timeout }>();
	/** The connection of caller `as`, or the server's own without one. */
	const keeperAs = (as: string | undefined): Keeper => {
		if (as === undefined || callers === undefined) {
			return keep;
		}
		const held = kept.get(as) ?? { keep: keeper(callers.optionsFor(as)) };
		kept.set(as, held);
		clearTimeout(held.idle);
		held.idle = setTimeout(() => {
			kept.delete(as);
			void held.keep.retire();
		}, IDLE_MS);
		held.idle.unref();
		return held.keep;
	};
	const keeperOf: KeeperOf = async (id, tool, args) => {
		if (callers === undefined) {
			return { keep };
		}
		const as = await callers.of(id, tool, args);
		return typeof as === "string" ? { keep: keeperAs(as), as } : as;
	};
	/** Every connection, the server's own first, each given up as `end` says. */
	const all = async (end: (keeping: Keeper) => Promise<void>) => {
		const keepers = [keep, ...[...kept.values()].map((held) => held.keep)];
		for (const held of kept.values()) {
			clearTimeout(held.idle);
		}
		kept.clear();
		await Promise.all(keepers.map(end));
	};
	// The app's own call of a tool may run again after a lost connection when the server says it only reads.
	const safeOf = (name: string) => mayRunTwice(listing.tools.find((tool) => tool.name === name));
	const screens = options.screens === true;
	const apart = part === undefined ? [] : listing.tools.filter((tool) => part.tools(tool.name));
	const main =
		part === undefined ? listing : { ...listing, tools: listing.tools.filter((tool) => !apart.includes(tool)) };
	const made = mcpExtension(options.name, main, keeperOf, { opening, hooks, screens });
	const extra =
		part === undefined
			? undefined
			: mcpExtension(
					options.name,
					{ tools: apart, ...(part.instructions === undefined ? {} : { instructions: part.instructions }) },
					keeperOf,
					{ hooks, screens, extensionName: part.name },
				);
	const tools = extra === undefined ? made.tools : [...made.tools, ...extra.tools];
	return {
		extension: made.extension,
		extensions: extra === undefined ? made.extensions : [made.extension, extra.extension],
		tools,
		label: toolsLabel(options.name, tools.length),
		direct: {
			call: (name, args, as) => keeperAs(as).call(name, args, safeOf(name)),
			read: (uri, as) => keeperAs(as).read(uri),
			list: (as) => keeperAs(as).list(),
		},
		async drop(as) {
			const held = kept.get(as);
			kept.delete(as);
			clearTimeout(held?.idle);
			await held?.keep.close();
		},
		close: () => all((keeping) => keeping.close()),
		retire: () => all((keeping) => keeping.retire()),
	};
}

/** Whose a server's calls are: the person a conversation's calls act as, and how to reach the server as them. */
export type Personal = {
	/**
	 * The person conversation `id` acts as, or the sentence the model reads where nobody's sign-in or key may go, or its
	 * person is not connected now: their call then sends nothing.
	 */
	personOf(id: ConversationId): Promise<string | { refused: string }>;
	/** The server's options as `person`: their sign-in, or their own key. */
	optionsFor(person: string): Promise<McpServerOptions>;
};

/**
 * An MCP server built from the reviewed tools, whose calls carry each person's own sign-in or key: one connection per
 * person, opened at their first call and closed when idle (IDLE_MS), when theirs changes (`drop`), or set aside once a
 * call of theirs is refused with a 401 (`setAside`).
 */
export function personalMcpServer(name: string, listing: McpListing, opening: string, personal: Personal): McpServer {
	// A person's keeper is in the map before its options are awaited: two calls at once share one connection.
	type Held = { keep: Promise<Keeper>; idle: NodeJS.Timeout | undefined };
	const open = new Map<string, Held>();
	/** The connections set aside (`setAside`), each with its person, until it has closed: `drop` and `close` close it. */
	const aside = new Map<Keeper, string>();
	let closed = false;
	/** Closes `person`'s connection, and those set aside: a call under way on any of them fails. */
	const drop = async (person: string) => {
		const held = open.get(person);
		open.delete(person);
		clearTimeout(held?.idle);
		const theirs = [...aside].flatMap(([keep, of]) => (of === person ? [keep] : []));
		await Promise.all([
			held?.keep.then(
				(keep) => keep.close(),
				() => undefined,
			),
			...theirs.map((keep) => keep.close()),
		]);
	};
	/**
	 * Sets `keep`, `person`'s connection, aside after a 401 to one of their calls: when it leaves their key kept, the
	 * server may have lost its session, which each of their calls would otherwise find refused again. Their next call
	 * opens a new one, and the calls under way on this one end there, unless `drop` or `close` closes it first. The
	 * refused call is not made again: it may not be safe to run twice.
	 */
	const setAside = async (person: string, held: Held, keep: Keeper) => {
		if (open.get(person) !== held) {
			return;
		}
		open.delete(person);
		clearTimeout(held.idle);
		aside.set(keep, person);
		await keep.retire().catch(() => undefined);
		aside.delete(keep);
	};
	/** `person`'s connection, opened when they have none, its idle time begun again; none once the server closed. */
	const connectionOf = (person: string): Held | undefined => {
		if (closed) {
			return undefined;
		}
		let held = open.get(person);
		if (held === undefined) {
			const opening = personal.optionsFor(person).then(keeper);
			held = { keep: opening, idle: undefined };
			open.set(person, held);
			// One that could not be made is not kept: the next call tries again.
			opening.catch(() => {
				if (open.get(person)?.keep === opening) {
					open.delete(person);
				}
			});
		}
		clearTimeout(held.idle);
		held.idle = setTimeout(() => void drop(person), IDLE_MS);
		held.idle.unref();
		return held;
	};
	/** What the model reads when a call is not made: `text`. */
	const refused = (text: string): CallToolResult => ({ content: [{ type: "text", text }], isError: true });
	/**
	 * Calls tool `tool` as the person conversation `id` acts as, through their connection as the call starts: one set
	 * aside or dropped while it opened gives way to the one they have then, so the call never goes out on a connection
	 * being closed, and goes once. Whose it is, and that they are connected, is read before each connection is taken: a
	 * Disconnect meanwhile leaves the call refused, never sent with nothing.
	 */
	const callFor = async (id: ConversationId, tool: string, args: Record<string, unknown>, safe: boolean) => {
		for (;;) {
			const person = await personal.personOf(id);
			if (typeof person !== "string") {
				return refused(person.refused);
			}
			const held = connectionOf(person);
			if (held === undefined) {
				return refused(`The ${name} MCP server is closed.`);
			}
			const keep = await held.keep;
			// Nothing is awaited from here to the call, which counts itself under way at once: `setAside` cannot close the
			// connection under it.
			if (open.get(person) === held) {
				return keep.call(tool, args, safe).catch((error: unknown) => {
					if (error instanceof PersonalKeyError && error.status === 401) {
						void setAside(person, held, keep);
					}
					throw error;
				});
			}
		}
	};
	const keeperOf: KeeperOf = async (id) => ({
		keep: { call: (tool, args, safe) => callFor(id, tool, args, safe) },
	});
	return {
		...mcpExtension(name, listing, keeperOf, { opening }),
		drop,
		/** Closes every person's connection, and those set aside, once each has closed. */
		async close() {
			closed = true;
			await Promise.all([...new Set([...open.keys(), ...aside.values()])].map(drop));
		},
	};
}
