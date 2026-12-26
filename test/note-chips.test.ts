// The chips at the end of an answer, one for each note it saved to, and what each does.
import assert from "node:assert/strict";
import { test } from "node:test";
import { initialNotes, type Note } from "../src/extensions/notes/note-model.ts";
import { Entries } from "../src/ui/chat.tsx";
import { assistant, calls, html, toolCall, toolResult, user, view } from "./render-fixture.ts";

test("an answer that saved to a note ends with a chip that opens it, one per note, none for a failed edit", async () => {
	const entries = [
		user("add milk"),
		calls([toolCall("e1", "note_edit"), toolCall("e2", "note_edit"), toolCall("e3", "note_edit")]),
		toolResult("e1", "note_edit", { note: { id: 7, title: "Groceries" } }),
		toolResult("e2", "note_edit", { note: { id: 7, title: "Groceries" } }),
		toolResult("e3", "note_edit", { note: { id: 9, title: "Lost" } }, true),
		assistant("Added."),
	];
	const out = await html(Entries({ view: view(entries), language: "fr" }));
	assert.match(
		out,
		/<p class="receipts"><span class="receipt" id="receipt-e1"><a class="receipt-link" href="\/notes\/7"><svg[^>]*>.*?<\/svg><span class="receipt-text">Enregistré dans Groceries<\/span><\/a><\/span><\/p>/,
		"a result stored before edits could be undone has no Undo",
	);
	assert.ok(!out.includes("/notes/9"), "a failed edit saved nothing");
	assert.equal(out.match(/class="receipt"/g)?.length, 1);
});

test("a chip names its note as the panel does: the family's in the page's language, another by its title now", async () => {
	const data = initialNotes();
	const family = data.notes.find((note) => note.special === "family");
	assert.ok(family);
	const renamed = { ...family, special: undefined, id: 7, title: "Courses" };
	const entries = [
		user("retiens"),
		calls([toolCall("e1", "note_edit"), toolCall("e2", "note_edit"), toolCall("e3", "note_edit")]),
		toolResult("e1", "note_edit", { note: { id: family.id, title: family.title } }),
		toolResult("e2", "note_edit", { note: { id: 7, title: "Liste" } }),
		toolResult("e3", "note_edit", { note: { id: 9, title: "Films" } }),
		assistant("C'est noté."),
	];
	const notes = { ...data, notes: [family, renamed] };
	const out = await html(Entries({ view: view(entries), language: "fr", notes }));
	assert.deepEqual(
		[...out.matchAll(/<span class="receipt-text">([^<]*)</g)].map((match) => match[1]),
		["Enregistré dans Famille", "Enregistré dans Courses", "Enregistré dans Films"],
		"one the page no longer has keeps the title the call gave it",
	);
});

test("a turn that saved to a note says so without a word of an answer, once nothing answers it any more", async () => {
	const edit = { note: { id: 7, title: "Groceries" }, revision: { before: 4, after: 5 } };
	const question = { questions: [{ question: "How much?", options: [{ label: "1 L" }, { label: "2 L" }] }] };
	const asked = { type: "toolCall", id: "q1", name: "ask_user", arguments: question };
	const saved = [user("add milk"), calls([toolCall("e1", "note_edit")]), toolResult("e1", "note_edit", edit)];
	const ended = {
		stopped: [...saved, assistant("", "aborted")],
		failed: [...saved, assistant("", "error", "overloaded")],
		asking: [
			user("add milk"),
			calls([toolCall("e1", "note_edit"), asked]),
			toolResult("e1", "note_edit", edit),
			toolResult("q1", "ask_user"),
		],
	};
	for (const [how, entries] of Object.entries(ended)) {
		const out = await html(Entries({ view: view(entries), language: "en" }));
		assert.match(out, /<span class="receipt-text">Saved to Groceries<\/span>/, how);
	}
	const running = { "pi.live": { run: { taskId: 9, inputs: ["message"] } } };
	assert.doesNotMatch(await html(Entries({ view: view(saved, running), language: "en" })), /receipt/, "still at work");
});

