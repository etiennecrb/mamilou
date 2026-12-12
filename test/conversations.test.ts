// New chat: a chat that never gets a message leaves no conversation behind, and a retried first message lands once.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Conversation } from "@earendil-works/pi-durable";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-new-chat-"));
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { viewState } = await import("../src/agent/transcript.ts");

/** Every request in these tests is the owner's, as without Cloudflare Access. */
const OWNER = "me@localhost";

const { Entries } = await import("../src/ui/chat.tsx");

/** The conversation's first committed answer, once the dev model has finished streaming it. */
async function firstAnswer(conversation: Conversation): Promise<AssistantMessage> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const page = await conversation.entries({ order: "ascending" }, 20, undefined, context);
		for (const entry of page.items) {
			const message = entry.model?.find((candidate) => candidate.role === "assistant");
			if (message?.role === "assistant") {
				return message;
			}
		}
		await sleep(50);
	}
	assert.fail("the dev model did not answer within 10 s");
}

test("a new chat exists only once its first message arrives", async () => {
	const agent = await openAgent();
	try {
		// The root conversation is the only record, and it has no message, so the list is empty; opening a draft creates
		// nothing either.
		assert.equal((await agent.as(OWNER).list("en")).length, 0);

		// The first message reuses the empty root, and a retried POST lands in it once.
		const first = await agent.as(OWNER).start({ text: "hello", files: [] }, "draft-first-message", "en");
		assert.equal(await agent.as(OWNER).start({ text: "hello", files: [] }, "draft-first-message", "en"), first);
		assert.equal((await agent.as(OWNER).list("en")).length, 1);

		// The root is no longer empty, so the next first message creates a conversation of its own.
		const second = await agent.as(OWNER).start({ text: "hello again", files: [] }, "draft-second-message", "en");
		assert.notEqual(second, first);
		assert.equal(await agent.as(OWNER).start({ text: "hello again", files: [] }, "draft-second-message", "en"), second);
		assert.equal((await agent.as(OWNER).list("en")).length, 2);

		// Two overlapping sends of one message still open one conversation.
		const overlapping = await Promise.all([
			agent.as(OWNER).start({ text: "third", files: [] }, "draft-third-message", "en"),
			agent.as(OWNER).start({ text: "third", files: [] }, "draft-third-message", "en"),
		]);
		assert.deepEqual(overlapping, [overlapping[0], overlapping[0]]);
		assert.equal((await agent.as(OWNER).list("en")).length, 3);

		// Two different first messages at once, from two tabs, open two conversations, never one holding both.
		const tabs = await Promise.all([
			agent.as(OWNER).start({ text: "from one tab", files: [] }, "draft-tab-one", "en"),
			agent.as(OWNER).start({ text: "from another", files: [] }, "draft-tab-two", "en"),
		]);
		assert.notEqual(tabs[0], tabs[1]);
		assert.equal((await agent.as(OWNER).list("en")).length, 5);
	} finally {
		// Stop the answers the dev model is still streaming, so closing does not race them.
		for (const chat of await agent.as(OWNER).list("en")) {
			const conversation = await agent.as(OWNER).get(chat.id);
			await conversation?.abort(context);
		}
		await agent.close();
	}
});

test("the dev model thinks before it answers, and the transcript can keep that block open", async () => {
	const agent = await openAgent();
	let conversation: Conversation | undefined;
	try {
		conversation = await agent
			.as(OWNER)
			.get(await agent.as(OWNER).start({ text: "tell me something", files: [] }, "dev-thinking-message", "en"));
		assert.ok(conversation);
		const answer = await firstAnswer(conversation);
		assert.deepEqual(
			answer.content.map((part) => part.type),
			["thinking", "text"],
		);

		const view = await viewState(conversation, context);
		try {
			const html = String(await Entries({ view: view.value, language: "en" }).toString());
			assert.ok(html.includes(`<details class="activity" id="steps-thinking-${answer.timestamp}-0">`));
			assert.ok(html.includes("Nothing to look up"));
		} finally {
			view.dispose();
		}
	} finally {
		await conversation?.abort(context);
		await agent.close();
	}
});

