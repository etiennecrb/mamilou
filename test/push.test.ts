// Push notifications: the message is encrypted as RFC 8291 says, signed as RFC 8292 says, sent only to the push
// services, and says what the person needs to know in a line.
import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { test } from "node:test";
import {
	DEVICES_MAX,
	type Device,
	encrypt,
	firstLineOf,
	isPushEndpoint,
	newPushKey,
	PRESENCE_MS,
	payloadOf,
	presence,
	publicKeyOf,
	sendPush,
	subscriptionOf,
	vapidAuthorization,
	withDevice,
} from "../src/extensions/notifications/push.ts";

// RFC 8291, Appendix A.
const RFC = {
	plaintext: "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24",
	asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
	uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
	salt: "DGv6ra1nlYgDCS1FRnbzlw",
	auth: "BTBZMqHH6r4Tts7J_aSIgg",
	body:
		"DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_" +
		"yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

const DEVICE: Device = {
	endpoint: "https://web.push.apple.com/QGuQyavXutnMXyy3bdyY",
	p256dh: RFC.uaPublic,
	auth: RFC.auth,
	person: "me@localhost",
	language: "en",
	origin: "https://mamilou.example",
	at: 1,
};

test("a message is encrypted exactly as RFC 8291's worked example", () => {
	const body = encrypt(Buffer.from(RFC.plaintext, "base64url"), DEVICE, {
		salt: Buffer.from(RFC.salt, "base64url"),
		privateKey: Buffer.from(RFC.asPrivate, "base64url"),
	});
	assert.equal(body.toString("base64url"), RFC.body);
});

test("a message takes a fresh key and salt each time", () => {
	const plaintext = Buffer.from("hello");
	assert.notDeepEqual(encrypt(plaintext, DEVICE), encrypt(plaintext, DEVICE));
});

test("the VAPID token names the push service, expires within a day and verifies with the app's public key", () => {
	const key = newPushKey();
	const now = Date.UTC(2026, 10, 1);
	const header = vapidAuthorization(key, `${DEVICE.endpoint}?x=1`, "me@example.com", now);
	const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
	assert.ok(match);
	const [, head, claims, signature, publicKey] = match as unknown as string[];
	assert.equal(publicKey, publicKeyOf(key));
	assert.deepEqual(JSON.parse(Buffer.from(claims ?? "", "base64url").toString()), {
		aud: "https://web.push.apple.com",
		exp: now / 1000 + 12 * 60 * 60,
		sub: "mailto:me@example.com",
	});
	const verifier = createPublicKey({ key: { kty: "EC", crv: "P-256", x: key.x, y: key.y }, format: "jwk" });
	const signed = Buffer.from(`${head}.${claims}`);
	assert.ok(
		verify("sha256", signed, { key: verifier, dsaEncoding: "ieee-p1363" }, Buffer.from(signature ?? "", "base64url")),
	);
});

test("only the push services' https addresses take messages", () => {
	assert.ok(isPushEndpoint("https://web.push.apple.com/abc"));
	assert.ok(isPushEndpoint("https://fcm.googleapis.com/fcm/send/abc:def"));
	assert.ok(isPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc"));
	assert.ok(isPushEndpoint("https://wns2-par02p.notify.windows.com/w/?token=abc"));
	assert.ok(!isPushEndpoint("http://fcm.googleapis.com/fcm/send/abc"));
	assert.ok(!isPushEndpoint("https://fcm.googleapis.com:8443/fcm/send/abc"));
	assert.ok(!isPushEndpoint("https://fcm.googleapis.com.example.com/abc"));
	assert.ok(!isPushEndpoint("https://evilpush.apple.com.example.com/abc"));
	assert.ok(!isPushEndpoint("https://user@fcm.googleapis.com/abc"));
	assert.ok(!isPushEndpoint("https://localhost/abc"));
	assert.ok(!isPushEndpoint("not a url"));
});

test("a subscription needs a point on the curve and a 16-byte secret", () => {
	const fields = { endpoint: DEVICE.endpoint, p256dh: RFC.uaPublic, auth: RFC.auth };
	assert.deepEqual(subscriptionOf(fields), fields);
	assert.equal(subscriptionOf({ ...fields, endpoint: "https://example.com/push" }), undefined);
	assert.equal(subscriptionOf({ ...fields, auth: "AAAA" }), undefined);
	const offCurve = Buffer.from(RFC.uaPublic, "base64url");
	offCurve[64] = (offCurve[64] ?? 0) ^ 1;
	assert.equal(subscriptionOf({ ...fields, p256dh: offCurve.toString("base64url") }), undefined);
	assert.equal(subscriptionOf({ ...fields, p256dh: "not base64url!" }), undefined);
});

test("a device subscribed again changes nothing, and one another person subscribes from becomes theirs", () => {
	const devices = [DEVICE];
	assert.equal(withDevice(devices, { ...DEVICE, at: 5 }), undefined);
	const moved = withDevice(devices, { ...DEVICE, person: "you@localhost", at: 5 });
	assert.deepEqual(moved, [{ ...DEVICE, person: "you@localhost", at: 1 }]);
	assert.deepEqual(withDevice(devices, { ...DEVICE, language: "fr", at: 5 }), [{ ...DEVICE, language: "fr" }]);
});

test("a person's oldest device makes way past the limit, and nobody else's does", () => {
	const mine = Array.from({ length: DEVICES_MAX }, (_, index) => ({
		...DEVICE,
		endpoint: `${DEVICE.endpoint}${index}`,
		at: index,
	}));
	const yours = { ...DEVICE, endpoint: `${DEVICE.endpoint}-yours`, person: "you@localhost", at: -1 };
	const next = withDevice([yours, ...mine], { ...DEVICE, endpoint: `${DEVICE.endpoint}-new`, at: 99 }) ?? [];
	assert.equal(next.filter((device) => device.person === DEVICE.person).length, DEVICES_MAX);
	assert.ok(next.includes(yours));
	assert.ok(!next.some((device) => device.endpoint === `${DEVICE.endpoint}0`));
});

test("the message is declarative, opens the conversation on the page's origin and stays on a line or two", () => {
	const payload = JSON.parse(
		payloadOf(
			{ title: "Trip‮ to Lyon", body: `${"word ".repeat(100)}end`, path: "/c/12", tag: "c12", urgency: "normal" },
			{ language: "fr", origin: "https://mamilou.example" },
		),
	);
	assert.equal(payload.web_push, 8030);
	assert.equal(payload.notification.title, "Trip to Lyon");
	assert.equal(payload.notification.navigate, "https://mamilou.example/c/12");
	assert.equal(payload.notification.tag, "c12");
	assert.equal(payload.notification.lang, "fr");
	assert.ok(payload.notification.body.length <= 180);
	assert.ok(payload.notification.body.endsWith("…"));
});

test("a notification shows the answer's first line without its Markdown", () => {
	assert.equal(firstLineOf("## **Lyon**, in short\n\nMore."), "Lyon, in short");
	assert.equal(firstLineOf("```js\nconst x = 1;\n```\nThat sets [x](https://example.com)."), "That sets x.");
	assert.equal(firstLineOf("- [ ] buy *bread*\n- milk"), "buy bread");
	assert.equal(firstLineOf("> `snake_case` stays"), "snake_case stays");
	assert.equal(firstLineOf("| a | b |\n|---|---|\n\n---\nAfter the table"), "After the table");
	assert.equal(firstLineOf("\n\n"), undefined);
});

test("a page counts as reading its conversation until it is hidden or stops saying so", () => {
	const pages = presence();
	pages.see("me@localhost", "page-1", 12, true, 0);
	assert.ok(pages.reads("me@localhost", 12, 1000));
	assert.ok(!pages.reads("me@localhost", 13, 1000));
	assert.ok(!pages.reads("you@localhost", 12, 1000));
	assert.ok(!pages.reads("me@localhost", 12, PRESENCE_MS));
	pages.see("me@localhost", "page-1", 12, false, 1000);
	assert.ok(!pages.reads("me@localhost", 12, 2000));
	// Someone else's report about a page of the same name changes nothing of theirs.
	pages.see("me@localhost", "page-1", 12, true, 3000);
	pages.see("you@localhost", "page-1", 12, false, 3000);
	assert.ok(pages.reads("me@localhost", 12, 4000));
});

test("a push service's answer says whether the device is gone, and the request is signed and encrypted", async () => {
	const key = newPushKey();
	const message = { title: "Lyon", body: "Here it is", path: "/c/12", tag: "c12", urgency: "high" } as const;
	const requests: { url: string; init: RequestInit }[] = [];
	const answering =
		(status: number): typeof fetch =>
		async (url, init) => {
			requests.push({ url: String(url), init: init ?? {} });
			return new Response(null, { status });
		};
	assert.equal(await sendPush(key, "me@example.com", DEVICE, message, answering(201)), "sent");
	assert.equal(await sendPush(key, "me@example.com", DEVICE, message, answering(410)), "gone");
	assert.equal(await sendPush(key, "me@example.com", DEVICE, message, answering(404)), "gone");
	const failing: typeof fetch = async () => {
		throw new TypeError("fetch failed");
	};
	assert.equal(await sendPush(key, "me@example.com", DEVICE, message, failing), "failed");
	const [first] = requests;
	assert.equal(first?.url, DEVICE.endpoint);
	assert.equal(first?.init.redirect, "error");
	const headers = new Headers(first?.init.headers);
	assert.equal(headers.get("content-encoding"), "aes128gcm");
	assert.equal(headers.get("urgency"), "high");
	assert.equal(headers.get("topic"), null, "Apple refuses a conversation's tag as a topic");
	assert.match(headers.get("authorization") ?? "", /^vapid t=.+, k=/);
	const body = Buffer.from(first?.init.body as Uint8Array);
	// The salt, the record size, the key's length and the message's own public key, then the record.
	assert.equal(body.readUInt32BE(16), 4096);
	assert.equal(body[20], 65);
	assert.equal(body[21], 4);
});

test("a device at an address no push service has is never sent to", async () => {
	let fetched = false;
	const fetcher: typeof fetch = async () => {
		fetched = true;
		return new Response(null, { status: 201 });
	};
	const message = { title: "t", body: "b", path: "/c/1", tag: "c1", urgency: "normal" } as const;
	const elsewhere = { ...DEVICE, endpoint: "https://example.com/collect" };
	assert.equal(await sendPush(newPushKey(), "me@example.com", elsewhere, message, fetcher), "gone");
	assert.ok(!fetched);
});
