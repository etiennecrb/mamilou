// The global search end to end: Ann on `ann.localhost` and Bob on `bob.localhost`, as without Cloudflare Access. Each
// finds only what they read, archived conversations included, and an empty query gives the latest conversations and
// the actions. The dev model stands in for a real one.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { ChatSummary } from "../src/agent/chat-list.ts";
import { initialNotes } from "../src/agent/note-model.ts";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-search-"));
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
for (const name of ["SIGN_IN", "ACCESS_TEAM", "ACCESS_AUD", "IDENTITY_HEADER", "TRUSTED_PROXIES", "FAMILY"]) {
	delete process.env[name];
}
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { createApp } = await import("../src/server/app.tsx");
const { ASK_TOOL } = await import("../src/agent/ask.ts");
const { firstMessage } = await import("../src/agent/steps.ts");
const { find, GROUP_MAX, snippetOf, TEXT_CONVERSATIONS, written } = await import("../src/agent/search.ts");
type Agent = Awaited<ReturnType<typeof openAgent>>;
type Me = ReturnType<Agent["as"]>;

const ANN = "ann@localhost";

/** Starts `my` new chat with `text`, and waits for its answer. */
async function chat(my: Me, text: string): Promise<ConversationId> {
	const id = await my.start({ text, files: [] }, `search-${text.replaceAll(/\W+/g, "-").slice(0, 40)}`, "en");
	await (await my.get(id))?.waitForIdle(context);
	return id;
}

/** What the search answers `person` for `query`, as the dialog asks for it. */
async function search(app: ReturnType<typeof createApp>, person: "ann" | "bob", query: string): Promise<string> {
	const response = await app.fetch(
		new Request(`http://${person}.localhost/search?q=${encodeURIComponent(query)}`, {
			headers: { "hx-request": "true" },
		}),
	);
	assert.equal(response.status, 200);
	return response.text();
}

test("the search finds only what each person reads, archived conversations too, and never another's private things", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	const ann = agent.as(ANN);
	try {
		const secret = await chat(ann, "Please add Zanzibar to my packing list");
		const shared = await chat(ann, "check the time for the quokka outing");
		await ann.share(shared, true);
		const archived = await chat(ann, "check the time for the wombat outing");
		await ann.changeThread(archived, "archive");

		// Ann finds her private conversation by what it says, and the note it started by its body.
		const hers = await search(app, "ann", "zanzibar");
		assert.ok(hers.includes(`href="/c/${secret}"`), "her conversation, by its text");
		const packing = (await ann.notes.read()).notes.find((note) => note.title === "Packing list");
		assert.ok(packing, "the list was started");
		assert.ok(hers.includes(`href="/notes/${packing.id}"`), "her note, by its body");
		assert.ok(hers.includes("Zanzibar"), "a snippet of what matched");

		// Bob finds none of it, by its words or by the note's name, but finds what she shared.
		const bobs = await search(app, "bob", "zanzibar");
		assert.ok(!bobs.includes(`/c/${secret}`));
		assert.ok(!bobs.includes(`/notes/${packing.id}`));
		assert.match(bobs, /Nothing matches/);
		assert.ok(!(await search(app, "bob", "packing")).includes(`/notes/${packing.id}`));
		assert.ok(
			(await search(app, "bob", "quokka")).includes(`href="/c/${shared}"`),
			"a shared conversation is his to find",
		);

		// An archived conversation, out of the sidebar, is found, and says it is archived.
		const wombat = await search(app, "ann", "wombat");
		assert.match(wombat, new RegExp(`href="/c/${archived}"[^]*?Archived`));

		// An empty query gives the latest conversations, the archived one aside, and the actions.
		const empty = await search(app, "ann", "");
		assert.match(empty, /Recent conversations/);
		assert.ok(empty.includes(`href="/c/${shared}"`));
		assert.ok(!empty.includes(`href="/c/${archived}"`));
		assert.match(empty, /New conversation/);
		assert.match(empty, /data-search-action="settings"/);
		assert.match(empty, /data-search-action="theme-dark"/);
		assert.ok(!(await search(app, "bob", "")).includes(`/c/${secret}`));
	} finally {
		await agent.close();
	}
});

/** A conversation summary for the search's own tests. */
function summary(id: number, title: string, at: number, archived = false): ChatSummary {
	return {
		id: id as ConversationId,
		title,
		pinned: false,
		archived,
		mine: true,
		owner: { email: ANN, name: "Ann" },
		shared: false,
		lastMessageAt: at,
		running: false,
		waiting: false,
		notes: [],
	};
}

test("a card's answer is found by what was picked, never by what the app told the model beside it", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	try {
		const ann = agent.as(ANN);
		const id = await chat(ann, "ask me where to start");
		const conversation = await ann.get(id);
		assert.ok(conversation);
		const asked = (await conversation.entries({}, 100, undefined, context)).items
			.flatMap((entry) => firstMessage(entry, "assistant")?.content ?? [])
			.find((part) => part.type === "toolCall" && part.name === ASK_TOOL);
		assert.ok(asked?.type === "toolCall");
		assert.equal(await ann.answer(conversation, asked.id, { picked: [[0]], texts: [""] }, "en"), "sent");
		await conversation.waitForIdle(context);
		const found = new RegExp(`href="/c/${id}"`);
		assert.match(await search(app, "ann", "kitchen"), found);
		assert.doesNotMatch(await search(app, "ann", "this conversation"), found);
	} finally {
		await agent.close();
	}
});

