// Notifications: an answer, a question or a failure reaches the devices of the person who wrote, encrypted for each,
// and nothing goes while one of their pages shows the conversation. The push service is a stand-in that keeps what it
// is sent; the device's keys are RFC 8291's example, whose private key decrypts it (`push-service.ts`).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { CompactionEntry } from "@earendil-works/pi-durable";
import { decrypt, ENDPOINT, KEYS } from "./push-service.ts";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-notify-"));
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { NOTICE } = await import("../src/agent/steps.ts");

const OWNER = "me@localhost";
const OTHER = "you@localhost";
const DEVICE = { endpoint: `${ENDPOINT}test-device`, ...KEYS };

/** The push service: what it was sent, and the status it answers with. */
const pushed: { urgency: string | null; message: ReturnType<typeof decrypt> }[] = [];
let answer = 201;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
	if (String(input) !== DEVICE.endpoint) {
		return realFetch(input, init);
	}
	pushed.push({
		urgency: new Headers(init?.headers).get("urgency"),
		message: decrypt(Buffer.from(init?.body as Uint8Array)),
	});
	return new Response(null, { status: answer });
};
after(() => {
	globalThis.fetch = realFetch;
});

/** The next notification, within a few seconds. */
async function nextPush(count: number) {
	const deadline = Date.now() + 10_000;
	while (pushed.length < count && Date.now() < deadline) {
		await sleep(25);
	}
	assert.equal(pushed.length, count, "a notification within 10 s");
	return pushed[count - 1];
}

/** Waits until conversation `id` is neither running nor about to: its answer is in, and so is its notification. */
async function settled(agent: Awaited<ReturnType<typeof openAgent>>, id: number) {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const chat = (await agent.as(OWNER).list("en")).find((listed) => listed.id === id);
		if (chat !== undefined && !chat.running) {
			await sleep(300);
			return;
		}
		await sleep(25);
	}
	assert.fail("the dev model did not answer within 10 s");
}

test("an answer notifies its writer's devices, a question urgently, and nothing while a page shows it", async () => {
	const agent = await openAgent();
	try {
		const me = agent.as(OWNER);
		assert.match(me.push.key, /^B[A-Za-z0-9_-]{86}$/);
		assert.ok(await me.push.add(DEVICE, "fr", "https://mamilou.example"));
		assert.ok(!(await me.push.add({ ...DEVICE, endpoint: "https://example.com/push" }, "fr", "https://x.example")));

		const id = await me.start({ text: "hello there", files: [] }, "notify-first", "en");
		const first = await nextPush(1);
		assert.equal(first?.urgency, "normal");
		assert.equal(first?.message.web_push, 8030);
		assert.deepEqual(
			{ ...first?.message.notification, title: undefined },
			{
				title: undefined,
				body: "You said: hello there",
				navigate: `https://mamilou.example/c/${id}`,
				tag: `c${id}`,
				lang: "fr",
				dir: "ltr",
			},
		);
		assert.ok(first?.message.notification.title.length > 0);

		// A question waits on the person: it says the question, and urgently.
		const conversation = await me.get(id);
		assert.ok(conversation);
		await settled(agent, id);
		await me.send(conversation, { text: "ask me", files: [] }, "notify-ask", "en");
		const asked = await nextPush(2);
		assert.equal(asked?.urgency, "high");
		assert.equal(asked?.message.notification.body, "Which room should we start with?");

		// The same message again, from a flaky network: it was answered, and its writer told.
		await settled(agent, id);
		await me.send(conversation, { text: "ask me", files: [] }, "notify-ask", "en");
		await settled(agent, id);
		assert.equal(pushed.length, 2, "told once");
		assert.equal((await me.list("en")).find((chat) => chat.id === id)?.waiting, true, "the question still waits");

		// Nothing while a page shows it; once hidden, notifications come again.
		me.reading(id, "page-12345678", true);
		await me.send(conversation, { text: "and now?", files: [] }, "notify-reading", "en");
		await settled(agent, id);
		assert.equal(pushed.length, 2);
		me.reading(id, "page-12345678", false);

		// A device its push service no longer knows is dropped.
		answer = 410;
		await me.send(conversation, { text: "still there?", files: [] }, "notify-gone", "en");
		await nextPush(3);
		await settled(agent, id);
		// A notification for the turn a page showed, however late, would be a fourth by now.
		assert.equal(pushed.length, 3, "the turn a page showed never notified");
		assert.equal(await me.push.test(DEVICE.endpoint), undefined);
	} finally {
		await agent.close();
	}
});

