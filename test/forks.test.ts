// Forks of a thread: its versions and its branches, how deleting one keeps what a branch still reads, and what the
// startup purge erases, by this version of the app and by the one before it. One scenario on one database, in order.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	AgentDoc,
	AssistantEntry,
	type Conversation,
	type ConversationId,
	type Cursor,
	createRegistry,
	type EntryId,
	Harness,
	type ToolExecutionApi,
	type ToolRegistration,
	ToolResultEntry,
	type Tx,
} from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteDatabase, openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-forks-"));
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { viewState } = await import("../src/agent/transcript.ts");
const { Fork } = await import("../src/agent/threads.ts");
const { sandboxState } = await import("../src/agent/sandbox.ts");
const { scriptedModels } = await import("./scripted-model.ts");
type Agent = Awaited<ReturnType<typeof openAgent>>;

/** Every request in these tests is the owner's, as without Cloudflare Access. */
const OWNER = "me@localhost";
const DATABASE = join(process.env.DATA_DIR ?? "", "app.sqlite");

/**
 * The startup purge as the version of the app before forks has it, word for word but for its schema check: what a
 * revert would run on the data this version wrote.
 */
async function mainPurge(path: string): Promise<ConversationId[]> {
	const context = BACKGROUND_CONTEXT;
	const db = await openNodeSqliteDatabase(path);
	// The storage owns the database from here, migrations included, and closing it checkpoints and truncates the WAL.
	const storage = await SqliteStorage.open(db);
	try {
		const deleted: ConversationId[] = [];
		let cursor: Cursor | undefined;
		do {
			const page = await storage.scanConversations({}, 100, cursor, context);
			for (const record of page.items) {
				// A conversation a task owns goes with its owner's conversation, never on its own: the task may read it.
				if (record.owner !== undefined) {
					continue;
				}
				const scope = { kind: "conversation", conversationId: record.id } as const;
				const found = await storage.findDocument({ kind: "app.thread", scope }, "current", context);
				if (found === undefined) {
					continue;
				}
				const stored = await storage.document(found.id, "current", context);
				if (stored?.value.visibility === "deleted") {
					deleted.push(record.id);
				}
			}
			cursor = page.next;
		} while (cursor !== undefined);
		if (deleted.length === 0) {
			return [];
		}

		await db.exec("PRAGMA secure_delete = ON");
		const purged = await db.transaction(async (tx) => {
			await tx.exec("CREATE TEMP TABLE doomed (id INTEGER PRIMARY KEY)");
			for (const id of deleted) {
				await tx.run("INSERT INTO doomed (id) VALUES (?)", id);
			}
			// What lives off a doomed conversation goes with it: a fork reads its history through its parent, and a
			// conversation a task owns belongs to that task's conversation.
			await tx.exec(`
				INSERT OR IGNORE INTO doomed (id)
					WITH RECURSIVE below(id) AS (
						SELECT id FROM doomed
						UNION
						SELECT conversations.id FROM conversations JOIN below
							ON conversations.owner_conversation_id = below.id
							OR json_extract(conversations.record, '$.parent.conversationId') = below.id
					)
					SELECT id FROM below;
				CREATE TEMP TABLE doomed_tasks AS
					SELECT id FROM tasks WHERE conversation_id IN (SELECT id FROM doomed);
				CREATE TEMP TABLE doomed_documents AS
					SELECT id FROM documents
					WHERE (scope_kind = 'conversation' AND owner_id IN (SELECT id FROM doomed))
						OR (scope_kind = 'task' AND owner_id IN (SELECT id FROM doomed_tasks));
				DELETE FROM record_ids WHERE id IN (SELECT id FROM doomed)
					OR id IN (SELECT id FROM doomed_tasks)
					OR id IN (SELECT id FROM doomed_documents)
					OR id IN (SELECT id FROM entries WHERE conversation_id IN (SELECT id FROM doomed))
					OR id IN (SELECT id FROM submissions WHERE conversation_id IN (SELECT id FROM doomed));
				DELETE FROM document_revisions WHERE document_id IN (SELECT id FROM doomed_documents);
				DELETE FROM documents WHERE id IN (SELECT id FROM doomed_documents);
				DELETE FROM entries WHERE conversation_id IN (SELECT id FROM doomed);
				DELETE FROM submissions WHERE conversation_id IN (SELECT id FROM doomed);
				DELETE FROM tasks WHERE id IN (SELECT id FROM doomed_tasks);
				DELETE FROM conversations WHERE id IN (SELECT id FROM doomed);
			`);
			const rows = await tx.all<{ id: number }>("SELECT id FROM doomed ORDER BY id");
			await tx.exec("DROP TABLE doomed; DROP TABLE doomed_tasks; DROP TABLE doomed_documents");
			return rows.map((row) => row.id as ConversationId);
		});
		return purged;
	} finally {
		await storage.close(context);
	}
}

/** How many entries and conversations the database holds for `ids`, read beside the app as a second reader. */
function rowsOf(ids: number[]) {
	const db = new DatabaseSync(DATABASE, { readOnly: true });
	try {
		const list = ids.join(", ");
		const count = (sql: string) => Number((db.prepare(sql).get() as { n: number }).n);
		return {
			conversations: count(`SELECT count(*) AS n FROM conversations WHERE id IN (${list})`),
			entries: count(`SELECT count(*) AS n FROM entries WHERE conversation_id IN (${list})`),
		};
	} finally {
		db.close();
	}
}

