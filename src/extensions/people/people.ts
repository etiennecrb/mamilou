// People: whoever the sign-in lets in is family, known by the address they signed in with (`server/identity.ts`).
// The app stores no list of them, beyond what FAMILY says: it keeps the name each gave themselves, and what is whose.
// The administrator removes from it a person who left (`removal.ts`), which closes no door: who gets in is still the
// sign-in's to say.
//
// Something is a person's, by their address, or the family's. A conversation is the person's who started it until they
// share it (`threads.ts`). A note is its owner's, or the family's when it names none: Family itself, the family's
// projects and the topic notes shared conversations start (`notes.ts`). A library is its note's. What a conversation's
// prompt and tools reach is its audience's: its owner's things and the family's while it is private, the family's
// alone once it is shared, since then everyone reads what the model writes there.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, type Harness, type Tx } from "@earendil-works/pi-durable";
import { type FileStore, FileTooLarge } from "../../shared/file-store.ts";
import { fileType, isInlineImage } from "../../shared/file-type.ts";
import { upTo, visibleLine } from "../../shared/text.ts";

/** Longest name a person gives themselves. */
export const NAME_MAX = 40;

/**
 * Largest profile picture kept. The page sends a small square it drew from the one picked (`public/app/settings.js`), a
 * few tens of KB: this is room for that, not for a photo as a phone takes it.
 */
const PICTURE_MAX = 200_000;

/**
 * The names people gave themselves in Settings, by address, their profile pictures, by address too, each the hash of a
 * stored file (`file-store.ts`), and the owner's address of record: the one the owner's things are under. When
 * `OWNER_EMAIL` changes, they move to the new one at the next start (`hand-over.ts`).
 */
export type PeopleData = {
	names: Record<string, string>;
	pictures?: Record<string, string>;
	owner?: string;
	/**
	 * The name each person who left had given themselves, by address (`forgetProfile`): what they shared still says who
	 * wrote it. It lists nobody: a person is one of `names`, never one of these. Absent until someone who gave a name
	 * leaves.
	 */
	left?: Record<string, string>;
};

/**
 * A few names and pictures, changed now and then: every change is stored whole. Version 2 added `pictures`, which a
 * version 1 document has none of.
 */
export const People = defineDoc<PeopleData>({
	kind: "people.profiles",
	version: 2,
	scope: "session",
	initial: () => ({ names: {} }),
	migrate: (value) => value as unknown as PeopleData,
	checkpointWhen: () => true,
});

/**
 * The name an address stands for until its person gives one: what comes before `@`, up to a `.`, `+` or `_`,
 * capitalized. Access's one-time PIN knows only the address.
 */
export function addressName(email: string): string {
	const local = email.split("@")[0] ?? email;
	const first = local.split(/[.+_]/)[0] || local;
	return first.charAt(0).toUpperCase() + first.slice(1);
}

/** What person `email` is called: the name they gave, the one they had when they left, or one from their address. */
export function nameOf(people: PeopleData | undefined, email: string): string {
	return people?.names[email] ?? people?.left?.[email] ?? addressName(email);
}

/** Person `email`'s profile picture, by its hash, or `undefined` while they have none. */
export function pictureOf(people: PeopleData | undefined, email: string): string | undefined {
	return people?.pictures?.[email];
}

/** Whether `sha` is someone's profile picture: those are everyone's to see, like the names. */
export function isPicture(people: PeopleData | undefined, sha: string): boolean {
	return Object.values(people?.pictures ?? {}).includes(sha);
}

/** A name as it is kept: one line, its spaces collapsed, nothing a reader cannot see, at most NAME_MAX characters. */
function cleanPersonName(value: string): string {
	return upTo(visibleLine(value), NAME_MAX).trim();
}

/** Who something is for: one person, by their address, or the whole family. */
export type Audience = { person: string } | { family: true };

export const FAMILY: Audience = { family: true };

/** Whether what `owner` owns, the family's when it is `undefined`, is within reach of `audience`. */
export function reaches(audience: Audience, owner: string | undefined): boolean {
	return owner === undefined || ("person" in audience && audience.person === owner);
}

/** Whose a new thing made for `audience` is: its person's, or nobody's, the family's. */
export function ownerFor(audience: Audience): string | undefined {
	return "person" in audience ? audience.person : undefined;
}

/**
 * Inside the commit that removes `person` from the family (`leaving.ts`): the name they gave is kept as the name of
 * someone who left, and their picture goes, its bytes at the next start's sweep, as a replaced picture's do. Someone
 * who gave no name keeps the one from their address. Every change of the document is stored whole, so no older revision
 * keeps the picture. Run again, it changes nothing.
 */
export async function forgetProfile(tx: Tx, person: string): Promise<void> {
	const doc = await tx.doc(People);
	const name = doc.names[person];
	if (name !== undefined) {
		doc.left = { ...doc.left, [person]: name };
		delete doc.names[person];
	}
	if (doc.pictures?.[person] !== undefined) {
		delete doc.pictures[person];
	}
}

/** What `person` changes of themselves, in Settings: the name they give themselves and their picture. */
export function profileOf(harness: Harness, store: FileStore, person: string) {
	return {
		/**
		 * Give themselves a name; an empty one goes back to the one from their address. Either way, someone who left and
		 * came back no longer has the name they left with.
		 */
		async setName(name: string): Promise<void> {
			const clean = cleanPersonName(name);
			await harness.commit(async (tx) => {
				const doc = await tx.doc(People);
				if (doc.left?.[person] !== undefined) {
					delete doc.left[person];
				}
				if (clean === "") {
					delete doc.names[person];
				} else {
					doc.names[person] = clean;
				}
			}, BACKGROUND_CONTEXT);
		},
		/**
		 * Give themselves a profile picture: a PNG, JPEG, GIF or WebP image of at most PICTURE_MAX bytes, by what its
		 * bytes say. Anything else is refused, and stays stored until the next start's sweep, like a refused upload.
		 * The picture it replaces goes at that sweep too.
		 */
		async setPicture(source: Iterable<Uint8Array> | AsyncIterable<Uint8Array>): Promise<boolean> {
			let sha: string;
			try {
				({ sha } = await store.put(source, PICTURE_MAX));
			} catch (error) {
				if (error instanceof FileTooLarge) {
					return false;
				}
				throw error;
			}
			if (!isInlineImage(fileType(await store.head(sha), ""))) {
				return false;
			}
			await harness.commit(async (tx) => {
				const doc = await tx.doc(People);
				doc.pictures = { ...doc.pictures, [person]: sha };
			}, BACKGROUND_CONTEXT);
			return true;
		},
		/** Go back to their initial in place of a picture. */
		async removePicture(): Promise<void> {
			await harness.commit(async (tx) => {
				const doc = await tx.doc(People);
				if (doc.pictures?.[person] !== undefined) {
					delete doc.pictures[person];
				}
			}, BACKGROUND_CONTEXT);
		},
	};
}
