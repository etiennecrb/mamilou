// The account in the deployment's own Cliquet of a person the administrator removed: they lose it. The commit that
// removes them (`removeCliquetPerson`) forgets what is kept of them and their tokens, and marks the login kept for them
// to delete in Cliquet (`deleting` in `cliquet-people.ts`), which deletes everything the account owns. Until Cliquet
// confirmed it, nothing makes an account for their address or mints a token of that login, so nothing under way for
// them brings the account back; it is tried after the commit, then at each start and each night (`deleteLeft`). Cliquet
// keeps a deleted login for ever, so the same address, back later, gets an account under another one. The family's
// account is never deleted.

import { setTimeout as delay } from "node:timers/promises";
import type { Context } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import type { CliquetEmbed } from "./cliquet.ts";
import { FAMILY_ACCOUNT } from "./cliquet-login.ts";
import { CliquetPeople, type Leaving } from "./cliquet-people.ts";
import { SignInsDoc } from "./connector-model.ts";

/**
 * How long the deletion of a removed person's account waits for what was under way for them, an account being made or
 * a token minted: each of their calls of Cliquet ends within its own timeout.
 */
const LEFT_WAIT_MS = 20_000;

/** Why the family's account is neither removed nor deleted in Cliquet. */
const FAMILY_STAYS = "the family's account in Cliquet is never deleted";

/**
 * Inside commit `tx`, forget the Cliquet account of person `email`, whom the administrator removed: what is kept of
 * them goes, with who may build and what they share; the login kept for them is marked to delete in Cliquet
 * (`deleting`), made there or not, since a login is kept before it is sent; and the tokens kept for it go. The logins
 * that wait to be deleted for them: none when no login was ever kept, so nothing is sent. Needs no Cliquet, and is
 * safe to run again. Throws for the family's account, which is never deleted. `removeAppsPerson` (`apps-lists.ts`)
 * calls it; `deleteLeft` deletes the account after the commit.
 */
export async function removeCliquetPerson(tx: Tx, email: string): Promise<string[]> {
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
	if (logins.length > 0) {
		const signIns = await tx.doc(SignInsDoc);
		for (const login of logins) {
			if (signIns.cliquet?.[login] !== undefined) {
				delete signIns.cliquet[login];
			}
		}
	}
	return logins;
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
	/**
	 * Delete in Cliquet the account of login `login`, marked `one` when its person was removed, and drop its mark once
	 * Cliquet confirmed: it deleted the account, or has none of that login, as after a deletion whose answer was lost.
	 * What was under way for them ends first, refused by the mark, so nothing lands in Cliquet after the deletion. A
	 * login Cliquet may not have made is deleted only if Cliquet has it with the person's address: a login is kept
	 * before it is sent, and one Cliquet refused may be someone else's. Rejects, the mark kept, when Cliquet cannot be
	 * asked.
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
			const signIns = await tx.doc(SignInsDoc);
			if (signIns.cliquet?.[login] !== undefined) {
				delete signIns.cliquet[login];
			}
		}, context);
	}

	/**
	 * Delete in Cliquet the account of each person removed that it may still have (`deleteOne`), `person`'s alone when
	 * one is named, at once: after the commit that removed them (`left` in `apps-lists.ts`), and for everyone at
	 * start-up and each night (`retell`). Never throws: an account it cannot delete stays marked, for the next round.
	 */
	async function deleteLeft(person?: string): Promise<void> {
		try {
			const deleting = (await harness.snapshot(CliquetPeople, context))?.deleting ?? {};
			await Promise.all(
				Object.entries(deleting)
					.filter(([, one]) => person === undefined || one.address === person)
					.map(([login, one]) =>
						deleteOne(login, one).catch((error) => {
							console.error("deleting a removed person's account in Cliquet failed; it is tried again later", error);
						}),
					),
			);
		} catch (error) {
			console.error("reading whose account is to be deleted in Cliquet failed; it is tried again later", error);
		}
	}

	return { deleteLeft };
}
