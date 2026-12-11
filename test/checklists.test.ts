// Checklists: a note's `- [ ]` lines drawn as real boxes, ticked in the note's view through one line-level edit, which
// finds its line again when the note changed meanwhile, and drawn the same but not tickable in an answer.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-checklists-"));
process.env.MODEL = "faux/faux-1";
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
for (const name of ["SIGN_IN", "ACCESS_TEAM", "ACCESS_AUD", "IDENTITY_HEADER", "TRUSTED_PROXIES", "FAMILY"]) {
	delete process.env[name];
}
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { applyEdit } = await import("../src/agent/notes.ts");
const { initialNotes } = await import("../src/agent/note-model.ts");
const { markdown } = await import("../src/ui/markdown.ts");
const { createApp } = await import("../src/server/app.tsx");
type Source = import("../src/agent/note-model.ts").Source;
type NotesData = import("../src/agent/note-model.ts").NotesData;

const page: Source = { by: "page", at: 1_000, person: "me@localhost" };
const LIST = "## This week\n\n- [x] Milk\n- [ ] Bread\n- [ ] Milk\n\nNot a box";

/** A note "Shopping" holding `body`. */
function shopping(body = LIST): NotesData {
	const created = { note: "Shopping", create: true, summary: "What to buy.", append: body };
	return applyEdit(initialNotes(), created, { by: "chat", at: 500, conversation: 3 }).data;
}
const tick = (line: number, text: string, done = true) => ({ op: "check" as const, line, text, done });

test("a checklist line is a box in a label with its text, which only a note's view can tick", () => {
	const view = markdown("- [x] Milk\n- [ ] Bread <b>white</b>\n  - [ ] Sliced\n- Butter", "en", { note: 12 });
	assert.match(
		view,
		/<li class="task"><label><input class="input" type="checkbox" checked name="done" value="true" data-note-line hx-post="\/notes\/12\/lines" hx-trigger="change" hx-swap="none" hx-vals="\{&quot;op&quot;:&quot;check&quot;,&quot;line&quot;:0,&quot;text&quot;:&quot;- \[x\] Milk&quot;\}"><span>Milk<\/span><\/label><\/li>/,
	);
	// The text stays escaped, in the label and in what the box posts; a nested line keeps its indent and its number.
	assert.match(
		view,
		/&quot;line&quot;:1,&quot;text&quot;:&quot;- \[ \] Bread &lt;b&gt;white&lt;\/b&gt;&quot;\}"><span>Bread &lt;b&gt;white&lt;\/b&gt;<\/span>/,
	);
	assert.match(view, /&quot;line&quot;:2,&quot;text&quot;:&quot; {2}- \[ \] Sliced&quot;/);
	assert.match(view, /<li>Butter<\/li>/, "a plain line keeps its bullet");
	assert.doesNotMatch(view, /[☐☑]/);

	// An excerpt counts its lines from where it starts in the note.
	assert.match(markdown("- [ ] Bread", "en", { note: 12, offset: 7 }), /&quot;line&quot;:7,/);

	// In an answer, the same box, which cannot be ticked.
	const answer = markdown("- [ ] Dune", "en");
	assert.match(
		answer,
		/<li class="task"><label><input class="input" type="checkbox" disabled><span>Dune<\/span><\/label><\/li>/,
	);
	assert.doesNotMatch(answer, /hx-post/);

	// A box in a quote, or after another list's marker, is drawn but cannot be ticked: the note has no such line to tick.
	for (const text of ["> - [ ] Quoted", "- - [ ] Nested"]) {
		const drawn = markdown(text, "en", { note: 12 });
		assert.match(drawn, /type="checkbox" disabled/, text);
		assert.doesNotMatch(drawn, /hx-post/, text);
	}
});

test("a tick finds its line, or the one line with its text when lines moved, and refuses a line it cannot tell", () => {
	const data = shopping();
	const ticked = applyEdit(data, { note: "Shopping", lines: [tick(3, "- [ ] Bread")] }, page);
	assert.equal(ticked.note.body, "## This week\n\n- [x] Milk\n- [x] Bread\n- [ ] Milk\n\nNot a box");
	assert.equal(ticked.note.revision, 2);
	assert.match(ticked.report, /Ticked a line\./);

	// Two lines read "- [ ] Milk" once one is unticked: the line drawn at 2 is the one meant.
	const unticked = applyEdit(data, { note: "Shopping", lines: [tick(2, "- [x] Milk", false)] }, page);
	assert.equal(unticked.note.body, "## This week\n\n- [ ] Milk\n- [ ] Bread\n- [ ] Milk\n\nNot a box");

	// Lines added above meanwhile: the page drew Bread at 3, now at 4, found by its text.
	const moved = shopping(`Intro\n${LIST}`);
	const found = applyEdit(moved, { note: "Shopping", lines: [tick(3, "- [ ] Bread")] }, page);
	assert.match(found.note.body, /- \[x\] Bread/);

	// Ticked already: nothing changes, and the revision stays.
	const again = applyEdit(ticked.data, { note: "Shopping", lines: [tick(3, "- [x] Bread")] }, page);
	assert.equal(again.note.revision, 2);

	assert.throws(() => applyEdit(data, { note: "Shopping", lines: [tick(3, "- [ ] Eggs")] }, page), /changed meanwhile/);
	assert.throws(
		() => applyEdit(shopping("- [ ] Milk\n- [ ] Milk"), { note: "Shopping", lines: [tick(9, "- [ ] Milk")] }, page),
		/changed meanwhile/,
		"two lines read like the one meant, and neither is where it was drawn",
	);
	assert.throws(() => applyEdit(data, { note: "Shopping", lines: [tick(6, "Not a box")] }, page), /no box to tick/);
});

test("a box ticked on the page changes the note, and a line that moved away puts it back", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	const post = (id: number, body: Record<string, string>) =>
		app.fetch(
			new Request(`http://localhost/notes/${id}/lines`, {
				method: "POST",
				headers: { "hx-request": "true" },
				body: new URLSearchParams(body),
			}),
		);
	try {
		const me = agent.as("me@localhost");
		const conversation = await me.start({ text: "Please add Dune to my films list", files: [] }, "lines-dune", "en");
		await (await me.get(conversation))?.waitForIdle(context);
		const films = (await me.notes.read()).notes.find((note) => note.title === "Films list");
		assert.equal(films?.body, "- [ ] Dune");
		const id = films?.id ?? 0;

		// The view draws the box the page posts from.
		const view = await (await app.fetch(new Request(`http://localhost/notes/${id}/panel`))).text();
		assert.match(view, new RegExp(`hx-post="/notes/${id}/lines"`));

		assert.equal((await post(id, { op: "check", line: "0", text: "- [ ] Dune", done: "true" })).status, 204);
		assert.equal((await me.notes.read()).notes.find((note) => note.id === id)?.body, "- [x] Dune");
		// Unticked: an unticked box sends no `done`.
		assert.equal((await post(id, { op: "check", line: "0", text: "- [x] Dune" })).status, 204);
		assert.equal((await me.notes.read()).notes.find((note) => note.id === id)?.body, "- [ ] Dune");

		assert.equal((await post(id, { op: "check", line: "0", text: "- [ ] Alien", done: "true" })).status, 409);
		assert.equal((await post(id, { op: "remove", line: "0", text: "- [ ] Dune" })).status, 400);
		assert.equal((await post(9_999, { op: "check", line: "0", text: "- [ ] Dune", done: "true" })).status, 409);
	} finally {
		await agent.close();
	}
});
