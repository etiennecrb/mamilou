// The account in the deployment's own Cliquet of a person the administrator removed: they lose it. The commit that
// removes them (`removeCliquetPerson`) forgets what is kept of them and their tokens, and marks the login kept for them
// to delete in Cliquet (`deleting` in `cliquet-people.ts`), which deletes everything the account owns. So the apps they
// shared with the family are moved to the family's account first, with their data (`moveShared`), and the account is
// deleted only right after a read of the family's group that shows no app of theirs: whatever fails before, as on a
// Cliquet from before that move, leaves the account, and the apps where the family uses them. Until Cliquet confirmed
// the deletion, nothing makes an account for their address or mints a token of that login, so nothing under way for
// them brings the account back; it is all tried after the commit, then at each start and each night (`deleteLeft`).
// Cliquet keeps a deleted login for ever, so the same address, back later, gets an account under another one. The
// family's account is never deleted.

import { setTimeout as delay } from "node:timers/promises";
import type { Context } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import { forgetCliquetTokens } from "../connectors/connector-model.ts";
import { AppsDoc, namePart } from "./apps-model.ts";
import { type CliquetEmbed, CliquetError, isNoCall } from "./cliquet.ts";
import { FAMILY_ACCOUNT, FAMILY_GROUP } from "./cliquet-login.ts";
import { CliquetPeople, type Leaving } from "./cliquet-people.ts";

/**
 * How long the deletion of a removed person's account waits for what was under way for them, an account being made or
 * a token minted: each of their calls of Cliquet ends within its own timeout.
 */
const LEFT_WAIT_MS = 20_000;

/** Why the family's account is neither removed nor deleted in Cliquet. */
const FAMILY_STAYS = "the family's account in Cliquet is never deleted";

/** The most characters of a name given to an app that moves: every Cliquet takes as many, whatever its own limit. */
const MAX_APP_NAME = 40;
/** How many names are tried for one app that moves to the family's account before Mamilou gives up for now. */
const MOVE_TRIES = 6;

/** The id app `name` gets in the family's account: its name, or it with `-2`, `-3` and so on, the first not `taken`. */
function familyId(name: string, taken: ReadonlySet<string>): string {
	let id = `${FAMILY_ACCOUNT.login}/${name}`;
	for (let next = 2; taken.has(id); next += 1) {
		const mark = `-${next}`;
		id = `${FAMILY_ACCOUNT.login}/${name.slice(0, MAX_APP_NAME - mark.length)}${mark}`;
	}
	return id;
}

/**
 * Inside commit `tx`, forget the Cliquet account of person `email`, whom the administrator removed: what is kept of
 * them goes, with who may build and what they share; the login kept for them is marked to delete in Cliquet
 * (`deleting`), made there or not, since a login is kept before it is sent; and the tokens kept for it go. When no
 * login was ever kept, none is marked, so nothing is sent. Needs no Cliquet, and is safe to run again. Throws for the
 * family's account, which is never deleted. `removeAppsPerson` (`apps-lists.ts`) calls it; `deleteLeft` deletes the
 * account after the commit.
 */
export async function removeCliquetPerson(tx: Tx, email: string): Promise<void> {
	const doc = await tx.doc(CliquetPeople);
	const account = doc.people[email]?.account;
	if (email === FAMILY_ACCOUNT.email || account?.login === FAMILY_ACCOUNT.login) {
		throw new Error(FAMILY_STAYS);
	}
	if (doc.people[email] !== undefined) {
		delete doc.people[email];
	}
	// A login that waits already keeps its own mark: it names the account Cliquet has.
	if (account !== undefined && doc.deleting?.[account.login] === undefined) {
		const { login, ...rest } = account;
		doc.deleting = { ...doc.deleting, [login]: { address: email, ...rest } };
	}
	const logins = Object.keys(doc.deleting ?? {}).filter((login) => doc.deleting?.[login]?.address === email);
	for (const login of logins) {
		await forgetCliquetTokens(tx, login);
	}
}

/** What the deletions work with. */
type LeavingDeps = {
	harness: Harness;
	context: Context;
	embed: CliquetEmbed;
	/** What is under way in Cliquet for a person, by the login kept for them and the address they signed in with. */
	underWay(login: string, address: string): Promise<unknown>[];
	/** Drops a login's secrets from memory. */
	forgetTokens(login: string): void;
};