/** Conversation `conversation`'s entries, its history through its parents included, oldest first. */
async function entriesOf(conversation: Conversation) {
	const items = [];
	let cursor: Cursor | undefined;
	do {
		const page = await conversation.entries({ order: "ascending" }, 100, cursor, context);
		items.push(...page.items);
		cursor = page.next;
	} while (cursor !== undefined);
	return items;
}

/** Once `count` answers are in conversation `conversation`, its entries. */
async function answered(conversation: Conversation, count: number) {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const items = await entriesOf(conversation);
		if (items.filter((entry) => entry.kind === "pi.assistant").length >= count) {
			await conversation.waitForIdle(context);
			return items;
		}
		await sleep(50);
	}
	assert.fail(`no ${count} answers within 10 s`);
}

/** A fork of `conversation` at entry `at`, as the app writes one: a `version` of thread `of`, or a `branch`. */
async function forkOf(conversation: Conversation, at: EntryId, kind: "version" | "branch", of?: ConversationId) {
	return conversation.fork(
		at,
		{
			ownership: { kind: "ownerless" },
			init: async (tx, id) => {
				const doc = await tx.doc(Fork, id);
				doc.kind = kind;
				if (of !== undefined) {
					doc.of = of;
				}
				// Listed where it comes from, as `forkIn` lists it.
				const from = await tx.doc(Fork, kind === "version" && of !== undefined ? of : conversation.id);
				if (kind === "version") {
					from.versions = [...(from.versions ?? []), id];
				} else {
					from.branches = [...(from.branches ?? []), id];
				}
			},
		},
		context,
	);
}

let root: ConversationId;
let version: ConversationId;
let branch: ConversationId;
let lone: ConversationId;
let loneVersion: ConversationId;
let branchEntries: number;

test("deleting a thread deletes every version of it, and keeps hidden what a branch made from it reads", async () => {
	const agent: Agent = await openAgent();
	try {
		const my = agent.as(OWNER);
		root = await my.start({ text: "plan the trip", files: [] }, "forks-root", "en");
		const first = await my.get(root);
		assert.ok(first);
		const [opening] = await answered(first, 1);
		assert.ok(opening !== undefined);
		const fork = await forkOf(first, opening.id, "version", root);
		version = fork.id;
		await my.send(fork, { text: "plan the trip by train", files: [] }, "forks-version", "en");
		const last = (await answered(fork, 1)).at(-1);
		assert.ok(last !== undefined);
		const made = await forkOf(fork, last.id, "branch");
		branch = made.id;
		await my.send(made, { text: "and by bike?", files: [] }, "forks-branch", "en");
		branchEntries = (await answered(made, 2)).length;

		lone = await my.start({ text: "another thread", files: [] }, "forks-lone", "en");
		const other = await my.get(lone);
		assert.ok(other);
		const [said] = await answered(other, 1);
		assert.ok(said !== undefined);
		loneVersion = (await forkOf(other, said.id, "version", lone)).id;

		// The branch was made from a version: the thread's one row counts it, which its delete dialog names.
		const trip = async () =>
			(await my.search("the trip", "en")).groups
				.find((group) => group.group === "conversations")
				?.results.map((result) => result.href);
		assert.equal((await my.list("en")).find((row) => row.id === version)?.branches, 1);
		assert.deepEqual(await trip(), [`/c/${branch}`, `/c/${version}`], "the search finds each thread once");

		// Deleted from its newest version, the thread goes whole; the branch stays, with its whole history.
		await my.remove(fork);
		assert.equal(await my.get(root), undefined);
		assert.equal(await my.get(version), undefined);
		const kept = await my.get(branch);
		assert.ok(kept);
		assert.equal((await entriesOf(kept)).length, branchEntries);
		assert.deepEqual(await trip(), [`/c/${branch}`], "never what the branch reads through");

		// Deleted from its first version's URL, a thread without branches goes whole too.
		const lonely = await my.get(lone);
		assert.ok(lonely);
		await my.remove(lonely);
		assert.equal(await my.get(loneVersion), undefined);
	} finally {
		await agent.close();
	}
});

test("the purge of the version before forks loses nothing a live branch reads", async () => {
	const erased = await mainPurge(DATABASE);
	assert.deepEqual(
		[...erased].sort((a, b) => a - b),
		[lone, loneVersion],
		"it erases the deleted thread, and keeps the tombstones it does not know",
	);
	assert.equal(rowsOf([branch, version, root]).conversations, 3);
	const agent = await openAgent();
	try {
		const kept = await agent.as(OWNER).get(branch);
		assert.ok(kept);
		assert.equal((await entriesOf(kept)).length, branchEntries);
	} finally {
		await agent.close();
	}
});

test("a tombstone stays while its branch lives, and goes at the start after the branch is deleted", async () => {
	let agent = await openAgent();
	try {
		assert.equal(rowsOf([root, version]).conversations, 2, "the start keeps what the branch reads through");
		const my = agent.as(OWNER);
		assert.equal(await my.get(root), undefined);
		const kept = await my.get(branch);
		assert.ok(kept);
		assert.equal((await entriesOf(kept)).length, branchEntries);
		assert.deepEqual(
			(await my.list("en")).map((chat) => chat.id),
			[branch],
		);
		await my.remove(kept);
	} finally {
		await agent.close();
	}
	agent = await openAgent();
	try {
		assert.deepEqual(rowsOf([root, version, branch]), { conversations: 0, entries: 0 });
	} finally {
		await agent.close();
	}
});

