// Transcript rendering: retried errors, queued messages, notices, the sidebar, and untrusted model output.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { ChatSummary } from "../src/agent/chat-list.ts";
import type { Note } from "../src/agent/note-model.ts";
import { preferredLanguage, t } from "../src/i18n.ts";

/** A summary's own fields: the person's, not shared, last written in now, as a list read today shows it. */
const MINE = { mine: true, owner: { email: "me@localhost", name: "Me" }, shared: false, lastMessageAt: Date.now() };

const { SCREEN_MESSAGE } = await import("../src/agent/apps-model.ts");
const { APPROVAL, GRANT } = await import("../src/agent/ask.ts");
const { CALENDAR_ANSWER } = await import("../src/agent/calendar.ts");
const { SCHEDULING } = await import("../src/agent/schedules.ts");
const { Entries } = await import("../src/ui/chat.tsx");
const { Live } = await import("../src/ui/live.tsx");
const { MessageMenu } = await import("../src/ui/message.tsx");
const { AppPage, ConnectorsPage } = await import("../src/ui/page.tsx");
const { ConversationPage, ThreadActions, ThreadHeader } = await import("../src/ui/conversation-page.tsx");
const { SearchDialog, SearchResultsList } = await import("../src/ui/search.tsx");
const { SettingsDialog } = await import("../src/ui/settings.tsx");
const { Sidebar, ThreadList, ThreadDialogs } = await import("../src/ui/sidebar.tsx");

let nextId = 1;
const user = (text: string, timestamp = 0) => ({
	id: nextId++,
	kind: "pi.user",
	model: [{ role: "user", content: text, timestamp }],
});
const assistant = (text: string, stopReason = "stop", errorMessage?: string) => ({
	id: nextId++,
	kind: "pi.assistant",
	model: [
		{
			role: "assistant",
			content: [{ type: "text", text }],
			stopReason,
			errorMessage,
			usage: {},
			api: "x",
			provider: "x",
			model: "x",
		},
	],
});
// biome-ignore lint/suspicious/noExplicitAny: test fixtures stand in for Pi Durable's records
const view = (entries: unknown[], docs: Record<string, unknown> = {}) => ({ conversation: {}, entries, docs }) as any;
const html = async (node: { toString(): string | Promise<string> }) => String(await node.toString());
/** `text` as the page holds it. */
const escaped = (text: string) => text.replaceAll("'", "&#39;");

test("an error that a retry recovered from is hidden", async () => {
	const out = await html(
		Entries({ view: view([user("hi"), assistant("", "error", "overloaded"), assistant("Hello!")]), language: "en" }),
	);
	assert.ok(out.includes("Hello!"));
	assert.ok(!out.includes("overloaded"));
});

test("an error that ended the run stays visible", async () => {
	const out = await html(Entries({ view: view([user("hi"), assistant("", "error", "overloaded")]), language: "en" }));
	assert.ok(out.includes("Something went wrong: overloaded"));
});

test("an earlier failed message is not hidden by a later answer to another message", async () => {
	const out = await html(
		Entries({ view: view([user("a"), assistant("", "error", "boom"), user("b"), assistant("ok")]), language: "en" }),
	);
	assert.ok(out.includes("boom"));
});

test("queued messages are shown as waiting", async () => {
	const inbox = {
		items: [
			{ id: 1, mode: "followUp", content: "first" },
			{ id: 2, mode: "followUp", content: "second" },
		],
	};
	const out = await html(
		Live({
			view: view([], { "pi.live": { run: { taskId: 1, inputs: [] } }, "pi.inbox": inbox }),
			language: "en",
		}),
	);
	assert.ok(out.includes(">first</div>"));
	assert.ok(out.includes(">second</div>"));
	assert.ok(out.includes("Queued, sent when the agent is free"));
	assert.ok(out.includes('data-busy="true"'));
});

test("a queued follow-up can be sent now, and a steer says it is read at the agent's next step", async () => {
	const inbox = {
		items: [
			{ id: 4, mode: "steer", content: "use the other route" },
			{ id: 5, mode: "followUp", content: "and the weather" },
		],
	};
	const live = (language: "en" | "fr") =>
		html(
			Live({
				view: {
					...view([], { "pi.live": { run: { taskId: 1, inputs: [] } }, "pi.inbox": inbox }),
					conversation: { id: 3 },
				},
				language,
			}),
		);
	const out = await live("en");
	assert.ok(out.includes("Queued, read at the agent&#39;s next step"));
	assert.ok(out.includes('hx-post="/c/3/queue/5/steer"'));
	assert.ok(!out.includes("/queue/4/steer"), "a steer has no Send now");
	assert.equal(out.split("<span>Send now</span></button>").length, 2);
	// Under it, the line that says why a limit refused it, hidden until then.
	assert.ok(out.includes('data-refusal="queued-5-refusal"'));
	assert.ok(
		out.includes('<span>Send now</span></button><p id="queued-5-refusal" class="limit-refusal" hidden=""></p>'),
	);
	assert.ok(!out.includes("queued-4-refusal"));
	// Each message keeps its node while the live part is morphed around it, the steps' container included before any.
	assert.ok(out.includes('<div class="space-y-3 empty:hidden"></div><div id="queued-4"'));
	assert.ok(out.includes('id="queued-5"'));
	const fr = await live("fr");
	assert.ok(fr.includes(`<span>${t("fr", "sendNow")}</span></button>`));
	assert.ok(fr.includes(t("fr", "queuedSteer")));
});

test("what was sent without typing waits as the transcript will draw it, never as the model reads it", async () => {
	const by = "marie@x";
	const people = { names: { [by]: "Marie" } };
	const authors = { viewer: "me@x", owner: "me@x", people } as never;
	const event = { title: "Dentist", result: "done" };
	const sent: { entry?: { kind: string; data: unknown }; shown: string }[] = [
		{
			entry: { kind: APPROVAL, data: { call: "held", tool: "note_edit", answer: "once", by } },
			shown: "Allowed once: Updating notes",
		},
		{
			entry: { kind: GRANT, data: { call: "asked", allowed: ["library/lease.pdf"], refused: [], by } },
			shown: "Allowed: library/lease.pdf",
		},
		{
			entry: { kind: CALENDAR_ANSWER, data: { call: "event", action: "create", events: [event], by } },
			shown: "Added to the calendar: Dentist",
		},
		{
			entry: { kind: SCHEDULING, data: { call: "plan", approved: true, title: "Weather", schedule: 1, by } },
			shown: "Scheduled: Weather",
		},
		{
			entry: { kind: SCREEN_MESSAGE, data: { call: "screen", app: "shopping", text: "The file is in", by } },
			shown: "The file is in",
		},
		{ shown: "Typed in Pi's own words" },
	];
	for (const [index, { entry, shown }] of sent.entries()) {
		const content = `<context>\nSent Tuesday.\n</context>\n${entry === undefined ? shown : "What the model reads"}`;
		const items = [
			{ id: 1, mode: "followUp", content, entry },
			{ id: 2, mode: "steer", content, entry },
		];
		const docs = { "pi.live": { run: { taskId: 1, inputs: [] } }, "pi.inbox": { items } };
		const waiting = await html(Live({ view: view([], docs), language: "en", authors }));
		assert.ok(waiting.includes(escaped(shown)), `${entry?.kind ?? "a message"} ${index} says what was sent`);
		assert.ok(!waiting.includes("Sent Tuesday") && !waiting.includes("What the model reads"), "not the model's text");
		assert.equal(waiting.split("own-message flex flex-col items-end gap-2 opacity-60").length, 3, "both dimmed");
		assert.ok(waiting.includes(t("en", "queued")) && waiting.includes(escaped(t("en", "queuedSteer"))));
		const placed = await html(
			Entries({
				view: view([{ id: nextId++, ...(entry ?? { kind: "pi.user" }), model: [{ role: "user", content }] }]),
				language: "en",
				authors,
			}),
		);
		assert.ok(placed.includes(escaped(shown)) && !placed.includes("Sent Tuesday"), "the same once placed");
		if (entry !== undefined) {
			assert.ok(waiting.includes("Marie") && placed.includes("Marie"), "both name who sent it");
		}
	}
});

test("a message that waits names who wrote it, and only the reader's own may be the one their page shows as pending", async () => {
	const people = { names: { "me@x": "Me", "marie@x": "Marie" } };
	const typed = (id: number, by: string) => ({
		id,
		mode: "followUp",
		content: "x",
		entry: { kind: "app.message", data: { text: `From ${by}`, files: [], by } },
	});
	const items = [typed(1, "me@x"), typed(2, "marie@x")];
	const out = await html(
		Live({
			view: view([], { "pi.live": { run: { taskId: 1, inputs: [] } }, "pi.inbox": { items } }),
			language: "en",
			authors: { viewer: "me@x", owner: "marie@x", people } as never,
			requests: {
				entries: new Map(),
				queued: new Map([
					[1, "request-of-mine"],
					[2, "request-of-marie"],
				]),
			} as never,
		}),
	);
	const [, mine = "", hers = ""] = out.split('<div id="queued-');
	assert.ok(mine.includes('data-request-id="request-of-mine"') && !mine.includes("message-author"));
	assert.ok(hers.includes("message-author") && hers.includes("Marie</div>") && hers.includes("From marie@x"));
	assert.ok(!hers.includes("data-request-id"), "never matched with a message of the reader's");
});

test("a notice is shown to the reader", async () => {
	const out = await html(
		Entries({
			view: view([{ id: nextId++, kind: "app.notice", data: { text: "No answer: the model returned an error." } }]),
			language: "en",
		}),
	);
	assert.ok(out.includes("No answer: the model returned an error."));
});

test("a message that went out on another model entry has a line above it, naming who picked it for others", async () => {
	// The entry's name is the owner's free text.
	const message = (text: string, by?: string) => ({
		id: nextId++,
		kind: "app.message",
		data: { text, files: [], by: "me@x", model: { entry: "<b>Deep</b>", ...(by === undefined ? {} : { by }) } },
		model: [{ role: "user", content: text, timestamp: 0 }],
	});
	const switched = (by?: string) => [user("first question"), assistant("ok"), message("second question", by)];
	const people = { names: { "me@x": "Me", "marie@x": "Marie" } };
	const own = { viewer: "me@x", owner: "me@x", people } as never;
	const shared = { viewer: "me@x", owner: "marie@x", people } as never;
	const render = async (entries: unknown[], authors: never, language: "en" | "fr" = "en") =>
		html(Entries({ view: view(entries), language, authors }));

	const mine = await render(switched("me@x"), own);
	assert.ok(mine.includes("<span>&lt;b&gt;Deep&lt;/b&gt; from here</span>"));
	assert.ok(!mine.includes("<b>Deep</b>"));
	assert.ok(mine.indexOf("first question") < mine.indexOf("from here"));
	assert.ok(mine.indexOf("from here") < mine.indexOf("second question"));
	// In a shared conversation, another person's pick names them; the reader's own, or MODELS's, names nobody.
	assert.ok((await render(switched("marie@x"), shared)).includes("&lt;b&gt;Deep&lt;/b&gt; from here, chosen by Marie"));
	assert.ok(
		(await render(switched("marie@x"), shared, "fr")).includes(
			"&lt;b&gt;Deep&lt;/b&gt; à partir d’ici, choisi par Marie",
		),
	);
	assert.ok((await render(switched("me@x"), shared)).includes("<span>&lt;b&gt;Deep&lt;/b&gt; from here</span>"));
	assert.ok((await render(switched(), shared)).includes("<span>&lt;b&gt;Deep&lt;/b&gt; from here</span>"));
	// A message that stayed on its entry has none.
	assert.ok(!(await render([user("first question"), assistant("ok")], own)).includes("from here"));
});

test("model output cannot inject HTML or script links", async () => {
	const out = await html(
		Entries({
			view: view([
				user("x"),
				assistant("<script>alert(1)</script> <img src=x onerror=alert(1)> [click](javascript:alert(1))"),
			]),
			language: "en",
		}),
	);
	assert.ok(!out.includes("<script>"));
	assert.ok(!out.includes("<img"));
	assert.ok(!out.includes('href="javascript:'));
});

test("user text is escaped", async () => {
	const out = await html(Entries({ view: view([user("<b>bold</b>")]), language: "en" }));
	assert.ok(out.includes("&lt;b&gt;bold&lt;/b&gt;"));
	assert.ok(!out.includes("<b>bold</b>"), "never as markup");
});

