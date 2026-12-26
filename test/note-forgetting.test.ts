// What the notes, the libraries and the routines forget: a deleted conversation, document or note is named by nothing
// stored, in no older revision either.
import "./instance.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { defineExtension, defineTask, type Harness } from "@earendil-works/pi-durable";
import { forgetAtStart, forgetConversations } from "../src/agent/forget.ts";
import { notesNeeds } from "../src/agent/notes-needs.ts";
import type { StoredFile } from "../src/extensions/conversations/files.ts";
import { openDatabase, Thread } from "../src/extensions/conversations/threads.ts";
import {
	addToLibrary,
	Library,
	removeFromLibrary,
	restoreLibraryVersion,
	writeLibrary,
} from "../src/extensions/library/library.ts";
import { collectIntoProject } from "../src/extensions/library/library-tools.ts";
import type { NoteEdit } from "../src/extensions/notes/note-edit.ts";
import { NOTE_EDIT_TOOL, type Source, TRASH_DAYS } from "../src/extensions/notes/note-model.ts";
import { NoteError } from "../src/extensions/notes/note-names.ts";
import { emptyTrash } from "../src/extensions/notes/notebook.ts";
import {
	editNotes,
	notesChangedBy,
	purgeNotes,
	readNotes,
	readVersions,
	restoreVersion,
} from "../src/extensions/notes/notes.ts";
import { type Routine, RoutineRuns, Routines } from "../src/extensions/routines/routines.ts";
import { plain } from "../src/shared/stored.ts";
import {
	chat,
	DAY_MS,
	films,
	filmsOf,
	ME,
	noteTool,
	OWNER,
	opened,
	page,
	toolApi,
	twoConversations,
	withHarness,
} from "./notes-fixture.ts";
import { FORGETTING, names, naming, notWhole, storedRevisions } from "./revisions.ts";

/** A routine as the Scheduled page sets one up, the owner's. */
const MORNING = {
	id: 1,
	title: "Morning",
	prompt: "What is on?",
	rule: { repeat: "daily", time: "07:30" },
	setBy: OWNER,
	setAt: 1,
	changedBy: OWNER,
	changedAt: 1,
} satisfies Routine;

/** A plan the assistant handed over, and a photo the person sent. */
const PLAN: StoredFile = {
	sha: "e".repeat(64),
	name: "plan.pdf",
	size: 20,
	type: "application/pdf",
	origin: "artifact",
};

const PHOTO: StoredFile = { sha: "d".repeat(64), name: "photo.jpg", size: 10, type: "image/jpeg", origin: "upload" };

/** The app's database, opened as the app opens it (`openDatabase`), at `path`. */
type OnDisk = { path: string } & Awaited<ReturnType<typeof openDatabase>>;

