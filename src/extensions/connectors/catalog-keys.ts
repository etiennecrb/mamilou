// The keys typed for the connectors: what a header can carry, and what each is sealed for (`seal.ts`), so that one
// moved to another connector, or another person, opens nowhere.

import type { Sealer } from "../../shared/seal.ts";
import {
	CatalogError,
	type CatalogKey,
	CLIENT_MAX,
	KEY_HEADER_MAX,
	KEY_MAX,
	KEY_PREFIX_MAX,
	type PersonalKey,
	type SignInClient,
} from "./catalog-model.ts";

/**
 * The purpose a sign-in is sealed for: a person's for one connector, or the connector's client (`person` absent), so
 * neither opens anywhere else.
 */
export function signInPurpose(connector: string, person?: string): string {
	return person === undefined ? `sign-in-client:${connector}` : `sign-in:${connector}:${person}`;
}

/** The purpose a key is sealed for: which connector, so a sealed key moved to another does not open there. */
export function keyPurpose(id: string): string {
	return `connector-key:${id}`;
}

/**
 * The purpose a person's own key is sealed for: whose, for which connector, so it opens for no one else, nowhere else,
 * and never as a sign-in.
 */
export function personalKeyPurpose(connector: string, person: string): string {
	return `person-key:${connector}:${person}`;
}

/** What the header of each person's key carries: the word the owner named, a space, then the key. */
export function personalKeyValue(personalKey: PersonalKey, key: string): string {
	return personalKey.prefix === undefined ? key : `${personalKey.prefix} ${key}`;
}

/** A header name a key may go in. */
const HEADER = new RegExp(`^[A-Za-z0-9-]{1,${KEY_HEADER_MAX}}$`);
/** What a header can carry: Latin-1, with no control character but the tab. */
export const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]+$/;
/** A word that may come before each person's key in its header. */
const PREFIX = new RegExp(`^[A-Za-z0-9._-]{1,${KEY_PREFIX_MAX}}$`);

/** The header and the word before the key the owner named for each person's key, checked; a CatalogError otherwise. */
export function personalKeyOf(header: string | undefined, prefix: string | undefined): PersonalKey {
	const name = header?.trim() ?? "";
	const word = prefix?.trim() ?? "";
	if (!HEADER.test(name) || (word !== "" && !PREFIX.test(word))) {
		throw new CatalogError("badHeader");
	}
	return { header: name, ...(word === "" ? {} : { prefix: word }) };
}

/** A key typed for header `header`, trimmed; a CatalogError for a header or a key that cannot be sent. */
export function checkedKey(header: string, typed: string): string {
	const value = typed.trim();
	if (!HEADER.test(header)) {
		throw new CatalogError("badHeader");
	}
	if (value.length > KEY_MAX || !HEADER_VALUE.test(value)) {
		throw new CatalogError("badKey");
	}
	return value;
}

/** What the catalog seals with `sealer`: a CatalogError without it, as when CONNECTOR_KEY is not set. */
export function catalogSeals(sealer: Sealer | undefined) {
	/** The sealer, or a CatalogError without CONNECTOR_KEY. */
	function sealing(): Sealer {
		if (sealer === undefined) {
			throw new CatalogError("noConnectorKey");
		}
		return sealer;
	}

	/** A key typed with a header, checked and sealed for connector `id`; `undefined` for none. */
	function sealedKey(id: string, header: string | undefined, value: string | undefined): CatalogKey | undefined {
		const typed = value?.trim() ?? "";
		if (typed === "") {
			return undefined;
		}
		const name = header?.trim() ?? "";
		return { header: name, sealed: sealing().seal(checkedKey(name, typed), keyPurpose(id)) };
	}

	/** The client the owner typed for connector `id`, its secret sealed; none when they typed no ID. */
	function clientOf(id: string, clientId: string | undefined, secret: string | undefined): SignInClient {
		const typedId = clientId?.trim() ?? "";
		const typedSecret = secret?.trim() ?? "";
		if (typedId === "") {
			return {};
		}
		const seal = sealing();
		if (typedId.length > CLIENT_MAX || typedSecret.length > CLIENT_MAX) {
			throw new CatalogError("badKey");
		}
		return {
			clientId: typedId,
			...(typedSecret === "" ? {} : { clientSecret: seal.seal(typedSecret, signInPurpose(id)) }),
		};
	}

	return { sealing, sealedKey, clientOf };
}
