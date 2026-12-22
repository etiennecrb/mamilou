// The <context> block before each message: when it was sent, and how long after the conversation's previous message, and its page,
// so a conversation that lasts days reasons from the time of its latest message; and the notes it read that changed
// elsewhere meanwhile, a box ticked on the page or a line added in another conversation. The dev model stands in for a
// real one.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { contentText } from "@earendil-works/pi-ai";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-context-"));
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
for (const name of ["SIGN_IN", "ACCESS_TEAM", "ACCESS_AUD", "IDENTITY_HEADER", "TRUSTED_PROXIES", "FAMILY"]) {
	delete process.env[name];
}
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { lastMessageAt, viewState } = await import("../src/agent/transcript.ts");
const { NOTICE } = await import("../src/agent/steps.ts");
const { MESSAGE } = await import("../src/agent/message-model.ts");
const { applyEdit } = await import("../src/agent/note-edit.ts");
const { changeSince, changeText } = await import("../src/agent/note-changes.ts");
const { initialNotes } = await import("../src/agent/note-model.ts");
const { sentLine } = await import("../src/agent/tools.ts");
const { Entries } = await import("../src/ui/chat.tsx");
type Note = import("../src/agent/note-model.ts").Note;
type Source = import("../src/agent/note-model.ts").Source;
type Version = import("../src/agent/note-model.ts").Version;

const PARIS = "Europe/Paris";
/** Sunday 1 November 2026 at 11:10 in Paris, an hour ahead of UTC once summer time is over. */
const SUNDAY = Date.UTC(2026, 10, 1, 10, 10);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

test("a message says when it was sent, and after an hour or more how long after the previous one", () => {
	assert.equal(sentLine(SUNDAY, undefined, PARIS), "Sent Sunday, 1 November 2026 at 11:10.");
	assert.equal(sentLine(SUNDAY, SUNDAY - 20 * MINUTE, PARIS), "Sent Sunday, 1 November 2026 at 11:10.");
	assert.equal(
		sentLine(SUNDAY, SUNDAY - 3 * HOUR, PARIS),
		"Sent Sunday, 1 November 2026 at 11:10: 3 hours after the previous message.",
	);
	// Saturday 23:32, then Sunday 11:10: the day turned, which the model missed on the way back from Djerba.
	assert.equal(
		sentLine(SUNDAY, SUNDAY - 11 * HOUR - 38 * MINUTE, PARIS),
		"Sent Sunday, 1 November 2026 at 11:10: the next day, 12 hours after the previous message.",
	);
	assert.equal(
		sentLine(SUNDAY, SUNDAY - 3 * 24 * HOUR, PARIS),
		"Sent Sunday, 1 November 2026 at 11:10: 3 days after the previous message.",
	);
});

test("every message reaches the model after a context block, which the transcript does not show", async () => {
	const agent = await openAgent();
	const me = agent.as("me@localhost");
	try {
		const id = await me.start({ text: "Hello there", files: [] }, "context-hello", "en");
		const conversation = await me.get(id);
		assert.ok(conversation);
		await conversation.waitForIdle(context);
		await me.send(conversation, { text: "And again", files: [] }, "context-again", "en");
		await conversation.waitForIdle(context);

		const entries = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items;
		const messages = entries.filter((entry) => entry.kind === MESSAGE);
		assert.equal(messages.length, 2);
		const said = messages.map((entry) => {
			const user = entry.model?.find((message) => message.role === "user");
			return contentText(user?.role === "user" ? user.content : [], " ");
		});
		assert.match(said[0] ?? "", /^<context>\nSent [^\n]+\.\nThis conversation: \/c\/\d+\n<\/context>\nHello there$/);
		assert.match(
			said[1] ?? "",
			/^<context>\nSent [^\n]+\.\nThis conversation: \/c\/\d+\n<\/context>\nAnd again$/,
			"a minute later says no more",
		);
		assert.deepEqual(
			messages.map((entry) => (entry.data as { text: string }).text),
			["Hello there", "And again"],
			"the page shows the message as it was written",
		);
	} finally {
		await agent.close();
	}
});

