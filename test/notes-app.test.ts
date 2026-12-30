// Notes end to end: the assistant saves what it is told in a chat, the Notes page lists it, the panel shows and
// corrects it, deleting the chat leaves the notes as they are, no longer naming it, and a search reads them without
// opening any. The dev model stands in for a real one.
import "./instance.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { contentText } from "@earendil-works/pi-ai";
import type { ConversationId } from "@earendil-works/pi-durable";
import { context, openAgent } from "../src/agent/agent.ts";
import { viewState } from "../src/extensions/conversations/transcript.ts";
import { NOTE_SEARCH_TOOL } from "../src/extensions/notes/note-model.ts";
import { createApp } from "../src/server/app.tsx";
import { naming, storedRevisions } from "./revisions.ts";

/** Every request in these tests is the owner's, as without Cloudflare Access. */
const OWNER = "me@localhost";

type Agent = Awaited<ReturnType<typeof openAgent>>;

/** Sends a new chat's first message and waits for its answer. */
async function chat(agent: Agent, text: string): Promise<ConversationId> {
	const id = await agent
		.as(OWNER)
		.start({ text, files: [] }, `notes-${text.replaceAll(/\W+/g, "-").slice(0, 40)}`, "en");
	await (await agent.as(OWNER).get(id))?.waitForIdle(context);
	return id;
}

/** A change posted from the note open in the panel, on page `from`: htmx names the panel's region as its target. */
const htmx = (path: string, from: string, body?: Record<string, string>, target = "note-panel") =>
	new Request(`http://localhost${path}`, {
		method: "POST",
		headers: { "hx-request": "true", "hx-current-url": `http://localhost${from}`, "hx-target": target },
		body: new URLSearchParams(body ?? {}),
	});

/** Why a change was refused, as its answer says it, marked for the page to show. */
async function whyOf(answer: Response) {
	assert.equal(answer.headers.get("app-reason"), "1");
	return { status: answer.status, why: await answer.text() };
}

/** A line written in a note that is then deleted for good. */
const SECRET = "Zanzibar-4417 surprise";

