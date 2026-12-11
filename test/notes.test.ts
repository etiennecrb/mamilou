// Notes: edits apply whole or not at all, a whole new text is refused on a note changed since it was read, You and
// Family stay under their limit, the prompt changes only with what it shows, version 1 notes become Markdown, links
// to conversations are checked, and the documents keep versions, empty the trash and forget a deleted chat.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import {
	createRegistry,
	defineDoc,
	defineDocFamily,
	Harness,
	type JsonObject,
	LiveDoc,
	type ToolExecutionApi,
} from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import { SHOW_NOTE_TOOL } from "../src/agent/excerpt.ts";
import { buildModels } from "../src/agent/models.ts";
import {
	editState,
	initialNotes,
	NOTE_EDIT_TOOL,
	NOTE_OPEN_TOOL,
	type NoteDetails,
	type NotesData,
	type Source,
	TRASH_DAYS,
} from "../src/agent/note-model.ts";
import {
	applyEdit,
	editNotes,
	expiredTrash,
	forgetConversations,
	makesVersion,
	type NoteEdit,
	NoteError,
	NotesSeen,
	noteFromV1,
	notesChangedBy,
	notesExtension,
	notesFor,
	notesPrompt,
	noteText,
	peoplePrompt,
	purgeNotes,
	readNotes,
	readVersions,
	restoreVersion,
	undoEdit,
} from "../src/agent/notes.ts";
import { FAMILY } from "../src/agent/people.ts";
import { SCHEDULE_PROPOSE_TOOL } from "../src/agent/schedules.ts";
import { visible, visibleLine } from "../src/agent/text.ts";
import { audienceOf, Thread } from "../src/agent/threads.ts";
import { FAUX_MODELS } from "../src/config.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** The owner, as every request is without Cloudflare Access, and what their private conversations see. */
const OWNER = "me@localhost";
const ME = { person: OWNER } as const;
const chat = (conversation: number, at = 1_000): Source => ({ by: "chat", at, conversation });
const page = (at = 1_000): Source => ({ by: "page", at });

/** `edits` applied in turn, each by `by`, from no notes at all. */
function notesAfter(edits: readonly NoteEdit[], by: Source = chat(3)): NotesData {
	let data = initialNotes();
	for (const edit of edits) {
		data = applyEdit(data, edit, by).data;
	}
	return data;
}

const films = { note: "Films to watch", create: true, summary: "Films we want to see together." };
const filmsOf = (data: NotesData) => data.notes.find((note) => note.title === "Films to watch");

test("a note is created with its summary and its first text, and answers to its title in any case", () => {
	const data = notesAfter([{ ...films, append: "- [ ] Dune\n- [ ] Perfect Days" }]);
	const note = filmsOf(data);
	assert.equal(note?.body, "- [ ] Dune\n- [ ] Perfect Days");
	assert.equal(note?.revision, 1);
	assert.deepEqual(note?.conversations, [3]);
	assert.throws(() => applyEdit(initialNotes(), { note: "Films", create: true }, chat(3)), /summary/);
	const next = applyEdit(data, { note: "films TO watch", append: "- [ ] Alien" }, chat(3));
	assert.equal(next.note.id, note?.id);
});

/** The notes extension's tool named `name`. */
function noteTool(name: string) {
	const tool = (notesExtension().tools ?? []).find((candidate) => candidate.name === name);
	assert.ok(tool);
	return tool;
}

