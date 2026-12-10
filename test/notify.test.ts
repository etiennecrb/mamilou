// Notifications: an answer, a question or a failure reaches the devices of the person who wrote, encrypted for each,
// and nothing goes while one of their pages shows the conversation. The push service is a stand-in that keeps what it
// is sent; the device's keys are RFC 8291's example, whose private key decrypts it here.
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, hkdfSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-notify-"));
process.env.MODEL = "faux/faux-1";
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { openAgent } = await import("../src/agent/agent.ts");

const OWNER = "me@localhost";
const DEVICE = {
	endpoint: "https://fcm.googleapis.com/fcm/send/test-device",
	p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
	auth: "BTBZMqHH6r4Tts7J_aSIgg",
};
const DEVICE_PRIVATE = "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94";

/** What the device would show of a push request's body: the message, decrypted with its private key. */
function decrypt(body: Buffer) {
	const salt = body.subarray(0, 16);
	const serverPublic = body.subarray(21, 21 + (body[20] ?? 0));
	const record = body.subarray(21 + serverPublic.length);
	const ecdh = createECDH("prime256v1");
	ecdh.setPrivateKey(Buffer.from(DEVICE_PRIVATE, "base64url"));
	const devicePublic = Buffer.from(DEVICE.p256dh, "base64url");
	const info = Buffer.concat([Buffer.from("WebPush: info\0"), devicePublic, serverPublic]);
	const auth = Buffer.from(DEVICE.auth, "base64url");
	const ikm = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(serverPublic), auth, info, 32));
	const cek = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16));
	const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12));
	const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
	decipher.setAuthTag(record.subarray(-16));
	const plain = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
	assert.equal(plain.at(-1), 2, "one record, the last");
	return JSON.parse(plain.subarray(0, -1).toString());
}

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

		// Nothing while a page shows it; once hidden, notifications come again.
		await settled(agent, id);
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

test("an answer a restart cut off still notifies its writer once it ends, and only once", async () => {
	answer = 201;
	let agent = await openAgent();
	const me = () => agent.as(OWNER);
	assert.ok(await me().push.add(DEVICE, "fr", "https://mamilou.example"));
	const before = pushed.length;
	const id = await me().start({ text: "tell me about restarts", files: [] }, "notify-restart", "en");
	// The dev model writes for over a second: closing now leaves the turn for the next start to carry on.
	await agent.close();
	assert.equal(pushed.length, before, "the first process ended before the answer");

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
