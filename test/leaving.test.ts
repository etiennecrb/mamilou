// What a person who left the family keeps in the app, once the administrator removes them: the name they gave, on
// what they shared, and nothing else of them. Each part is what the removal's one commit runs for it, here on a
// database of its own.
import "./instance.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
	type Conversation,
	type ConversationId,
	type Cursor,
	createRegistry,
	type EntryId,
	Harness,
	InboxDoc,
	LiveDoc,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

process.env.TZ = "Europe/Paris";

const { context, openAgent } = await import("../src/agent/agent.ts");
const { NotYours } = await import("../src/extensions/conversations/conversations.ts");
const { openFileStore } = await import("../src/shared/file-store.ts");
const { removeThreadsOf } = await import("../src/agent/forget.ts");
const { MESSAGE } = await import("../src/extensions/conversations/message-model.ts");
const { messages } = await import("../src/agent/messages.ts");
const { buildModels } = await import("../src/agent/build-models.ts");
const { forgetProfile, isPicture, nameOf, People, pictureOf, profileOf } = await import(
	"../src/extensions/people/people.ts"
);
const { forgetModesOf, Modes } = await import("../src/extensions/approvals/modes.ts");
const { CliquetTokens, forgetCliquetTokens } = await import("../src/extensions/cliquet-apps/tokens-kept.ts");
const { forgetDevices, Push, withDevice } = await import("../src/extensions/notifications/push.ts");
const { sandboxState } = await import("../src/extensions/sandbox/sandbox.ts");
const { ROUTINE_MESSAGE } = await import("../src/extensions/routines/routines.ts");
const { audienceOf, Thread, threadOwner, threadsOf } = await import("../src/extensions/conversations/threads.ts");
const { ConversationSpend, UsageDay, UsageMonth } = await import("../src/extensions/usage/usage-model.ts");
const { foldSpend, ledger } = await import("../src/extensions/usage/usage.ts");
const { usageNeeds } = await import("../src/agent/usage-needs.ts");
const { naming, storedRevisions } = await import("./revisions.ts");
type Me = ReturnType<Awaited<ReturnType<typeof openAgent>>["as"]>;

/** The administrator, who stays; Marie, who leaves; Paul, who leaves without ever giving a name; Léa, who stays. */
const OWNER = "me@localhost";
const MARIE = "marie@localhost";
const PAUL = "paul.durand@example.org";
const LEA = "lea@localhost";

/** A database of its own, named `name`, as a bare Harness: what the removal's commit runs on. */
async function bare(name: string) {
	const path = join(process.env.DATA_DIR ?? "", `${name}.sqlite`);
	const storage = await openNodeSqliteStorage(path);
	const harness = await Harness.open(storage, { models: buildModels().models, registry: createRegistry() }, context);
	return { path, storage, harness };
}

/** What the app gives a ledger on `harness`, where nobody has a device. */
const ledgerNeeds = (harness: Harness) =>
	usageNeeds({
		owner: OWNER,
		timeZone: "Europe/Paris",
		later: { harness: () => harness, notifications: () => assert.fail("nobody is notified") },
	});