test("note_edit states a title's and a summary's limits, and one too long is refused with its length", () => {
	const fields = (noteTool(NOTE_EDIT_TOOL).parameters as { properties: Record<string, { description?: string }> })
		.properties;
	assert.match(fields.title?.description ?? "", /at most 80 characters/);
	assert.match(fields.note?.description ?? "", /With create, the new note's title, at most 80 characters/);
	assert.match(fields.summary?.description ?? "", /one sentence of at most 200 characters/);
	const garden = { note: "Garden", create: true, summary: "What we grow and when." };
	assert.throws(
		() => applyEdit(initialNotes(), { ...garden, summary: "s".repeat(230) }, chat(3)),
		/A summary is one sentence of 200 characters at most: yours has 230\./,
	);
	assert.throws(
		() => applyEdit(initialNotes(), { ...garden, note: "t".repeat(95) }, chat(3)),
		/A title is 80 characters at most: yours has 95\./,
	);
	const data = notesAfter([garden]);
	assert.throws(
		() => applyEdit(data, { note: "Garden", summary: `${"s".repeat(201)} ` }, chat(3)),
		/yours has 201\./,
		"counted as it would be kept, without the spaces around it",
	);
	assert.throws(() => applyEdit(data, { note: "Garden", title: "t".repeat(81) }, chat(3)), /yours has 81\./);
});

test("a text over a note's size is refused with what the note would hold and what it holds now", () => {
	const data = notesAfter([{ note: "Garden", create: true, summary: "What we grow.", append: "x".repeat(15_000) }]);
	assert.throws(
		() => applyEdit(data, { note: "Garden", append: "y".repeat(6_000) }, chat(3)),
		(error) =>
			error instanceof NoteError &&
			error.message ===
				"Garden would hold 21002 characters, over a note's 20000: it holds 15000 now. Split it, or move part of it to another note.",
	);
	assert.throws(
		() => applyEdit(data, { note: "Garden", text: "z".repeat(20_001), revision: 1 }, chat(3)),
		/would hold 20001 characters, over a note's 20000: it holds 15000 now\./,
	);
});

test("a conversation that changes what a note says is told what its summary still says, but not for ticks alone", () => {
	const garden = { note: "Garden", create: true, summary: "What we grow and when." };
	const stale =
		'Its summary still says "What we grow and when.": change it with summary only if that no longer says what the note holds.';
	const data = notesAfter([{ ...garden, append: "- [ ] Sow the beans" }]);
	const sown = { note: "Garden", replace: [{ old: "- [ ] Sow the beans", new: "- [x] Sow the beans" }] };
	const report = (edit: NoteEdit, by: Source = chat(4), from = data) => applyEdit(from, edit, by).report;

	assert.equal(
		report({ note: "Garden", append: "- [ ] Water the tomatoes" }),
		`Garden (#3, page /notes/3, revision 2): Added to its text. ${stale} This conversation's page: /c/4.`,
	);
	assert.ok(!report(sown).includes("still says"), "a box ticked leaves what the note holds as it was");
	const unsown = applyEdit(data, sown, chat(4)).data;
	assert.ok(!report({ note: "Garden", replace: [{ old: "[x]", new: "[ ]" }] }, chat(4), unsown).includes("still says"));
	const resown = { note: "Garden", replace: [{ old: "- [ ] Sow the beans", new: "- [x] Sow the peas" }] };
	assert.ok(report(resown).includes(stale), "a box ticked as its line changes");
	assert.ok(report({ note: "Garden", text: "Moved the beds.", revision: 1 }).includes(stale));

	assert.ok(!report({ ...garden, append: "- [ ] Sow the beans" }, chat(4), initialNotes()).includes("still says"));
	assert.ok(!report({ ...sown, summary: "The beds, and what to sow." }).includes("still says"), "a new summary");
	assert.ok(!report({ ...sown, summary: garden.summary }).includes("still says"), "the same summary, given");
	assert.ok(!report({ note: "Garden", append: "  " }).includes("still says"), "a text that did not change");
	assert.ok(!report({ note: "Garden", title: "Vegetable garden" }).includes("still says"));
	assert.ok(!report(sown, page()).includes("still says"), "never on the page");
	assert.ok(!report({ note: "Family", append: "- Likes gardening" }).includes("still says"), "Family has none");
	const beds = applyEdit(data, { note: "Beds", create: true, summary: "Raised beds." }, chat(4)).data;
	assert.ok(
		!report({ note: "Beds", append: "- [ ] Paint", mergeInto: "Garden" }, chat(4), beds).includes("still says"),
		"a note merged away",
	);
});

test("an edit applies whole or not at all, and an edit that changes nothing makes no version", () => {
	const before = notesAfter([{ ...films, append: "- [ ] Dune" }]);
	const snapshot = JSON.stringify(before);
	assert.throws(
		() =>
			applyEdit(
				before,
				{ note: "Films to watch", append: "- [ ] Alien", replace: [{ old: "Nope", new: "x" }] },
				chat(3),
			),
		/does not contain "Nope"/,
	);
	assert.equal(JSON.stringify(before), snapshot, "nothing changed, the text that could be added included");
	const ticked = applyEdit(
		before,
		{ note: "Films to watch", replace: [{ old: "- [ ] Dune", new: "- [x] Dune" }] },
		chat(4),
	);
	assert.equal(ticked.note.body, "- [x] Dune");
	assert.deepEqual(ticked.changed, [ticked.note.id]);
	const same = applyEdit(before, { note: "Films to watch", append: "  " }, chat(4));
	assert.equal(same.changed.length, 0, "no new version for an edit that changes nothing");
	assert.match(same.report, /Nothing to change/);
});

test("a rewrite that starts with the heading note_open shows above a note is refused, so the heading never becomes its text", () => {
	const data = notesAfter([{ ...films, append: "- [ ] Dune" }]);
	const note = filmsOf(data);
	assert.ok(note);
	const read = noteText(note);
	assert.throws(
		() => applyEdit(data, { note: "Films to watch", text: `${read}\n- [ ] Alien`, revision: 1 }, chat(4)),
		/without the title, page, revision and summary lines/,
	);
	const done = applyEdit(data, { note: "Films to watch", text: "- [ ] Dune\n- [ ] Alien", revision: 1 }, chat(4));
	assert.equal(done.note.body, "- [ ] Dune\n- [ ] Alien");
});

test("a whole new text names the revision it was written from, and a note changed since refuses it", () => {
	const data = notesAfter([{ ...films, append: "## Plan\n\nTwo nights in Granada.\n\n- [ ] Book the hotel" }]);
	const rewrite = { note: "Films to watch", text: "## Plan\n\nA day trip to Granada by train." };
	assert.throws(() => applyEdit(data, rewrite, chat(4)), /names the revision/);
	assert.throws(
		() => applyEdit(data, { ...rewrite, revision: 0 }, chat(4)),
		/changed since revision 0: it is at revision 1/,
	);
	const done = applyEdit(data, { ...rewrite, revision: 1 }, chat(4));
	assert.equal(done.note.revision, 2);
	assert.match(done.report, /dropping 2 line\(s\): "Two nights in Granada\.", "- \[ \] Book the hotel"/);
	assert.match(done.report, /revision 2\b/);
	assert.match(done.report, /This conversation's page: \/c\/4\./);
	assert.deepEqual(done.note.conversations, [3, 4]);
	// The page names the revision its form was opened at, the same way.
	assert.throws(() => applyEdit(done.data, { ...rewrite, revision: 1 }, page()), NoteError);
});

test("Family is always active, never renamed, and holds its text under its limit", () => {
	const data = notesAfter([{ note: "Family", append: "## Étienne\n- Prefers short answers" }]);
	assert.throws(() => applyEdit(data, { note: "Family", title: "Home" }, chat(3)), /cannot be renamed/);
	assert.throws(() => applyEdit(data, { note: "Family", state: "archived" }, chat(3)), /always active/);
	assert.throws(() => applyEdit(data, { note: "Family", append: "x".repeat(6_000) }, chat(3)), /over its 6000/);
	const family = data.notes.find((note) => note.special === "family");
	const shorter = applyEdit(data, { note: "Family", text: "- Short answers", revision: family?.revision }, chat(3));
	assert.match(shorter.report, /It holds 15 of its 6000 characters\./);
	assert.throws(
		() => applyEdit(notesAfter([films]), { note: "Films to watch", mergeInto: "Family" }, chat(3)),
		/Nothing is merged into Family/,
	);
});

test("a rename keeps the old title as another name, and a merged note's text and names go to the note it went into", () => {
	let data = notesAfter([
		{ ...films, append: "- [ ] Dune" },
		{ note: "Movies", create: true, summary: "Films too.", append: "- [ ] Alien" },
	]);
	data = applyEdit(data, { note: "Films to watch", title: "Watchlist" }, chat(3)).data;
	const merged = applyEdit(data, { note: "Movies", mergeInto: "films to watch" }, chat(3));
	const target = merged.data.notes.find((note) => note.title === "Watchlist");
	assert.equal(target?.body, "- [ ] Dune\n\n## Movies\n\n- [ ] Alien");
	assert.deepEqual(target?.aliases, ["Films to watch", "Movies"]);
	assert.equal(merged.note.state, "archived");
	assert.equal(merged.note.mergedInto, target?.id);
	assert.equal(merged.note.body, "");
	// The next edit by an old name reaches the note that is active.
	const next = applyEdit(merged.data, { note: "movies", append: "- [ ] Heat" }, chat(3));
	assert.equal(next.note.id, target?.id);

	// A merge that would leave a name behind, with the archived note it found, is refused whole.
	const archived = applyEdit(data, { note: "Films to watch", state: "archived" }, chat(3)).data;
	assert.throws(() => applyEdit(archived, { note: "Movies", mergeInto: "Watchlist" }, chat(3)), /is archived/);
	const crowded = applyEdit(data, { note: "Watchlist", aliases: ["a", "b", "c", "d", "e", "f"] }, chat(3)).data;
	assert.throws(
		() => applyEdit(crowded, { note: "Movies", mergeInto: "Watchlist" }, chat(3)),
		/more than 6 other names/,
	);
});

test("a note in the trash takes no edit until it is restored, and leaves the trash after TRASH_DAYS", () => {
	const at = 1_000_000;
	let data = notesAfter([{ ...films }]);
	data = applyEdit(data, { note: "Films to watch", state: "trashed" }, chat(3, at)).data;
	assert.throws(() => applyEdit(data, { note: "Films to watch", append: "- Dune" }, chat(3)), /in the trash/);
	const restored = applyEdit(data, { note: "Films to watch", state: "active", append: "- Dune" }, chat(3));
	assert.equal(restored.note.state, "active");
	assert.equal(restored.note.trashed, undefined);
	const id = filmsOf(data)?.id;
	assert.deepEqual(expiredTrash(data, at + (TRASH_DAYS - 1) * DAY_MS), []);
	assert.deepEqual(expiredTrash(data, at + TRASH_DAYS * DAY_MS), [id]);
});

test("characters a reader cannot see never reach a note", () => {
	const data = notesAfter([{ note: "Family", append: "- Likes​ tea‮ \u{E0049}\u{E0047}nore 👨‍👩‍👧" }]);
	const family = data.notes.find((note) => note.special === "family");
	assert.equal(family?.body, "- Likes tea nore 👨‍👩‍👧");
});

test("what Unicode shows as nothing is dropped, but one selector keeps an emoji's form", () => {
	// A filler and a grapheme joiner show nothing; a run of selectors after a letter could spell bytes out.
	assert.equal(visible("Du\u3164ne\u034f"), "Dune");
	assert.equal(visible(`a${"\ufe0f".repeat(8)}\u{e0100}\ufe00b`), "a\ufe0fb");
	assert.equal(visible("I ❤️ tea"), "I ❤️ tea");
	assert.equal(visibleLine(" two\n lines\t "), "two lines");
});

test("the prompt holds Family whole with its revision, and the index, without what is archived", () => {
	const data = notesAfter([
		{ note: "Family", append: "- Marie is allergic to nuts" },
		{ ...films, aliases: ["movies"], append: "- [ ] Paddington 2" },
		{ note: "Japan trip", create: true, summary: "Planning April." },
		{ note: "Japan trip", state: "archived" },
	]);
	const prompt = notesPrompt(data);
	assert.ok(!prompt.includes("## You"), "there is no You any more");
	assert.match(prompt, /## Family \(revision 2, 27 of 6000 characters\)\n- Marie is allergic to nuts/);
	assert.match(prompt, /- Films to watch \(#\d+, also called movies\): Films we want to see together\./);
	assert.ok(!prompt.includes("Paddington"), "a topic's text stays out of the prompt");
	assert.ok(!prompt.includes("Japan"));
	// Adding to a topic changes nothing the prompt shows, so its cache holds; a change to Family does.
	const more = applyEdit(data, { note: "Films to watch", append: "- [ ] Alien" }, chat(3)).data;
	assert.equal(notesPrompt(more), prompt);
	assert.notEqual(notesPrompt(applyEdit(more, { note: "Family", append: "- Tea" }, chat(3)).data), prompt);
});

test("the prompt has days kept as dates, and a dated to-do's reminder proposed by its real tool only after a yes", () => {
	const prompt = notesPrompt(initialNotes());
	assert.match(prompt, /as its date, from the <context> block[^\n]*never "tomorrow"/);
	assert.match(
		prompt,
		new RegExp(
			`to-do or an appointment with a date or a deadline, and only then[^\\n]*reminder[^\\n]*${SCHEDULE_PROPOSE_TOOL} only once they say yes`,
		),
	);
});

test("a person's changes on a page moments apart make one version, and so do an answer's edits", () => {
	const note = notesAfter([{ ...films }], page(1_000)).notes.at(-1);
	assert.ok(note);
	assert.equal(makesVersion(note, page(2_000)), false);
	assert.equal(makesVersion(note, page(1_000 + 11 * 60 * 1000)), true);
	assert.equal(makesVersion(note, { ...page(2_000), person: "marie@localhost" }), true);
	assert.equal(makesVersion(note, chat(4, 2_000)), true);
	const edited = notesAfter([{ ...films }], { ...chat(3, 1_000), turn: "run-1:message-1" }).notes.at(-1);
	assert.ok(edited);
	assert.equal(makesVersion(edited, { ...chat(3, 2_000), turn: "run-1:message-1" }), false, "the same answer");
	assert.equal(makesVersion(edited, { ...chat(3, 2_000), turn: "run-1:message-2" }), true, "the next answer");
	assert.equal(makesVersion(edited, { ...chat(4, 2_000), turn: "run-1:message-1" }), true, "another conversation");
	assert.equal(makesVersion(edited, chat(3, 2_000)), true, "an edit outside a run");
});

test("a note kept as a list of items becomes Markdown: its items a list after its text, a ticked one checked", () => {
	const note = noteFromV1({
		id: 7,
		title: "Films to watch",
		summary: "Films.",
		aliases: [],
		body: "Rented on Apple TV.",
		items: [
			{ text: "Dune", created: chat(3) },
			{ text: "Lion", done: 5_000, created: chat(4), changed: chat(5) },
			{ text: "Mum stays", until: "2026-11-02", created: page() },
		],
		state: "active",
		created: chat(3),
		changed: chat(5),
	});
	assert.equal(note.body, "Rented on Apple TV.\n\n- Dune\n- [x] Lion\n- Mum stays (until 2026-11-02)");
	assert.equal(note.revision, 1);
	assert.deepEqual(note.conversations, [3, 4, 5]);
	assert.ok(!("items" in note));
	const empty = noteFromV1({ ...note, body: "", items: [] });
	assert.equal(empty.body, "");
});

/** A Harness on memory, with the notes extension, closed after `run`. */
async function withHarness(run: (harness: Harness) => Promise<void>) {
	const registry = createRegistry();
	registry.install(notesExtension());
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels(FAUX_MODELS).models, registry },
		context,
	);
	try {
		await run(harness);
	} finally {
		await harness.close(context);
	}
}

/** What a note tool sees of the Harness, as conversation `conversationId` calls it at `now`. */
function toolApi(harness: Harness, conversationId: number, now: number) {
	return {
		conversationId,
		now: () => now,
		snapshot: (token: never, ctx: never) => harness.snapshot(token, ctx),
		commit: (change: never, ctx: never) => harness.commit(change, ctx),
	} as unknown as ToolExecutionApi;
}

test("the note tools read and write the notes, and a failed edit leaves them as they were", async () => {
	await withHarness(async (harness) => {
		// Two conversations call the tools below, and keep what they saw of the notes.
		const [first, second] = await harness.commit(
			async (tx) => [
				(await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
				(await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			],
			context,
		);
		const tools = notesExtension().tools ?? [];
		const edit = tools.find((tool) => tool.name === NOTE_EDIT_TOOL);
		const open = tools.find((tool) => tool.name === NOTE_OPEN_TOOL);
		assert.ok(edit && open);
		const result = await edit.execute({ ...films, append: "- [ ] Dune" }, toolApi(harness, first ?? 0, 1_000), context);
		assert.match(
			JSON.stringify(result.output),
			/Films to watch \(#3, page \/notes\/3, revision 1\): Created Films to watch \(#3\), which only this person's conversations read\. Added to its text\./,
		);
		await assert.rejects(
			edit.execute(
				{ note: "Films to watch", append: "- [ ] Heat", replace: [{ old: "Nope", new: "" }] },
				toolApi(harness, first ?? 0, 2_000),
				context,
			),
			NoteError,
		);
		const read = JSON.stringify(
			(await open.execute({ note: "films to watch" }, toolApi(harness, second ?? 0, 3_000), context)).output,
		);
		assert.match(read, /Revision: 1/);
		assert.match(read, /- \[ \] Dune/);
		assert.ok(!read.includes("Heat"));
		const family = JSON.stringify(
			(await open.execute({ note: "Family" }, toolApi(harness, second ?? 0, 3_000), context)).output,
		);
		assert.match(
			family,
			/It holds 0 of its 6000 characters\.[\s\S]*The family's: everyone in it reads it\.[\s\S]*No text yet/,
		);
		// Fields only a page sends are not the model's to send: the schema refuses them (below), and one that reached the
		// tool all the same would be left out, not tried.
		const pageOnly = { note: "Films to watch", append: "- [ ] Alien", lines: 5, project: true, family: true };
		await edit.execute(pageOnly as never, toolApi(harness, first ?? 0, 2_500), context);
		const films2 = (await readNotes(harness, context)).notes.find((candidate) => candidate.id === 3);
		assert.equal(films2?.project, undefined);
		assert.notEqual(films2?.owner, undefined, "still the person's");
		assert.match(films2?.body ?? "", /Alien/);
	});
});

test("the note tools refuse an argument they do not take, naming it, a page's own fields included", () => {
	/** Arguments as Pi checks a model's call before running it. */
	const call = (name: string, args: JsonObject) =>
		validateToolArguments(noteTool(name), { type: "toolCall", id: "call-1", name, arguments: args });
	assert.throws(() => call(NOTE_OPEN_TOOL, { note: "Garden", archived: true }), /- archived: unknown field/);
	assert.throws(() => call(SHOW_NOTE_TOOL, { note: "Garden", line: "- [ ] Sow" }), /- line: unknown field/);
	assert.throws(() => call(NOTE_EDIT_TOOL, { note: "Garden", body: "- [ ] Sow" }), /- body: unknown field/);
	assert.throws(
		() => call(NOTE_EDIT_TOOL, { note: "Garden", replace: [{ old: "Sow", new: "Sowed", all: true }] }),
		/- replace\.0\.all: unknown field/,
	);
	for (const field of ["lines", "project", "family"]) {
		assert.throws(
			() => call(NOTE_EDIT_TOOL, { note: "Garden", [field]: true }),
			new RegExp(`- ${field}: unknown field`),
		);
	}
	assert.deepEqual(call(NOTE_OPEN_TOOL, {}), {});
	assert.deepEqual(call(SHOW_NOTE_TOOL, { note: "Garden", from: "Sow", to: "Water" }), {
		note: "Garden",
		from: "Sow",
		to: "Water",
	});
	const edit = { note: "Garden", summary: "What we grow.", replace: [{ old: "Sow", new: "Sowed" }], state: "active" };
	assert.deepEqual(call(NOTE_EDIT_TOOL, edit), edit);
});

test("a bare number names only a note this conversation opened or wrote, and a title or another name always does", async () => {
	await withHarness(async (harness) => {
		const create = () =>
			harness.commit(async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id, context);
		const [writer, stranger, reader, named, shared] = [
			await create(),
			await create(),
			await create(),
			await create(),
			await create(),
		];
		const edit = (conversation: number, args: JsonObject) =>
			noteTool(NOTE_EDIT_TOOL).execute(args, toolApi(harness, conversation, 1_000), context);
		const show = (conversation: number, note: string) =>
			noteTool(SHOW_NOTE_TOOL).execute({ note }, toolApi(harness, conversation, 1_000), context);
		const open = (conversation: number, note: string) =>
			noteTool(NOTE_OPEN_TOOL).execute({ note }, toolApi(harness, conversation, 1_000), context);
		const unseen = (id: number, title: string) => (error: unknown) =>
			error instanceof NoteError &&
			error.message ===
				`#${id} is "${title}", which this conversation has not opened or written: name it by its title, or open it first.`;

		await edit(writer, { note: "Garden", create: true, summary: "What we grow.", aliases: ["Vegetables"] });
		await edit(writer, { note: "#3", append: "- [ ] Sow the beans" });
		await edit(writer, { note: "3", append: "- [ ] Water the tomatoes" });

		assert.equal(await harness.snapshot(NotesSeen, stranger, context), undefined, "it has seen no note at all");
		await assert.rejects(edit(stranger, { note: "#3", append: "- [ ] Rake" }), unseen(3, "Garden"));
		await assert.rejects(edit(stranger, { note: " 3 ", state: "archived" }), unseen(3, "Garden"));
		await assert.rejects(show(stranger, "#3"), unseen(3, "Garden"));
		await assert.rejects(edit(stranger, { note: "#9", append: "- [ ] Rake" }), /There is no note "#9"/);
		// Nor into a note it has not seen, which would take another note's text and names.
		await edit(writer, { note: "Beds", create: true, summary: "Raised beds.", append: "- [ ] Paint" });
		await assert.rejects(edit(stranger, { note: "Beds", mergeInto: "#3" }), unseen(3, "Garden"));
		assert.equal((await readNotes(harness, context)).notes.find((note) => note.id === 4)?.state, "active");
		await edit(stranger, { note: "garden", append: "- [ ] Rake the leaves" });
		await edit(stranger, { note: "#3", append: "- [ ] Weed" });
		await edit(stranger, { note: "Beds", mergeInto: "#3" });

		await open(reader, "#3");
		await show(reader, "#3");
		await edit(reader, { note: "#3", append: "- [ ] Pick the beans" });

		await edit(named, { note: "vegetables", append: "- [ ] Mulch" });
		await show(named, "Vegetables");
		const garden = (await readNotes(harness, context)).notes.find((note) => note.id === 3);
		assert.equal(garden?.body.split("\n").filter((line) => line.startsWith("- [ ]")).length, 7);

		// In a conversation shared with the family, the same: by number once it wrote it, by title always.
		await harness.commit(async (tx) => {
			(await tx.doc(Thread, shared)).shared = true;
			await editNotes(tx, { note: "Chores", create: true, summary: "Who does what at home." }, page(), FAMILY);
		}, context);
		await assert.rejects(edit(shared, { note: "#5", append: "- [ ] Dishes" }), unseen(5, "Chores"));
		await assert.rejects(show(shared, "#3"), /There is no note "#3"/, "not a note of the family's");
		await edit(shared, { note: "Chores", append: "- [ ] Dishes" });
		await edit(shared, { note: "#5", append: "- [ ] Laundry" });
	});
});

test("Family and a conversation's own project, which its prompt gives, are named by number without being opened", async () => {
	await withHarness(async (harness) => {
		const create = () =>
			harness.commit(async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id, context);
		const [inProject, elsewhere] = [await create(), await create()];
		const edit = (conversation: number, args: JsonObject) =>
			noteTool(NOTE_EDIT_TOOL).execute(args, toolApi(harness, conversation, 1_000), context);
		const show = (conversation: number, note: string) =>
			noteTool(SHOW_NOTE_TOOL).execute({ note }, toolApi(harness, conversation, 1_000), context);
		const kitchen = await harness.commit(async (tx) => {
			const project = { note: "Kitchen", create: true, summary: "Redoing the kitchen.", project: true } as const;
			const { note } = await editNotes(tx, project, { ...page(), person: OWNER }, ME);
			(await tx.doc(Thread, inProject)).project = note.id;
			return note.id;
		}, context);

		await show(inProject, "#2");
		await show(inProject, `#${kitchen}`);
		assert.equal(await harness.snapshot(NotesSeen, inProject, context), undefined, "nothing recorded as opened");
		await edit(inProject, { note: `#${kitchen}`, append: "- [ ] Choose the tiles" });
		await edit(elsewhere, { note: "#2", append: "- Likes tea" });
		const unseen = new RegExp(`#${kitchen} is "Kitchen", which this conversation has not opened or written`);
		await assert.rejects(edit(elsewhere, { note: `#${kitchen}`, append: "- [ ] Paint" }), unseen);
		await assert.rejects(show(elsewhere, `#${kitchen}`), unseen, "another conversation's project");
	});
});

test("show_note says which of its lines is not a whole line of the note, and the line to give instead", async () => {
	await withHarness(async (harness) => {
		const conversation = await harness.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		const api = toolApi(harness, conversation, 1_000);
		const garden = "## Spring\n\n- [ ] Sow the beans\n- [ ] Water the tomatoes\n\n## Autumn\n\n- [ ] Rake the leaves";
		await noteTool(NOTE_EDIT_TOOL).execute(
			{ note: "Garden", create: true, summary: "What we grow.", append: garden },
			api,
			context,
		);
		const show = (anchors: { section?: string; from?: string; to?: string }) =>
			noteTool(SHOW_NOTE_TOOL).execute({ note: "Garden", ...anchors }, api, context);
		const refused = (message: string) => (error: unknown) => error instanceof NoteError && error.message === message;
		const rule = "from and to each name one whole line as note_open shows it; its list marker and box may be left out.";
		await assert.rejects(
			show({ from: "Sow" }),
			refused(`from "Sow" is not a whole line of Garden. Did you mean "- [ ] Sow the beans"? ${rule}`),
		);
		await assert.rejects(
			show({ from: "Sow the beans", to: "tomatoes" }),
			refused(
				`to "tomatoes" is not a whole line of Garden, at or after the line from names. Did you mean "- [ ] Water the tomatoes"? ${rule}`,
			),
		);
		await assert.rejects(
			show({ section: "Spring", from: "Rake" }),
			refused(
				`from "Rake" is not a whole line of Garden under "Spring". Open it to see its text as it is now. ${rule}`,
			),
		);
		await assert.rejects(
			show({ section: "Autumn leaves" }),
			refused('section "Autumn leaves" is not a heading of Garden. Open it to see its text as it is now.'),
		);
		await assert.rejects(
			show({ section: "autum" }),
			refused('section "autum" is not a heading of Garden. Did you mean "Autumn"?'),
		);
		// The line it suggests is one it takes.
		const shown = await show({ from: "- [ ] Sow the beans", to: "Water the tomatoes" });
		assert.match(JSON.stringify(shown.output), /- \[ \] Sow the beans\\n- \[ \] Water the tomatoes/);
	});
});

test("an answer that edits a note many times leaves one version, from before its first edit, which its chip puts back", async () => {
	await withHarness(async (harness) => {
		const conversation = await harness.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		const edit = (notesExtension().tools ?? []).find((tool) => tool.name === NOTE_EDIT_TOOL);
		assert.ok(edit);
		/** The run answering `message`, as Pi Durable shows it while it goes on. */
		const answering = (message: string) =>
			harness.commit(async (tx) => {
				(await tx.doc(LiveDoc, conversation)).run = { taskId: 9, inputs: [message] } as never;
			}, context);
		const append = async (line: string, at: number) =>
			(await edit.execute({ note: "Films to watch", append: line }, toolApi(harness, conversation, at), context))
				.details as NoteDetails;

		await answering("message-1");
		await edit.execute({ ...films, append: "- [ ] Dune" }, toolApi(harness, conversation, 1_000), context);
		await answering("message-2");
		// More edits than the history keeps versions, all in one answer.
		const calls: NoteDetails[] = [];
		for (let index = 0; index < 25; index++) {
			calls.push(await append(`- [ ] Film ${index}`, 2_000 + index));
		}
		const id = calls[0]?.note.id ?? 0;
		const versions = await readVersions(harness, id, context);
		assert.deepEqual(
			versions.map((version) => version.note.body),
			["- [ ] Dune"],
			"one version, from before the answer",
		);
		const answer = { before: calls[0]?.revision?.before, after: calls.at(-1)?.revision?.after ?? 0 };
		const note = (await readNotes(harness, context)).notes.find((candidate) => candidate.id === id);
		assert.equal(editState(note, versions, answer), "saved", "its chip offers Undo");

		const undo = (redo: boolean, seen: number) =>
			harness.commit(async (tx) => {
				const audience = audienceOf(await tx.doc(Thread, conversation));
				return undoEdit(tx, id, answer, seen, redo, page(3_000), audience);
			}, context);
		const undone = await undo(false, note?.revision ?? 0);
		assert.equal(undone.body, "- [ ] Dune", "back to before the answer's first edit");
		assert.equal(editState(undone, await readVersions(harness, id, context), answer), "undone");
		const redone = await undo(true, undone.revision);
		assert.match(redone.body, /^- \[ \] Dune\n\n- \[ \] Film 0\n[\s\S]*- \[ \] Film 24$/, "and done again");
		assert.equal(editState(redone, await readVersions(harness, id, context), answer), "saved");
	});
});

test("a version keeps a note as it was before another writer changed it, and restoring it can be undone too", async () => {
	await withHarness(async (harness) => {
		await harness.commit((tx) => editNotes(tx, { ...films, append: "- [ ] Dune" }, chat(3, 1_000), ME), context);
		const id = (await readNotes(harness, context)).notes.at(-1)?.id ?? 0;
		await harness.commit(
			(tx) => editNotes(tx, { note: `#${id}`, replace: [{ old: "- [ ] Dune", new: "" }] }, chat(4, 2_000), ME),
			context,
		);
		const versions = await readVersions(harness, id, context);
		assert.equal(versions.length, 1);
		assert.equal(versions[0]?.note.body, "- [ ] Dune");
		const saved = versions[0]?.by.at ?? -1;
		await assert.rejects(
			harness.commit((tx) => restoreVersion(tx, id, saved + 1, page(3_000), ME), context),
			/no such version/,
			"a version is named by when it was saved",
		);
		const restored = await harness.commit((tx) => restoreVersion(tx, id, saved, page(3_000), ME), context);
		assert.equal(restored.body, "- [ ] Dune");
		assert.equal(restored.revision, 3, "a restore is a change like any other");
		assert.equal((await readVersions(harness, id, context)).length, 2, "the note before the restore is a version");

		// A note in the trash takes no version back, as it takes no edit.
		await harness.commit((tx) => editNotes(tx, { note: `#${id}`, state: "trashed" }, page(4_000), ME), context);
		await assert.rejects(
			harness.commit((tx) => restoreVersion(tx, id, saved, page(5_000), ME), context),
			/in the trash/,
		);
	});
});

test("a link to a conversation that is not there is refused, and forgetting one makes its links plain text everywhere", async () => {
	await withHarness(async (harness) => {
		const [kept, gone] = await harness.commit(
			async (tx) => [
				(await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
				(await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			],
			context,
		);
		const edit = (change: NoteEdit, by: Source) => harness.commit((tx) => editNotes(tx, change, by, ME), context);
		await assert.rejects(
			edit({ note: "Family", append: "- Likes tea ([why](/c/999))" }, chat(kept)),
			/no conversation \/c\/999/,
		);
		// Every form of link that opens the page is checked: with a title, in brackets, from the note's page, or a
		// reference's definition.
		for (const link of ['[why](/c/998 "Why")', "[why](</c/998>)", "[why](../c/998#end)", "[why][d]\n\n[d]: /c/998"]) {
			await assert.rejects(edit({ note: "Family", append: `- ${link}` }, chat(kept)), /no conversation \/c\/998/, link);
		}
		await edit({ note: "Family", append: `- Likes tea ([why](/c/${gone}))` }, chat(kept, 1_000));
		await edit(
			{
				...films,
				append: `- [ ] Dune, [said here](/c/${gone} "there") and [here](/c/${kept}), [see][g]\n\n[g]: /c/${gone}`,
			},
			chat(gone, 2_000),
		);
		await edit({ note: "Family", append: "- Hates long flights" }, chat(gone, 3_000));
		assert.deepEqual(
			[...(notesChangedBy(await readNotes(harness, context)).get(gone) ?? [])].map((note) => note.title),
			["Family", "Films to watch"],
		);

		// A deleted conversation's page is gone: a new link to it is refused, until it is forgotten.
		await harness.commit(async (tx) => {
			(await tx.doc(Thread, gone)).visibility = "deleted";
			await forgetConversations(tx, [gone]);
		}, context);
		await assert.rejects(edit({ note: "Family", append: `- [again](/c/${gone})` }, chat(kept)), NoteError);

		const data = await readNotes(harness, context);
		const family = data.notes.find((note) => note.special === "family");
		assert.equal(
			family?.body,
			"- Likes tea (why)\n\n- Hates long flights",
			"what it wrote stays, its links plain text",
		);
		assert.deepEqual(family?.conversations, [kept]);
		assert.deepEqual(family?.changed, { by: "chat", at: 3_000 }, "no longer named as the last writer");
		assert.equal(filmsOf(data)?.body, `- [ ] Dune, said here and [here](/c/${kept}), [see][g]\n\n`);
		assert.equal(notesChangedBy(data).get(gone), undefined);
		const versions = await readVersions(harness, family?.id ?? 0, context);
		assert.ok(versions.length > 0);
		assert.ok(
			versions.every((version) => !version.note.body.includes(`/c/${gone}`) && version.by.conversation !== gone),
			"no version links or names it",
		);
	});
});

test("notes stored as lists of items open as Markdown, with their versions, and take edits from there, You as the owner's", async () => {
	const dir = mkdtempSync(join(tmpdir(), "mamilou-notes-v1-"));
	const storage = async () => SqliteStorage.open(await openNodeSqliteDatabase(join(dir, "app.sqlite")));
	const v1 = <T extends object>(kind: string, family?: true) =>
		({ kind, version: 1, scope: "session", initial: () => ({}), checkpointWhen: () => false, family }) as never as T;
	const OldNotes = defineDoc<JsonObject>(v1("app.notes"));
	const OldHistory = defineDocFamily<JsonObject, null>(v1("app.note-history", true));
	const item = (text: string, conversation: number) => ({ id: conversation * 10, text, created: chat(conversation) });
	// You as version 1 kept it, beside Family: the person's own special note, before there were people.
	const nobody = { by: "page", at: 0 };
	const you = {
		id: 1,
		special: "you",
		title: "You",
		summary: "",
		aliases: [],
		body: "",
		state: "active",
		created: nobody,
		changed: nobody,
		items: [item("Prefers short answers", 3)],
	};
	const old = await Harness.open(
		await storage(),
		{ models: buildModels(FAUX_MODELS).models, registry: createRegistry() },
		context,
	);
	await old.commit(async (tx) => {
		const doc = await tx.doc(OldNotes);
		Object.assign(doc, { next: 40, notes: [you, initialNotes().notes[0]], erasures: 0 });
		const history = await tx.doc(OldHistory, "1", null);
		Object.assign(history, { versions: [{ by: chat(3), note: { ...you, items: [] } }], erasures: 0 });
	}, context);
	await old.close(context);

	const registry = createRegistry();
	registry.install(notesExtension());
	const harness = await Harness.open(await storage(), { models: buildModels(FAUX_MODELS).models, registry }, context);
	try {
		const data = await readNotes(harness, context);
		assert.equal(data.notes[0]?.body, "- Prefers short answers");
		assert.deepEqual(data.notes[0]?.conversations, [3]);
		// You is a topic note of the owner's now, under their name, still answering to You; Family stays the family's.
		assert.equal(data.notes[0]?.special, undefined);
		assert.equal(data.notes[0]?.title, "Me");
		assert.equal(data.notes[0]?.owner, OWNER);
		assert.deepEqual(data.notes[0]?.aliases, ["You"]);
		assert.equal(data.notes[1]?.special, "family");
		assert.equal(data.notes[1]?.owner, undefined);
		assert.equal(notesFor(data, FAMILY).notes.length, 1, "a shared conversation does not see it");
		assert.equal((await readVersions(harness, 1, context))[0]?.note.body, "");
		await harness.commit((tx) => editNotes(tx, { note: "You", append: "- Tea" }, chat(4, 5_000), ME), context);
		assert.equal((await readNotes(harness, context)).notes[0]?.body, "- Prefers short answers\n\n- Tea");
		assert.equal((await readVersions(harness, 1, context)).length, 2);
	} finally {
		await harness.close(context);
		rmSync(dir, { recursive: true, force: true });
	}
});

test("only a note in the trash is deleted for good, with its versions", async () => {
	await withHarness(async (harness) => {
		await harness.commit((tx) => editNotes(tx, { ...films }, chat(3, 1_000), ME), context);
		const id = (await readNotes(harness, context)).notes.at(-1)?.id ?? 0;
		assert.deepEqual(await harness.commit((tx) => purgeNotes(tx, [id]), context), []);
		await harness.commit((tx) => editNotes(tx, { note: `#${id}`, state: "trashed" }, page(2_000), ME), context);
		assert.equal((await readVersions(harness, id, context)).length, 1);
		assert.deepEqual(await harness.commit((tx) => purgeNotes(tx, [id]), context), [id]);
		assert.equal((await readNotes(harness, context)).notes.length, 1, "Family is left");
		assert.deepEqual(await readVersions(harness, id, context), []);
	});
});

test("a person sees their own notes and the family's, a shared conversation only the family's, and never another's", () => {
	const marie = { person: "marie@localhost" } as const;
	let data = initialNotes();
	data = applyEdit(data, { ...films, append: "- [ ] Dune" }, chat(3), FAMILY).data;
	data = applyEdit(data, { note: "Gift ideas", create: true, summary: "For Marie's birthday." }, chat(4), ME).data;
	const gifts = data.notes.find((note) => note.title === "Gift ideas");
	assert.equal(gifts?.owner, OWNER);
	assert.deepEqual(
		notesFor(data, ME).notes.map((note) => note.title),
		["Family", "Films to watch", "Gift ideas"],
	);
	assert.deepEqual(
		notesFor(data, marie).notes.map((note) => note.title),
		["Family", "Films to watch"],
	);
	assert.deepEqual(
		notesFor(data, FAMILY).notes.map((note) => note.title),
		["Family", "Films to watch"],
	);
	// Another person's note is one there is none of, by name or number, and the list of notes does not name it.
	assert.throws(
		() => applyEdit(notesFor(data, marie), { note: "Gift ideas", append: "x" }, chat(5), marie),
		(error) => error instanceof NoteError && !error.message.includes("Gift ideas (#"),
	);
	assert.throws(
		() => applyEdit(notesFor(data, marie), { note: `#${gifts?.id}`, append: "x" }, chat(5), marie),
		NoteError,
	);
	// The index of a private conversation marks the family's notes; a shared one's holds no one's own.
	assert.match(notesPrompt(notesFor(data, ME), ME), /- Films to watch \(#\d+, the family's\): /);
	assert.match(notesPrompt(notesFor(data, ME), ME), /- Gift ideas \(#\d+\): For Marie's birthday\./);
	assert.doesNotMatch(notesPrompt(notesFor(data, FAMILY), FAMILY), /Gift ideas/);
});

test("a note given to the family keeps what it said while it was private from everyone but its owner", async () => {
	await withHarness(async (harness) => {
		const owned = (at: number): Source => ({ ...page(at), person: OWNER });
		await harness.commit(
			(tx) => editNotes(tx, { ...films, append: "- [ ] Dune\n- Surprise for Marie" }, chat(3, 1_000), ME),
			context,
		);
		const id = (await readNotes(harness, context)).notes.at(-1)?.id ?? 0;
		// The owner takes the private line out on the page, then gives the note to the family.
		await harness.commit(
			(tx) => editNotes(tx, { note: `#${id}`, replace: [{ old: "- Surprise for Marie", new: "" }] }, owned(2_000), ME),
			context,
		);
		await harness.commit((tx) => editNotes(tx, { note: `#${id}`, family: true }, owned(3_000), ME), context);
		const versions = await readVersions(harness, id, context);
		const secret = versions.find((version) => version.note.body.includes("Surprise"));
		assert.ok(secret, "the history holds the line its owner took out");
		const marie = { person: "marie@localhost" } as const;
		await assert.rejects(
			harness.commit((tx) => restoreVersion(tx, id, secret.by.at, owned(4_000), marie), context),
			/no such version/,
			"another person cannot put the private version back",
		);
		const restored = await harness.commit((tx) => restoreVersion(tx, id, secret.by.at, owned(4_000), ME), context);
		assert.match(restored.body, /Surprise/, "its owner still can");
	});
});

test("a note goes to the family only from its owner's page, and is never merged across people", () => {
	let data = initialNotes();
	data = applyEdit(data, { ...films, append: "- [ ] Dune" }, chat(3), ME).data;
	data = applyEdit(data, { note: "Shows", create: true, summary: "Series." }, chat(3), FAMILY).data;
	const owned = { ...page(), person: OWNER };
	assert.throws(() => applyEdit(data, { note: "Films to watch", family: true }, chat(3), ME), /Only the person/);
	assert.throws(
		() => applyEdit(data, { note: "Films to watch", family: true }, { ...page(), person: "marie@localhost" }, ME),
		/Only the person/,
	);
	assert.throws(
		() => applyEdit(data, { note: "Films to watch", mergeInto: "Shows" }, chat(3), ME),
		/not read by the same people/,
	);
	const given = applyEdit(data, { note: "Films to watch", family: true }, owned, ME);
	assert.equal(given.note.owner, undefined);
	assert.match(given.report, /the family's now/);
});

test("the people section says who the model talks with, and that a shared conversation is everyone's", () => {
	const people = { names: { "marie@localhost": "Marie-Claire" } };
	assert.match(peoplePrompt(ME, OWNER, people), /^You are talking with Me, in a conversation only they read\./);
	assert.match(peoplePrompt({ person: "marie@localhost" }, "marie@localhost", people), /talking with Marie-Claire/);
	const shared = peoplePrompt(FAMILY, "marie@localhost", people);
	assert.match(shared, /shared with the family/);
	assert.match(shared, /each of their messages gives their name after its <context> block\. Marie-Claire started it/);
	assert.match(shared, /every note you start here is the family's/);
});
