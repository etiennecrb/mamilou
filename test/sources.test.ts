// The pages under an answer that used the web, and the marks that cite them in its text: which pages, in what order,
// which numbers, and that a mark is drawn only for a page the turn's web tools returned.
import assert from "node:assert/strict";
import { test } from "node:test";

const { turnPages } = await import("../src/ui/sources.tsx");
const { assistantExtension } = await import("../src/agent/tools.ts");
const { markdown } = await import("../src/ui/markdown.ts");
const { Entries } = await import("../src/ui/chat.tsx");
const { Live } = await import("../src/ui/live.tsx");

const SEARCH = "mcp__exa__web_search_exa";
const FETCH = "mcp__exa__web_fetch_exa";

/** A search's result as Exa writes it: each page's title, then its address. */
const results = (...pages: [title: string, url: string][]) =>
	pages.map(([title, url]) => `Title: ${title}\nURL: ${url}\nText: …`).join("\n\n");

const html = async (node: { toString(): string | Promise<string> }) => String(await node.toString());

test("an answer's pages come marked first, numbered as it first cites them, then linked, read whole, and found", () => {
	const calls = [
		{
			name: SEARCH,
			result: results(
				["Found only", "https://found.example/a"],
				["Marked second", "https://two.example/b"],
				["Linked", "https://linked.example/c"],
				["Marked first", "https://one.example/d/"],
			),
		},
		{ name: FETCH, result: "# Read whole\nURL: https://read.example/e\n\nThe page." },
	];
	const answer = [
		"Claim one [7](https://one.example/d#section).",
		"Claim two [3](https://two.example/b) and again one [9](https://one.example/d).",
		"See [the linked page](https://linked.example/c), and a made-up one [4](https://nowhere.example/x).",
	].join(" ");
	const { sources, marks } = turnPages([answer], calls);
	assert.deepEqual(
		sources.map((source) => source.title),
		["Marked first", "Marked second", "Linked", "Read whole", "Found only"],
	);
	// The app's numbers, by first citation: the model's own digits do not count, and a page it made up has none.
	assert.deepEqual(
		[...marks.entries()],
		[
			["https://one.example/d", 1],
			["https://two.example/b", 2],
		],
	);
});

test("a mark is drawn only for a page the turn returned, with the app's number, and names its site", () => {
	const marks = new Map([["https://www.lemonde.fr/article", 2]]);
	const out = markdown(
		"Le vote est reporté [5](https://www.lemonde.fr/article). Voir [5](https://ailleurs.example/x) et [Le Monde](https://www.lemonde.fr/article).",
		"fr",
		undefined,
		marks,
	);
	assert.match(
		out,
		/<a href="https:\/\/www\.lemonde\.fr\/article" target="_blank" rel="noopener noreferrer" class="source-mark" aria-label="Source 2 : lemonde\.fr" data-tooltip="lemonde\.fr" data-side="top" data-align="center">2<\/a>\./,
	);
	assert.match(out, /<a href="https:\/\/ailleurs\.example\/x" target="_blank" rel="noopener noreferrer">5<\/a>/);
	assert.match(
		out,
		/<a href="https:\/\/www\.lemonde\.fr\/article" target="_blank" rel="noopener noreferrer">Le Monde<\/a>/,
	);
	assert.doesNotMatch(markdown("[1](https://www.lemonde.fr/article)", "fr"), /source-mark/, "without marks, a link");
});

test("a page is cited by the link the text is drawn with, whatever its address holds", () => {
	const drawn = (url: string, answer: string) => {
		const { marks } = turnPages([answer], [{ name: SEARCH, result: results(["Page", url]) }]);
		return { numbers: [...marks.values()], marked: markdown(answer, "en", undefined, marks).includes("source-mark") };
	};
	const mars = "https://fr.wikipedia.org/wiki/Mars_(mythologie)";
	for (const [url, answer] of [
		[mars, `The god [1](${mars}).`],
		[mars, `The god [1](<${mars}>).`],
		[mars, `The god [1](${mars} "On Wikipedia").`],
		[mars, "The god [1][mars].\n\n[mars]: https://fr.wikipedia.org/wiki/Mars_%28mythologie%29"],
		["https://shop.example/find?a=1&b=2", "Sold here [1](https://shop.example/find?a=1&amp;b=2)."],
		["https://shop.example/find?a=1|2", "Sold here [1](https://shop.example/find?a=1|2)."],
	] as const) {
		assert.deepEqual(drawn(url, answer), { numbers: [1], marked: true }, answer);
	}
	// Text that only looks like a link is drawn as text, so it cites nothing.
	const code = "Write `[1](https://one.example/d)` to cite it.";
	assert.deepEqual(drawn("https://one.example/d", code), { numbers: [], marked: false });
});

let nextId = 1;
const user = (text: string) => ({
	id: nextId++,
	kind: "pi.user",
	model: [{ role: "user", content: text, timestamp: 0 }],
});
const message = (content: unknown[], stopReason: string) => ({
	role: "assistant",
	content,
	stopReason,
	usage: {},
	api: "x",
	provider: "x",
	model: "x",
	timestamp: 1000,
});
const response = (content: unknown[], stopReason = "stop") => ({
	id: nextId++,
	kind: "pi.assistant",
	model: [message(content, stopReason)],
});
const result = (toolCallId: string, toolName: string, text: string) => ({
	id: nextId++,
	kind: "pi.tool-result",
	model: [
		{ role: "toolResult", toolCallId, toolName, content: [{ type: "text", text }], isError: false, timestamp: 0 },
	],
});
// biome-ignore lint/suspicious/noExplicitAny: test fixtures stand in for Pi Durable's records
const view = (entries: unknown[], docs: object = {}) => ({ conversation: { id: 3 }, entries, docs }) as any;

