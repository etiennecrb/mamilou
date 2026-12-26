// What the prompt says of the people: whom the assistant is talking with, and who else reads the conversation.

import { defineExtension, type Extension, section } from "@earendil-works/pi-durable";
import { audienceOf, threadOwner, threadState } from "../conversations/threads.ts";
import { type Audience, nameOf, People, type PeopleData } from "./people.ts";

/**
 * The `people` section: who the model is talking with. A private conversation is its owner's; a shared one is the
 * family's, and each message comes after its writer's name (`framed` in `framing.ts`).
 */
export function peoplePrompt(audience: Audience, owner: string, people: PeopleData | undefined): string {
	const name = nameOf(people, owner);
	if ("person" in audience) {
		return `You are talking with ${name}, in a conversation only they read. Family's section about ${name} is about them, and a note of their own is theirs alone.`;
	}
	return [
		`This conversation is shared with the family: everyone in it reads it and may write in it, and each of their messages gives their name after its <context> block. ${name} started it; a message with no name is theirs.`,
		"Everything you write here is read by the whole family, so you see only the family's notes and none of anyone's own, and every note you start here is the family's.",
	].join(" ");
}

/** The `people` section, which every conversation has: it needs nothing but their names. */
export function peopleExtension(): Extension {
	return defineExtension({
		name: "people",
		sections: [
			section("people", async (input, context) => {
				const thread = await threadState(input.read, input.conversationId, context);
				return peoplePrompt(audienceOf(thread), threadOwner(thread), await input.read.snapshot(People, context));
			}),
		],
	});
}