test("what a chat saves shows on the Notes page, is corrected in the panel, and stays when the chat is deleted", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	let told = 0 as ConversationId;
	let listed = 0 as ConversationId;
	try {
		told = await chat(agent, "Remember that I prefer short answers");
		listed = await chat(agent, "Please add Dune to my films list");

		const data = await agent.as(OWNER).notes.read();
		const family = data.notes.find((note) => note.special === "family");
		assert.equal(family?.body, "- I prefer short answers");
		assert.deepEqual(family?.conversations, [told]);
		const films = data.notes.find((note) => note.title === "Films list");
		assert.ok(films, "the list was started");
		assert.equal(films.body, "- [ ] Dune");
		assert.deepEqual((await agent.as(OWNER).list("en")).find((summary) => summary.id === told)?.notes, ["Family"]);

		const index = await (await app.fetch(new Request("http://localhost/notes"))).text();
		assert.match(index, /<div id="notes-main"[^>]*hx-target="this"[^>]*data-refresh="\/notes\/main" data-live="notes"/);
		assert.match(
			index,
			/<input id="page-search" type="search" placeholder="Search notes"/,
			"the page searches its notes",
		);
		// Its title, large, with what the page is for, before the search and outside what the stream replaces: the header's
		// small one gives way to it.
		assert.match(index, /<div id="thread-title" class="[^"]* invisible"/);
		assert.match(
			index,
			/<header class="page-head"><h1 class="page-title">Notes<\/h1><p class="page-lead">What Mamilou keeps between conversations\./,
		);
		assert.ok(index.indexOf('class="page-head"') < index.indexOf('id="page-search"'));
		assert.ok(index.indexOf('class="page-head"') < index.indexOf('id="notes-main"'));
		assert.ok(!index.includes("I prefer short answers"), "Family's text is in the panel, not on the page");
		assert.match(
			index,
			new RegExp(
				`<div class="notes-family" data-note-row="${family.id}"[^>]*><a href="/notes/${family.id}">.*?</div><div class="notes-section"><ul class="notes-list"><li class="notes-row" data-note-row="${films.id}"[^>]*><a href="/notes/${films.id}">`,
			),
			"Family is pinned in its card above the other notes",
		);
		assert.match(index, />1 to do · Changed /, "the note's row counts what its checklist has left");
		assert.ok(!index.includes("new-note-dialog"), "Mamilou starts notes; the page has no New");
		assert.match(index, /<a href="\/notes" aria-current="page">/);
		assert.doesNotMatch(index, /data-library-upload/, "the documents have their own page");
		assert.equal((await app.fetch(new Request("http://localhost/library"))).status, 404, "none without a sandbox");
		assert.match(index, /<div class="panel-pane" data-panel-note="true">/, "a note opens in the panel");
		assert.match(
			index,
			/<div class="panel-scroll overflow-x-hidden" data-note-scroll/,
			"which never scrolls sideways to reach a pencil's hidden tooltip",
		);
		assert.match(index, /<div id="note-panel"><\/div>/, "with none open yet");
		assert.match(index, /<div id="view" class="view" data-stream="\/notes\/stream">/, "the panel starts closed");

		// The chat that started the list shows it in its panel, a link that opens it there.
		const conversation = await (await app.fetch(new Request(`http://localhost/c/${listed}`))).text();
		assert.match(conversation, new RegExp(`<a class="panel-item" href="/notes/${films.id}">`));
		assert.match(conversation, /Films list<\/span><span class="panel-item-meta">Edited<\/span>/);
		assert.match(
			conversation,
			/<div class="panel-pane" data-panel-note="true"><header class="panel-header"><button[^>]*data-panel-back/,
		);
		// The panel swaps in the note's region, which follows it over its own stream.
		const region = await app.fetch(new Request(`http://localhost/notes/${films.id}/panel`));
		assert.equal(region.headers.get("cache-control"), "no-store");
		const pane = await region.text();
		assert.match(
			pane,
			new RegExp(
				`^<div id="note-panel" data-note-id="${films.id}" data-stream="/notes/${films.id}/stream" hx-target="this" hx-swap="morph:innerHTML" data-live="note" data-etag="[^"]+">`,
			),
		);
		assert.match(pane, /<header class="note-head"><h3 class="note-title">Films list/);
		assert.match(pane, /<span class="note-whose-chip">Yours<\/span>/);
		assert.match(
			pane,
			new RegExp(`<button type="button" role="menuitem" hx-post="/notes/${films.id}/archive">`),
			"its actions are in its header's menu",
		);
		assert.match(
			pane,
			/<li class="task"><label><input class="input" type="checkbox" name="done"[^>]*><span>Dune<\/span>/,
		);
		const gone = await (await app.fetch(new Request("http://localhost/notes/999/panel"))).text();
		assert.equal(gone, '<div id="note-panel"><p class="panel-empty">This note isn&#39;t there any more.</p></div>');

		// The Notes page's address for a note opens on it in the panel.
		const french = await app.fetch(new Request("http://localhost/notes/2", { headers: { cookie: "lang=fr" } }));
		const page = await french.text();
		assert.match(page, /<div id="view" class="view" [^>]*data-panel="note">/);
		assert.match(page, /<div id="note-panel" data-note-id="2" data-stream="\/notes\/2\/stream"/);
		assert.ok(page.includes("Famille"));
		assert.match(page, new RegExp(`Avant les modifications dans <a href="/c/${told}">`), "a version links its chat");

		// The text's form names the revision it was opened at, and saving answers with the panel's note again.
		const form = await (await app.fetch(new Request(`http://localhost/notes/${films.id}/edit/body`))).text();
		assert.match(form, /<input type="hidden" name="revision" value="1"\/>/);
		// A line only this note holds, which deleting it for good below must not leave in the database file.
		const saved = await app.fetch(
			htmx(`/notes/${films.id}/body`, `/c/${listed}`, { body: `- [x] Dune\n- ${SECRET}`, revision: "1" }),
		);
		assert.equal(saved.status, 200);
		const savedText = await saved.text();
		assert.match(savedText, /<input class="input" type="checkbox" checked name="done"[^>]*><span>Dune<\/span>/);
		assert.match(savedText, /^<div class="notes">/, "the note's view, not a page");
		// A form opened before that change is refused, saying why, rather than undoing it.
		const stale = await app.fetch(
			htmx(`/notes/${films.id}/body`, `/c/${listed}`, { body: "- [ ] Dune\n- [ ] Alien", revision: "1" }),
		);
		assert.match(await stale.text(), /Couldn&#39;t save this change\. This note changed since you opened it\./);
		const refused = await app.fetch(htmx(`/notes/${films.id}/details`, "/notes", { title: "Family", summary: "x" }));
		assert.match(
			await refused.text(),
			/Couldn&#39;t save this change\. “Family” is taken: another note or project has this name\./,
		);
		// The same change from the Notes page's own list answers with the page's content.
		const fromPage = await app.fetch(
			new Request(`http://localhost/notes/${films.id}/archive`, {
				method: "POST",
				headers: { "hx-request": "true", "hx-current-url": "http://localhost/notes", "hx-target": "notes-main" },
			}),
		);
		assert.match(await fromPage.text(), /<details id="notes-archived" class="notes-fold">/);
		await app.fetch(htmx(`/notes/${films.id}/trash`, "/notes"));
		// Deleted for good from its pane, the note closes it.
		const purged = await app.fetch(htmx(`/notes/${films.id}/delete`, "/notes"));
		assert.equal(purged.status, 204);
		assert.equal(purged.headers.get("hx-trigger"), "note-gone");

		for (const id of [told, listed]) {
			const conversation = await agent.as(OWNER).get(id);
			assert.ok(conversation);
			await agent.as(OWNER).remove(conversation);
		}

		const after = await agent.as(OWNER).notes.read();
		const kept = after.notes.find((note) => note.special === "family");
		assert.equal(kept?.body, "- I prefer short answers", "what a deleted chat saved stays");
		assert.deepEqual(kept?.conversations, [], "without naming it");
		assert.equal(
			after.notes.find((note) => note.id === films.id),
			undefined,
			"deleted for good",
		);
		const note = await (await app.fetch(new Request("http://localhost/notes/2/panel"))).text();
		assert.ok(note.includes("Before the changes in a deleted conversation"), "a version no longer links it");
	} finally {
		await agent.close();
	}
	// Nothing stored names the deleted chats, older revisions included, and the app's database overwrote what it
	// dropped, so the note deleted for good is not left in the file.
	const path = join(process.env.DATA_DIR ?? "", "app.sqlite");
	assert.ok(storedRevisions(path).length > 0);
	assert.deepEqual(naming(path, [told, listed]), []);
	for (const file of [path, `${path}-wal`].filter((file) => existsSync(file))) {
		assert.ok(!readFileSync(file).includes(SECRET), file);
	}
});

