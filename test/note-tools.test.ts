// The note tools: what they read and write, what they refuse, how a note is named, and the versions an answer's edits
// leave.
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { contentText } from "@earendil-works/pi-ai";
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import { type ConversationId, type JsonObject, LiveDoc } from "@earendil-works/pi-durable";
import { notesNeeds } from "../src/agent/notes-needs.ts";
import { audienceOf, Thread } from "../src/extensions/conversations/threads.ts";
import { SHOW_NOTE_TOOL } from "../src/extensions/notes/excerpt.ts";
import { applyEdit, type NoteEdit } from "../src/extensions/notes/note-edit.ts";
import {
	editState,
	initialNotes,
	NOTE_EDIT_TOOL,
	NOTE_OPEN_TOOL,
	type Note,
	type NoteDetails,
	type Source,
} from "../src/extensions/notes/note-model.ts";
import { NoteError } from "../src/extensions/notes/note-names.ts";
import { notesExtension } from "../src/extensions/notes/note-tools.ts";
import {
	editNotes,
	NotesSeen,
	readNotes,
	readVersions,
	restoreVersion,
	undoEdit,
} from "../src/extensions/notes/notes.ts";
import { FAMILY } from "../src/extensions/people/people.ts";
import {
	chat,
	films,
	ME,
	notesAfter,
	noteTool,
	OWNER,
	page,
	toolApi,
	twoConversations,
	withHarness,
} from "./notes-fixture.ts";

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

