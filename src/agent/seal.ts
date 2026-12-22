// Sealing: the keys the owner types for a connector are stored sealed with CONNECTOR_KEY, a secret of the deployment,
// so a copy of the database alone cannot use them. AES-256-GCM, with what the value is for as its associated data, so
// a sealed value moved to another connector or another field does not open there.

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** A sealed value as stored: its nonce, its authentication tag and its ciphertext, base64-encoded. */
export type Sealed = { iv: string; tag: string; data: string };

/** Seals and opens values with one key; `open` answers `undefined` for a value it did not seal for that purpose. */
export type Sealer = {
	seal(value: string, purpose: string): Sealed;
	open(sealed: Sealed, purpose: string): string | undefined;
};

/** Whether `a` and `b` are one sealed value: one seal, since each has its own random nonce. */
export function sameSealed(a: Sealed, b: Sealed): boolean {
	return a.iv === b.iv && a.tag === b.tag && a.data === b.data;
}

/** Length of CONNECTOR_KEY, in bytes. */
export const SEAL_KEY_BYTES = 32;
/** Length of an authentication tag, in bytes: a shorter one, easier to guess, opens nothing. */
const TAG_BYTES = 16;

/** A sealer with `key`, SEAL_KEY_BYTES long. */
export function sealer(key: Uint8Array): Sealer {
	if (key.length !== SEAL_KEY_BYTES) {
		throw new Error(`a sealing key is ${SEAL_KEY_BYTES} bytes long`);
	}
	return {
		seal(value, purpose) {
			const iv = randomBytes(12);
			const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
			cipher.setAAD(Buffer.from(purpose, "utf8"));
			const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
			return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
		},
		open(sealed, purpose) {
			try {
				const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64"), {
					authTagLength: TAG_BYTES,
				});
				decipher.setAAD(Buffer.from(purpose, "utf8"));
				decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
				return Buffer.concat([decipher.update(Buffer.from(sealed.data, "base64")), decipher.final()]).toString("utf8");
			} catch {
				// Another key, another purpose, or a value changed: it opens nothing.
				return undefined;
			}
		},
	};
}
