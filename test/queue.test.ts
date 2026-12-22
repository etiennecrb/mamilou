// Queued messages: "Send now" turns a follow-up waiting for the answer into a steer the running answer reads at its
// next step, once, and the follow-up it replaces leaves no notice behind.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { Conversation, InboxState } from "@earendil-works/pi-durable";
import { t } from "../src/i18n.ts";
import { until } from "./until.ts";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-queue-"));
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { viewState } = await import("../src/agent/transcript.ts");
const { isMessageEntry } = await import("../src/agent/message-model.ts");
const { NOTICE } = await import("../src/agent/steps.ts");
const { CURRENT_TIME_TOOL } = await import("../src/agent/tools.ts");
const { scriptedModels } = await import("./scripted-model.ts");
const { Entries } = await import("../src/ui/chat.tsx");
const { Live } = await import("../src/ui/live.tsx");

type NoticeData = import("../src/agent/steps.ts").NoticeData;

/** Every request in these tests is the owner's, as without Cloudflare Access. */
const OWNER = "me@localhost";

async function inboxOf(conversation: Conversation): Promise<InboxState["items"]> {
	const view = await viewState(conversation, context);
	try {
		return (view.value.docs["pi.inbox"] as InboxState | undefined)?.items ?? [];
	} finally {
		view.dispose();
	}
}

test("Send now has the running answer read a queued message after its tool round, once, with no notice", async () => {
	const agent = await openAgent();
	let conversation: Conversation | undefined;
	try {
		// The dev model reads the clock twice before it answers: two tool rounds to steer into.
		const id = await agent.as(OWNER).start({ text: "check the time twice", files: [] }, "queue-first", "en");
		conversation = await agent.as(OWNER).get(id);
		assert.ok(conversation);
		await agent.as(OWNER).send(conversation, { text: "also say hi", files: [] }, "queue-second", "en");
		const [followUp] = await inboxOf(conversation);
		assert.equal(followUp?.mode, "followUp");

		assert.equal(await agent.as(OWNER).steer(conversation, followUp.id, "en"), "steered");
		// A retried POST finds the steer rather than sending the message again.
		assert.equal(await agent.as(OWNER).steer(conversation, followUp.id, "en"), "steered");
		const steered = await inboxOf(conversation);
		assert.ok(
			steered.every((item) => item.id !== followUp.id),
			"the follow-up was withdrawn",
		);
		assert.ok(steered.length <= 1, `${steered.length} items are queued`);

		const deadline = Date.now() + 10_000;
		while ((await agent.as(OWNER).list("en")).find((chat) => chat.id === id)?.running) {
			assert.ok(Date.now() < deadline, "the run did not end within 10 s");
			await sleep(50);
		}
		const entries = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items;
		const said = entries.flatMap((entry, index) =>
			isMessageEntry(entry) && JSON.stringify(entry.model).includes("also say hi") ? [index] : [],
		);
		assert.equal(said.length, 1, "the message was placed once");
		// Placed after a tool round, inside the run, rather than after its answer.
		assert.equal(entries[(said[0] ?? 0) - 1]?.kind, "pi.tool-result");
		assert.ok(!entries.some((entry) => entry.kind === "app.notice"), "the withdrawn follow-up left a notice");
	} finally {
		await conversation?.abort(context);
		await agent.close();
	}
});

test("Send now on a message that is no longer queued changes nothing", async () => {
	const agent = await openAgent();
	let conversation: Conversation | undefined;
	try {
		const id = await agent.as(OWNER).start({ text: "hello", files: [] }, "queue-gone", "en");
		conversation = await agent.as(OWNER).get(id);
		assert.ok(conversation);
		// The first message was taken up at once: its request ID finds its submission, but nothing waits in the inbox.
		const submission = await conversation.submit({ type: "input", content: "hello", requestId: "queue-gone" }, context);
		assert.equal(await agent.as(OWNER).steer(conversation, submission.id, "en"), "gone");
	} finally {
		await conversation?.abort(context);
		await agent.close();
	}
});

