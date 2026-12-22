// Excerpts: a note, or a part of it, that the assistant shows in its answer with show_note, found again in the note's
// current text by a heading or its first and last lines, and drawn from the note as it is, its boxes ticked in place.
// The dev model stands in for a real one.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-excerpt-"));
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
for (const name of ["SIGN_IN", "ACCESS_TEAM", "ACCESS_AUD", "IDENTITY_HEADER", "TRUSTED_PROXIES", "FAMILY"]) {
	delete process.env[name];
}
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { viewState } = await import("../src/agent/transcript.ts");
const { excerptOf, excerptText, locateExcerpt, shownNotes, withoutTitle } = await import("../src/agent/excerpt.ts");
const { applyEdit } = await import("../src/agent/note-edit.ts");
const { initialNotes } = await import("../src/agent/note-model.ts");
const { Entries } = await import("../src/ui/chat.tsx");
const { NoteExcerpt } = await import("../src/ui/notes.tsx");
const { createApp } = await import("../src/server/app.tsx");
type Agent = Awaited<ReturnType<typeof openAgent>>;

const TRIP = [
	"# Djerba",
	"",
	"Flight TU588 at 14:35.",
	"",
	"## Picnic",
	"",
	"- [x] Eggs",
	"- [ ] Sandwiches",
	"- [ ] Napkins",
	"",
	"### Later",
	"",
	"- [ ] Water after security",
	"",
	"## Bags",
	"",
	"- [ ] Paul's kit in the cabin",
].join("\n");

const part = (anchors: Parameters<typeof excerptOf>[1], body = TRIP) => {
	const range = excerptOf(body, anchors);
	return range === undefined ? undefined : excerptText(body, range);
};

test("an excerpt is found again by its heading, or its first and last lines, whatever their boxes say", () => {
	assert.equal(part({}), TRIP, "with neither, the whole note");
	// A heading's part runs to the next heading of its level, its own subheadings in it, blank lines around left out.
	assert.equal(
		part({ section: "Picnic" }),
		"- [x] Eggs\n- [ ] Sandwiches\n- [ ] Napkins\n\n### Later\n\n- [ ] Water after security",
	);
	assert.equal(part({ section: "## picnic" }), part({ section: "Picnic" }), "written with its marks, or another case");
	assert.equal(part({ section: "Later" }), "- [ ] Water after security");
	// From a line: the list it starts; to a line: just those.
	assert.equal(part({ from: "- [x] Eggs" }), "- [x] Eggs\n- [ ] Sandwiches\n- [ ] Napkins");
	assert.equal(part({ from: "Sandwiches", to: "- [ ] Napkins" }), "- [ ] Sandwiches\n- [ ] Napkins");
	// Ticked since it was shown, or a line added above it: still found.
	const later = `Note to self.\n\n${TRIP.replace("- [ ] Sandwiches", "- [x] Sandwiches")}`;
	assert.equal(part({ from: "- [ ] Sandwiches", to: "Napkins" }, later), "- [x] Sandwiches\n- [ ] Napkins");
	assert.equal(part({ section: "Picnic", from: "- [ ] Water after security" }), "- [ ] Water after security");

	assert.equal(excerptOf(TRIP, { section: "Hotel" }), undefined, "a heading no longer there");
	assert.equal(excerptOf(TRIP, { from: "Sunscreen" }), undefined);
	assert.equal(excerptOf(TRIP, { section: "Bags", from: "Eggs" }), undefined, "a line outside its heading's part");
});

