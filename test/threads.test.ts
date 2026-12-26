// Thread state: pinned and archived threads, names given by hand, and deletion, which erases a thread's data at the
// next start. One scenario on one database, in order, since the app reads DATA_DIR once. Last, on a file of its own, a
// purge takes erased conversations out of the finished tasks of the routines' runs.
import "./instance.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	type ConversationId,
	createRegistry,
	defineExtension,
	defineTask,
	Harness,
	type Tx,
} from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import { context, openAgent } from "../src/agent/agent.ts";
import { buildModels } from "../src/agent/build-models.ts";
import { runTask } from "../src/agent/conversations-needs.ts";
import { FAUX_MODELS } from "../src/config.ts";
import {
	changeThread,
	openDatabase,
	purgeDeleted,
	Thread,
	threadFromV2,
} from "../src/extensions/conversations/threads.ts";
import { ROUTINE_RUN_TASK } from "../src/extensions/routines/routines.ts";
import { runTasks } from "./revisions.ts";

/** Every request in these tests is the owner's, as without Cloudflare Access. */
const OWNER = "me@localhost";

type Agent = Awaited<ReturnType<typeof openAgent>>;

/**
 * The erased conversations whose sandbox directories are still to remove, read with Pi Durable's storage API while no
 * agent is open. No sandbox is configured here, so the list only grows: it waits for one.
 */
async function sandboxForgetList(): Promise<number[]> {
	const storage = await SqliteStorage.open(
		await openNodeSqliteDatabase(join(process.env.DATA_DIR ?? "", "app.sqlite")),
	);
	try {
		const found = await storage.findDocument(
			{ kind: "sandbox.ownership", scope: { kind: "session" } },
			"current",
			context,
		);
		const stored = found === undefined ? undefined : await storage.document(found.id, "current", context);
		return (stored?.value.forget as number[] | undefined) ?? [];
	} finally {
		await storage.close(context);
	}
}

/** How many rows of each kind the database still holds for `ids`, read beside the app as a second reader. */
function rowsOf(ids: number[]) {
	const db = new DatabaseSync(join(process.env.DATA_DIR ?? "", "app.sqlite"), { readOnly: true });
	try {
		const list = ids.join(", ");
		const count = (sql: string) => Number((db.prepare(sql).get() as { n: number }).n);
		return {
			conversations: count(`SELECT count(*) AS n FROM conversations WHERE id IN (${list})`),
			entries: count(`SELECT count(*) AS n FROM entries WHERE conversation_id IN (${list})`),
			submissions: count(`SELECT count(*) AS n FROM submissions WHERE conversation_id IN (${list})`),
			tasks: count(`SELECT count(*) AS n FROM tasks WHERE conversation_id IN (${list})`),
			documents: count(
				`SELECT count(*) AS n FROM documents WHERE scope_kind = 'conversation' AND owner_id IN (${list})`,
			),
			ids: count(`SELECT count(*) AS n FROM record_ids WHERE id IN (${list})`),
		};
	} finally {
		db.close();
	}
}

/** Starts a thread and stops its answer, so the dev model's stream does not race the test. */
async function thread(agent: Agent, text: string): Promise<number> {
	const id = await agent.as(OWNER).start({ text: text, files: [] }, `threads-${text.replaceAll(" ", "-")}`, "en");
	await (await agent.as(OWNER).get(id))?.abort(context);
	return id;
}

const ids = (chats: { id: number }[]) => chats.map((chat) => chat.id);
const ROOT = 1 as ConversationId;

test("archiving unstars, and starring an archived thread brings it back, in one person's list alone", () => {
	const thread = { pinnedBy: ["a@x", "b@x"], archivedBy: [], visibility: "visible" } as const;
	assert.deepEqual(changeThread({ ...thread, pinnedBy: [...thread.pinnedBy], archivedBy: [] }, "archive", "a@x"), {
		pinnedBy: ["b@x"],
		archivedBy: ["a@x"],
		visibility: "visible",
	});
	assert.deepEqual(changeThread({ pinnedBy: [], archivedBy: ["a@x"], visibility: "visible" }, "pin", "a@x"), {
		pinnedBy: ["a@x"],
		archivedBy: [],
		visibility: "visible",
	});
	assert.deepEqual(changeThread({ pinnedBy: ["a@x"], archivedBy: [], visibility: "visible" }, "unarchive", "a@x"), {
		pinnedBy: ["a@x"],
		archivedBy: [],
		visibility: "visible",
	});
});

test("a thread from before people is the owner's, starred or archived in the owner's list", () => {
	assert.deepEqual(threadFromV2({ pinned: true, visibility: "visible", project: 4 }), {
		pinnedBy: ["me@localhost"],
		archivedBy: [],
		visibility: "visible",
		project: 4,
	});
	assert.deepEqual(threadFromV2({ pinned: false, visibility: "archived" }), {
		pinnedBy: [],
		archivedBy: ["me@localhost"],
		visibility: "visible",
	});
	assert.equal(threadFromV2({ pinned: false, visibility: "deleted" }).visibility, "deleted");
});

