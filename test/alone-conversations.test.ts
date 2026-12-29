// The conversations on Pi Durable, with none of the app, as another assistant would put them together: a message one
// person sends, read back by the search in the conversations its reader sees, a branch of it, and a kind of message
// only this test knows.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { type Conversation, defineEntry, InboxDoc, UserEntry } from "@earendil-works/pi-durable";
import {
	CONVERSATION_SEARCH_TOOL,
	conversationsExtension,
} from "../src/extensions/conversations/conversation-search.ts";
import { conversations, NotYours } from "../src/extensions/conversations/conversations.ts";
import type { ConversationsNeeds } from "../src/extensions/conversations/conversations-needs.ts";
import { forkings } from "../src/extensions/conversations/forks.ts";
import { messageKinds } from "../src/extensions/conversations/message-kinds.ts";
import { MESSAGE, type MessageData } from "../src/extensions/conversations/message-model.ts";
import { messenger } from "../src/extensions/conversations/messaging.ts";
import { callKinds } from "../src/extensions/conversations/steps.ts";
import { setFirstOwner, Thread } from "../src/extensions/conversations/threads.ts";
import { byOf } from "../src/extensions/conversations/transcript.ts";
import { openFileStore } from "../src/shared/file-store.ts";
import { alone, textOf } from "./alone-fixture.ts";
import { until } from "./until.ts";

const SAM = "sam@localhost";
const MARIE = "marie@localhost";
const NOW = Date.parse("2027-01-12T10:00:00Z");

/** A message a letterbox put in the conversation: a kind no extension of Mamilou's has. */
const Letter = defineEntry<{ from: string; to?: "owner" }>("test.letter");

/** What an app gives the conversations that keeps nothing beside them; `done` says what it was asked to do. */
function family() {
	const done: string[] = [];
	/** Whether a turn under way waits on a card, and how each input that closed it was to be read: `apart` or not. */
	const card: { open: boolean; closed: boolean[] } = { open: false, closed: [] };
	const inFork = (what: string) => async () => {
		done.push(what);
	};
	const needs: ConversationsNeeds = {
		messages: messageKinds([
			{
				kind: Letter.kind,
				text: (data) => `A letter from ${(data as { from: string }).from}`,
				quote: undefined,
				answersCard: false,
				runOf: (data) => (data as { to?: "owner" }).to ?? "family",
			},
		]),
		calls: callKinds({}, new Set()),
		owner: SAM,
		people: async () => (person) => ({ name: person === SAM ? "Sam" : "Marie", picture: undefined }),
		untitled: () => "New conversation",
		notesOf: async () => ({ project: () => undefined, changedIn: () => [] }),
		familyProjects: async () => () => undefined,
		leaveProject: async () => {},
		deleteThreads: async () => [],
		startConnectors: async () => {},
		giveLibrary: async () => {},
		syncConnectors: async () => {},
		cards: {
			rests: async () => false,
			waiting: async () => new Map(),
			open: async () =>
				card.open ? { rests: true, close: (apart: boolean) => void card.closed.push(apart) } : undefined,
			closed: async () => {},
		},
		fork: {
			copyGiven: inFork("given"),
			copySpend: inFork("spend"),
			forgetAllowed: inFork("allowed"),
			forgetNotes: inFork("notes"),
			inherit: inFork("inherit"),
			endRun: inFork("run"),
		},
		offersRunTools: () => false,
		stepLabel: () => undefined,
		changesElsewhere: () => true,
		handOver: { tool: "hand_over", dirOf: (id) => `/home/${id}` },
		leaving: async () => false,
		limits: { refusalIn: async () => undefined, recorded: async () => {} },
		chargeTitle: () => () => {},
		chargeRecap: () => () => {},
		clockTool: "clock",
		changedNotes: async () => ({ lines: ["The list changed."], shown: [], saw: async () => {} }),
		watchAnswer: () => {},
		runTask: { kind: "test.run", conversation: "conversation", erased: [] },
		keepInProject: async () => {},
	};
	return { needs, done, card };
}

