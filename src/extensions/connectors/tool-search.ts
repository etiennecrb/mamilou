// The search of the tools of the connectors the owner added. Their tools are deferred (`mcp.ts`): no request holds them
// until the assistant looks for them, so a server with many tools costs a conversation only the ones it uses. The
// built-in connectors' tools and the app's own are sent at every request, as ever, the two of a routine's run aside.
//
// The tool is Pi Durable's `tool_search`, which ranks the deferred tools and loads the best matches, eight unless asked
// otherwise, for the rest of the conversation: after a compaction, and in a branch that starts after the search. The
// extension is the app's own, `connectors`. The app adds five things:
// - the tool's description and its section in the prompt, in plain words. The section lists each added connector the
//   conversation has on with a tool to find: the owner's label, the word to search with and the owner's sentence. The
//   word is the connector's id, which every one of its tools' names carries (`mcp__<id>__…`); the label's own words
//   find nothing, since the id is the label squashed into one word. It changes only with the conversation's
//   connectors, never when a tool is found, so the prompt's cache holds;
// - it finds the added connectors' tools alone, never the app's own that are deferred too, as those of a run;
// - a tool its person turned off for themselves is never found. Pi Durable alone would find it, and take
//   it out of the conversation's filter (`modelTools.remove`, which `connectors.ts` writes) as it loads it;
// - a tool's whole name finds that tool alone. Every added tool's name shares words with it, so Pi Durable alone would
//   load seven others beside it, for the rest of the conversation;
// - a call to a tool not found yet is answered with where to search. Pi Durable says only that the tool is not
//   available, and the assistant makes such calls: a server's guidance names its tools, and so does an older
//   conversation. A tool no search here would find keeps that plain answer: one on Never, the owner's or its person's.
//
// A conversation has the extension only while it has such a connector on (`select` in `connectors.ts`): it is not in
// the host's default list, and its tool is on Always, since it reads the app's own list and sends nothing out.

import {
	type Agent,
	AgentDoc,
	type AgentState,
	defineExtension,
	defineTool,
	type Extension,
	hook,
	section,
	ToolTask,
} from "@earendil-works/pi-durable";
import { createToolSearchTool, TOOL_SEARCH_TOOL_NAME } from "@earendil-works/pi-durable/tool-search";
import { num, obj, opt, str } from "@earendil-works/pi-schema";
import { mcpExtensionName } from "../../shared/mcp-names.ts";
import { type CatalogEntry, type CatalogState, catalogToolOf } from "./catalog-model.ts";
import { TOOL_SEARCH_EXTENSION } from "./connector-model.ts";
import type { ConnectorsNeeds } from "./connectors-needs.ts";

/** The search tool's name, Pi Durable's own: fixed, transcripts name it. */
export const TOOL_SEARCH_TOOL = TOOL_SEARCH_TOOL_NAME;

const DESCRIPTION =
	"Finds the tools of the services the administrator added, which you do not have until you look for them, and gives you the ones that match: you can call them from your next step, for the rest of the conversation. Search with the service's word, as your instructions list it, and a few words for what you want to do, as its tools would say it, usually in English. A tool's whole name finds that tool alone.";

const parameters = obj(
	{
		query: str({
			description: "The service's word, then a few words for what you want to do, usually in English.",
		}),
		limit: opt(num({ description: "How many tools to get at most. 8 when left out." })),
	},
	{ open: true },
);

/** The names conversation state `stored` leaves out of what it offers the model: the tools its person turned off. */
function leftOut(stored: AgentState | undefined): ReadonlySet<string> {
	const filter = stored?.modelTools;
	return new Set(Array.isArray(filter) ? [] : filter?.remove);
}

/**
 * The added connectors `agent` has on with a tool a search may find, in the catalog's order: a tool of theirs the model
 * may call, found already or not, so the list is the same before and after a search, and none its conversation leaves
 * out (`hidden`).
 */
function searchable(state: CatalogState | undefined, agent: Agent, hidden: ReadonlySet<string>): CatalogEntry[] {
	const found = new Set<CatalogEntry>();
	for (const tool of [...agent.deferred, ...agent.tools]) {
		const entry = tool.deferred === true && !hidden.has(tool.name) ? catalogToolOf(state, tool.name)?.entry : undefined;
		if (entry !== undefined) {
			found.add(entry);
		}
	}
	return Object.values(state?.entries ?? {}).filter((entry) => found.has(entry));
}