test("a person who left keeps the name they gave on what they shared, without their picture, and is listed nowhere", async () => {
	const { path, storage, harness } = await bare("people");
	const needs = ledgerNeeds(harness);
	const costs = ledger({
		...needs,
		harness,
		storage,
		context,
		now: () => Date.parse("2029-03-06T09:00:00Z"),
		ownerOf: async () => OWNER,
	});
	const picture = "ab".repeat(32);
	const people = async () => (await harness.snapshot(People, context)) ?? People.definition.initial();
	try {
		await harness.commit(async (tx) => {
			const doc = await tx.doc(People);
			doc.names = { [OWNER]: "Étienne", [MARIE]: "Mimi" };
			doc.pictures = { [MARIE]: picture };
		}, context);
		assert.ok((await costs.people(await needs.people(), [OWNER])).some((person) => person.email === MARIE));

		await harness.commit(async (tx) => {
			await forgetProfile(tx, MARIE);
			await forgetProfile(tx, PAUL);
		}, context);
		const after = await people();
		assert.equal(nameOf(after, MARIE), "Mimi", "the name she gave still says who wrote what she shared");
		assert.equal(nameOf(after, PAUL), "Paul", "who gave none keeps the one from their address");
		assert.equal(pictureOf(after, MARIE), undefined);
		assert.ok(!isPicture(after, picture), "her picture is nobody's any more, so it is no longer served");
		assert.deepEqual(after.names, { [OWNER]: "Étienne" }, "she is not one of the people");
		assert.deepEqual(after.left, { [MARIE]: "Mimi" }, "and only a name that was given is kept");
		assert.deepEqual(
			(await costs.people(await needs.people(), [OWNER])).map((person) => person.email),
			[OWNER],
			"the limits form lists her no more",
		);
		assert.ok(
			storedRevisions(path, [People.definition.kind]).every((revision) => !revision.content.includes(picture)),
			"no older revision keeps her picture",
		);

		// Removed again, as the removal's second pass does, nothing changes.
		await harness.commit((tx) => forgetProfile(tx, MARIE), context);
		assert.deepEqual(await people(), after);

		// Back with the same address, the name she gives wins everywhere, and giving none starts afresh.
		const hers = profileOf(harness, openFileStore(join(process.env.DATA_DIR ?? "", "files")), MARIE);
		await hers.setName("Marie-Claire");
		assert.equal(nameOf(await people(), MARIE), "Marie-Claire");
		await hers.setName("");
		assert.equal(nameOf(await people(), MARIE), "Marie", "not the name she left with");
		assert.deepEqual((await people()).left, {});
	} finally {
		await costs.close();
		await harness.close(context);
	}
});

test("a person who left has no device left, and a device someone else has turned notifications on from since stays", async () => {
	const { path, harness } = await bare("push");
	const device = (name: string, person: string, at: number) => ({
		endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
		p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
		auth: "BTBZMqHH6r4Tts7J_aSIgg",
		person,
		language: "fr" as const,
		origin: "https://mamilou.example",
		at,
	});
	const devices = async () => (await harness.snapshot(Push, context))?.devices ?? [];
	try {
		// Marie's phone, the tablet the family shares, which she subscribed first and the owner after her, and his phone.
		await harness.commit(async (tx) => {
			const doc = await tx.doc(Push);
			for (const added of [
				device("marie-phone", MARIE, 1),
				device("tablet", MARIE, 2),
				device("owner-phone", OWNER, 3),
				device("tablet", OWNER, 4),
			]) {
				doc.devices = withDevice(doc.devices, added) ?? doc.devices;
			}
		}, context);
		assert.equal((await devices()).length, 3);

		await harness.commit((tx) => forgetDevices(tx, MARIE), context);
		const kept = await devices();
		assert.deepEqual(
			kept.map(({ endpoint, person }) => `${person} ${endpoint.split("/").at(-1)}`).sort(),
			[`${OWNER} owner-phone`, `${OWNER} tablet`],
			"the tablet is the owner's now, and stays",
		);
		assert.ok(
			storedRevisions(path, [Push.definition.kind]).every((revision) => !revision.content.includes("marie-phone")),
			"no older revision keeps her phone's address",
		);

		await harness.commit((tx) => forgetDevices(tx, MARIE), context);
		assert.deepEqual(await devices(), kept, "again, nothing changes");
	} finally {
		await harness.close(context);
	}
});

