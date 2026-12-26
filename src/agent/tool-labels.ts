// What the interface calls a tool. The tools the app ships with have their own copy in `i18n.ts`; one a built-in
// connector's server adds is named by the model once that server is listed, the way a conversation is titled, and shows
// its id until then. A tool of a connector the owner added goes by its own title there (`connector-host.ts`). This is
// display naming only: the model keeps seeing the `mcp__<server>__<tool>` names.

import type { Api, Model, Models } from "@earendil-works/pi-ai";
import { toolLabelKey } from "../extensions/connectors/connector-model.ts";
import { type Charge, completeText } from "../shared/complete.ts";
import type { Language } from "../shared/language.ts";
import { cleanAnswer, oneLine } from "../shared/text.ts";

/**
 * Labels written by the model: tool name → language → label. Filled in place, so a page rendered before the answer
 * arrives shows the fallback until its next snapshot.
 */
export type ToolLabels = Record<string, Partial<Record<Language, string>>>;

/** One tool the model is asked to name, with the description it is asked to read. */
type ToolLabelSource = { name: string; description: string };

/**
 * The instruction of the naming request. The dev model recognizes it, so it can answer without a real model; keep
 * the whole prompt unchanged when a test depends on it.
 */
export const TOOL_LABEL_PROMPT = [
	"You name the tools of a chat assistant's toolbox, for the small card the interface shows while a tool runs.",
	"For each tool, write one label in English and one in French, in the style of the others: the English label says",
	'what is happening ("Searching the web"), the French one names the action ("Recherche sur le web").',
	"",
	"- Three words at most, no final period, no quotes, no Markdown, and never the tool's own name.",
	"- Say what the tool does, not how it is built.",
	"",
	'Answer with JSON only: {"<tool>": {"en": "...", "fr": "..."}}, one entry per tool, nothing else.',
].join("\n");

/** How long the request that names unknown tools may take before their ids stand as names. */
const TIMEOUT_MS = 15_000;
/** Longest label shown on a tool card; the model is asked for shorter, and a longer one is cut. */
const LABEL_MAX = 40;
/** How much of a tool description the naming request carries. */
const DESCRIPTION_MAX = 300;

/** Whether the interface has copy for this tool, rather than needing the model to name it. */
export function needsToolLabel(name: string): boolean {
	return toolLabelKey(name) === undefined;
}

const MCP_PREFIX = "mcp__";

/**
 * `mcp__<server>__<tool>` taken apart at its first `__`, which a server's name never has and a tool's may; `undefined`
 * for a name that is not an MCP tool's.
 */
function mcpParts(name: string): { server?: string; tool: string } | undefined {
	if (!name.startsWith(MCP_PREFIX)) {
		return undefined;
	}
	const rest = name.slice(MCP_PREFIX.length);
	const cut = rest.indexOf("__");
	return cut === -1 ? { tool: rest } : { server: rest.slice(0, cut), tool: rest.slice(cut + 2) };
}

/** The tool half of `mcp__<server>__<tool>`, or the whole name when it is not an MCP tool. */
export function toolId(name: string): string {
	return mcpParts(name)?.tool ?? name;
}

/** A readable name for a tool nothing has labelled yet: `mcp__foo__update_ticket` → `foo · update_ticket`. */
export function humanizeToolName(name: string): string {
	const parts = mcpParts(name);
	if (parts === undefined) {
		return name;
	}
	return parts.server === undefined ? parts.tool : `${parts.server} · ${parts.tool}`;
}

/** The model's answer as a label: one line, no Markdown markers, no final period, at most LABEL_MAX characters. */
export function cleanLabel(answer: string): string | undefined {
	return cleanAnswer(answer.replace(/[`*]/g, ""), LABEL_MAX);
}

/**
 * The labels in the model's answer. Only the tools that were asked about are kept, and a tool whose label is
 * missing or unusable is left out rather than given a made-up one: the caller falls back to the tool's id.
 */
export function parseToolLabels(text: string, names: readonly string[]): ToolLabels {
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start === -1 || end <= start) {
		return {};
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text.slice(start, end + 1));
	} catch {
		return {};
	}
	if (typeof parsed !== "object" || parsed === null) {
		return {};
	}
	const answers = parsed as Record<string, unknown>;
	const labels: ToolLabels = {};
	for (const name of names) {
		const answer = answers[name];
		if (typeof answer !== "object" || answer === null) {
			continue;
		}
		const entry = answer as Record<string, unknown>;
		const en = typeof entry.en === "string" ? cleanLabel(entry.en) : undefined;
		const fr = typeof entry.fr === "string" ? cleanLabel(entry.fr) : undefined;
		if (en === undefined && fr === undefined) {
			continue;
		}
		labels[name] = { ...(en === undefined ? {} : { en }), ...(fr === undefined ? {} : { fr }) };
	}
	return labels;
}

/**
 * Ask the model to name tools the interface has no copy for. One completion for all of them, beside the transcript
 * like a title: it leaves nothing behind but the labels. Throws when the model returns an error.
 */
export async function generateToolLabels(
	models: Models,
	model: Model<Api>,
	tools: readonly ToolLabelSource[],
	signal: AbortSignal,
	charge: Charge,
): Promise<ToolLabels> {
	if (tools.length === 0) {
		return {};
	}
	const list = tools.map((tool) => `- ${tool.name}: ${oneLine(tool.description, DESCRIPTION_MAX)}`).join("\n");
	const answer = await completeText(
		models,
		model,
		{
			systemPrompt: TOOL_LABEL_PROMPT,
			text: list,
			maxTokens: 200 + 80 * tools.length,
			what: "tool label request",
			charge,
		},
		signal,
	);
	return parseToolLabels(
		answer,
		tools.map((tool) => tool.name),
	);
}

/**
 * The interface's names for the tools it has no copy for (see `ui/tool-name.ts`). One request for a built-in server's
 * tools each time it connects, only for the tools `i18n.ts` does not name, and not awaited: the fallback name shows
 * until the labels land, so a slow or failing model never holds up the app. `labels` is filled in place and read on
 * every render.
 */
export function toolNamer({ models, model, charge }: { models: Models; model: Model<Api>; charge(): Charge }) {
	const closing = new AbortController();
	const labels: ToolLabels = {};
	return {
		labels,
		name(tools: readonly ToolLabelSource[]): void {
			const unnamed = tools.filter((tool) => needsToolLabel(tool.name) && labels[tool.name] === undefined);
			if (unnamed.length === 0) {
				return;
			}
			void generateToolLabels(
				models,
				model,
				unnamed,
				AbortSignal.any([closing.signal, AbortSignal.timeout(TIMEOUT_MS)]),
				charge(),
			)
				.then((written) => Object.assign(labels, written))
				.catch((error) => {
					if (!closing.signal.aborted) {
						console.error("naming tools failed", error);
					}
				});
		},
		/** Ends the requests under way: the app closes. */
		close: () => closing.abort(),
	};
}
