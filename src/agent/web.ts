// The web pages a web tool's result lists, which the page shows as sources (`ui/sources.tsx`) and auto mode takes as
// addresses a call may fetch without a judge (`guard.ts`).

import { oneLine } from "./text.ts";

/** The tools whose results list web pages, one `URL:` line each: Exa's (`connector-model.ts`). */
export const WEB_TOOLS = "mcp__exa__";
/** Exa's tool that reads a page whole, where its search lists pages and gives a part of each. */
export const WEB_FETCH_TOOL = "mcp__exa__web_fetch_exa";
const SOURCE_TITLE_MAX = 120;

export type WebSource = { url: string; title: string };

/**
 * The web pages a web tool's result lists: each `URL:` line, named by the line before it, which is `Title: …` in a
 * search's results and `# …` in a fetched page. Only http and https addresses, each once.
 */
export function webSourcesOf(text: string): WebSource[] {
	const lines = text.split("\n");
	const sources = new Map<string, WebSource>();
	for (const [index, line] of lines.entries()) {
		const address = /^URL:\s*(\S+)\s*$/.exec(line.trim())?.[1];
		if (address === undefined || !URL.canParse(address)) {
			continue;
		}
		const url = new URL(address);
		if (url.protocol !== "https:" && url.protocol !== "http:") {
			continue;
		}
		const before = lines[index - 1]?.trim() ?? "";
		const named = /^(?:Title:|#+)\s*(.*)$/.exec(before)?.[1] ?? "";
		const title = oneLine(named, SOURCE_TITLE_MAX);
		if (!sources.has(url.href)) {
			sources.set(url.href, { url: url.href, title });
		}
	}
	return [...sources.values()];
}

/** An address as an answer and a result may each write it: without its fragment or a trailing slash. */
export function addressKey(address: string): string | undefined {
	if (!URL.canParse(address)) {
		return undefined;
	}
	const url = new URL(address);
	url.hash = "";
	return url.href.replace(/\/$/, "");
}