let first = 0;
let second = 0;
let third = 0;

test("a thread is pinned, archived, named and deleted, and a deleted empty root is never a new chat", async () => {
	const agent = await openAgent();
	try {
		// The first run's root is the only conversation, unlisted while nobody has written in it. Deleted, it is not
		// taken by the next chat.
		assert.deepEqual(await agent.as(OWNER).list("en"), []);
		const conversation = await agent.as(OWNER).get(ROOT);
		assert.ok(conversation);
		await agent.as(OWNER).remove(conversation);
		assert.equal(await agent.as(OWNER).get(ROOT), undefined);

		first = await thread(agent, "first thread");
		second = await thread(agent, "second thread");
		third = await thread(agent, "third thread");
		assert.notEqual(first, 1);
		const started = await agent.as(OWNER).list("en");
		assert.deepEqual(ids(started), [third, second, first]);
		assert.ok(
			started.every((chat) => typeof chat.lastMessageAt === "number" && Date.now() - chat.lastMessageAt < 60_000),
		);

		// Pinned threads sort above the rest, which stay newest first.
		await agent.as(OWNER).changeThread(first as ConversationId, "pin");
		const pinned = await agent.as(OWNER).list("en");
		assert.deepEqual(ids(pinned), [first, third, second]);
		assert.equal(pinned[0]?.pinned, true);

		// Archiving unpins: the thread goes back among the rest, marked archived.
		await agent.as(OWNER).changeThread(first as ConversationId, "archive");
		const archived = await agent.as(OWNER).list("en");
		assert.deepEqual(ids(archived), [third, second, first]);
		assert.deepEqual(
			archived.map((chat) => [chat.pinned, chat.archived]),
			[
				[false, false],
				[false, false],
				[false, true],
			],
		);

		// A name given by hand is one line, cut like a title, and the model's title request does not replace it.
		await agent.as(OWNER).rename(second as ConversationId, `  Named\n  by   hand ${"x".repeat(80)}`);
		const named = (await agent.as(OWNER).list("en")).find((chat) => chat.id === second);
		assert.equal(named?.title, `Named by hand ${"x".repeat(46)}…`);

		// Writing in a thread takes it to the top, ahead of the thread started after it.
		const resumed = await agent.as(OWNER).get(second as ConversationId);
		assert.ok(resumed);
		await agent.as(OWNER).send(resumed, { text: "one more thing", files: [] }, "threads-one-more", "en");
		const deadline = Date.now() + 5_000;
		while (ids(await agent.as(OWNER).list("en"))[0] !== second) {
			assert.ok(Date.now() < deadline, "the thread written in last is not first within 5 s");
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		await resumed.abort(context);
		assert.deepEqual(ids(await agent.as(OWNER).list("en")), [second, third, first]);

		const doomed = await agent.as(OWNER).get(first as ConversationId);
		assert.ok(doomed);
		await agent.as(OWNER).remove(doomed);
		assert.deepEqual(ids(await agent.as(OWNER).list("en")), [second, third]);
		assert.equal(await agent.as(OWNER).get(first as ConversationId), undefined);
	} finally {
		await agent.close();
	}
	// Until the next start, the deleted threads are only hidden.
	assert.ok(rowsOf([1, first]).conversations === 2);
	assert.ok(rowsOf([first]).entries > 0);
});

test("the next start erases what was deleted, and does not bring the root back while other threads exist", async () => {
	const agent = await openAgent();
	try {
		assert.deepEqual(rowsOf([1, first]), {
			conversations: 0,
			entries: 0,
			submissions: 0,
			tasks: 0,
			documents: 0,
			ids: 0,
		});
		assert.ok(rowsOf([second, third]).entries > 0, "the other threads are untouched");
		assert.equal(
			await agent.as(OWNER).get(ROOT),
			undefined,
			"the erased root is not recreated while other threads exist",
		);
		// Read again from the transcripts, the order is still by the last message.
		const chats = await agent.as(OWNER).list("en");
		assert.deepEqual(ids(chats), [second, third]);
		assert.equal(chats[0]?.title, `Named by hand ${"x".repeat(46)}…`);

		for (const chat of chats) {
			const conversation = await agent.as(OWNER).get(chat.id);
			assert.ok(conversation);
			await agent.as(OWNER).remove(conversation);
		}
	} finally {
		await agent.close();
	}
	assert.deepEqual(
		await sandboxForgetList(),
		[1, first, second, third],
		"the sandbox directories of the erased and of the deleted are left to remove, even without a sandbox",
	);
});

test("once every thread is erased, the app's own conversation stays, so no id comes back for the next chat", async () => {
	const agent = await openAgent();
	try {
		assert.equal(rowsOf([second, third]).conversations, 0);
		assert.deepEqual(await agent.as(OWNER).list("en"), []);
		assert.equal(await agent.as(OWNER).get(ROOT), undefined, "the root stays erased");
		assert.ok((await thread(agent, "after the purge")) > third, "the next chat is a new conversation");
	} finally {
		await agent.close();
	}
	// Conversation 1 is in the list until a sandbox removes its old directory, so the new root never opens it.
	assert.deepEqual(
		await sandboxForgetList(),
		[1, first, second, third].sort((a, b) => a - b),
	);
});

/**
 * A stand-in for the app's run task, under its kind: it ends at once, or sleeps until long after the test, as a run
 * still under way.
 */
const Run = defineTask<
	{ routine: number; conversation?: number; ends: boolean; [name: string]: string | number | boolean | undefined },
	{ phase: "run" },
	null
>({
	name: ROUTINE_RUN_TASK,
	version: 1,
	initial: () => ({ phase: "run" }),
	phases: {
		run: (task, runtime, ctx) =>
			runtime.commit(
				() =>
					task.input.ends
						? ({ status: "terminal", outcome: { status: "completed", result: null } } as const)
						: ({ status: "sleeping", until: Date.parse("2100-01-01"), checkpoint: { phase: "run" } } as const),
				ctx,
			),
	},
	abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

test("a purge takes an erased conversation, who asked and what out of every finished run task, even one that ended after an earlier purge", async () => {
	const path = join(process.env.DATA_DIR ?? "", "runs.sqlite");
	const registry = createRegistry();
	registry.install(defineExtension({ name: "runs", tasks: [Run] }));
	const open = async () => {
		const { storage } = await openDatabase(path);
		const opened = await Harness.open(storage, { models: buildModels(FAUX_MODELS).models, registry }, context);
		opened.resume();
		return opened;
	};
	const tasks = () => runTasks(path).map(({ status, input }) => [input.routine, status, input.conversation]);
	const deleting = async (harness: Harness, id: ConversationId) =>
		harness.commit(async (tx) => {
			(await tx.doc(Thread, id)).visibility = "deleted";
		}, context);

	// An earlier start erased `earlier`, while runs naming it were still under way.
	let harness = await open();
	const ownerless = async (tx: Tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
	const [app, earlier, kept, doomed] = await harness.commit(
		async (tx) => [await ownerless(tx), await ownerless(tx), await ownerless(tx), await ownerless(tx)] as const,
		context,
	);
	await deleting(harness, earlier);
	await harness.close(context);
	assert.deepEqual(await purgeDeleted(path, runTask), [earlier]);

	// They end after it, one when the app starts again; one is still under way at the next purge, which erases `doomed`.
	// An older version of the app took the conversation, and no more, out of the last.
	const said = {
		title: "Bins",
		prompt: "Are the bins out?",
		by: "a@localhost",
		changedBy: "b@localhost",
		owner: "c@localhost",
	};
	harness = await open();
	await harness.commit(async (tx) => {
		const runs = [
			{ routine: 1, conversation: earlier, ends: true },
			{ routine: 2, conversation: earlier, ends: false },
			{ routine: 3, conversation: kept, ends: true },
			{ routine: 4, conversation: doomed, ends: true },
			{ routine: 5, ends: true },
		];
		for (const input of runs) {
			await tx.createTask(Run, { ...input, ...said }, { ownership: { kind: "conversation" }, conversationId: app });
		}
	}, context);
	const settled = Date.now() + 10_000;
	while (tasks().some(([, status]) => status !== "terminal" && status !== "sleeping")) {
		assert.ok(Date.now() < settled, "the runs settle within 10 s");
		await sleep(25);
	}
	await deleting(harness, doomed);
	await harness.close(context);
	assert.deepEqual(tasks(), [
		[1, "terminal", earlier],
		[2, "sleeping", earlier],
		[3, "terminal", kept],
		[4, "terminal", doomed],
		[5, "terminal", undefined],
	]);

	assert.deepEqual(await purgeDeleted(path, runTask), [doomed]);
	assert.deepEqual(
		tasks(),
		[
			[1, "terminal", undefined],
			[2, "sleeping", earlier],
			[3, "terminal", kept],
			[4, "terminal", undefined],
			[5, "terminal", undefined],
		],
		"a run under way keeps it, to run in, and one in a conversation that stays keeps that",
	);
	assert.deepEqual(
		runTasks(path).map(({ input: { conversation: _, ...input } }) => input),
		[
			{ routine: 1, ends: true },
			{ routine: 2, ends: false, ...said },
			{ routine: 3, ends: true, ...said },
			{ routine: 4, ends: true },
			{ routine: 5, ends: true },
		],
		"with who asked and what, which goes as the conversation does",
	);
	// The app opens on what is left.
	await (await open()).close(context);
});
