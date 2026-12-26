// The notes on Pi Durable alone, without the app: the model saves one and reads it back in its prompt, a private one
// stays out of a conversation the family reads, and notes from before there were people are given their owner.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { AssistantMessage, TranscriptContext } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineDoc, Harness, type JsonObject } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { initialNotes, NOTE_EDIT_TOOL, NOTE_OPEN_TOOL } from "../src/extensions/notes/note-model.ts";
import { type Audience, FAMILY } from "../src/extensions/notes/note-readers.ts";
import { notesExtension } from "../src/extensions/notes/note-tools.ts";
import { notebook } from "../src/extensions/notes/notebook.ts";
import { notesFor, readNotes } from "../src/extensions/notes/notes.ts";
import type { NotesNeeds } from "../src/extensions/notes/notes-needs.ts";

const SAM = "sam@localhost";
const ME: Audience = { person: SAM };

/** Pi Durable in memory with the notes alone, whose one conversation is `place.audience`'s. */
async function alone() {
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
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	const notes = notesExtension(needs);
	registry.install(notes);
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models, registry, settings: { extensions: [notes] } },
		context,
	);
	const { provider, id: modelId } = faux.getModel();
	const root = await harness.root(context, { agent: { model: { provider, modelId } } });
	/** A message the model answers with `call`, or in words: what it read, its instructions included, and the result. */
	async function send(...call: Parameters<typeof fauxToolCall> | []): Promise<{ read: string; result: string }> {
		const seen: string[] = [];
		const answer = (message: AssistantMessage) => (transcript: TranscriptContext) => {
			seen.push(JSON.stringify(transcript.messages));
			result = JSON.stringify(transcript.messages.at(-1));
			return message;
		};
		let result = "";
		const done = answer(fauxAssistantMessage("Done."));
		faux.setResponses(
			call.length === 0
				? [done]
				: [answer(fauxAssistantMessage(fauxToolCall(...call), { stopReason: "toolUse" })), done],
		);
		await (await root.submit({ type: "input", content: "Hello." }, context)).wait(context);
		return { read: seen[0] ?? "", result };
	}
	return { harness, needs, place, send };
}

test("the model saves a note, which its prompt then lists, and can't open once the family reads the conversation", async () => {
	const { harness, needs, place, send } = await alone();
	try {
		const gifts = { note: "Gift ideas", create: true, summary: "For Marie's birthday." };
		const { read: first } = await send(NOTE_EDIT_TOOL, gifts);
		assert.match(first, /Propose it with remind_me only once they say yes/);
		assert.doesNotMatch(first, /search past conversations/, "there is no such tool here");
		assert.match((await send()).read, /- Gift ideas \(#\d+\): For Marie's birthday\./);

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
		assert.match((await send(NOTE_OPEN_TOOL, { note: "Family" })).result, /Marie can't eat nuts/);
		assert.match((await send(NOTE_OPEN_TOOL, { note: "Gift ideas" })).result, /"isError":true/);
		await send(NOTE_EDIT_TOOL, { note: "Shopping", create: true, summary: "What to buy." });
		assert.deepEqual(
			(await readNotes(harness, context)).notes.map(({ title, owner }) => [title, owner]),
			[
				["Family", undefined],
				["Gift ideas", SAM],
				["Shopping", undefined],
			],
		);
	} finally {
		await harness.close(context);
	}
});

test("notes from before there were people are read as their owner's, and Family as everyone's", async () => {
	const { harness } = await alone();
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
		await harness.close(context);
	}
});