test("the modes a person set for themselves go with them, from every revision, and nobody else's do", async () => {
	const { path, harness } = await bare("modes");
	try {
		await harness.commit(async (tx) => {
			const doc = await tx.doc(Modes);
			doc.tools = { mcp__dict__lookup_word: "always" };
			doc.people = {
				[MARIE]: { dict: { mcp__dict__lookup_word: "never" } },
				[LEA]: { dict: { mcp__dict__lookup_word: "ask" } },
			};
		}, context);
		await harness.commit((tx) => forgetModesOf(tx, MARIE), context);
		const kept = {
			tools: { mcp__dict__lookup_word: "always" },
			reviews: {},
			people: { [LEA]: { dict: { mcp__dict__lookup_word: "ask" } } },
		};
		assert.deepEqual(await harness.snapshot(Modes, context), kept);
		assert.ok(
			storedRevisions(path, [Modes.definition.kind]).every((revision) => !revision.content.includes(MARIE)),
			"no older revision keeps them",
		);
		await harness.commit((tx) => forgetModesOf(tx, MARIE), context);
		assert.deepEqual(await harness.snapshot(Modes, context), kept, "again, nothing changes");
	} finally {
		await harness.close(context);
	}
});

test("the tokens of an account in Cliquet go with it, and one renewed is replaced, in every revision", async () => {
	const { path, harness } = await bare("tokens");
	const holding = (word: string) =>
		storedRevisions(path, [CliquetTokens.definition.kind]).filter(({ content }) => content.includes(word)).length;
	// Made-up words where the sealed values are.
	const sealed = (data: string) => ({ iv: "iv", tag: "tag", data });
	try {
		await harness.commit(async (tx) => {
			(await tx.doc(CliquetTokens)).logins = {
				marie: { own: sealed("hers-first"), family: sealed("hers-everywhere") },
				lea: { own: sealed("the-other") },
			};
		}, context);
		await harness.commit(async (tx) => {
			const { marie } = (await tx.doc(CliquetTokens)).logins;
			assert.ok(marie);
			marie.own = sealed("hers-renewed");
		}, context);
		assert.equal(holding("hers-first"), 0, "the one replaced is nowhere");
		assert.ok(holding("hers-renewed") > 0);
		await harness.commit((tx) => forgetCliquetTokens(tx, "marie"), context);
		assert.equal(holding("hers-") + holding("marie"), 0, "nothing of hers is left");
		assert.ok(holding("the-other") > 0);
	} finally {
		await harness.close(context);
	}
});

/** The conversation `my` person reads at `id`. */
async function read(my: Me, id: ConversationId): Promise<Conversation> {
	const conversation = await my.get(id);
	assert.ok(conversation, `conversation ${id}`);
	return conversation;
}

/** Starts `my` new chat with `text`, in `project` if given, and waits for its answer. */
async function chat(my: Me, text: string, project?: number): Promise<ConversationId> {
	const id = await my.start({ text, files: [] }, `leaving-${text}`, "en", { project });
	await (await read(my, id)).waitForIdle(context);
	return id;
}

