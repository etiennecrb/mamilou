// Push notifications: how the assistant tells a person, on their phone, that she answered or waits for them while they
// look elsewhere. Standard Web Push, so one path reaches an iPhone's Home Screen app through Apple's push service and
// an Android phone through Google's, with no account at either. Each device subscribes in its browser (Settings,
// app/notifications.js), which hands the app an address at its push service and the keys to encrypt for it. The app
// signs each request with its own key (VAPID, RFC 8292) and encrypts the message for the device (RFC 8291): the push
// service carries it without reading it, and sees only when it goes and how big it is.
//
// The message is in the declarative format Safari reads by itself (iOS 18.4 and later): a title, a body and the page a
// tap opens, which iOS shows without running the service worker and never counts as a silent push, the kind it revokes
// a subscription for. Chrome hands the same message to public/sw.js, which shows the same notification.
//
// The app's key pair is made at the first start and kept in the database with the subscriptions it signs for: losing
// one loses the other, and a new instance, a local one too, needs no setup. Messages go only to the push services
// listed here, whatever address a browser hands over.

import {
	createCipheriv,
	createECDH,
	createPrivateKey,
	createPublicKey,
	generateKeyPairSync,
	hkdfSync,
	randomBytes,
	sign,
} from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import { defineDoc, defineExtension, type Extension, type Harness, type Tx } from "@earendil-works/pi-durable";
import { assistantName, t } from "../../i18n.ts";
import type { Language } from "../../shared/language.ts";
import { cut, visibleLine } from "../../shared/text.ts";

/** The app's P-256 key pair, as a JWK's coordinates and private scalar, base64url. */
type PushKey = { x: string; y: string; d: string };

/**
 * One device that takes notifications: its push service's address for it (`endpoint`) and the keys to encrypt for it,
 * whose it is, the language and origin of the page that subscribed it, and when it did.
 */
export type Device = {
	endpoint: string;
	p256dh: string;
	auth: string;
	person: string;
	language: Language;
	origin: string;
	at: number;
};

type PushData = { key?: PushKey; devices: Device[] };

/** The key pair and every device: a few, changed when someone turns notifications on or off. Stored whole each time. */
export const Push = defineDoc<PushData>({
	kind: "notifications.devices",
	version: 1,
	scope: "session",
	initial: () => ({ devices: [] }),
	checkpointWhen: () => true,
});

/** Nothing for a conversation: it only gives its name to what notifications store. */
export function notificationsExtension(): Extension {
	return defineExtension({ name: "notifications" });
}

/**
 * The push services a message may go to, by host; a leading dot takes every host under that domain. Apple's for Safari,
 * Google's for Chrome and the browsers built on it, Mozilla's for Firefox, Microsoft's for Edge on Windows.
 */
const PUSH_HOSTS = [
	".push.apple.com",
	"fcm.googleapis.com",
	"updates.push.services.mozilla.com",
	".notify.windows.com",
];
/** Longest endpoint kept: Microsoft's are the longest, a few hundred characters. */
const ENDPOINT_MAX = 2048;
/** Most devices one person keeps: a new one past it replaces their oldest. */
export const DEVICES_MAX = 10;

/** How long a push service keeps a message for a device that is off: a day. */
const TTL_SECONDS = 24 * 60 * 60;
/** How long a VAPID signature holds; RFC 8292 allows a day at most. */
const VAPID_SECONDS = 12 * 60 * 60;
const SEND_TIMEOUT_MS = 10_000;
/** RFC 8188's record size: the whole message is one record, far below it. */
const RECORD_SIZE = 4096;

/** Longest title and body sent: a notification shows a line or two, and the message must stay under 4 KB. */
const TITLE_MAX = 80;
const BODY_MAX = 180;

/** Whether `endpoint` is an https address at one of the push services. */
export function isPushEndpoint(endpoint: string): boolean {
	if (endpoint.length > ENDPOINT_MAX || !URL.canParse(endpoint)) {
		return false;
	}
	const url = new URL(endpoint);
	if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") {
		return false;
	}
	return PUSH_HOSTS.some((host) => (host.startsWith(".") ? url.hostname.endsWith(host) : url.hostname === host));
}

