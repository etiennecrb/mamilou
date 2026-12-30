// Projects, through the routes on a real agent with the dev model: a project is a page over a note the person makes,
// its summary is tidied in the background, a chat started in it belongs to it and shows it, a conversation moves out of
// it, its note is never merged or trashed while it lasts, only its page archives it and brings it back, and deleting
// it keeps the note or trashes it.
// Without a sandbox there is no library, and a request card that is not open takes no answer. Household, renamed
// Family, is read as Family from what an earlier version stored.
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { context, openAgent } from "../src/agent/agent.ts";
import { Thread } from "../src/extensions/conversations/threads.ts";
import { LibraryError } from "../src/extensions/library/library.ts";
import { initialNotes } from "../src/extensions/notes/note-model.ts";
import { findNote, NoteError } from "../src/extensions/notes/note-names.ts";
import { NoteHistory, Notes } from "../src/extensions/notes/notes.ts";
import { createApp } from "../src/server/app.tsx";
import { until } from "./until.ts";

/** Every request in these tests is the owner's, as without Cloudflare Access. */
const OWNER = "me@localhost";

const post = (path: string, values: Record<string, string>, from?: string, target?: string) =>
	new Request(`http://localhost${path}`, {
		method: "POST",
		headers: {
			"hx-request": "true",
			...(from === undefined ? {} : { "hx-current-url": `http://localhost${from}` }),
			...(target === undefined ? {} : { "hx-target": target }),
		},
		body: new URLSearchParams(values),
	});

test("a document added to the library by a hash no longer stored is refused with the library's reason", async () => {
	const agent = await openAgent();
	try {
		const family = (await agent.as(OWNER).notes.read()).notes.find((note) => note.special === "family");
		assert.ok(family !== undefined);
		await assert.rejects(
			agent.as(OWNER).library.upload(family.id, { sha: "f".repeat(64), name: "lease.pdf" }, "en"),
			(error) => error instanceof LibraryError && /not stored any more/.test(error.message),
		);
	} finally {
		await agent.close();
	}
});