/** `my` person says `text` in conversation `id`, and waits for its answer. */
async function say(my: Me, id: ConversationId, text: string): Promise<void> {
	const conversation = await read(my, id);
	await my.send(conversation, { text, files: [] }, `leaving-${text}`, "en");
	await conversation.waitForIdle(context);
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

/** The message that says `text` among `entries`, and the answer that follows it. */
function turnOf(entries: Awaited<ReturnType<typeof entriesOf>>, text: string) {
	const at = entries.findIndex((entry) => (entry.data as { text?: string } | undefined)?.text === text);
	const answer = entries.slice(at + 1).find((entry) => entry.kind === "pi.assistant");
	assert.ok(at >= 0 && answer, `the turn of "${text}"`);
	return { message: (entries[at] as { id: EntryId }).id, answer: answer.id };
}

test("a leaver's private conversations are deleted for everyone, and those they shared are the heir's with every message", async () => {
	const database = join(process.env.DATA_DIR ?? "", "app.sqlite");
	const sorted = (ids: readonly number[]) => [...ids].sort((a, b) => a - b);

	// Marie's own: a conversation that started a note, with a branch she kept and one she shared; one in her project;
	// a routine's run. What she shared: a conversation Léa answered, with a version, and the one her routines write
	// in. And her marks on other people's.
	let agent = await openAgent();
	const films = await chat(agent.as(MARIE), "Please add Dune to my films list");
	await say(agent.as(MARIE), films, "Which one first?");
	const filmTurns = await entriesOf(await read(agent.as(MARIE), films));
	const source = await read(agent.as(MARIE), films);
	const aside = await agent.as(MARIE).branch(source, turnOf(filmTurns, "Please add Dune to my films list").answer);
	const told = await agent.as(MARIE).branch(source, turnOf(filmTurns, "Which one first?").answer);
	await agent.as(MARIE).share(told, true);
	const project = await agent.as(MARIE).projects.create("Moving out", "Boxes and vans.");
	const boxes = await chat(agent.as(MARIE), "How many boxes for the books?", project);
	const run = await chat(agent.as(MARIE), "Is the bin out tonight?");
	const dinner = await chat(agent.as(MARIE), "What shall we cook on Sunday?");
	await agent.as(MARIE).share(dinner, true);
	await say(agent.as(LEA), dinner, "Something with fish");
	await say(agent.as(MARIE), dinner, "For six");
	const dinnerTurns = await entriesOf(await read(agent.as(MARIE), dinner));
	const version = await agent
		.as(MARIE)
		.edit(
			await read(agent.as(MARIE), dinner),
			turnOf(dinnerTurns, "For six").message,
			"For eight",
			"leaving-edit",
			"en",
		);
	await (await read(agent.as(MARIE), version)).waitForIdle(context);
	await agent.as(MARIE).changeThread(dinner, "pin");
	await agent.as(LEA).changeThread(dinner, "pin");
	const fish = turnOf(dinnerTurns, "Something with fish").message;
	const plants = await chat(agent.as(MARIE), "Who waters the plants this week?");
	await agent.as(MARIE).share(plants, true);
	const garden = await chat(agent.as(LEA), "When do we plant the tomatoes?");
	await agent.as(LEA).share(garden, true);
	await say(agent.as(MARIE), garden, "After the frost");
	const hers = turnOf(await entriesOf(await read(agent.as(LEA), garden)), "After the frost").message;
	await agent.as(MARIE).changeThread(garden, "pin");
	const holidays = await chat(agent.as(OWNER), "Where do we go in August?");
	await agent.as(OWNER).share(holidays, true);
	await agent.as(MARIE).changeThread(holidays, "archive");
	const diary = await chat(agent.as(LEA), "Dear diary");
	const before = {
		told: (await entriesOf(await read(agent.as(LEA), told))).length,
		version: (await entriesOf(await read(agent.as(LEA), version))).length,
	};
	await agent.close();

	const gone = [films, aside, boxes, run];
	const { harness } = await bare("app");
	const threads = (ids: readonly ConversationId[]) =>
		Promise.all(ids.map((id) => harness.snapshot(Thread, id, context)));
	try {
		// What a routine writes when it runs in the conversation she shared: hers names nobody, so its run is the
		// conversation's owner's, and so is the family's (`turnPersonOf` in `conversations.ts`).
		const runMessage = (family: boolean) => ({
			kind: ROUTINE_MESSAGE,
			data: {
				routine: family ? 2 : 1,
				title: "Plants",
				prompt: "Say whose turn it is.",
				rule: { repeat: "daily", time: "08:00" },
				due: "2029-03-06T08:00",
				family,
			},
		});
		const [own, family] = await harness.commit(
			async (tx) => [await tx.appendEntry(plants, runMessage(false)), await tx.appendEntry(plants, runMessage(true))],
			context,
		);
		/** Whose a run that `entry` started in the conversation of `thread` is, as each tool call asks. */
		const actsAs = (
			entry: { kind: string; data?: unknown },
			thread: NonNullable<Awaited<ReturnType<typeof threads>>[0]>,
		) => messages.payerOf(entry, threadOwner(thread)) ?? threadOwner(thread);

		// The run had nothing to report, as `settleRun` leaves one; a run goes on in her project's conversation; and as
		// the limits count them, a run of hers goes on in Léa's conversation and a message of hers waits in the owner's.
		// In those she shared, a run Léa's message started goes on in one, and her routine's in the other.
		await harness.commit(async (tx) => {
			Object.assign(await tx.doc(Thread, run), { quiet: true, routine: 7 });
			(await tx.doc(LiveDoc, boxes)).run = { taskId: 8, inputs: [], turns: 0 } as never;
			(await tx.doc(LiveDoc, garden)).run = { taskId: 9, inputs: [], turns: 0, first: hers } as never;
			(await tx.doc(LiveDoc, dinner)).run = { taskId: 10, inputs: [], turns: 0, first: fish } as never;
			(await tx.doc(LiveDoc, plants)).run = { taskId: 11, inputs: [], turns: 0, first: own.id } as never;
			const waiting = { kind: MESSAGE, data: { text: "And in July?", files: [], by: MARIE } };
			(await tx.doc(InboxDoc, holidays)).items.push({ id: 99, mode: "followUp", content: "", entry: waiting } as never);
		}, context);
		const diaryBefore = await threads([diary]);

		// What the dialog counts: a thread's versions are one, and the quiet run none.
		const theirs = await harness.commit((tx) => threadsOf(tx, MARIE), context);
		assert.deepEqual(sorted(theirs.private), sorted(gone));
		assert.deepEqual(theirs.threads, { private: 3, shared: 3 });

		const removed = await harness.commit((tx) => removeThreadsOf(tx, MARIE, OWNER), context);
		assert.deepEqual(sorted(removed.stopped), sorted(gone), "what she kept to herself is deleted, to stop");
		assert.deepEqual(
			sorted(removed.running),
			sorted([plants, garden, holidays]),
			"and what goes on as her in those that stay, but not Léa's run in the one she shared",
		);
		assert.ok(gone.every((id) => !removed.kept.includes(id)));
		assert.ok([told, dinner, version, plants, garden, holidays, diary].every((id) => removed.kept.includes(id)));
		// Only what a branch that stays reads through is kept, hidden.
		assert.deepEqual(
			(await threads(gone)).map((thread) => thread?.visibility),
			["tombstone", "deleted", "deleted", "deleted"],
		);
		for (const thread of await threads([told, dinner, version])) {
			assert.equal(thread?.owner, OWNER, "what she shared is the heir's");
			assert.equal(thread?.shared, true);
			assert.equal(thread?.visibility, "visible");
		}
		// The one her routine's run goes on in stays hers until that run is over: the run is its owner's, and would
		// act as the heir from here on, with the heir's account in the family's apps.
		const [held] = await threads([plants]);
		assert.ok(held);
		assert.deepEqual([held.owner, held.shared, held.visibility], [MARIE, true, "visible"]);
		assert.equal(actsAs(own, held), MARIE, "the run under way is still hers, for the removal to abort");
		// A deleted one stays hers: the run still under way in her project's conversation speaks for her until it is
		// aborted, never for the heir, in whose notes it would write; and so does the one the shared branch reads through.
		for (const thread of await threads(gone)) {
			assert.ok(thread);
			assert.deepEqual(audienceOf(thread), { person: MARIE });
		}
		assert.deepEqual((await threads([dinner]))[0]?.pinnedBy, [LEA], "her star goes, Léa's stays");
		assert.deepEqual((await threads([garden]))[0]?.pinnedBy, []);
		assert.deepEqual((await threads([holidays]))[0]?.archivedBy, []);
		assert.equal((await threads([garden]))[0]?.owner, LEA);
		assert.deepEqual(await threads([diary]), diaryBefore, "what is someone else's alone is untouched");
		assert.deepEqual(naming(database, gone), [], "no note, library or run names a deleted one, in any revision");
		assert.deepEqual(
			(await sandboxState(harness, [], context)).forget,
			sorted([aside, boxes, run]),
			"and their files are to leave the sandbox, but for the hidden one's",
		);

		// Again, as the removal's second pass: nothing more changes, and what still goes on as her is found again.
		const all = [...removed.kept, ...gone];
		const once = await threads(all);
		assert.deepEqual(await harness.commit((tx) => removeThreadsOf(tx, MARIE, OWNER), context), {
			...removed,
			stopped: [],
		});
		assert.deepEqual(await threads(all), once);

		// The same holds for the family's routine running in her conversation, and for a run of hers still waiting.
		for (const going of ["family", "waiting"] as const) {
			await harness.commit(async (tx) => {
				const live = await tx.doc(LiveDoc, plants);
				if (going === "family") {
					live.run = { taskId: 12, inputs: [], turns: 0, first: family.id } as never;
				} else {
					delete live.run;
					(await tx.doc(InboxDoc, plants)).items.push({ id: 98, mode: "followUp", content: "", entry: own } as never);
				}
			}, context);
			const again = await harness.commit((tx) => removeThreadsOf(tx, MARIE, OWNER), context);
			assert.deepEqual(sorted(again.running), sorted(removed.running), going);
			const [still] = await threads([plants]);
			assert.ok(still);
			assert.equal(still.owner, MARIE, going);
			assert.equal(actsAs(going === "family" ? family : own, still), MARIE, going);
		}

		// Those the removal aborts, which a bare Harness cannot. Its second pass then hands on the one it left hers.
		await harness.commit(async (tx) => {
			for (const id of [boxes, garden, dinner]) {
				delete (await tx.doc(LiveDoc, id)).run;
			}
			for (const id of [holidays, plants]) {
				(await tx.doc(InboxDoc, id)).items = [];
			}
		}, context);
		const last = await harness.commit((tx) => removeThreadsOf(tx, MARIE, OWNER), context);
		assert.deepEqual(last, { stopped: [], running: [], kept: removed.kept });
		const handed = await threads(all);
		assert.equal(handed[all.indexOf(plants)]?.owner, OWNER, "nothing of hers goes on there: it is the heir's");
		assert.deepEqual(
			handed.filter((_, at) => all[at] !== plants),
			once.filter((_, at) => all[at] !== plants),
			"and nothing else changes",
		);
	} finally {
		await harness.close(context);
	}

	// The next start erases the deleted ones, but the one a branch that stays reads through.
	agent = await openAgent();
	try {
		const [me, marie, lea] = [agent.as(OWNER), agent.as(MARIE), agent.as(LEA)];
		for (const id of gone) {
			for (const my of [me, marie, lea]) {
				assert.equal(await my.get(id), undefined, `conversation ${id} is deleted for everyone`);
			}
		}
		const db = new DatabaseSync(database, { readOnly: true });
		try {
			const left = db.prepare(`SELECT id FROM conversations WHERE id IN (${gone.join(", ")})`).all();
			assert.deepEqual(
				left.map((kept) => kept.id),
				[films],
				"and erased, as any deleted conversation",
			);
		} finally {
			db.close();
		}
		const row = (await me.list("en")).find((listed) => listed.id === version);
		assert.equal(row?.mine, true);
		assert.equal(row?.owner.email, OWNER);
		assert.equal(row?.shared, true);
		assert.equal((await entriesOf(await read(lea, version))).length, before.version, "with every message");
		assert.equal((await entriesOf(await read(lea, told))).length, before.told, "and the branch its whole history");
		assert.equal((await lea.list("en")).find((listed) => listed.id === version)?.pinned, true);
		await assert.rejects(marie.share(version, false), NotYours, "back, she is one of its readers");
		await me.share(told, true);
		assert.equal((await lea.get(diary))?.id, diary);
		// Back, she does nothing with the hidden conversation that still names her: it is nobody's to read.
		assert.ok((await marie.list("en")).every((listed) => listed.id !== films));
		await assert.rejects(marie.owner(films), NotYours);
		await assert.rejects(marie.share(films, true), NotYours);
		await assert.rejects(marie.changeThread(films, "unarchive"), NotYours);
	} finally {
		await agent.close();
	}
	/** The conversations whose thread names her, in any stored revision. */
	const namingHer = () => {
		const db = new DatabaseSync(database, { readOnly: true });
		try {
			const rows = db
				.prepare(
					`SELECT DISTINCT d.owner_id AS id FROM document_revisions r JOIN documents d ON d.id = r.document_id
					WHERE d.kind = ? AND instr(r.content, ?) > 0`,
				)
				.all(Thread.definition.kind, MARIE);
			return rows.map((row) => row.id);
		} finally {
			db.close();
		}
	};
	assert.deepEqual(namingHer(), [films], "only the hidden one names her, for as long as the branch reads through it");

	// Once the heir deletes the branch, the next start erases what it read through, and nothing names her.
	agent = await openAgent();
	try {
		await agent.as(OWNER).remove(await read(agent.as(OWNER), told));
	} finally {
		await agent.close();
	}
	await (await openAgent()).close();
	assert.deepEqual(namingHer(), []);
});

test("what a leaver spent stays in the family's months under no name, their cap goes, and the heir pays what they paid", async () => {
	const { path, storage, harness } = await bare("usage");
	let clock = Date.parse("2029-02-10T09:00:00Z");
	const needs = ledgerNeeds(harness);
	const costs = ledger({
		...needs,
		harness,
		storage,
		context,
		now: () => clock,
		ownerOf: async () => LEA,
	});
	/** A request of `kind` that cost `cost` dollars, as a model answers one. */
	const answer = (cost: number) =>
		({
			provider: "faux",
			model: "faux-quick",
			usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: cost } },
		}) as never;
	const month = async (key: string) => {
		const totals = await harness.snapshot(UsageMonth, key, context);
		assert.ok(totals);
		return totals;
	};
	const names = { named: [OWNER], nameOf: (person: string) => nameOf({ names: { [OWNER]: "Étienne" } }, person) };
	try {
		// Last month and this one, with Marie's cap; and a conversation of Léa's, shared, whose latest run Marie's message
		// started and paid, as the ledger saw it start and end.
		costs.chargeService("speech", "voice", 5, MARIE);
		costs.chargeService("speech", "voice", 3, OWNER);
		await costs.flush();
		clock = Date.parse("2029-03-06T09:00:00Z");
		costs.chargeService("speech", "voice", 4, MARIE);
		costs.chargeService("speech", "voice", 2, OWNER);
		await costs.setLimits({ personCaps: { [MARIE]: 20, [OWNER]: 50 } });
		const garden = await harness.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		const hers = await harness.commit(
			async (tx) =>
				(await tx.appendEntry(garden, { kind: MESSAGE, data: { text: "After the frost", files: [], by: MARIE } })).id,
			context,
		);
		const run = (first?: EntryId) =>
			harness.commit(async (tx) => {
				const live = await tx.doc(LiveDoc, garden);
				if (first === undefined) {
					delete live.run;
				} else {
					live.run = { taskId: 9, inputs: [], turns: 0, first } as never;
				}
			}, context);
		await run(hers);
		await run();
		await harness.commit(async (tx) => {
			(await tx.doc(ConversationSpend, garden)).payer = { person: MARIE };
		}, context);
		await costs.flush();
		assert.deepEqual(
			(await costs.report(names)).people.map(({ email, spent, cap }) => ({ email, spent, cap })),
			[
				{ email: MARIE, spent: 4, cap: 20 },
				{ email: OWNER, spent: 2, cap: 50 },
			],
		);

		const months = await costs.months();
		assert.deepEqual(months, ["2029-03", "2029-02"]);
		await harness.commit((tx) => foldSpend(tx, MARIE, OWNER, months, [garden]), context);
		const march = await costs.report(names);
		assert.equal(march.total, 6, "the month's total stands");
		assert.equal(march.left, 4, "with what she had spent, under no name");
		assert.deepEqual(
			march.people.map(({ email, spent, cap }) => ({ email, spent, cap })),
			[{ email: OWNER, spent: 2, cap: 50 }],
			"she is not one of its people, and has no cap",
		);
		assert.equal(march.family + march.people.reduce((sum, person) => sum + person.spent, 0) + (march.left ?? 0), 6);
		const usage = (...kinds: string[]) => storedRevisions(path, kinds);
		const namesHer = (kind: string) => usage(kind).filter((revision) => revision.content.includes(MARIE));
		assert.deepEqual(namesHer("usage.month"), [], "no older revision of a month names her");
		const february = await costs.report(names, "2029-02");
		assert.deepEqual([february.total, february.left], [8, 5], "an earlier month too");
		assert.deepEqual(
			february.people.map((person) => person.email),
			[OWNER],
		);
		assert.deepEqual((await costs.limits()).personCaps, { [OWNER]: 50 });
		const listed = async () => (await costs.people(names, [OWNER])).map((person) => person.email);
		assert.deepEqual(await listed(), [OWNER], "nor does the limits form list her");
		assert.equal((await harness.snapshot(ConversationSpend, garden, context))?.payer?.person, OWNER);
		assert.ok(
			(await harness.snapshot(UsageDay, "2029-03-06", context))?.requests.some((request) => request.person === MARIE),
			"the day's records name her until what was under way is over",
		);

		// A form rendered before she was removed is posted after: her cap is ignored, whatever it says, the rest is
		// saved, and someone the form lists who never spent is capped all the same.
		const set = await costs.setLimits({ budget: 30, personCaps: { [MARIE]: 7, [OWNER]: 40, [LEA]: 3 } }, [OWNER, LEA]);
		assert.deepEqual(set.personCaps, { [OWNER]: 40, [LEA]: 3 });
		assert.equal(set.budget, 30);
		await costs.setLimits({ personCaps: { [MARIE]: -1 } }, [OWNER, LEA]);
		assert.deepEqual(await listed(), [OWNER, LEA]);

		// A request of the run she started is answered after the commit, and charged to her: the second pass folds it.
		costs.charge("title", { conversation: garden })(answer(0.5));
		await costs.flush();
		assert.equal((await month("2029-03")).people[MARIE], 0.5);
		await costs.foldLate(MARIE, OWNER, [garden]);
		assert.deepEqual(await month("2029-03"), {
			...(await month("2029-03")),
			total: 6.5,
			left: 4.5,
			people: { [OWNER]: 2 },
		});

		// Nor do the days name her, in any revision: her requests stay, as someone's who left.
		assert.deepEqual([...namesHer("usage.month"), ...namesHer("usage.day")], []);
		const asked = (await harness.snapshot(UsageDay, "2029-03-06", context))?.requests;
		assert.deepEqual(
			asked?.map(({ kind, cost, person, left }) => ({ kind, cost, person, left })),
			[
				{ kind: "speech", cost: 4, person: undefined, left: true },
				{ kind: "speech", cost: 2, person: OWNER, left: undefined },
				{ kind: "title", cost: 0.5, person: undefined, left: true },
			],
		);

		// From then on, what that conversation costs with nobody's run under way is the heir's, never hers.
		costs.charge("title", { conversation: garden })(answer(0.25));
		await costs.flush();
		assert.deepEqual((await month("2029-03")).people, { [OWNER]: 2.25 });
		const stored = usage("usage.month", "usage.day");
		await costs.foldLate(MARIE, OWNER, [garden]);
		assert.equal((await month("2029-03")).left, 4.5, "again, nothing changes");
		assert.deepEqual(usage("usage.month", "usage.day"), stored, "nor is anything more stored");
	} finally {
		await costs.close();
		await harness.close(context);
	}
});