/** A P-256 public key as browsers give it: 65 bytes, uncompressed, on the curve. */
function isPublicKey(bytes: Buffer): boolean {
	if (bytes.length !== 65 || bytes[0] !== 4) {
		return false;
	}
	try {
		createPublicKey({
			key: {
				kty: "EC",
				crv: "P-256",
				x: bytes.subarray(1, 33).toString("base64url"),
				y: bytes.subarray(33).toString("base64url"),
			},
			format: "jwk",
		});
		return true;
	} catch {
		return false;
	}
}

/**
 * What a page's subscription hands over (`PushSubscription.toJSON()`), checked: an endpoint at a push service, the
 * device's public key and its 16-byte secret. `undefined` when any of it is not that.
 */
export function subscriptionOf(fields: {
	endpoint: string;
	p256dh: string;
	auth: string;
}): Pick<Device, "endpoint" | "p256dh" | "auth"> | undefined {
	const base64url = /^[A-Za-z0-9_-]+$/;
	if (!isPushEndpoint(fields.endpoint) || !base64url.test(fields.p256dh) || !base64url.test(fields.auth)) {
		return undefined;
	}
	if (!isPublicKey(Buffer.from(fields.p256dh, "base64url")) || Buffer.from(fields.auth, "base64url").length !== 16) {
		return undefined;
	}
	return { endpoint: fields.endpoint, p256dh: fields.p256dh, auth: fields.auth };
}

/**
 * The devices with `device` added, or put in place of the one with its endpoint: a device someone else turned
 * notifications on from (a tablet the family shares) becomes theirs. A person's oldest device goes past DEVICES_MAX.
 * `undefined` when nothing would change.
 */
export function withDevice(devices: readonly Device[], device: Device): Device[] | undefined {
	const same = devices.find((listed) => listed.endpoint === device.endpoint);
	if (
		same !== undefined &&
		same.person === device.person &&
		same.p256dh === device.p256dh &&
		same.auth === device.auth &&
		same.language === device.language &&
		same.origin === device.origin
	) {
		return undefined;
	}
	const others = devices.filter((listed) => listed.endpoint !== device.endpoint);
	const theirs = others.filter((listed) => listed.person === device.person).sort((a, b) => a.at - b.at);
	const dropped = new Set(
		theirs.slice(0, Math.max(0, theirs.length - DEVICES_MAX + 1)).map((listed) => listed.endpoint),
	);
	return [...others.filter((listed) => !dropped.has(listed.endpoint)), { ...device, at: same?.at ?? device.at }];
}

/**
 * Inside the commit that removes `person` from the family (`leaving.ts`): their devices take no notification any more.
 * By whose they are, never by endpoint: a device someone else turned notifications on from since is theirs
 * (`withDevice`), and stays. The devices are stored whole, so no older revision keeps an endpoint. Run again, it changes
 * nothing.
 */
export async function forgetDevices(tx: Tx, person: string): Promise<void> {
	const doc = await tx.doc(Push);
	if (doc.devices.some((device) => device.person === person)) {
		doc.devices = doc.devices.filter((device) => device.person !== person).map((device) => ({ ...device }));
	}
}

/** A new key pair for the app. */
export function newPushKey(): PushKey {
	const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
	if (jwk.x === undefined || jwk.y === undefined || jwk.d === undefined) {
		throw new Error("a P-256 key without its coordinates");
	}
	return { x: jwk.x, y: jwk.y, d: jwk.d };
}

/** The app's public key as a page subscribes with it (`applicationServerKey`): the uncompressed point, base64url. */
export function publicKeyOf(key: PushKey): string {
	return Buffer.concat([Buffer.of(4), Buffer.from(key.x, "base64url"), Buffer.from(key.y, "base64url")]).toString(
		"base64url",
	);
}