/** The deletion in Cliquet of the accounts of the people removed. */
export function cliquetLeaving({ harness, context, embed, underWay, forgetTokens }: LeavingDeps) {
	/** The accounts being deleted, by login, which a second asker shares. */
	const deleting = new Map<string, Promise<void>>();

	/**
	 * The apps of `login` the family's group has in Cliquet, by name. Rejects when there is no such group, which says
	 * nothing of what the family has: the next token minted makes it again.
	 */
	async function sharedBy(login: string): Promise<string[]> {
		const group = await embed.getGroup(FAMILY_GROUP);
		if (group === undefined) {
			throw new Error("Cliquet has no family's group to say what a person removed shares: their account stays");
		}
		return [...new Set(group.apps.filter((share) => share.owner === login).map((share) => namePart(share.app)))];
	}

	/**
	 * Move app `name` of `login` to the family's account, under a name that account has no app of (`familyId`), as the
	 * family's list says, then as Cliquet answers. Each id is kept before it is sent, and sent again by a later try: a
	 * move may be done though its answer was lost, and that id is where the app is then. Rejects when Cliquet did not
	 * say it is done.
	 */
	async function moveToFamily(login: string, name: string): Promise<void> {
		const from = `${login}/${name}`;
		const refused = new Set<string>();
		for (let tries = 0; tries < MOVE_TRIES; tries += 1) {
			const to = await harness.commit(async (tx) => {
				const doc = await tx.doc(AppsDoc);
				const before = doc.moved?.[from]?.to;
				if (before !== undefined && !refused.has(before)) {
					return before;
				}
				// The others' that moved too, which the family's list may not have yet.
				const others = Object.entries(doc.moved ?? {}).flatMap(([id, moved]) => (id === from ? [] : [moved.to]));
				const next = familyId(name, new Set([...refused, ...others, ...doc.family.map((row) => row.app)]));
				doc.moved = { ...doc.moved, [from]: { to: next } };
				return next;
			}, context);
			try {
				await embed.moveApp(login, name, FAMILY_ACCOUNT.login, namePart(to));
				return;
			} catch (error) {
				if (isNoCall(error)) {
					throw new Error(
						"this Cliquet is older than the move of an app to another account: update it. Until then the account stays, and the family goes on using the apps shared with it",
					);
				}
				if (!(error instanceof CliquetError && error.status === 409)) {
					throw error;
				}
				refused.add(to);
			}
		}
		throw new Error(`Cliquet refused ${MOVE_TRIES} names for an app that moves to the family's account`);
	}

	/**
	 * Move to the family's account the apps `login` shared with the family. Settles only right after a read of the
	 * family's group that shows no app of theirs, and rejects otherwise: only then may their account be deleted.
	 */
	async function moveShared(login: string): Promise<void> {
		const theirs = await sharedBy(login);
		for (const name of theirs) {
			await moveToFamily(login, name);
		}
		if (theirs.length > 0 && (await sharedBy(login)).length > 0) {
			throw new Error("the family's group still has an app of a person removed: their account stays until it moved");
		}
	}

	/**
	 * Delete in Cliquet the account of login `login`, marked `one` when its person was removed, and drop its mark once
	 * Cliquet confirmed: it deleted the account, or has none of that login, as after a deletion whose answer was lost.
	 * What was under way for them ends first, refused by the mark, so nothing lands in Cliquet after the deletion. A
	 * login Cliquet may not have made is deleted only if Cliquet has it with the person's address: a login is kept
	 * before it is sent, and one Cliquet refused may be someone else's. The apps they shared with the family move to its
	 * account first (`moveShared`). Rejects, the mark kept, when Cliquet cannot be asked or one of them did not move.
	 */
	async function deleteOne(login: string, one: Leaving): Promise<void> {
		if (login === FAMILY_ACCOUNT.login) {
			throw new Error(FAMILY_STAYS);
		}
		forgetTokens(login);
		const under = underWay(login, one.address);
		const ended = Promise.allSettled(under).then(() => true);
		if (under.length > 0 && !(await Promise.race([ended, delay(LEFT_WAIT_MS, false, { ref: false })]))) {
			throw new Error("what was under way in Cliquet for a person removed did not end in time");
		}
		const theirs = one.made === true || (await embed.getPerson(login))?.email === one.email;
		if (theirs) {
			await moveShared(login);
			await embed.deletePerson(login);
		}
		await harness.commit(async (tx) => {
			const doc = await tx.doc(CliquetPeople);
			if (doc.deleting?.[login]?.address === one.address) {
				delete doc.deleting[login];
				if (Object.keys(doc.deleting).length === 0) {
					delete doc.deleting;
				}
			}
			if (!theirs) {
				return;
			}
			// Kept again since, as by a build from before this, rolled back to: the login is gone in Cliquet for good.
			for (const [email, kept] of Object.entries(doc.people)) {
				if (kept.account?.made === true && kept.account.login === login) {
					delete doc.people[email];
				}
			}
			await forgetCliquetTokens(tx, login);
		}, context);
	}

	/**
	 * Delete in Cliquet the account of each person removed that it may still have (`deleteOne`), `person`'s alone when
	 * one is named, at once: after the commit that removed them (`left` in `apps-lists.ts`), and for everyone at
	 * start-up and each night (`retell`). Never throws: an account it cannot delete stays marked, for the next round.
	 */
	async function deleteLeft(person?: string): Promise<void> {
		try {
			const left = (await harness.snapshot(CliquetPeople, context))?.deleting ?? {};
			await Promise.all(
				Object.entries(left)
					.filter(([, one]) => person === undefined || one.address === person)
					.map(([login, one]) => {
						let pending = deleting.get(login);
						if (pending === undefined) {
							pending = deleteOne(login, one).finally(() => deleting.delete(login));
							deleting.set(login, pending);
						}
						return pending.catch((error) => {
							console.error("deleting a removed person's account in Cliquet failed; it is tried again later", error);
						});
					}),
			);
		} catch (error) {
			console.error("reading whose account is to be deleted in Cliquet failed; it is tried again later", error);
		}
	}

	return { deleteLeft };
}