/** A chip's Undo or Redo, as its button posts it. */
const undo = (path: string, values: Record<string, string>, host = "localhost") =>
	new Request(`http://${host}${path}`, {
		method: "POST",
		headers: { "hx-request": "true" },
		body: new URLSearchParams(values),
	});

test("an answer's change to a note is undone from its chip, done again, and undone after a later change with what came since kept", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	try {
		const me = agent.as(OWNER);
		const id = await chat(agent, "Please add bread to my shopping list");
		const conversation = await me.get(id);
		assert.ok(conversation);
		// A second answer in the same conversation, moments later: its change is a version of its own.
		await me.send(conversation, { text: "Please add milk to my shopping list", files: [] }, "undo-milk", "en");
		await conversation.waitForIdle(context);
		const list = async () => (await me.notes.read()).notes.find((note) => note.title === "Shopping list");
		const note = await list();
		assert.equal(note?.body, "- [ ] bread\n\n- [ ] milk");
		assert.ok(note);
		assert.match(note.changed.turn ?? "", /^\d+:.+/, "an edit names the answer it was made in");
		const path = `/c/${id}/notes/${note.id}/undo`;
		const chips = async () => {
			const page = await (await app.fetch(new Request(`http://localhost/c/${id}`))).text();
			return [
				...page.matchAll(
					/<span class="receipt" id="receipt-[^"]+"(?: data-state="(\w+)")?>.*?<\/a>(?:<button.*?<\/button>)*<\/span>/g,
				),
			];
		};

		// The first answer started the list, which changed since; the second's change is the note as it is.
		let [created, added] = await chips();
		assert.equal(created?.[1], "changed");
		assert.match(
			created?.[0] ?? "",
			/hx-confirm="Undo this change to Shopping list\?" data-confirm-detail="Shopping list changed since\. It goes to the trash/,
		);
		assert.equal(added?.[1], "saved");
		assert.match(added?.[0] ?? "", /Saved to Shopping list<\/span><\/a><button type="button" class="receipt-action"/);
		assert.doesNotMatch(added?.[0] ?? "", /hx-confirm/, "nothing came since: no question");

		const milk = { before: "1", after: "2", seen: String(note.revision) };
		assert.equal((await app.fetch(undo(path, { ...milk, action: "undo" }))).status, 204);
		assert.equal((await list())?.body, "- [ ] bread", "the version from before the answer is back");
		const twice = await app.fetch(undo(path, { ...milk, action: "undo" }));
		assert.equal(twice.status, 409, "a click sent twice finds the note moved");
		assert.equal(await twice.text(), "This note changed meanwhile: look at it again first.");
		[created, added] = await chips();
		assert.equal(added?.[1], "undone");
		assert.match(added?.[0] ?? "", /Undone in Shopping list<\/span><\/a><button[^>]*>Redo<\/button>/);
		assert.equal(created?.[1], "saved", "the list holds what the first answer made again");

		const now = (await list())?.revision ?? 0;
		assert.equal((await app.fetch(undo(path, { ...milk, seen: String(now), action: "redo" }))).status, 204);
		assert.equal((await list())?.body, "- [ ] bread\n\n- [ ] milk", "done again");
		[, added] = await chips();
		assert.equal(added?.[1], "saved");

		// The person adds a line on the page: the second answer's Undo asks first, then takes the line out with it.
		await me.notes.edit({ note: `#${note.id}`, append: "- [ ] eggs" });
		[, added] = await chips();
		assert.equal(added?.[1], "changed");
		assert.match(
			added?.[0] ?? "",
			/data-confirm-detail="Shopping list changed since\. The newer change will be undone too/,
		);
		const later = (await list())?.revision ?? 0;
		assert.equal((await app.fetch(undo(path, { ...milk, seen: String(later), action: "undo" }))).status, 204);
		assert.equal((await list())?.body, "- [ ] bread");
		const versions = await me.notes.versions(note.id);
		assert.ok(
			versions.some((version) => version.note.body.includes("eggs")),
			"the line added since is kept in the history",
		);

		// The first answer's Undo puts the list it started in the trash; Redo brings it back.
		const first = { after: "1", seen: String((await list())?.revision) };
		assert.equal((await app.fetch(undo(path, { ...first, action: "undo" }))).status, 204);
		assert.equal((await list())?.state, "trashed");
		[created] = await chips();
		assert.equal(created?.[1], "undone");
		assert.equal(
			(await app.fetch(undo(path, { ...first, seen: String((await list())?.revision), action: "redo" }))).status,
			204,
		);
		assert.equal((await list())?.state, "active");

		// An edit the conversation did not make, and a request that names no action, are refused.
		const seen = String((await list())?.revision);
		assert.equal((await app.fetch(undo(path, { before: "7", after: "8", seen, action: "undo" }))).status, 403);
		assert.equal((await app.fetch(undo(path, { ...milk, seen }))).status, 400);

		// Shared with the family, the conversation is Marie's to read, but the list stays its owner's: she has no Undo.
		await me.share(id, true);
		const hers = await (await app.fetch(new Request(`http://marie.localhost/c/${id}`))).text();
		assert.match(hers, /Saved to Shopping list/);
		assert.doesNotMatch(hers, /receipt-action/);
		const refused = await app.fetch(undo(path, { ...milk, seen, action: "undo" }, "marie.localhost"));
		assert.equal(refused.status, 403);
		assert.equal((await list())?.revision, Number(seen), "nothing changed");
	} finally {
		await agent.close();
	}
});

