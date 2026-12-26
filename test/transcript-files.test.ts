// Files in the transcript: a message's, those the assistant hands over, the pictures it shows, the image viewer, and a
// text file's preview.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatSummary } from "../src/extensions/conversations/chat-list.ts";
import { Entries } from "../src/ui/chat.tsx";
import { ConversationPage } from "../src/ui/conversation-page.tsx";
import { ArtifactCard, MessageFiles } from "../src/ui/files.tsx";
import { ImageViewer } from "../src/ui/image-viewer.tsx";
import { FilePreview, PREVIEW_ROWS, parseDelimited } from "../src/ui/preview.tsx";
import { assistant, calls, html, nextId, photo, toolCall, toolResult, user, view } from "./render-fixture.ts";

const invoice = {
	sha: "b".repeat(64),
	name: "facture été.docx",
	size: 1_200_000,
	type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	origin: "upload",
};

test("a message with files shows them above its text: an image opens in the viewer, another file downloads", async () => {
	const message = (text: string, files: unknown[]) => ({
		id: nextId(),
		kind: "conversations.message",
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
	assert.match(out, /<div id="message-\d+" [^>]*class="own-message [^"]*"><ul class="message-files"/);
	assert.match(filesOnly, /<div id="message-\d+" [^>]*class="own-message [^"]*"><ul class="message-files"/);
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

test("pictures an older conversation showed one per call make one gallery where their calls are, one only saved in its step, all credited", async () => {
	const call = (id: string, name = "show_image") => ({ type: "toolCall", id, name, arguments: {} });
	const steps = {
		id: nextId(),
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
		id: nextId(),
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
			id: nextId(),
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
			id: nextId(),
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

test("a CSV is read with its own delimiter, quotes understood, and a TSV with tabs", async () => {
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
	const text = '{"id":12345678901234567890,"price":1.0,"far":1e400,"none":-0,"list":[1,2.50],"text":"1.0","on":true}';
	const out = await html(FilePreview({ type: "application/json", text, cut: false, language: "en" }));
	const shown = out.replace(/<[^>]+>/g, "").replaceAll("&quot;", '"');
	assert.equal(shown.replace(/\n\s*/g, "").replaceAll('": ', '":'), text);
});

test("a text file or a PDF opens in the viewer, from a message or from the assistant's card, whose view button says so", async () => {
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
