// A push service for the tests that check what a notification says (`caps.test.ts`): it stands in for the network at
// `ENDPOINT`, decrypts each message with the device's private key (RFC 8291's example keys) and logs it. The tests with
// a stand-in of their own (`notify.test.ts`, `schedules.test.ts`) decrypt with `decrypt`.
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, hkdfSync } from "node:crypto";

/** A device's subscription keys, RFC 8291's example, and the private key that decrypts what it is sent. */
export const KEYS = {
	p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
	auth: "BTBZMqHH6r4Tts7J_aSIgg",
};
const PRIVATE = "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94";

/** Where the devices' push service is: a device's endpoint is this and its name. */
export const ENDPOINT = "https://fcm.googleapis.com/fcm/send/";

/** A message as the device shows it, and which device it went to. */
export type Pushed = { device: string; title: string; body: string; tag: string; navigate: string };

/**
 * What the device would read of a push request's body: the message, its `web_push` version and its `notification`,
 * decrypted with its private key, in one record.
 */
export function decrypt(body: Buffer) {
	const salt = body.subarray(0, 16);
	const serverPublic = body.subarray(21, 21 + (body[20] ?? 0));
	const record = body.subarray(21 + serverPublic.length);
	const ecdh = createECDH("prime256v1");
	ecdh.setPrivateKey(Buffer.from(PRIVATE, "base64url"));
	const info = Buffer.concat([Buffer.from("WebPush: info\0"), Buffer.from(KEYS.p256dh, "base64url"), serverPublic]);
	const ikm = Buffer.from(
		hkdfSync("sha256", ecdh.computeSecret(serverPublic), Buffer.from(KEYS.auth, "base64url"), info, 32),
	);
	const cek = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16));
	const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12));
	const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
	decipher.setAuthTag(record.subarray(-16));
	const plain = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
	assert.equal(plain.at(-1), 2, "one record, the last");
	return JSON.parse(plain.subarray(0, -1).toString());
}

/**
 * Stands in for the push service until `restore`: every message sent to a device under `ENDPOINT` lands in `pushed`,
 * and is answered with `status`, 201 until a test sets another.
 */
export function pushService(): { pushed: Pushed[]; status: number; restore(): void } {
	const pushed: Pushed[] = [];
	const realFetch = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		if (!String(input).startsWith(ENDPOINT)) {
			return realFetch(input, init);
		}
		const { notification } = decrypt(Buffer.from(init?.body as Uint8Array));
		pushed.push({ device: String(input).slice(ENDPOINT.length), ...(notification as Omit<Pushed, "device">) });
		return new Response(null, { status: service.status });
	};
	const service = {
		pushed,
		status: 201,
		restore: () => {
			globalThis.fetch = realFetch;
		},
	};
	return service;
}