/** The conversations, the first of them Sam's, with the model that names them. */
async function start() {
	const { needs, done, card } = family();
	const app = await alone(
		[conversationsExtension(() => ({ ...needs, harness, lastMessageOf: chats.lastMessageOf, timeZone: "UTC" }))],
		{ now: () => NOW },
	);
	const { harness } = app;
	const onCommit = (advance: Parameters<Parameters<typeof conversations>[0]["onCommit"]>[0]) => {
		const watch = harness.observeCommits({ advance, end: () => {} });
		return () => watch.detach();
	};
	const chats = conversations({ ...needs, harness, now: () => NOW, onCommit });
	const naming = fauxProvider();
	naming.setResponses([fauxAssistantMessage("The garden shed")]);
	const models = createModels();
	models.setProvider(naming.provider);
	const { sendMessage, sendDecision, steer } = messenger({
		...needs,
		harness,
		store: openFileStore("/nowhere"),
		now: () => NOW,
		timeZone: "UTC",
		computer: false,
		models,
		model: naming.getModel(),
		closing: new AbortController().signal,
		logFailure: (what, error) => assert.fail(`${what}: ${error}`),
		conversations: {
			threadOf: chats.threadOf,
			titleOf: chats.titleOf,
			describeUpload: async () => assert.fail("no file was sent"),
			refusalOf: async () => undefined,
			switchModel: async () => undefined,
		},
	});
	const forks = forkings({
		...needs,
		harness,
		context,
		now: () => NOW,
		configureModel: async () => {},
		threadOf: chats.threadOf,
		records: chats.allConversations,
		lastMessageOf: chats.lastMessageOf,
	});
	const own = (conversation: Conversation, owner: string, shared: boolean) =>
		conversation.commit(async (tx) => {
			Object.assign(await tx.doc(Thread, conversation.id), { owner, shared });
		}, context);
	return { ...app, chats, forks, done, card, own, sendMessage, sendDecision, steer };
}

/** The messages that wait in `conversation`'s queue, in order: how each waits, and its text. */
async function queueOf({ harness, root }: Awaited<ReturnType<typeof start>>) {
	const { items } = (await harness.snapshot(InboxDoc, root.id, context)) ?? { items: [] };
	return items.map((item) => [item.mode, (item.entry?.data as MessageData | undefined)?.text ?? ""]);
}

test("a thread that names nobody is read by nobody until the app says whose it is", async () => {
	const { chats, root, close } = await start();
	try {
		await assert.rejects(chats.readThread(root.id, SAM), /whose the threads that name nobody are was not said/);
		setFirstOwner(SAM);
		await chats.readThread(root.id, SAM);
		await assert.rejects(chats.readThread(root.id, MARIE), NotYours);
	} finally {
		await close();
	}
});