test("a heading is found by its very words, its number and its # among them", () => {
	const body = [
		"# Music",
		"",
		"## Prelude in C#",
		"- bars 1 to 8",
		"## 1. Dinner",
		"- soup",
		"## 2. Dinner ##",
		"- fish",
		"## #1 priority",
		"- sleep",
	].join("\n");
	assert.equal(part({ section: "Prelude in C#" }, body), "- bars 1 to 8");
	assert.equal(part({ section: "2. Dinner" }, body), "- fish", "not the first dinner");
	assert.equal(part({ section: "## 2. Dinner ##" }, body), "- fish", "as the note writes it");
	assert.equal(part({ section: "#1 priority" }, body), "- sleep");
	// Named without its number or its #, as a call before could: the first with the other words.
	assert.equal(part({ section: "Dinner" }, body), "- soup");
	assert.equal(part({ section: "Prelude in C" }, body), "- bars 1 to 8");
	assert.deepEqual(locateExcerpt(body, { section: "lunch" }), { anchor: "section" });

	// A first heading that says the note's title is left out, and one that says more is not.
	const first = (heading: string, title: string) => {
		const text = `${heading}\n\n- soup`;
		return excerptText(text, withoutTitle(text, { start: 0, end: 3 }, title));
	};
	assert.equal(first("# C#", "C#"), "- soup");
	assert.equal(first("# 1. Dinner", "2. Dinner"), "# 1. Dinner\n\n- soup");
});

test("a line of many spaces is read at once", () => {
	const started = performance.now();
	locateExcerpt(`# a${" ".repeat(5_000)}b`, { section: "a" });
	assert.ok(performance.now() - started < 1_000);
});

test("an anchor that is no longer in the note says which it is, and the line where it was looked for that holds its words", () => {
	assert.deepEqual(locateExcerpt(TRIP, { from: "Sandw" }), { anchor: "from", near: "- [ ] Sandwiches" });
	assert.deepEqual(locateExcerpt(TRIP, { from: "Eggs", to: "napkins and" }), { anchor: "to" });
	assert.deepEqual(locateExcerpt(TRIP, { from: "Eggs", to: "napk" }), { anchor: "to", near: "- [ ] Napkins" });
	assert.deepEqual(locateExcerpt(TRIP, { from: "Napkins", to: "Eggs" }), { anchor: "to" }, "not a line above from");
	assert.deepEqual(
		locateExcerpt(TRIP, { section: "Bags", from: "Sandwiches" }),
		{ anchor: "from" },
		"nor one outside its heading's part",
	);
	assert.deepEqual(locateExcerpt(TRIP, { section: "pic" }), { anchor: "section", near: "Picnic" });
	assert.deepEqual(locateExcerpt(TRIP, { from: "Sunscreen" }), { anchor: "from" });
	assert.deepEqual(locateExcerpt(TRIP, { from: "- [ ] Napkins" }), { start: 8, end: 9 }, "a whole line is found");
});