test("a note an answer started is given to the family from its chip by its owner alone, once, and nothing else is", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	try {
		const me = agent.as(OWNER);
		const started = await chat(agent, "Please add a rake to my garden list");
		const added = await chat(agent, "Please add seeds to my garden list");
		const noted = await chat(agent, "Remember that I like green tea");
		const camping = await chat(agent, "Please add a tent to my camping list");
		const note = async (title: string) => (await me.notes.read()).notes.find((each) => each.title === title);
		const garden = await note("Garden list");
		assert.ok(garden);
		assert.equal(garden.owner, OWNER, "a private conversation's note is its owner's");
		assert.equal(garden.body, "- [ ] a rake\n\n- [ ] seeds");
		const path = (conversation: ConversationId, id: number) => `/c/${conversation}/notes/${id}/share`;
		const give = (conversation: ConversationId, id: number, seen: number | string, host = "localhost") =>
			app.fetch(undo(path(conversation, id), { seen: String(seen) }, host));
		const offers = async (conversation: ConversationId, id: number, host = "localhost") =>
			(await (await app.fetch(new Request(`http://${host}/c/${conversation}`))).text()).includes(
				`hx-post="${path(conversation, id)}"`,
			);

		// The chip of the answer that started it offers it; the one that only added to it does not.
		assert.ok(await offers(started, garden.id));
		assert.ok(!(await offers(added, garden.id)));
		assert.equal((await give(added, garden.id, garden.revision)).status, 403, "this conversation did not start it");
		// Family was only changed, as notes the family has are: nothing to give.
		assert.equal(
			(await give(noted, 2, (await me.notes.read()).notes.find((each) => each.id === 2)?.revision ?? 0)).status,
			403,
		);
		// Another person does not read the conversation, nor the note once it is shared.
		assert.equal((await give(started, garden.id, garden.revision, "marie.localhost")).status, 404);
		await me.share(started, true);
		assert.ok(!(await offers(started, garden.id, "marie.localhost")));
		assert.equal((await give(started, garden.id, garden.revision, "marie.localhost")).status, 403);
		await me.share(started, false);
		// A chip drawn before the note changed, and a request that names no revision.
		const late = await give(started, garden.id, garden.revision - 1);
		assert.equal(late.status, 409);
		assert.equal(await late.text(), "This note changed meanwhile: look at it again first.");
		assert.equal((await give(started, garden.id, "")).status, 400);
		// A note it started that the person made a project since: given from the project's menu, with its conversations.
		const tent = await note("Camping list");
		assert.ok(tent);
		await me.notes.edit({ note: `#${tent.id}`, project: true });
		const project = await note("Camping list");
		assert.ok(!(await offers(camping, tent.id)));
		assert.equal((await give(camping, tent.id, project?.revision ?? 0)).status, 409);
		assert.equal((await note("Camping list"))?.owner, OWNER, "nothing changed");
		// A note it started that is in the trash, its start undone from the chip.
		const toys = await chat(agent, "Please add a ball to my toys list");
		const box = await note("Toys list");
		assert.ok(box);
		const undoToys = undo(`/c/${toys}/notes/${box.id}/undo`, {
			after: "1",
			seen: String(box.revision),
			action: "undo",
		});
		assert.equal((await app.fetch(undoToys)).status, 204);
		const trashed = await note("Toys list");
		assert.equal(trashed?.state, "trashed");
		assert.ok(!(await offers(toys, box.id)));
		assert.equal((await give(toys, box.id, trashed?.revision ?? 0)).status, 409);
		assert.equal((await note("Toys list"))?.owner, OWNER);
		assert.equal((await note("Garden list"))?.owner, OWNER, "nothing was given on the way");

		// Its owner gives it: the family reads it now, its earlier versions stay theirs, and the chip offers it no more.
		assert.equal((await give(started, garden.id, garden.revision)).status, 204);
		const given = await note("Garden list");
		assert.equal(given?.owner, undefined);
		assert.equal(given?.body, garden.body);
		assert.ok((given?.revision ?? 0) > garden.revision, "a new revision, which sends the transcript again");
		const hers = await (await app.fetch(new Request(`http://marie.localhost/notes/${garden.id}/panel`))).text();
		assert.match(hers, /Garden list/);
		assert.equal((await agent.as("marie@localhost").notes.versions(garden.id)).length, 0);
		assert.ok((await me.notes.versions(garden.id)).length > 0);
		assert.ok(!(await offers(started, garden.id)));
		assert.match(await (await app.fetch(new Request(`http://localhost/c/${started}`))).text(), /Saved to Garden list/);
		assert.equal((await give(started, garden.id, given?.revision ?? 0)).status, 409, "a click sent twice is refused");

		// Its start is no longer undone from that chip, which would take it from everyone; a later answer's change still
		// is.
		const undoes = async (conversation: ConversationId) =>
			(await (await app.fetch(new Request(`http://localhost/c/${conversation}`))).text()).includes(
				`hx-post="/c/${conversation}/notes/${garden.id}/undo"`,
			);
		assert.ok(!(await undoes(started)));
		assert.ok(await undoes(added));
		const seen = String(given?.revision);
		const unstart = await app.fetch(
			undo(`/c/${started}/notes/${garden.id}/undo`, { after: "1", seen, action: "undo" }),
		);
		assert.equal(unstart.status, 409, "a page drawn before it was given cannot do it either");
		assert.match(await unstart.text(), /^This note was given to the family since\. To remove it, move it to the trash/);
		assert.equal((await note("Garden list"))?.state, "active");
		assert.equal(
			(await app.fetch(undo(`/c/${added}/notes/${garden.id}/undo`, { before: "1", after: "2", seen, action: "undo" })))
				.status,
			204,
		);
		const undone = await note("Garden list");
		assert.equal(undone?.body, "- [ ] a rake");
		assert.equal(undone?.owner, undefined, "and it stays the family's");
	} finally {
		await agent.close();
	}
});