test("a project is a page over its note, and a chat started in it belongs to it until it is moved out", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	let chat = 0;
	try {
		assert.equal(agent.computer, false);
		const created = await app.fetch(post("/projects", { title: "Kitchen", summary: "refaire cuisine" }));
		assert.equal(created.status, 204);
		const where = created.headers.get("hx-redirect") ?? "";
		const id = Number(/^\/projects\/(\d+)$/.exec(where)?.[1]);
		assert.ok(id > 0, `the new project's page: ${where}`);

		// The summary the person wrote is tidied in the background, theirs kept beside it to say it was.
		await until(async () => {
			const note = (await agent.as(OWNER).notes.read()).notes.find((candidate) => candidate.id === id);
			return note?.summaryYours === "refaire cuisine";
		}, "tidying the summary");
		const note = (await agent.as(OWNER).notes.read()).notes.find((candidate) => candidate.id === id);
		assert.equal(note?.summary, "Dev summary: refaire cuisine");
		assert.equal(note?.project, true);

		const pageHtml = await (await app.fetch(new Request(`http://localhost/projects/${id}`))).text();
		// New conversation is beside its name, the one way to start one: the empty list only says there are none.
		assert.match(
			pageHtml,
			new RegExp(
				`<div class="library-header"><h1 class="page-title">Kitchen<button[^>]*>.*?</button></h1><a class="btn" data-size="sm" href="/projects/${id}/new"><svg[^>]*>.*?</svg>New conversation</a></div>`,
			),
		);
		const main = await (await app.fetch(new Request(`http://localhost/projects/${id}/main`))).text();
		assert.equal(main.match(/\/new"/g)?.length, 1);
		assert.match(
			main,
			/<h2 id="project-chats-title" class="library-title">Conversations<\/h2><\/header><div class="empty-state">.*?No conversation yet\.<\/p><\/div>/,
		);
		// Its content is wider than a list page's, for its conversations and documents side by side.
		assert.match(pageHtml, /<div id="notes-main" class="mx-auto w-full max-w-4xl px-4 py-6"/);
		assert.match(
			await (await app.fetch(new Request("http://localhost/notes"))).text(),
			/<div id="notes-main" class="mx-auto w-full max-w-3xl px-4 py-6"/,
		);
		assert.doesNotMatch(pageHtml, /Improved by Mamilou/);
		assert.match(pageHtml, new RegExp(`data-project-delete="${id}" data-title="Kitchen"`));
		assert.match(pageHtml, /<form id="project-delete-form" class="form grid gap-3">/, "the page's one dialog asks");
		assert.match(pageHtml, new RegExp(`hx-post="/projects/${id}/archive" hx-target="#notes-main"`));
		// The top of its note, empty yet, in a card whose title and foot open it in the panel, and which says no change
		// before there is text.
		assert.match(
			main,
			new RegExp(
				`<section class="note-excerpt project-note" data-note-row="${id}" aria-labelledby="project-note-title"><header class="note-excerpt-header"><svg[^>]*>.*?</svg><a id="project-note-title" href="/notes/${id}">Project note</a></header><p class="note-excerpt-empty">[^<]*keeps here what she learns about the project[^<]*</p><a class="project-note-read" href="/notes/${id}">Read and correct the note</a></section>`,
			),
		);
		// Once it has some, the card says who changed it last: the person, by name, for a change made on a page.
		await agent.as(OWNER).notes.edit({ note: `#${id}`, append: "- [ ] Pick the tiles" });
		assert.match(
			await (await app.fetch(new Request(`http://localhost/projects/${id}/main`))).text(),
			/<span class="project-note-changed">Updated by Me · [^<]+<\/span><\/header><div class="project-note-body md">/,
		);
		assert.match(pageHtml, /<div class="panel-pane" data-panel-note="true">/);
		assert.doesNotMatch(pageHtml, /data-library-upload/, "no library without a sandbox");
		// Its note links the project, and has no Archive or Delete: the project's page deletes it.
		const notePage = await (await app.fetch(new Request(`http://localhost/notes/${id}/panel`))).text();
		assert.match(notePage, new RegExp(`<a href="/projects/${id}">Open the project</a>`));
		assert.doesNotMatch(notePage, new RegExp(`hx-post="/notes/${id}/(archive|trash)"`));
		await assert.rejects(
			agent.as(OWNER).notes.edit({ note: `#${id}`, state: "archived" }),
			(error: unknown) => error instanceof NoteError,
		);

		// A chat started from the project's draft page belongs to it.
		const draft = await (await app.fetch(new Request(`http://localhost/projects/${id}/new`))).text();
		assert.match(draft, /In Kitchen/);
		// The sidebar marks the project's row there, as in one of its conversations.
		assert.match(
			draft,
			new RegExp(
				`<details id="projects-fold" class="project-fold" open="">.*<a href="/projects/${id}" aria-current="true"`,
				"s",
			),
		);
		const started = await app.fetch(
			post("/new/messages", { text: "what is left to do?", requestId: "project-chat-1", project: String(id) }),
		);
		chat = Number(/^\/c\/(\d+)$/.exec(started.headers.get("hx-redirect") ?? "")?.[1]);
		assert.ok(chat > 0);
		// A row's action answers with the list, whose rows say the project they are in, for the page to mark it.
		const fromDraft = await app.fetch(post(`/c/${chat}/project`, { project: String(id) }, `/projects/${id}/new`));
		const list = await fromDraft.text();
		assert.match(list, new RegExp(`<li data-thread="true"[^>]* data-project="${id}"><a href="/c/${chat}"`));
		assert.doesNotMatch(list, /aria-current/);
		assert.deepEqual((await agent.as(OWNER).list("en")).find((summary) => summary.id === chat)?.project, {
			id,
			title: "Kitchen",
			family: false,
		});
		assert.match(
			await (await app.fetch(new Request(`http://localhost/projects/${id}/main`))).text(),
			new RegExp(
				`<h2 id="project-chats-title" class="library-title">Conversations<span class="badge" data-variant="secondary">1</span></h2></header><ul class="project-chats"><li><a href="/c/${chat}"><span class="project-chat-title">`,
			),
			"with one, the list counts it",
		);
		const chatHtml = await (await app.fetch(new Request(`http://localhost/c/${chat}`))).text();
		assert.match(
			chatHtml,
			new RegExp(
				`<a class="thread-heading-project" href="/projects/${id}"><svg[\\s\\S]*?<span class="truncate">Kitchen</span></a>`,
			),
		);
		assert.doesNotMatch(chatHtml, /thread-project"/, "the sidebar's row has no project after its title");
		// The sidebar's Projects fold is open here, the project's row marked but not lit, since this conversation is among
		// its own: the conversation's row is the lit one.
		assert.match(
			chatHtml,
			new RegExp(
				`<details id="projects-fold" class="project-fold" open="">.*<a href="/projects/${id}" aria-current="true" title="Kitchen" data-hold="true">.*<a href="/c/${chat}" aria-current="page"`,
				"s",
			),
		);
		assert.match(chatHtml, new RegExp(`class="panel-item" href="/projects/${id}"`), "its panel links its project");
		assert.match(chatHtml, new RegExp(`data-project-pick="${chat}" data-project-current="${id}"`));
		assert.match(chatHtml, /Move to another project…/);
		assert.match(chatHtml, /Remove from the project/);
		assert.match(chatHtml, /<div role="option" data-value="\d+">/, "the dialog's combobox offers the projects");

		// Moved out, it belongs to none.
		const moved = await app.fetch(post(`/c/${chat}/project`, { project: "" }, `/c/${chat}`));
		assert.equal(moved.status, 200);
		assert.equal((await agent.as(OWNER).list("en")).find((summary) => summary.id === chat)?.project, undefined);

		// A project is never merged.
		await assert.rejects(
			agent.as(OWNER).notes.edit({ note: `#${id}`, mergeInto: "You" }),
			(error: unknown) => error instanceof NoteError,
		);

		// Archived from its page, it leaves the sidebar, where no archived project shows, and the projects a
		// conversation can be added to; its page says so, and starts no chat.
		const archived = await app.fetch(post(`/projects/${id}/archive`, {}, `/projects/${id}`));
		assert.equal(archived.status, 200);
		const archivedPage = await archived.text();
		assert.match(archivedPage, /This project is archived/);
		assert.doesNotMatch(archivedPage, /href="\/projects\/\d+\/new"/);
		assert.equal(
			(await agent.as(OWNER).notes.read()).notes.find((candidate) => candidate.id === id)?.state,
			"archived",
		);
		const sidebar = await (await app.fetch(new Request(`http://localhost/c/${chat}`))).text();
		assert.doesNotMatch(sidebar, new RegExp(`<a href="/projects/${id}"[^>]*data-hold`));
		assert.doesNotMatch(sidebar, /projects-archived|\/unarchive"/, "the sidebar has no archived projects");
		assert.doesNotMatch(sidebar, new RegExp(`<div role="option" data-value="${id}">`));
		await assert.rejects(
			agent.as(OWNER).notes.edit({ note: `#${id}`, state: "active" }),
			(error: unknown) => error instanceof NoteError,
			"only the project's page brings it back",
		);
		// The Projects page folds it with the archived ones, and its tile's menu brings it back: the answer is the
		// page's content, with the project among the active ones again, and the sidebar has it again.
		const projectsPage = await (await app.fetch(new Request("http://localhost/projects"))).text();
		assert.match(
			projectsPage,
			new RegExp(`<details id="projects-archived" class="notes-fold">.*href="/projects/${id}"`, "s"),
		);
		assert.match(projectsPage, new RegExp(`hx-post="/projects/${id}/unarchive">`));
		const back = await app.fetch(post(`/projects/${id}/unarchive`, {}, "/projects"));
		const backPage = await back.text();
		assert.match(backPage, new RegExp(`^<div class="flex flex-col gap-6">.*?href="/projects/${id}"`, "s"));
		assert.doesNotMatch(backPage, /projects-archived/);
		assert.match(
			await (await app.fetch(new Request(`http://localhost/c/${chat}`))).text(),
			new RegExp(`<a href="/projects/${id}"[^>]*data-hold`),
		);
		// Archived from its row's menu, the answer is the sidebar's list, without it.
		const fromRow = await app.fetch(
			new Request(`http://localhost/projects/${id}/archive`, {
				method: "POST",
				headers: { "hx-request": "true", "hx-current-url": `http://localhost/c/${chat}`, "hx-target": "threads" },
			}),
		);
		const rowAnswer = await fromRow.text();
		assert.match(rowAnswer, /^<div class="thread-list[^"]*">/);
		assert.doesNotMatch(rowAnswer, new RegExp(`<a href="/projects/${id}"[^>]*data-hold`));
		await app.fetch(post(`/projects/${id}/unarchive`, {}, "/projects"));

		// Deleted keeping its note: the note stays a topic note, its conversations leave it, and its page is gone.
		await app.fetch(post(`/c/${chat}/project`, { project: String(id) }, `/c/${chat}`));
		const removed = await app.fetch(post(`/projects/${id}/delete`, { note: "keep" }, `/projects/${id}`));
		assert.equal(removed.status, 204);
		assert.equal(removed.headers.get("hx-redirect"), "/");
		const kept = (await agent.as(OWNER).notes.read()).notes.find((candidate) => candidate.id === id);
		assert.equal(kept?.state, "active");
		assert.equal(kept?.project, undefined);
		assert.equal((await agent.as(OWNER).list("en")).find((summary) => summary.id === chat)?.project, undefined);
		assert.equal((await app.fetch(new Request(`http://localhost/projects/${id}`))).status, 404);
		assert.equal((await app.fetch(new Request(`http://localhost/projects/${id}/new`))).status, 404);

		// Deleted with its note: the note goes to the trash.
		const blank = await app.fetch(post("/projects", { title: "   ", summary: "" }));
		assert.equal(blank.status, 409, "a name of spaces is no name");
		assert.equal(await blank.text(), "Give it a name.");
		const other = await app.fetch(post("/projects", { title: "Garden", summary: "" }));
		const second = Number(/(\d+)$/.exec(other.headers.get("hx-redirect") ?? "")?.[1]);
		await app.fetch(post(`/projects/${second}/delete`, { note: "trash" }, `/projects/${second}`));
		assert.equal(
			(await agent.as(OWNER).notes.read()).notes.find((candidate) => candidate.id === second)?.state,
			"trashed",
		);

		// Without a library there is nothing to allow: a request card that is not open takes no answer.
		const grant = await app.fetch(post(`/c/${chat}/grants`, { call: "no-such-call", decision: "allow" }));
		assert.equal(grant.status, 409);
	} finally {
		await (await agent.as(OWNER).get(chat as never))?.abort(context);
		await agent.close();
	}
});

test("the Projects page tiles the active projects, latest first, folds the archived ones, and the sidebar's Projects row unfolds the active ones", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	const page = async (path: string) => (await app.fetch(new Request(`http://localhost${path}`))).text();
	const create = async (title: string) =>
		Number(
			/(\d+)$/.exec((await app.fetch(post("/projects", { title, summary: "" }))).headers.get("hx-redirect") ?? "")?.[1],
		);
	let chat = 0;
	try {
		// New project sits beside the page's title; with none yet, the page says what a project is for. The sidebar marks
		// the Projects row as the page open, a link with nothing to unfold.
		const empty = await page("/projects");
		assert.match(
			empty,
			/<div class="library-header"><h1 class="page-title">Projects<\/h1><button class="btn" data-variant="outline" data-size="sm" type="button" data-new-project="">.*?New project<\/button><\/div><p class="page-lead">A place for each long effort/,
		);
		assert.match(empty, /<div class="empty-state">.*?No project yet\./s);
		assert.match(empty, /<div class="thread-list px-2 pb-2"><ul><li><a href="\/projects" aria-current="page">/);

		const garden = await create("Garden");
		const trip = await create("Trip");
		const old = await create("Old plans");
		await app.fetch(post(`/projects/${old}/archive`, {}, `/projects/${old}`));
		await app.fetch(post(`/projects/${garden}/archive`, {}, `/projects/${garden}`));
		await app.fetch(post(`/projects/${trip}/archive`, {}, `/projects/${trip}`));
		// With every project archived, the page says nothing of having none: it folds them.
		const allArchived = await page("/projects/main");
		assert.doesNotMatch(allArchived, /No project yet|app-tiles" aria-label/);
		assert.match(allArchived, /Archived \(3\)/);
		await app.fetch(post(`/projects/${garden}/unarchive`, {}, "/projects"));
		await app.fetch(post(`/projects/${trip}/unarchive`, {}, "/projects"));
		const started = await app.fetch(
			post("/new/messages", { text: "pack list", requestId: "projects-page-1", project: String(trip) }),
		);
		chat = Number(/^\/c\/(\d+)$/.exec(started.headers.get("hx-redirect") ?? "")?.[1]);

		// Active tiles, the one written in most recently first, each with how many conversations it has; the archived
		// one only in its fold, by name.
		const full = await page("/projects");
		const [active = "", archived = ""] = full.split('<details id="projects-archived"');
		const tiles = [...active.matchAll(/<a class="app-tile-link" href="\/projects\/(\d+)">/g)].map((m) => Number(m[1]));
		assert.deepEqual(tiles, [trip, garden]);
		assert.match(
			active,
			/<ul class="app-tiles" aria-label="Projects"><li class="app-tile"/,
			"with no heading over them",
		);
		// The summary, tidied in the background, may or may not be there yet.
		const line = (title: string) =>
			new RegExp(
				`${title}</a>(?:<p class="app-tile-description">[^<]*</p>)?<p class="app-tile-address">([^<]*)</p>`,
			).exec(active)?.[1];
		assert.match(line("Trip") ?? "", /^1 conversation · \d/);
		assert.equal(line("Garden"), "No conversation yet.");
		assert.match(archived, /^ class="notes-fold"><summary>.*?Archived \(1\).*?href="\/projects\/\d+">Old plans<\/a>/s);
		assert.match(archived, new RegExp(`hx-post="/projects/${old}/unarchive">`));
		assert.doesNotMatch(active, /Old plans/);
		// Its tiles' menus answer with the page's content, inherited from where it is morphed in.
		assert.match(active, new RegExp(`hx-post="/projects/${garden}/archive">`));

		// The sidebar's Projects row unfolds the active projects only: closed on the Projects page, which it marks, and
		// open on a conversation in one of them.
		assert.match(
			full,
			/<details id="projects-fold" class="project-fold"><summary data-active="true"><svg[^>]*>.*?<\/svg><a class="project-fold-name" href="\/projects" aria-current="page">Projects<\/a><\/summary>/,
		);
		const sidebar = /<div id="threads"[^>]*>(.*?)<footer/s.exec(full)?.[1] ?? "";
		assert.match(
			sidebar,
			new RegExp(`<a href="/projects/${trip}"[^>]*data-hold.*<a href="/projects/${garden}"[^>]*data-hold`, "s"),
		);
		assert.doesNotMatch(sidebar, new RegExp(`/projects/${old}"`));
		assert.match(await page(`/c/${chat}`), /<details id="projects-fold" class="project-fold" open="">/);

		// Given to the family from its tile, the answer is the page again, with the tile marked as the family's.
		const shared = await (await app.fetch(post(`/notes/${garden}/share`, {}, "/projects"))).text();
		assert.match(
			shared,
			/Garden<\/a>(?:<p class="app-tile-description">[^<]*<\/p>)?<p class="app-tile-address">The family&#39;s · No conversation yet\.<\/p>/,
		);
		// Deleted from its tile, the dialog's answer is the sidebar's list, for the page to mark its open row.
		const removed = await app.fetch(
			new Request(`http://localhost/projects/${garden}/delete`, {
				method: "POST",
				headers: { "hx-request": "true", "hx-current-url": "http://localhost/projects", "hx-target": "threads" },
				body: new URLSearchParams({ note: "keep" }),
			}),
		);
		const list = await removed.text();
		assert.match(list, /^<div class="thread-list[^"]*">.*href="\/projects"/s);
		assert.doesNotMatch(list, new RegExp(`href="/projects/${garden}"`));
		assert.doesNotMatch(await page("/projects/main"), new RegExp(`href="/projects/${garden}"`));
	} finally {
		await (await agent.as(OWNER).get(chat as never))?.abort(context);
		await agent.close();
	}
});

test("a change to a project deleted meanwhile from another page answers with what is left, and deleting it again is done", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	try {
		const created = await app.fetch(post("/projects", { title: "Attic", summary: "" }));
		const id = Number(/(\d+)$/.exec(created.headers.get("hx-redirect") ?? "")?.[1]);
		await agent.as(OWNER).projects.remove(id, false);

		const fromPage = await app.fetch(post(`/projects/${id}/archive`, {}, `/projects/${id}`));
		assert.equal(fromPage.headers.get("hx-redirect"), "/", "its page is no more");
		assert.equal(fromPage.headers.get("hx-trigger"), "page-gone", "which the reader is told");
		// From its tile, or its row in the sidebar's list, even on its own page: the answer is why alone.
		for (const [from, target] of [["/projects"], ["/", "threads"], [`/projects/${id}`, "threads"]] as const) {
			const refused = await app.fetch(post(`/projects/${id}/archive`, {}, from, target));
			assert.deepEqual(
				[refused.status, refused.headers.get("app-reason"), await refused.text()],
				[409, "1", "Couldn't save this change. This project is no longer there."],
			);
		}

		const again = await app.fetch(post(`/projects/${id}/delete`, { note: "keep" }, `/projects/${id}`, "threads"));
		assert.deepEqual([again.headers.get("hx-redirect"), again.headers.get("hx-trigger")], ["/", null]);
		const elsewhere = await app.fetch(post(`/projects/${id}/delete`, { note: "trash" }, "/projects", "threads"));
		assert.match(await elsewhere.text(), /^<div class="thread-list/);
		assert.equal(
			(await agent.as(OWNER).notes.read()).notes.find((note) => note.id === id)?.state,
			"active",
			"the note the first deletion kept stays",
		);
	} finally {
		await agent.close();
	}
});

test("older notes are read with Household as Family, and You and every topic as the owner's; threads as each person's", () => {
	const notes = { next: 3, notes: [], erasures: 0 };
	assert.deepEqual(Notes.definition.migrate?.(notes, 2), notes);
	// Household keeps its text and its id, and its old name as another, which a conversation that still says it finds.
	const family = initialNotes().notes[0];
	assert.ok(family !== undefined);
	const you = { ...family, id: 1, special: "you", title: "You", body: "- Prefers short answers" };
	const household = { ...family, id: 2, special: "household", title: "Household", body: "- Marie can't eat nuts" };
	const topic = { ...family, id: 3, special: undefined, title: "Films", aliases: [] };
	const read = Notes.definition.migrate?.({ next: 4, notes: [you, household, topic], erasures: 0 } as never, 3) as {
		notes: { special?: string; title: string; aliases: string[]; body: string; owner?: string }[];
	};
	// You is a topic note of the owner's, under their name and still answering to You; Family is the family's.
	assert.deepEqual(
		read.notes.map((note) => [note.special, note.title, note.aliases, note.owner]),
		[
			[undefined, "Me", ["You"], "me@localhost"],
			["family", "Family", ["Household"], undefined],
			[undefined, "Films", [], "me@localhost"],
		],
	);
	assert.equal(read.notes[0]?.body, "- Prefers short answers");
	assert.equal(read.notes[1]?.body, "- Marie can't eat nuts");
	assert.equal(findNote(read as never, "Household")?.special, "family");
	assert.equal(findNote(read as never, "You")?.title, "Me");
	// An empty You goes.
	const empty = Notes.definition.migrate?.(
		{ next: 4, notes: [{ ...you, body: "" }, household], erasures: 0 } as never,
		4,
	) as {
		notes: unknown[];
	};
	assert.equal(empty.notes.length, 1);
	const history = NoteHistory.definition.migrate?.(
		{
			versions: [
				{ by: household.created, note: household },
				{ by: you.created, note: you },
			],
			erasures: 0,
		},
		3,
	) as {
		versions: { note: { special?: string; owner?: string } }[];
	};
	assert.equal(history.versions[0]?.note.special, "family");
	assert.equal(history.versions[1]?.note.special, undefined, "an old version of You restores as a topic note");
	assert.deepEqual(Notes.definition.migrate?.(read as never, 5), read, "a version 5 note is as it is");
	// A thread's star and archive were the owner's.
	assert.deepEqual(Thread.definition.migrate?.({ pinned: true, visibility: "visible" }, 1), {
		pinnedBy: ["me@localhost"],
		archivedBy: [],
		visibility: "visible",
	});
});