/** The prompt's section for `entries`, the added connectors a conversation can search; nothing without any. */
function searchGuide(entries: readonly CatalogEntry[]): string | undefined {
	if (entries.length === 0) {
		return undefined;
	}
	return [
		`The services the administrator added are not among your tools until you look for them with ${TOOL_SEARCH_TOOL}. Each has a word, which the names of all its tools carry:`,
		"",
		...entries.map((entry) => `- ${entry.label} (word: ${entry.id}): ${entry.sentence}`),
		"",
		'- Before you use one, search with its word and a few words for what you want to do: for a service whose word is "garden", the query "garden water the plants". The tools it finds are yours from your next step, for the rest of the conversation: do not search for them again.',
		"- The search matches words, never their meaning: use the ones the service's tools would use, usually in English, whatever language the person writes in.",
		"- The word alone finds only the first few tools of a service: always add words for the task. When the tool you need is not among those found, search again with other words.",
		"- Search before you say something can't be done: one of these services may do it.",
	].join("\n");
}

/**
 * What the model reads when it calls tool `name` before a search found it: where to search. The tool's whole name as
 * the query finds it alone. A search made in the same step loads its tools only once the step ends, so its call is
 * refused like any other: it is told to call again.
 */
function notFoundYet(name: string): string {
	return `You do not have ${name} yet: it is a tool of a service the administrator added, found by search. If a search you made in this same step found it, call it again now. Otherwise, call ${TOOL_SEARCH_TOOL} with the query "${name}", then call it again.`;
}

/**
 * Whether a search in the conversation whose state is `stored` would find tool `name`, which it has not found yet: a
 * tool of an added connector it has on, not on the owner's Never, neither left out by its person nor loaded already.
 */
function findable(
	state: CatalogState | undefined,
	stored: AgentState | undefined,
	name: string,
	offered: ConnectorsNeeds["offered"],
): boolean {
	const added = catalogToolOf(state, name);
	const extensions = stored?.extensions;
	const filter = stored?.modelTools;
	if (added === undefined || !offered(name) || Array.isArray(extensions) || Array.isArray(filter)) {
		return false;
	}
	return (
		extensions?.add?.includes(mcpExtensionName(added.entry.id)) === true &&
		filter?.remove?.includes(name) !== true &&
		filter?.add?.includes(name) !== true
	);
}

/**
 * The search extension, reading as they are now the connectors the owner added (`catalog`) and which of their tools the
 * model may be `offered`.
 */
export function toolSearchExtension(
	catalog: () => CatalogState | undefined,
	offered: ConnectorsNeeds["offered"],
): Extension {
	const base = createToolSearchTool();
	const search = defineTool({
		...base,
		description: DESCRIPTION,
		parameters,
		// Pi Durable's search, over the added connectors' tools its person did not turn off: it would load another
		// otherwise, and the others would take the places of the tools it may find.
		execute: async (args, api, context) => {
			const agent = await api.agent(context);
			const hidden = leftOut(await api.snapshot(AgentDoc, api.conversationId, context));
			const deferred = agent.deferred.filter(
				(tool) => !hidden.has(tool.name) && catalogToolOf(catalog(), tool.name) !== undefined,
			);
			const name = args.query.trim();
			if (agent.tools.some((tool) => tool.deferred === true && tool.name === name)) {
				return { output: [{ type: "text", text: `You have ${name} already: call it.` }], details: { loaded: [] } };
			}
			const named = deferred.some((tool) => tool.name === name);
			return base.execute(
				named ? { ...args, limit: 1 } : args,
				{ ...api, agent: async () => ({ ...agent, deferred }) },
				context,
			);
		},
	});
	return defineExtension({
		name: TOOL_SEARCH_EXTENSION,
		sections: [
			section("tool-search", async (input, context) => {
				const stored = await input.read.snapshot(AgentDoc, input.conversationId, context);
				return searchGuide(searchable(catalog(), input.agent, leftOut(stored)));
			}),
		],
		tools: [search],
		hooks: [
			hook(ToolTask, {
				// A call to a tool the request did not offer, which the Harness refused: one a search here would find is
				// answered with where to search, before the Harness's own line.
				afterTool: async (call, result, api, context) => {
					const refused = result.diagnostics?.some((diagnostic) => diagnostic.code === "tool_unavailable") === true;
					if (!refused || call.parent !== undefined) {
						return undefined;
					}
					const stored = await api.snapshot(AgentDoc, api.conversationId, context);
					return findable(catalog(), stored, call.name, offered)
						? { ...result, output: [{ type: "text" as const, text: notFoundYet(call.name) }] }
						: undefined;
				},
			}),
		],
	});
}
