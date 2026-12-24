// Transcript rendering: retried errors, queued messages, notices, steps, an answer's toolbar, and untrusted model
// output.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { SCREEN_MESSAGE } from "../src/agent/apps-model.ts";
import { APPROVAL, GRANT } from "../src/agent/ask.ts";
import { CALENDAR_ANSWER } from "../src/agent/calendar-model.ts";
import { SCHEDULING } from "../src/agent/schedules.ts";
import { t } from "../src/i18n.ts";
import { Entries } from "../src/ui/chat.tsx";
import { Live } from "../src/ui/live.tsx";
import { linkLabel } from "../src/ui/markdown.ts";
import { MessageMenu } from "../src/ui/message.tsx";
import { panelOf } from "../src/ui/panel-overview.tsx";
import { assistant, calls, escaped, html, nextId, toolCall, toolResult, user, view } from "./render-fixture.ts";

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
				view: view([{ id: nextId(), ...(entry ?? { kind: "pi.user" }), model: [{ role: "user", content }] }]),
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
			view: view([{ id: nextId(), kind: "app.notice", data: { text: "No answer: the model returned an error." } }]),
			language: "en",
		}),
	);
	assert.ok(out.includes("No answer: the model returned an error."));
});

test("a message that went out on another model entry has a line above it, naming who picked it for others", async () => {
	// The entry's name is the owner's free text.
	const message = (text: string, by?: string) => ({
		id: nextId(),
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
		id: nextId(),
		kind: "pi.assistant",
		model: [
			{ role: "assistant", content: [call], stopReason: "toolUse", usage: {}, api: "x", provider: "x", model: "x" },
		],
	};
	const result = {
		id: nextId(),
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
		id: nextId(),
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
		id: nextId(),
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
		id: nextId(),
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
		id: nextId(),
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
		Entries({ view: view([user("hi"), { id: nextId(), kind: "pi.assistant", model: [message] }]), language: "en" }),
	);
	// app/transcript.js reopens a <details> the reader opened by its id, after every snapshot.
	const id = /<details class="activity" id="(steps-thinking-[^"]+)"/;
	assert.equal(live.match(id)?.[1], "steps-thinking-1700000000000-0");
	assert.equal(committed.match(id)?.[1], "steps-thinking-1700000000000-0");
});

test("a long tool result is cut, and the card says how much in the interface language", async () => {
	const call = { type: "toolCall", id: "call-long", name: "current_time", arguments: {} };
	const answer = {
		id: nextId(),
		kind: "pi.assistant",
		model: [
			{ role: "assistant", content: [call], stopReason: "toolUse", usage: {}, api: "x", provider: "x", model: "x" },
		],
	};
	const result = {
		id: nextId(),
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

test("each answered turn's menu copies its text, and code blocks have a copy button of their own", async () => {
	const toolCall = { type: "toolCall", id: "call-copy", name: "current_time", arguments: {} };
	const first = {
		id: nextId(),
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
	const notice = { id: nextId(), kind: "app.notice", data: { text: "No answer: the model returned an error." } };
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
		id: nextId(),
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
		id: nextId(),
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

test("a closed tool step shows whether it failed, and its output only once open", async () => {
	const card = async (text: string) => {
		const call = { type: "toolCall", id: `call-${nextId()}`, name: "current_time", arguments: {} };
		const answer = {
			id: nextId(),
			kind: "pi.assistant",
			model: [
				{ role: "assistant", content: [call], stopReason: "toolUse", usage: {}, api: "x", provider: "x", model: "x" },
			],
		};
		const result = {
			id: nextId(),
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

test("an answered turn ends with a toolbar: back to its start, then its actions and how long the work took since the message and when it ended, as buttons and a line, and as a phone's menu", async () => {
	const answer = (text: string, timestamp: number, durationMs?: number, stopReason = "stop") => ({
		id: nextId(),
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

	assert.equal(linkLabel("https://fr.wikipedia.org/wiki/Djerba_(île)"), "fr.wikipedia.org/wiki/Djerba_(île)");
	assert.equal(linkLabel("https://example.com/search?q=lyon"), "example.com/search…", "a query is left out");
	assert.equal(linkLabel("http://localhost:8080/c/12/"), "localhost:8080/c/12");
});

/** A compaction's entry, as `wholeView` places it: after what it summarized, before the first entry it kept. */
const compaction = () => ({
	id: nextId(),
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

	assert.deepEqual(
		panelOf([...before, ...kept, compaction(), ...next] as never).outputs.map((file) => file.name),
		["Trip.pdf"],
		"the panel lists what the messages before the compaction handed over",
	);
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
	// The list says that it holds some, for the stylesheet.
	assert.equal(out.match(/<ul class="tasks">/g)?.length, 1);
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