/** As `withHarness`, on a database file opened as the app opens its own, removed after. */
async function withDatabase(run: (harness: Harness, disk: OnDisk) => Promise<void>) {
	const dir = mkdtempSync(join(tmpdir(), "mamilou-notes-"));
	try {
		const path = join(dir, "app.sqlite");
		const disk = { path, ...(await openDatabase(path)) };
		await opened(disk.storage, [], (harness) => run(harness, disk));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("a link to a conversation that is not there is refused, and forgetting one makes its links plain text everywhere", async () => {
	await withHarness(async (harness) => {
		const [kept, gone] = await twoConversations(harness);
		const edit = (change: NoteEdit, by: Source) =>
			harness.commit((tx) => editNotes(tx, change, by, ME, notesNeeds.hasPage), context);
		await assert.rejects(
			edit({ note: "Family", append: "- Likes tea ([why](/c/999))" }, chat(kept)),
			/no conversation \/c\/999/,
		);
		// Every form of link that opens the page is checked: with a title, in brackets, from the note's page, or a
		// reference's definition.
		for (const link of ['[why](/c/998 "Why")', "[why](</c/998>)", "[why](../c/998#end)", "[why][d]\n\n[d]: /c/998"]) {
			await assert.rejects(edit({ note: "Family", append: `- ${link}` }, chat(kept)), /no conversation \/c\/998/, link);
		}
		await assert.rejects(edit({ ...films, summary: "Films, [why](/c/998)." }, chat(kept)), /no conversation \/c\/998/);
		await edit({ note: "Family", append: `- Likes tea ([why](/c/${gone}))` }, chat(kept, 1_000));
		await edit(
			{
				...films,
				summary: `Films to watch, as [we said](/c/${gone}).`,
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
		assert.equal(filmsOf(data)?.summary, "Films to watch, as we said.");
		assert.equal(notesChangedBy(data).get(gone), undefined);
		const versions = await readVersions(harness, family?.id ?? 0, context);
		assert.ok(versions.length > 0);
		assert.ok(
			versions.every((version) => !version.note.body.includes(`/c/${gone}`) && version.by.conversation !== gone),
			"no version links or names it",
		);
	});
});

test("deleting a conversation drops every stored revision that named it, and a note or a file still goes back a version", async () => {
	await withDatabase(async (harness, { path, db }) => {
		// Opened as the app opens its database, which overwrites what it drops.
		assert.equal((await db.get<{ secure_delete: number }>("PRAGMA secure_delete"))?.secure_delete, 1);
		const [kept, gone] = await twoConversations(harness);
		const edit = (change: NoteEdit, by: Source) =>
			harness.commit((tx) => editNotes(tx, change, by, ME, notesNeeds.hasPage), context);
		await edit({ note: "Family", append: "- Likes tea" }, chat(kept, 1_000));
		await edit({ note: "Family", append: `- Hates long flights ([why](/c/${gone}))` }, chat(gone, 2_000));
		const kitchen = (await edit({ note: "Kitchen", create: true, summary: "The kitchen.", project: true }, page(3_000)))
			.note.id;
		await edit({ note: "Kitchen", append: "- Blue tiles" }, chat(gone, 4_000));
		await edit({ note: "Kitchen", append: "- Oak floor" }, chat(kept, 4_000_000));

		// Its file in the project's library, then a new version of it from the conversation that stays.
		await harness.commit(async (tx) => {
			(await tx.doc(Thread, gone)).project = kitchen;
			(await tx.doc(Thread, kept)).project = kitchen;
		}, context);
		const collect = (id: number, file: StoredFile, by: Source) =>
			harness.commit((tx) => collectIntoProject(tx, id as never, [file], by), context);
		await collect(kept, PHOTO, chat(kept, 4_500));
		await collect(gone, PLAN, { ...chat(gone, 5_000), person: OWNER });
		await collect(kept, { ...PLAN, sha: "f".repeat(64) }, chat(kept, 6_000));

		// A routine proposed in it, and its run in it after one in the conversation that stays.
		const run = (due: number, conversation: number, text: string) =>
			({ due, at: due, conversation, state: "answered", text }) as never;
		await harness.commit(async (tx) => {
			(await tx.doc(Routines)).routines = [{ ...MORNING, from: gone, call: "call-1" }];
			(await tx.doc(RoutineRuns, "1", null)).runs = [run(1_000, kept, "Nothing on")];
		}, context);
		await harness.commit(async (tx) => {
			const runs = await tx.doc(RoutineRuns, "1", null);
			runs.runs = [run(2_000, gone, "Three things today"), ...plain(runs.runs)];
		}, context);

		const before = storedRevisions(path);
		for (const kind of FORGETTING) {
			assert.ok(
				before.some((revision) => revision.kind === kind && names(revision, gone)),
				`a stored revision of ${kind} names it`,
			);
		}
		await harness.commit(async (tx) => {
			(await tx.doc(Thread, gone)).visibility = "deleted";
			await forgetConversations(tx, [gone]);
		}, context);
		assert.deepEqual(naming(path, [gone]), [], "no stored revision names it");
		assert.ok(naming(path, [kept]).length > 0, "the conversation that stays is still named");
		// Each document that named it is stored whole, and its older revisions are dropped.
		const named = new Set(before.filter((revision) => names(revision, gone)).map((r) => `${r.kind} ${r.key}`));
		assert.deepEqual(
			notWhole(storedRevisions(path)).filter((document) => named.has(document)),
			[],
		);

		// What it wrote stays, unnamed: a file keeps who added it and when, a run its line.
		const family = (await readNotes(harness, context)).notes.find((note) => note.special === "family");
		assert.equal(family?.body, "- Likes tea\n\n- Hates long flights (why)");
		const library = await harness.snapshot(Library, String(kitchen), context);
		const file = library?.files.find((listed) => listed.name === "plan.pdf");
		assert.ok(file);
		const added = { by: "chat", at: 5_000, person: OWNER };
		assert.deepEqual(file.added, added);
		assert.deepEqual(
			file.versions.map((version) => version.by),
			[added],
		);
		const routine = (await harness.snapshot(Routines, context))?.routines[0];
		assert.deepEqual([routine?.title, routine?.from, routine?.call], ["Morning", undefined, "call-1"]);
		const runs = (await harness.snapshot(RoutineRuns, "1", context))?.runs ?? [];
		assert.deepEqual(
			runs.map((listed) => [listed.text, listed.conversation]),
			[
				["Three things today", undefined],
				["Nothing on", kept],
			],
		);

		// The Notes and Documents pages still put an earlier version back.
		const tiles = (await readVersions(harness, kitchen, context)).find(
			(version) => version.note.body === "- Blue tiles",
		);
		assert.ok(tiles);
		await harness.commit((tx) => restoreVersion(tx, kitchen, tiles.by.at, page(7_000_000), ME), context);
		const restored = (await readNotes(harness, context)).notes.find((note) => note.id === kitchen);
		assert.equal(restored?.body, "- Blue tiles");
		await harness.commit(
			(tx) => writeLibrary(tx, kitchen, (data) => restoreLibraryVersion(data, file.id, 5_000, page(7_000_000))),
			context,
		);
		const back = (await harness.snapshot(Library, String(kitchen), context))?.files.find((f) => f.id === file.id);
		assert.equal(back?.current.sha, PLAN.sha);
		assert.deepEqual(naming(path, [gone]), []);
	});
});

test("a document deleted from a library, or with its project's note, leaves its name in no stored revision", async () => {
	await withDatabase(async (harness, { path }) => {
		const edit = (change: NoteEdit, at: number) =>
			harness.commit((tx) => editNotes(tx, change, page(at), ME, notesNeeds.hasPage), context);
		const kitchen = (await edit({ note: "Kitchen", create: true, summary: "The kitchen.", project: true }, 1_000)).note;
		const change = (by: Parameters<typeof writeLibrary>[2]) =>
			harness.commit((tx) => writeLibrary(tx, kitchen.id, by), context);
		const kept = (name: string) =>
			storedRevisions(path, ["library.files"]).some(({ content }) => content.includes(name));
		await change((data) => addToLibrary(data, { ...PLAN, name: "Quote.pdf" }, page(2_000), "version").data);
		await change((data) => addToLibrary(data, { ...PHOTO, name: "Tiles.jpg" }, page(3_000), "version").data);
		assert.ok(kept("Quote.pdf") && kept("Tiles.jpg"));

		await change((data) => removeFromLibrary(data, 1));
		assert.equal(kept("Quote.pdf"), false);
		assert.ok(kept("Tiles.jpg"));

		await edit({ note: "Kitchen", project: false, state: "trashed" }, 4_000);
		await harness.commit((tx) => emptyTrash(tx, 4_000 + TRASH_DAYS * DAY_MS), context);
		assert.equal(kept("Tiles.jpg"), false);
	});
});

test("a start that erased a conversation stores every note, library and routine whole, dropping what still named it", async () => {
	await withDatabase(async (harness, { path, storage }) => {
		const [kept, gone] = await twoConversations(harness);
		// What it wrote, each gone from the current value before it was deleted, by a change that was not marked as one
		// that erases: a file of the library, the runs of a routine, and that routine, which it proposed.
		await harness.commit(
			(tx) => writeLibrary(tx, 2, (data) => addToLibrary(data, PHOTO, chat(kept), "separate").data),
			context,
		);
		await harness.commit(
			(tx) => writeLibrary(tx, 2, (data) => addToLibrary(data, PLAN, chat(gone, 2_000), "separate").data),
			context,
		);
		await harness.commit(async (tx) => {
			Object.assign(await tx.doc(Routines), { next: 3, routines: [MORNING] });
			(await tx.doc(RoutineRuns, "1", null)).runs = [];
		}, context);
		await harness.commit(async (tx) => {
			(await tx.doc(Routines)).routines = [{ ...MORNING, id: 2, from: gone, call: "call-2" }];
			(await tx.doc(RoutineRuns, "1", null)).runs = [
				{ due: 2_000, at: 2_000, conversation: gone, state: "answered", text: "Three things today" },
			];
		}, context);
		await harness.commit(async (tx) => {
			const library = await tx.doc(Library, "2", null);
			library.files = plain(library.files).filter((file) => file.name !== PLAN.name);
			(await tx.doc(Routines)).routines = [];
			(await tx.doc(RoutineRuns, "1", null)).runs = [];
		}, context);

		// Its deletion changes none of them, so their older revisions still name it.
		await harness.commit(async (tx) => {
			(await tx.doc(Thread, gone)).visibility = "deleted";
			await forgetConversations(tx, [gone]);
		}, context);
		assert.deepEqual(
			[...new Set(naming(path, [gone]).map((revision) => revision.kind))].sort(),
			["library.files", "routines.definitions", "routines.latest-runs"],
			"older revisions still name it",
		);

		await forgetAtStart(harness, storage, [gone], context);
		const after = storedRevisions(path);
		assert.deepEqual(naming(path, [gone]), []);
		assert.ok(naming(path, [kept]).length > 0, "what stays is kept");
		const documents = new Set(after.map((revision) => `${revision.kind} ${revision.key}`));
		for (const document of ["notes.notebook ", "library.files 2", "routines.definitions ", "routines.latest-runs 1"]) {
			assert.ok(documents.has(document), document);
		}
		assert.deepEqual(notWhole(after), [], "every one is stored whole");
		assert.deepEqual(
			(await harness.snapshot(Library, "2", context))?.files.map((file) => file.name),
			["photo.jpg"],
		);
	});
});

/** A task that ends at once: what owns a conversation that lives off another, such as a helper's. */
const Helper = defineTask<null, { phase: "run" }, null>({
	name: "test.helper",
	version: 1,
	initial: () => ({ phase: "run" }),
	phases: {
		run: (_task, runtime, ctx) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }) as const, ctx),
	},
	abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

test("a note edit that commits after its conversation was deleted names neither it nor a conversation living off it", async () => {
	await withHarness(
		async (harness) => {
			const [kept, gone] = await twoConversations(harness);
			const helper = await harness.commit(async (tx) => {
				const task = await tx.createTask(Helper, null, { ownership: { kind: "conversation" }, conversationId: gone });
				return (await tx.createConversation({ ownership: { kind: "task", taskId: task } })).id;
			}, context);
			// The deletion committed while these edits were under way, before the notes forgot it.
			await harness.commit(async (tx) => {
				(await tx.doc(Thread, gone)).visibility = "deleted";
			}, context);
			const edit = noteTool(NOTE_EDIT_TOOL);
			await edit.execute({ note: "Family", append: "- Plays chess" }, toolApi(harness, gone, 1_000), context);
			await edit.execute({ ...films, append: "- [ ] Dune" }, toolApi(harness, helper, 2_000), context);
			await assert.rejects(
				edit.execute({ note: "Family", append: `- [again](/c/${gone})` }, toolApi(harness, gone, 3_000), context),
				NoteError,
				"not even a link to itself",
			);
			await assert.rejects(
				edit.execute({ note: "Family", append: `- [there](/c/${helper})` }, toolApi(harness, kept, 3_000), context),
				NoteError,
			);
			await edit.execute({ note: "Family", append: "- Likes tea" }, toolApi(harness, kept, 4_000_000), context);

			const data = await readNotes(harness, context);
			const family = data.notes.find((note) => note.special === "family");
			assert.equal(family?.body, "- Plays chess\n\n- Likes tea");
			assert.deepEqual(family?.conversations, [kept]);
			assert.deepEqual(filmsOf(data)?.conversations, []);
			assert.deepEqual(filmsOf(data)?.created, { by: "chat", at: 2_000 });
			const versions = await readVersions(harness, family?.id ?? 0, context);
			assert.deepEqual(
				versions.map((version) => version.note.changed),
				[
					{ by: "page", at: 0 },
					{ by: "chat", at: 1_000 },
				],
				"the version the next edit kept does not name it either",
			);
		},
		[defineExtension({ name: "helper", tasks: [Helper] })],
	);
});

test("only a note in the trash is deleted for good, with its versions", async () => {
	await withHarness(async (harness) => {
		await harness.commit((tx) => editNotes(tx, { ...films }, chat(3, 1_000), ME, notesNeeds.hasPage), context);
		const id = (await readNotes(harness, context)).notes.at(-1)?.id ?? 0;
		assert.deepEqual(await harness.commit((tx) => purgeNotes(tx, [id]), context), []);
		await harness.commit(
			(tx) => editNotes(tx, { note: `#${id}`, state: "trashed" }, page(2_000), ME, notesNeeds.hasPage),
			context,
		);
		assert.equal((await readVersions(harness, id, context)).length, 1);
		assert.deepEqual(await harness.commit((tx) => purgeNotes(tx, [id]), context), [id]);
		assert.equal((await readNotes(harness, context)).notes.length, 1, "Family is left");
		assert.deepEqual(await readVersions(harness, id, context), []);
	});
});
