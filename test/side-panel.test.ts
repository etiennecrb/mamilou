// The panel beside a conversation: its panes, and what its overview lists.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatSummary } from "../src/extensions/conversations/chat-list.ts";
import { initialNotes } from "../src/extensions/notes/note-model.ts";
import { t } from "../src/i18n.ts";
import { ConversationPage } from "../src/ui/conversation-page.tsx";
import { PanelBody, PanelCount, panelOf } from "../src/ui/panel-overview.tsx";
import { calls, html, nextId, toolCall, toolResult, user, view } from "./render-fixture.ts";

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
	assert.match(
		page,
		/<span id="panel-progress" class="contents" data-live="progress" data-etag="[^"]+"><\/span>/,
		"no plan, no count",
	);
	// PDF.js loads only when a PDF opens, from versioned addresses: its own files' folder carries the version in its
	// path, since PDF.js adds their names after it.
	assert.match(
		page,
		/<aside id="panel" class="side-panel" aria-label="Détails" data-pdfjs="\/vendor\/pdf.min.mjs\?v=test-build" data-pdfjs-worker="\/vendor\/pdf.worker.min.mjs\?v=test-build" data-pdfjs-files="\/vendor\/pdfjs\/test-build\/">/,
	);
	assert.match(page, /<div id="panel-body" class="panel-scroll" data-live="panel" data-etag="[^"]+">/);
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
			id: nextId(),
			kind: "conversations.message",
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
	assert.deepEqual(
		data.sources,
		[
			{ url: "https://www.example.com/a", title: "First page" },
			{ url: "https://news.example.org/b", title: "Fetched" },
		],
		"the pages of one search in its order, the best first",
	);
	const read = [
		calls([toolCall("read", "mcp__exa__web_fetch_exa")]),
		search("read", "# Fetched, whole\nURL: https://news.example.org/b/#top"),
	];
	assert.deepEqual(
		panelOf([...entries, ...read] as never).sources,
		[
			{ url: "https://news.example.org/b/#top", title: "Fetched, whole" },
			{ url: "https://www.example.com/a", title: "First page" },
		],
		"a page a search found, then read whole, is one page, however each writes its address, and the newest",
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
	const text = Array.from({ length: 11 }, (_, index) => `Title: Page ${index}\nURL: https://example.com/${index}`).join(
		"\n\n",
	);
	const entries = [
		calls([toolCall("find", "mcp__exa__web_search_exa")]),
		{
			id: nextId(),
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

test("the panel lists the tools allowed in the conversation, each with a button that takes it back", async () => {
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