test("what is deleted leaves the sandbox too, though a start that erased it went no further", async () => {
	const harness = await Harness.open(
		await openNodeSqliteStorage(DATABASE),
		{ models: scriptedModels({}).models, registry: createRegistry() },
		context,
	);
	try {
		// The older version's purge erased the first two and told nobody, as a start that fails after its purge does.
		const { forget } = await sandboxState(harness, [], context);
		assert.deepEqual(
			forget,
			[lone, loneVersion, root, version, branch].sort((a, b) => a - b),
		);
	} finally {
		await harness.close(context);
	}
});

/** A document's value as plain data, out of the commit that read it. */
function plain<T>(value: T): T {
	return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

/** What a conversation's documents hold, read in a commit that changes nothing. */
async function read<T>(conversation: Conversation, look: (tx: Tx) => Promise<T>): Promise<T> {
	return conversation.commit(look, context);
}

/** A text file uploaded as a person would, without a sandbox: it goes in the message. */
async function uploaded(agent: Agent, text: string, name: string) {
	const file = await agent.upload(
		(async function* () {
			yield new TextEncoder().encode(text);
		})(),
		name,
	);
	assert.ok(file.ok);
	return { sha: file.file.sha, name };
}

test("a branch from an answer is one thread for one answer, with what it keeps of its source and nothing more", async () => {
	const { Allowed } = await import("../src/agent/connectors.ts");
	const { Files } = await import("../src/agent/files.ts");
	const { NotesSeen } = await import("../src/agent/notes.ts");
	const { Thread } = await import("../src/agent/threads.ts");
	const { NotYours } = await import("../src/agent/conversations.ts");
	const { ForkError } = await import("../src/agent/fork-model.ts");
	const agent = await openAgent();
	try {
		const my = agent.as(OWNER);
		const early = await uploaded(agent, "Milk\n", "early.txt");
		const later = await uploaded(agent, "Eggs\n", "later.txt");
		const id = await my.start({ text: "the shopping, once you check the time", files: [early] }, "branch-source", "en");
		const source = await my.get(id);
		assert.ok(source);
		await answered(source, 1);
		const opening = await entriesOf(source);
		const first = opening.filter((entry) => entry.kind === "pi.assistant").at(-1);
		assert.ok(first);
		// A call of the answer branched from, whose card is still open where the branch starts.
		const open = opening
			.flatMap((entry) => entry.model ?? [])
			.flatMap((message) => (message.role === "assistant" ? message.content : []))
			.find((part) => part.type === "toolCall");
		assert.ok(open?.type === "toolCall");
		await my.send(source, { text: "and the rest", files: [later] }, "branch-source-2", "en");
		const answers = opening.filter((entry) => entry.kind === "pi.assistant").length + 1;
		await answered(source, answers);
		await my.changeThread(id, "pin");
		await my.share(id, true);
		const allowance = { by: OWNER, at: 1 };
		await source.commit(async (tx) => {
			const allowed = await tx.doc(Allowed, id);
			allowed.tools = { lookup_word: allowance };
			allowed.held = {
				"1": { tool: "lookup_word", arguments: "{}" },
				[open.id]: { tool: "lookup_word", arguments: "{}" },
			};
			(await tx.doc(NotesSeen, id)).notes = { "1": { revision: 1 } as never };
		}, context);

		// Only its owner branches it, and not while a scheduled run in it has not ended; anyone who reads it edits their own
		// messages, but not then either.
		assert.deepEqual(await agent.as("other@localhost").forkMarks(id), { branch: false, edit: true });
		await assert.rejects(agent.as("other@localhost").branch(source, first.id), NotYours);
		const extensions = await read(source, async (tx) => plain((await tx.doc(AgentDoc, id)).extensions));
		const run = async (on: boolean) =>
			source.commit(async (tx) => {
				(await tx.doc(AgentDoc, id)).extensions = on ? { add: ["scheduled-run"] } : extensions;
			}, context);
		await run(true);
		assert.deepEqual(await my.forkMarks(id), { branch: false, edit: false });
		await assert.rejects(my.branch(source, first.id), ForkError);
		await run(false);
		const { branch, edit } = await my.forkMarks(id);
		assert.deepEqual({ branch, edit }, { branch: true, edit: true });
		await assert.rejects(my.branch(source, (first.id - 1) as EntryId), ForkError, "only an answer is branched from");

		const made = await my.branch(source, first.id);
		assert.equal(await my.branch(source, first.id), made, "asked twice, it is one branch");
		const branched = await my.get(made);
		assert.ok(branched);
		const entries = await entriesOf(branched);
		assert.deepEqual(
			entries.filter((entry) => entry.kind === "pi.assistant").map((entry) => entry.id),
			opening.filter((entry) => entry.kind === "pi.assistant").map((entry) => entry.id),
			"the source's first answer, and nothing after it",
		);
		const kept = await read(branched, async (tx) =>
			plain({
				thread: await tx.doc(Thread, made),
				allowed: await tx.doc(Allowed, made),
				files: (await tx.doc(Files, made)).files.map((file) => file.name),
				seen: (await tx.doc(NotesSeen, made)).notes,
				fork: await tx.doc(Fork, made),
			}),
		);
		assert.deepEqual(kept.thread.pinnedBy, [], "a branch starts unstarred");
		assert.equal(kept.thread.shared, true, "shared like its source");
		assert.equal(kept.allowed.tools, undefined, "tools allowed for the rest of the source stay there");
		assert.deepEqual(
			kept.allowed.held,
			{ [open.id]: { tool: "lookup_word", arguments: "{}" } },
			"of the calls held for approval, only those whose cards it shows stay held, so they can be allowed there",
		);
		const all = await read(source, async (tx) => plain((await tx.doc(Files, id)).files.map((file) => file.name)));
		assert.deepEqual(all.sort(), ["early.txt", "later.txt"]);
		assert.deepEqual(kept.files, ["early.txt"], "only the files its history names");
		assert.deepEqual(kept.seen, {}, "the notes are read again from its history");
		assert.deepEqual(kept.fork, { kind: "branch", request: `branch:${id}:${first.id}` });

		const row = (await my.list("en")).find((chat) => chat.id === made);
		assert.deepEqual(row?.branch, { from: { id, title: row?.branch?.from?.title ?? "" } });
		assert.ok(row?.branch?.from?.title !== "");
		assert.equal(row?.pinned, false);

		// The branch goes on alone: its source does not see what is said there.
		await my.send(branched, { text: "only bread", files: [] }, "branch-own", "en");
		const before = entries.filter((entry) => entry.kind === "pi.assistant").length;
		const own = (await answered(branched, before + 1)).filter((entry) => entry.kind === "pi.assistant").at(-1);
		assert.ok(own);

		// A branch of the branch keeps the file its history names, though another conversation's entries name it.
		const further = await my.get(await my.branch(branched, own.id));
		assert.ok(further);
		const theirs = await read(further, async (tx) =>
			plain((await tx.doc(Files, further.id)).files.map((file) => file.name)),
		);
		assert.deepEqual(theirs, ["early.txt"]);
		assert.equal((await entriesOf(source)).filter((entry) => entry.kind === "pi.assistant").length, answers);
		assert.ok(!JSON.stringify(await entriesOf(source)).includes("only bread"));
	} finally {
		await agent.close();
	}
});

/**
 * A file the assistant hands over in `conversation`, as `create_artifact` leaves it: its bytes stored, the call that
 * named `path` and its result in the transcript, and the file listed as an artifact.
 */
async function handOver(agent: Agent, conversation: Conversation, path: string, content: string, name: string) {
	const { ARTIFACT_TOOL, Files } = await import("../src/agent/files.ts");
	const { sha } = await uploaded(agent, content, name);
	const artifact = { sha, name, size: content.length, type: "text/markdown", origin: "artifact" as const };
	const call = `artifact-${conversation.id}-${path}-${sha.slice(0, 8)}`;
	await conversation.commit(async (tx) => {
		await tx.appendEntry(AssistantEntry, conversation.id, {
			model: [
				{
					role: "assistant",
					content: [{ type: "toolCall", id: call, name: ARTIFACT_TOOL, arguments: { path } }],
					api: "faux",
					provider: "faux",
					model: "faux-1",
					usage: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 0,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "toolUse",
					timestamp: Date.now(),
				},
			],
		} as never);
		await tx.appendEntry(ToolResultEntry, conversation.id, {
			model: [
				{
					role: "toolResult",
					toolCallId: call,
					toolName: ARTIFACT_TOOL,
					content: [{ type: "text", text: `${name} is in the conversation.` }],
					details: { artifact },
					isError: false,
					timestamp: Date.now(),
				},
			],
			data: { diagnostics: [] },
		} as never);
		const doc = await tx.doc(Files, conversation.id);
		doc.files = [...doc.files.map((file) => ({ ...file })), artifact];
	}, context);
	return artifact;
}

/** What conversation `conversation` is still to put back in its workspace: each file's name and path. */
async function toPutBack(conversation: Conversation) {
	const { Files } = await import("../src/agent/files.ts");
	const doc = await read(conversation, async (tx) => plain(await tx.doc(Files, conversation.id)));
	return doc.restore?.map((made) => [made.name, made.path]);
}

test("a fork is to put back the files its own history handed over, each at its path and in its last version there", async () => {
	const { Files } = await import("../src/agent/files.ts");
	const agent = await openAgent();
	try {
		const my = agent.as(OWNER);
		const assistants = async (conversation: Conversation) =>
			(await entriesOf(conversation)).filter((entry) => entry.kind === "pi.assistant").length;
		const messages = async (conversation: Conversation) =>
			(await entriesOf(conversation)).filter((entry) => entry.kind === "app.message");
		const id = await my.start({ text: "make me the slides", files: [] }, "put-back-source", "en");
		const source = await my.get(id);
		assert.ok(source);
		const first = (await answered(source, 1)).filter((entry) => entry.kind === "pi.assistant").at(-1);
		assert.ok(first);
		// What the first answer handed over: the slides, notes by a path from the root, a file from outside its directory,
		// and a draft whose card the person deletes later.
		await handOver(agent, source, "slides.md", "# Slides\n", "slides.md");
		await handOver(agent, source, `/work/${id}/out/notes.md`, "Notes\n", "notes.md");
		await handOver(agent, source, "/tmp/scratch.md", "Scratch\n", "scratch.md");
		const draft = await handOver(agent, source, "draft.md", "Draft\n", "draft.md");
		// And a file with no extension, where the second answer makes a folder.
		await handOver(agent, source, "archive", "Archive\n", "archive.md");
		// The second answer changes the slides, handed over again from the same place, and makes a poster.
		await my.send(source, { text: "shorter, and a poster", files: [] }, "put-back-second", "en");
		const second = (await answered(source, (await assistants(source)) + 1))
			.filter((entry) => entry.kind === "pi.assistant")
			.at(-1);
		assert.ok(second);
		await handOver(agent, source, "./slides.md", "# Slides, shorter\n", "Slides, shorter.md");
		await handOver(agent, source, "poster.md", "Poster\n", "poster.md");
		await handOver(agent, source, "archive/2026.md", "2026\n", "2026.md");
		// Then a file where the notes' folder was.
		await handOver(agent, source, "out", "Out\n", "out.md");
		assert.equal(await my.removeFile(id, draft.sha, "draft.md"), true);
		assert.equal(await toPutBack(source), undefined, "a conversation that is no fork has nothing to put back");

		// A branch from the first answer, made after the second: the first answer's slides, and nothing from after it.
		const early = await my.get(await my.branch(source, first.id));
		assert.ok(early);
		const before = [
			["slides.md", "slides.md"],
			["notes.md", "out/notes.md"],
			["archive.md", "archive"],
		];
		assert.deepEqual(await toPutBack(early), before);
		assert.deepEqual(
			await read(early, async (tx) => plain((await tx.doc(Files, early.id)).files.map((file) => file.name))),
			["slides.md", "notes.md", "scratch.md", "archive.md"],
			"the file from outside its directory is still its card's, to download",
		);

		// A branch from the last answer: each path's last version, and nothing a later one replaced by a folder or put
		// under a file, which could not be put back beside it. Asked twice, it is one branch with one list.
		const late = await my.get(await my.branch(source, second.id));
		assert.ok(late);
		assert.equal(await my.branch(source, second.id), late.id);
		const all = [
			["Slides, shorter.md", "slides.md"],
			["poster.md", "poster.md"],
			["2026.md", "archive/2026.md"],
			["out.md", "out"],
		];
		assert.deepEqual(await toPutBack(late), all);

		// A version made by asking the last message again, or by editing it: what was handed over before the message, and
		// nothing the answers it replaces made.
		const [opening, last] = await messages(source);
		assert.ok(opening && last);
		// How many answers a version of the last message starts with: once it has one more, it is answered.
		const kept = (await entriesOf(source)).filter(
			(entry) => entry.kind === "pi.assistant" && entry.id < last.id,
		).length;
		const again = await my.get(await my.retry(source, last.id, "en"));
		assert.ok(again);
		await answered(again, kept + 1);
		assert.deepEqual(await toPutBack(again), before);
		// Edited in the branch, which ran no command yet: the version's list is its own history's, never the branch's.
		const edited = await my.get(await my.edit(late, last.id, "longer", "put-back-edit", "en"));
		assert.ok(edited);
		await answered(edited, kept + 1);
		assert.deepEqual(await toPutBack(late), all);
		assert.deepEqual(await toPutBack(edited), before);
		// A version of the first message has no history, so nothing to put back, though it takes the branch's files.
		const anew = await my.get(await my.edit(late, opening.id, "make me a poster", "put-back-anew", "en"));
		assert.ok(anew);
		await answered(anew, 1);
		assert.equal(await toPutBack(anew), undefined);
	} finally {
		await agent.close();
	}
});

test("a branch made after the assistant handed a file over finds that file in its workspace before its first command", async () => {
	const { Files, openFileStore } = await import("../src/agent/files.ts");
	const { workspaceExtension } = await import("../src/agent/workspace.ts");
	const agent = await openAgent();
	try {
		const my = agent.as(OWNER);
		const id = await my.start({ text: "make me the slides", files: [] }, "put-back-workspace", "en");
		const source = await my.get(id);
		assert.ok(source);
		const answer = (await answered(source, 1)).filter((entry) => entry.kind === "pi.assistant").at(-1);
		assert.ok(answer);
		await handOver(agent, source, "slides.md", "# Slides\n", "slides.md");
		const notes = await handOver(agent, source, `/work/${id}/out/notes.md`, "Notes\n", "notes.md");
		const branch = await my.get(await my.branch(source, answer.id));
		assert.ok(branch);

		// The branch's first command, in a folder that starts empty, through the environment the sandbox's follows
		// (`NodeExecutionEnv`), and the branch's own documents.
		const folder = mkdtempSync(join(tmpdir(), "mamilou-branch-"));
		const env = new NodeExecutionEnv({ cwd: folder });
		const api = {
			conversationId: branch.id,
			env,
			snapshot: async () => read(branch, async (tx) => plain(await tx.doc(Files, branch.id))),
			commit: (change: (tx: Tx) => Promise<unknown>) => branch.commit(change, context),
		} as unknown as ToolExecutionApi;
		const store = openFileStore(join(process.env.DATA_DIR ?? "", "files"));
		const wrap = workspaceExtension(store).wraps?.find((candidate) => "tool" in candidate && candidate.tool === "bash");
		assert.ok(wrap !== undefined && "tool" in wrap);
		const seen: string[][] = [];
		const bash = {
			name: "bash",
			execute: async () => {
				for (const path of readdirSync(folder, { recursive: true, encoding: "utf8" }).sort()) {
					seen.push([
						path,
						statSync(join(folder, path)).isFile() ? readFileSync(join(folder, path), "utf8") : "a folder",
					]);
				}
				return {};
			},
		} as unknown as ToolRegistration;
		try {
			await wrap.wrap(bash).execute({}, api, context);
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
		assert.deepEqual(seen, [
			["out", "a folder"],
			["out/notes.md", "Notes\n"],
			["slides.md", "# Slides\n"],
		]);
		assert.equal(await toPutBack(branch), undefined, "put back once");

		// Deleted in the branch, the notes leave the branch's own directory, where they were put back.
		assert.equal(await my.removeFile(branch.id, notes.sha, "notes.md"), true);
		const removed = await read(branch, async (tx) => plain((await tx.doc(Files, branch.id)).removed));
		assert.deepEqual(removed, [{ sha: notes.sha, name: "notes.md", origin: "artifact", path: "out/notes.md" }]);
	} finally {
		await agent.close();
	}
});

test("a branch made after a compaction shows the whole history before it, and the model reads what it would have", async () => {
	const { CompactionEntry } = await import("@earendil-works/pi-durable");
	const { wholeView } = await import("../src/agent/transcript.ts");
	const agent = await openAgent();
	try {
		const my = agent.as(OWNER);
		const id = await my.start({ text: "first question", files: [] }, "compacted-first", "en");
		const source = await my.get(id);
		assert.ok(source);
		await answered(source, 1);
		await my.send(source, { text: "second question", files: [] }, "compacted-second", "en");
		const before = await answered(source, 2);
		const second = before.find((entry) => (entry.data as { text?: string } | undefined)?.text === "second question");
		assert.ok(second);
		await source.commit(
			(tx) =>
				tx.appendEntry(CompactionEntry, id, {
					model: [{ role: "user", content: "Summary of the questions", timestamp: Date.now() }],
					head: second.id,
					data: { reason: "manual" },
				}),
			context,
		);
		const whole = async (conversation: Conversation) => {
			const view = await viewState(conversation, context);
			try {
				return (await wholeView(conversation, view.value)).entries.map((entry) => entry.id);
			} finally {
				view.dispose();
			}
		};
		const answers = before.filter((entry) => entry.kind === "pi.assistant");
		const [early, late] = answers;
		assert.ok(early && late);

		// From the last answer: the compaction comes along, and the page still shows everything before it.
		const after = await my.get(await my.branch(source, late.id));
		assert.ok(after);
		assert.deepEqual(await whole(after), await whole(source));
		const { messages } = await after.context(context);
		assert.equal(messages[0]?.role === "user" && messages[0].content, "Summary of the questions");

		// From an answer the compaction summarized: the branch reads it whole, as it was before.
		const earlier = await my.get(await my.branch(source, early.id));
		assert.ok(earlier);
		const shown = await whole(earlier);
		assert.deepEqual(
			shown,
			before.filter((entry) => entry.id < second.id).map((entry) => entry.id),
		);
		assert.ok(JSON.stringify((await earlier.context(context)).messages).includes("first question"));
	} finally {
		await agent.close();
	}
});

/** The text of each of the person's messages in `entries`, in order. */
function said(entries: readonly { kind: string; data?: unknown }[]): string[] {
	return entries.filter((entry) => entry.kind === "app.message").map((entry) => (entry.data as { text: string }).text);
}

test("editing a message makes a version of the thread from it, one row with arrows to the others, and one thread to delete", async () => {
	const { ForkError } = await import("../src/agent/fork-model.ts");
	const { textOfUserEntry } = await import("../src/agent/said.ts");
	const agent = await openAgent();
	try {
		const my = agent.as(OWNER);
		const id = await my.start({ text: "plan a dinner", files: [] }, "edit-first", "en");
		const root = await my.get(id);
		assert.ok(root);
		await answered(root, 1);
		await my.send(root, { text: "check the time, for four", files: [] }, "edit-second", "en");
		await answered(root, 2);
		await my.send(root, { text: "with fish", files: [] }, "edit-third", "en");
		const history = await answered(root, 3);
		const message = (text: string) => history.find((entry) => (entry.data as { text?: string })?.text === text);
		const [first, second] = [message("plan a dinner"), message("check the time, for four")];
		assert.ok(first && second);
		await my.changeThread(id, "pin");
		await my.share(id, true);

		// Someone else's message is not theirs to edit, and nobody edits while a scheduled run is open.
		await assert.rejects(agent.as("other@localhost").edit(root, second.id, "for two", "edit-theirs", "en"), ForkError);
		const extensions = await read(root, async (tx) => plain((await tx.doc(AgentDoc, id)).extensions));
		const run = async (on: boolean) =>
			root.commit(async (tx) => {
				(await tx.doc(AgentDoc, id)).extensions = on ? { add: ["scheduled-run"] } : extensions;
			}, context);
		await run(true);
		await assert.rejects(my.edit(root, second.id, "for two", "edit-during-run", "en"), ForkError);
		await run(false);
		await assert.rejects(my.edit(root, second.id, " ", "edit-empty", "en"), ForkError, "with no text and no file");

		// The version reads the history before the message, then the new one and its answer.
		const versionId = await my.edit(root, second.id, "for six", "edit-request-1", "en");
		assert.equal(
			await my.edit(root, second.id, "for six", "edit-request-1", "en"),
			versionId,
			"sent twice, one version",
		);
		const version = await my.get(versionId);
		assert.ok(version);
		const edited = await answered(version, 2);
		assert.deepEqual(said(edited), ["plan a dinner", "for six"]);
		assert.deepEqual(
			said(await entriesOf(root)),
			["plan a dinner", "check the time, for four", "with fish"],
			"the first stays as it was",
		);

		// The model reads what the replaced answers did, in the app's words; the guard reads only what was typed.
		const sent = edited.find((entry) => (entry.data as { text?: string })?.text === "for six");
		assert.ok(sent);
		const content = JSON.stringify(sent.model);
		assert.match(content, /This message replaces an earlier version of it/);
		assert.match(content, /Checking the time/);
		assert.equal(textOfUserEntry(sent), "for six");

		// One row, the version written in last, starred and shared like the thread; the open version when it is one.
		const rows = async (showing?: ConversationId) =>
			(await my.list("en", showing)).filter((row) => [id, versionId].includes(row.id));
		assert.deepEqual(
			(await rows()).map((row) => [row.id, row.pinned, row.shared]),
			[[versionId, true, true]],
		);
		assert.deepEqual(
			(await rows(id)).map((row) => row.id),
			[id],
		);

		// Arrows beside the message: the first version, then the edit.
		assert.deepEqual((await my.forkMarks(id)).versions, { [second.id]: { index: 1, count: 2, next: versionId } });
		assert.deepEqual((await my.forkMarks(versionId)).versions, {
			[sent.id]: { index: 2, count: 2, previous: id },
		});

		// The first message has nothing before it: its version is a new conversation, the same thread.
		const lunchId = await my.edit(version, first.id, "plan a lunch", "edit-request-2", "en");
		const lunch = await my.get(lunchId);
		assert.ok(lunch);
		const lunchEntries = await answered(lunch, 1);
		assert.deepEqual(said(lunchEntries), ["plan a lunch"]);
		const opening = lunchEntries.find((entry) => entry.kind === "app.message");
		assert.ok(opening);
		assert.deepEqual((await my.forkMarks(lunchId)).versions, {
			[opening.id]: { index: 2, count: 2, previous: versionId },
		});
		assert.deepEqual((await rows()).length, 0, "the newest version is the row");
		const row = (await my.list("en")).find((listed) => listed.id === lunchId);
		assert.equal(row?.pinned, true);
		assert.equal(row?.shared, true);

		// Starring, naming and sharing from an old version change the thread, whichever version it shows.
		await my.changeThread(id, "unpin");
		await my.rename(id, "Dinner plans");
		await my.share(id, false);
		const renamed = (await my.list("en")).find((listed) => listed.id === lunchId);
		assert.deepEqual([renamed?.title, renamed?.pinned, renamed?.shared], ["Dinner plans", false, false]);
		// The search finds the thread once, as its row shows it: by its title, and by what that version says.
		for (const words of ["dinner plans", "plan a lunch"]) {
			const found = (await my.search(words, "en")).groups.find((group) => group.group === "conversations");
			assert.deepEqual(
				found?.results.map((result) => result.href),
				[`/c/${lunchId}`],
				words,
			);
		}

		// Deleted from any version, the thread goes whole.
		await my.remove(root);
		for (const gone of [id, versionId, lunchId]) {
			assert.equal(await my.get(gone), undefined);
		}
	} finally {
		await agent.close();
	}
});

test("an edit whose message could not go is found again by its retry, and is no row or version meanwhile", async () => {
	const { rename } = await import("node:fs/promises");
	const agent = await openAgent();
	try {
		const my = agent.as(OWNER);
		const file = await uploaded(agent, "Flour\n", "recipe.txt");
		const id = await my.start({ text: "a cake", files: [] }, "retry-first", "en");
		const root = await my.get(id);
		assert.ok(root);
		await answered(root, 1);
		await my.send(root, { text: "with this", files: [file] }, "retry-second", "en");
		const history = await answered(root, 2);
		const withFile = history.find((entry) => (entry.data as { text?: string })?.text === "with this");
		assert.ok(withFile);

		// The file is gone from the store when the version's message goes: the fork is made, its message refused.
		const stored = join(process.env.DATA_DIR ?? "", "files", file.sha);
		await rename(stored, `${stored}.away`);
		await assert.rejects(my.edit(root, withFile.id, "with this one", "edit-crashed", "en"));
		assert.deepEqual(
			(await my.list("en")).filter((row) => row.id >= id).map((row) => row.id),
			[id],
			"the empty version is no row",
		);
		assert.equal((await my.forkMarks(id)).versions, undefined, "nor a version beside the message");

		await rename(`${stored}.away`, stored);
		const versionId = await my.edit(root, withFile.id, "with this one", "edit-crashed", "en");
		const version = await my.get(versionId);
		assert.ok(version);
		const entries = await answered(version, 2);
		assert.deepEqual(said(entries), ["a cake", "with this one"], "one message, once");
		const sent = entries.find((entry) => (entry.data as { text?: string })?.text === "with this one");
		assert.ok(sent);
		assert.deepEqual(
			(sent.data as { files: { name: string }[] }).files.map((listed) => listed.name),
			["recipe.txt"],
			"the message's files go with its version",
		);
		assert.deepEqual(
			(await my.list("en")).filter((row) => row.id >= id).map((row) => row.id),
			[versionId],
		);

		// With no text, its files go alone, as a message from the composer may.
		const alone = await my.get(await my.edit(root, withFile.id, "", "edit-files-alone", "en"));
		assert.ok(alone);
		const sentAlone = (await answered(alone, 2)).find(
			(entry) => entry.kind === "app.message" && (entry.data as { text: string }).text === "",
		);
		assert.deepEqual(
			(sentAlone?.data as { files: { name: string }[] } | undefined)?.files.map((listed) => listed.name),
			["recipe.txt"],
		);
	} finally {
		await agent.close();
	}
});

let askedAgain: ConversationId[] = [];

test("the last message is asked again in a new version, unless what answered it changed something beyond it", async () => {
	const { ForkError } = await import("../src/agent/fork-model.ts");
	const agent = await openAgent();
	try {
		const my = agent.as(OWNER);
		const id = await my.start({ text: "check the time", files: [] }, "retry-start", "en");
		const source = await my.get(id);
		assert.ok(source);
		const entries = await answered(source, 1);
		const asked = entries.find((entry) => entry.kind === "app.message");
		assert.ok(asked);

		// Reading the clock changed nothing: the message may be asked again, by the one who wrote it.
		assert.equal((await my.forkMarks(id)).retry, asked.id);
		await my.share(id, true);
		assert.equal((await agent.as("other@localhost").forkMarks(id)).retry, undefined);
		await assert.rejects(agent.as("other@localhost").retry(source, asked.id, "en"), ForkError);
		// Private again, so the faux model reads the next messages without their writer's name before them.
		await my.share(id, false);

		const againId = await my.retry(source, asked.id, "en");
		assert.equal(await my.retry(source, asked.id, "en"), againId, "asked twice, one version");
		const editId = await my.edit(source, asked.id, "check the clock", `retry-${asked.id}`, "en");
		assert.notEqual(editId, againId, "an edit is never taken for an ask again, whatever its request");
		await (await my.get(editId))?.waitForIdle(context);
		const again = await my.get(againId);
		assert.ok(again);
		assert.deepEqual(said(await answered(again, 1)), ["check the time"]);
		assert.deepEqual((await my.forkMarks(againId)).versions?.[(await entriesOf(again))[0]?.id ?? 0], {
			index: 2,
			count: 3,
			previous: id,
			next: editId,
		});

		// A message saved to a note: asking it again would save it twice.
		await my.send(again, { text: "remember that we like tea", files: [] }, "retry-note", "en");
		await answered(again, 2);
		const remembered = (await entriesOf(again)).filter((entry) => entry.kind === "app.message").at(-1);
		assert.ok(remembered);
		assert.equal((await my.forkMarks(againId)).retry, undefined);
		await assert.rejects(my.retry(again, remembered.id, "en"), ForkError);
		// Nor is an earlier message asked again: only the last one is.
		const first = (await entriesOf(again)).find((entry) => entry.kind === "app.message");
		assert.ok(first);
		await assert.rejects(my.retry(again, first.id, "en"), ForkError);

		// Deleted, the thread goes whole; its versions of the first message are conversations of their own.
		await my.remove(again);
		askedAgain = [id, againId, editId];
	} finally {
		await agent.close();
	}
});

test("the purge of the version before forks erases a thread whose first message has versions, every one of them", async () => {
	assert.deepEqual(
		(await mainPurge(DATABASE)).sort((a, b) => a - b),
		[...askedAgain].sort((a, b) => a - b),
	);
	assert.deepEqual(rowsOf(askedAgain), { conversations: 0, entries: 0 });
});

test("a last message whose answer failed may be asked again by its writer, in a new version that answers it", async () => {
	const { ForkError } = await import("../src/agent/fork-model.ts");
	const agent = await openAgent();
	try {
		const my = agent.as(OWNER);
		const id = await my.start({ text: "please fail", files: [] }, "failed-start", "en");
		const source = await my.get(id);
		assert.ok(source);
		const entries = await answered(source, 1);
		const failed = entries
			.filter((entry) => entry.kind === "pi.assistant")
			.map((entry) => entry.model?.find((message) => message.role === "assistant"));
		assert.ok(failed.length > 0 && failed.every((message) => message?.stopReason === "error"), "it failed");
		const asked = entries.find((entry) => entry.kind === "app.message");
		assert.ok(asked);

		// Nothing before the error changed anything: its writer may ask it again, and nobody else.
		assert.equal((await my.forkMarks(id)).retry, asked.id);
		await my.share(id, true);
		assert.equal((await agent.as("other@localhost").forkMarks(id)).retry, undefined);
		await assert.rejects(agent.as("other@localhost").retry(source, asked.id, "en"), ForkError);
		await my.share(id, false);

		const againId = await my.retry(source, asked.id, "en");
		const again = await my.get(againId);
		assert.ok(again);
		assert.deepEqual(said(await answered(again, 1)), ["please fail"]);
		assert.equal((await my.forkMarks(againId)).versions?.[(await entriesOf(again))[0]?.id ?? 0]?.count, 2);
	} finally {
		await agent.close();
	}
});