test("an edit that left the note as it was makes no chip, and its answer's others keep theirs", async () => {
	const chips = async (...revisions: { before: number; after: number }[]) => {
		const ids = revisions.map((_, index) => `e${index + 1}`);
		const entries = [
			user("add milk"),
			calls(ids.map((id) => toolCall(id, "note_edit"))),
			...revisions.map((revision, index) =>
				toolResult(ids[index] ?? "", "note_edit", { note: { id: 7, title: "Groceries" }, revision }),
			),
			assistant("It was there already."),
		];
		return (await html(Entries({ view: view(entries), language: "en" }))).match(/id="receipt-e\d"/g) ?? [];
	};
	assert.deepEqual(await chips({ before: 4, after: 4 }), [], "milk was on the list");
	assert.deepEqual(await chips({ before: 4, after: 4 }, { before: 4, after: 5 }), ['id="receipt-e2"']);
	assert.deepEqual(await chips({ before: 4, after: 5 }, { before: 5, after: 5 }), ['id="receipt-e1"']);
});

test("a note's chip offers Undo, asks first once the note changed since, and offers Redo once undone, in both languages", async () => {
	const source = { by: "page" as const, at: 1 };
	const list = (revision: number, body: string, state: Note["state"] = "active"): Note => ({
		id: 7,
		title: "Groceries",
		summary: "What to buy.",
		aliases: [],
		body,
		revision,
		conversations: [3],
		state,
		created: source,
		changed: source,
	});
	const entries = [
		user("add milk"),
		calls([toolCall("e1", "note_edit"), toolCall("e2", "note_edit")]),
		toolResult("e1", "note_edit", { note: { id: 7, title: "Groceries" }, revision: { before: 4, after: 5 } }),
		toolResult("e2", "note_edit", { note: { id: 7, title: "Groceries" }, revision: { before: 5, after: 6 } }),
		assistant("Added."),
	];
	const before = { by: source, note: list(4, "- [ ] bread") };
	const between = { by: source, note: list(5, "- [ ] bread\n- [ ] milk") };
	const made = { by: source, note: list(6, "- [ ] bread\n- [ ] milk\n- [ ] eggs") };
	const draw = async (note: Note, versions: Note[], language: "en" | "fr" = "en") =>
		html(
			Entries({
				view: { ...view(entries), conversation: { id: 3 } },
				language,
				notes: { ...initialNotes(), notes: [note] },
				versions: new Map([[7, versions.map((version) => ({ by: source, note: version }))]]),
			}),
		);
	const chip = (out: string) =>
		/<span class="receipt"[^>]*>.*?<\/a>(?:<button.*?<\/button>)*<\/span>/.exec(out)?.[0] ?? "";

	// The note as the answer left it: one chip for both calls, which undoes them together.
	const saved = chip(await draw(made.note, [before.note, between.note]));
	assert.match(saved, /^<span class="receipt" id="receipt-e1" data-state="saved">/);
	assert.match(
		saved,
		/Saved to Groceries<\/span><\/a><button type="button" class="receipt-action" hx-post="\/c\/3\/notes\/7\/undo"/,
	);
	assert.match(
		saved,
		/hx-vals="\{&quot;action&quot;:&quot;undo&quot;,&quot;before&quot;:&quot;4&quot;,&quot;after&quot;:&quot;6&quot;,&quot;seen&quot;:&quot;6&quot;\}"/,
	);
	assert.match(saved, /hx-swap="none">Undo<\/button>/);
	assert.doesNotMatch(saved, /hx-confirm/);

	// Changed since by someone else: Undo asks first, and says the newer change goes too but stays in the history.
	const changed = chip(
		await draw(list(7, "- [ ] bread\n- [ ] milk\n- [ ] eggs\n- [ ] tea"), [before.note, made.note], "fr"),
	);
	assert.match(changed, /data-state="changed"/);
	assert.match(changed, /hx-confirm="Annuler cette modification de Groceries \?"/);
	assert.match(
		changed,
		/data-confirm-detail="Groceries a changé depuis\. La modification plus récente sera annulée aussi, et gardée dans son historique\."/,
	);
	assert.match(changed, /data-confirm-label="Annuler la modification">Annuler<\/button>/);

	// Undone: the note holds what it held before, and the chip offers Redo.
	const undone = await draw(list(7, "- [ ] bread"), [before.note, made.note]);
	assert.match(
		chip(undone),
		/data-state="undone".*Undone in Groceries<\/span><\/a><button[^>]*&quot;action&quot;:&quot;redo&quot;[^>]*>Redo<\/button>/,
	);
	const défait = await draw(list(7, "- [ ] bread"), [before.note, made.note], "fr");
	assert.match(chip(défait), /Annulé dans Groceries<\/span><\/a><button[^>]*>Rétablir<\/button>/);

	// Nothing to put back: the version from before is no longer kept, or the note is in the trash.
	assert.doesNotMatch(await draw(list(7, "x"), [made.note]), /receipt-action/);
	assert.doesNotMatch(await draw(list(7, made.note.body, "trashed"), [before.note]), /receipt-action/);
	// A note the reader does not see has a chip that undoes nothing.
	const unseen = await html(
		Entries({
			view: { ...view(entries), conversation: { id: 3 } },
			language: "en",
			notes: initialNotes(),
			versions: new Map(),
		}),
	);
	assert.match(unseen, /Saved to Groceries/);
	assert.doesNotMatch(unseen, /receipt-action/);
});