test("a message is framed, named, branched, and found by the conversations whose reader sees it", async () => {
	const { harness, root, chats, forks, done, own, sendMessage, answers, call, close } = await start();
	try {
		await own(root, SAM, false);
		let read = "";
		answers([
			(transcript) => {
				read = JSON.stringify(transcript.messages);
				return fauxAssistantMessage("Green.");
			},
		]);
		await sendMessage(root, { text: "Which paint for the shed?", files: [] }, "r1", "en", SAM);
		await root.waitForIdle(context);
		assert.match(read, /This conversation: \/c\/\d+\\nThe list changed\.\\n<\/context>\\nWhich paint for the shed\?/);
		await until(async () => (await chats.titleOf(root.id)) === "The garden shed", "the title");

		// Branched from its answer: each part another extension keeps is set right, in order.
		const { items } = await root.entries({ order: "ascending" }, 50, undefined, context);
		const answer = items.find(({ kind }) => kind === "pi.assistant");
		assert.ok(answer);
		assert.deepEqual(await forks.marks(root.id, MARIE), { branch: false, edit: true });
		const branch = await forks.branch(root, answer.id);
		assert.deepEqual(done, ["allowed", "notes", "inherit", "run"]);
		assert.equal((await chats.readThread(branch, SAM)).owner, SAM);
		await assert.rejects(chats.readThread(branch, MARIE), NotYours);

		// A letter opens a conversation of Marie's, whose words Sam finds only once it is shared.
		const theirs = await harness.createConversation({ ownership: { kind: "ownerless" } }, context);
		await own(theirs, MARIE, false);
		await theirs.commit(async (tx) => {
			const said = (content: string) => [{ role: "user" as const, content, timestamp: NOW }];
			await tx.appendEntry(Letter, theirs.id, { data: { from: "Ann" }, model: said("Dear all, it is sold.") });
			await tx.appendEntry(UserEntry, theirs.id, { model: said("The shed is sold!") });
		}, context);
		const search = async () => textOf((await call(CONVERSATION_SEARCH_TOOL, { pattern: "sold" })).result);
		assert.equal(await search(), 'No message matches "sold".');
		await own(theirs, MARIE, true);
		assert.match(await search(), /# A letter from Ann \(\/c\/\d+\)\n- .*, Marie: The shed is sold!$/);
	} finally {
		await close();
	}
});

test("what is written instead of an answer is read in the turn of whoever it is for, and starts another's own", async () => {
	for (const [who, apart] of [
		[SAM, false],
		[MARIE, true],
	] as const) {
		const app = await start();
		const { root, card, own, sendMessage, sendDecision, steer, answers, close } = app;
		const held = Promise.withResolvers<void>();
		const mode = apart ? "followUp" : "steer";
		try {
			await own(root, SAM, true);
			let asked = false;
			answers([
				async () => {
					asked = true;
					await held.promise;
					return fauxAssistantMessage("Green.");
				},
				...["One.", "Two.", "Three.", "Four."].map((text) => fauxAssistantMessage(text)),
			]);
			await sendMessage(root, { text: "Which paint?", files: [] }, "r1", "en", SAM);
			await until(() => asked, "the turn");
			await sendMessage(root, { text: "Queued", files: [] }, "r2", "en", who);
			await sendMessage(root, { text: "Later", files: [] }, "r3", "en", SAM);
			assert.deepEqual(await queueOf(app), [
				["followUp", "Queued"],
				["followUp", "Later"],
			]);

			card.open = true;
			await sendMessage(root, { text: "Typed", files: [] }, "r4", "en", who);
			await sendDecision(root, who, "en", {
				requestId: "r5",
				text: "Tapped",
				entry: { kind: MESSAGE, data: { text: "Tapped", files: [], by: who } },
			});
			// Moved up by someone else, it is its writer's still; and another's goes before those already waiting.
			const [queued] = (await app.harness.snapshot(InboxDoc, root.id, context))?.items ?? [];
			assert.ok(queued);
			for (const tap of ["the first", "a retry"]) {
				assert.equal(await steer(root, queued.id, "en", who === SAM ? MARIE : SAM), "steered", tap);
			}
			assert.deepEqual(card.closed, [apart, apart, apart]);
			const queue = await queueOf(app);
			assert.deepEqual(queue.filter(([, text]) => text !== "Later").toSorted(), [
				[mode, "Queued"],
				[mode, "Tapped"],
				[mode, "Typed"],
			]);
			if (apart) {
				assert.deepEqual(queue[0], [mode, "Queued"], "moved up, it is the first");
			}
		} finally {
			card.open = false;
			held.resolve();
			await root.waitForIdle(context);
			await close();
		}
	}
});

test("a run nobody wrote is read as its owner's or the family's: any other's message starts one of its own", async () => {
	for (const [letter, who, apart] of [
		[{ from: "Ann" }, SAM, true],
		[{ from: "Ann", to: "owner" }, MARIE, true],
		[{ from: "Ann", to: "owner" }, SAM, false],
	] as const) {
		const app = await start();
		const { root, card, own, sendMessage, answers, close } = app;
		const held = Promise.withResolvers<void>();
		try {
			await own(root, SAM, true);
			answers([
				async () => {
					await held.promise;
					return fauxAssistantMessage("Read.");
				},
				fauxAssistantMessage("Sold."),
			]);
			await root.submit({ type: "input", content: "Sold.", entry: { kind: Letter.kind, data: letter } }, context);
			card.open = true;
			await sendMessage(root, { text: "Which one?", files: [] }, "r1", "en", who);
			assert.deepEqual(
				[card.closed, await queueOf(app)],
				[[apart], [[apart ? "followUp" : "steer", "Which one?"]]],
				`${JSON.stringify(letter)}, ${who}`,
			);
		} finally {
			card.open = false;
			held.resolve();
			await root.waitForIdle(context);
			await close();
		}
	}
});

test("a message moved up into a run that failed goes before the next one sent, whose turn is its own", async () => {
	const app = await start();
	const { root, own, sendMessage, steer, answers, close } = app;
	const failure = Promise.withResolvers<void>();
	try {
		await own(root, SAM, true);
		let asked = false;
		answers([
			async () => {
				asked = true;
				await failure.promise;
				return fauxAssistantMessage("", { stopReason: "error", errorMessage: "Told to fail." });
			},
			fauxAssistantMessage("Sam's."),
			fauxAssistantMessage("Marie's."),
		]);
		await sendMessage(root, { text: "Which paint?", files: [] }, "r1", "en", SAM);
		await until(() => asked, "the turn");
		await sendMessage(root, { text: "Or a varnish", files: [] }, "r2", "en", SAM);
		const [sams] = (await app.harness.snapshot(InboxDoc, root.id, context))?.items ?? [];
		assert.ok(sams);
		assert.equal(await steer(root, sams.id, "en", SAM), "steered");
		failure.resolve();
		await root.waitForIdle(context);
		await sendMessage(root, { text: "Sold yet?", files: [] }, "r3", "en", MARIE);
		await root.waitForIdle(context);
		const { items } = await root.entries({ order: "ascending" }, 50, undefined, context);
		assert.deepEqual(
			items.slice(-4).map((entry) => byOf(entry) ?? entry.model?.[0]?.content),
			[SAM, [{ type: "text", text: "Sam's." }], MARIE, [{ type: "text", text: "Marie's." }]],
		);
	} finally {
		failure.resolve();
		await root.waitForIdle(context);
		await close();
	}
});

test("a message moved up where a failed run left it goes alone: another's left there waits for its run to end", async () => {
	const app = await start();
	const { root, own, sendMessage, steer, answers, close } = app;
	const failure = Promise.withResolvers<void>();
	const held = Promise.withResolvers<void>();
	try {
		await own(root, SAM, true);
		let asked = false;
		answers([
			async () => {
				asked = true;
				await failure.promise;
				return fauxAssistantMessage("", { stopReason: "error", errorMessage: "Told to fail." });
			},
			async () => {
				await held.promise;
				return fauxAssistantMessage("Marie's.");
			},
			fauxAssistantMessage("Sam's."),
		]);
		await sendMessage(root, { text: "Which paint?", files: [] }, "r1", "en", SAM);
		await until(() => asked, "the turn");
		await sendMessage(root, { text: "Or a varnish", files: [] }, "r2", "en", SAM);
		await sendMessage(root, { text: "Sold yet?", files: [] }, "r3", "en", MARIE);
		const queued = async () => (await app.harness.snapshot(InboxDoc, root.id, context))?.items ?? [];
		const [sams, maries] = await queued();
		assert.ok(sams && maries);
		assert.equal(await steer(root, sams.id, "en", SAM), "steered");
		failure.resolve();
		await root.waitForIdle(context);
		assert.deepEqual((await queueOf(app)).toSorted(), [
			["followUp", "Sold yet?"],
			["steer", "Or a varnish"],
		]);

		assert.equal(await steer(root, maries.id, "en", MARIE), "steered");
		assert.deepEqual(await queueOf(app), [["followUp", "Or a varnish"]], "it is not read in the run under way");
		held.resolve();
		await root.waitForIdle(context);
		const { items } = await root.entries({ order: "ascending" }, 50, undefined, context);
		const said = items.flatMap(({ model }) => model ?? []).slice(-4);
		assert.deepEqual(
			said.map((message) => (message.role === "user" ? "written" : JSON.stringify(message.content))),
			["written", '[{"type":"text","text":"Marie\'s."}]', "written", '[{"type":"text","text":"Sam\'s."}]'],
		);
	} finally {
		failure.resolve();
		held.resolve();
		await root.waitForIdle(context);
		await close();
	}
});