test("the note tools read and write the notes, and a failed edit leaves them as they were", async () => {
	await withHarness(async (harness) => {
		// Two conversations call the tools below, and keep what they saw of the notes.
		const [first, second] = await twoConversations(harness);
		const tools = notesExtension(notesNeeds).tools ?? [];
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
		const [writer, stranger, merger, reader, named, shared] = [
			await create(),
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
		// Merging a note into another writes that one too.
		await edit(merger, { note: "Pots", create: true, summary: "Pots.", append: "Clay", mergeInto: "Garden" });
		await edit(merger, { note: "#3", append: "- [ ] Water the pots" });

		await open(reader, "#3");
		await show(reader, "#3");
		await edit(reader, { note: "#3", append: "- [ ] Pick the beans" });

		await edit(named, { note: "vegetables", append: "- [ ] Mulch" });
		await show(named, "Vegetables");
		const garden = (await readNotes(harness, context)).notes.find((note) => note.id === 3);
		assert.equal(garden?.body.split("\n").filter((line) => line.startsWith("- [ ]")).length, 8);

		// In a conversation shared with the family, the same: by number once it wrote it, by title always.
		await harness.commit(async (tx) => {
			(await tx.doc(Thread, shared)).shared = true;
			await editNotes(
				tx,
				{ note: "Chores", create: true, summary: "Who does what at home." },
				page(),
				FAMILY,
				notesNeeds.hasPage,
			);
		}, context);
		await assert.rejects(edit(shared, { note: "#6", append: "- [ ] Dishes" }), unseen(6, "Chores"));
		await assert.rejects(show(shared, "#3"), /There is no note "#3"/, "not a note of the family's");
		await edit(shared, { note: "Chores", append: "- [ ] Dishes" });
		await edit(shared, { note: "#6", append: "- [ ] Laundry" });
	});
});

test("Family and a conversation's own project, which its prompt gives, are named by number without being opened", async () => {
	await withHarness(async (harness) => {
		const create = () =>
			harness.commit(async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id, context);
		const [inProject, alsoInProject, elsewhere] = [await create(), await create(), await create()];
		const edit = (conversation: number, args: JsonObject) =>
			noteTool(NOTE_EDIT_TOOL).execute(args, toolApi(harness, conversation, 1_000), context);
		const show = (conversation: number, note: string) =>
			noteTool(SHOW_NOTE_TOOL).execute({ note }, toolApi(harness, conversation, 1_000), context);
		const kitchen = await harness.commit(async (tx) => {
			const project = { note: "Kitchen", create: true, summary: "Redoing the kitchen.", project: true } as const;
			const { note } = await editNotes(tx, project, { ...page(), person: OWNER }, ME, notesNeeds.hasPage);
			(await tx.doc(Thread, inProject)).project = note.id;
			(await tx.doc(Thread, alsoInProject)).project = note.id;
			return note.id;
		}, context);

		await show(inProject, "#2");
		assert.equal(await harness.snapshot(NotesSeen, inProject, context), undefined, "nothing recorded as opened");
		await edit(inProject, { note: `#${kitchen}`, append: "- [ ] Choose the tiles" });
		await edit(elsewhere, { note: "#2", append: "- Likes tea" });
		const unseen = new RegExp(`#${kitchen} is "Kitchen", which this conversation has not opened or written`);
		await assert.rejects(edit(elsewhere, { note: `#${kitchen}`, append: "- [ ] Paint" }), unseen);
		await assert.rejects(show(elsewhere, `#${kitchen}`), unseen, "another conversation's project");
		await show(alsoInProject, `#${kitchen}`);
	});
});

test("note_edit says what changed elsewhere in the note since the conversation read it, once", async () => {
	await withHarness(async (harness) => {
		const [writer, other] = await twoConversations(harness);
		const edit = async (conversation: ConversationId, at: number, args: JsonObject) => {
			const { output } = await noteTool(NOTE_EDIT_TOOL).execute(args, toolApi(harness, conversation, at), context);
			return contentText(output ?? []);
		};
		await edit(writer, 1_000, {
			note: "Garden",
			create: true,
			summary: "What we grow.",
			append: "- [ ] Sow the beans\n- [ ] Rake",
		});
		const tick = {
			note: "Garden",
			lines: [{ op: "check", line: 0, text: "- [ ] Sow the beans", done: true }],
		} satisfies NoteEdit;
		await harness.commit(
			(tx) => editNotes(tx, tick, { ...page(2_000), person: OWNER }, ME, notesNeeds.hasPage),
			context,
		);
		assert.equal(
			(await edit(writer, 3_000, { note: "Garden", append: "- [ ] Weed" })).split("\n").slice(1).join("\n"),
			[
				"Notes changed since you last read them; open one again before relying on what you read of it then:",
				'- Garden (#3), changed by Me: ticked "Sow the beans".',
			].join("\n"),
		);
		// Told once; and its own changes are no news, nor are those before it first read the note.
		assert.doesNotMatch(await edit(writer, 4_000, { note: "Garden", append: "- [ ] Mulch" }), /Notes changed/);
		assert.doesNotMatch(await edit(other, 5_000, { note: "Garden", append: "- [ ] Water" }), /Notes changed/);
	});
});

test("show_note records the note as seen, at the revision the conversation first read of it", async () => {
	await withHarness(async (harness) => {
		const [writer, reader] = await twoConversations(harness);
		const use = (tool: string, conversation: ConversationId, args: JsonObject) =>
			noteTool(tool).execute(args, toolApi(harness, conversation, 1_000), context);
		const seen = async () => (await harness.snapshot(NotesSeen, reader, context))?.notes;
		await use(NOTE_EDIT_TOOL, writer, { note: "Garden", create: true, summary: "What we grow." });
		await use(SHOW_NOTE_TOOL, reader, { note: "Garden" });
		assert.deepEqual(await seen(), { "3": { revision: 1, at: 1_000 } });
		// Changed since, and shown again: the next message still tells what changed, elsewhere in the note too.
		await use(NOTE_EDIT_TOOL, writer, { note: "Garden", append: "- [ ] Sow the beans" });
		await use(SHOW_NOTE_TOOL, reader, { note: "Garden" });
		assert.deepEqual(await seen(), { "3": { revision: 1, at: 1_000 } });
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
		const edit = (notesExtension(notesNeeds).tools ?? []).find((tool) => tool.name === NOTE_EDIT_TOOL);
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

test("an edit has the revisions its chip undoes unless it moved the note, whatever state it names", async () => {
	await withHarness(async (harness) => {
		const conversation = await harness.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		let at = 1_000;
		const revisionOf = async (args: object) => {
			at += 1_000;
			const { details } = await noteTool(NOTE_EDIT_TOOL).execute(args, toolApi(harness, conversation, at), context);
			return (details as NoteDetails).revision;
		};
		assert.deepEqual(await revisionOf({ ...films, append: "- [ ] Dune", state: "active" }), { after: 1 });
		const alien = { note: films.note, append: "- [ ] Alien", state: "active" };
		assert.deepEqual(await revisionOf(alien), { before: 1, after: 2 }, "an active note stays one");
		assert.equal(await revisionOf({ note: films.note, state: "archived" }), undefined);
		assert.equal(await revisionOf({ note: films.note, state: "active" }), undefined, "taken out of the archive");
	});
});

test("an answer's edit of a note's names alone is undone and done again from its chip, as one of its text is", async () => {
	await withHarness(async (harness) => {
		const edit = (change: NoteEdit, by: Source) =>
			harness.commit((tx) => editNotes(tx, change, by, ME, notesNeeds.hasPage), context);
		const { note } = await edit({ ...films, append: "- [ ] Dune" }, chat(3, 1_000));
		let at = 2_000;
		for (const change of [{ title: "Cinema" }, { aliases: ["Movies", "Flicks"] }]) {
			const before = (await readNotes(harness, context)).notes.find(({ id }) => id === note.id);
			assert.ok(before);
			at += 1_000;
			const made = (await edit({ note: `#${note.id}`, ...change }, chat(4, at))).note;
			const answer = { before: before.revision, after: made.revision };
			const stateOf = async (now: Note) => editState(now, await readVersions(harness, note.id, context), answer);
			const undo = (now: Note, redo: boolean) => {
				at += 1_000;
				return harness.commit((tx) => undoEdit(tx, note.id, answer, now.revision, redo, page(at), ME), context);
			};
			const namesOf = ({ title, aliases }: Note) => [title, ...aliases];
			assert.equal(await stateOf(made), "saved");
			const undone = await undo(made, false);
			assert.deepEqual(namesOf(undone), namesOf(before));
			assert.equal(await stateOf(undone), "undone", "its chip offers Redo");
			const redone = await undo(undone, true);
			assert.deepEqual(namesOf(redone), namesOf(made));
			assert.equal(await stateOf(redone), "saved");
			assert.equal(await stateOf({ ...redone, title: "Films we liked" }), "changed", "someone renamed it since");
			// Undo or Redo would put the text back too, so what was written since is a change to ask about.
			for (const now of [undone, redone]) {
				assert.equal(
					await stateOf({ ...now, body: `${now.body}\n- [ ] Emma` }),
					"changed",
					"someone wrote in it since",
				);
			}
		}
	});
});

test("a version keeps a note as it was before another writer changed it, and restoring it can be undone too", async () => {
	await withHarness(async (harness) => {
		await harness.commit(
			(tx) => editNotes(tx, { ...films, append: "- [ ] Dune" }, chat(3, 1_000), ME, notesNeeds.hasPage),
			context,
		);
		const id = (await readNotes(harness, context)).notes.at(-1)?.id ?? 0;
		await harness.commit(
			(tx) =>
				editNotes(
					tx,
					{ note: `#${id}`, replace: [{ old: "- [ ] Dune", new: "" }] },
					chat(4, 2_000),
					ME,
					notesNeeds.hasPage,
				),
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
		await harness.commit(
			(tx) => editNotes(tx, { note: `#${id}`, state: "trashed" }, page(4_000), ME, notesNeeds.hasPage),
			context,
		);
		await assert.rejects(
			harness.commit((tx) => restoreVersion(tx, id, saved, page(5_000), ME), context),
			/in the trash/,
		);
	});
});
