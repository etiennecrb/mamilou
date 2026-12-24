// The card of a call held for approval: what it would send, who asks, and what its answer leaves.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Entries } from "../src/ui/chat.tsx";
import { calls, html, nextId, toolResult, user, view } from "./render-fixture.ts";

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
		id: nextId(),
		kind: "approvals.decision",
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