test("a chip of a note the answer started puts it in the trash, and brings it back", async () => {
	const source = { by: "page" as const, at: 1 };
	const list = (revision: number, body: string, state: Note["state"] = "active"): Note => ({
		id: 7,
		title: "Groceries",
		summary: "What to buy.",
		aliases: [],
		body,
		revision,
		conversations: [3],
		state,
		created: source,
		changed: source,
	});
	const entries = [
		user("add milk"),
		calls([toolCall("e1", "note_edit")]),
		toolResult("e1", "note_edit", { note: { id: 7, title: "Groceries" }, revision: { after: 1 } }),
		assistant("Started it."),
	];
	const draw = (note: Note, versions: Note[]) =>
		html(
			Entries({
				view: { ...view(entries), conversation: { id: 3 } },
				language: "en",
				notes: { ...initialNotes(), notes: [note] },
				versions: new Map([[7, versions.map((version) => ({ by: source, note: version }))]]),
			}),
		);
	const saved = await draw(list(1, "- [ ] milk"), []);
	assert.match(saved, /data-state="saved"/);
	assert.match(
		saved,
		/hx-vals="\{&quot;action&quot;:&quot;undo&quot;,&quot;after&quot;:&quot;1&quot;,&quot;seen&quot;:&quot;1&quot;\}"/,
	);
	const changed = await draw(list(2, "- [ ] milk\n- [ ] tea"), [list(1, "- [ ] milk")]);
	assert.match(
		changed,
		/data-confirm-detail="Groceries changed since\. It goes to the trash with the newer change, and you can bring it back from there\."/,
	);
	const undone = await draw(list(2, "- [ ] milk", "trashed"), [list(1, "- [ ] milk")]);
	assert.match(undone, /data-state="undone".*>Redo<\/button>/);
});