/**
 * The `Authorization` header for a message to `endpoint` (RFC 8292): a token signed with the app's key, for that push
 * service, naming whom it can reach about the app (`contact`, an address).
 */
export function vapidAuthorization(key: PushKey, endpoint: string, contact: string, now = Date.now()): string {
	const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
	const header = encode({ typ: "JWT", alg: "ES256" });
	const claims = encode({
		aud: new URL(endpoint).origin,
		exp: Math.floor(now / 1000) + VAPID_SECONDS,
		sub: `mailto:${contact}`,
	});
	const privateKey = createPrivateKey({ key: { kty: "EC", crv: "P-256", ...key }, format: "jwk" });
	const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key: privateKey, dsaEncoding: "ieee-p1363" });
	return `vapid t=${header}.${claims}.${signature.toString("base64url")}, k=${publicKeyOf(key)}`;
}

function hkdf(ikm: Buffer, salt: Buffer, info: string | Buffer, length: number): Buffer {
	return Buffer.from(hkdfSync("sha256", ikm, salt, info, length));
}

/**
 * `plaintext` encrypted for a device (RFC 8291's aes128gcm), as the body of the push request: the header, with a key
 * made for this message alone, then one record. `salt` and `privateKey` are for the RFC's worked example; a message
 * takes fresh ones.
 */
export function encrypt(
	plaintext: Buffer,
	device: Pick<Device, "p256dh" | "auth">,
	fixed: { salt?: Buffer; privateKey?: Buffer } = {},
): Buffer {
	const ecdh = createECDH("prime256v1");
	if (fixed.privateKey === undefined) {
		ecdh.generateKeys();
	} else {
		ecdh.setPrivateKey(fixed.privateKey);
	}
	const serverPublic = ecdh.getPublicKey();
	const devicePublic = Buffer.from(device.p256dh, "base64url");
	const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), devicePublic, serverPublic]);
	const ikm = hkdf(ecdh.computeSecret(devicePublic), Buffer.from(device.auth, "base64url"), keyInfo, 32);
	const salt = fixed.salt ?? randomBytes(16);
	const cek = hkdf(ikm, salt, "Content-Encoding: aes128gcm\0", 16);
	const nonce = hkdf(ikm, salt, "Content-Encoding: nonce\0", 12);
	const cipher = createCipheriv("aes-128-gcm", cek, nonce);
	// The last (and only) record ends with the delimiter 2, and no padding.
	const record = Buffer.concat([
		cipher.update(Buffer.concat([plaintext, Buffer.of(2)])),
		cipher.final(),
		cipher.getAuthTag(),
	]);
	const header = Buffer.alloc(21);
	salt.copy(header);
	header.writeUInt32BE(RECORD_SIZE, 16);
	header[20] = serverPublic.length;
	return Buffer.concat([header, serverPublic, record]);
}

/**
 * A notification, in the device's language: its title and body, the app's page a tap opens, and its tag, the
 * conversation's: on the device, a newer one takes the place of the one before. `high` urgency is for what waits on
 * the person.
 */
type PushMessage = { title: string; body: string; path: string; tag: string; urgency: "normal" | "high" };

/** The declarative message (`web_push: 8030`) for `device`, which Safari shows by itself and sw.js shows for Chrome. */
export function payloadOf(message: PushMessage, device: Pick<Device, "language" | "origin">): string {
	return JSON.stringify({
		web_push: 8030,
		notification: {
			title: cut(visibleLine(message.title), TITLE_MAX) || assistantName(),
			body: cut(visibleLine(message.body), BODY_MAX, true),
			navigate: `${device.origin}${message.path}`,
			tag: message.tag,
			lang: device.language,
			dir: "ltr",
		},
	});
}

/**
 * What became of a message: taken by the push service, refused because the device is gone (unsubscribed, or the app
 * removed from it), or failed otherwise, which the log says.
 */
type Sent = "sent" | "gone" | "failed";

/**
 * Send `message` to `device`, signed with `key`. Only the push service's host goes to the log: an endpoint is a secret.
 */
