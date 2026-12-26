// The Notes page, a note's pane, and a project's page.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatSummary } from "../src/extensions/conversations/chat-list.ts";
import { initialNotes, type Note } from "../src/extensions/notes/note-model.ts";
import { t } from "../src/i18n.ts";
import { AppsView } from "../src/ui/apps.tsx";
import { FolderIcon, ListChecksIcon, NotebookIcon } from "../src/ui/icons.tsx";
import { LibrarySection } from "../src/ui/library.tsx";
import { NoteView } from "../src/ui/note.tsx";
import { NotesIndex } from "../src/ui/notes.tsx";
import { ProjectView } from "../src/ui/projects.tsx";
import { chat, DAY, html, NOW } from "./render-fixture.ts";

test("the Notes page pins Family in a card, with what it holds, and the date only once it changed", async () => {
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
		/<header class="note-head"><h3 class="note-title">Films<button class="btn inline-edit"[^>]*><svg.*?<\/svg><\/button><\/h3><div class="dropdown-menu"[^>]*><button type="button" class="btn" data-variant="ghost" data-size="icon-sm" id="note-3-menu-trigger"[^>]*aria-label="Note actions"/,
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