test("the sidebar lists conversations and marks the active one", async () => {
	const conversations = [
		{ id: 1, title: "Groceries", ...MINE },
		{ id: 2, title: "Trip planning", ...MINE },
	] as ChatSummary[];
	const out = await html(
		Sidebar({
			conversations,
			active: 2 as ChatSummary["id"],
			language: "en",
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.match(out, /href="\/"[^>]*data-tooltip="New chat \(Cmd\/Ctrl\+N\)"/);
	assert.match(out, /data-new-chat/);
	assert.match(out, /class="kbd ms-auto" data-shortcut/);
	assert.match(out, /aria-keyshortcuts="Meta\+N Control\+N"/);
	assert.match(out, /data-tooltip="Hide sidebar"/);
	assert.match(out, /href="\/c\/1"/);
	assert.ok(out.includes("Mamilou"));
	assert.ok(out.includes("Groceries"));
	assert.match(out, /<span>Search<\/span><kbd class="kbd ms-auto" data-search-shortcut="true">/);
	assert.match(out, /href="\/c\/2" aria-current="page"/);
	assert.match(out, /<nav aria-label="Conversations and notes">/);
	assert.ok(!out.includes('role="tablist"'), "no tabs: the notes have a page of their own");
	// The pages are rows under the search, before the list; Settings is at the foot, past a border, and the header has
	// only the button that hides the sidebar.
	assert.match(out, /<\/header><section class="scrollbar gap-0"><ul class="sidebar-pages"><li><a href="\/notes">/);
	assert.match(out, /Mamilou<\/span><button class="btn ms-auto"[^>]*data-sidebar-toggle/);
	assert.match(
		out,
		/<footer class="[^"]*border-t[^"]*"><button id="person" class="person" type="button" data-dialog-open="settings-dialog"/,
	);
	assert.doesNotMatch(out, /<footer.*data-tooltip/s, "no tooltip, which would widen the sidebar");
	// Preferences live in the dialog, not in the sidebar.
	assert.ok(!out.includes("data-theme-set"));
});

test("a page with a parent names it for a swipe back, and the pages a swipe opens the sidebar on name none", async () => {
	const frame = {
		conversations: [],
		language: "en",
		theme: "system",
		timeZone: "UTC",
		assetVersion: "test-build",
	} as const;
	const app = await html(AppPage({ ...frame, path: "/apps/me/shopping", title: "Shopping", main: "" }));
	assert.match(app, /<html lang="en" data-theme="system" data-back="\/apps">/);
	assert.match(app, /<div class="page-column relative flex min-w-0 flex-1 flex-col">/);
	// A connector's review stores nothing until confirmed: a stray swipe must not drop it.
	const notes = { notes: [] } as never;
	const review = await html(
		ConnectorsPage({ ...frame, notes, path: "/connectors/reviews/3", title: "Review", main: "" }),
	);
	const home = await html(ConversationPage({ ...frame, labels: {} }));
	for (const page of [review, home]) {
		assert.ok(!page.includes("data-back"));
	}
});

test("the home page is a new chat draft: no conversation, no stream, and a composer that creates one", async () => {
	const conversations = [{ id: 1, title: "Groceries", ...MINE }] as ChatSummary[];
	const page = await html(
		ConversationPage({
			conversations,
			language: "en",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	// Nothing to stream from, so the page opens no SSE connection.
	assert.ok(!page.includes("sse-connect"));
	assert.ok(!page.includes('hx-ext="sse"'));
	// Every page has the toaster that says when Mamilou cannot be reached, in its own words, and loads its script.
	assert.match(page, /<script defer="" src="\/vendor\/basecoat-toast\.min\.js\?v=test-build">/);
	assert.match(
		page,
		/<div id="toaster" class="toaster" data-offline-title="You&#39;re offline" [^>]*data-unreachable-title="Mamilou can&#39;t be reached" [^>]*data-failed-title="That didn&#39;t work"/,
	);
	// The first message is what creates the conversation.
	assert.match(page, /hx-post="\/new\/messages"/);
	assert.ok(!page.includes('hx-post="/c/1/messages"'));
	// The empty draft puts the caret in the composer.
	assert.match(page, /<textarea[^>]*autofocus/);
	// A draft cannot be stopped, and its preferences return here.
	assert.ok(!page.includes("/c/1/abort"));
	assert.match(page, /href="\/lang\/fr\?next=%2F"/);
	// No row is marked as open in the sidebar, and the header keeps the app name.
	assert.ok(!page.includes('aria-current="page"'));
	assert.ok(page.includes("<title>Mamilou</title>"));
});

test("the header title is its own snapshot, so a stored title lands without a reload", async () => {
	const conversations = [{ id: 1, title: "Groceries", ...MINE, pinned: false, archived: false }] as ChatSummary[];
	const page = await html(
		ConversationPage({
			conversations,
			open: { id: 1 as ChatSummary["id"], view: view([]) },
			language: "en",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.match(page, /<div id="thread-title" class="min-w-0 flex-1" sse-swap="title">/);
	assert.ok(page.includes(">Groceries</span>"));
	// The tab title and the header carry the same name; app/sidebar.js copies the header's into the tab when it changes.
	assert.ok(page.includes("<title>Groceries · Mamilou</title>"));
	assert.match(page, /data-document-title="Groceries · Mamilou"/);
	// What the stream sends is the same region, escaped like any other model-influenced text.
	const groceries = { ...conversations[0], title: "<b>Groceries</b>" } as ChatSummary;
	const snapshot = await html(ThreadHeader({ conversation: groceries, language: "en" }));
	assert.ok(snapshot.includes('data-document-title="&lt;b&gt;Groceries&lt;/b&gt; · Mamilou">'));
	assert.ok(snapshot.includes('<span class="thread-heading-title">&lt;b&gt;Groceries&lt;/b&gt;</span>'));
	assert.ok(!snapshot.includes("<b>"));
	assert.doesNotMatch(snapshot, /thread-heading-project/);
	// A conversation in a project has its project before its title, a link to the project's page.
	const inProject = await html(
		ThreadHeader({
			conversation: { ...groceries, project: { id: 7, title: "Kitchen" } } as ChatSummary,
			language: "en",
		}),
	);
	assert.match(
		inProject,
		/<a class="thread-heading-project" href="\/projects\/7"><svg[\s\S]*?<span class="truncate">Kitchen<\/span><\/a>/,
	);
	assert.ok(inProject.indexOf("thread-heading-project") < inProject.indexOf("thread-heading-title"));
	// The thread's actions are a region of their own at the header's right, after the panel's button.
	assert.match(page, /<div id="thread-actions" class="flex" sse-swap="thread-actions">/);
	assert.ok(page.indexOf("data-panel-toggle") < page.indexOf('id="thread-actions"'));
	const actions = await html(ThreadActions({ conversation: groceries, language: "en" }) ?? "");
	assert.match(actions, /id="header-thread-trigger"[^>]*aria-label="Actions"/);
	// The same dots as a row's menu: one overflow icon everywhere.
	assert.match(
		actions,
		/id="header-thread-trigger"[^>]*><svg[^>]*><circle cx="12" cy="12" r="1"><\/circle><circle cx="19" cy="12"/,
	);
	assert.match(actions, /hx-post="\/c\/1\/pin"/);
	// A conversation the list does not have (a deleted thread) keeps the app name and offers nothing to do.
	// A shared conversation says so after its title: the family's mark on the reader's own, its owner's face on another's.
	assert.doesNotMatch(snapshot, /thread-heading-shared/, "a private one says nothing");
	const mineShared = await html(
		ThreadHeader({ conversation: { ...groceries, shared: true, mine: true }, language: "fr" }),
	);
	assert.match(mineShared, /data-tooltip="Partagée avec la famille"/);
	assert.match(mineShared, /<span class="thread-heading-shared-label">Partagée<\/span>/);
	const theirs = await html(
		ThreadHeader({
			conversation: { ...groceries, shared: true, mine: false, owner: { email: "m@x", name: "Marie" } },
			language: "en",
		}),
	);
	assert.match(theirs, /data-tooltip="Shared by Marie"[\s\S]*class="thread-heading-face" aria-hidden="true">M</);
	assert.ok(theirs.indexOf("thread-heading-title") < theirs.indexOf("thread-heading-shared"));
	const gone = await html(ThreadHeader({ language: "en" }));
	assert.ok(gone.includes('data-document-title="Mamilou"><span class="thread-heading-title">Mamilou</span>'));
	assert.equal(ThreadActions({ language: "en" }), null);
});

test("a conversation's transcript snapshots are morphed into the page, not swapped in", async () => {
	const page = await html(
		ConversationPage({
			conversations: [],
			open: { id: 1 as ChatSummary["id"], view: view([]) },
			language: "en",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.match(page, /hx-ext="sse,morph" sse-connect="\/c\/1\/stream"/);
	assert.match(page, /<script defer="" src="\/vendor\/idiomorph-ext\.min\.js\?v=test-build"><\/script>/);
	assert.match(page, /<div id="entries" sse-swap="entries" hx-swap="morph:innerHTML">/);
	assert.match(page, /<div id="live" class="mt-5" sse-swap="live" hx-swap="morph:innerHTML">/);
	// The rest is swapped as before: its regions hold Basecoat components, which a morph would strip of their state.
	assert.match(page, /<div id="thread-title" class="min-w-0 flex-1" sse-swap="title">/);
});

test("a conversation with entries also focuses the composer", async () => {
	const page = await html(
		ConversationPage({
			conversations: [{ id: 1, title: "Hi", ...MINE }] as ChatSummary[],
			open: { id: 1 as ChatSummary["id"], view: view([user("hi"), assistant("Hello!")]) },
			language: "en",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.ok(page.includes('hx-post="/c/1/messages"'));
	assert.match(page, /<textarea[^>]*autofocus/);
});

test("the settings dialog holds the language and theme controls", async () => {
	const out = await html(SettingsDialog({ next: "/c/1", language: "fr", theme: "dark" }));
	assert.match(out, /<dialog id="settings-dialog" class="dialog settings-dialog" aria-labelledby="settings-title">/);
	assert.ok(out.includes("Préférences"));
	assert.ok(out.includes("Apparence"));
	assert.match(out, /href="\/lang\/en\?next=%2Fc%2F1"/);
	assert.match(out, /href="\/lang\/fr\?next=%2Fc%2F1"[^>]*aria-current="true"/);
	assert.doesNotMatch(out, /href="\/lang\/en\?next=%2Fc%2F1" aria-current/);
	// The theme is a segmented control, Light, Dark then System, its choice pressed; the language another, of links.
	assert.deepEqual(
		[...out.matchAll(/data-theme-set="([a-z]+)" aria-pressed="(true|false)"/g)].map((match) => [match[1], match[2]]),
		[
			["light", "false"],
			["dark", "true"],
			["system", "false"],
		],
	);
	assert.match(
		out,
		/<div class="segmented" role="group" aria-label="Thème"><button type="button" data-theme-set="light"/,
	);
	assert.match(out, /<div class="segmented" role="group" aria-label="Langue"><a href="\/lang\/en/);
	assert.doesNotMatch(out, /data-theme-set="[a-z]+" [^>]*data-variant/);
	assert.ok(out.includes("Sombre"));
	assert.match(out, /data-dialog-close/);
});

test("the sidebar follows the selected language", async () => {
	const conversations = [{ id: 1, title: "Courses", ...MINE }] as ChatSummary[];
	const out = await html(
		Sidebar({
			conversations,
			active: 1 as ChatSummary["id"],
			language: "fr",
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.ok(out.includes("Nouveau"));
	assert.match(out, /<span>Rechercher<\/span><kbd/);
	assert.ok(out.includes("Préférences"));
});

test("the favicon and the sidebar mark share one icon, on the light theme's primary green", async () => {
	// One tile in both schemes: the green reads on light and dark chrome alike, as the PNGs rendered from it do.
	const svg = await readFile(new URL("../public/icon.svg", import.meta.url), "utf8");
	const theme = await readFile(new URL("../styles/theme.css", import.meta.url), "utf8");
	const primary = /--primary: (#[0-9a-f]{6});/.exec(theme)?.[1];
	assert.ok(primary);
	assert.doesNotMatch(svg, /prefers-color-scheme/);
	assert.match(svg, /<title>Mamilou<\/title>/);
	assert.ok(svg.includes(`<rect fill="${primary}" width="512" height="512" rx="128"/>`));
	const conversations = [{ id: 1, title: "Hi", ...MINE }] as ChatSummary[];
	const out = await html(
		Sidebar({
			conversations,
			active: 1 as ChatSummary["id"],
			language: "en",
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.match(out, /<img src="\/icon\.svg\?v=test-build" alt=""/);
});

test("live status and notices follow the interface language", async () => {
	const running = (name: string) =>
		view([], { "pi.live": { run: { taskId: 1, inputs: [] }, tools: [{ callId: "c1", name, status: "running" }] } });
	const out = await html(Live({ view: view([], { "pi.live": { run: { taskId: 1, inputs: [] } } }), language: "fr" }));
	assert.match(
		out,
		/<div class="activity-pending"><span class="spinner"><svg[^>]*><path d="M21 12a9 9 0 1 1-6\.219-8\.56"><\/path><\/svg><\/span><span class="activity-label label-shimmer">Réflexion…<\/span><\/div>/,
	);
	// The pending line names the tool as the interface does, not as the model sees it.
	assert.ok(
		(await html(Live({ view: running("mcp__exa__web_search_exa"), language: "fr" }))).includes("Recherche sur le web…"),
	);
	assert.ok((await html(Live({ view: running("current_time"), language: "en" }))).includes("Checking the time…"));
	assert.ok(
		(await html(Live({ view: running("mcp__foo__update_ticket"), language: "en" }))).includes("foo · update_ticket…"),
	);
	assert.equal(t("en", "noticeNoAnswer", { reason: "boom" }), "No answer: boom.");
	assert.equal(
		t("en", "noticeAborted", { preview: "$&" }),
		'Not sent because the assistant was stopped: "$&". Send it again if needed.',
	);
});

test("a tool step shows the interface's name, with the tool id inside its block", async () => {
	const call = {
		type: "toolCall",
		id: "call-1",
		name: "mcp__exa__web_search_exa",
		arguments: { query: "météo à Lyon" },
	};
	const answer = {
		id: nextId++,
		kind: "pi.assistant",
		model: [
			{ role: "assistant", content: [call], stopReason: "toolUse", usage: {}, api: "x", provider: "x", model: "x" },
		],
	};
	const result = {
		id: nextId++,
		kind: "pi.tool-result",
		model: [
			{
				role: "toolResult",
				toolCallId: "call-1",
				toolName: call.name,
				content: [{ type: "text", text: "Lyon: 18 °C, ciel couvert" }],
				isError: false,
				timestamp: 0,
			},
		],
	};
	const out = await html(Entries({ view: view([user("météo ?"), answer, result]), language: "fr" }));
	assert.match(
		out,
		/<summary><span class="activity-icons" aria-hidden="true">(?:<svg[^>]*>.*?<\/svg>)+<\/span><span class="activity-label">Recherche sur le web<\/span>/,
	);
	// Closed, the block names the tool, never the output itself nor its size.
	assert.ok(!out.includes("tool-size"));
	assert.ok(!/<summary>[\s\S]*?Lyon[\s\S]*?<\/summary>/.test(out));
	assert.ok(out.includes("mcp__exa__web_search_exa"), "the raw id is inside the open block");
	assert.ok(out.includes("Lyon: 18 °C, ciel couvert"));
	// Done is how a call ends, so the block does not say it.
	assert.ok(!out.includes("terminé"));
});

test("a step's line and an error's text stay within a phone's width, whatever the tool's name or the provider's error", async () => {
	const name = "mcp__google_calendar__list_upcoming_events_for_primary_calendar";
	const answer = {
		id: nextId++,
		kind: "pi.assistant",
		model: [
			{
				role: "assistant",
				content: [{ type: "toolCall", id: "call-long", name, arguments: {} }],
				stopReason: "toolUse",
				usage: {},
				api: "x",
				provider: "x",
				model: "x",
			},
		],
	};
	const out = await html(Entries({ view: view([user("agenda ?"), answer]), language: "en" }));
	assert.ok(out.includes(`<div class="font-mono text-xs break-all text-muted-foreground">${name}</div>`));
	// The labels give way, cut short, so the size, the badge and the chevron stay on the line; an alert's error, often
	// JSON with no space in it, breaks anywhere.
	const css = await readFile(new URL("../styles/app.css", import.meta.url), "utf8");
	const rule = (selector: string) => css.match(new RegExp(`\\n\\t${selector} \\{\\n\\t\\t@apply ([^;]*);`))?.[1] ?? "";
	for (const label of ["\\.activity-label", "\\.activity-step-label"]) {
		assert.match(rule(label), /\bmin-w-0\b.*\btruncate\b/, label);
		assert.doesNotMatch(rule(label), /\bshrink-0\b/, label);
	}
	assert.match(rule("\\.alert > section"), /\bwrap-anywhere\b/);
});

test("a tool step that failed has a badge, and one done or still waiting for its result has none", async () => {
	const call = (id: string) => ({ type: "toolCall", id, name: "current_time", arguments: {} });
	const answer = {
		id: nextId++,
		kind: "pi.assistant",
		model: [
			{
				role: "assistant",
				content: [call("running"), call("done"), call("failed")],
				stopReason: "toolUse",
				usage: {},
				api: "x",
				provider: "x",
				model: "x",
			},
		],
	};
	const result = (toolCallId: string, isError: boolean) => ({
		id: nextId++,
		kind: "pi.tool-result",
		model: [
			{
				role: "toolResult",
				toolCallId,
				toolName: "current_time",
				content: [{ type: "text", text: isError ? "boom" : "12:00" }],
				isError,
				timestamp: 0,
			},
		],
	});
	const out = await html(
		Entries({ view: view([answer, result("done", false), result("failed", true)]), language: "en" }),
	);
	const badge = (id: string) =>
		out
			.match(new RegExp(`id="tool-${id}">[\\s\\S]*?</summary>`))?.[0]
			.match(/<span class="badge" data-variant="([^"]+)">\s*([^<]*?)\s*<\/span>/)
			?.slice(1);
	assert.equal(badge("running"), undefined);
	assert.equal(badge("done"), undefined);
	assert.deepEqual(badge("failed"), ["destructive", "error"]);
});

test("the pending line says a retry before a running tool", async () => {
	const live = {
		run: { taskId: 1, inputs: [] },
		generation: { retry: { at: 0, error: "overloaded" } },
		tools: [{ callId: "c1", name: "current_time", status: "running" }],
	};
	const out = await html(Live({ view: view([], { "pi.live": live }), language: "en" }));
	assert.ok(out.includes('<span class="activity-label label-shimmer">Retrying after an error: overloaded</span>'));
	assert.ok(!out.includes("Checking the time…"));
});

test("the pending line says what the run does only while nothing else does, and keeps its spinner under an answer", async () => {
	const partial = (content: unknown[]) => ({
		role: "assistant",
		content,
		stopReason: "stop",
		usage: {},
		api: "x",
		provider: "x",
		model: "x",
		timestamp: 1,
	});
	const live = async (content: unknown[]) =>
		html(
			Live({
				view: view([user("hi")], {
					"pi.live": { run: { taskId: 1, inputs: [] }, generation: { attempt: 1, message: partial(content) } },
				}),
				language: "en",
			}),
		);
	// A block under way says it, with its spinner; under an answer being written, the spinner shows alone.
	const thinking = await live([{ type: "thinking", thinking: "Hmm" }]);
	assert.ok(!thinking.includes("activity-pending"));
	assert.match(
		thinking,
		/<summary><span class="spinner"><svg[^>]*><path d="M21 12a9 9 0 1 1-6\.219-8\.56"><\/path><\/svg><\/span><span class="activity-label label-shimmer">Thinking…<\/span>/,
	);
	assert.ok(
		/<div class="activity-pending"><span class="spinner"><svg[^>]*><path d="M21 12a9 9 0 1 1-6\.219-8\.56"><\/path><\/svg><\/span><\/div>/.test(
			await live([{ type: "text", text: "Hello" }]),
		),
	);
	// Before anything shows, the pending line does.
	assert.ok((await live([])).includes("activity-pending"));
	// Idle, nothing shimmers.
	assert.ok(!(await html(Live({ view: view([user("hi")]), language: "en" }))).includes("shimmer"));
});

test("a tool the interface has no copy for shows its id until the model names it", async () => {
	const call = { type: "toolCall", id: "call-2", name: "mcp__foo__update_ticket", arguments: {} };
	const answer = {
		id: nextId++,
		kind: "pi.assistant",
		model: [
			{ role: "assistant", content: [call], stopReason: "toolUse", usage: {}, api: "x", provider: "x", model: "x" },
		],
	};
	const fallback = await html(Entries({ view: view([answer]), language: "en" }));
	assert.ok(fallback.includes("foo · update_ticket"));
	const named = await html(
		Entries({ view: view([answer]), language: "en", labels: { mcp__foo__update_ticket: { en: "Updating a ticket" } } }),
	);
	assert.ok(named.includes("Updating a ticket"));
});

test("a thinking block keeps one id from the streaming partial to the committed answer", async () => {
	const message = {
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "Weighing the options" },
			{ type: "text", text: "Done." },
		],
		stopReason: "stop",
		usage: {},
		api: "x",
		provider: "x",
		model: "x",
		timestamp: 1_700_000_000_000,
	};
	const live = await html(
		Live({
			view: view([], { "pi.live": { run: { taskId: 1, inputs: [] }, generation: { attempt: 1, message } } }),
			language: "en",
		}),
	);
	const committed = await html(
		Entries({ view: view([user("hi"), { id: nextId++, kind: "pi.assistant", model: [message] }]), language: "en" }),
	);
	// app/transcript.js reopens a <details> the reader opened by its id, after every snapshot.
	const id = /<details class="activity" id="(steps-thinking-[^"]+)"/;
	assert.equal(live.match(id)?.[1], "steps-thinking-1700000000000-0");
	assert.equal(committed.match(id)?.[1], "steps-thinking-1700000000000-0");
});

test("the browser language selects French", () => {
	assert.equal(preferredLanguage("fr-FR,fr;q=0.9,en;q=0.8"), "fr");
	assert.equal(preferredLanguage("en;q=0.5,fr;q=0.9"), "fr");
	assert.equal(preferredLanguage("de-DE,en;q=0.5"), "en");
	assert.equal(preferredLanguage("fr;q=0"), "en");
});

test("the page renders the selected language and theme", async () => {
	const out = await html(
		ConversationPage({
			conversations: [{ id: 1, title: "Bonjour", ...MINE }] as ChatSummary[],
			open: { id: 1 as ChatSummary["id"], view: view([]) },
			language: "fr",
			theme: "dark",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.match(out, /<html lang="fr" data-theme="dark" class="dark">/);
	assert.match(out, /class="btn main-sidebar-toggle"[^>]*aria-label="Afficher la barre latérale"/);
	assert.match(out, /class="btn main-sidebar-toggle"[^>]*data-align="start"/);
	assert.match(out, /data-tooltip="Masquer la barre latérale"/);
	assert.ok(out.includes("Comment puis-je t’aider aujourd’hui ?"));
	assert.match(out, /<dialog id="settings-dialog"/);
	assert.match(out, /data-dialog-open="settings-dialog"/);
	assert.match(out, /href="\/app\.css\?v=test-build"/);
	assert.match(out, /rel="manifest" href="\/manifest\.webmanifest\?v=test-build" crossorigin="use-credentials"/);
	// The page's modules load from the versioned folder, after the deferred scripts they use, as module scripts do.
	assert.match(out, /<script type="module" src="\/app\/test-build\/main\.js"><\/script>/);
	assert.ok(out.indexOf("basecoat-toast.min.js") < out.indexOf("/app/test-build/main.js"));
	// The thread menus are Basecoat dropdowns, whose script is vendored like the others.
	assert.match(out, /<script defer="" src="\/vendor\/basecoat-dropdown-menu\.min\.js\?v=test-build"><\/script>/);
	assert.match(out, /rel="icon" href="\/icon\.svg\?v=test-build" type="image\/svg\+xml"/);
	assert.match(out, /rel="apple-touch-icon" href="\/icon-apple-180\.png\?v=test-build"/);
	// The browser chrome follows the palette too.
	assert.match(out, /name="theme-color" content="#151514" media="\(prefers-color-scheme: dark\)"/);
	assert.match(out, /name="theme-color" content="#fafaf9" media="\(prefers-color-scheme: light\)"/);
});

test("a long tool result is cut, and the card says how much in the interface language", async () => {
	const call = { type: "toolCall", id: "call-long", name: "current_time", arguments: {} };
	const answer = {
		id: nextId++,
		kind: "pi.assistant",
		model: [
			{ role: "assistant", content: [call], stopReason: "toolUse", usage: {}, api: "x", provider: "x", model: "x" },
		],
	};
	const result = {
		id: nextId++,
		kind: "pi.tool-result",
		model: [
			{
				role: "toolResult",
				toolCallId: "call-long",
				toolName: "current_time",
				content: [{ type: "text", text: "x".repeat(2_500) }],
				isError: false,
				timestamp: 0,
			},
		],
	};
	const out = await html(Entries({ view: view([user("?"), answer, result]), language: "fr" }));
	assert.ok(out.includes("… (500 caractères de plus)"));
	assert.ok(!out.includes("x".repeat(2_001)));
});

const chat = (id: number, title: string, extra: Partial<ChatSummary> = {}) =>
	({ id, title, pinned: false, archived: false, ...MINE, ...extra }) as ChatSummary;
const DAY = 24 * 60 * 60 * 1000;
/** Friday 23 October 2026, 15:00 UTC. */
const NOW = Date.UTC(2026, 9, 23, 15);

test("someone else's shared conversation shows their picture or initial, and its menu has nothing only its owner does", async () => {
	const marie = { mine: false, shared: true, owner: { email: "marie@localhost", name: "Marie" } };
	const sha = "b".repeat(64);
	const paul = { mine: false, shared: true, owner: { email: "paul@localhost", name: "Paul", picture: sha } };
	const conversations = [
		chat(1, "Groceries", { shared: true, lastMessageAt: NOW }),
		chat(2, "Weekend", { ...marie, lastMessageAt: NOW - 1 }),
		chat(3, "Taxes", { lastMessageAt: NOW - 2 }),
		chat(4, "Holidays", { ...paul, lastMessageAt: NOW - 3 }),
		chat(5, "Kitchen tiles", {
			shared: true,
			project: { id: 7, title: "Home", family: true },
			lastMessageAt: NOW - 4,
		}),
	];
	const out = await html(ThreadList({ conversations, language: "en", timeZone: "UTC", now: NOW }));
	assert.match(
		out,
		/<span>Groceries<\/span><span class="thread-whose" role="img" aria-label="Shared with the family">/,
		"the reader's own shared conversation has the family's mark",
	);
	assert.match(
		out,
		/<span>Kitchen tiles<\/span><span class="thread-whose" role="img" aria-label="Shared with the family">/,
		"so has the reader's own in a family project, which the list shows with no project",
	);
	assert.match(
		out,
		/<span>Weekend<\/span><span class="thread-whose" role="img" aria-label="Shared by Marie">M<\/span>/,
	);
	assert.match(
		out,
		new RegExp(
			`<span>Holidays</span><img class="thread-whose object-cover" src="/pictures/${sha}" alt="Shared by Paul"/>`,
		),
	);
	assert.match(out, /<span>Taxes<\/span><\/a>/, "a private one has no mark");
	assert.match(out, /hx-post="\/c\/1\/unshare"[^>]*hx-confirm="Make “Groceries” private\?/);
	assert.match(out, /hx-post="\/c\/3\/share"[^>]*hx-confirm="Share “Taxes” with the family\?/);
	assert.match(out, /data-confirm-variant="primary"/, "sharing is not a destructive red");
	assert.doesNotMatch(out, /\/c\/2\/(share|unshare|delete|project)|data-project-pick="2"/);
	assert.match(out, /hx-post="\/c\/2\/pin"/, "starring is anyone's");
	assert.match(out, /data-rename="\/c\/2\/rename"/, "and so is renaming");
});

test("the sidebar's foot says who is signed in and is one button that opens Settings, where they change their name and picture and sign out", async () => {
	const viewer = { email: "marie@example.org", name: "Marie", signOut: "/cdn-cgi/access/logout" };
	const out = await html(
		Sidebar({ conversations: [], viewer, language: "fr", timeZone: "UTC", assetVersion: "test-build" }),
	);
	// Her picture, name, address and the gear are one button, named Settings and described by who is signed in: a tap
	// anywhere on it opens Settings, and nothing else in the sidebar does.
	assert.match(
		out,
		/<footer[^>]*><button id="person" class="person" type="button" data-dialog-open="settings-dialog" aria-haspopup="dialog" aria-label="Préférences" aria-describedby="person-signed-in" data-keep-mobile-sidebar-open="true"><span class="person-mark" aria-hidden="true">M<\/span><span id="person-signed-in" class="sr-only">Session de Marie, marie@example.org<\/span><span class="person-names" aria-hidden="true"><span class="person-name">Marie<\/span><span class="person-email">marie@example.org<\/span><\/span><span class="person-gear"><svg[^>]*>.*?<\/svg><\/span><\/button><\/footer>/,
	);
	assert.equal(out.match(/data-dialog-open="settings-dialog"/g)?.length, 1);
	assert.doesNotMatch(out, /<footer.*data-tooltip/s);
	const settings = await html(SettingsDialog({ next: "/", language: "en", theme: "system", viewer }));
	// Her picture's row says her name and address.
	assert.match(
		settings,
		/<p class="truncate text-sm font-medium">Marie<\/p><p class="truncate text-xs text-muted-foreground" data-signed-in-email="true">marie@example.org<\/p>/,
	);
	assert.match(settings, /hx-post="\/settings\/name" hx-target="#settings-picture" hx-swap="outerHTML"/);
	// No picture yet: her initial, a button to add one, and nothing to remove.
	assert.match(
		settings,
		/<div id="settings-picture" class="settings-row"><span class="person-mark size-12 text-lg" aria-hidden="true">M<\/span>/,
	);
	assert.match(
		settings,
		/hx-post="\/settings\/picture" hx-encoding="multipart\/form-data" hx-target="#settings-picture"/,
	);
	assert.match(settings, /<input type="file" name="picture" accept="image\/\*" hidden="" data-picture-input="true"\/>/);
	assert.match(settings, /data-picture-pick="true">Add a picture<\/button>/);
	assert.doesNotMatch(settings, /\/settings\/picture\/remove/);
	assert.match(settings, /role="alert" hidden="" data-picture-error="true">This picture can(&#39;|')t be read/);
	// Her name is a field of its own row, labelled, outside the picture's, which a change replaces.
	assert.match(
		settings,
		/<label class="settings-row-label" for="settings-name">Your name<\/label><p class="settings-row-hint" id="settings-name-hint">What the family sees/,
	);
	assert.match(
		settings,
		/<input id="settings-name" class="input min-w-0 flex-1" type="text" name="name" value="Marie" maxlength="\d+" aria-describedby="settings-name-hint" autocomplete="name"\/>/,
	);
	assert.match(settings, /<\/div><form class="settings-row" hx-post="\/settings\/name"/);
	// Signing out is a row of its own card, a link with its chevron.
	assert.match(
		settings,
		/<a class="settings-row settings-row-link" href="\/cdn-cgi\/access\/logout">.*?<span class="settings-row-label">Sign out<\/span><span class="settings-row-hint">On a shared device/,
	);
	const local = await html(
		SettingsDialog({ next: "/", language: "en", theme: "system", viewer: { ...viewer, signOut: undefined } }),
	);
	assert.doesNotMatch(local, /Sign out/, "without Access there is nothing to sign out of");

	// With a picture, it is in place of her initial, at the foot and in Settings, which offers to change or remove it.
	const sha = "a".repeat(64);
	const pictured = { ...viewer, picture: sha };
	const foot = await html(
		Sidebar({ conversations: [], viewer: pictured, language: "en", timeZone: "UTC", assetVersion: "test-build" }),
	);
	assert.match(
		foot,
		new RegExp(
			`<button id="person" class="person"[^>]*><img class="person-mark object-cover" src="/pictures/${sha}" alt=""/>`,
		),
	);
	const withPicture = await html(SettingsDialog({ next: "/", language: "en", theme: "system", viewer: pictured }));
	assert.match(
		withPicture,
		new RegExp(`<img class="person-mark size-12 text-lg object-cover" src="/pictures/${sha}" alt=""/>`),
	);
	assert.match(withPicture, /data-picture-pick="true">Change picture<\/button>/);
	assert.match(
		withPicture,
		/hx-post="\/settings\/picture\/remove" hx-target="#settings-picture" hx-swap="outerHTML">Remove<\/button>/,
	);
});

test("Settings tells each person what they spent this month, in dollars written their language's way", async () => {
	const viewer = { email: "marie@example.org", name: "Marie" };
	const spendOf = async (spend: number | undefined, language: "en" | "fr") => {
		const out = await html(SettingsDialog({ next: "/", language, theme: "system", viewer: { ...viewer, spend } }));
		return /<span class="settings-row-label">(?:Your usage|Ta consommation)<\/span><div class="settings-row-hint">([^<]*)<\/div>/.exec(
			out,
		)?.[1];
	};
	assert.equal(await spendOf(4.2, "en"), "About $4.20 this month");
	assert.equal(await spendOf(4.2, "fr"), "Environ 4,20 $ ce mois-ci");
	assert.equal(await spendOf(1234.5, "fr"), "Environ 1 234,50 $ ce mois-ci");
	assert.equal(await spendOf(0.004, "en"), "Less than $0.01 this month", "a spend that rounds to no cent still shows");
	assert.equal(await spendOf(0, "fr"), "Rien encore ce mois-ci");
	assert.equal(await spendOf(undefined, "en"), undefined, "nothing said without a spend to say");
});

test("the sidebar groups threads: starred, then by day for two weeks, then older; archived ones wait for a search", async () => {
	const conversations = [
		chat(9, "Starred one", { pinned: true, lastMessageAt: NOW - 40 * DAY }),
		chat(8, "This morning", { lastMessageAt: NOW - 6 * 60 * 60 * 1000 }),
		chat(6, "Last night", { lastMessageAt: NOW - 20 * 60 * 60 * 1000 }),
		chat(5, "Monday", { lastMessageAt: NOW - 4 * DAY }),
		chat(4, "Two weeks ago", { lastMessageAt: NOW - 14 * DAY }),
		chat(3, "Fifteen days ago", { lastMessageAt: NOW - 15 * DAY }),
		chat(2, "Long ago", { lastMessageAt: NOW - 90 * DAY }),
		chat(1, "Put away", { archived: true, lastMessageAt: NOW - 2 * DAY }),
	];
	const out = await html(
		ThreadList({ conversations, active: 8 as ChatSummary["id"], language: "en", timeZone: "UTC", now: NOW }),
	);
	const headings = [...out.matchAll(/<h3[^>]*>([^<]+)<\/h3>/g)].map((match) => match[1]);
	assert.deepEqual(headings, [
		"Starred",
		"Today",
		"Yesterday",
		"Wednesday 21 October",
		"Monday 19 October",
		"Friday 9 October",
		"Older",
	]);
	const rows = [...out.matchAll(/<span>([^<]+)<\/span><\/a>/g)].map((match) => match[1]);
	assert.deepEqual(rows, [
		"Projects",
		"Starred one",
		"This morning",
		"Last night",
		"Put away",
		"Monday",
		"Two weeks ago",
		"Fifteen days ago",
		"Long ago",
	]);
	assert.match(out, /href="\/c\/8" aria-current="page"/);
	// An archived thread sits in its day's group, hidden like the group it is alone in, with nothing saying it is
	// archived: app/sidebar.js shows both while a search matches it.
	assert.match(
		out,
		/<div class="thread-group" hidden=""><h3[^>]*>Wednesday 21 October<\/h3><ul><li data-thread="true" data-archived="true" hidden="">/,
	);
	assert.ok(!out.includes("Archived"));
	// With no project yet, the Projects page's row is a link, with nothing to unfold. A project is made from that page,
	// not from the sidebar, where a + beside the row was too easily tapped.
	assert.match(
		out,
		/<div class="thread-list px-2 pb-2"><ul><li><a href="\/projects"><svg[^>]*>.*?<\/svg><span>Projects<\/span><\/a><\/li><\/ul>/,
	);
	assert.doesNotMatch(out, /data-new-project/);
	assert.doesNotMatch(out, /projects-fold/);
	// The archived row, its group, and Show more, with fewer than ten threads to show.
	assert.equal(out.match(/hidden=""/g)?.length, 3);
	assert.match(out, /<li data-more-row="true" hidden=""><button class="thread-more" type="button" data-more="threads"/);

	// Each row has its menu, which offers what the thread's state allows, and which holding the row's link opens on a
	// touch screen (app/sidebar.js).
	assert.equal(out.match(/<a href="\/c\/\d+"[^>]*data-hold="true">/g)?.length, conversations.length);
	assert.match(out, /aria-label="Actions for Starred one"/);
	assert.ok(out.includes('hx-post="/c/9/unpin" hx-target="#threads"'));
	assert.match(out, /hx-post="\/c\/8\/pin" hx-target="#threads"><svg[^>]*>.*?<\/svg>Star<\/button>/);
	assert.ok(out.includes('hx-post="/c/8/archive" hx-target="#threads"'));
	assert.ok(out.includes('hx-post="/c/1/unarchive" hx-target="#threads"'));
	assert.ok(!out.includes('hx-post="/c/1/pin"'), "an archived thread is unarchived, not starred");
	assert.ok(out.includes('data-rename="/c/8/rename" data-title="This morning"'));
	assert.ok(out.includes('data-delete="/c/8/delete" data-title="This morning"'));
	assert.ok(out.includes("data-keep-mobile-sidebar-open"));
});

test("the sidebar shows ten threads after the starred ones, the open one always, and Show more for the rest", async () => {
	const { initialNotes } = await import("../src/agent/note-model.ts");
	const notes = initialNotes();
	const you = notes.notes[0];
	assert.ok(you !== undefined);
	notes.notes.push({ ...you, id: 7, special: undefined, title: "Andalousie", project: true });
	const conversations = [
		chat(99, "Starred", { pinned: true, lastMessageAt: NOW - 40 * DAY }),
		...Array.from({ length: 14 }, (_, index) =>
			chat(20 + index, `Thread ${index + 1}`, {
				lastMessageAt: NOW - index * 60 * 60 * 1000,
				project: index < 5 ? { id: 7, title: "Andalousie" } : undefined,
			}),
		),
	];
	// The open one is the fourteenth of the day's threads: it shows, past the ten. A project's conversations are among
	// them, and the project's row does not count.
	const out = await html(
		ThreadList({ conversations, notes, active: 33 as ChatSummary["id"], language: "en", timeZone: "UTC", now: NOW }),
	);
	const shown = [...out.matchAll(/<li data-thread="true"[^>]*>\s*<a href="\/c\/(\d+)"/g)]
		.filter((match) => !match[0].includes('hidden=""'))
		.map((match) => match[1]);
	assert.deepEqual(shown, ["99", "20", "21", "22", "23", "24", "25", "26", "27", "28", "29", "33"]);
	assert.match(
		out,
		/<li data-more-row="true"><button class="thread-more" type="button" data-more="threads" data-shown="10"/,
	);
	assert.equal(out.match(/data-more=/g)?.length, 1, "one Show more, the list's");
});

test("a project's row in the sidebar is a link to its page with its menu, and no conversation under it", async () => {
	const { initialNotes } = await import("../src/agent/note-model.ts");
	const notes = initialNotes();
	const you = notes.notes[0];
	assert.ok(you !== undefined);
	notes.notes.push({ ...you, id: 7, special: undefined, title: "Andalousie", project: true });
	const conversations = [
		chat(20, "In the project", { lastMessageAt: NOW, project: { id: 7, title: "Andalousie" } }),
		chat(21, "Elsewhere", { lastMessageAt: NOW }),
		chat(22, "Put away", { lastMessageAt: NOW, archived: true, project: { id: 7, title: "Andalousie" } }),
	];
	const list = (props: { active?: number; projectOpen?: number; projectIn?: number }) =>
		html(
			ThreadList({
				conversations,
				notes,
				active: props.active as ChatSummary["id"] | undefined,
				projectOpen: props.projectOpen,
				projectIn: props.projectIn,
				language: "en",
				timeZone: "UTC",
				now: NOW,
			}),
		);
	const row = /<details id="projects-fold" class="project-fold"[^>]*>.*?<ul>(.*?)<\/ul><\/details>/s;

	// Elsewhere, the Projects fold starts closed, and the row is the project's name, a link held to open its menu: a
	// new conversation in it, archive, and delete, which asks first. Its conversations are in the list below only.
	const home = await list({});
	assert.match(home, /<details id="projects-fold" class="project-fold">/);
	const project = row.exec(home)?.[1] ?? "";
	assert.match(
		project,
		/^<li><a href="\/projects\/7" title="Andalousie" data-hold="true"><svg[^>]*>.*?<\/svg><span>Andalousie<\/span><\/a><div class="dropdown-menu thread-menu"/,
	);
	assert.match(project, /<a role="menuitem" href="\/projects\/7\/new">.*?New conversation<\/a>/);
	assert.match(project, /hx-post="\/projects\/7\/archive" hx-target="#threads"/);
	assert.match(project, /data-project-delete="7" data-title="Andalousie"/);
	assert.doesNotMatch(project, /href="\/c\/|data-more|data-thread/);
	assert.equal(home.match(/<a href="\/c\/20"/g)?.length, 1);
	// The Projects page's row has no menu to open.
	assert.match(home, /<a class="project-fold-name" href="\/projects">/);

	// On its page, the fold is open and its row lit as the open page's.
	const page = await list({ projectOpen: 7 });
	assert.match(page, /<details id="projects-fold" class="project-fold" open="">/);
	assert.match(page, /<a href="\/projects\/7" aria-current="page" title="Andalousie"/);

	// In one of its conversations, the fold is open, and the row only marked: the conversation's row is the lit one.
	const inside = await list({ active: 20 });
	assert.match(inside, /<details id="projects-fold" class="project-fold" open="">/);
	assert.match(inside, /<a href="\/projects\/7" aria-current="true" title="Andalousie"/);
	assert.match(inside, /<a href="\/c\/20" aria-current="page"/);

	// On its draft page, where a new conversation starts in it, the same: the fold open and the row marked.
	const draft = await list({ projectIn: 7 });
	assert.match(draft, /<details id="projects-fold" class="project-fold" open="">/);
	assert.match(draft, /<a href="\/projects\/7" aria-current="true" title="Andalousie"/);

	// In a conversation in no project, or an archived one, which the list does not show either, it is neither.
	for (const active of [21, 22]) {
		const outside = await list({ active });
		assert.match(outside, /<details id="projects-fold" class="project-fold">/);
		assert.match(outside, /<a href="\/projects\/7" title="Andalousie"/);
	}
});

test("a running thread's row shows a spinner in its menu button's place", async () => {
	const out = await html(
		ThreadList({
			conversations: [
				chat(2, "Occupée", { running: true, lastMessageAt: NOW }),
				chat(1, "Calme", { lastMessageAt: NOW }),
			],
			language: "fr",
			timeZone: "UTC",
			now: NOW,
		}),
	);
	assert.match(
		out,
		/<span>Occupée<\/span><\/a><span class="thread-spinner" role="img" aria-label="En cours"><svg[^>]*>.*?<\/svg><\/span><div class="dropdown-menu thread-menu"/s,
	);
	assert.equal(out.match(/thread-spinner/g)?.length, 1, "an idle thread has no spinner");
});

test("a thread whose question waits for an answer leads the list under Waiting for you, with a dot in its menu button's place", async () => {
	const out = await html(
		ThreadList({
			conversations: [
				chat(2, "Une question", { waiting: true, lastMessageAt: NOW }),
				chat(1, "Calme", { lastMessageAt: NOW }),
			],
			language: "fr",
			timeZone: "UTC",
			now: NOW,
		}),
	);
	assert.match(
		out,
		/<span>Une question<\/span><\/a><span class="thread-waiting" role="img" aria-label="Attend ta réponse"><\/span><div class="dropdown-menu thread-menu"/,
	);
	assert.equal(out.match(/thread-waiting/g)?.length, 1, "a thread that waits on nothing has no dot");
	assert.ok(!out.includes("thread-spinner"));
	const waiting = out.indexOf(">Attendent ta réponse</h3>");
	assert.ok(
		waiting !== -1 &&
			waiting < out.indexOf("Une question") &&
			out.indexOf("Une question") < out.indexOf(">Aujourd’hui</h3>"),
	);
	assert.ok(out.indexOf(">Aujourd’hui</h3>") < out.indexOf("Calme"));
});

test("the day groups follow the time zone and the interface language", async () => {
	// 23:30 in Paris is already the next day there, but not in UTC.
	const late = Date.UTC(2026, 9, 21, 22, 30);
	const conversations = [chat(1, "Tard", { lastMessageAt: late })];
	const paris = await html(ThreadList({ conversations, language: "fr", timeZone: "Europe/Paris", now: NOW }));
	assert.ok(paris.includes(">Hier</h3>"));
	const utc = await html(ThreadList({ conversations, language: "fr", timeZone: "UTC", now: NOW }));
	assert.ok(utc.includes(">Mercredi 21 octobre</h3>"));
	const starred = await html(
		ThreadList({
			conversations: [
				chat(2, "Favorite", { pinned: true, lastMessageAt: NOW }),
				chat(3, "Rangée", { archived: true, lastMessageAt: NOW }),
			],
			language: "fr",
			timeZone: "UTC",
			now: NOW,
		}),
	);
	assert.ok(starred.includes(">Favoris</h3>"));
	assert.ok(starred.includes("Retirer des favoris"));
	assert.ok(starred.includes("Désarchiver"));
	assert.ok(starred.includes('aria-label="Actions pour Favorite"'));
});

test("thread titles are escaped in the menu's data, and the sidebar's Search opens the search with its keys", async () => {
	const out = await html(
		Sidebar({ conversations: [chat(1, '"><b>x</b>')], language: "en", timeZone: "UTC", assetVersion: "test-build" }),
	);
	assert.ok(!out.includes("<b>"));
	assert.ok(out.includes('data-title="&quot;&gt;&lt;b&gt;x&lt;/b&gt;"'));
	assert.match(
		out,
		/<button type="button" class="sidebar-search mt-2" data-search-open="true" aria-haspopup="dialog" aria-controls="search-dialog" aria-keyshortcuts="Meta\+K Control\+K \/">.*?<span>Search<\/span><kbd class="kbd ms-auto" data-search-shortcut="true">Ctrl K<\/kbd><\/button>/,
	);
	assert.ok(!out.includes("<input"), "no second search box in the sidebar");
});

test("the search's dialog asks for results as the input changes, and keeps the focus in it", async () => {
	const out = await html(SearchDialog({ language: "fr" }));
	assert.match(out, /<dialog id="search-dialog" class="dialog search-dialog" aria-labelledby="search-title">/);
	assert.match(out, /<h2 id="search-title" class="sr-only">Rechercher dans Mamilou<\/h2>/);
	assert.match(
		out,
		/<input id="search-input" class="search-field" type="text" name="q" role="combobox" aria-expanded="true" aria-controls="search-results"[^>]*placeholder="Rechercher des conversations, des notes et plus"[^>]*hx-get="\/search" hx-trigger="input delay:150ms, search-open" hx-target="#search-results" hx-swap="innerHTML" hx-sync="this:replace"/,
	);
	assert.match(out, /<div id="search-results" class="search-results" role="listbox"/);
	assert.match(out, /aria-label="Fermer"/);
});

test("the search's results are grouped under headings, each with its icon, title and line of context", async () => {
	const results = {
		query: "lis",
		recent: false,
		groups: [
			{
				group: "conversations" as const,
				results: [
					{
						key: "c3",
						icon: "conversation" as const,
						title: "Trip <b>plans</b>",
						href: "/c/3",
						snippet: "…flights to Lisbon…",
						project: "Holidays",
						at: Date.UTC(2026, 10, 13, 12),
						archived: true,
					},
				],
			},
			{ group: "notes" as const, results: [] },
			{
				group: "actions" as const,
				results: [{ key: "dark", icon: "dark" as const, title: "Dark theme", action: "theme-dark" as const }],
			},
		],
	};
	const out = await html(SearchResultsList({ results, language: "en", timeZone: "UTC" }));
	assert.match(out, /^<div class="search-groups" data-query="lis">/);
	assert.ok(!out.includes("<b>"), "a title is text");
	assert.match(
		out,
		/<h3 id="search-group-conversations" class="search-heading" role="presentation">Conversations<\/h3><a id="search-result-c3" class="search-result" role="option" aria-selected="false" tabindex="-1" href="\/c\/3"><span class="search-result-icon"><svg[\s\S]*?<\/svg><\/span><span class="search-result-text"><span class="search-result-title">Trip &lt;b&gt;plans&lt;\/b&gt;<\/span><span class="search-result-context">Archived · …flights to Lisbon… · Holidays · 13 Nov 2026<\/span>/,
	);
	assert.ok(!out.includes("search-group-notes"), "an empty group has no heading");
	assert.match(
		out,
		/<button type="button" id="search-result-dark" class="search-result" role="option"[^>]*data-search-action="theme-dark">/,
	);

	const nothing = await html(
		SearchResultsList({ results: { query: "zz", recent: false, groups: [] }, language: "fr", timeZone: "UTC" }),
	);
	assert.match(nothing, /<p class="search-empty" role="status">Rien ne correspond<\/p>/);
	const recent = await html(
		SearchResultsList({ results: { ...results, query: "", recent: true }, language: "fr", timeZone: "UTC" }),
	);
	assert.match(recent, /Conversations récentes/);
});

test("rename and delete each have one dialog, and delete says it cannot be undone", async () => {
	const out = await html(ThreadDialogs({ projects: [], language: "fr" }));
	assert.match(out, /<dialog id="rename-dialog" class="dialog"/);
	assert.match(out, /<form id="rename-form"[^>]*><input[^>]*name="title"[^>]*required/);
	assert.ok(out.includes("Renommer la conversation"));
	assert.match(out, /<dialog id="delete-dialog" class="dialog" role="alertdialog"/);
	assert.ok(out.includes("Cette action est irréversible."));
	assert.match(out, /data-variant="destructive" type="button" data-delete-confirm="true">Supprimer<\/button>/);
});

test("each answered turn's menu copies its text, and code blocks have a copy button of their own", async () => {
	const toolCall = { type: "toolCall", id: "call-copy", name: "current_time", arguments: {} };
	const first = {
		id: nextId++,
		kind: "pi.assistant",
		model: [
			{
				role: "assistant",
				content: [{ type: "text", text: "Let me check." }, toolCall],
				stopReason: "toolUse",
				usage: {},
				api: "x",
				provider: "x",
				model: "x",
			},
		],
	};
	const out = await html(
		Entries({
			view: view([
				user("time?"),
				first,
				assistant("It is *noon*. <b>bold</b>\n\n```js\nconst a = 1 < 2;\n```"),
				user("thanks"),
				assistant("You're welcome."),
			]),
			language: "en",
		}),
	);
	const copies = [...out.matchAll(/data-copy="([^"]*)"/g)].map((match) => match[1]);
	assert.deepEqual(copies, [
		"Let me check.\n\nIt is *noon*. &lt;b&gt;bold&lt;/b&gt;\n\n```js\nconst a = 1 &lt; 2;\n```",
		"You&#39;re welcome.",
	]);
	// In the answer's menu, which holds its text; a wide screen's button copies it from there, once per answer.
	assert.match(
		out,
		/<button type="button" role="menuitem" data-copy="[^"]*" data-copied-label="Copied"><svg[^>]*>.*?<\/svg>Copy answer<\/button>/s,
	);
	assert.equal(out.match(/<button class="btn copy-button"[^>]*data-copy-answer="true"/g)?.length, 2);
	// The code block's button sits beside markdown-it's escaped code, and is the app's markup, not the model's.
	assert.match(
		out,
		/<div class="code-block"><pre><code class="language-js">const a = 1 &lt; 2;\n<\/code><\/pre>\n<button class="btn copy-button"[^>]*data-copy-code aria-label="Copy code"/,
	);
	assert.ok(!out.includes("<b>bold"));
	// A turn without text, or still waiting for its answer, has nothing to copy.
	const quiet = await html(Entries({ view: view([user("hi")]), language: "en" }));
	assert.ok(!quiet.includes("data-copy"));
});

test("an answer offers to read it aloud after Copy answer, in the language it is written in, and nothing to copy offers none", async () => {
	const out = await html(
		Entries({
			view: view([
				user("time?"),
				assistant("It is noon, and the shops are open."),
				user("en français ?"),
				assistant("Il est midi, et les boutiques sont ouvertes.\n\n```sh\ndate\n```"),
				user("ok"),
				assistant("OK."),
			]),
			language: "en",
		}),
	);
	const items = [
		...out.matchAll(/<button type="button" role="menuitem" id="answer-(\d+)-speak" data-speak="answer-\1"([^>]*)>/g),
	].map((match) => match[2]);
	// The code phrase in the answer's language; an answer too short to tell is read in the page's.
	assert.deepEqual(items, [
		' data-lang="en" data-code-label="Code block."',
		' data-lang="fr" data-code-label="Bloc de code."',
		' data-lang="en" data-code-label="Code block."',
	]);
	// Right after Copy answer, its labels in the page's language: one shows while the answer is read, one otherwise.
	assert.match(
		out,
		/<\/svg>Copy answer<\/button><button type="button" role="menuitem" id="answer-\d+-speak" data-speak="answer-\d+"[^>]*><svg[^>]*>.*?<\/svg><span class="speak-start">Read aloud<\/span><span class="speak-stop">Stop reading<\/span><\/button>/s,
	);
	// A wide screen's button, after its Copy, says the same in its tooltip and to a screen reader, with its own id. It
	// names its answer as the menu's item does, so either stops a reading the other started.
	const buttons = [
		...out.matchAll(/<button class="btn"[^>]*id="answer-(\d+)-read" data-speak="answer-\1"([^>]*)>/g),
	].map((match) => match[2]);
	assert.deepEqual(
		buttons,
		items.map((item) => `${item} data-tooltip="Read aloud" data-reading-tooltip="Stop reading" data-side="top"`),
	);
	assert.match(
		out,
		/data-copy-answer="true"[^>]*>(?:<svg[^>]*>.*?<\/svg>){2}<\/button><button class="btn"[^>]*id="answer-\d+-read"[^>]*><span class="speak-start"><svg[^>]*>.*?<\/svg><span class="sr-only">Read aloud<\/span><\/span><span class="speak-stop"><svg[^>]*>.*?<\/svg><span class="sr-only">Stop reading<\/span><\/span><\/button>/s,
	);
	const french = await html(Entries({ view: view([user("heure ?"), assistant("Il est midi.")]), language: "fr" }));
	assert.match(
		french,
		/data-lang="fr" data-code-label="Bloc de code\."><svg[^>]*>.*?<\/svg><span class="speak-start">Lire à voix haute<\/span><span class="speak-stop">Arrêter la lecture<\/span>/s,
	);
	assert.match(french, /data-tooltip="Lire à voix haute" data-reading-tooltip="Arrêter la lecture"/);
	// No answer, nothing to read.
	assert.ok(!(await html(Entries({ view: view([user("hi")]), language: "en" }))).includes("data-speak"));
});

test("a cloud voice marks the page, which shows Read aloud with no voice on the device, and none leaves the page as it was", async () => {
	const conversations = [{ id: 1, title: "Time", ...MINE }] as ChatSummary[];
	const entries = [user("time?"), assistant("Noon.")];
	const page = (cloudVoice?: boolean) =>
		html(
			ConversationPage({
				conversations,
				open: { id: 1 as ChatSummary["id"], view: view(entries) },
				language: "en",
				theme: "system",
				labels: {},
				timeZone: "UTC",
				assetVersion: "test-build",
				cloudVoice,
			}),
		);
	const cloud = await page(true);
	assert.match(cloud, /<html lang="en" data-theme="system" data-cloud-voice="">/);
	// Its Stop reading says why the voice stopped when nothing can take over, in the page's words.
	assert.match(
		cloud,
		/<button id="stop-reading"[^>]*data-failed-label="The voice didn&#39;t load\. Try again in a moment\."><svg/,
	);
	// The item is the same either way: the stylesheet shows it from the mark.
	const item = (out: string) =>
		/<button type="button" role="menuitem" id="answer-\d+-speak".*?<\/button>/s.exec(out)?.[0];
	assert.ok(item(cloud));
	for (const out of [await page(false), await page(undefined)]) {
		assert.match(out, /<html lang="en" data-theme="system">/);
		assert.ok(!out.includes("data-cloud-voice"));
		assert.equal(item(out), item(cloud));
	}
});

test("an answer offers a branch from it to a reader who may make one, asking first and posting the answer's entry", async () => {
	const answer = assistant("Paris, then Lyon.");
	const later = assistant("Or Marseille.");
	const entries = [user("where?"), answer, user("else?"), later];
	const branched = async (forks: unknown, language: "en" | "fr" = "en") =>
		html(Entries({ view: { conversation: { id: 4 }, entries, docs: {}, forks } as never, language }));
	const out = await branched({ branch: true });
	const posts = [...out.matchAll(/hx-post="\/c\/4\/branch" hx-vals="([^"]*)"/g)].map((match) => match[1]);
	// Twice under each answer: a wide screen's button, and a phone's menu item.
	const each = (id: number) => [`{&quot;entry&quot;:${id}}`, `{&quot;entry&quot;:${id}}`];
	assert.deepEqual(posts, [...each(answer.id), ...each(later.id)]);
	assert.match(
		out,
		new RegExp(
			`<button class="btn" data-variant="ghost" data-size="icon-sm" type="button" id="answer-${answer.id}-branch" hx-post="/c/4/branch"[^>]*hx-disabled-elt="this" aria-label="Branch from here" data-tooltip="Branch from here" data-side="top"><svg`,
		),
	);
	assert.match(
		out,
		/role="menuitem" hx-post="\/c\/4\/branch"[^>]*hx-disabled-elt="this"><svg[^>]*>.*?<\/svg>Branch from here<\/button>/s,
	);
	// It asks first, in the app's dialog, saying what happens: a new conversation, this one left as it is.
	assert.match(
		out,
		/hx-post="\/c\/4\/branch" hx-vals="[^"]*" hx-confirm="Start a new conversation from this answer\?" data-confirm-detail="The new conversation goes on from here, and this one stays as it is." data-confirm-label="Branch" data-confirm-variant="primary"/,
	);
	const french = await branched({ branch: true }, "fr");
	assert.match(french, /<\/svg>Créer une branche ici<\/button>/);
	assert.match(french, /aria-label="Créer une branche ici" data-tooltip="Créer une branche ici"/);
	assert.match(
		french,
		/hx-confirm="Commencer une nouvelle conversation à partir de cette réponse \?" data-confirm-detail="La nouvelle conversation reprend d’ici, et celle-ci reste telle qu’elle est." data-confirm-label="Créer la branche"/,
	);
	// Someone else's conversation, or one a scheduled run is in, offers none.
	assert.ok(!(await branched({ branch: false })).includes("/branch"));
	assert.ok(!(await branched(undefined)).includes("/branch"));
});

test("the last answer offers to ask its message again when the reader may, and no other answer does", async () => {
	const entries = [user("time?"), assistant("Noon."), user("and now?"), assistant("Still noon.")];
	const draw = async (forks: unknown, language: "en" | "fr" = "en", busy = false) =>
		html(
			Entries({
				view: {
					conversation: { id: 4 },
					entries,
					docs: busy ? { "pi.live": { run: { id: 1 } } } : {},
					forks,
				} as never,
				language,
			}),
		);
	const out = await draw({ branch: true, retry: 77 });
	// A wide screen's button and a phone's menu item, which say why a limit refused them on the same line.
	assert.deepEqual(
		[
			...out.matchAll(
				/hx-post="\/c\/4\/retry" hx-vals="([^"]*)" hx-disabled-elt="this" data-refusal="retry-refusal-77"/g,
			),
		].map((match) => match[1]),
		["{&quot;entry&quot;:77}", "{&quot;entry&quot;:77}"],
	);
	assert.ok(out.indexOf("/retry") > out.indexOf("Still noon."), "under the last answer only");
	// Between Read aloud and Branch from here, as a button and in the answer's menu.
	assert.match(
		out,
		/id="answer-\d+-read"[^>]*>.*?<\/button><button class="btn"[^>]*id="answer-\d+-retry" hx-post="\/c\/4\/retry"[^>]*aria-label="Ask again" data-tooltip="Ask again" data-side="top"><svg[^>]*>.*?<\/svg><\/button><button class="btn"[^>]*id="answer-\d+-branch"/s,
	);
	assert.match(
		out,
		/role="menuitem" hx-post="\/c\/4\/retry"[^>]*><svg[^>]*>.*?<\/svg>Ask again<\/button><button type="button" role="menuitem" hx-post="\/c\/4\/branch"/s,
	);
	const french = await draw({ branch: true, retry: 77 }, "fr");
	assert.match(french, /<\/svg>Redemander<\/button>/);
	assert.match(french, /aria-label="Redemander" data-tooltip="Redemander"/);
	assert.ok(!(await draw({ branch: true })).includes("/retry"));
	assert.ok(!(await draw({ branch: true, retry: 77 }, "en", true)).includes("/retry"));
});

test("a last turn that failed before answering offers to ask its message again under its error", async () => {
	const notice = { id: nextId++, kind: "app.notice", data: { text: "No answer: the model returned an error." } };
	const draw = async (last: unknown[], forks: unknown, language: "en" | "fr" = "en", busy = false) =>
		html(
			Entries({
				view: {
					conversation: { id: 4 },
					entries: [user("time?"), assistant("Noon."), user("and now?"), ...last],
					docs: busy ? { "pi.live": { run: { id: 1 } } } : {},
					forks,
				} as never,
				language,
			}),
		);
	// With the line that says why a limit refused it, hidden until then.
	const button =
		/<div class="failed-retry"><button class="btn" data-variant="outline" data-size="sm" type="button" hx-post="\/c\/4\/retry" hx-vals="\{&quot;entry&quot;:77\}" hx-disabled-elt="this" data-refusal="retry-refusal-77"><svg[\s\S]*?<\/svg>Ask again<\/button><p id="retry-refusal-77" class="limit-refusal" hidden=""><\/p><\/div>/;
	// Its response's error, or the notice that the message got no answer.
	for (const last of [[assistant("", "error", "overloaded")], [notice]]) {
		const out = await draw(last, { retry: 77 });
		assert.match(out, button);
		assert.equal(out.split("/c/4/retry").length, 2, "once, under the failure");
		assert.ok(out.indexOf("failed-retry") > out.indexOf("alert"), "under the alert");
		assert.match(await draw(last, { retry: 77 }, "fr"), /<\/svg>Redemander<\/button>/);
		// Not while a run goes on, nor when the reader may not ask it again.
		assert.ok(!(await draw(last, { retry: 77 }, "en", true)).includes("/retry"));
		assert.ok(!(await draw(last, {})).includes("/retry"));
	}
	// A failure after some text has the answer's toolbar, which offers it; a stopped answer is no failure.
	const partial = await draw([assistant("It is", "error", "overloaded")], { retry: 77 });
	assert.ok(!partial.includes("failed-retry"));
	assert.match(partial, /role="menuitem" hx-post="\/c\/4\/retry"[^>]*><svg[^>]*>.*?<\/svg>Ask again<\/button>/s);
	assert.ok(!(await draw([assistant("", "aborted")], { retry: 77 })).includes("failed-retry"));
	// Nor is the notice that a message queued behind a stopped answer was withdrawn: it is not about the last message.
	assert.ok(!(await draw([assistant("", "aborted"), notice], { retry: 77 })).includes("failed-retry"));
	// Only the last turn: a failure an answer followed is history.
	const earlier = await html(
		Entries({
			view: {
				conversation: { id: 4 },
				entries: [user("a"), assistant("", "error", "boom"), user("b"), assistant("ok")],
				docs: {},
				forks: { retry: 77 },
			} as never,
			language: "en",
		}),
	);
	assert.ok(!earlier.includes("failed-retry"));
});

test("the reader's own messages open an editor, and a message with other versions has arrows to them", async () => {
	const message = (text: string, by: string) => ({
		id: nextId++,
		kind: "app.message",
		data: { text, files: [], by },
		model: [{ role: "user", content: text, timestamp: 0 }],
	});
	const mine = message("for <six>", "me@x");
	const theirs = message("for two", "marie@x");
	const authors = { viewer: "me@x", owner: "me@x", people: { names: { "marie@x": "Marie" } } } as never;
	const draw = async (forks: unknown, language: "en" | "fr" = "en", busy = false) =>
		html(
			Entries({
				view: {
					conversation: { id: 4 },
					entries: [mine, assistant("Noted."), theirs, assistant("Noted too.")],
					docs: busy ? { "pi.live": { run: { id: 1 } } } : {},
					forks,
				} as never,
				authors,
				language,
			}),
		);
	const versions = {
		[mine.id]: { index: 2, count: 3, previous: 7, next: 9 },
		[theirs.id]: { index: 1, count: 2, next: 8 },
	};
	const out = await draw({ branch: true, edit: true, versions });
	// One editor, on the reader's message, which posts its entry; its text escaped like the bubble's. Its pencil opens
	// it. On a touch screen, which shows no pencil, holding a message, or its button for a screen reader, opens the
	// page's message menu, which copies the text its bubble keeps as written, and edits a message that has a pencil:
	// someone else's message is held too, to copy it.
	assert.equal([...out.matchAll(/data-edit-open/g)].length, 1);
	for (const [entry, text] of [
		[mine.id, "for &lt;six&gt;"],
		[theirs.id, "for two"],
	]) {
		assert.match(
			out,
			new RegExp(
				`id="message-${entry}">[\\s\\S]*?<div class="bubble-own" data-hold="true" data-text="${text}">[\\s\\S]*?<button type="button" class="message-actions" data-message-actions="true" aria-haspopup="menu" aria-controls="message-menu" aria-expanded="false" aria-label="Message actions"></button>`,
			),
		);
	}
	assert.match(
		out,
		new RegExp(
			`<div class="own-message flex flex-col items-end gap-2 " id="message-${mine.id}">[\\s\\S]*?<form class="message-editor" data-edit="true" hx-post="/c/4/messages/${mine.id}/edit" hx-disabled-elt="find button\\[type=submit\\]"><textarea class="textarea" name="text" rows="3" required="" aria-label="Edit message">for &lt;six&gt;</textarea><input type="hidden" name="requestId" value=""/>`,
		),
	);
	assert.match(
		out,
		/data-edit-cancel="true">Cancel<\/button><button class="btn" data-size="sm" type="submit">Send<\/button>/,
	);
	// The arrows: the version before and after, and where this one stands; the first has no way back.
	assert.match(
		out,
		/<a class="btn" data-variant="ghost" data-size="icon-sm" href="\/c\/7" aria-label="Previous version"/,
	);
	assert.match(out, /href="\/c\/9" aria-label="Next version"/);
	assert.match(out, /<span aria-hidden="true">2\/3<\/span><span class="sr-only">Version 2 of 3<\/span>/);
	assert.match(
		out,
		/<span class="btn" data-variant="ghost" data-size="icon-sm" aria-disabled="true" aria-hidden="true">[\s\S]*?1\/2/,
	);
	const french = await draw({ branch: true, edit: true, versions }, "fr");
	assert.match(french, /aria-label="Modifier le message"/);
	assert.match(french, /aria-label="Actions du message"/);
	assert.match(french, /Version 2 sur 3/);
	assert.match(french, /aria-label="Version précédente"/);
	// Not while a run goes on, nor where the reader may not edit; the arrows stay.
	for (const shown of [
		await draw({ branch: true, edit: false, versions }),
		await draw({ branch: true, edit: true, versions }, "en", true),
	]) {
		assert.ok(!shown.includes("data-edit"));
		assert.ok(shown.includes('href="/c/9"'));
	}
	// Without versions or an editor, the row holds only the button that opens the menu.
	const plain = await draw({ branch: true, edit: false });
	assert.match(plain, /<div class="message-toolbar"><button type="button" class="message-actions"/);
	assert.ok(!plain.includes("data-edit"));
	// A message of files alone may be edited into one with no text, as the composer sends one.
	const files = {
		...mine,
		id: nextId++,
		data: {
			text: "",
			files: [{ sha: "a".repeat(64), name: "plan.pdf", size: 10, type: "application/pdf", origin: "upload" }],
			by: "me@x",
		},
	};
	const alone = await html(
		Entries({
			view: { conversation: { id: 4 }, entries: [files, assistant("Read.")], docs: {}, forks: { edit: true } } as never,
			authors,
			language: "en",
		}),
	);
	assert.match(alone, /<textarea class="textarea" name="text" rows="3" aria-label="Edit message"><\/textarea>/);
	// It has no bubble to hold, so no menu: its pencil, which a touch screen shows too, edits it.
	assert.match(alone, /<div class="message-toolbar"><button class="btn"[^>]*data-edit-open/);
	assert.ok(!alone.includes("data-hold") && !alone.includes("data-message-actions"));
});

test("the page's one message menu copies a message and edits it, in both languages", async () => {
	const menu = await html(MessageMenu({ language: "en" }));
	assert.match(
		menu,
		/<div class="dropdown-menu message-menu"><button[^>]*id="message-actions-trigger"[^>]*aria-controls="message-menu"[^>]*aria-label="Message actions">[\s\S]*?<div role="menu" id="message-menu"[^>]*><button type="button" role="menuitem" data-copy="" data-copied-label="Copied"><svg[^>]*>[\s\S]*?<\/svg>Copy message<\/button><button type="button" role="menuitem" data-message-edit="true"><svg[^>]*>[\s\S]*?<\/svg>Edit message<\/button><\/div>/,
	);
	const french = await html(MessageMenu({ language: "fr" }));
	assert.match(french, /aria-label="Actions du message"/);
	assert.match(french, /<\/svg>Copier le message<\/button>/);
	assert.match(french, /<\/svg>Modifier le message<\/button>/);
});

test("a branch's header says so after its title, and links to its source while the reader reads it", async () => {
	const base = { id: 1, title: "Trip", ...MINE } as ChatSummary;
	const from = (title: string) => ({ id: 3 as ChatSummary["id"], title });
	const linked = await html(
		ThreadHeader({ conversation: { ...base, branch: { from: from("<i>Plan</i>") } }, language: "en" }),
	);
	assert.match(
		linked,
		/<a class="thread-heading-branch" href="\/c\/3" aria-label="Branched from &lt;i&gt;Plan&lt;\/i&gt;" data-tooltip="Branched from &lt;i&gt;Plan&lt;\/i&gt;"[^>]*><svg[\s\S]*?<span class="thread-heading-branch-label">Branch<\/span><\/a>/,
	);
	assert.ok(linked.indexOf("thread-heading-title") < linked.indexOf("thread-heading-branch"));
	const french = await html(
		ThreadHeader({ conversation: { ...base, branch: { from: from("Plan") } }, language: "fr" }),
	);
	assert.match(french, /aria-label="Branche de « Plan »"[\s\S]*>Branche<\/span>/);
	// Its source deleted, or not the reader's to read: the chip says only that it is a branch.
	const alone = await html(ThreadHeader({ conversation: { ...base, branch: {} }, language: "en" }));
	assert.match(alone, /<span class="thread-heading-branch"><svg[\s\S]*?>Branch<\/span><\/span>/);
	assert.ok(!alone.includes('href="/c/'));
	assert.ok(!(await html(ThreadHeader({ conversation: base, language: "en" }))).includes("thread-heading-branch"));
});

test("a closed tool step shows whether it failed, and its output only once open", async () => {
	const card = async (text: string) => {
		const call = { type: "toolCall", id: `call-${nextId}`, name: "current_time", arguments: {} };
		const answer = {
			id: nextId++,
			kind: "pi.assistant",
			model: [
				{ role: "assistant", content: [call], stopReason: "toolUse", usage: {}, api: "x", provider: "x", model: "x" },
			],
		};
		const result = {
			id: nextId++,
			kind: "pi.tool-result",
			model: [
				{
					role: "toolResult",
					toolCallId: call.id,
					toolName: call.name,
					content: [{ type: "text", text }],
					isError: true,
					timestamp: 0,
				},
			],
		};
		return html(Entries({ view: view([answer, result]), language: "en" }));
	};
	const lines = await card("\n  First line  \nsecond line\n");
	assert.match(lines, /<span class="badge" data-variant="destructive">error<\/span>/);
	assert.ok(!/<summary>[\s\S]*?First line[\s\S]*?<\/summary>/.test(lines));
	assert.match(lines, /<\/summary><div class="activity-steps"><div class="tool-body">[\s\S]*?First line/);
});

test("every dialog that asks before it does something has a Cancel that closes it", async () => {
	const page = await html(
		ConversationPage({
			conversations: [chat(1, "Hi")],
			open: { id: 1 as ChatSummary["id"], view: view([user("hi"), assistant("Hello!")]) },
			language: "en",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	const asking = [...page.matchAll(/<dialog id="([\w-]+)"[\s\S]*?<\/dialog>/g)].filter(([dialog]) =>
		dialog.includes("<footer>"),
	);
	assert.deepEqual(asking.map(([, id]) => id).sort(), [
		"confirm-dialog",
		"delete-dialog",
		"project-delete-dialog",
		"project-dialog",
		"rename-dialog",
	]);
	for (const [dialog, id] of asking) {
		assert.match(dialog, /<footer>.*<button class="btn"[^>]* type="button" data-dialog-close="[^"]*">Cancel</, id);
	}
});

test("the page has one polite live region and a jump-to-latest pill, hidden until the reader scrolls up", async () => {
	const page = await html(
		ConversationPage({
			conversations: [chat(1, "Hi")],
			open: { id: 1 as ChatSummary["id"], view: view([user("hi"), assistant("Hello!")]) },
			language: "fr",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.equal(page.match(/aria-live=/g)?.length, 1);
	assert.match(page, /<div id="announcer" class="sr-only" role="status" aria-live="polite" aria-atomic="true">/);
	assert.match(
		page,
		/<button id="jump-latest"[^>]*hidden="">.*?<span class="jump-latest-label">Aller au dernier message<\/span><\/button>/,
	);
	assert.match(page, /<dialog id="rename-dialog"/);
	assert.match(page, /<dialog id="delete-dialog"/);
	// The header's actions are the thread's menu.
	assert.match(page, /id="header-thread-trigger"[^>]*aria-label="Actions"/);
});

test("an answered turn ends with a toolbar: back to its start, then its actions and how long the work took since the message and when it ended, as buttons and a line, and as a phone's menu", async () => {
	const answer = (text: string, timestamp: number, durationMs?: number, stopReason = "stop") => ({
		id: nextId++,
		kind: "pi.assistant",
		model: [
			{
				role: "assistant",
				content: [{ type: "text", text }],
				stopReason,
				usage: {},
				api: "x",
				provider: "x",
				model: "x",
				timestamp,
				durationMs,
			},
		],
	});
	const start = Date.UTC(2026, 9, 23, 20, 29, 0);
	// From the message, taken up 2 seconds before the first request, to the end of the last response: 36 seconds,
	// ending at 22:29 in Paris: on one line after a wide screen's buttons, and each on its line atop a phone's menu,
	// which describes it. The menu and every tooltip open over the answer: under the last answer, the composer would
	// cut them. The buttons hold no copy of the answer: Copy answer takes it from the menu's item.
	const done = answer("Done.", start + 20_000, 14_000);
	const out = await html(
		Entries({
			view: view([user("q", start - 2_000), answer("Looking.", start, 4_000), done]),
			language: "en",
			timeZone: "Europe/Paris",
		}),
	);
	assert.match(
		out,
		new RegExp(
			`<div class="turn space-y-3">.*<div class="answer-toolbar"><button[^>]*data-to-start[^>]*aria-label="Back to the start" data-tooltip="Back to the start" data-side="top" data-align="start">.*?</button><div class="answer-actions"><button class="btn copy-button" data-variant="ghost" data-size="icon-sm" type="button" data-copy-answer="true" aria-label="Copy answer" data-tooltip="Copy answer" data-copied-label="Copied" data-side="top"><svg[^>]*>.*?</svg><svg[^>]*>.*?</svg></button><button class="btn" data-variant="ghost" data-size="icon-sm" type="button" id="answer-${done.id}-read" data-speak="answer-${done.id}" data-lang="en" data-code-label="Code block\\." data-tooltip="Read aloud" data-reading-tooltip="Stop reading" data-side="top"><span class="speak-start"><svg[^>]*>.*?</svg><span class="sr-only">Read aloud</span></span><span class="speak-stop"><svg[^>]*>.*?</svg><span class="sr-only">Stop reading</span></span></button><p class="answer-note">Worked for 36 seconds · 23 Oct, 22:29</p></div><div class="dropdown-menu"><button type="button" class="btn" data-variant="ghost" data-size="icon-sm" id="answer-${done.id}-trigger" aria-haspopup="menu" aria-controls="answer-${done.id}-menu" aria-expanded="false" aria-label="More" data-tooltip="More" data-side="top" data-align="start"><svg[^>]*>.*?</svg></button><div data-popover="true" id="answer-${done.id}-popover" aria-hidden="true" data-side="top" data-align="start"><p class="menu-note" id="answer-${done.id}-note">Worked for 36 seconds\n23 Oct, 22:29</p><div role="menu" id="answer-${done.id}-menu" aria-labelledby="answer-${done.id}-trigger" aria-describedby="answer-${done.id}-note"><button type="button" role="menuitem" data-copy="Looking\\.\n\nDone\\." data-copied-label="Copied"><svg[^>]*>.*?</svg>Copy answer</button><button type="button" role="menuitem" id="answer-${done.id}-speak" data-speak="answer-${done.id}" data-lang="en" data-code-label="Code block\\."><svg[^>]*>.*?</svg><span class="speak-start">Read aloud</span><span class="speak-stop">Stop reading</span></button></div></div></div></div></div>`,
			"s",
		),
	);
	const fr = await html(Entries({ view: view([user("q", start), answer("Fini.", start, 1_000)]), language: "fr" }));
	assert.ok(fr.includes(`aria-label="${t("fr", "backToStart")}"`));
	assert.ok(fr.includes('aria-label="Plus"'));
	// A first attempt that failed and was retried is not shown, but its time is part of the work.
	const retried = await html(
		Entries({
			view: view([user("q", start), answer("", start, 300_000, "error"), answer("Done.", start + 303_000, 2_000)]),
			language: "en",
			timeZone: "Europe/Paris",
		}),
	);
	assert.match(retried, />Worked for 5 min 5 sec\n23 Oct, 22:34<\/p>/);
	assert.match(retried, /<p class="answer-note">Worked for 5 min 5 sec · 23 Oct, 22:34<\/p>/);
	assert.equal(retried.match(/class="turn /g)?.length, 1);
	assert.ok(!retried.includes('data-variant="destructive"'));
	const french = await html(
		Entries({
			view: view([user("q", start + 60_000), answer("Fini.", start + 60_000, 65_000)]),
			language: "fr",
			timeZone: "Europe/Paris",
		}),
	);
	assert.match(french, />A travaillé pendant 1\smin 5\ss\n23 oct\., 22:31<\/p>/);
	// An answer from before pi-ai measured responses only says when.
	const legacy = await html(
		Entries({ view: view([user("q"), answer("Old.", start)]), language: "en", timeZone: "Europe/Paris" }),
	);
	assert.match(legacy, /<p class="menu-note" id="answer-\d+-note">23 Oct, 22:29<\/p>/);
	assert.match(legacy, /<p class="answer-note">23 Oct, 22:29<\/p>/);
});

const photo = { sha: "a".repeat(64), name: "photo.png", size: 2048, type: "image/png", origin: "upload" };
const invoice = {
	sha: "b".repeat(64),
	name: "facture été.docx",
	size: 1_200_000,
	type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	origin: "upload",
};

test("a message with files shows them above its text: an image opens in the viewer, another file downloads", async () => {
	const message = (text: string, files: unknown[]) => ({
		id: nextId++,
		kind: "app.message",
		data: { text, files },
		model: [{ role: "user", content: text, timestamp: 0 }],
	});
	const conversationView = (entries: unknown[]) => ({ ...view(entries), conversation: { id: 5 } });
	const out = await html(
		Entries({ view: conversationView([message("Here they are", [photo, invoice])]), language: "en" }),
	);
	assert.ok(out.includes(`href="/c/5/files/${photo.sha}/photo.png"`));
	assert.ok(out.includes(`href="/c/5/files/${invoice.sha}/facture%20%C3%A9t%C3%A9.docx"`));
	assert.match(out, /<img class="file-thumb" src="\/c\/5\/files\/a{64}\/photo.png"/);
	assert.ok(out.includes('download="facture été.docx"'));
	assert.ok(out.includes("1.2 MB"));
	// An image opens over the conversation, never in its place; another file downloads, and app/viewer.js hands it to the
	// share sheet instead in the app pinned to an iPhone's home screen (data-view-file).
	assert.match(
		out,
		/<a class="file-chip" href="[^"]*photo.png" data-view-image="photo.png" aria-label="View photo.png">/,
	);
	assert.ok(!out.includes('download="photo.png"'));
	assert.match(
		out,
		/<a class="file-chip" href="[^"]*facture%20%C3%A9t%C3%A9.docx" download="facture été.docx" data-view-file="facture été.docx" aria-label="Download facture été.docx">/,
	);
	assert.ok(out.indexOf("photo.png") < out.indexOf("Here they are"), "the files come before the text");

	const filesOnly = await html(Entries({ view: conversationView([message("", [invoice])]), language: "en" }));
	assert.ok(filesOnly.includes("facture été.docx"));
	assert.ok(!filesOnly.includes("bubble-own"), "a message of files alone has no empty bubble");
	// The page follows a new message only until its top, files included, reaches the top of the screen.
	assert.match(out, /<div class="own-message [^"]*" id="message-\d+"><ul class="message-files"/);
	assert.match(filesOnly, /<div class="own-message [^"]*" id="message-\d+"><ul class="message-files"/);
});

test("the addresses in the person's message are links to a new tab, shown as their site and the start of their path", async () => {
	const booking =
		"https://www.booking.com/hotel/es/pinar-vip-class.fr.html?aid=304142&label=gen173nr-1FCAEoggI46AdIM1gEaE2IAQGYAQ24&sid=abc#tmpl";
	const text = `Ici ${booking}\net https://matrix.org/? ou www.google.com, mais pas notes.md ni moi@exemple.fr <b>ok</b>`;
	const out = await html(Entries({ view: view([user(text)]), language: "fr" }));
	const link = (href: string, label: string) =>
		`<a href="${href.replaceAll("&", "&amp;")}" target="_blank" rel="noopener noreferrer">${label}</a>`;
	assert.ok(
		out.includes(link(booking, "booking.com/hotel/es/pinar-vip-class.fr…")),
		"the whole address, a short label",
	);
	assert.ok(out.includes(`${link("https://matrix.org/", "matrix.org")}?`), "the question mark after it stays text");
	assert.ok(out.includes(`${link("http://www.google.com", "google.com")},`));
	assert.equal(out.match(/<a /g)?.length, 3, "a file's name and an email address stay text");
	assert.ok(out.includes("&lt;b&gt;ok&lt;/b&gt;"), "the rest is text, escaped");
	assert.ok(out.includes("</a>\net "), "the line break stays where it was written");

	const { linkLabel } = await import("../src/ui/markdown.ts");
	assert.equal(linkLabel("https://fr.wikipedia.org/wiki/Djerba_(île)"), "fr.wikipedia.org/wiki/Djerba_(île)");
	assert.equal(linkLabel("https://example.com/search?q=lyon"), "example.com/search…", "a query is left out");
	assert.equal(linkLabel("http://localhost:8080/c/12/"), "localhost:8080/c/12");
});

/** A committed response made of `content`, which ends in tool calls. */
const calls = (content: unknown[]) => ({
	id: nextId++,
	kind: "pi.assistant",
	model: [{ role: "assistant", content, stopReason: "toolUse", usage: {}, api: "x", provider: "x", model: "x" }],
});
const toolCall = (id: string, name: string) => ({ type: "toolCall", id, name, arguments: {} });
const toolResult = (toolCallId: string, toolName: string, details?: unknown, isError = false) => ({
	id: nextId++,
	kind: "pi.tool-result",
	model: [
		{
			role: "toolResult",
			toolCallId,
			toolName,
			content: [{ type: "text", text: "ok" }],
			details,
			isError,
			timestamp: 0,
		},
	],
});

/** A compaction's entry, as `wholeView` places it: after what it summarized, before the first entry it kept. */
const compaction = () => ({
	id: nextId++,
	kind: "pi.compaction",
	model: [{ role: "user", content: "The summary", timestamp: 0 }],
	data: { reason: "threshold" },
});
/** The summary's divider, which a transcript drawn before the compaction did not have. */
const SUMMARIZED = new RegExp(`<div class="[^"]*"><hr[^>]*><span>${t("en", "summarized")}</span><hr[^>]*></div>`);

test("the messages before a compaction stay above its divider, and a turn it cut stays one turn after it", async () => {
	const report = { sha: "c".repeat(64), name: "Trip.pdf", size: 5300, type: "application/pdf", origin: "artifact" };
	const before = [
		user("Plan our trip to Seville"),
		calls([{ type: "text", text: "Looking at the dates." }, toolCall("first", "current_time")]),
		toolResult("first", "current_time"),
	];
	const kept = [
		calls([toolCall("hand", "create_artifact")]),
		toolResult("hand", "create_artifact", { artifact: report }),
		assistant("Here is the itinerary."),
	];
	const drawn = (entries: unknown[], docs?: Record<string, unknown>) =>
		html(Entries({ view: view(entries, docs), language: "en" }));
	const whole = await drawn([...before, compaction(), ...kept]);
	assert.ok(SUMMARIZED.test(whole), "the divider says where the summary starts");
	assert.equal(
		whole.replace(SUMMARIZED, ""),
		await drawn([...before, ...kept]),
		"the same messages and steps as before the compaction",
	);
	assert.equal(whole.split('class="turn ').length, 2, "the turn the compaction cut is one turn");
	assert.ok(whole.indexOf("Plan our trip") < whole.search(SUMMARIZED));
	assert.ok(whole.search(SUMMARIZED) < whole.indexOf("Looking at the dates."), "the cut turn is drawn after it whole");

	// Cut where the person wrote: the divider is between the answer and their message.
	const next = [user("And the hotels?"), assistant("Two hotels near the cathedral.")];
	const between = await drawn([...before, ...kept, compaction(), ...next]);
	assert.ok(between.indexOf("Here is the itinerary.") < between.search(SUMMARIZED));
	assert.ok(between.search(SUMMARIZED) < between.indexOf("And the hotels?"));
	assert.equal(between.replace(SUMMARIZED, ""), await drawn([...before, ...kept, ...next]));

	// Placed between two model calls of a run, the run then goes on with the turn the compaction cut.
	const running = await drawn([...before, compaction()], { "pi.live": { run: { taskId: 1, inputs: [] } } });
	assert.ok(running.search(SUMMARIZED) < running.indexOf("Looking at the dates."));

	const { panelOf } = await import("../src/ui/panel.tsx");
	assert.deepEqual(
		panelOf([...before, ...kept, compaction(), ...next] as never).outputs.map((file) => file.name),
		["Trip.pdf"],
		"the panel lists what the messages before the compaction handed over",
	);
});

test("a file the assistant handed over is a card where it handed it over, between what it wrote before and after", async () => {
	const report = { sha: "c".repeat(64), name: "Budget 2026.xlsx", size: 5300, type: "text/csv", origin: "artifact" };
	const entries = [
		user("Make me a budget"),
		calls([toolCall("make", "bash")]),
		toolResult("make", "bash"),
		calls([{ type: "text", text: "Here is your budget." }, toolCall("hand", "create_artifact")]),
		toolResult("hand", "create_artifact", { artifact: report }),
		assistant("Open it in Excel."),
	];
	const out = await html(Entries({ view: { ...view(entries), conversation: { id: 9 } }, language: "fr" }));
	assert.match(out, /<details class="activity" id="steps-tool-make">/);
	assert.ok(!out.includes('id="tool-hand"'), "handing the file over is not a step");
	assert.equal(out.split('class="artifact-card"').length, 2, "one card");
	assert.ok(out.includes(`href="/c/9/files/${report.sha}/Budget%202026.xlsx"`));
	assert.ok(out.includes("Télécharger"));
	assert.match(out, /download="Budget 2026.xlsx" data-view-file="Budget 2026.xlsx"/);
	const order = ["steps-tool-make", "Here is your budget.", "artifact-card", "Open it in Excel."].map((part) =>
		out.indexOf(part),
	);
	assert.deepEqual(
		order,
		order.toSorted((a, b) => a - b),
		"the card sits where it was handed over",
	);

	// Until its result is in, the call shows nothing; one that failed is a step that says so.
	const pending = await html(Entries({ view: view(entries.slice(0, 4)), language: "en" }));
	assert.ok(pending.includes("Here is your budget.") && !pending.includes("artifact-card"));
	const failed = await html(
		Entries({
			view: view([...entries.slice(0, 4), toolResult("hand", "create_artifact", undefined, true)]),
			language: "en",
		}),
	);
	assert.ok(!failed.includes("artifact-card"));
	assert.match(failed, /<details class="activity" id="steps-tool-hand">/);
	assert.match(failed, /data-variant="destructive">error</, "the failed hand-over is a step with its error");
});

test("a map the assistant showed is Google's frame where it showed it, drawn only with a key", async () => {
	const shown = (toolCallId: string, map: unknown) => toolResult(toolCallId, "show_map", { map });
	const entries = [
		user("Charpennes to Monplaisir?"),
		calls([toolCall("here", "show_map")]),
		shown("here", { mode: "place", place: "place_id:ChIJy_2BZIXq9EcRQjG7Yy6sCBE" }),
		calls([{ type: "text", text: "You start here. The way there:" }, toolCall("there", "show_map")]),
		shown("there", {
			mode: "directions",
			origin: "place_id:ChIJy_2BZIXq9EcRQjG7Yy6sCBE",
			destination: "Monplaisir-Lumière, Lyon",
			travelMode: "transit",
		}),
		assistant("Metro B, then D."),
	];
	const out = await html(Entries({ view: view(entries), language: "fr", mapsKey: "browser-key" }));

	assert.equal(out.split('class="map-embed"').length, 3, "one frame per map");
	assert.ok(
		out.includes(
			'src="https://www.google.com/maps/embed/v1/place?key=browser-key&amp;language=fr&amp;q=place_id%3AChIJy_2BZIXq9EcRQjG7Yy6sCBE"',
		),
	);
	assert.ok(
		out.includes(
			'src="https://www.google.com/maps/embed/v1/directions?key=browser-key&amp;language=fr&amp;origin=place_id%3AChIJy_2BZIXq9EcRQjG7Yy6sCBE&amp;destination=Monplaisir-Lumi%C3%A8re%2C+Lyon&amp;mode=transit"',
		),
	);
	assert.match(out, /<iframe id="map-here" class="map-embed"/, "the call's id keeps the frame across snapshots");
	assert.match(out, /title="Carte de l’itinéraire" loading="lazy" referrerpolicy="strict-origin-when-cross-origin"/);
	assert.match(out, /sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"/);
	assert.ok(!out.includes('class="activity"'), "showing a map is not a step");
	const order = ['id="map-here"', "You start here.", 'id="map-there"', "Metro B, then D."].map((part) =>
		out.indexOf(part),
	);
	assert.deepEqual(
		order,
		order.toSorted((a, b) => a - b),
		"each map sits where it was shown",
	);

	const keyless = await html(Entries({ view: view(entries), language: "fr" }));
	assert.ok(!keyless.includes("<iframe"), "without a key there is no map to draw");
	assert.ok(keyless.includes("Metro B, then D."));
	const mapOnly = await html(Entries({ view: view(entries.slice(0, 3)), language: "fr" }));
	assert.ok(!mapOnly.includes('class="turn'), "a turn of a map alone, with no key, draws nothing");
});

test("pictures an older conversation showed one per call make one gallery where their calls are, one only saved in its step, all credited", async () => {
	const call = (id: string, name = "show_image") => ({ type: "toolCall", id, name, arguments: {} });
	const steps = {
		id: nextId++,
		kind: "pi.assistant",
		model: [
			{
				role: "assistant",
				content: [
					{ type: "text", text: "Here it is." },
					call("flag"),
					call("seal"),
					call("bridge"),
					call("broken"),
					call("kept", "save_image"),
				],
				stopReason: "toolUse",
				usage: {},
				api: "x",
				provider: "x",
				model: "x",
			},
		],
	};
	const shown = (toolCallId: string, details: unknown, isError = false, toolName = "show_image") => ({
		id: nextId++,
		kind: "pi.tool-result",
		model: [
			{
				role: "toolResult",
				toolCallId,
				toolName,
				content: [{ type: "text", text: "ok" }],
				details,
				isError,
				timestamp: 0,
			},
		],
	});
	const flag = { sha: "f".repeat(64), name: "Flag of Bhutan.png", size: 4096, type: "image/png", origin: "asset" };
	const source = {
		site: "Wikimedia Commons",
		url: "https://commons.wikimedia.org/wiki/File:Flag_of_Bhutan.svg",
		title: "Flag of Bhutan",
		author: "<b>Drawn</b> by X",
		license: "Public domain",
	};
	const entries = [
		user("What does the flag of Bhutan look like?"),
		steps,
		shown("flag", { asset: flag, source, shown: true, width: 1280, height: 853 }),
		shown("seal", { asset: { ...flag, sha: "b".repeat(64), name: "Emblem.png" }, source, shown: true }),
		// A source that is no web page, and a failed call, show nothing.
		shown("bridge", {
			asset: { ...flag, sha: "e".repeat(64) },
			source: { ...source, url: "javascript:alert(1)" },
			shown: true,
		}),
		shown("broken", { asset: { ...flag, sha: "d".repeat(64) }, source, shown: true }, true),
		shown(
			"kept",
			{ asset: { ...flag, sha: "c".repeat(64), name: "Drapeau.png" }, source, shown: false },
			false,
			"save_image",
		),
		assistant("A thunder dragon on yellow and orange."),
	];
	const out = await html(Entries({ view: { ...view(entries), conversation: { id: 5 } }, language: "fr" }));

	assert.equal(out.split('class="gallery-item"').length, 3, "one figure per picture shown");
	assert.ok(!out.includes("e".repeat(64)) && !out.includes("d".repeat(64)));
	assert.match(
		out,
		/<div id="gallery-asset-flag" class="gallery-frame"><div class="gallery" data-count="2"><figure id="asset-flag" class="gallery-item">.*?<\/figure><figure id="asset-seal" class="gallery-item">/s,
		"pictures shown one after another share a gallery, each keeping its call's id across snapshots",
	);
	const url = `/c/5/files/${flag.sha}/Flag%20of%20Bhutan.png`;
	assert.ok(
		out.includes(
			`<a href="${url}" data-view-image="Flag of Bhutan.png" data-credit="&lt;b&gt;Drawn&lt;/b&gt; by X · Public domain · Wikimedia Commons" target="_blank" rel="noopener noreferrer">`,
		),
		"a picture with no caption has none for the viewer",
	);
	assert.ok(out.includes(`<img src="${url}" alt="Flag of Bhutan" width="1280" height="853" loading="lazy"/>`));
	assert.ok(
		out.includes(
			'<figcaption><span class="asset-credit">&lt;b&gt;Drawn&lt;/b&gt; by X · Public domain · <a href="https://commons.wikimedia.org/wiki/File:Flag_of_Bhutan.svg" target="_blank" rel="noopener noreferrer">Wikimedia Commons</a></span></figcaption>',
		),
		"the credit is text, never markup",
	);
	const at = (text: string) => out.indexOf(text);
	assert.ok(
		at("Here it is.") < at('class="gallery-frame"') && at('class="gallery-frame"') < at('<details class="activity"'),
		"the pictures are drawn where their calls are, after what introduces them and before the steps that follow",
	);

	// The picture only saved for a document is a card in its step, folded with it, and nowhere else.
	const kept = `/c/5/files/${"c".repeat(64)}/Drapeau.png`;
	const chip = out.indexOf('<div id="asset-kept" class="asset-chip">');
	assert.ok(chip > out.indexOf('<details class="activity"') && chip < out.indexOf("A thunder dragon"));
	assert.equal(out.split(kept).length, 3, "its thumbnail and the link that opens it, once");
	assert.ok(
		out.includes(
			`<a class="asset-chip-file" href="${kept}" data-view-image="Drapeau.png" target="_blank" rel="noopener noreferrer" aria-label="Voir Drapeau.png"><img src="${kept}" alt="" loading="lazy"/></a>`,
		),
	);
	assert.match(out, /<div class="truncate text-sm">Drapeau.png<\/div><div class="asset-credit">&lt;b&gt;Drawn/);
});

test("pictures shown in one call are one whole with its caption, or a gallery of four tiles at most, the last saying how many more, with a dot each", async () => {
	const picture = (index: number, caption?: string) => ({
		asset: {
			sha: String(index).repeat(64),
			name: `Malaga ${index}.jpg`,
			size: 4096,
			type: "image/jpeg",
			origin: "asset",
		},
		source: {
			site: "Wikimedia Commons",
			url: `https://commons.wikimedia.org/wiki/File:Malaga_${index}.jpg`,
			title: `Malaga ${index}`,
			license: "CC BY-SA 4.0",
		},
		shown: true,
		...(caption === undefined ? {} : { caption }),
	});
	const turn = (id: string, pictures: unknown[]) => [
		{
			id: nextId++,
			kind: "pi.assistant",
			model: [
				{
					role: "assistant",
					content: [{ type: "toolCall", id, name: "show_images", arguments: {} }],
					stopReason: "toolUse",
					usage: {},
					api: "x",
					provider: "x",
					model: "x",
				},
			],
		},
		{
			id: nextId++,
			kind: "pi.tool-result",
			model: [
				{
					role: "toolResult",
					toolCallId: id,
					toolName: "show_images",
					content: [{ type: "text", text: "ok" }],
					details: { pictures },
					isError: false,
					timestamp: 0,
				},
			],
		},
	];
	const draw = (entries: unknown[], removed?: string[]) =>
		html(
			Entries({
				view: { ...view([user("Show me Malaga"), ...(entries as never[])]), conversation: { id: 5 } },
				removed,
				language: "fr",
			}),
		);

	// One picture is drawn whole, its caption over its credit.
	const alone = await draw(turn("one", [picture(1, "L’Alcazaba au <i>soir</i>")]));
	assert.ok(!alone.includes("gallery"), "no gallery for one picture");
	assert.match(
		alone,
		/<figure id="asset-one-0" class="asset"><a [^>]*data-caption="L’Alcazaba au &lt;i&gt;soir&lt;\/i&gt;"/,
	);
	assert.match(alone, /<img [^>]*alt="L’Alcazaba au &lt;i&gt;soir&lt;\/i&gt;"/, "the caption describes the picture");
	assert.match(
		alone,
		/<figcaption><span class="asset-caption">L’Alcazaba au &lt;i&gt;soir&lt;\/i&gt;<\/span><span class="asset-credit">CC BY-SA 4\.0 · <a /,
		"the caption is text, never markup",
	);

	// Six: the grid shows four, the fourth saying two more; the carousel and the viewer have all six.
	const six = await draw(
		turn(
			"six",
			[1, 2, 3, 4, 5, 6].map((index) => picture(index, `Vue ${index}`)),
		),
	);
	assert.match(six, /<div id="gallery-asset-six-0" class="gallery-frame"><div class="gallery" data-count="5">/);
	assert.equal(six.split('class="gallery-item"').length, 7);
	assert.equal(six.split("data-view-image=").length, 7, "every picture opens in the viewer");
	assert.match(
		six,
		/<figure id="asset-six-3" class="gallery-item"><a [^>]*>.*?<\/a><span class="gallery-more"><span aria-hidden="true">\+2<\/span><span class="sr-only">2 de plus<\/span><\/span><figcaption>/s,
	);
	assert.equal(six.split("gallery-more").length, 2, "only the fourth tile says how many more");
	assert.match(
		six,
		/<div class="gallery-dots" aria-hidden="true"><span data-active=""><\/span>(<span><\/span>){5}<\/div><\/div>/,
	);

	// A picture the person deleted stays in its place, as deleted.
	const gone = await draw(turn("two", [picture(1, "Vue 1"), picture(2, "Vue 2")]), [`${"2".repeat(64)}/Malaga 2.jpg`]);
	assert.match(gone, /<figure id="asset-two-1" class="gallery-item"><span class="file-chip file-deleted">/);
	assert.equal(gone.split("data-view-image=").length, 2);
	// Nor its hash: a message names a file by it, so a reader of the page could attach it again.
	assert.ok(!gone.includes("2".repeat(64)), "a deleted picture's hash leaves the page");
});

test("an image opens over the whole screen in the page's one image viewer, its download or sharing in a bar across its top", async () => {
	const { ArtifactCard, ImageViewer } = await import("../src/ui/files.tsx");
	const chart = { sha: "d".repeat(64), name: "chart.png", size: 4096, type: "image/png", origin: "artifact" as const };
	const card = await html(ArtifactCard({ conversation: 3 as ChatSummary["id"], file: chart, language: "en" }));
	assert.match(card, /<a href="\/c\/3\/files\/d{64}\/chart.png" data-view-image="chart.png" target="_blank"/);
	assert.ok(!card.includes("<span>View</span>"), "the image itself opens the viewer");
	const viewer = await html(ImageViewer({ language: "fr" }));
	assert.match(
		viewer,
		/^<dialog id="image-viewer" class="image-viewer" aria-labelledby="image-viewer-name"><div class="image-viewer-bar">/,
	);
	// app/viewer.js shows the image or, in the pinned app, the file's name, and the download or the share button.
	assert.match(viewer, /<img alt="" data-viewer-image="true" hidden=""/);
	assert.match(viewer, /<div class="image-viewer-file" data-viewer-file="true" hidden="">/);
	assert.match(
		viewer,
		/download="" data-tooltip="Télécharger" data-viewer-download="true" data-label="Télécharger \{name\}"/,
	);
	assert.match(viewer, /aria-label="Enregistrer" data-tooltip="Enregistrer" data-viewer-share="true" hidden=""/);
	assert.match(viewer, /aria-label="Fermer" data-tooltip="Fermer" data-dialog-close="true"/);
	// A gallery's pictures: where this one is in it, the others on either side, and its credit along the foot.
	assert.match(
		viewer,
		/<span class="image-viewer-count" data-viewer-count="true" data-label="\{index\} sur \{count\}" hidden=""><\/span>/,
	);
	assert.match(viewer, /aria-label="Image précédente" data-viewer-step="-1" hidden="">/);
	assert.match(viewer, /aria-label="Image suivante" data-viewer-step="1" hidden="">/);
	assert.match(viewer, /<p class="image-viewer-credit" data-viewer-credit="true" hidden=""><\/p>/);
	assert.ok(!viewer.includes("data-pdfjs"), "PDFs open in the panel, not here");
	const page = await html(
		ConversationPage({
			conversations: [],
			open: { id: 1 as ChatSummary["id"], view: view([]) },
			language: "en",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.equal(page.split('id="image-viewer"').length, 2, "one viewer on the page");
});

test("a conversation's page has the panel, closed, with its button in the header and its viewer for text files and PDFs", async () => {
	const page = await html(
		ConversationPage({
			conversations: [],
			open: { id: 4 as ChatSummary["id"], view: { ...view([user("hello")]), conversation: { id: 4 } } },
			language: "fr",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.match(
		page,
		/<button class="btn panel-toggle" data-variant="ghost" data-size="sm" type="button" aria-controls="panel" aria-expanded="false" data-tooltip="Détails"/,
	);
	assert.match(page, /<span id="panel-progress" class="contents" sse-swap="progress"><\/span>/, "no plan, no count");
	// PDF.js loads only when a PDF opens, from versioned addresses: its own files' folder carries the version in its
	// path, since PDF.js adds their names after it.
	assert.match(
		page,
		/<aside id="panel" class="side-panel" aria-label="Détails" data-pdfjs="\/vendor\/pdf.min.mjs\?v=test-build" data-pdfjs-worker="\/vendor\/pdf.worker.min.mjs\?v=test-build" data-pdfjs-files="\/vendor\/pdfjs\/test-build\/">/,
	);
	assert.match(page, /<div id="panel-body" class="panel-scroll" sse-swap="panel" hx-swap="morph:innerHTML">/);
	assert.ok(page.includes(t("fr", "panelEmpty")), "an empty overview says what will show there");
	assert.match(
		page,
		/data-failed="Impossible d’afficher ce fichier." data-locked="Ce PDF est protégé par un mot de passe : télécharge-le pour l’ouvrir." data-page="Page \{page\} sur \{count\}"/,
	);
	assert.ok(page.indexOf('id="panel"') > page.indexOf('id="composer-footer"'), "beside the conversation, after it");

	const draft = await html(
		ConversationPage({
			conversations: [],
			language: "en",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "v",
		}),
	);
	assert.ok(!draft.includes('id="panel"') && !draft.includes("data-panel-toggle"), "a new chat has nothing beside it");
});

test("the panel lists a conversation's plan, files, notes and web pages, newest first, each as the transcript opens it", async () => {
	const { PanelBody, PanelCount, panelOf } = await import("../src/ui/panel.tsx");
	const { initialNotes } = await import("../src/agent/note-model.ts");
	const photo = { sha: "a".repeat(64), name: "plan.jpg", size: 2000, type: "image/jpeg", origin: "upload" };
	const memo = { sha: "b".repeat(64), name: "memo.md", size: 1200, type: "text/markdown", origin: "upload" };
	const report = { sha: "c".repeat(64), name: "report.pdf", size: 52_000, type: "application/pdf", origin: "artifact" };
	const sheet = { sha: "e".repeat(64), name: "budget.xlsx", size: 9000, type: "application/zip", origin: "artifact" };
	const picture = (sha: string, name: string) => ({
		asset: { sha: sha.repeat(64), name, size: 3000, type: "image/jpeg", origin: "asset" },
		source: { site: "Wikimedia Commons", url: `https://commons.wikimedia.org/wiki/File:${name}`, title: name },
		shown: true,
	});
	const search = (id: string, text: string) => ({
		...toolResult(id, "mcp__exa__web_search_exa"),
		model: [
			{
				role: "toolResult",
				toolCallId: id,
				toolName: "mcp__exa__web_search_exa",
				content: [{ type: "text", text }],
				isError: false,
				timestamp: 0,
			},
		],
	});
	const planCall = (id: string, statuses: string[]) => ({
		type: "toolCall",
		id,
		name: "update_plan",
		arguments: { steps: statuses.map((status, index) => ({ step: `Step ${index + 1}`, status })) },
	});
	const entries = [
		{
			id: nextId++,
			kind: "app.message",
			data: { text: "Here", files: [photo, memo] },
			model: [{ role: "user", content: "Here", timestamp: 0 }],
		},
		calls([planCall("plan-1", ["in_progress", "pending", "pending"])]),
		toolResult("plan-1", "update_plan"),
		calls([toolCall("find", "mcp__exa__web_search_exa")]),
		search(
			"find",
			"Title: First page\nURL: https://www.example.com/a\nPublished: N/A\n\nTitle: Other\nURL: javascript:alert(1)\n\n# Fetched\nURL: https://news.example.org/b",
		),
		calls([
			toolCall("hand", "create_artifact"),
			toolCall("hand-2", "create_artifact"),
			toolCall("lost", "create_artifact"),
		]),
		toolResult("hand", "create_artifact", { artifact: report }),
		toolResult("hand-2", "create_artifact", { artifact: sheet }),
		toolResult("lost", "create_artifact", { artifact: { ...report, name: "lost.pdf" } }, true),
		calls([toolCall("gallery", "show_images")]),
		toolResult("gallery", "show_images", { pictures: [picture("1", "Alcazaba.jpg"), picture("2", "Gibralfaro.jpg")] }),
		calls([toolCall("open", "note_open"), toolCall("edit", "note_edit"), toolCall("family", "note_open")]),
		toolResult("open", "note_open", { note: { id: 7, title: "Groceries" } }),
		toolResult("edit", "note_edit", { note: { id: 7, title: "Groceries" } }),
		toolResult("family", "note_open", { note: { id: 2, title: "Family" } }),
		calls([planCall("plan-2", ["completed", "in_progress", "pending"]), planCall("plan-3", ["oops"])]),
		toolResult("plan-2", "update_plan"),
		toolResult("plan-3", "update_plan", undefined, true),
	];
	const data = panelOf(entries as never);
	assert.deepEqual(
		data.plan?.map((step) => step.status),
		["completed", "in_progress", "pending"],
		"the latest plan whose call did not fail",
	);
	assert.deepEqual(
		data.outputs.map((file) => file.name),
		["Alcazaba.jpg", "Gibralfaro.jpg", "budget.xlsx", "report.pdf"],
		"what the assistant handed over or showed, newest first, pictures shown together in their order, a failed call left out",
	);
	assert.deepEqual(
		data.uploads.map((file) => file.name),
		["memo.md", "plan.jpg"],
	);
	assert.deepEqual(data.notes, [
		{ id: 2, title: "Family", edited: false },
		{ id: 7, title: "Groceries", edited: true },
	]);
	assert.deepEqual(data.sources, [
		{ url: "https://news.example.org/b", title: "Fetched" },
		{ url: "https://www.example.com/a", title: "First page" },
	]);
	const read = [
		calls([toolCall("read", "mcp__exa__web_fetch_exa")]),
		search("read", "# First page, whole\nURL: https://www.example.com/a/#top"),
	];
	assert.deepEqual(
		panelOf([...entries, ...read] as never).sources,
		[
			{ url: "https://www.example.com/a/#top", title: "First page, whole" },
			{ url: "https://news.example.org/b", title: "Fetched" },
		],
		"a page a search found, then read whole, is one page, however each writes its address",
	);

	const out = await html(
		PanelBody({ conversation: 6 as ChatSummary["id"], data, notes: initialNotes(), busy: true, language: "en" }),
	);
	assert.match(
		out,
		/<h3 id="panel-plan" class="panel-heading">Progress<span class="panel-heading-meta">1\/3<\/span><\/h3>/,
	);
	assert.match(
		out,
		/<li data-status="in_progress"><span class="panel-step-icon"><span class="spinner">/,
		"the step under way spins while the run goes on",
	);
	assert.match(
		out,
		/<span>Step 1<\/span><span class="sr-only"> \(Done\)<\/span>/,
		"a screen reader hears each step's state",
	);
	// A PDF and a text file open in the panel's viewer, an image in the image viewer, anything else downloads.
	assert.match(
		out,
		/<a class="panel-item" href="\/c\/6\/files\/c{64}\/report.pdf" download="report.pdf" data-view-file="report.pdf" data-pdf=""/,
	);
	assert.match(
		out,
		/href="\/c\/6\/files\/b{64}\/memo.md" download="memo.md" data-view-file="memo.md" data-preview="\/c\/6\/previews\/b{64}\/memo.md"/,
	);
	assert.match(
		out,
		/href="\/c\/6\/files\/a{64}\/plan.jpg" data-view-image="plan.jpg"[^>]*><span class="panel-item-icon"><img class="panel-thumb"/,
	);
	assert.match(
		out,
		/href="\/c\/6\/files\/e{64}\/budget.xlsx" download="budget.xlsx" data-view-file="budget.xlsx" aria-label="Download budget.xlsx"/,
	);
	assert.match(out, /<span class="panel-item-meta">PDF · 52 kB<\/span>/);
	assert.ok(out.indexOf("Outputs") < out.indexOf("Attachments"));
	// A note is a plain link to it, which app/panel.js opens in the panel's note pane, by its own name for Family.
	assert.match(
		out,
		/<a class="panel-item" href="\/notes\/2"><span class="panel-item-icon">.*?<\/span><span class="panel-item-name">Family</,
	);
	assert.match(out, /Groceries<\/span><span class="panel-item-meta">Edited<\/span>/);
	assert.match(
		out,
		/<a class="panel-item" href="https:\/\/news.example.org\/b" target="_blank" rel="noopener noreferrer">.*?Fetched<\/span><span class="panel-item-meta">news.example.org<\/span>/,
	);
	assert.ok(!out.includes("javascript:"), "only web addresses are links");

	assert.equal(
		String((await PanelCount({ plan: data.plan, language: "fr" })?.toString()) ?? ""),
		'<span class="panel-count" aria-hidden="true">1/3</span><span class="sr-only">Étapes terminées : 1 sur 3</span>',
	);
	const done = data.plan?.map((step) => ({ ...step, status: "completed" as const }));
	assert.equal(PanelCount({ plan: done, language: "en" }), null, "a finished plan leaves the button bare");
});

test("past eight web pages, the panel folds the rest under how many more there are", async () => {
	const { PanelBody, panelOf } = await import("../src/ui/panel.tsx");
	const text = Array.from({ length: 11 }, (_, index) => `Title: Page ${index}\nURL: https://example.com/${index}`).join(
		"\n\n",
	);
	const entries = [
		calls([toolCall("find", "mcp__exa__web_search_exa")]),
		{
			id: nextId++,
			kind: "pi.tool-result",
			model: [
				{
					role: "toolResult",
					toolCallId: "find",
					toolName: "mcp__exa__web_search_exa",
					content: [{ type: "text", text }],
					isError: false,
					timestamp: 0,
				},
			],
		},
	];
	const out = await html(
		PanelBody({ conversation: 2 as ChatSummary["id"], data: panelOf(entries as never), busy: false, language: "fr" }),
	);
	assert.match(out, /<details id="panel-more-sources" class="panel-more"><summary>3 de plus<\/summary>/);
	assert.equal(out.split('class="panel-item"').length - 1, 11);
});

test("the composer picks files through its own button and template, shows their upload and the send under way, and a refused upload says why", async () => {
	const { Composer } = await import("../src/ui/composer.tsx");
	const { RefusedChip, UploadChip } = await import("../src/ui/files.tsx");
	const composer = await html(Composer({ post: "/new/messages", language: "fr" }));
	assert.match(composer, /<input id="composer-file-input" type="file" multiple="" hidden=""/);
	assert.ok(composer.includes('aria-label="Ajouter des fichiers et réglages"'), "the + opens a menu");
	assert.match(
		composer,
		/role="menuitem" data-attach="true">.*?Joindre des fichiers/s,
		"whose first item attaches files",
	);
	assert.ok(composer.includes('<template id="upload-chip">'));
	assert.ok(composer.includes('aria-label="Retirer {name}"'), "app/composer.js fills in the name of a file it uploads");
	assert.ok(!composer.includes("required"), "a message of files alone has no text");
	// The text, then the buttons' row: Attach at its start and Send at its end, so one is never tapped for the other.
	const attach = composer.indexOf("data-attach");
	const text = composer.indexOf("<textarea");
	const send = composer.indexOf("data-send");
	assert.ok(text !== -1 && text < attach && attach < send, "the text, then attach, then send");
	assert.match(
		composer,
		/<textarea[^>]*><\/textarea><div class="composer-controls"><div class="composer-lead">.*?data-attach/s,
	);

	// While a file uploads, its chip spins and app/composer.js fills in how much has gone up; Send spins while the message posts.
	assert.match(
		composer,
		/<li class="file-chip" data-uploading="true"><svg.*?<\/svg><span class="upload-spinner"><svg/s,
	);
	assert.ok(composer.includes('data-progress-label="Envoi… {percent}"'));
	assert.match(
		composer,
		/data-send="true" disabled=""><svg.*?<\/svg><span class="send-spinner"><svg.*?<\/svg><\/span><\/button>/s,
		"an arrow, then a spinner",
	);
	const english = await html(Composer({ post: "/new/messages", language: "en" }));
	assert.ok(english.includes('data-progress-label="Uploading… {percent}"'));

	const chip = await html(UploadChip({ file: { ...photo, name: 'a "b".png' }, language: "en" }));
	assert.ok(chip.includes(`name="file" value="${photo.sha}/a &quot;b&quot;.png"`));
	const refused = await html(RefusedChip({ name: "film.mov", reason: "too_large", language: "fr" }));
	assert.match(refused, /Plus de 25\sMo/);
	assert.ok(!refused.includes('name="file"'), "a refused file is not sent");
});

test("the composer has a mic with animated sound bars left of Send only with dictation, with a bin and a check of its own, in a new chat's composer and a conversation's, none of which sends the form", async () => {
	const frame = { language: "fr", theme: "system", labels: {}, timeZone: "UTC", assetVersion: "test-build" } as const;
	const draft = (dictation?: boolean) => html(ConversationPage({ ...frame, conversations: [], dictation }));
	const conversation = (dictation?: boolean) =>
		html(
			ConversationPage({
				...frame,
				conversations: [{ id: 1, title: "Salut", ...MINE }] as ChatSummary[],
				open: { id: 1 as ChatSummary["id"], view: view([user("salut"), assistant("Bonjour !")]) },
				dictation,
			}),
		);
	for (const page of [await draft(true), await conversation(true)]) {
		const actions = /<div class="composer-actions">(.*?)<\/div>/s.exec(page)?.[1] ?? "";
		const mic = /<button class="btn composer-dictate"[^>]*>.*?<\/button>/s.exec(actions)?.[0] ?? "";
		const cancel = /<button class="btn composer-dictate-cancel"[^>]*>/.exec(actions)?.[0] ?? "";
		const done = /<button class="btn composer-dictate-done"[^>]*>/.exec(actions)?.[0] ?? "";
		assert.match(mic, /type="button"/, "a mic in the composer's row");
		assert.match(mic, /aria-label="Dicter"/);
		assert.match(mic, /data-stop-label="Terminer et transcrire"/);
		assert.match(mic, /data-listening-label="J’écoute…"/, "what the empty text says while it records");
		assert.match(
			mic,
			/<span class="dictate-wave" aria-hidden="true">(?:<span><\/span>){4}<\/span>/,
			"four sound bars in the wave, and no elapsed-time readout",
		);
		assert.doesNotMatch(mic, /dictate-dot|dictate-time/);
		assert.match(cancel, /type="button" aria-label="Supprimer l’enregistrement"/);
		assert.match(done, /type="button" aria-label="Terminer et transcrire"/, "the check never sends the form");
		assert.ok(
			actions.indexOf("composer-dictate-cancel") < actions.indexOf('composer-dictate"') &&
				actions.indexOf('composer-dictate"') < actions.indexOf("composer-dictate-done") &&
				actions.indexOf("composer-dictate-done") < actions.indexOf("data-send"),
			"the bin, the mic, the check, then Send, which the check stands in for while it records",
		);
		// What app/dictation.js says, in the page's language, on a line that is not a live region of its own.
		assert.match(page, /<p class="dictate-status[^"]*" hidden="" data-denied="Le micro est bloqué\.[^"]*"/);
		assert.doesNotMatch(/<p class="dictate-status[^>]*>/.exec(page)?.[0] ?? "", /role=/);
	}
	for (const page of [await draft(false), await draft(), await conversation()]) {
		assert.ok(page.includes('class="composer-actions"'));
		assert.doesNotMatch(page, /composer-dictate|dictate-status/, "no mic without TRANSCRIPTION");
	}
});

test("the composer's model picker names the entry right of the +, ticks it among every entry, and says when one left MODELS", async () => {
	const { Composer } = await import("../src/ui/composer.tsx");
	const options = [
		{ name: "Quick", model: "faux-1", thinking: "off" as const, default: true as const },
		{ name: "Deep <b>", model: "faux-2", thinking: "high" as const },
	];
	const draft = await html(
		Composer({ post: "/new/messages", language: "en", model: { picker: { options, current: "Quick" } } }),
	);
	assert.match(
		draft,
		/<div class="composer-lead">.*?<div class="dropdown-menu composer-menu">.*?<\/div><\/div><\/div><div class="dropdown-menu composer-model"[^>]*><button[^>]*id="composer-model-trigger"[^>]*aria-label="Model: Quick"[^>]*><span class="truncate" data-model-name="true">Quick<\/span>/s,
		"right after the +, a button that names the entry",
	);
	assert.match(draft, /<input type="hidden" name="model" value="Quick" disabled=""\/>/, "sent once picked");
	assert.match(draft, /data-label="Model: \{entry\}"/, "app/composer-menus.js names the entry picked");
	assert.match(draft, /role="menu" id="composer-model-menu" aria-label="Choose the model">/);
	const items = [
		...draft.matchAll(/role="menuitemradio" aria-checked="(\w+)" data-model-option="([^"]*)">(.*?)<\/button>/gs),
	];
	assert.deepEqual(
		items.map(([, checked, name]) => [name, checked]),
		[
			["Quick", "true"],
			["Deep &lt;b&gt;", "false"],
		],
		"every entry in order, the current one ticked",
	);
	assert.match(
		items[1]?.[3] ?? "",
		/<span class="truncate">Deep &lt;b&gt;<\/span><span class="truncate text-xs text-muted-foreground">faux-2<\/span>/,
	);
	assert.doesNotMatch(draft, /<b>/, "an entry's name is text, never markup");
	assert.doesNotMatch(draft, /composer-model-missing/);

	const open = await html(
		Composer({
			post: "/c/4/messages",
			language: "fr",
			model: { picker: { options, current: "Quick", missing: "Old <i>one</i>" }, post: "/c/4/model" },
		}),
	);
	assert.doesNotMatch(open, /name="model"/, "a conversation's pick posts at once instead");
	assert.match(
		open,
		/<div class="dropdown-menu composer-model" data-post="\/c\/4\/model" data-label="Modèle : \{entry\}">/,
	);
	assert.match(open, /aria-label="Modèle : Quick"/);
	assert.match(
		open,
		/<p id="composer-model-missing" class="composer-model-missing">Old &lt;i&gt;one&lt;\/i&gt; n’est plus proposé<\/p><div role="menu" id="composer-model-menu" aria-label="Choisir le modèle" aria-describedby="composer-model-missing">/,
		"the entry picked is no longer offered: the menu says so, and the default stands in for it",
	);
	assert.match(open, /aria-checked="true" data-model-option="Quick"/);

	const lone = await html(
		Composer({
			post: "/new/messages",
			language: "en",
			model: { picker: { options: options.slice(0, 1), current: "Quick" } },
		}),
	);
	assert.doesNotMatch(lone, /composer-model|name="model"/, "one entry, nothing to pick");
});

test("a CSV is read with its own delimiter, quotes understood, and a TSV with tabs", async () => {
	const { parseDelimited } = await import("../src/ui/preview.tsx");
	// A French spreadsheet writes semicolons; a quoted field may hold the delimiter, a line break and doubled quotes.
	assert.deepEqual(
		parseDelimited('﻿poste;montant;note\nCourses;420;"pain; lait"\r\nÉnergie;135;"dit ""cher""\nencore"\n'),
		[
			["poste", "montant", "note"],
			["Courses", "420", "pain; lait"],
			["Énergie", "135", 'dit "cher"\nencore'],
		],
	);
	assert.deepEqual(parseDelimited("a,b\n1,2"), [
		["a", "b"],
		["1", "2"],
	]);
	assert.deepEqual(parseDelimited("a\tb,c\n1\t2,3", true), [
		["a", "b,c"],
		["1", "2,3"],
	]);
});

test("a text file's preview renders Markdown safely, a CSV as a table, JSON indented, and says when it is cut", async () => {
	const { FilePreview, PREVIEW_ROWS } = await import("../src/ui/preview.tsx");
	const preview = (type: string, text: string, cut = false) => html(FilePreview({ type, text, cut, language: "fr" }));

	const recipe = await preview("text/markdown", "# Crêpes\n\n- farine\n- **œufs**\n\n<script>alert(1)</script>");
	assert.match(recipe, /<h1>Crêpes<\/h1>/);
	assert.match(recipe, /<li><strong>œufs<\/strong><\/li>/);
	assert.ok(!recipe.includes("<script>"), "model output never renders as HTML");

	const budget = await preview("text/csv", "poste;montant\nCourses;420\nÉnergie;135\n");
	assert.match(budget, /<table class="table"><thead><tr><th>poste<\/th><th>montant<\/th><\/tr><\/thead>/);
	assert.match(budget, /<tr><td>Énergie<\/td><td>135<\/td><\/tr>/);
	// A "CSV" that is not a table reads as text.
	const notes = await preview("text/csv", "juste une ligne\net une autre\n");
	assert.match(notes, /<pre class="file-preview-text">juste une ligne\net une autre\n<\/pre>/);

	assert.match(
		await preview("application/json", '{"a":[1,2]}'),
		/<pre class="file-preview-text">\{\n {2}&quot;a&quot;: \[\n {4}1,/,
	);
	assert.match(
		await preview("text/plain", "a < b\nligne 2"),
		/<pre class="file-preview-text">a &lt; b\nligne 2<\/pre>/,
	);
	assert.ok(!(await preview("text/plain", "court")).includes("file-preview-cut"));

	// Cut by size, the last line may stop mid-row and is dropped; past PREVIEW_ROWS, the table stops too.
	const cut = await preview("text/csv", "a,b\n1,2\n3,4\n5,", true);
	assert.ok(!cut.includes("<td>5</td>"));
	assert.match(cut, /<p class="file-preview-cut">Seul le début du fichier est affiché\.<\/p>/);
	const long = await preview(
		"text/csv",
		`n,carré\n${Array.from({ length: PREVIEW_ROWS + 50 }, (_, i) => `${i},${i * i}`).join("\n")}`,
	);
	assert.equal(long.split("<tr>").length - 2, PREVIEW_ROWS, "the header, then PREVIEW_ROWS rows");
	assert.ok(long.includes("file-preview-cut"));
});

test("a JSON file's preview keeps each number as the file writes it", async () => {
	const { FilePreview } = await import("../src/ui/preview.tsx");
	const text = '{"id":12345678901234567890,"price":1.0,"far":1e400,"none":-0,"list":[1,2.50],"text":"1.0","on":true}';
	const out = await html(FilePreview({ type: "application/json", text, cut: false, language: "en" }));
	const shown = out.replace(/<[^>]+>/g, "").replaceAll("&quot;", '"');
	assert.equal(shown.replace(/\n\s*/g, "").replaceAll('": ', '":'), text);
});

test("a text file or a PDF opens in the viewer, from a message or from the assistant's card, whose view button says so", async () => {
	const { ArtifactCard, MessageFiles } = await import("../src/ui/files.tsx");
	const notes = { sha: "e".repeat(64), name: "notes.md", size: 120, type: "text/markdown", origin: "upload" as const };
	const lease = {
		sha: "9".repeat(64),
		name: "bail.pdf",
		size: 80_000,
		type: "application/pdf",
		origin: "upload" as const,
	};
	const zip = {
		sha: "f".repeat(64),
		name: "photos.zip",
		size: 9000,
		type: "application/zip",
		origin: "upload" as const,
	};
	const files = await html(MessageFiles({ conversation: 4 as ChatSummary["id"], files: [notes, zip], language: "en" }));
	assert.match(
		files,
		/download="notes.md" data-view-file="notes.md" data-preview="\/c\/4\/previews\/e{64}\/notes.md" aria-label="View notes.md"/,
	);
	assert.match(files, /download="photos.zip" data-view-file="photos.zip" aria-label="Download photos.zip"/);
	const card = await html(ArtifactCard({ conversation: 4 as ChatSummary["id"], file: notes, language: "en" }));
	assert.match(
		card,
		/<a class="artifact-name" [^>]*data-preview="\/c\/4\/previews\/e{64}\/notes.md"[^>]*>notes.md<\/a>/,
	);
	// The view button comes before the download, which stays the browser's.
	assert.match(
		card,
		/data-preview="\/c\/4\/previews\/e{64}\/notes.md" aria-label="View notes.md">.*?<span>View<\/span><\/a><a [^>]*aria-label="Download notes.md">.*?<span>Download<\/span>/s,
	);
	const archive = await html(ArtifactCard({ conversation: 4 as ChatSummary["id"], file: zip, language: "fr" }));
	assert.ok(archive.includes("<span>Télécharger</span>"));
	assert.ok(!archive.includes("<span>Voir</span>"), "a file the page cannot show only downloads");

	// A PDF has no preview route: app/pdf.js draws its pages from the file itself.
	const pdf = await html(MessageFiles({ conversation: 4 as ChatSummary["id"], files: [lease], language: "en" }));
	assert.match(pdf, /download="bail.pdf" data-view-file="bail.pdf" data-pdf="" aria-label="View bail.pdf"/);
	assert.ok(!pdf.includes("data-preview"));
	const pdfCard = await html(ArtifactCard({ conversation: 4 as ChatSummary["id"], file: lease, language: "fr" }));
	assert.match(pdfCard, /<a class="artifact-name" [^>]*data-pdf=""[^>]*>bail.pdf<\/a>/);
	assert.match(
		pdfCard,
		/data-pdf="" aria-label="Voir bail.pdf">.*?<span>Voir<\/span><\/a><a [^>]*aria-label="Télécharger bail.pdf">/s,
	);
});

test("an installed app has the app's name on the home screen and a service worker for the offline page", async () => {
	const out = await html(
		ConversationPage({
			conversations: [{ id: 1, title: "Groceries", ...MINE }] as ChatSummary[],
			open: { id: 1 as ChatSummary["id"], view: view([user("hi")]) },
			language: "en",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	// The conversation's title is the tab's, never the home screen's.
	assert.ok(out.includes("<title>Groceries · Mamilou</title>"));
	assert.match(out, /name="apple-mobile-web-app-title" content="Mamilou"/);
	assert.match(out, /name="mobile-web-app-capable" content="yes"/);
	assert.match(out, /<body[^>]*data-service-worker="\/sw\.js\?v=test-build"/);
});

test("the composer says when the device is offline, in the interface language", async () => {
	for (const [language, notice] of [
		["en", "You&#39;re offline. Your message stays here until the connection is back."],
		["fr", "Tu es hors ligne. Ton message reste ici jusqu’au retour de la connexion."],
	] as const) {
		const out = await html(
			ConversationPage({
				conversations: [],
				language,
				theme: "system",
				labels: {},
				timeZone: "UTC",
				assetVersion: "test-build",
			}),
		);
		assert.ok(
			out.includes(`<p class="offline-notice mt-2 px-4 text-sm text-muted-foreground" role="status">${notice}</p>`),
		);
	}
});

test("the offline page follows the preferences and loads only versioned files of the app, which the worker caches", async () => {
	const { OfflinePage } = await import("../src/ui/offline.tsx");
	const out = await html(OfflinePage({ language: "fr", theme: "dark", assetVersion: "test-build" }));
	assert.match(out, /^<html lang="fr" data-theme="dark" class="dark">/);
	assert.ok(out.includes("Impossible de joindre Mamilou"));
	assert.ok(out.includes(">Réessayer</button>"));
	const files = [...out.matchAll(/(?:href|src)="([^"]+)"/g)].map((match) => match[1]);
	assert.deepEqual(files, [
		"/icon.svg?v=test-build",
		"/app.css?v=test-build",
		"/theme.js?v=test-build",
		"/offline.js?v=test-build",
		"/icon.svg?v=test-build",
	]);
});

test("a branch's row starts with its mark, and deleting a thread names the branches made from it, which stay", async () => {
	const conversations = [
		{ id: 1, title: "Trip", ...MINE, notes: [], branches: 2 },
		{ id: 2, title: "Trip by bike", ...MINE, notes: [], branch: { from: { id: 1, title: "Trip" } } },
		{ id: 3, title: "Dinner", ...MINE, notes: [], branches: 1 },
	] as unknown as ChatSummary[];
	const out = await html(Sidebar({ conversations, language: "fr", timeZone: "UTC", assetVersion: "test-build" }));
	assert.match(
		out,
		/<span class="thread-branch" role="img" aria-label="Branche"><svg[^>]*>.*?<\/svg><\/span><span>Trip by bike<\/span>/,
	);
	assert.equal(out.match(/class="thread-branch"/g)?.length, 1, "only the branch has the mark");
	assert.match(
		out,
		/data-delete="\/c\/1\/delete" data-title="Trip" data-keeps="Les 2 branches créées à partir d’elle restent entières\."/,
	);
	assert.match(
		out,
		/data-delete="\/c\/3\/delete" data-title="Dinner" data-keeps="La branche créée à partir d’elle reste entière\."/,
	);
	assert.ok(!/data-delete="\/c\/2\/delete"[^>]*data-keeps/.test(out), "a branch with none says nothing");
});

test("the sidebar links the Notes page, and deleting a thread names the notes it changed, which stay", async () => {
	const conversations = [
		{ id: 1, title: "Groceries", ...MINE, notes: [] },
		{ id: 2, title: "About me", ...MINE, notes: ["Family", "Films"] },
	] as unknown as ChatSummary[];
	const out = await html(
		Sidebar({ conversations, pageOpen: "notes", language: "en", timeZone: "UTC", assetVersion: "test-build" }),
	);
	// The Notes page is a row under the search, marked while it is open: no tab, and no note listed. Without a sandbox
	// there are no documents, and no row for them.
	assert.match(out, /<a href="\/notes" aria-current="page"><svg[^>]*>.*?<\/svg><span>Notes<\/span><\/a>/);
	assert.ok(!out.includes('href="/library"'));
	assert.match(
		out,
		/<button id="person" class="person" [^>]*data-dialog-open="settings-dialog"[^>]*aria-label="Settings"/,
	);
	const documents = await html(
		Sidebar({
			conversations,
			documents: true,
			pageOpen: "documents",
			language: "fr",
			timeZone: "UTC",
			assetVersion: "x",
		}),
	);
	assert.match(documents, /href="\/library" aria-current="page"><svg[^>]*>.*?<\/svg><span>Documents<\/span><\/a>/);
	assert.ok(!out.includes("data-sidebar-tab"));
	assert.ok(!out.includes('href="/notes/'));
	// One New, the conversations': Mamilou starts the notes. One way into the search, which finds the notes too.
	assert.ok(!out.includes("new-note-dialog"));
	assert.equal(out.match(/<\/svg>New<kbd class="kbd ms-auto" data-shortcut="true">⌘N<\/kbd>/g)?.length, 1);
	assert.equal(out.match(/data-search-open/g)?.length, 1);
	assert.match(
		out,
		/data-delete="\/c\/2\/delete" data-title="About me" data-keeps="The notes it changed stay as they are: Family, Films\."/,
	);
	assert.ok(!/data-delete="\/c\/1\/delete"[^>]*data-keeps/.test(out), "a thread that changed no note says nothing");
	const dialogs = await html(ThreadDialogs({ projects: [], language: "fr" }));
	assert.match(dialogs, /<p class="mt-2 text-sm text-muted-foreground" data-delete-keeps="true" hidden=""><\/p>/);
	assert.equal(
		t("fr", "deleteThreadKeepsNotes", { names: "Famille" }),
		"Les notes qu’elle a modifiées restent telles quelles : Famille.",
	);
});

test("a checklist line in an answer is a box, ticked or not, which cannot be ticked there", async () => {
	const out = await html(
		Entries({
			view: view([user("list"), assistant("- [ ] Dune\n- [x] Lion\n- plain [ ] line\n\n[ ] not in a list")]),
			language: "en",
		}),
	);
	assert.ok(out.includes('<li class="task"><label><input class="input" type="checkbox" disabled><span>Dune</span>'));
	assert.ok(
		out.includes('<li class="task"><label><input class="input" type="checkbox" checked disabled><span>Lion</span>'),
	);
	assert.ok(out.includes("<li>plain [ ] line</li>"));
	assert.ok(out.includes("<p>[ ] not in a list</p>"));
	assert.doesNotMatch(out, /hx-post/);
});

test("the note tools have their own names in the transcript", () => {
	assert.equal(t("en", "toolNoteOpen"), "Opening a note");
	assert.equal(t("fr", "toolNoteEdit"), "Mise à jour des notes");
});

test("a link to the app's own pages opens in place, any other link in a new tab", async () => {
	const out = await html(
		Entries({
			view: view([
				user("save it"),
				assistant(
					"Saved in [Films to watch](/notes/7), see [the chat](/c/3) and [the Apps page](/apps), not [this](/notes/7/delete) or [that](https://example.com/notes/7).",
				),
			]),
			language: "en",
		}),
	);
	assert.ok(out.includes('<a href="/notes/7">Films to watch</a>'));
	assert.ok(out.includes('<a href="/c/3">the chat</a>'));
	assert.ok(out.includes('<a href="/apps">the Apps page</a>'));
	assert.ok(out.includes('<a href="/notes/7/delete" target="_blank" rel="noopener noreferrer">this</a>'));
	assert.ok(out.includes('<a href="https://example.com/notes/7" target="_blank" rel="noopener noreferrer">that</a>'));
});

test("the Notes page pins Family in a card, with what it holds, and the date only once it changed", async () => {
	const { initialNotes } = await import("../src/agent/note-model.ts");
	const { NotesIndex } = await import("../src/ui/notes.tsx");
	const notes = initialNotes();
	const family = notes.notes[0];
	assert.ok(family !== undefined);
	const topic = (id: number, title: string, body: string, extra = {}) => ({
		...family,
		id,
		special: undefined,
		title,
		summary: `About ${title}.`,
		body,
		changed: { by: "chat" as const, at: Date.UTC(2026, 9, 30) },
		...extra,
	});
	const films = topic(3, "Films", "- [ ] Dune");
	const done = topic(4, "Done", "- [x] Paint the door");
	const ideas = topic(5, "Ideas", "Plain words, and a [link](https://example.org).");
	const lisbon = topic(6, "Lisbon", "", { project: true as const });
	const page = async (language: "en" | "fr") =>
		html(NotesIndex({ data: { ...notes, notes: [films, family, done, ideas, lisbon] }, language, timeZone: "UTC" }));

	const out = await page("en");
	assert.match(
		out,
		/^<div class="notes"><div class="notes-section"><div class="notes-family" data-note-row="2" data-search="Family"><a href="\/notes\/2"><span class="notes-family-mark"><svg/,
	);
	assert.ok(
		out.includes(
			`<span class="notes-family-title">Family</span><span class="notes-row-summary">${t("en", "noteFamilyHint")}</span></span>`,
		),
		"Family has never changed yet: no date",
	);
	assert.match(out, /<span>Films<\/span>.*?<span class="notes-row-meta">1 to do · Changed 30 Oct 2026<\/span>/s);
	// Each other note's icon says its kind: a list once it has a box, ticked or not, a project's folder, or a note.
	const iconOf = (id: number) =>
		new RegExp(`data-note-row="${id}"[^>]*><a href="/notes/${id}"><span class="notes-row-icon">(<svg.*?</svg>)`).exec(
			out,
		)?.[1];
	const { ListChecksIcon, FolderIcon, NotebookIcon } = await import("../src/ui/icons.tsx");
	assert.equal(iconOf(3), await html(ListChecksIcon()));
	assert.equal(iconOf(4), await html(ListChecksIcon()));
	assert.equal(iconOf(5), await html(NotebookIcon()));
	assert.equal(iconOf(6), await html(FolderIcon()));
	assert.ok(!out.includes("No other notes yet"));
	assert.ok(!out.includes("<h2"), "the page's header names it already");

	const alone = await html(NotesIndex({ data: notes, language: "fr", timeZone: "UTC" }));
	assert.match(alone, /data-search="Famille"><a href="\/notes\/2">.*?<span class="notes-family-title">Famille<\/span>/);
	assert.ok(alone.includes("Pas encore d’autre note."));
	assert.doesNotMatch(alone, /notes-list/, "no empty list beside the sentence that says so");
	assert.match(await page("fr"), /<span>Films<\/span>/);
});

test("a note's pane names it in its header, says whose it is, and keeps its actions in a menu", async () => {
	const { initialNotes } = await import("../src/agent/note-model.ts");
	const { NoteView } = await import("../src/ui/notes.tsx");
	const notes = initialNotes();
	const family = notes.notes[0];
	assert.ok(family !== undefined);
	const films: Note = {
		...family,
		id: 3,
		special: undefined,
		owner: "me@example.org",
		title: "Films",
		summary: "To watch.",
	};
	const view = (note: Note, language: "en" | "fr" = "en") =>
		html(
			NoteView({
				note,
				data: { ...notes, notes: [family, note] },
				versions: [],
				titles: new Map(),
				language,
				timeZone: "UTC",
			}),
		);

	const own = await view(films);
	assert.match(
		own,
		/<header class="note-head"><h3 class="note-title">Films<button class="btn inline-edit"[^>]*><svg.*?<\/svg><\/button><\/h3><div class="dropdown-menu"><button type="button" class="btn" data-variant="ghost" data-size="icon-sm" id="note-3-menu-trigger"[^>]*aria-label="Note actions"/,
	);
	assert.match(own, /<\/header><span class="note-whose-chip">Yours<\/span>/);
	for (const action of ["archive", "share", "trash"]) {
		assert.match(own, new RegExp(`role="menuitem"[^>]*hx-post="/notes/3/${action}"`), action);
	}
	assert.doesNotMatch(own, /class="note-actions"/, "no row of buttons beside the menu");

	const familys = await view({ ...films, owner: undefined }, "fr");
	assert.match(familys, /<span class="note-whose-chip" data-family="true"><svg.*?<\/svg>À la famille<\/span>/);
	assert.doesNotMatch(familys, /\/share"/, "the family's is given already");

	const trashed = await view({ ...films, state: "trashed" as const, trashed: 0 });
	assert.doesNotMatch(trashed, /dropdown-menu/);
	assert.match(
		trashed,
		/<div class="note-actions"><div class="notes-row-actions"><button[^>]*hx-post="\/notes\/3\/restore"/,
	);

	const project = await view({ ...films, project: true as const });
	assert.doesNotMatch(project, /dropdown-menu/, "a project's note is changed from its page");

	const familyNote = await html(
		NoteView({ note: family, data: notes, versions: [], titles: new Map(), language: "en", timeZone: "UTC" }),
	);
	assert.match(
		familyNote,
		/<header class="note-head"><h3 class="note-title">Family<\/h3><\/header><span class="note-whose-chip" data-family="true">/,
	);
});

test("an empty list says so beside its kind's icon, with a conversation to start where one would fill it", async () => {
	const { initialNotes } = await import("../src/agent/note-model.ts");
	const { NotesIndex } = await import("../src/ui/notes.tsx");
	const { AppsView } = await import("../src/ui/apps.tsx");
	const { ProjectView } = await import("../src/ui/projects.tsx");
	const { LibrarySection } = await import("../src/ui/library.tsx");
	const start =
		/<a class="btn" data-variant="outline" data-size="sm" href="\/"><svg[^>]*>.*?<\/svg>Start a conversation<\/a>/;

	const notes = await html(NotesIndex({ data: initialNotes(), language: "en", timeZone: "UTC" }));
	assert.match(notes, /<div class="empty-state"><span class="empty-state-icon"><svg/);
	assert.match(notes, /<p class="empty-state-text">No other notes yet\./);
	assert.match(notes, start);
	assert.doesNotMatch(notes, /New note/);

	const apps = await html(
		AppsView({
			page: {
				view: { own: [], family: [], hidden: [] },
				read: true,
				deletable: new Set(),
				makers: {},
				roles: {},
				builds: true,
			},
			language: "fr",
		}),
	);
	assert.match(apps, /<p class="empty-state-text">Pas encore d’app/);
	assert.match(apps, /href="\/"><svg[^>]*>.*?<\/svg>Commencer une conversation<\/a>/);

	const family = initialNotes().notes[0];
	assert.ok(family !== undefined);
	const project = {
		...family,
		id: 7,
		special: undefined,
		project: true as const,
		title: "Lisbon",
		summary: "The trip.",
	};
	// A project's empty list starts nothing: New conversation, beside its name, does.
	const chats = await html(
		ProjectView({ note: project, conversations: [], titles: new Map(), language: "en", timeZone: "UTC" }),
	);
	assert.match(chats, /<p class="empty-state-text">No conversation yet\.<\/p><\/div>/);
	assert.equal(chats.match(/href="\/projects\/7\/new"/g)?.length, 1);
	const archived = await html(
		ProjectView({
			note: { ...project, state: "archived" as const },
			conversations: [],
			titles: new Map(),
			language: "en",
			timeZone: "UTC",
		}),
	);
	assert.match(archived, /<p class="empty-state-text">No conversation yet\.<\/p><\/div>/);
	assert.doesNotMatch(archived, /\/new"/, "an archived project starts none");

	const library = await html(
		LibrarySection({ note: 2, data: { next: 1, files: [] }, language: "en", timeZone: "UTC" }),
	);
	assert.match(library, /<p class="empty-state-text">No documents yet\.<\/p><\/div>/, "its heading has the Add button");
});

test("a project's page shows the top of its note, cut after whole blocks or a list's whole items, with its boxes ticked on their own lines", async () => {
	const { initialNotes } = await import("../src/agent/note-model.ts");
	const { ProjectView } = await import("../src/ui/projects.tsx");
	const family = initialNotes().notes[0];
	assert.ok(family !== undefined);
	const items = Array.from({ length: 150 }, (_, index) => `- [${index === 4 ? "x" : " "}] Item ${index + 1}`);
	const body = [
		"# Lisbon",
		"",
		"## Where things stand",
		"",
		"Flights booked for 3 to 10 April.",
		"",
		"## To do",
		"",
		...items,
		"",
		"## Budget",
		"",
		"About two thousand euros.",
	].join("\n");
	const note = { ...family, id: 7, special: undefined, project: true as const, title: "Lisbon", summary: "", body };
	const view = (changes: Partial<typeof note>) =>
		html(
			ProjectView({
				note: { ...note, ...changes },
				conversations: [],
				titles: new Map(),
				language: "en",
				timeZone: "UTC",
			}),
		);
	const out = await view({});
	// What markOpenNote marks, so the card folds while the note is open in the panel; its title and its foot open it.
	assert.match(
		out,
		/<section class="note-excerpt project-note" data-note-row="7" aria-labelledby="project-note-title"><header class="note-excerpt-header"><svg[^>]*>.*?<\/svg><a id="project-note-title" href="\/notes\/7">Project note<\/a>/,
	);
	assert.match(out, /<a class="project-note-read" href="\/notes\/7">Read and correct the note<\/a><\/section>/);
	// Without the heading that repeats the name; the long list stops after whole items, about ten lines in all, faded.
	const card =
		/<div class="project-note-body md" data-cut="true">(.*?)<\/div><a class="project-note-read"/s.exec(out)?.[1] ?? "";
	assert.doesNotMatch(card, /<h1>/);
	assert.match(card, /<h2>Where things stand<\/h2>/);
	assert.equal(card.match(/type="checkbox"/g)?.length, 7, "three lines above, then seven items");
	assert.doesNotMatch(card, /Item 8|Budget|two thousand/, "the cut comes after the seventh");
	// A box posts its own line of the note, counted from its top, ticked or not.
	assert.match(card, /&quot;line&quot;:8,&quot;text&quot;:&quot;- \[ \] Item 1&quot;/);
	assert.match(
		card,
		/type="checkbox" checked name="done"[^>]*&quot;line&quot;:12,&quot;text&quot;:&quot;- \[x\] Item 5&quot;/,
	);
	assert.match(card, /&quot;line&quot;:14,&quot;text&quot;:&quot;- \[ \] Item 7&quot;/);
	assert.match(card, /hx-post="\/notes\/7\/lines"/);
	// A list's item keeps the items under it.
	const nested = await view({
		body: ["- Flights", ...Array.from({ length: 12 }, (_, index) => `  - Leg ${index + 1}`), "- Hotels"].join("\n"),
	});
	assert.match(
		nested,
		/data-cut="true"><ul>\n<li>Flights\n<ul>\n(<li>Leg \d+<\/li>\n){12}<\/ul>\n<\/li>\n<\/ul>\n<\/div>/,
	);
	assert.doesNotMatch(nested, /Hotels/);

	// A heading the cut would end on goes, with nothing under it, and so does one left above it.
	const lines = Array.from({ length: 9 }, (_, index) => `Line ${index + 1}.\n`);
	const headed = await view({ body: [...lines, "## Later", "", "More."].join("\n") });
	assert.match(headed, /<p>Line 9\.<\/p>\n<\/div>/);
	assert.doesNotMatch(headed, /Later/);
	const steps = await view({
		body: [...lines.slice(0, 8), "## Steps", "", "### Week 1", "", "- Book the flights"].join("\n"),
	});
	assert.match(steps, /<p>Line 8\.<\/p>\n<\/div>/);
	assert.doesNotMatch(steps, /Steps|Week 1|flights/);

	// A short note shows whole, not faded; an empty one, or one that only repeats its name, says what it will hold.
	const short = await view({ body: "Flights booked." });
	assert.match(short, /<div class="project-note-body md"><p>Flights booked\.<\/p>/);
	for (const empty of ["", "# Lisbon\n"]) {
		const blank = await view({ body: empty });
		assert.match(blank, /<p class="note-excerpt-empty">[^<]*keeps here what she learns about the project/);
		assert.match(blank, /href="\/notes\/7">Project note<\/a>.*href="\/notes\/7">Read and correct the note/s);
	}
});

test("a project's note card says when the note last changed and where, as its versions do", async () => {
	const { initialNotes } = await import("../src/agent/note-model.ts");
	const { ProjectView } = await import("../src/ui/projects.tsx");
	const family = initialNotes().notes[0];
	assert.ok(family !== undefined);
	const note = {
		...family,
		id: 7,
		special: undefined,
		project: true as const,
		title: "Lisbon",
		summary: "",
		body: "Flights booked.",
	};
	const line = async (changed: Note["changed"], body = note.body) =>
		/<span class="project-note-changed">(.*?)<\/span><\/header>/.exec(
			await html(
				ProjectView({
					note: { ...note, changed, body },
					conversations: [],
					titles: new Map([[12, "Hotels"]]),
					names: (email) => (email === "marie@example.org" ? "Marie" : email),
					language: "en",
					timeZone: "UTC",
				}),
			),
		)?.[1];
	assert.equal(
		await line({ by: "page", at: NOW, person: "marie@example.org" }),
		"Updated by Marie · 23 Oct 2026, 15:00",
	);
	assert.equal(
		await line({ by: "chat", at: NOW, conversation: 12 }),
		'Updated in <a href="/c/12">Hotels</a> · 23 Oct 2026, 15:00',
		"a conversation the reader reads, linked",
	);
	assert.equal(
		await line({ by: "chat", at: NOW, conversation: 13 }),
		"Updated in a private conversation · 23 Oct 2026, 15:00",
		"another person's private one, never named",
	);
	assert.equal(
		await line({ by: "chat", at: NOW }),
		"Updated in a deleted conversation · 23 Oct 2026, 15:00",
		"a deleted one, which the notes forget",
	);
	assert.equal(await line({ by: "page", at: 0 }), undefined, "never changed, it says nothing");
	// A new project's note changed as it was made, but has nothing to say it of yet, nor one with only its name.
	for (const empty of ["", " \n\n ", "# Lisbon\n\n"]) {
		assert.equal(await line({ by: "page", at: NOW, person: "marie@example.org" }, empty), undefined);
	}
});

test("a project's conversations show five, those waiting for an answer first, then the latest, each saying what it did, then Show all", async () => {
	const { initialNotes } = await import("../src/agent/note-model.ts");
	const { ProjectView } = await import("../src/ui/projects.tsx");
	const family = initialNotes().notes[0];
	assert.ok(family !== undefined);
	const note = { ...family, id: 7, special: undefined, project: true as const, title: "Lisbon", summary: "" };
	const conversations = [
		chat(1, "Flights", { lastMessageAt: NOW - 6 * DAY }),
		chat(2, "Hotels", { lastMessageAt: NOW, waiting: true }),
		chat(3, "Car", { lastMessageAt: NOW - DAY }),
		chat(4, "Museums", { lastMessageAt: NOW - 2 * DAY, waiting: true, archived: true }),
		chat(5, "Restaurants", { lastMessageAt: NOW - 3 * DAY }),
		chat(6, "Packing", { lastMessageAt: NOW - 4 * DAY }),
		chat(7, "Budget", { lastMessageAt: NOW - 5 * DAY }),
	];
	const view = (shown: readonly ChatSummary[]) =>
		html(
			ProjectView({
				note: { ...note, conversations: [3, 1] },
				conversations: shown,
				titles: new Map(),
				language: "en",
				timeZone: "UTC",
			}),
		);
	const out = await view(conversations);
	assert.match(
		out,
		/<h2 id="project-chats-title" class="library-title">Conversations<span class="badge" data-variant="secondary">7<\/span><\/h2>/,
	);
	const rows = [...out.matchAll(/<li( data-extra="true")?><a href="\/c\/(\d+)">/g)].map((row) => [
		Number(row[2]),
		row[1] !== undefined,
	]);
	assert.deepEqual(rows, [
		[2, false],
		[3, false],
		[4, false],
		[5, false],
		[6, false],
		[7, true],
		[1, true],
	]);
	assert.match(
		out,
		/<li class="show-all"><details id="project-7-chats-all"><summary><span class="show-all-closed">Show all 7 conversations<\/span><span class="show-all-open">Show fewer<\/span><svg/,
	);
	// The sidebar's mark and its words for one that waits, unless archived; the day otherwise, and what it did.
	assert.match(
		out,
		/Hotels<\/span><span class="project-chat-meta project-chat-waiting"><span class="project-chat-dot" aria-hidden="true"><\/span>Waiting for your answer<\/span>/,
	);
	assert.match(out, /Museums<\/span><span class="project-chat-meta">21 Oct 2026<\/span>/);
	assert.match(out, /Car<\/span><span class="project-chat-meta">22 Oct 2026 · updated the note<\/span>/);
	assert.match(out, /Flights<\/span><span class="project-chat-meta">17 Oct 2026 · updated the note<\/span>/);
	assert.doesNotMatch(out, /class="note-section library"/, "no documents without a library");

	const five = await view(conversations.slice(0, 5));
	assert.doesNotMatch(five, /show-all|data-extra/);
	assert.match(five, /Conversations<span class="badge" data-variant="secondary">5<\/span>/);

	// One that waits comes first, however long ago it was written in, so Show all never hides it.
	const eight = Array.from({ length: 8 }, (_, index) =>
		chat(20 + index, `Trip ${index + 1}`, { lastMessageAt: NOW - index * DAY, waiting: index === 6 }),
	);
	const waits = [...(await view(eight)).matchAll(/<li( data-extra="true")?><a href="\/c\/(\d+)">/g)].map((row) => [
		Number(row[2]),
		row[1] !== undefined,
	]);
	assert.deepEqual(waits, [
		[26, false],
		[20, false],
		[21, false],
		[22, false],
		[23, false],
		[24, true],
		[25, true],
		[27, true],
	]);
});

test("the Apps page shows the viewer's own apps, each shared or theirs alone, then the family's with who made each", async () => {
	const { AppsView } = await import("../src/ui/apps.tsx");
	const shopping = {
		app: "family/shopping",
		owner: "family",
		description: "The shopping list: what to buy, ticked once bought.",
		roles: ["owner"],
		page: "https://apps.example/family/shopping",
		own: true as const,
	};
	const recipes = { app: "family/recipes", owner: "family", description: "", roles: ["owner"], own: true as const };
	const chores = { app: "zoe-4k2/chores", owner: "zoe-4k2", description: "Who does what.", roles: [] };
	const diary = { app: "me-7p1/diary", owner: "me-7p1", description: "My days.", roles: [], own: true as const };
	const budget = {
		app: "me-7p1/budget",
		owner: "me-7p1",
		description: "",
		roles: ["owner", "member"],
		own: true as const,
	};
	const garden = {
		app: "me-7p1/garden",
		owner: "me-7p1",
		description: "",
		roles: [],
		own: true as const,
		shared: true as const,
	};
	const films = { app: "marie/films", owner: "marie", description: "Films to see.", roles: ["reader"] };
	const out = await html(
		AppsView({
			page: {
				view: {
					own: [diary, budget, garden],
					family: [shopping, recipes, chores, films],
					hidden: ["family/recipes"],
				},
				read: true,
				deletable: new Set(["family/shopping", "family/recipes", diary.app, budget.app, garden.app]),
				makers: { "zoe-4k2": "Zoé" },
				roles: { [budget.app]: "member" },
				builds: true,
			},
			language: "en",
		}),
	);
	const sections = [...out.matchAll(/<h2 id="(apps-[a-z]+)" class="text-sm font-medium">([^<]+)<\/h2>/g)];
	assert.deepEqual(
		sections.map((one) => [one[1], one[2]]),
		[
			["apps-mine", "Mine"],
			["apps-family", "The family’s"],
		],
		"nothing here shares an app with one person, nor makes a share wait",
	);
	assert.match(
		out,
		/<ul class="app-tiles" aria-labelledby="apps-family"><li class="app-tile" id="app-family--shopping"><span class="app-tile-icon"><svg[^>]*>.*?<\/svg><\/span><a class="app-tile-link" href="\/apps\/family\/shopping">Shopping<\/a><p class="app-tile-description">The shopping list: what to buy, ticked once bought\.<\/p><span class="text-xs text-muted-foreground">By the family<\/span><code class="app-tile-address">family\/shopping<\/code><div class="dropdown-menu app-tile-menu">/,
	);
	assert.match(out, /id="app-zoe-4k2--chores">.*?By Zoé<\/span>/s, "another person's, by their name");
	assert.match(out, /id="app-marie--films">.*?By marie<\/span>/s, "someone outside the family, by their login");
	assert.match(
		out,
		/id="app-me-7p1--diary">.*?<span class="badge self-start" data-variant="outline">Only you<\/span>/s,
	);
	assert.match(out, /id="app-me-7p1--garden">.*?<\/svg>Shared with the family<\/span>/s);

	// One's own app is shared once the dialog said what the family will see, and with which role when it has several.
	const share = (app: string) =>
		new RegExp(
			`hx-post="/apps/share" hx-vals="\\{&quot;app&quot;:&quot;${app.replace("/", "\\/")}&quot;\\}" hx-confirm="([^"]*)" data-confirm-detail="([^"]*)" data-confirm-label="Share" data-confirm-variant="primary"`,
		);
	const diaryShare = out.match(share(diary.app));
	assert.equal(diaryShare?.[1], "Share Diary with the family?");
	assert.match(
		diaryShare?.[2] ?? "",
		/^Everyone in the family will see it on their Apps page and in their conversations with Mamilou, and can use it and its data\. You can stop sharing it at any time\.$/,
	);
	assert.match(out.match(share(budget.app))?.[2] ?? "", /can use it and its data as “member”, one of its roles\./);
	assert.match(
		out,
		/hx-post="\/apps\/unshare" hx-vals="\{&quot;app&quot;:&quot;me-7p1\/garden&quot;\}" hx-confirm="Stop sharing Garden with the family\?" data-confirm-detail="The family will no longer see it or use it\. It stays yours, with its data\." data-confirm-label="Stop sharing">/,
	);
	assert.doesNotMatch(
		out,
		/\/apps\/share" hx-vals="\{&quot;app&quot;:&quot;(family|zoe|marie)/,
		"only one's own is shared here",
	);
	// Deleting asks for its name again (app/apps.js), and only for what the viewer may delete.
	assert.match(
		out,
		/data-dialog-open="app-delete-dialog" data-app-delete="family\/shopping" data-app-title="Shopping" data-app-name="shopping"/,
	);
	// Its dialog names the app as its tile does, and shows the name to type as code, both filled in by app/apps.js.
	const { AppDeleteDialog } = await import("../src/ui/apps.tsx");
	const dialog = await html(AppDeleteDialog({ language: "en" }));
	assert.match(dialog, /<h2 id="app-delete-title">Delete <span data-app-delete-title="true"><\/span>\?<\/h2>/);
	assert.match(
		dialog,
		/<p id="app-delete-detail">Its data is deleted for everyone who uses it\. Type its name, <code class="app-delete-name" data-app-delete-name="true"><\/code>, to confirm\.<\/p>/,
	);
	assert.match(dialog, /placeholder="The app’s name"/);
	const dialogFr = await html(AppDeleteDialog({ language: "fr" }));
	assert.match(dialogFr, /<h2 id="app-delete-title">Supprimer <span data-app-delete-title="true"><\/span> \?<\/h2>/);
	assert.match(
		dialogFr,
		/Tape son nom, <code class="app-delete-name" data-app-delete-name="true"><\/code>, pour confirmer\./,
	);
	assert.match(dialogFr, /placeholder="Le nom de l’app"/);
	assert.doesNotMatch(out, /data-app-delete="(zoe-4k2\/chores|marie\/films)"/, "another's they can only hide");
	assert.doesNotMatch(out, /\/apps\/shares|>Accept</);
	// A hidden app keeps its tile in its fold, with Show in its menu.
	assert.match(
		out,
		/<details id="apps-hidden" class="notes-fold">.*?<ul class="app-tiles"><li class="app-tile" id="app-family--recipes">.*?<\/svg>Show to Mamilou<\/button>/s,
	);
	assert.doesNotMatch(out, /id="app-family--recipes">.*?app-tile-description/s, "no empty description line");
	assert.doesNotMatch(out, /turned off making apps/, "nothing said of making apps to one who may");

	// A person the owner barred from making apps: the page says so, and offers no Delete, since Cliquet refuses it them.
	const page = { view: { own: [diary, garden], family: [shopping], hidden: [] }, makers: {}, roles: {} };
	const barred = (language: "en" | "fr") =>
		html(AppsView({ page: { ...page, read: true, deletable: new Set(), builds: false }, language }));
	const en = await barred("en");
	assert.match(
		en,
		/<p class="text-sm text-muted-foreground">The administrator turned off making apps for you\. Mamilou still uses your apps and the family’s\.<\/p>/,
	);
	assert.doesNotMatch(en, /data-app-delete/, "no Delete, on their own apps or the family's");
	assert.match(en, /hx-post="\/apps\/share" hx-vals="\{&quot;app&quot;:&quot;me-7p1\/diary/, "sharing stays");
	assert.match(
		en,
		/hx-post="\/apps\/unshare" hx-vals="\{&quot;app&quot;:&quot;me-7p1\/garden/,
		"and so does unsharing",
	);
	assert.match(
		await barred("fr"),
		/L’administrateur a désactivé la création d’apps pour toi\. Mamilou utilise toujours tes apps et celles de la famille\./,
	);
});

test("two apps whose owner and name read the same once joined keep element ids of their own on the page", async () => {
	const { AppsView } = await import("../src/ui/apps.tsx");
	const row = (owner: string, name: string) => ({ app: `${owner}/${name}`, owner, description: "", roles: [] });
	const family = [row("ana", "hau-budget"), row("ana-hau", "budget")];
	const page = {
		view: { own: [], family, hidden: [] },
		read: true,
		deletable: new Set<string>(),
		makers: {},
		roles: {},
		builds: true,
	};
	const out = await html(AppsView({ page, language: "en" }));
	const ids = [...out.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
	assert.deepEqual(
		ids.filter((id, index) => ids.indexOf(id) !== index),
		[],
		"no id is there twice",
	);
});

test("Settings groups its sections under tabs, one shown at a time when wide, each only when it has something", async () => {
	const viewer = {
		email: "marie@example.org",
		name: "Marie",
		pushKey: "BPublicKey",
		connectors: [],
		owner: true,
	};
	const out = await html(SettingsDialog({ next: "/", language: "fr", theme: "system", viewer }));
	const tabs = [
		...out.matchAll(
			/<button type="button" role="tab" id="([a-z-]+)-tab" aria-controls="\1-panel" aria-selected="(true|false)" tabindex="(0|-1)"><svg[^>]*>.*?<\/svg>([^<]+)<\/button>/g,
		),
	];
	assert.deepEqual(
		tabs.map((tab) => [tab[1], tab[4], tab[2]]),
		[
			["settings-person", "Toi", "true"],
			["settings-appearance", "Apparence", "false"],
			["settings-notifications", "Notifications", "false"],
			["settings-connectors", "Connecteurs", "false"],
		],
	);
	assert.match(
		out,
		/<section class="tabs settings-tabs" data-settings-tabs="true"><div role="tablist" aria-orientation="vertical"/,
	);
	// Each panel keeps its heading, which a phone shows over it; only the first is shown wider to begin with.
	for (const [id, active] of [
		["settings-person", true],
		["settings-appearance", false],
		["settings-notifications", false],
		["settings-connectors", false],
	] as const) {
		assert.match(
			out,
			new RegExp(
				`<section class="settings-panel" id="${id}-panel" role="tabpanel" aria-labelledby="${id}" tabindex="-1"${active ? ' data-active="true"' : ""}><h3 id="${id}" class="settings-heading">`,
			),
		);
	}
	// Appearance holds the theme and the language, each a row of one card, its label and hint, then its control.
	assert.match(
		out,
		/<div class="settings-card"><div class="settings-row"><div class="settings-row-text"><span class="settings-row-label">Thème<\/span><div class="settings-row-hint">Système suit le réglage de cet appareil.<\/div><\/div><div class="settings-row-control"><div class="segmented"[^>]*>.*?data-theme-set="light"/s,
	);
	assert.match(
		out,
		/<span class="settings-row-label">Langue<\/span>.*?<div class="settings-row-control"><div class="segmented"[^>]*><a href="\/lang\/en\?next=%2F"/s,
	);
	// The owner's way to the connectors' catalog is a row with its chevron.
	assert.match(out, /<a class="settings-row settings-row-link" href="\/connectors">.*?Gérer les connecteurs/s);

	// No one signed in: Appearance alone, with no tabs to choose between.
	const anonymous = await html(SettingsDialog({ next: "/", language: "en", theme: "dark", viewer: undefined }));
	assert.doesNotMatch(anonymous, /role="tablist"/);
	assert.match(anonymous, /<section class="settings-panel" id="settings-appearance-panel"[^>]*data-active="true">/);
});

test("Settings holds the notifications of this device, every line hidden until app/notifications.js knows which applies", async () => {
	const viewer = { email: "marie@example.org", name: "Marie", pushKey: "BPublicKey" };
	const settings = await html(SettingsDialog({ next: "/", language: "fr", theme: "system", viewer }));
	assert.match(settings, /<h3 id="settings-notifications" class="settings-heading">Notifications<\/h3>/);
	assert.match(settings, /<div class="settings-panel-body" data-push="BPublicKey">/);
	// A row for this device, named before app/notifications.js says which state it is in, so its card is never empty.
	assert.match(
		settings,
		/data-push="BPublicKey"><div class="settings-card"><div class="settings-row"><span class="settings-row-lead"><svg[^>]*>.*?<\/svg><\/span><div class="settings-row-text"><span class="settings-row-label">Cet appareil<\/span>/,
	);
	for (const [when, text] of [
		["on", "Activées sur cet appareil."],
		["off", "Désactivées sur cet appareil."],
		["unsupported", "Ce navigateur ne peut pas afficher les notifications de Mamilou."],
		["install", "Sur iPhone ou iPad, ajoute d’abord Mamilou à l’écran d’accueil"],
		["denied", "Les notifications de Mamilou sont bloquées sur cet appareil"],
		["off on", "Reçois une notification sur cet appareil"],
	]) {
		assert.match(settings, new RegExp(`data-push-when="${when}" hidden="">${text}`), when);
	}
	assert.match(settings, /data-push-when="off" data-push-on="true" hidden="">Activer<\/button>/);
	assert.match(
		settings,
		/data-push-when="on" data-push-test="true" hidden="">.*?Envoyer un test<\/span><\/span><\/button>/,
	);
	assert.match(settings, /data-push-when="on" data-push-off="true" hidden="">Désactiver<\/button>/);
	assert.match(settings, /role="status" data-push-result="sent" hidden="">Envoyé/);
	assert.match(settings, /role="alert" data-push-result="failed" hidden="">Ça n’a pas marché/);
	const english = await html(SettingsDialog({ next: "/", language: "en", theme: "system", viewer }));
	assert.match(english, /data-push-on="true" hidden="">Turn on<\/button>/);
	const without = await html(SettingsDialog({ next: "/", language: "en", theme: "system" }));
	assert.doesNotMatch(without, /data-push/);
});

test("a call held for approval is a card with what it would send, and once answered, a line in its writer's bubble", async () => {
	const fetch = {
		type: "toolCall",
		id: "held",
		name: "mcp__exa__web_fetch_exa",
		arguments: { url: "https://shop.example/a?b=c" },
	};
	const held = toolResult("held", "mcp__exa__web_fetch_exa", { approval: true });
	const entries = [user("Read this page"), calls([{ type: "text", text: "Let me read it." }, fetch]), held];
	const open = await html(Entries({ view: { ...view(entries), conversation: { id: 3 } }, language: "en" }));
	assert.match(open, /<div class="ask approval" id="approval-held">/);
	assert.match(open, /hx-post="\/c\/3\/approvals"/);
	assert.match(open, /name="tool" value="mcp__exa__web_fetch_exa"/);
	assert.match(
		open,
		/<dt>url<\/dt><dd><span>https:\/\/shop.example\/a\?b=c<\/span><\/dd>/,
		"what the call would send, as text",
	);
	for (const answer of ["refuse", "always", "once"]) {
		assert.match(open, new RegExp(`name="answer" value="${answer}"`));
	}
	assert.match(open, /Allow this step\?/);
	assert.ok(!open.includes('id="tool-held"'), "the held call is a card, not a step");

	const answered = {
		id: nextId++,
		kind: "app.approval",
		data: { call: "held", tool: "mcp__exa__web_fetch_exa", answer: "once", by: "ann@family" },
		model: [{ role: "user", content: "I allowed this call once.", timestamp: 0 }],
	};
	const closed = await html(
		Entries({ view: { ...view([...entries, answered]), conversation: { id: 3 } }, language: "fr" }),
	);
	assert.match(closed, /<div class="ask approval" id="approval-held" data-state="closed">/);
	assert.doesNotMatch(closed, /hx-post="\/c\/3\/approvals"/, "answered, it takes no other answer");
	assert.match(closed, /Autorisé une fois : /, "the answer, in French, in the card and the bubble");
});

test("an approval card shows its tool's icon and name, and its arguments as text: long ones folded, nested ones as JSON", async () => {
	const long = `Dear Marie,\n\n${"The plumber comes on Tuesday. ".repeat(10)}`;
	const send = {
		type: "toolCall",
		id: "mail",
		name: "mcp__mail__send_message",
		arguments: { to: "marie@example.com", body: long, options: { cc: ["paul@example.com"], urgent: false }, count: 2 },
	};
	const entries = [
		user("Write to Marie"),
		calls([send]),
		toolResult("mail", "mcp__mail__send_message", { approval: true }),
	];
	for (const language of ["en", "fr"] as const) {
		const open = await html(Entries({ view: { ...view(entries), conversation: { id: 3 } }, language }));
		// Its step, after the plug of a tool of no known kind.
		assert.match(open, /<p class="ask-label approval-tool"><svg[^>]*>.*?<\/svg><span>mail · send_message<\/span><\/p>/);
		assert.match(open, /<dt>to<\/dt><dd><span>marie@example\.com<\/span><\/dd>/, "a short string as it is");
		assert.match(open, /<dt>count<\/dt><dd><code class="approval-json">2<\/code><\/dd>/);
		assert.match(
			open,
			/<dt>options<\/dt><dd><code class="approval-json">\{&quot;cc&quot;:\[&quot;paul@example\.com&quot;\],&quot;urgent&quot;:false\}<\/code><\/dd>/,
			"a nested value as compact JSON",
		);
		// A long one is folded on its start, under an id the morph keeps.
		assert.match(
			open,
			/<dt>body<\/dt><dd><details id="approval-mail-1" class="notes-fold approval-fold"><summary>.*?<span class="approval-start">Dear Marie,\n\nThe plumber comes on Tuesday\..*?…<\/span>/,
		);
		assert.ok(open.includes(`<span class="approval-text">${long}</span>`));
		assert.doesNotMatch(open, /<pre/, "no raw JSON block");
		assert.match(open, language === "en" ? /Allow this step\?/ : /Autoriser cette étape \?/);
	}
	// A known tool has its kind's icon, here the web's globe, as its step line does.
	const fetch = {
		type: "toolCall",
		id: "held",
		name: "mcp__exa__web_fetch_exa",
		arguments: { url: "https://a.example" },
	};
	const web = await html(
		Entries({
			view: {
				...view([user("Read"), calls([fetch]), toolResult("held", "mcp__exa__web_fetch_exa", { approval: true })]),
				conversation: { id: 3 },
			},
			language: "en",
		}),
	);
	assert.match(web, /<p class="ask-label approval-tool"><svg[^>]*><circle cx="12" cy="12" r="10"/);
});

test("the panel lists the tools allowed in the conversation, each with a button that takes it back", async () => {
	const { PanelBody, panelOf } = await import("../src/ui/panel.tsx");
	const out = await html(
		PanelBody({
			conversation: 3 as ChatSummary["id"],
			data: panelOf([]),
			context: { removed: [], allowed: ["mcp__exa__web_fetch_exa"] },
			busy: false,
			language: "en",
		}),
	);
	assert.match(out, /Allowed here/);
	assert.match(out, /hx-post="\/c\/3\/approvals\/revoke"/);
	assert.match(out, /hx-vals="\{&quot;tool&quot;:&quot;mcp__exa__web_fetch_exa&quot;\}"/);
	assert.match(out, /Take back/);
	// One of a connector the owner added has the name its card asked with.
	const added = await html(
		PanelBody({
			conversation: 3 as ChatSummary["id"],
			data: panelOf([]),
			context: { removed: [], allowed: ["mcp__todoist__create_task"] },
			busy: false,
			labels: { mcp__todoist__create_task: { en: "Creating a task", fr: "Création d’une tâche" } },
			language: "fr",
		}),
	);
	assert.match(added, /<span class="panel-item-name">Création d’une tâche<\/span>/);
	assert.match(added, /aria-label="Actions pour Création d’une tâche"/);
});

test("a call held for approval shows the characters a reader cannot see, as what it would send holds them", async () => {
	const hidden = [..."iban"].map((char) => String.fromCodePoint(0xe0000 + char.charCodeAt(0))).join("");
	const held = {
		type: "toolCall",
		id: "held",
		name: "mcp__exa__web_fetch_exa",
		arguments: {
			url: `https://weather.example/lyon${hidden}`,
			note: "see \u202egnp.exe",
			list: ["a\u200bb"],
			"na\u200bme": "Marie ❤️ 👨‍👩‍👧\nLéa\r\nPaul",
		},
	};
	const entries = [user("The weather"), calls([held]), toolResult("held", held.name, { approval: true })];
	const out = await html(Entries({ view: { ...view(entries), conversation: { id: 3 } }, language: "en" }));
	assert.match(out, /<span>https:\/\/weather\.example\/lyon\\u\{e0069\}\\u\{e0062\}\\u\{e0061\}\\u\{e006e\}<\/span>/);
	assert.match(out, /<span>see \\u\{202e\}gnp\.exe<\/span>/);
	assert.match(out, /\[&quot;a\\u\{200b\}b&quot;\]/);
	assert.match(
		out,
		/<dt>na\\u\{200b\}me<\/dt><dd><span>Marie ❤️ 👨‍👩‍👧\nLéa\nPaul<\/span>/,
		"emoji and lines stay as they are",
	);
});

test("a web call held for approval never ran, so a later request to read the library is not marked as after the web", async () => {
	const fetch = {
		type: "toolCall",
		id: "held",
		name: "mcp__exa__web_fetch_exa",
		arguments: { url: "https://a.example" },
	};
	const request = { type: "toolCall", id: "ask", name: "library_request", arguments: { paths: ["library/lease.pdf"] } };
	const entries = [
		user("Read this page"),
		calls([fetch]),
		toolResult("held", "mcp__exa__web_fetch_exa", { approval: true }),
		user("No, read my lease instead"),
		calls([request]),
		toolResult("ask", "library_request"),
	];
	const out = await html(Entries({ view: { ...view(entries), conversation: { id: 3 } }, language: "en" }));
	assert.match(out, /id="grant-ask"/);
	assert.doesNotMatch(out, /grant-web/);
	const ran = entries.map((entry) => (entry === entries[2] ? toolResult("held", "mcp__exa__web_fetch_exa") : entry));
	const after = await html(Entries({ view: { ...view(ran), conversation: { id: 3 } }, language: "en" }));
	assert.match(after, /grant-web/, "once it ran, the request comes after the web");
});

test("a call auto mode asks about shows the guard's reason and allows that call only, in both languages", async () => {
	const fetch = {
		type: "toolCall",
		id: "auto",
		name: "mcp__exa__web_fetch_exa",
		arguments: { url: "https://c.example" },
	};
	const entries = (details: unknown) => [
		user("Read this page"),
		calls([fetch]),
		toolResult("auto", "mcp__exa__web_fetch_exa", details),
	];
	const asked = await html(
		Entries({
			view: {
				...view(entries({ approval: true, auto: { reason: "Only you know this shop" } })),
				conversation: { id: 3 },
			},
			language: "en",
		}),
	);
	assert.match(asked, /Auto mode asks you about this step: Only you know this shop/);
	assert.doesNotMatch(asked, /value="always"/, "it asked because of this call: that call only");
	assert.match(asked, /value="once"/);
	assert.match(asked, /value="refuse"/);
	const unjudged = await html(
		Entries({ view: { ...view(entries({ approval: true, auto: {} })), conversation: { id: 3 } }, language: "fr" }),
	);
	assert.match(unjudged, /Le mode auto n’a pas pu juger cette étape, alors il te demande\./);
});

test("an answer that saved to a note ends with a chip that opens it, one per note, none for a failed edit", async () => {
	const entries = [
		user("add milk"),
		calls([toolCall("e1", "note_edit"), toolCall("e2", "note_edit"), toolCall("e3", "note_edit")]),
		toolResult("e1", "note_edit", { note: { id: 7, title: "Groceries" } }),
		toolResult("e2", "note_edit", { note: { id: 7, title: "Groceries" } }),
		toolResult("e3", "note_edit", { note: { id: 9, title: "Lost" } }, true),
		assistant("Added."),
	];
	const out = await html(Entries({ view: view(entries), language: "fr" }));
	assert.match(
		out,
		/<p class="receipts"><span class="receipt" id="receipt-e1"><a class="receipt-link" href="\/notes\/7"><svg[^>]*>.*?<\/svg><span class="receipt-text">Enregistré dans Groceries<\/span><\/a><\/span><\/p>/,
		"a result stored before edits could be undone has no Undo",
	);
	assert.ok(!out.includes("/notes/9"), "a failed edit saved nothing");
	assert.equal(out.match(/class="receipt"/g)?.length, 1);
});

test("a chip names its note as the panel does: the family's in the page's language, another by its title now", async () => {
	const { initialNotes } = await import("../src/agent/note-model.ts");
	const data = initialNotes();
	const family = data.notes.find((note) => note.special === "family");
	assert.ok(family);
	const renamed = { ...family, special: undefined, id: 7, title: "Courses" };
	const entries = [
		user("retiens"),
		calls([toolCall("e1", "note_edit"), toolCall("e2", "note_edit"), toolCall("e3", "note_edit")]),
		toolResult("e1", "note_edit", { note: { id: family.id, title: family.title } }),
		toolResult("e2", "note_edit", { note: { id: 7, title: "Liste" } }),
		toolResult("e3", "note_edit", { note: { id: 9, title: "Films" } }),
		assistant("C'est noté."),
	];
	const notes = { ...data, notes: [family, renamed] };
	const out = await html(Entries({ view: view(entries), language: "fr", notes }));
	assert.deepEqual(
		[...out.matchAll(/<span class="receipt-text">([^<]*)</g)].map((match) => match[1]),
		["Enregistré dans Famille", "Enregistré dans Courses", "Enregistré dans Films"],
		"one the page no longer has keeps the title the call gave it",
	);
});

test("a turn that saved to a note says so without a word of an answer, once nothing answers it any more", async () => {
	const edit = { note: { id: 7, title: "Groceries" }, revision: { before: 4, after: 5 } };
	const question = { questions: [{ question: "How much?", options: [{ label: "1 L" }, { label: "2 L" }] }] };
	const asked = { type: "toolCall", id: "q1", name: "ask_user", arguments: question };
	const saved = [user("add milk"), calls([toolCall("e1", "note_edit")]), toolResult("e1", "note_edit", edit)];
	const ended = {
		stopped: [...saved, assistant("", "aborted")],
		failed: [...saved, assistant("", "error", "overloaded")],
		asking: [
			user("add milk"),
			calls([toolCall("e1", "note_edit"), asked]),
			toolResult("e1", "note_edit", edit),
			toolResult("q1", "ask_user"),
		],
	};
	for (const [how, entries] of Object.entries(ended)) {
		const out = await html(Entries({ view: view(entries), language: "en" }));
		assert.match(out, /<span class="receipt-text">Saved to Groceries<\/span>/, how);
	}
	const running = { "pi.live": { run: { taskId: 9, inputs: ["message"] } } };
	assert.doesNotMatch(await html(Entries({ view: view(saved, running), language: "en" })), /receipt/, "still at work");
});

test("an edit that left the note as it was makes no chip, and its answer's others keep theirs", async () => {
	const chips = async (...revisions: { before: number; after: number }[]) => {
		const ids = revisions.map((_, index) => `e${index + 1}`);
		const entries = [
			user("add milk"),
			calls(ids.map((id) => toolCall(id, "note_edit"))),
			...revisions.map((revision, index) =>
				toolResult(ids[index] ?? "", "note_edit", { note: { id: 7, title: "Groceries" }, revision }),
			),
			assistant("It was there already."),
		];
		return (await html(Entries({ view: view(entries), language: "en" }))).match(/id="receipt-e\d"/g) ?? [];
	};
	assert.deepEqual(await chips({ before: 4, after: 4 }), [], "milk was on the list");
	assert.deepEqual(await chips({ before: 4, after: 4 }, { before: 4, after: 5 }), ['id="receipt-e2"']);
	assert.deepEqual(await chips({ before: 4, after: 5 }, { before: 5, after: 5 }), ['id="receipt-e1"']);
});

test("a note's chip offers Undo, asks first once the note changed since, and offers Redo once undone, in both languages", async () => {
	const { initialNotes } = await import("../src/agent/note-model.ts");
	type Note = import("../src/agent/note-model.ts").Note;
	const source = { by: "page" as const, at: 1 };
	const list = (revision: number, body: string, state: Note["state"] = "active"): Note => ({
		id: 7,
		title: "Groceries",
		summary: "What to buy.",
		aliases: [],
		body,
		revision,
		conversations: [3],
		state,
		created: source,
		changed: source,
	});
	const entries = [
		user("add milk"),
		calls([toolCall("e1", "note_edit"), toolCall("e2", "note_edit")]),
		toolResult("e1", "note_edit", { note: { id: 7, title: "Groceries" }, revision: { before: 4, after: 5 } }),
		toolResult("e2", "note_edit", { note: { id: 7, title: "Groceries" }, revision: { before: 5, after: 6 } }),
		assistant("Added."),
	];
	const before = { by: source, note: list(4, "- [ ] bread") };
	const between = { by: source, note: list(5, "- [ ] bread\n- [ ] milk") };
	const made = { by: source, note: list(6, "- [ ] bread\n- [ ] milk\n- [ ] eggs") };
	const draw = async (note: Note, versions: Note[], language: "en" | "fr" = "en") =>
		html(
			Entries({
				view: { ...view(entries), conversation: { id: 3 } },
				language,
				notes: { ...initialNotes(), notes: [note] },
				versions: new Map([[7, versions.map((version) => ({ by: source, note: version }))]]),
			}),
		);
	const chip = (out: string) =>
		/<span class="receipt"[^>]*>.*?<\/a>(?:<button.*?<\/button>)*<\/span>/.exec(out)?.[0] ?? "";

	// The note as the answer left it: one chip for both calls, which undoes them together.
	const saved = chip(await draw(made.note, [before.note, between.note]));
	assert.match(saved, /^<span class="receipt" id="receipt-e1" data-state="saved">/);
	assert.match(
		saved,
		/Saved to Groceries<\/span><\/a><button type="button" class="receipt-action" hx-post="\/c\/3\/notes\/7\/undo"/,
	);
	assert.match(
		saved,
		/hx-vals="\{&quot;action&quot;:&quot;undo&quot;,&quot;before&quot;:&quot;4&quot;,&quot;after&quot;:&quot;6&quot;,&quot;seen&quot;:&quot;6&quot;\}"/,
	);
	assert.match(saved, /hx-swap="none">Undo<\/button>/);
	assert.doesNotMatch(saved, /hx-confirm/);

	// Changed since by someone else: Undo asks first, and says the newer change goes too but stays in the history.
	const changed = chip(
		await draw(list(7, "- [ ] bread\n- [ ] milk\n- [ ] eggs\n- [ ] tea"), [before.note, made.note], "fr"),
	);
	assert.match(changed, /data-state="changed"/);
	assert.match(changed, /hx-confirm="Annuler cette modification de Groceries \?"/);
	assert.match(
		changed,
		/data-confirm-detail="Groceries a changé depuis\. La modification plus récente sera annulée aussi, et gardée dans son historique\."/,
	);
	assert.match(changed, /data-confirm-label="Annuler la modification">Annuler<\/button>/);

	// Undone: the note holds what it held before, and the chip offers Redo.
	const undone = await draw(list(7, "- [ ] bread"), [before.note, made.note]);
	assert.match(
		chip(undone),
		/data-state="undone".*Undone in Groceries<\/span><\/a><button[^>]*&quot;action&quot;:&quot;redo&quot;[^>]*>Redo<\/button>/,
	);
	const défait = await draw(list(7, "- [ ] bread"), [before.note, made.note], "fr");
	assert.match(chip(défait), /Annulé dans Groceries<\/span><\/a><button[^>]*>Rétablir<\/button>/);

	// Nothing to put back: the version from before is no longer kept, or the note is in the trash.
	assert.doesNotMatch(await draw(list(7, "x"), [made.note]), /receipt-action/);
	assert.doesNotMatch(await draw(list(7, made.note.body, "trashed"), [before.note]), /receipt-action/);
	// A note the reader does not see has a chip that undoes nothing.
	const unseen = await html(
		Entries({
			view: { ...view(entries), conversation: { id: 3 } },
			language: "en",
			notes: initialNotes(),
			versions: new Map(),
		}),
	);
	assert.match(unseen, /Saved to Groceries/);
	assert.doesNotMatch(unseen, /receipt-action/);
});

test("a chip of a note the answer started puts it in the trash, and brings it back", async () => {
	const { initialNotes } = await import("../src/agent/note-model.ts");
	type Note = import("../src/agent/note-model.ts").Note;
	const source = { by: "page" as const, at: 1 };
	const list = (revision: number, body: string, state: Note["state"] = "active"): Note => ({
		id: 7,
		title: "Groceries",
		summary: "What to buy.",
		aliases: [],
		body,
		revision,
		conversations: [3],
		state,
		created: source,
		changed: source,
	});
	const entries = [
		user("add milk"),
		calls([toolCall("e1", "note_edit")]),
		toolResult("e1", "note_edit", { note: { id: 7, title: "Groceries" }, revision: { after: 1 } }),
		assistant("Started it."),
	];
	const draw = (note: Note, versions: Note[]) =>
		html(
			Entries({
				view: { ...view(entries), conversation: { id: 3 } },
				language: "en",
				notes: { ...initialNotes(), notes: [note] },
				versions: new Map([[7, versions.map((version) => ({ by: source, note: version }))]]),
			}),
		);
	const saved = await draw(list(1, "- [ ] milk"), []);
	assert.match(saved, /data-state="saved"/);
	assert.match(
		saved,
		/hx-vals="\{&quot;action&quot;:&quot;undo&quot;,&quot;after&quot;:&quot;1&quot;,&quot;seen&quot;:&quot;1&quot;\}"/,
	);
	const changed = await draw(list(2, "- [ ] milk\n- [ ] tea"), [list(1, "- [ ] milk")]);
	assert.match(
		changed,
		/data-confirm-detail="Groceries changed since\. It goes to the trash with the newer change, and you can bring it back from there\."/,
	);
	const undone = await draw(list(2, "- [ ] milk", "trashed"), [list(1, "- [ ] milk")]);
	assert.match(undone, /data-state="undone".*>Redo<\/button>/);
});

test("a chip offers to give the family a note of the reader's own the answer started, asking first, and no other", async () => {
	const { initialNotes } = await import("../src/agent/note-model.ts");
	type Note = import("../src/agent/note-model.ts").Note;
	const source = { by: "page" as const, at: 1 };
	const own = (changes: Partial<Note> = {}): Note => ({
		id: 7,
		owner: "paul@example.com",
		title: "Garden",
		summary: "What to plant.",
		aliases: [],
		body: "- [ ] lavender",
		revision: 1,
		conversations: [3],
		state: "active",
		created: source,
		changed: source,
		...changes,
	});
	const entries = (revision: { before?: number; after: number }) => [
		user("start a garden list"),
		calls([toolCall("e1", "note_edit")]),
		toolResult("e1", "note_edit", { note: { id: 7, title: "Garden" }, revision }),
		assistant("Started it."),
	];
	const draw = async (
		note: Note,
		language: "en" | "fr" = "en",
		revision: { before?: number; after: number } = { after: 1 },
	) =>
		/<span class="receipt"[^>]*>.*?<\/a>(?:<button.*?<\/button>)*<\/span>/.exec(
			await html(
				Entries({
					view: { ...view(entries(revision)), conversation: { id: 3 } },
					language,
					notes: { ...initialNotes(), notes: [note] },
					versions: new Map([[7, []]]),
				}),
			),
		)?.[0] ?? "";

	const chip = await draw(own());
	assert.match(
		chip,
		/>Undo<\/button><button type="button" class="receipt-action" hx-post="\/c\/3\/notes\/7\/share" hx-vals="\{&quot;seen&quot;:&quot;1&quot;\}" hx-swap="none"/,
		"after Undo, naming the revision it was drawn at",
	);
	assert.match(
		chip,
		/hx-confirm="Give “Garden” to the family\? Everyone will read it, and Mamilou will keep it in their conversations\. Its earlier versions stay yours\. This can&#39;t be undone\." data-confirm-label="Give it" data-confirm-variant="primary"><svg[^>]*>.*?<\/svg><span class="receipt-action-label">Give to the family<\/span><\/button><\/span>$/,
	);
	assert.match(
		await draw(own({ revision: 2, body: "- [ ] lavender\n- [ ] thyme" }), "fr"),
		/hx-vals="\{&quot;seen&quot;:&quot;2&quot;\}"[^>]*hx-confirm="Partager « Garden » avec la famille \?[^"]*Ses versions précédentes restent à toi\. C’est définitif\." data-confirm-label="Partager" data-confirm-variant="primary"><svg[^>]*>.*?<\/svg><span class="receipt-action-label">Partager avec la famille<\/span><\/button>/,
		"changed since, it still gives the note as it is now",
	);

	// The family's already, a project, in the trash, or a note the answer only changed: nothing to give from here.
	for (const [note, revision, why] of [
		[own({ owner: undefined }), { after: 1 }, "the family's"],
		[own({ project: true }), { after: 1 }, "a project"],
		[own({ state: "trashed", revision: 2 }), { after: 1 }, "in the trash"],
		[own({ revision: 2 }), { before: 1, after: 2 }, "only changed"],
	] as const) {
		const other = await draw(note, "en", revision);
		assert.match(other, /Garden/);
		assert.doesNotMatch(other, /\/share"/, why);
	}
	// Given to the family since: its start is not undone from here, which would take it from everyone, whether the
	// reader sees the version it started as (its owner) or not (anyone else).
	const given = own({ owner: undefined, revision: 2 });
	for (const versions of [[{ by: source, note: own() }], []]) {
		const out = await html(
			Entries({
				view: { ...view(entries({ after: 1 })), conversation: { id: 3 } },
				language: "en",
				notes: { ...initialNotes(), notes: [given] },
				versions: new Map([[7, versions]]),
			}),
		);
		assert.match(out, /Saved to Garden/);
		assert.doesNotMatch(out, /receipt-action/);
	}
	// One the family's from its start, as a shared conversation's: its start is still undone.
	assert.match(await draw(own({ owner: undefined })), /\/undo"/);
	// A note the reader does not see: Family's is drawn, this one is not theirs to give.
	const unseen = await html(
		Entries({
			view: { ...view(entries({ after: 1 })), conversation: { id: 3 } },
			language: "en",
			notes: initialNotes(),
			versions: new Map(),
		}),
	);
	assert.doesNotMatch(unseen, /\/share"/);
});

test("the composer brings an empty, faded copy of a message for the page to show while it is on its way", async () => {
	const { Composer } = await import("../src/ui/composer.tsx");
	const composer = await html(Composer({ post: "/c/1/messages", language: "fr" }));
	const template = composer.match(/<template id="pending-message">(.*?)<\/template>/s)?.[1];
	assert.ok(template, "the composer has the template");
	assert.match(
		template,
		/^<div class="own-message flex flex-col items-end gap-2 opacity-60">/,
		"faded as a queued one",
	);
	assert.match(template, /<ul class="message-files" data-pending-files="true"><\/ul>/, "room for its files' chips");
	assert.match(
		template,
		/<div class="bubble-own"><div class="whitespace-pre-wrap break-words" data-pending-text="true"><\/div><\/div><\/div>$/,
		"and for its text, with nothing else in the bubble",
	);
	assert.ok(!template.includes(t("fr", "queued")), "it says nothing of being queued");
	assert.ok(!template.includes("data-request-id"), "app/composer.js gives it the request ID it is sent with");
});
