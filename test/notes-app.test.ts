// Notes end to end: the assistant saves what it is told in a chat, the Notes page lists it, the panel shows and
// corrects it, and deleting the chat leaves the notes as they are, no longer naming it. The dev model stands in for a
// real one.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-notes-"));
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
const htmx = (path: string, from: string, body?: Record<string, string>) =>
	new Request(`http://localhost${path}`, {
		method: "POST",
		headers: { "hx-request": "true", "hx-current-url": `http://localhost${from}`, "hx-target": "note-panel" },
		body: new URLSearchParams(body ?? {}),
	});

test("what a chat saves shows on the Notes page, is corrected in the panel, and stays when the chat is deleted", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	try {
		const told = await chat(agent, "Remember that I prefer short answers");
		const listed = await chat(agent, "Please add Dune to my films list");

		const data = await agent.as(OWNER).notes.read();
		const family = data.notes.find((note) => note.special === "family");
		assert.equal(family?.body, "- I prefer short answers");
		assert.deepEqual(family?.conversations, [told]);
		const films = data.notes.find((note) => note.title === "Films list");
		assert.ok(films, "the list was started");
		assert.equal(films.body, "- [ ] Dune");
		assert.deepEqual((await agent.as(OWNER).list("en")).find((summary) => summary.id === told)?.notes, ["Family"]);

		const index = await (await app.fetch(new Request("http://localhost/notes"))).text();
		assert.match(
			index,
			/<div id="notes-main"[^>]*sse-swap="notes"[^>]*hx-target="this"[^>]*data-refresh="\/notes\/main"/,
		);
		assert.match(
			index,
			/<input id="page-search" type="search" placeholder="Search notes"/,
			"the page searches its notes",
		);
		// Its title, large, with what the page is for, before the search and outside what the stream replaces.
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
		assert.ok(!index.includes('<html lang="en" data-theme="system" data-panel'), "the panel starts closed");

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
				`^<div id="note-panel" data-note-id="${films.id}" sse-connect="/notes/${films.id}/stream" sse-swap="note" hx-target="this" hx-swap="morph:innerHTML">`,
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
		assert.match(page, /<html lang="fr" data-theme="system" data-panel="note">/);
		assert.match(page, /<div id="note-panel" data-note-id="2" sse-connect="\/notes\/2\/stream"/);
		assert.ok(page.includes("Famille"));
		assert.match(page, new RegExp(`Avant les modifications dans <a href="/c/${told}">`), "a version links its chat");

		// The text's form names the revision it was opened at, and saving answers with the panel's note again.
		const form = await (await app.fetch(new Request(`http://localhost/notes/${films.id}/edit/body`))).text();
		assert.match(form, /<input type="hidden" name="revision" value="1"\/>/);
		const saved = await app.fetch(
			htmx(`/notes/${films.id}/body`, `/c/${listed}`, { body: "- [x] Dune", revision: "1" }),
		);
		assert.equal(saved.status, 200);
		const savedText = await saved.text();
		assert.match(savedText, /<input class="input" type="checkbox" checked name="done"[^>]*><span>Dune<\/span>/);
		assert.match(savedText, /^<div class="notes">/, "the note's view, not a page");
		// A form opened before that change is refused, saying why, rather than undoing it.
		const stale = await app.fetch(
			htmx(`/notes/${films.id}/body`, `/c/${listed}`, { body: "- [ ] Dune\n- [ ] Alien", revision: "1" }),
		);
		assert.match(await stale.text(), /Couldn&#39;t save this change: Films list changed since revision 1/);
		const refused = await app.fetch(htmx(`/notes/${films.id}/details`, "/notes", { title: "Family", summary: "x" }));
		assert.match(await refused.text(), /Couldn&#39;t save this change: Family already names Family/);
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
					/<span class="receipt" id="receipt-[^"]+"(?: data-state="(\w+)")?>.*?<\/a>(?:<button.*?<\/button>)?<\/span>/g,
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
		assert.equal(
			(await app.fetch(undo(path, { ...milk, action: "undo" }))).status,
			409,
			"a click sent twice finds the note moved",
		);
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
