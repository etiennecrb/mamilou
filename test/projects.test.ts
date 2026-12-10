// Projects, through the routes on a real agent with the dev model: a project is a page over a note the person makes,
// its summary is tidied in the background, a chat started in it belongs to it and shows it, a conversation moves out of
// it, its note is never merged or trashed while it lasts, only its page archives it and brings it back, and deleting
// it keeps the note or trashes it.
// Without a sandbox there is no library, and a request card that is not open takes no answer. Household, renamed Family,
// is read as Family from what an earlier version stored.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-projects-"));
process.env.MODEL = "faux/faux-1";
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");

/** Every request in these tests is the owner's, as without Cloudflare Access. */
const OWNER = "me@localhost";

const { createApp } = await import("../src/server/app.tsx");
const { NoteError, NoteHistory, Notes, findNote } = await import("../src/agent/notes.ts");
const { initialNotes } = await import("../src/agent/note-model.ts");
const { Thread } = await import("../src/agent/threads.ts");

const post = (path: string, values: Record<string, string>, from?: string) =>
	new Request(`http://localhost${path}`, {
		method: "POST",
		headers: { "hx-request": "true", ...(from === undefined ? {} : { "hx-current-url": `http://localhost${from}` }) },
		body: new URLSearchParams(values),
	});

/** Waits for `check` to hold, for at most 10 s. */
async function until(check: () => Promise<boolean>, what: string) {
	const deadline = Date.now() + 10_000;
	while (!(await check())) {
		assert.ok(Date.now() < deadline, `${what} did not happen within 10 s`);
		await sleep(50);
	}
}

test("a document added to the library by a hash no longer stored is refused with the library's reason", async () => {
	const { LibraryError } = await import("../src/agent/library.ts");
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
		assert.match(
			pageHtml,
			/<h2 id="project-chats-title" class="library-title">Conversations<\/h2><\/header><div class="empty-state">.*?<a class="btn" data-variant="outline" data-size="sm" href="\/projects\/\d+\/new">.*?Start a conversation<\/a>/,
			"with none yet, the empty list starts the first",
		);
		assert.doesNotMatch(pageHtml, /Improved by Mamilou/);
		assert.match(pageHtml, new RegExp(`data-project-delete="${id}" data-title="Kitchen"`));
		assert.match(pageHtml, /<form id="project-delete-form" class="form grid gap-3">/, "the page's one dialog asks");
		assert.match(pageHtml, new RegExp(`hx-post="/projects/${id}/archive" hx-target="#notes-main"`));
		assert.match(
			pageHtml,
			new RegExp(`href="/notes/${id}"><svg[^>]*>.*?</svg>Edit</a>`),
			"its note opens in the panel",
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
		const draft = await app.fetch(new Request(`http://localhost/projects/${id}/new`));
		assert.match(await draft.text(), /In Kitchen/);
		const started = await app.fetch(
			post("/new/messages", { text: "what is left to do?", requestId: "project-chat-1", project: String(id) }),
		);
		chat = Number(/^\/c\/(\d+)$/.exec(started.headers.get("hx-redirect") ?? "")?.[1]);
		assert.ok(chat > 0);
		assert.deepEqual((await agent.as(OWNER).list("en")).find((summary) => summary.id === chat)?.project, {
			id,
			title: "Kitchen",
			family: false,
		});
		assert.match(
			await (await app.fetch(new Request(`http://localhost/projects/${id}`))).text(),
			/<h2 id="project-chats-title" class="library-title">Conversations<\/h2><a class="btn" data-variant="outline" data-size="sm" href="\/projects\/\d+\/new">.*?New conversation<\/a>/,
			"with one, the next starts from the Conversations heading",
		);
		const chatHtml = await (await app.fetch(new Request(`http://localhost/c/${chat}`))).text();
		assert.match(
			chatHtml,
			new RegExp(
				`<a class="thread-heading-project" href="/projects/${id}"><svg[\\s\\S]*?<span class="truncate">Kitchen</span></a>`,
			),
		);
		assert.doesNotMatch(chatHtml, /thread-project"/, "the sidebar's row has no project after its title");
		// The sidebar's project unfolds to its conversations, open here since this one is among them.
		assert.match(
			chatHtml,
			new RegExp(
				`<details id="project-fold-${id}" class="project-fold" open="">.*href="/c/${chat}" aria-current="page"`,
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

		// Archived from its page, it leaves the sidebar's projects for their archived fold, and the projects a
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
		assert.doesNotMatch(sidebar, new RegExp(`id="project-fold-${id}"`));
		assert.match(
			sidebar,
			new RegExp(`<details id="projects-archived" class="project-fold">.*href="/projects/${id}"`, "s"),
		);
		assert.match(sidebar, new RegExp(`hx-post="/projects/${id}/unarchive" hx-target="#threads"`));
		assert.doesNotMatch(sidebar, new RegExp(`<div role="option" data-value="${id}">`));
		await assert.rejects(
			agent.as(OWNER).notes.edit({ note: `#${id}`, state: "active" }),
			(error: unknown) => error instanceof NoteError,
			"only the project's page brings it back",
		);
		// Brought back from its row's menu, the answer is the sidebar's list, with the project in it again.
		const back = await app.fetch(
			new Request(`http://localhost/projects/${id}/unarchive`, {
				method: "POST",
				headers: { "hx-request": "true", "hx-current-url": `http://localhost/c/${chat}`, "hx-target": "threads" },
			}),
		);
		assert.match(await back.text(), new RegExp(`^<div class="thread-list[^"]*">.*id="project-fold-${id}"`, "s"));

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
		assert.match(await blank.text(), /needs a title/);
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