/** A turn that searched once: two pages found, the second marked by the answer. */
const searched = () => [
	user("Quoi de neuf ?"),
	response([{ type: "toolCall", id: "search-1", name: SEARCH, arguments: { query: "actualité" } }], "toolUse"),
	result(
		"search-1",
		SEARCH,
		results(["Une page", "https://www.franceinfo.fr/a"], ["Un article", "https://www.lemonde.fr/b"]),
	),
];

test("an answer that used the web ends with a chip per page, the marked ones first and numbered as in its text", async () => {
	const out = await html(
		Entries({
			view: view([
				...searched(),
				response([{ type: "text", text: "Le vote est reporté [1](https://www.lemonde.fr/b)." }]),
			]),
			language: "fr",
		}),
	);
	assert.match(out, /class="source-mark" aria-label="Source 1 : lemonde\.fr"[^>]*>1<\/a>\./);
	assert.match(
		out,
		/<ul id="sources-search-1" class="answer-sources" aria-label="Sources"><li><a class="source-chip" href="https:\/\/www\.lemonde\.fr\/b" target="_blank" rel="noopener noreferrer" data-mark="1"><span class="source-mark">1<\/span><span class="source-chip-site">lemonde\.fr<\/span><span class="source-chip-title">Un article<\/span><\/a><\/li><li><a class="source-chip" href="https:\/\/www\.franceinfo\.fr\/a" target="_blank" rel="noopener noreferrer"><svg[^>]*>.*?<\/svg><span class="source-chip-site">franceinfo\.fr<\/span><span class="source-chip-title">Une page<\/span><\/a><\/li><\/ul>/,
		"a page the answer does not mark has a globe and no number",
	);
	assert.doesNotMatch(out, /answer-sources-fold|data-folded/, "two pages fold nothing");
	assert.ok(out.indexOf("answer-sources") < out.indexOf("answer-toolbar"), "above the answer's toolbar");

	const offline = await html(
		Entries({ view: view([user("Bonjour"), response([{ type: "text", text: "Bonjour !" }])]), language: "fr" }),
	);
	assert.doesNotMatch(offline, /answer-sources|source-mark/, "an answer without the web has neither");
});

test("past four pages, an answer's chips fold those it does not mark under +N more, in English and French", async () => {
	const pages: [string, string][] = [1, 2, 3, 4, 5, 6].map((n) => [
		n === 6 ? "" : `Page ${n}`,
		`https://site${n}.example/p`,
	]);
	const entries = [
		user("Search"),
		response([{ type: "toolCall", id: "search-6", name: SEARCH, arguments: { query: "six" } }], "toolUse"),
		result("search-6", SEARCH, results(...pages)),
		response([{ type: "text", text: "Five [1](https://site5.example/p), two [2](https://site2.example/p)." }]),
	];
	const out = await html(Entries({ view: view(entries), language: "en" }));
	const chips = [...out.matchAll(/<li( data-folded="true")?><a class="source-chip" href="https:\/\/(site\d)/g)].map(
		(match) => `${match[2]}${match[1] ? " folded" : ""}`,
	);
	assert.deepEqual(chips, ["site5", "site2", "site1", "site3", "site4 folded", "site6 folded"]);
	assert.match(
		out,
		/<li class="answer-sources-fold"><details id="sources-search-6-more"><summary class="source-chip">\+2 more<\/summary><\/details><\/li><\/ul>/,
	);
	assert.match(
		out,
		/<span class="source-chip-site">site6\.example<\/span><\/a>/,
		"a page without a title shows its site alone",
	);
	const fr = await html(Entries({ view: view(entries), language: "fr" }));
	assert.match(fr, /<summary class="source-chip">\+2 de plus<\/summary>/);

	// A page a mark cites always has its chip, so a fifth mark lights one too.
	const cites = [1, 2, 3, 4, 5].map((n) => `[${n}](https://site${n}.example/p)`).join(" ");
	const cited = await html(
		Entries({ view: view([...entries.slice(0, 3), response([{ type: "text", text: cites }])]), language: "en" }),
	);
	assert.match(cited, /<li><a class="source-chip" href="https:\/\/site5\.example\/p"[^>]*data-mark="5"/);
	assert.match(cited, /<li data-folded="true"><a class="source-chip" href="https:\/\/site6/);
	assert.match(cited, /\+1 more/);
});

test("a mark has its number while the answer is still written, and no list until it is done", async () => {
	const live = {
		run: { taskId: 1, inputs: [] },
		generation: { message: message([{ type: "text", text: "Reporté [4](https://www.lemonde.fr/b)" }], "stop") },
	};
	const out = await html(Live({ view: view(searched(), { "pi.live": live }), language: "fr" }));
	assert.match(out, /class="source-mark"[^>]*>1<\/a>/);
	assert.doesNotMatch(out, /answer-sources/);
});

test("the model is told to mark the pages it cites, and to leave the list to the page, only while the conversation has web tools", async () => {
	const prompt = async (webTools: boolean) => {
		const sections = assistantExtension({ timeZone: "UTC", computer: false }).sections ?? [];
		// The request's agent: Exa's extension is there only while the conversation has the web.
		const input = { agent: { extensions: webTools ? [{ name: "mcp-exa" }] : [], tools: [] } } as never;
		const parts = await Promise.all(sections.map((part) => part.render(input, {} as never)));
		return parts.map(String).join("\n\n");
	};
	const withWeb = await prompt(true);
	assert.match(withWeb, /Markdown link whose text is a number/);
	assert.match(withWeb, /do not end with a list of sources/);
	assert.doesNotMatch(await prompt(false), /Markdown link whose text is a number/);
});