/** What a form of the page would post as it is: each named field's value, the text's and the hidden ones among them. */
function fieldsOf(html: string): Record<string, string> {
	const characters: Record<string, string> = { "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">", "&amp;": "&" };
	const unescaped = (text: string) => text.replaceAll(/&[^;]+;/g, (entity) => characters[entity] ?? entity);
	const fields: Record<string, string> = {};
	for (const [input] of html.matchAll(/<input[^>]*>/g)) {
		const name = / name="([^"]*)"/.exec(input)?.[1];
		if (name !== undefined) {
			fields[name] = unescaped(/ value="([^"]*)"/.exec(input)?.[1] ?? "");
		}
	}
	for (const [, name, text] of html.matchAll(/<textarea[^>]* name="([^"]*)"[^>]*>([^<]*)<\/textarea>/g)) {
		fields[name ?? ""] = unescaped(text ?? "");
	}
	return fields;
}

test("saving a note's details changes only the fields that were changed there: a rename keeps the old title as another name, and what an answer changed meanwhile", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	try {
		const me = agent.as(OWNER);
		await me.notes.edit({ note: "Rome, Naples", create: true, summary: "A trip south." });
		const trip = async () => (await me.notes.read()).notes.find((note) => note.summary.startsWith("A trip"));
		const id = (await trip())?.id;
		assert.ok(id !== undefined);
		const open = async (path = `/notes/${id}/edit/details`) =>
			fieldsOf(await (await app.fetch(new Request(`http://localhost${path}`))).text());

		const opened = await open();
		assert.equal(opened.title, "Rome, Naples");
		// Mamilou changes the summary while the form is open.
		await me.notes.edit({ note: `#${id}`, summary: "A trip south, in May." });
		const saved = await app.fetch(htmx(`/notes/${id}/details`, "/notes", { ...opened, title: "Italy" }));
		assert.equal(saved.status, 200);
		assert.equal((await trip())?.title, "Italy");
		assert.deepEqual((await trip())?.aliases, ["Rome, Naples"], "its old title stays another name, comma and all");
		assert.equal((await trip())?.summary, "A trip south, in May.", "a summary not touched is not written back");

		// The names changed with the title: those typed, and the title it had.
		await app.fetch(
			htmx(`/notes/${id}/details`, "/notes", { ...(await open()), title: "Italia", aliases: "South, Boot" }),
		);
		assert.deepEqual((await trip())?.aliases, ["South", "Boot", "Italy"]);
		// Taken out, a name goes.
		await app.fetch(htmx(`/notes/${id}/details`, "/notes", { ...(await open()), aliases: "" }));
		assert.deepEqual((await trip())?.aliases, []);

		// A project's form does the same.
		const project = await me.projects.create("Garden", "What we grow.");
		const form = await open(`/projects/${project}/edit/details`);
		await me.notes.edit({ note: `#${project}`, summary: "What we grow, by month." });
		await app.fetch(htmx(`/projects/${project}/details`, `/projects/${project}`, { ...form, title: "Kitchen garden" }));
		const garden = (await me.notes.read()).notes.find((note) => note.id === project);
		assert.equal(garden?.title, "Kitchen garden");
		assert.equal(garden?.summary, "What we grow, by month.");
	} finally {
		await agent.close();
	}
});

