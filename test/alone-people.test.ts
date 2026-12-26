// The people on Pi Durable alone, without the app: the prompt names who the conversation is with, as they call
// themselves, and says who reads it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { type Audience, FAMILY, People } from "../src/extensions/people/people.ts";
import { peopleExtension } from "../src/extensions/people/people-prompt.ts";
import { alone } from "./alone-fixture.ts";

test("on its own, the people extension tells the model who it is talking with, and who else reads", async () => {
	const owner = "sam@localhost";
	let audience: Audience = { person: owner };
	const { harness, ask, close } = await alone([
		peopleExtension({ conversationFor: async () => ({ audience, owner }) }),
	]);
	try {
		await harness.commit(async (tx) => {
			(await tx.doc(People)).names[owner] = "Samira";
		}, context);
		assert.match(await ask(), /You are talking with Samira, in a conversation only they read\./);
		audience = FAMILY;
		assert.match(await ask(), /This conversation is shared with the family.* Samira started it/);
	} finally {
		await close();
	}
});