test("a chip offers to give the family a note of the reader's own the answer started, asking first, and no other", async () => {
	const source = { by: "page" as const, at: 1 };
	const own = (changes: Partial<Note> = {}): Note => ({
		id: 7,
		owner: "paul@example.com",
		title: "Garden",
		summary: "What to plant.",
		aliases: [],
		body: "- [ ] lavender",
		revision: 1,
		conversations: [3],
		state: "active",
		created: source,
		changed: source,
		...changes,
	});
	const entries = (revision: { before?: number; after: number }) => [
		user("start a garden list"),
		calls([toolCall("e1", "note_edit")]),
		toolResult("e1", "note_edit", { note: { id: 7, title: "Garden" }, revision }),
		assistant("Started it."),
	];
	const draw = async (
		note: Note,
		language: "en" | "fr" = "en",
		revision: { before?: number; after: number } = { after: 1 },
	) =>
		/<span class="receipt"[^>]*>.*?<\/a>(?:<button.*?<\/button>)*<\/span>/.exec(
			await html(
				Entries({
					view: { ...view(entries(revision)), conversation: { id: 3 } },
					language,
					notes: { ...initialNotes(), notes: [note] },
					versions: new Map([[7, []]]),
				}),
			),
		)?.[0] ?? "";

	const chip = await draw(own());
	assert.match(
		chip,
		/>Undo<\/button><button type="button" class="receipt-action" hx-post="\/c\/3\/notes\/7\/share" hx-vals="\{&quot;seen&quot;:&quot;1&quot;\}" hx-swap="none"/,
		"after Undo, naming the revision it was drawn at",
	);
	assert.match(
		chip,
		/hx-confirm="Give “Garden” to the family\? Everyone will read it, and Mamilou will keep it in their conversations\. Its earlier versions stay yours\. This can&#39;t be undone\." data-confirm-label="Give it" data-confirm-variant="primary"><svg[^>]*>.*?<\/svg><span class="receipt-action-label">Give to the family<\/span><\/button><\/span>$/,
	);
	assert.match(
		await draw(own({ revision: 2, body: "- [ ] lavender\n- [ ] thyme" }), "fr"),
		/hx-vals="\{&quot;seen&quot;:&quot;2&quot;\}"[^>]*hx-confirm="Partager « Garden » avec la famille \?[^"]*Ses versions précédentes restent à toi\. C’est définitif\." data-confirm-label="Partager" data-confirm-variant="primary"><svg[^>]*>.*?<\/svg><span class="receipt-action-label">Partager avec la famille<\/span><\/button>/,
		"changed since, it still gives the note as it is now",
	);

	// The family's already, a project, in the trash, or a note the answer only changed: nothing to give from here.
	for (const [note, revision, why] of [
		[own({ owner: undefined }), { after: 1 }, "the family's"],
		[own({ project: true }), { after: 1 }, "a project"],
		[own({ state: "trashed", revision: 2 }), { after: 1 }, "in the trash"],
		[own({ revision: 2 }), { before: 1, after: 2 }, "only changed"],
	] as const) {
		const other = await draw(note, "en", revision);
		assert.match(other, /Garden/);
		assert.doesNotMatch(other, /\/share"/, why);
	}
	// Given to the family since: its start is not undone from here, which would take it from everyone, whether the
	// reader sees the version it started as (its owner) or not (anyone else).
	const given = own({ owner: undefined, revision: 2 });
	for (const versions of [[{ by: source, note: own() }], []]) {
		const out = await html(
			Entries({
				view: { ...view(entries({ after: 1 })), conversation: { id: 3 } },
				language: "en",
				notes: { ...initialNotes(), notes: [given] },
				versions: new Map([[7, versions]]),
			}),
		);
		assert.match(out, /Saved to Garden/);
		assert.doesNotMatch(out, /receipt-action/);
	}
	// One the family's from its start, as a shared conversation's: its start is still undone.
	assert.match(await draw(own({ owner: undefined })), /\/undo"/);
	// A note the reader does not see: Family's is drawn, this one is not theirs to give.
	const unseen = await html(
		Entries({
			view: { ...view(entries({ after: 1 })), conversation: { id: 3 } },
			language: "en",
			notes: initialNotes(),
			versions: new Map(),
		}),
	);
	assert.doesNotMatch(unseen, /\/share"/);
});