test("a save the notes refuse answers with the form as it was typed, saying why", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	try {
		const me = agent.as(OWNER);
		await me.notes.edit({ note: "Books", create: true, summary: "To read.", text: "- [ ] Emma" });
		const id = (await me.notes.read()).notes.find((note) => note.title === "Books")?.id;
		const project = await me.projects.create("Attic", "Empty it.");
		assert.ok(id !== undefined);
		const save = async (path: string, from: string, fields: Record<string, string>, region: string) => {
			const answer = await app.fetch(htmx(path, from, fields));
			assert.equal(answer.status, 200);
			assert.equal(answer.headers.get("hx-retarget"), region, "the form alone is replaced");
			assert.equal(answer.headers.get("hx-reswap"), "outerHTML");
			return await answer.text();
		};

		// The text, once the note changed: what was typed, still from the revision it was opened at, so saving it again
		// cannot undo that change either, though its form marked no text, as one opened before the forms did.
		await me.notes.edit({ note: `#${id}`, append: "- [ ] Persuasion" });
		const text = await save(
			`/notes/${id}/body`,
			"/notes",
			{ body: "- [x] Emma, <twice>", revision: "1" },
			"#note-body",
		);
		assert.match(text, /^<div id="note-body" class="note-body"><form class="grid gap-2" data-note-form/);
		assert.match(text, /role="alert"><section>Couldn&#39;t save this change\. This note changed since you opened it\./);
		assert.deepEqual(fieldsOf(text), { revision: "1", "was-body": "", body: "- [x] Emma, <twice>" });

		// The details, with what they were opened with too.
		const opened = { "was-title": "Books", "was-summary": "To read.", "was-aliases": "" };
		const typed = { title: "Attic", summary: "To read this year.", aliases: "Novels" };
		const details = await save(`/notes/${id}/details`, "/notes", { ...opened, ...typed }, "#note-details");
		assert.match(details, /^<section id="note-details"><form class="form notes-form" data-note-form/);
		assert.match(
			details,
			/role="alert"><section>Couldn&#39;t save this change\. “Attic” is taken: another note or project has this name\./,
		);
		assert.deepEqual(fieldsOf(details), { ...opened, ...typed });

		const named = { "was-title": "Attic", "was-summary": "Empty it.", title: "Books", summary: "Empty it by June." };
		const page = `/projects/${project}`;
		const about = await save(`${page}/details`, page, named, "#project-details");
		assert.match(about, /^<section id="project-details"><form class="form notes-form" data-note-form/);
		assert.match(
			about,
			/role="alert"><section>Couldn&#39;t save this change\. “Books” is taken: another note or project has this name\./,
		);
		assert.deepEqual(fieldsOf(about), named);

		// A note moved to the trash meanwhile has no form any more: the answer is why alone, and the one that sent it
		// stays, with what was typed.
		await me.notes.edit({ note: `#${id}`, state: "trashed" });
		const trashed = await app.fetch(htmx(`/notes/${id}/details`, "/notes", { ...opened, ...typed, title: "Novels" }));
		assert.deepEqual(await whyOf(trashed), {
			status: 409,
			why: "Couldn't save this change. This note is in the trash: restore it first.",
		});
	} finally {
		await agent.close();
	}
});