test("the previous message is found behind any number of notices, so the next one still says how long ago it was", async () => {
	const agent = await openAgent();
	const me = agent.as("me@localhost");
	try {
		const id = await me.start({ text: "Hello there", files: [] }, "context-notices", "en");
		const conversation = await me.get(id);
		assert.ok(conversation);
		await conversation.waitForIdle(context);
		const answered = await lastMessageAt(conversation);
		assert.ok(answered !== undefined);
		for (let written = 0; written < 30; written++) {
			const entry = { kind: NOTICE, data: { text: `Notice ${written}` } };
			await conversation.submit({ type: "write", entry }, context);
		}
		assert.equal(await lastMessageAt(conversation), answered);
	} finally {
		await agent.close();
	}
});

/** A note "Films" as conversation 7 wrote it at `at`, then changed by each of `changes` in turn, with its versions. */
function history(body: string, changes: { by: Source; body: string }[]): { note: Note; versions: Version[] } {
	const created = { note: "Films", create: true, summary: "Films to watch.", append: body };
	let result = applyEdit(initialNotes(), created, { by: "chat", at: 100, conversation: 7 });
	const versions: Version[] = [];
	for (const change of changes) {
		versions.push({ by: change.by, note: result.note });
		result = applyEdit(result.data, { note: "Films", text: change.body, revision: result.note.revision }, change.by);
	}
	return { note: result.note, versions };
}

const marie: Source = { by: "page", at: 200, person: "marie@localhost" };
const other: Source = { by: "chat", at: 300, conversation: 9 };

test("a note changed since a conversation saw it says who changed it and which lines, a box flipped as ticked", () => {
	const { note, versions } = history("- [ ] Dune\n- [ ] Alien\n- [x] Heat", [
		{ by: marie, body: "- [x] Dune\n- [ ] Alien\n- [ ] Heat" },
		{ by: other, body: "- [x] Dune\n- [ ] Alien\n- [ ] Heat\n- [ ] Paddington" },
	]);
	const change = changeSince(note, versions, { revision: 1, at: 150 }, 7);
	assert.deepEqual(change, {
		id: note.id,
		title: "Films",
		people: ["marie@localhost"],
		conversations: [9],
		ticked: ["Dune"],
		unticked: ["Heat"],
		added: ["- [ ] Paddington"],
		removed: [],
		known: true,
	});
	assert.equal(
		changeText(change, { names: { "marie@localhost": "Marie" } }),
		`- Films (#${note.id}), changed by Marie and in conversation /c/9: ticked "Dune"; unticked "Heat"; added "- [ ] Paddington".`,
	);

	// Seen since the last of them: nothing to say. Changed only by the conversation itself: it knows.
	assert.equal(changeSince(note, versions, { revision: note.revision, at: 400 }, 7), undefined);
	const own = history("- [ ] Dune", [{ by: { by: "chat", at: 200, conversation: 7 }, body: "- [x] Dune" }]);
	assert.equal(changeSince(own.note, own.versions, { revision: 1, at: 150 }, 7), undefined);

	// The text it saw is not kept, or it was seen before revisions were: only who changed it is known, the last writer
	// at least.
	const unknown = changeSince(note, [], { revision: 1, at: 150 }, 7);
	assert.equal(unknown?.known, false);
	assert.equal(
		changeText(unknown ?? (undefined as never), undefined),
		`- Films (#${note.id}), changed in conversation /c/9.`,
	);
	assert.equal(changeSince(note, versions, { revision: -1, at: 150 }, 7)?.known, false);
	assert.equal(changeSince(note, versions, { revision: -1, at: 500 }, 7), undefined, "nothing after the time it saw");
});