test("a device is its person's: another one subscribing from it takes it over, and only its owner turns it off", async () => {
	answer = 201;
	const agent = await openAgent();
	try {
		const me = agent.as(OWNER);
		const you = agent.as("you@localhost");
		assert.ok(await me.push.add(DEVICE, "en", "https://mamilou.example"));
		const before = pushed.length;
		assert.equal(await me.push.test(DEVICE.endpoint), "sent");
		assert.equal(pushed.length, before + 1);
		assert.equal(pushed.at(-1)?.message.notification.title, "Notifications are on");
		assert.equal(pushed.at(-1)?.message.notification.body, "You'll see Mamilou's answers here when you're elsewhere.");
		assert.equal(pushed.at(-1)?.message.notification.navigate, "https://mamilou.example/");

		await you.push.remove(DEVICE.endpoint);
		assert.equal(await me.push.test(DEVICE.endpoint), "sent", "someone else cannot turn it off");
		assert.ok(await you.push.add(DEVICE, "fr", "https://mamilou.example"));
		assert.equal(await me.push.test(DEVICE.endpoint), undefined);
		assert.equal(await you.push.test(DEVICE.endpoint), "sent");
		assert.equal(pushed.at(-1)?.message.notification.title, "Notifications activées");
		await you.push.remove(DEVICE.endpoint);
		assert.equal(await you.push.test(DEVICE.endpoint), undefined);
	} finally {
		await agent.close();
	}
});

test("an answer a restart cut off still notifies its writer once it ends, and only once", async (t) => {
	answer = 201;
	let agent = await openAgent();
	const me = () => agent.as(OWNER);
	assert.ok(await me().push.add(DEVICE, "fr", "https://mamilou.example"));
	const before = pushed.length;
	const id = await me().start({ text: "tell me about restarts", files: [] }, "notify-restart", "en");
	// The dev model writes for over a second: closing now leaves the turn for the next start to carry on.
	const logged = t.mock.method(console, "error", () => undefined);
	await agent.close();
	assert.equal(pushed.length, before, "the first process ended before the answer");
	assert.deepEqual(
		logged.mock.calls.map((call) => call.arguments),
		[],
		"nothing failed",
	);
	logged.mock.restore();

	agent = await openAgent();
	try {
		const notified = await nextPush(before + 1);
		assert.equal(notified?.message.notification.navigate, `https://mamilou.example/c/${id}`);
		assert.equal(notified?.message.notification.lang, "fr", "in the language of the writer's device");
		await settled(agent, id);
		assert.equal(pushed.length, before + 1);
	} finally {
		await agent.close();
	}
});

test("one end to two messages of the same person, the second moved up into the run, notifies them once", async () => {
	answer = 201;
	const agent = await openAgent();
	try {
		const me = agent.as(OWNER);
		assert.ok(await me.push.add(DEVICE, "en", "https://mamilou.example"));
		for (const [moved, body] of [
			["and say hi", /hi/i],
			["now fail please", /^Something went wrong/],
		] as const) {
			const before = pushed.length;
			// The dev model reads the clock twice before it answers: two rounds to move the second message into.
			const id = await me.start({ text: "check the time twice", files: [] }, `notify-run-${moved}`, "en");
			const conversation = await me.get(id);
			assert.ok(conversation);
			const request = `notify-moved-${moved}`;
			await me.send(conversation, { text: moved, files: [] }, request, "en");
			const second = await conversation.commit((tx) => tx.submissionByRequest(id, request), context);
			assert.ok(second);
			assert.equal(await me.steer(conversation, second.id, "en"), "steered");
			await settled(agent, id);
			assert.equal(pushed.length, before + 1, moved);
			assert.match(pushed.at(-1)?.message.notification.body ?? "", body);
		}
	} finally {
		await agent.close();
	}
});

test("an answer cut off by a restart, once a compaction hid its message, still notifies who wrote it", async () => {
	answer = 201;
	let agent = await openAgent();
	assert.ok(await agent.as(OTHER).push.add(DEVICE, "en", "https://mamilou.example"));
	const id = await agent.as(OWNER).start({ text: "hello", files: [] }, "notify-compacted-start", "en");
	await settled(agent, id);
	await agent.as(OWNER).share(id, true);
	const before = pushed.length;
	const conversation = await agent.as(OTHER).get(id);
	assert.ok(conversation);
	await agent.as(OTHER).send(conversation, { text: "tell me about summaries", files: [] }, "notify-compacted", "en");
	// While it is being written, a compaction keeps only what follows the message in view.
	const summary = [{ role: "user" as const, content: "They asked about summaries", timestamp: Date.now() }];
	await conversation.commit(async (tx) => {
		const after = await tx.appendEntry(id, { kind: NOTICE, data: { text: "Long conversation" } });
		await tx.appendEntry(CompactionEntry, id, { model: summary, head: after.id, data: { reason: "threshold" } });
	}, context);
	await agent.close();
	assert.equal(pushed.length, before, "the first process ended before the answer");

	agent = await openAgent();
	try {
		const notified = await nextPush(before + 1);
		assert.equal(notified?.message.notification.navigate, `https://mamilou.example/c/${id}`);
	} finally {
		await agent.close();
	}
});
