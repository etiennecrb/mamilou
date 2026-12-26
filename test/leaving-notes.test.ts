// The notes, projects and documents of a person who left the family, once the administrator removes them: theirs are
// erased for good for every reader, with their versions and their libraries, and from every revision Pi Durable
// stored; a note they gave to the family stays, without the versions saved while it was theirs; everyone else's and
// the family's stay as they are. Each test runs what the removal's one commit runs for the notes, on its own database.
import "./instance.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { buildModels } from "../src/agent/build-models.ts";
import { forgetConversations } from "../src/agent/forget.ts";
import { notesNeeds } from "../src/agent/notes-needs.ts";
import { FAUX_MODELS } from "../src/config.ts";
import { openDatabase } from "../src/extensions/conversations/threads.ts";
import { addToLibrary, Library, setDescription, writeLibrary } from "../src/extensions/library/library.ts";
import { applyEdit, type NoteEdit } from "../src/extensions/notes/note-edit.ts";
import { initialNotes, type Source } from "../src/extensions/notes/note-model.ts";
import { removeNotesOf } from "../src/extensions/notes/notebook.ts";
import { editNotes, Notes, notesFor, notesOf, readNotes, readVersions } from "../src/extensions/notes/notes.ts";
import { type Audience, FAMILY } from "../src/extensions/people/people.ts";
import { notWhole, storedRevisions } from "./revisions.ts";

/** The administrator, who stays; Marie, who leaves; Léa, who stays. */
const OWNER = "me@localhost";
const MARIE = "marie@localhost";
const LEA = "lea@localhost";

/** The documents the notes' part of a removal changes. */
const KINDS = ["notes.notebook", "notes.versions", "library.files"] as const;

const HOUR_MS = 60 * 60 * 1000;
/** A change `person` makes on a page, `hours` in: far enough from the one before to make a version. */
const page = (person: string, hours: number): Source => ({ by: "page", at: hours * HOUR_MS, person });
const pdf = (name: string, sha: string) => ({ sha: sha.repeat(64), name, size: 20, type: "application/pdf" });