test("a message tells the model the notes it read that changed elsewhere, once, and says so above itself", async () => {
	const agent = await openAgent();
	const me = agent.as("me@localhost");
	const said = async (id: number) => {
		const conversation = await me.get(id as never);
		const entries = (await conversation?.entries({ order: "descending" }, 50, undefined, context))?.items ?? [];
		const latest = entries.find((entry) => entry.kind === MESSAGE);
		const user = latest?.model?.find((message) => message.role === "user");
		return { text: contentText(user?.role === "user" ? user.content : [], " "), data: latest?.data };
	};
	const send = async (id: number, text: string, request: string) => {
		const conversation = await me.get(id as never);
		assert.ok(conversation);
		await me.send(conversation, { text, files: [] }, request, "en");
		await conversation.waitForIdle(context);
	};
	try {
		const first = await me.start({ text: "Please add Dune to my films list", files: [] }, "since-dune", "en");
		await (await me.get(first))?.waitForIdle(context);
		const films = (await me.notes.read()).notes.find((note) => note.title === "Films list");
		assert.ok(films);

		// Meanwhile: Dune ticked on the page, and Alien added in another conversation.
		await me.notes.edit({ note: `#${films.id}`, lines: [{ op: "check", line: 0, text: "- [ ] Dune", done: true }] });
		const second = await me.start({ text: "Please add Alien to my films list", files: [] }, "since-alien", "en");
		await (await me.get(second))?.waitForIdle(context);

		await send(first, "What is left to watch?", "since-left");
		const told = await said(first);
		assert.match(
			told.text,
			/^<context>\nSent [^\n]+\.\nThis conversation: \/c\/\d+\nNotes changed since you last read them; open one again before relying on what you read of it then:\n/,
		);
		assert.match(
			told.text,
			new RegExp(
				`- Films list \\(#${films.id}\\), changed by Me and in conversation /c/${second}: ticked "Dune"; added "- \\[ \\] Alien"\\.\n</context>\nWhat is left to watch\\?$`,
			),
		);
		assert.deepEqual((told.data as { since?: unknown }).since, [
			{ id: films.id, title: "Films list", ticked: 1, unticked: 0, lines: 1 },
		]);

		// Told once: the next message says nothing of it.
		await send(first, "Thanks", "since-thanks");
		assert.doesNotMatch((await said(first)).text, /Notes changed/);
		assert.equal((await said(first)).data && "since" in ((await said(first)).data as object), false);

		// The other conversation changed the note itself: nothing to tell it.
		await send(second, "Anything else?", "since-else");
		assert.doesNotMatch((await said(second)).text, /Notes changed/);

		// A change made after a message, whose POST a flaky network then sends again: the next message still tells it.
		await me.notes.edit({ note: `#${films.id}`, append: "- [ ] Heat" });
		await send(second, "Anything else?", "since-else");
		await send(second, "And now?", "since-now");
		assert.match((await said(second)).text, /changed by Me: added "- \[ \] Heat"/);

		// A note it never opened, only showed, for the person to tick there: that they did reaches it, as it was told.
		const third = await me.start({ text: "Show me my films list", files: [] }, "since-shown", "en");
		await (await me.get(third))?.waitForIdle(context);
		await me.notes.edit({ note: `#${films.id}`, lines: [{ op: "check", line: 2, text: "- [ ] Alien", done: true }] });
		await send(third, "What is left now?", "since-shown-left");
		assert.match((await said(third)).text, /- Films list \(#\d+\), changed by Me/);

		// The transcript says, above the message, what the model was told.
		const conversation = await me.get(first);
		assert.ok(conversation);
		const view = await viewState(conversation, context);
		try {
			const html = String(await Entries({ view: view.value, language: "en" }).toString());
			assert.match(
				html,
				/<p class="message-since">Notes changed meanwhile: Films list \(1 ticked, 1 line changed\)<\/p>/,
			);
		} finally {
			view.dispose();
		}
	} finally {
		await agent.close();
	}
});