export async function sendPush(
	key: PushKey,
	contact: string,
	device: Device,
	message: PushMessage,
	fetcher: typeof fetch = fetch,
): Promise<Sent> {
	if (!isPushEndpoint(device.endpoint)) {
		return "gone";
	}
	const host = new URL(device.endpoint).host;
	try {
		const response = await fetcher(device.endpoint, {
			method: "POST",
			redirect: "error",
			signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
			headers: {
				Authorization: vapidAuthorization(key, device.endpoint, contact),
				"Content-Encoding": "aes128gcm",
				"Content-Type": "application/octet-stream",
				TTL: String(TTL_SECONDS),
				// No `Topic`, which would have the push service keep only the latest message for a device that is off: Apple
				// refuses a conversation's tag there (BadWebPushTopic), though it is within RFC 8030's alphabet and length.
				Urgency: message.urgency,
			},
			body: new Uint8Array(encrypt(Buffer.from(payloadOf(message, device)), device)),
		});
		if (response.ok) {
			return "sent";
		}
		if (response.status === 404 || response.status === 410) {
			return "gone";
		}
		const reason = visibleLine(await response.text().catch(() => "")).slice(0, 200);
		console.error(`push to ${host} failed: ${response.status} ${reason}`);
		return "failed";
	} catch (error) {
		console.error(`push to ${host} failed`, error);
		return "failed";
	}
}

/**
 * The first line of an answer, as a notification shows it: its first paragraph's text without the Markdown that marks
 * it up, past a code block; `undefined` when there is none.
 */
export function firstLineOf(markdown: string): string | undefined {
	let fenced = false;
	for (const raw of markdown.split("\n")) {
		const line = raw.trim();
		if (/^(`{3,}|~{3,})/.test(line)) {
			fenced = !fenced;
			continue;
		}
		if (fenced || /^(\|.*|[-*_=\s]{3,}|<!--.*)$/.test(line)) {
			continue;
		}
		const text = visibleLine(
			line
				.replace(/^(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)+/, "")
				.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
				.replace(/(\*\*|__|~~|`)/g, "")
				.replace(/(^|\W)[*_](\S[^*_]*?)[*_](?=\W|$)/g, "$1$2"),
		);
		if (text !== "") {
			return cut(text, BODY_MAX, true);
		}
	}
	return undefined;
}

/** How long a page counts as showing its conversation after it last said so: it says so again every minute. */
export const PRESENCE_MS = 2 * 60 * 1000;
/** Most pages remembered at once. */
const PAGES_MAX = 1000;

/**
 * Which conversation each person's pages show right now, in memory: a notification about a conversation someone is
 * reading would only interrupt them. A page says when it is shown and hidden, and every minute while it is shown; one
 * that stops saying so (a phone that put the app to sleep before it could) stops counting after PRESENCE_MS.
 */
export function presence() {
	const pages = new Map<string, { person: string; conversation: number; until: number }>();
	return {
		/** Page `page` of `person` shows conversation `conversation`, or no longer does. */
		see(person: string, page: string, conversation: number, shown: boolean, now = Date.now()): void {
			const key = `${person} ${page}`;
			for (const [listed, entry] of pages) {
				if (entry.until <= now) {
					pages.delete(listed);
				}
			}
			if (!shown) {
				pages.delete(key);
				return;
			}
			if (!pages.has(key) && pages.size >= PAGES_MAX) {
				return;
			}
			pages.set(key, { person, conversation, until: now + PRESENCE_MS });
		},
		/** Whether one of `person`'s pages shows `conversation` now. */
		reads(person: string, conversation: number, now = Date.now()): boolean {
			for (const entry of pages.values()) {
				if (entry.person === person && entry.conversation === conversation && entry.until > now) {
					return true;
				}
			}
			return false;
		},
	};
}

/**
 * The app's notifications: the key they are signed with, made at the first start and kept with the devices it signs
 * for, the pages that show a conversation now (`readers`), about which nobody is told, and the sends. `contact` is the
 * address a push service reaches whoever runs the app at (`vapidAuthorization`).
 */