/** A Harness on a database file of its own, opened as the app opens its own, closed and removed after `run`. */
async function withDatabase(run: (harness: Harness, path: string) => Promise<void>) {
	const dir = mkdtempSync(join(tmpdir(), "mamilou-leaving-notes-"));
	try {
		const path = join(dir, "app.sqlite");
		const { storage } = await openDatabase(path);
		const options = { models: buildModels(FAUX_MODELS).models, registry: createRegistry() };
		const harness = await Harness.open(storage, options, context);
		try {
			await run(harness, path);
		} finally {
			await harness.close(context);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** One edit of the notes for `audience`, in a commit of its own. Returns the note's id. */
async function edit(harness: Harness, change: NoteEdit, by: Source, audience: Audience): Promise<number> {
	return (await harness.commit((tx) => editNotes(tx, change, by, audience, notesNeeds.hasPage), context)).note.id;
}

/** One change of library `note`, in a commit of its own. */
function library(harness: Harness, note: number, change: Parameters<typeof writeLibrary>[2]): Promise<void> {
	return harness.commit((tx) => writeLibrary(tx, note, change), context);
}

/**
 * Every note, and the versions and the library of each of notes `ids`, as stored now. A history never written reads as
 * an empty one, which reading it in a commit stores.
 */
async function everything(harness: Harness, ids: readonly number[]) {
	return {
		notes: await harness.snapshot(Notes, context),
		histories: await Promise.all(ids.map((id) => readVersions(harness, id, context))),
		libraries: await Promise.all(ids.map((id) => harness.snapshot(Library, String(id), context))),
	};
}

/** The revisions stored at `path`, of the documents a removal changes, that hold `text`. */
function holding(path: string, text: string) {
	return storedRevisions(path, KINDS).filter((revision) => revision.content.includes(text));
}

/**
 * A note Marie wrote for herself, deleted a line of, then gave to the family, which Léa and a shared conversation then
 * changed: two versions from while it was hers, then two of the family's. Returns its id.
 */
async function jamRecipes(harness: Harness): Promise<number> {
	const marie = { person: MARIE } as const;
	const jam = await edit(
		harness,
		{ note: "Jam recipes", create: true, summary: "How we make jam.", append: "- Plum jam\n- medlar-private-line" },
		page(MARIE, 1),
		marie,
	);
	const without = { old: "\n- medlar-private-line", new: "" };
	await edit(harness, { note: `#${jam}`, replace: [without] }, page(MARIE, 2), marie);
	await edit(harness, { note: `#${jam}`, family: true }, page(MARIE, 3), marie);
	await edit(harness, { note: `#${jam}`, append: "- Fig jam" }, page(LEA, 4), { person: LEA });
	await edit(harness, { note: `#${jam}`, append: "- Pear jam" }, { by: "chat", at: 5 * HOUR_MS }, FAMILY);
	return jam;
}

/** What only Marie's notes, projects and documents say: gone from every stored revision once she is removed. */
const HERS = [
	"Marie diary",
	"wisteria-secret-one",
	"wisteria-secret-two",
	"quince-old-plan",
	"Marie shed project",
	"marie-shed-quote.pdf",
	"carpenter-described",
	"medlar-private-line",
];

/**
 * A family's notes: Marie's diary with several versions, a note of hers in the trash, a project of hers with a document
 * in its library, and her jam recipes given to the family; Léa's reading list; and the family's own, Family and a
 * project with a document Marie added.
 */
async function familyNotes(harness: Harness) {
	const marie = { person: MARIE } as const;
	const lea = { person: LEA } as const;
	const diary = await edit(
		harness,
		{ note: "Marie diary", create: true, summary: "What Marie keeps to herself.", append: "- wisteria-secret-one" },
		page(MARIE, 1),
		marie,
	);
	await edit(harness, { note: `#${diary}`, append: "- wisteria-secret-two" }, page(MARIE, 2), marie);
	const rewritten = { old: "- wisteria-secret-one", new: "- Rewritten" };
	await edit(harness, { note: `#${diary}`, replace: [rewritten] }, page(MARIE, 3), marie);

	const trashed = await edit(
		harness,
		{ note: "Old plan", create: true, summary: "A plan given up.", append: "- quince-old-plan" },
		page(MARIE, 1),
		marie,
	);
	await edit(harness, { note: `#${trashed}`, state: "trashed" }, page(MARIE, 2), marie);

	const shed = await edit(
		harness,
		{ note: "Marie shed project", create: true, summary: "Building the shed.", project: true },
		page(MARIE, 1),
		marie,
	);
	await library(
		harness,
		shed,
		(data) => addToLibrary(data, pdf("marie-shed-quote.pdf", "a"), page(MARIE, 2), "separate").data,
	);
	await library(harness, shed, (data) => setDescription(data, 1, "The quote, carpenter-described.", "en"));

	const jam = await jamRecipes(harness);

	const reading = await edit(
		harness,
		{ note: "Lea reading list", create: true, summary: "What Lea wants to read.", append: "- Dune" },
		page(LEA, 1),
		lea,
	);
	await edit(harness, { note: `#${reading}`, append: "- Emma" }, page(LEA, 2), lea);

	const family = await edit(harness, { note: "Family", append: "- Lives in Lyon" }, page(MARIE, 1), marie);
	const house = await edit(
		harness,
		{ note: "House works", create: true, summary: "The works on the house.", project: true },
		page(OWNER, 1),
		FAMILY,
	);
	await library(
		harness,
		house,
		(data) => addToLibrary(data, pdf("house-plan.pdf", "c"), page(MARIE, 2), "separate").data,
	);
	return { diary, trashed, shed, jam, reading, family, house };
}

test("the dialog that removes a person counts their notes and their projects, in any state", () => {
	const marie = { person: MARIE } as const;
	let data = initialNotes();
	const make = (change: NoteEdit, audience: Audience = marie) => {
		data = applyEdit(data, change, page(MARIE, 1), audience).data;
	};
	make({ note: "Diary", create: true, summary: "Hers." });
	make({ note: "Old plan", create: true, summary: "Given up." });
	make({ note: "Old plan", state: "trashed" });
	make({ note: "Archive", create: true, summary: "Put away." });
	make({ note: "Archive", state: "archived" });
	make({ note: "Shed", create: true, summary: "Building it.", project: true });
	make({ note: "House works", create: true, summary: "The family's.", project: true }, FAMILY);
	make({ note: "Reading", create: true, summary: "Lea's." }, { person: LEA });
	assert.deepEqual(notesOf(data, MARIE), { notes: 3, projects: 1 });
	assert.deepEqual(notesOf(data, LEA), { notes: 1, projects: 0 });
	assert.deepEqual(notesOf(data, OWNER), { notes: 0, projects: 0 });
});

test("removing a person erases their notes, projects, versions and documents, for every reader and from every stored revision", async () => {
	await withDatabase(async (harness, path) => {
		const { diary, trashed, shed } = await familyNotes(harness);
		const theirs = [diary, trashed, shed];
		assert.equal((await readVersions(harness, diary, context)).length, 2);
		assert.equal((await harness.snapshot(Library, String(shed), context))?.files.length, 1);
		for (const text of HERS) {
			assert.ok(holding(path, text).length > 0, `a stored revision holds ${text}`);
		}
		assert.deepEqual(notesOf(await readNotes(harness, context), MARIE), { notes: 2, projects: 1 });

		assert.deepEqual(await harness.commit((tx) => removeNotesOf(tx, MARIE), context), theirs);

		const data = await readNotes(harness, context);
		assert.deepEqual(notesOf(data, MARIE), { notes: 0, projects: 0 });
		for (const audience of [{ person: MARIE }, { person: OWNER }, { person: LEA }, FAMILY]) {
			const seen = notesFor(data, audience).notes;
			assert.ok(!seen.some((note) => theirs.includes(note.id) || note.owner === MARIE));
		}
		for (const id of theirs) {
			assert.deepEqual(await readVersions(harness, id, context), []);
			assert.deepEqual((await harness.snapshot(Library, String(id), context))?.files, []);
		}
		for (const text of HERS) {
			assert.deepEqual(holding(path, text), [], `no stored revision holds ${text}`);
		}
		// What she shared stays, and so does her address where a shared thing says who wrote or added it.
		assert.ok(holding(path, "Plum jam").length > 0);
		assert.ok(holding(path, MARIE).length > 0);
	});
});

test("a note a person who left gave to the family stays with the family's versions, without those saved while it was theirs", async () => {
	await withDatabase(async (harness) => {
		const { jam } = await familyNotes(harness);
		const owners = async () => (await readVersions(harness, jam, context)).map((version) => version.note.owner);
		assert.deepEqual(await owners(), [MARIE, MARIE, undefined, undefined]);
		const note = async () => (await readNotes(harness, context)).notes.find((candidate) => candidate.id === jam);
		const before = await note();

		await harness.commit((tx) => removeNotesOf(tx, MARIE), context);

		assert.deepEqual(await note(), before, "the note itself is as it was");
		assert.equal(before?.body, "- Plum jam\n\n- Fig jam\n\n- Pear jam");
		assert.equal(before?.created.person, MARIE, "and still says who started it");
		const versions = await readVersions(harness, jam, context);
		assert.deepEqual(await owners(), [undefined, undefined]);
		assert.deepEqual(
			versions.map((version) => [version.by.person, version.note.body]),
			[
				[LEA, "- Plum jam"],
				[undefined, "- Plum jam\n\n- Fig jam"],
			],
		);
	});
});

test("a person who left with no note of their own leaves no line they deleted before sharing in any stored revision", async () => {
	await withDatabase(async (harness, path) => {
		const jam = await jamRecipes(harness);
		assert.deepEqual([...new Set(holding(path, "medlar-private-line").map((revision) => revision.kind))].sort(), [
			"notes.notebook",
			"notes.versions",
		]);

		assert.deepEqual(await harness.commit((tx) => removeNotesOf(tx, MARIE), context), []);

		assert.deepEqual(holding(path, "medlar-private-line"), []);
		const changed = new Set(["notes.notebook ", `notes.versions ${jam}`]);
		assert.deepEqual(
			notWhole(storedRevisions(path, KINDS)).filter((document) => changed.has(document)),
			[],
			"both are stored whole",
		);
		assert.ok(holding(path, "Pear jam").length > 0);
	});
});

test("a document a person who left had removed from their project is in no stored revision either", async () => {
	await withDatabase(async (harness, path) => {
		const shed = await edit(
			harness,
			{ note: "Shed", create: true, summary: "Building the shed.", project: true },
			page(MARIE, 1),
			{ person: MARIE },
		);
		await library(
			harness,
			shed,
			(data) => addToLibrary(data, pdf("marie-bank-letter.pdf", "d"), page(MARIE, 2), "separate").data,
		);
		// As earlier versions of the app removed one, its name left in the older revisions.
		await library(harness, shed, (data) => ({ ...data, files: [] }));
		assert.deepEqual((await harness.snapshot(Library, String(shed), context))?.files, []);
		assert.ok(holding(path, "marie-bank-letter.pdf").length > 0);

		await harness.commit((tx) => removeNotesOf(tx, MARIE), context);

		assert.deepEqual(holding(path, "marie-bank-letter.pdf"), []);
		assert.deepEqual(
			notWhole(storedRevisions(path, ["library.files"])).filter((document) => document === `library.files ${shed}`),
			[],
		);
	});
});

test("removing a person leaves every other person's notes and the family's notes and documents as they are, and a second time changes nothing", async () => {
	await withDatabase(async (harness, path) => {
		const { diary, trashed, shed, jam, reading, family, house } = await familyNotes(harness);
		const staying = [reading, family, house];
		const kept = async () => {
			const all = await everything(harness, staying);
			return { ...all, notes: all.notes?.notes.filter((note) => staying.includes(note.id)) };
		};
		const before = await kept();
		assert.equal(before.notes?.length, 3);
		assert.equal(before.histories[0]?.length, 1, "Léa's note has a version");
		assert.equal(before.libraries[2]?.files[0]?.added.person, MARIE, "Marie added the family's document");

		await harness.commit((tx) => removeNotesOf(tx, MARIE), context);
		assert.deepEqual(await kept(), before);
		assert.deepEqual(
			notesFor(await readNotes(harness, context), { person: LEA }).notes.map((note) => note.title),
			["Family", "Jam recipes", "Lea reading list", "House works"],
		);

		const all = [diary, trashed, shed, jam, ...staying];
		const once = await everything(harness, all);
		const stored = storedRevisions(path, KINDS);
		assert.deepEqual(await harness.commit((tx) => removeNotesOf(tx, MARIE), context), []);
		assert.deepEqual(await everything(harness, all), once);
		assert.deepEqual(storedRevisions(path, KINDS), stored, "nothing more is stored");
	});
});

test("a person's notes are erased in the commit that deleted their conversations, after it wrote to a table", async () => {
	await withDatabase(async (harness) => {
		const gone = await harness.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		const from: Source = { by: "chat", at: HOUR_MS, conversation: gone };
		const diary = await edit(harness, { note: "Marie diary", create: true, summary: "Hers.", append: "- Tea" }, from, {
			person: MARIE,
		});
		const trips = await edit(harness, { note: "Trips", create: true, summary: "Where we go." }, from, FAMILY);

		await harness.commit(async (tx) => {
			await forgetConversations(tx, [gone]);
			await tx.createConversation({ ownership: { kind: "ownerless" } });
			assert.deepEqual(await removeNotesOf(tx, MARIE), [diary]);
		}, context);

		const notes = (await readNotes(harness, context)).notes;
		assert.deepEqual(
			notes.map((note) => note.id),
			[2, trips],
		);
		assert.equal(notes[1]?.created.conversation, undefined, "the family's note no longer names the conversation");
	});
});

test("a note of the family's no longer says it was merged into a note erased with a person who left", async () => {
	await withDatabase(async (harness) => {
		const marie = { person: MARIE } as const;
		const trips = await edit(
			harness,
			{ note: "Trips", create: true, summary: "Where she goes." },
			page(MARIE, 1),
			marie,
		);
		const old = await edit(
			harness,
			{ note: "Trips 2028", create: true, summary: "That year's.", append: "- Lisbon" },
			page(MARIE, 1),
			marie,
		);
		await edit(harness, { note: `#${old}`, mergeInto: `#${trips}` }, page(MARIE, 2), marie);
		await edit(harness, { note: `#${old}`, family: true }, page(MARIE, 3), marie);
		const merged = async () => (await readNotes(harness, context)).notes.find((note) => note.id === old);
		assert.equal((await merged())?.mergedInto, trips);

		assert.deepEqual(await harness.commit((tx) => removeNotesOf(tx, MARIE), context), [trips]);

		const after = await merged();
		assert.deepEqual([after?.title, after?.state, after?.owner], ["Trips 2028", "archived", undefined]);
		assert.ok(after !== undefined && !("mergedInto" in after));
	});
});