test("an excerpt is drawn from the note as it is, its boxes ticked in place, and says when it cannot be", async () => {
	const created = applyEdit(
		initialNotes(),
		{ note: "Djerba", create: true, summary: "The trip.", append: TRIP },
		{ by: "chat", at: 1, conversation: 3 },
	);
	const notes = created.data;
	const id = created.note.id;
	const shown = { note: { id, title: "Djerba" }, section: "Picnic" };
	const html = String(await NoteExcerpt({ id: "note-call-1", shown, notes, language: "en" }).toString());
	assert.match(html, /^<section id="note-call-1" class="note-excerpt" aria-label="Djerba">/);
	assert.match(html, new RegExp(`<a href="/notes/${id}">Djerba</a><span class="note-excerpt-section">› Picnic</span>`));
	assert.match(html, /class="note-excerpt-body md"/);
	// Its boxes post the note's own line numbers: Eggs is line 6 of the note, the excerpt's first.
	assert.match(html, new RegExp(`hx-post="/notes/${id}/lines"`));
	assert.match(html, /&quot;line&quot;:6,&quot;text&quot;:&quot;- \[x\] Eggs&quot;/);
	assert.match(html, /&quot;line&quot;:12,&quot;text&quot;:&quot;- \[ \] Water after security&quot;/);
	assert.doesNotMatch(html, /Paul&#39;s kit|Paul's kit/, "nothing past its part");

	// The whole note: its first heading only says its title, which the card's header shows already.
	const whole = String(
		await NoteExcerpt({ id: "x", shown: { note: { id, title: "Djerba" } }, notes, language: "en" }).toString(),
	);
	assert.doesNotMatch(whole, /<h1>Djerba<\/h1>/);
	assert.match(whole, /class="note-excerpt-body md"><p>Flight TU588 at 14:35\.<\/p>/);

	const gone = String(
		await NoteExcerpt({ id: "x", shown: { ...shown, section: "Hotel" }, notes, language: "en" }).toString(),
	);
	assert.match(gone, /This part isn&#39;t in the note any more\.|This part isn't in the note any more\./);
	assert.match(gone, new RegExp(`<a href="/notes/${id}">Djerba</a>`), "with the note to open");

	// A note the reader does not see: neither its title nor its text.
	const hidden = String(await NoteExcerpt({ id: "x", shown, notes: initialNotes(), language: "en" }).toString());
	assert.match(hidden, /A note you can(&#39;|')t read\./);
	assert.doesNotMatch(hidden, /Djerba|Eggs/);

	const trashed = applyEdit(notes, { note: `#${id}`, state: "trashed" }, { by: "page", at: 2 }).data;
	const binned = String(await NoteExcerpt({ id: "x", shown, notes: trashed, language: "en" }).toString());
	assert.match(binned, /This note is in the trash\./);
	assert.doesNotMatch(binned, /hx-post/);
});

/** Sends `text` in a new chat, or in `id`, and waits for the answer. */
async function say(agent: Agent, text: string, id?: ConversationId): Promise<ConversationId> {
	const me = agent.as("me@localhost");
	const request = `excerpt-${text.replaceAll(/\W+/g, "-")}`;
	let conversation = id === undefined ? undefined : await me.get(id);
	if (conversation === undefined) {
		conversation = await me.get(await me.start({ text, files: [] }, request, "en"));
	} else {
		await me.send(conversation, { text, files: [] }, request, "en");
	}
	assert.ok(conversation);
	await conversation.waitForIdle(context);
	return conversation.id;
}

test("the assistant shows a list in its answer, where a box ticked shows ticked, there and in the note", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	const me = agent.as("me@localhost");
	try {
		const id = await say(agent, "Please add Dune to my films list");
		await say(agent, "Please add Alien to my films list", id);
		await say(agent, "Show me my films list", id);
		const films = (await me.notes.read()).notes.find((note) => note.title === "Films list");
		assert.ok(films);

		const conversation = await me.get(id);
		assert.ok(conversation);
		const view = await viewState(conversation, context);
		try {
			assert.deepEqual(shownNotes(view.value.entries), [films.id]);
			const draw = async () =>
				String(await Entries({ view: view.value, language: "en", notes: await me.notes.read() }).toString());
			const before = await draw();
			assert.match(before, /<section id="note-[^"]+" class="note-excerpt" aria-label="Films list">/);
			assert.match(before, /<span>Dune<\/span>[\s\S]*<span>Alien<\/span>/);
			assert.match(before, /Tick what is done\./);

			// Ticked from the excerpt, as its box posts it: the note changes, and the excerpt draws it ticked.
			const ticked = await app.fetch(
				new Request(`http://localhost/notes/${films.id}/lines`, {
					method: "POST",
					headers: { "hx-request": "true" },
					body: new URLSearchParams({ op: "check", line: "0", text: "- [ ] Dune", done: "true" }),
				}),
			);
			assert.equal(ticked.status, 204);
			assert.equal(
				(await me.notes.read()).notes.find((note) => note.id === films.id)?.body,
				"- [x] Dune\n\n- [ ] Alien",
			);
			assert.match(await draw(), /type="checkbox" checked name="done"[^>]*&quot;text&quot;:&quot;- \[x\] Dune&quot;/);
		} finally {
			view.dispose();
		}
	} finally {
		await agent.close();
	}
});
