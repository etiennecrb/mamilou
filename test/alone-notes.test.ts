// The notes on Pi Durable alone, without the app: the model saves one and reads it back in its prompt, a private one
// stays out of a conversation the family reads, and notes from before there were people are given their owner.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { defineDoc, type JsonObject } from "@earendil-works/pi-durable";
import { initialNotes, NOTE_EDIT_TOOL, NOTE_OPEN_TOOL } from "../src/extensions/notes/note-model.ts";
import { type Audience, FAMILY } from "../src/extensions/notes/note-readers.ts";
import { notesExtension } from "../src/extensions/notes/note-tools.ts";
import { notebook } from "../src/extensions/notes/notebook.ts";
import { notesFor, readNotes } from "../src/extensions/notes/notes.ts";
import type { NotesNeeds } from "../src/extensions/notes/notes-needs.ts";
import { alone, textOf } from "./alone-fixture.ts";

const SAM = "sam@localhost";
const ME: Audience = { person: SAM };

/** The notes alone, whose one conversation is `place.audience`'s. */
async function notesAlone() {
	const place: { audience: Audience } = { audience: ME };
	const needs: NotesNeeds = {
		firstOwner: { address: SAM, name: "Sam" },
		tools: { pastSearch: undefined, reminder: "remind_me" },
		placeOf: async () => ({ ...place, project: undefined }),
		placeIn: async () => ({ ...place, project: undefined }),
		isForgotten: async () => false,
		hasPage: async () => false,
		names: async () => () => "Sam",
	};
	return { ...(await alone([notesExtension(needs)])), needs, place };
}

test("the model saves a note, which its prompt then lists, and can't open once the family reads the conversation", async () => {
	const { harness, needs, place, ask, call, close } = await notesAlone();
	try {
		const gifts = { note: "Gift ideas", create: true, summary: "For Marie's birthday." };
		const { read: first } = await call(NOTE_EDIT_TOOL, gifts);
		assert.match(first, /Propose it with remind_me only once they say yes/);
		assert.doesNotMatch(first, /search past conversations/, "there is no such tool here");
		assert.match(await ask(), /- Gift ideas \(#\d+\): For Marie's birthday\./);

		// A person's change on the page, and a link to a conversation that isn't there.
		const visible = async () => notesFor(await readNotes(harness, context), ME);
		const by = () => ({ by: "page", at: 1_000, person: SAM }) as const;
		const { notes } = notebook({ harness, hasPage: needs.hasPage, tidyProject: () => {} }).of(SAM, visible, by);
		await notes.edit({ note: "Family", append: "- Marie can't eat nuts" });
		await assert.rejects(
			notes.edit({ note: "Gift ideas", append: "[then](/c/12)" }),
			/There is no conversation \/c\/12/,
		);

		place.audience = FAMILY;
		assert.match(textOf((await call(NOTE_OPEN_TOOL, { note: "Family" })).result), /Marie can't eat nuts/);
		assert.equal((await call(NOTE_OPEN_TOOL, { note: "Gift ideas" })).result.isError, true);
		await call(NOTE_EDIT_TOOL, { note: "Shopping", create: true, summary: "What to buy." });
		assert.deepEqual(
			(await readNotes(harness, context)).notes.map(({ title, owner }) => [title, owner]),
			[
				["Family", undefined],
				["Gift ideas", SAM],
				["Shopping", undefined],
			],
		);
	} finally {
		await close();
	}
});

test("notes from before there were people are read as their owner's, and Family as everyone's", async () => {
	const { harness, close } = await notesAlone();
	try {
		const Version4 = defineDoc<JsonObject>({
			kind: "notes.notebook",
			version: 4,
			scope: "session",
			initial: () => ({}),
			checkpointWhen: () => false,
		});
		const [family] = initialNotes().notes;
		assert.ok(family);
		const you = { ...family, id: 2, special: "you", title: "You", body: "- Likes tea" };
		const trip = { id: 3, title: "Trip", summary: "In May.", body: "", aliases: [], conversations: [] };
		const { state, revision, created, changed } = family;
		await harness.commit(async (tx) => {
			const notes = [family, you, { ...trip, state, revision, created, changed }];
			Object.assign(await tx.doc(Version4), { next: 4, erasures: 0, notes: structuredClone(notes) });
		}, context);
		assert.deepEqual(
			(await readNotes(harness, context)).notes.map(({ title, owner }) => [title, owner]),
			[
				["Family", undefined],
				["Sam", SAM],
				["Trip", SAM],
			],
		);
	} finally {
		await close();
	}
});
