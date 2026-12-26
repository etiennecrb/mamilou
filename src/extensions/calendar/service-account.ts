// Google's file for a service account, read. It imports nothing that runs, since the configuration reads it too.

import type { ServiceAccountKey } from "./google-calendar.ts";

/** A service account's JSON key, as a deployment gives it and as the owner types it; `undefined` when `key` is none. */
export function serviceAccountKeyOf(key: string): ServiceAccountKey | undefined {
	let parsed: { client_email?: unknown; private_key?: unknown } | undefined;
	try {
		parsed = JSON.parse(key);
	} catch {
		parsed = undefined;
	}
	const clientEmail = parsed?.client_email;
	const privateKey = parsed?.private_key;
	if (typeof clientEmail !== "string" || typeof privateKey !== "string" || !privateKey.includes("PRIVATE KEY")) {
		return undefined;
	}
	return { clientEmail, privateKey };
}
