// Who reads a note or a routine is said in the notes' own words (`note-readers.ts`) and the routines'
// (`routine-readers.ts`), and who reads a conversation or a library in the people's (`people.ts`): all must say the
// same, or a note would show where its conversation doesn't.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as notes from "../src/extensions/notes/note-readers.ts";
import * as people from "../src/extensions/people/people.ts";
import * as routines from "../src/extensions/routines/routine-readers.ts";

test("the notes, the routines and the people say alike who reads what is someone's, and whose a new thing is", () => {
	assert.deepEqual(notes.FAMILY, people.FAMILY);
	const [me, marie] = ["me@localhost", "marie@localhost"];
	for (const audience of [notes.FAMILY, { person: me }, { person: marie }]) {
		for (const owner of [undefined, me, marie, ""]) {
			assert.equal(notes.reaches(audience, owner), people.reaches(audience, owner));
			assert.equal(routines.reaches(audience, owner), people.reaches(audience, owner));
		}
		assert.equal(notes.ownerFor(audience), people.ownerFor(audience));
	}
	assert.deepEqual(
		[undefined, me, marie].map((owner) => notes.reaches({ person: me }, owner)),
		[true, true, false],
	);
	assert.deepEqual(
		[undefined, me].map((owner) => notes.reaches(notes.FAMILY, owner)),
		[true, false],
	);
});