test("Send now on a message that a failed run left waiting sends it once, the failure said once by its answer", async () => {
	const agent = await openAgent();
	const me = agent.as(OWNER);
	let conversation: Conversation | undefined;
	try {
		conversation = await me.get(await me.start({ text: "please fail", files: [] }, "queue-failed", "en"));
		assert.ok(conversation);
		await me.send(conversation, { text: "what did I miss", files: [] }, "queue-left", "en");
		await conversation.waitForIdle(context);
		const [left] = await inboxOf(conversation);
		assert.equal(left?.mode, "followUp", "it waits, with no run to end");

		assert.equal(await me.steer(conversation, left.id, "en"), "steered");
		await conversation.waitForIdle(context);
		const entries = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items;
		const said = entries.filter((entry) => isMessageEntry(entry) && JSON.stringify(entry.data).includes("I miss"));
		assert.equal(said.length, 1, "the message was placed once");
		assert.equal(entries.at(-1)?.kind, "pi.assistant", "and answered");
		assert.ok(!entries.some((entry) => entry.kind === NOTICE), "a notice repeats the failed answer's error");
		assert.deepEqual(await inboxOf(conversation), []);
	} finally {
		await conversation?.abort(context);
		await agent.close();
	}
});

test("a card's answer that waits is quoted as the page words it when a Stop withdraws it", async () => {
	// A round that holds a call for approval and reads the clock: the run goes on, so the card's answer waits.
	const held = fauxToolCall("note_edit", { note: "Shopping list", append: "- [ ] milk" }, { id: "held-1" });
	const round = [held, fauxToolCall(CURRENT_TIME_TOOL, {}, { id: "clock-1" })];
	const answers = { "add milk": fauxAssistantMessage(round, { stopReason: "toolUse" }) };
	const agent = await openAgent(undefined, scriptedModels(answers));
	const me = agent.as(OWNER);
	let conversation: Conversation | undefined;
	try {
		await me.catalog?.setMode("note_edit", "ask");
		const id = await me.start({ text: "add milk", files: [] }, "queue-approval", "fr");
		conversation = await me.get(id);
		assert.ok(conversation);
		const ofKind = async (kind: string) =>
			((await conversation?.entries({}, 100, undefined, context))?.items ?? []).filter((entry) => entry.kind === kind);
		await until(async () => (await ofKind("pi.tool-result")).length === 2, "both results");
		assert.equal(await me.approve(conversation, "held-1", "note_edit", "once", "fr"), "sent");
		const [waiting] = await inboxOf(conversation);
		assert.equal(waiting?.mode, "followUp", "it waits for the answer under way");

		assert.equal(await me.steer(conversation, waiting.id, "fr"), "steered");
		await conversation.abort(context);
		await until(async () => (await ofKind(NOTICE)).length > 0, "the notice");
		const [notice] = await ofKind(NOTICE);
		const preview = "Autorisé une fois : Mise à jour des notes";
		assert.equal((notice?.data as NoticeData | undefined)?.text, t("fr", "noticeAborted", { preview }));
	} finally {
		await conversation?.abort(context);
		await agent.close();
	}
});

test("the reader's messages carry the request IDs they were sent with, queued and once placed", async () => {
	const agent = await openAgent();
	const me = agent.as(OWNER);
	let conversation: Conversation | undefined;
	try {
		// The dev model reads the clock twice before it answers, so a second message waits in the inbox meanwhile.
		const id = await me.start({ text: "check the time twice", files: [] }, "request-first", "en");
		conversation = await me.get(id);
		assert.ok(conversation);
		await me.send(conversation, { text: "and then hi", files: [] }, "request-second", "en");
		const view = await viewState(conversation, context);
		try {
			const queued = await me.requestIds(id);
			const live = String(await Live({ view: view.value, language: "en", requests: queued }).toString());
			assert.match(live, /id="queued-\d+"[^>]*><div class="own-message[^"]*" data-request-id="request-second">/);
			const shown = String(await Entries({ view: view.value, language: "en", requests: queued }).toString());
			assert.match(shown, /<div class="own-message[^"]*" id="message-\d+" data-request-id="request-first">/);

			const deadline = Date.now() + 10_000;
			while ((await me.list("en")).find((chat) => chat.id === id)?.running) {
				assert.ok(Date.now() < deadline, "the run did not end within 10 s");
				await sleep(50);
			}
			const placed = await me.requestIds(id);
			const entries = String(await Entries({ view: view.value, language: "en", requests: placed }).toString());
			assert.deepEqual(
				[...entries.matchAll(/data-request-id="([^"]+)"/g)].map((match) => match[1]),
				["request-first", "request-second"],
			);
		} finally {
			view.dispose();
		}
	} finally {
		await conversation?.abort(context);
		await agent.close();
	}
});
