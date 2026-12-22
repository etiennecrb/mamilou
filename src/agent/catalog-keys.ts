// The keys typed for the connectors: what a header can carry, and what each is sealed for (`seal.ts`), so that one
// moved to another connector, or another person, opens nowhere.

import { CatalogError, KEY_HEADER_MAX, KEY_PREFIX_MAX, type PersonalKey } from "./catalog-model.ts";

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
export const HEADER = new RegExp(`^[A-Za-z0-9-]{1,${KEY_HEADER_MAX}}$`);
/** What a header can carry: Latin-1, with no control character but the tab. */
export const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]+$/;
/** A word that may come before each person's key in its header. */
const PREFIX = new RegExp(`^[A-Za-z0-9._-]{1,${KEY_PREFIX_MAX}}$`);

/** The header and the word before the key the owner named for each person's key, checked; a CatalogError otherwise. */
export function personalKeyOf(header: string | undefined, prefix: string | undefined): PersonalKey {
	const name = header?.trim() ?? "";
	const word = prefix?.trim() ?? "";
	if (!HEADER.test(name) || (word !== "" && !PREFIX.test(word))) {
		throw new CatalogError("badKey");
	}
	return { header: name, ...(word === "" ? {} : { prefix: word }) };
}