test("a thread is running in the sidebar while it answers, which hears when the run starts and ends", async () => {
	const agent = await openAgent();
	let conversation: Conversation | undefined;
	// Each notification lists the threads once it is out of the commit, as the page's stream does.
	const seen: boolean[] = [];
	let id: Conversation["id"] | undefined;
	const unsubscribe = agent.subscribeThreads(() => {
		setTimeout(() => {
			agent
				.as(OWNER)
				.list("en")
				.then((chats) => seen.push(chats.find((chat) => chat.id === id)?.running ?? false))
				.catch(() => undefined);
		});
	});
	try {
		id = await agent.as(OWNER).start({ text: "running in the sidebar", files: [] }, "running-thread", "en");
		conversation = await agent.as(OWNER).get(id);
		assert.ok(conversation);
		assert.equal((await agent.as(OWNER).list("en")).find((chat) => chat.id === id)?.running, true);
		await firstAnswer(conversation);
		const deadline = Date.now() + 10_000;
		while ((await agent.as(OWNER).list("en")).find((chat) => chat.id === id)?.running) {
			assert.ok(Date.now() < deadline, "the run did not end within 10 s");
			await sleep(50);
		}
		// The last notice lists the threads after a timer: wait for it to say the run ended, rather than for a fixed time.
		const heard = Date.now() + 10_000;
		while (seen.at(-1) !== false && Date.now() < heard) {
			await sleep(25);
		}
		// The answer streamed in many commits; the sidebar heard of the conversation becoming its owner's, of the run's
		// start and its end, and of the title.
		assert.ok(seen.includes(true), "the sidebar heard that the thread runs");
		assert.equal(seen.at(-1), false, "the sidebar heard that the run ended");
		assert.ok(seen.length <= 5, `the sidebar was sent ${seen.length} times`);
	} finally {
		unsubscribe();
		await conversation?.abort(context);
		await agent.close();
	}
});

test("a compacted conversation's page reads the entries before each compaction once, while the model reads the summary on", async () => {
	const { CompactionEntry } = await import("@earendil-works/pi-durable");
	const { wholeView } = await import("../src/agent/transcript.ts");
	const agent = await openAgent();
	try {
		const me = agent.as(OWNER);
		const id = await me.start({ text: "first question", files: [] }, "compaction-first", "en");
		const conversation = await me.get(id);
		assert.ok(conversation !== undefined);
		await me.send(conversation, { text: "second question", files: [] }, "compaction-second", "en");
		const answered = async () => {
			const deadline = Date.now() + 10_000;
			while (Date.now() < deadline) {
				const items = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items;
				if (items.filter((entry) => entry.kind === "pi.assistant").length >= 2) {
					await conversation.waitForIdle(context);
					return items;
				}
				await sleep(50);
			}
			assert.fail("the dev model did not answer both messages within 10 s");
		};
		const before = await answered();
		const ids = (entries: readonly { id: number }[]) => entries.map((entry) => entry.id);
		const compact = (head: number) =>
			conversation.commit(
				(tx) =>
					tx.appendEntry(CompactionEntry, id, {
						model: [{ role: "user", content: "Summary of the questions", timestamp: Date.now() }],
						head: head as never,
						data: { reason: "manual" },
					}),
				context,
			);
		let scans = 0;
		const counted = {
			id,
			entries: (...args: Parameters<Conversation["entries"]>) => {
				scans++;
				return conversation.entries(...args);
			},
		} as Conversation;
		const whole = async () => {
			const view = await viewState(conversation, context);
			try {
				return await wholeView(counted, view.value);
			} finally {
				view.dispose();
			}
		};

		// Cut at the second message: the page shows every entry, the summary's just before it.
		const second = before.find((entry) => (entry.data as { text?: string } | undefined)?.text === "second question");
		assert.ok(second !== undefined);
		const first = await compact(second.id);
		const cut = before.findIndex((entry) => entry.id === second.id);
		assert.deepEqual(ids((await whole()).entries), [...ids(before.slice(0, cut)), first.id, ...ids(before.slice(cut))]);
		const read = scans;
		assert.ok(read > 0);
		await whole();
		await whole();
		assert.equal(scans, read, "the entries before the compaction are read once, not at every snapshot");

		// What the model reads is still the summary and what follows it.
		const { messages } = await conversation.context(context);
		assert.equal(messages[0]?.role === "user" && messages[0].content, "Summary of the questions");
		assert.ok(!JSON.stringify(messages).includes("first question"));

		// A second compaction is read anew, and the first one's divider stays before the entry it kept.
		const last = before.at(-1);
		assert.ok(last !== undefined);
		const latest = await compact(last.id);
		assert.deepEqual(ids((await whole()).entries), [
			...ids(before.slice(0, cut)),
			first.id,
			...ids(before.slice(cut, -1)),
			latest.id,
			last.id,
		]);
		assert.ok(scans > read);
	} finally {
		await agent.close();
	}
});

test("every conversation runs at its entry's thinking level, the default's when nobody picked one", async () => {
	const { buildModels } = await import("../src/agent/models.ts");
	const agent = await openAgent(
		undefined,
		buildModels({
			models: { faux: { model: "faux/faux-1", thinking: "max" }, calm: { model: "faux/faux-1", thinking: "low" } },
			default: "faux",
			guard: "faux",
			light: "faux",
		}),
	);
	try {
		const me = agent.as(OWNER);
		await me.start({ text: "as usual", files: [] }, "thinking-default", "en");
		const calm = await me.start({ text: "take it easy", files: [] }, "thinking-calm", "en", { model: "calm" });
		const chats = await me.list("en");
		assert.ok(chats.length >= 2);
		for (const chat of chats) {
			const conversation = await me.get(chat.id);
			await conversation?.waitForIdle(context);
			const level = chat.id === calm ? "low" : "max";
			assert.equal((await conversation?.agent(context))?.thinkingLevel, level, `conversation ${chat.id}`);
		}
	} finally {
		await agent.close();
	}
});