test("titles are searched on every keystroke, messages only from three characters on and over the latest conversations", async () => {
	const conversations = Array.from({ length: TEXT_CONVERSATIONS + 20 }, (_, index) =>
		summary(index + 1, index === 0 ? "Météo de demain" : `Chat ${index + 1}`, index),
	);
	const read: number[] = [];
	const sources = {
		conversations,
		notes: initialNotes(),
		schedules: [],
		documents: false,
		textOf: async (id: ConversationId) => {
			read.push(id);
			return written(id === 2 ? "we talked about the weather" : "");
		},
	};
	const short = await find(sources, "me", "en");
	assert.deepEqual(read, [], "two letters search titles alone");
	assert.equal(short.groups.find((group) => group.group === "conversations")?.results[0]?.title, "Météo de demain");

	const long = await find(sources, "meteo", "en");
	assert.equal(long.groups[0]?.results[0]?.key, "c1", "without accents, by title");
	assert.equal(read.length, TEXT_CONVERSATIONS, "the latest conversations are read, once each");
	assert.ok(Math.min(...read) > conversations.length - TEXT_CONVERSATIONS, "and only they");

	const body = await find({ ...sources, conversations: conversations.slice(0, 3) }, "weather", "en");
	const results = body.groups[0]?.results ?? [];
	assert.equal(results[0]?.key, "c2");
	assert.equal(results[0]?.snippet, "we talked about the weather");
	assert.ok(results.length <= GROUP_MAX);
});

test("a title match comes before a body match, and each group shows at most eight", async () => {
	const conversations = Array.from({ length: 20 }, (_, index) =>
		summary(index + 1, index === 0 ? "Old garden plans" : `Chat ${index + 1}`, index === 0 ? 0 : 100 + index),
	);
	const found = await find(
		{
			conversations,
			notes: initialNotes(),
			schedules: [],
			documents: false,
			textOf: async () => written("something about the garden"),
		},
		"garden",
		"en",
	);
	const results = found.groups[0]?.results ?? [];
	assert.equal(results.length, GROUP_MAX);
	assert.equal(results[0]?.title, "Old garden plans", "the oldest, by its title, before the latest by their text");
	assert.equal(results[1]?.title, "Chat 20", "then the latest first");
});

test("a snippet maps what matched without accents back to the text as written", () => {
	const text = `${"x ".repeat(40)}Le café de la Météo est ouvert`;
	assert.equal(snippetOf(written(text), ["meteo"])?.includes("Météo"), true);
	assert.match(snippetOf(written(text), ["meteo"]) ?? "", /^…/);
	assert.equal(snippetOf(written("nothing here"), ["meteo"]), undefined);
	// Cut among emoji, each two characters long, it holds no half of one: at one of two lengths, each end falls in one.
	for (const before of ["", "a"]) {
		const crowded = `${before}${"🍋".repeat(200)}meteo${"🍋".repeat(200)}`;
		const snippet = snippetOf(written(crowded), ["meteo"]) ?? "";
		assert.match(snippet, /^…(?:🍋)+meteo(?:🍋)+…$/u);
		assert.ok(snippet.isWellFormed());
	}
});

test("documents, scheduled tasks and apps are found by name, then by their words, the archived and hidden left out", async () => {
	const by = { by: "page" as const, at: 0 };
	const file = (id: number, name: string, description: string) => ({
		id,
		name,
		description,
		current: { sha: "0".repeat(64), size: 1, type: "text/plain", at: 0, by },
		versions: [],
		added: by,
	});
	const schedule = (id: number, title: string, prompt: string, archived?: true) => ({
		schedule: {
			id,
			title,
			prompt,
			rule: { repeat: "daily" as const, time: "07:30" },
			setBy: ANN,
			setAt: 0,
			changedBy: ANN,
			changedAt: 0,
			...(archived ? { archived } : {}),
		},
		runs: [],
	});
	const sources = {
		conversations: [],
		notes: initialNotes(),
		schedules: [schedule(1, "Morning post", "Check the garden"), schedule(2, "Garden watering", "x", true)],
		libraries: [
			{ note: 4, owner: "Family", data: { next: 3, files: [file(1, "lease.pdf", "The garden flat's lease")] } },
		],
		apps: {
			apps: [
				{ app: "me/garden_jobs", owner: "me", description: "What to do outside", roles: [] },
				{ app: "me/garden_secret", owner: "me", description: "", roles: [] },
			],
			waiting: [],
			hidden: ["me/garden_secret"],
		},
		documents: true,
		textOf: async () => written(""),
	};
	const found = await find(sources, "garden", "en");
	const group = (name: string) => found.groups.find((each) => each.group === name)?.results ?? [];
	assert.deepEqual(
		group("documents").map((result) => [result.title, result.href, result.snippet, result.project]),
		[["lease.pdf", "/library#library-file-4-1", "The garden flat's lease", "Family"]],
	);
	assert.deepEqual(
		group("scheduled").map((result) => [result.title, result.href]),
		[["Morning post", "/scheduled#schedule-1"]],
		"by its prompt; the archived one is left out",
	);
	assert.deepEqual(
		group("apps").map((result) => [result.title, result.href]),
		[["Garden jobs", "/apps/me/garden_jobs"]],
		"the hidden one is left out",
	);
	assert.deepEqual(
		group("actions").map((result) => result.key),
		[],
		"no action is called garden",
	);
	const pages = (await find(sources, "", "en")).groups.find((each) => each.group === "actions")?.results ?? [];
	assert.ok(pages.some((result) => result.href === "/library") && pages.some((result) => result.href === "/apps"));
	assert.deepEqual(
		(await find(sources, "proj", "en")).groups.find((each) => each.group === "actions")?.results.map((r) => r.href),
		["/projects"],
		"the Projects page is one of them",
	);
});