test("a change refused answers with why alone, wherever it was made, never with a page's content that a live update redraws", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	try {
		const project = await agent.as(OWNER).projects.create("Cellar", "Tidy it.");
		const refused = {
			"/notes/999/archive": "Couldn't save this change. This note isn't there any more.",
			"/notes/999/files/1/remove": "Nothing changed. These documents are no longer there.",
			"/scheduled/999/pause": "That couldn't be done. This scheduled task is no longer there.",
		};
		const pages = ["/notes", "/projects", `/projects/${project}`, "/scheduled", "/library", "/c/1"];
		for (const [change, why] of Object.entries(refused)) {
			for (const page of pages) {
				for (const target of ["notes-main", "note-panel", "threads"]) {
					const answer = await app.fetch(htmx(change, page, {}, target));
					assert.deepEqual(await whyOf(answer), { status: 409, why }, `${change} from ${target} of ${page}`);
				}
			}
		}
	} finally {
		await agent.close();
	}
});

test("a note's text is saved from a form opened before its title changed, and refused once its text did", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	try {
		const { notes } = agent.as(OWNER);
		await notes.edit({ note: "Plants", create: true, summary: "To water.", text: "- [ ] Fern\n- [ ] Élodée" });
		const plants = async () => (await notes.read()).notes.find((note) => note.summary === "To water.");
		const id = (await plants())?.id;
		assert.ok(id !== undefined);
		const opened = async () =>
			fieldsOf(await (await app.fetch(new Request(`http://localhost/notes/${id}/edit/body`))).text());
		const save = async (fields: Record<string, string>) =>
			(await app.fetch(htmx(`/notes/${id}/body`, "/notes", fields))).text();

		const form = await opened();
		await notes.edit({ note: `#${id}`, title: "House plants" });
		assert.match(await save({ ...form, body: "- [ ] Fern\n- [ ] Ivy" }), /<span>Ivy<\/span>/);
		assert.equal((await plants())?.body, "- [ ] Fern\n- [ ] Ivy");
		assert.equal((await plants())?.title, "House plants");

		// Its text changed too, however little: refused, and again from the form as it was typed.
		const late = await opened();
		await notes.edit({ note: `#${id}`, title: "Plants", replace: [{ old: "Ivy", new: "ivy" }] });
		const refused = await save({ ...late, body: "- [ ] Cactus" });
		assert.match(refused, /Couldn&#39;t save this change\. This note changed since you opened it\./);
		assert.match(
			await save(fieldsOf(refused)),
			/Couldn&#39;t save this change\. This note changed since you opened it\./,
		);
		assert.equal((await plants())?.body, "- [ ] Fern\n- [ ] ivy");
	} finally {
		await agent.close();
	}
});