export async function notifier(harness: Harness, options: { contact: string; now: () => number }, context: Context) {
	const key =
		(await harness.snapshot(Push, context))?.key ??
		(await harness.commit(async (tx) => {
			const doc = await tx.doc(Push);
			doc.key ??= newPushKey();
			return { ...doc.key };
		}, context));
	const publicKey = publicKeyOf(key);
	/** The conversations people's pages show now, about which they get no notification. */
	const readers = presence();
	const devicesNow = async () => (await harness.snapshot(Push, context))?.devices ?? [];

	/** Send each device its message, and drop those their push service no longer knows. What became of each. */
	async function deliver(devices: readonly Device[], message: (language: Language) => PushMessage): Promise<Sent[]> {
		const sent = await Promise.all(
			devices.map((device) => sendPush(key, options.contact, device, message(device.language))),
		);
		const gone = new Set(devices.filter((_, index) => sent[index] === "gone").map((device) => device.endpoint));
		if (gone.size > 0) {
			await harness.commit(async (tx) => {
				const doc = await tx.doc(Push);
				doc.devices = doc.devices.filter((device) => !gone.has(device.endpoint)).map((device) => ({ ...device }));
			}, context);
		}
		return sent;
	}

	return {
		readers,
		deliver,
		/**
		 * Tell `person` about conversation `id` on each device they turned notifications on, in the device's language,
		 * unless one of their pages shows it now.
		 */
		async notify(
			person: string,
			id: number,
			message: (language: Language) => Pick<PushMessage, "title" | "body" | "urgency">,
		): Promise<void> {
			if (readers.reads(person, id)) {
				return;
			}
			const devices = (await devicesNow()).filter((device) => device.person === person);
			await deliver(devices, (language) => ({ ...message(language), path: `/c/${id}`, tag: `c${id}` }));
		},
		/** What `person` does with their own devices, from Settings. */
		of(person: string) {
			return {
				/** The app's public key, which a device subscribes with. */
				key: publicKey,
				/**
				 * Turn notifications on for a device, by what its subscription hands over, in `language`, opening the app's
				 * pages on `origin`. Subscribed again, it changes only what differs, its person included. False when the
				 * subscription is not one a push service gave.
				 */
				async add(
					fields: { endpoint: string; p256dh: string; auth: string },
					language: Language,
					origin: string,
				): Promise<boolean> {
					const subscription = subscriptionOf(fields);
					if (subscription === undefined) {
						return false;
					}
					const device: Device = { ...subscription, person, language, origin, at: options.now() };
					if (withDevice(await devicesNow(), device) === undefined) {
						return true;
					}
					await harness.commit(async (tx) => {
						const doc = await tx.doc(Push);
						const devices = withDevice(
							doc.devices.map((listed) => ({ ...listed })),
							device,
						);
						if (devices !== undefined) {
							doc.devices = devices;
						}
					}, context);
					return true;
				},
				/** Turn notifications off for their device at `endpoint`. */
				async remove(endpoint: string): Promise<void> {
					const mine = (device: Device) => device.endpoint === endpoint && device.person === person;
					if (!(await devicesNow()).some(mine)) {
						return;
					}
					await harness.commit(async (tx) => {
						const doc = await tx.doc(Push);
						doc.devices = doc.devices.filter((device) => !mine(device)).map((device) => ({ ...device }));
					}, context);
				},
				/** Send their device at `endpoint` a notification that says they work; `undefined` when it is not theirs. */
				async test(endpoint: string): Promise<Sent | undefined> {
					const device = (await devicesNow()).find(
						(listed) => listed.endpoint === endpoint && listed.person === person,
					);
					if (device === undefined) {
						return undefined;
					}
					const [sent] = await deliver([device], (language) => ({
						title: t(language, "pushTestTitle"),
						body: t(language, "pushTestBody"),
						path: "/",
						tag: "test",
						urgency: "normal",
					}));
					return sent;
				},
			};
		},
	};
}