test("the Notes routes refuse what is not theirs: an unknown note, and a write without htmx", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	try {
		assert.equal((await app.fetch(new Request("http://localhost/notes/999"))).status, 404);
		assert.equal((await app.fetch(new Request("http://localhost/notes/999/main"))).status, 404);
		assert.equal(
			(await app.fetch(new Request("http://localhost/notes/2/edit/details"))).status,
			404,
			"Family keeps its name",
		);
		const plain = new Request("http://localhost/notes/2/body", {
			method: "POST",
			body: new URLSearchParams({ body: "x", revision: "1" }),
		});
		assert.equal((await app.fetch(plain)).status, 400);
		// The language switch comes back to the Notes page, on the note open there.
		const back = await app.fetch(new Request("http://localhost/lang/fr?next=%2Fnotes%2F2"));
		assert.equal(back.headers.get("location"), "/notes/2");
	} finally {
		await agent.close();
	}
});

test("told to search the notes, the dev model searches them without a card, and a note found is not one the chat read", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	try {
		await chat(agent, "Please add a harmonica to my music list");
		const searched = await chat(agent, "Search notes for harmonica");
		const conversation = await agent.as(OWNER).get(searched);
		assert.ok(conversation);
		const view = await viewState(conversation, context);
		try {
			const messages = view.value.entries.flatMap((entry) => entry.model ?? []);
			const result = messages.find((message) => message.role === "toolResult");
			assert.ok(result?.role === "toolResult");
			assert.equal(result.toolName, NOTE_SEARCH_TOOL);
			assert.equal(result.isError, false, "it starts Always: no card held it");
			assert.deepEqual(result.details, undefined);
			const answer = messages.findLast((message) => message.role === "assistant");
			assert.ok(answer?.role === "assistant");
			assert.match(
				contentText(answer.content),
				/^In your notes:\n\n1 matching line\(s\) in 1 note\(s\)\.[^\n]*\n# Music list \(#\d+\)\n1: - \[ \] a harmonica$/,
			);
		} finally {
			view.dispose();
		}
		assert.deepEqual((await agent.as(OWNER).list("en")).find((summary) => summary.id === searched)?.notes, []);
		const page = await (await app.fetch(new Request(`http://localhost/c/${searched}`))).text();
		assert.doesNotMatch(page, /class="panel-item" href="\/notes\//, "its panel lists no note it read");
		assert.match(page, /<span class="activity-step-label">Searching notes<\/span>/, "its step says what it does");
	} finally {
		await agent.close();
	}
});
