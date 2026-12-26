// Each person's account in the deployment's own Cliquet (`cliquet-accounts.ts`): its login, its address and its rights,
// with what the owner and the person chose for the apps made for them.
//
// A person's login is chosen once (`cliquet-login.ts`) and kept by address (`CliquetPeople`), never worked out again: a
// login never changes in Cliquet. So is the address Cliquet has, which can't change there either; a dev address such as
// ana@localhost, which Cliquet would refuse, goes as ana@localhost.invalid. An address Cliquet has under another login
// already, as after Mamilou's data was restored from before the account was made, gets that login back when the
// family's group has it and no other address keeps it, as the owner's new one keeps theirs after their address changed
// (`make`). An account deleted in Cliquet itself, by hand, is let go as soon as Cliquet says so (`forgetDeleted`):
// Cliquet keeps its login for ever, so its person gets another account, under another login, at their next need.
//
// Who may build is the owner's choice, kept here first; each person's rights in Cliquet follow it. A change is marked
// untold in the commit that keeps it, until Cliquet took it, and sent again at each reach while it is: before a call
// as that person, and in the start-up's and each night's round (`retellRights`). So Cliquet does not go on refusing
// someone the owner let build again while it was down. A mint, which sends the account again, sends its rights in the
// same queue, as kept when its turn comes.
//
// A login kept for a person the administrator removed waits here (`deleting`) until Cliquet deleted its account
// (`cliquet-leaving.ts`). Until then nothing makes an account for their address or gives the login to another.

import type { Context } from "@earendil-works/chord/context";
import { defineDoc, type Harness, type Tx } from "@earendil-works/pi-durable";
import { plain } from "../../shared/stored.ts";
import { AppsDoc, dropApps, ownerPart } from "./apps-model.ts";
import { type CliquetEmbed, CliquetError } from "./cliquet.ts";
import { type CliquetAccount, cliquetAddress, FAMILY_ACCOUNT, FAMILY_GROUP, loginCandidates } from "./cliquet-login.ts";
import { forgetCliquetTokens } from "./tokens-kept.ts";

/**
 * What Mamilou keeps of each person's account, by the address they signed in with: the login and address it has in
 * Cliquet once chosen, and `made` once Cliquet made it; `build: false` when the owner turned building off for them,
 * and `untold` from that choice's change until Cliquet took the rights it gives; `sharesMade` when the apps the
 * assistant makes for them are shared with the family from the start. Nothing secret.
 */
type KeptPerson = {
	account?: { login: string; email: string; made?: true };
	build?: false;
	untold?: true;
	sharesMade?: true;
};
/**
 * A login to delete in Cliquet, kept for a person the administrator removed: the address they signed in with, the
 * address Cliquet has for the account, and `made` when Cliquet made it. One it may not have made is deleted only if
 * Cliquet has it with that address (`deleteLeft` in `cliquet-leaving.ts`).
 */
export type Leaving = { address: string; email: string; made?: true };
/** `deleting`, by login: the accounts of the people removed, from that commit until Cliquet confirmed each is gone. */
type CliquetPeopleData = { people: Record<string, KeptPerson>; deleting?: Record<string, Leaving> };

/** A few lines, changed when a person first needs Cliquet or a setting changes: every change is stored whole. */
export const CliquetPeople = defineDoc<CliquetPeopleData>({
	kind: "cliquet-apps.accounts",
	version: 1,
	scope: "session",
	initial: () => ({ people: {} }),
	checkpointWhen: () => true,
});

/**
 * Inside commit `tx`, person `from`'s account becomes `to`'s, as when the owner's address changes, unless `to` has one:
 * with the settings kept with it, but where `to` has their own.
 */
export async function moveCliquetPerson(tx: Tx, from: string, to: string): Promise<void> {
	const doc = await tx.doc(CliquetPeople);
	const kept = doc.people[from];
	const theirs = doc.people[to] ?? {};
	if (kept !== undefined && theirs.account === undefined) {
		doc.people[to] = { ...plain(kept), ...plain(theirs) };
		delete doc.people[from];
	}
}

/** Whether person `email` was removed and a login kept for them waits to be deleted in Cliquet, as `doc` says. */
function isLeaving(doc: CliquetPeopleData, email: string): boolean {
	return Object.values(doc.deleting ?? {}).some((left) => left.address === email);
}

/** Whether `login` waits to be deleted in Cliquet, as `doc` says, the family's never: no token of it is minted. */
export function isLeavingLogin(doc: Pick<CliquetPeopleData, "deleting"> | undefined, login: string): boolean {
	return login !== FAMILY_ACCOUNT.login && doc?.deleting?.[login] !== undefined;
}

/** Whether person `email` was removed and their account in Cliquet is still to be deleted, as `read` has it. */
export async function isAccountLeaving(
	read: Pick<Harness, "snapshot">,
	email: string,
	context: Context,
): Promise<boolean> {
	return isLeaving((await read.snapshot(CliquetPeople, context)) ?? CliquetPeople.definition.initial(), email);
}

/** The addresses the family's own account in Cliquet is kept under: its own, and a person's who has its login. */
const familyAddressesOf = ({ people }: Pick<CliquetPeopleData, "people">): string[] => [
	FAMILY_ACCOUNT.email,
	...Object.keys(people).filter((email) => people[email]?.account?.login === FAMILY_ACCOUNT.login),
];

/** The addresses of the family's own account in Cliquet, as `read` has them: nobody who has one is removed. */
export async function readFamilyAddresses(read: Pick<Harness, "snapshot">, context: Context): Promise<string[]> {
	return familyAddressesOf((await read.snapshot(CliquetPeople, context)) ?? CliquetPeople.definition.initial());
}

/** The same, inside commit `tx`, before its first table write. */
export async function familyAddressesIn(tx: Tx): Promise<string[]> {
	return familyAddressesOf(await tx.doc(CliquetPeople));
}

/** Why nothing is made or minted for a person removed whose account Cliquet may still have. It names nobody. */
export function stillLeaving(): Error {
	return new Error(
		"a person was removed, and their account in Cliquet is still to be deleted: nothing is made for them or acts as them until it is",
	);
}

/** How many logins are tried for one person before Mamilou gives up for now. */
const LOGIN_TRIES = 6;
/**
 * What Cliquet answers when another account has the address (`EmailTaken` in `db.py`), whatever the login, and the
 * login it names when that account waits for the address, as `cliquet-server import --email` makes one.
 */
const ADDRESS_HELD = /already has the email/;
const WAITING_LOGIN = /make the account with the login ([a-z0-9-]+) to take it over/;
/** What Cliquet answers for an address it takes for none, whatever the login. */
const NOT_AN_ADDRESS = /is not an email address/;
/** What Cliquet answers for the login of an account deleted there (`_deleted` in `db.py`), which nobody gets again. */
const ACCOUNT_DELETED = /was deleted, and its login is kept/;

/** What a person's account works with: the open Harness, and the deployment's Cliquet. */
type PeopleDeps = {
	harness: Harness;
	context: Context;
	embed: CliquetEmbed;
	/** Drops a login's secrets from memory. */
	forgetTokens(login: string): void;
};

/** Each person's account in the deployment's Cliquet, and what is chosen for them. */
export function cliquetPeople({ harness, context, embed, forgetTokens }: PeopleDeps) {
	/** The accounts being made, by address, which a second asker shares. */
	const making = new Map<string, Promise<CliquetAccount>>();
	/** The last telling of each person's rights to Cliquet, by address, settled: the next one waits for it (`tell`). */
	const telling = new Map<string, Promise<void>>();

	/** What is kept of person `email`. */
	async function keptOf(email: string): Promise<KeptPerson | undefined> {
		return (await harness.snapshot(CliquetPeople, context))?.people[email];
	}

	/** Inside `tx`, change what is kept of person `email`. */
	async function keepIn(tx: Tx, email: string, change: (kept: KeptPerson) => void): Promise<void> {
		const doc = await tx.doc(CliquetPeople);
		const kept = doc.people[email] ?? {};
		change(kept);
		doc.people[email] = kept;
	}

	/**
	 * Change a setting of person `email`, inside one commit. One removed and back may have settings while their old
	 * account waits to be deleted: they make them no account, and hold for the one made later.
	 */
	async function keepSetting(email: string, change: (kept: Omit<KeptPerson, "account">) => void): Promise<void> {
		await harness.commit((tx) => keepIn(tx, email, change), context);
	}

	/**
	 * Change the account kept of person `email`, inside one commit. Rejects rather than keep one again for a person
	 * removed whose account waits to be deleted, as an account being made for them when they were would.
	 */
	async function keepAccount(email: string, change: (kept: KeptPerson) => void): Promise<void> {
		await harness.commit(async (tx) => {
			const doc = await tx.doc(CliquetPeople);
			if (doc.people[email]?.account === undefined && isLeaving(doc, email)) {
				throw stillLeaving();
			}
			await keepIn(tx, email, change);
		}, context);
	}

	/** The rights a person's account has: to build, unless the owner turned it off for them. */
	const rightsOf = (kept: KeptPerson | undefined) => (kept?.build === false ? [] : ["build"]);
	/** Whether Cliquet having taken `rights` for a person is what is kept of them now (`kept`): then they are told. */
	const told = (kept: KeptPerson, rights: readonly string[]) => String(rightsOf(kept)) === String(rights);

	/**
	 * Whether `login` cannot be person `email`'s: another address keeps it, made or not, or it waits to be deleted,
	 * whoever's it was, since no token of it is minted and the account it names is about to go.
	 */
	async function taken(login: string, email: string): Promise<boolean> {
		const doc = await harness.snapshot(CliquetPeople, context);
		const people = doc?.people ?? {};
		return (
			isLeavingLogin(doc, login) ||
			Object.keys(people).some((other) => other !== email && people[other]?.account?.login === login)
		);
	}

	/**
	 * The login of the member of the family's group whose address in Cliquet is `address`: a person's account Mamilou
	 * made, which joined the group at its first token. `undefined` when none has it.
	 */
	async function memberWith(address: string): Promise<string | undefined> {
		for (const { login } of (await embed.getGroup(FAMILY_GROUP))?.members ?? []) {
			if (login !== FAMILY_ACCOUNT.login && (await embed.getPerson(login))?.email === address) {
				return login;
			}
		}
		return undefined;
	}

	/**
	 * The login Cliquet has `address` under already, as its refusal of `login` (`message`) names it or the family's group
	 * has it, which is theirs again. Throws when there is none, or when it cannot be theirs (`taken`).
	 */
	async function loginWith(address: string, email: string, login: string, message: string): Promise<string> {
		const holder = WAITING_LOGIN.exec(message)?.[1] ?? (await memberWith(address));
		if (holder === undefined || holder === login || (await taken(holder, email))) {
			throw new Error(
				"another account in Cliquet has a person's address, and none Mamilou may give them: no account can be made for them",
			);
		}
		return holder;
	}

	/**
	 * Make person `email`'s account in Cliquet, with a login chosen as Cliquet's rule says and kept before it is sent,
	 * so a login Cliquet took is never forgotten: the one kept, else the next of `loginCandidates`, each tried once.
	 * When Cliquet has their address under another login already, as after Mamilou's data was restored from before
	 * their account, that login is theirs again, if Cliquet names it or the family's group has it, and no other person
	 * keeps it; else, as for an address Cliquet refuses, no other login is tried, since each would be refused the same.
	 * A login another person keeps is never tried, as the owner's old address's after it changed, nor one that waits to
	 * be deleted (`taken`). Its errors never name the person.
	 */
	async function make(email: string): Promise<CliquetAccount> {
		const kept = await keptOf(email);
		const address = kept?.account?.email ?? cliquetAddress(email);
		const rights = rightsOf(kept);
		const candidates = loginCandidates(address);
		/** Keep `login` as theirs before it is sent. */
		const take = async (login: string) => {
			await keepAccount(email, (person) => {
				person.account = { login, email: address };
			});
			return login;
		};
		let login = kept?.account?.login;
		for (let tries = 0; tries < LOGIN_TRIES; tries += 1) {
			if (login === undefined) {
				const next = candidates.next().value as string;
				// Another person's already, as the owner's old address's after their address changed: never shared. Or going.
				if (await taken(next, email)) {
					continue;
				}
				login = await take(next);
			}
			try {
				await embed.putPerson(login, { email: address, rights });
			} catch (error) {
				if (!(error instanceof CliquetError && (error.status === 400 || error.status === 409))) {
					throw error;
				}
				if (NOT_AN_ADDRESS.test(error.message)) {
					throw new Error("Cliquet takes a person's address for none, so no account can be made for them");
				}
				// A login taken, or one Cliquet refuses: the next is tried.
				login = ADDRESS_HELD.test(error.message)
					? await take(await loginWith(address, email, login, error.message))
					: undefined;
				continue;
			}
			const made = login;
			await keepAccount(email, (person) => {
				person.account = { login: made, email: address, made: true };
				// The owner's choice changed while the account was made: it is told at the next reach.
				if (told(person, rights)) {
					delete person.untold;
				} else {
					person.untold = true;
				}
			});
			return { login: made, email: address, rights };
		}
		throw new Error(`no login could be made in Cliquet for a person after ${LOGIN_TRIES} tries`);
	}

	/**
	 * Forget the account of login `login` kept for person `email`, which Cliquet says was deleted there, its tokens, and
	 * the apps that went with it: nobody gets that login again. What was chosen for them stays, for the account made at
	 * their next need (`make`).
	 */
	async function forgetDeleted(email: string, login: string): Promise<void> {
		await harness.commit(async (tx) => {
			const kept = (await tx.doc(CliquetPeople)).people[email];
			if (kept?.account?.login === login) {
				delete kept.account;
				await forgetCliquetTokens(tx, login);
				dropApps(await tx.doc(AppsDoc), (app) => ownerPart(app) === login);
			}
		}, context);
		forgetTokens(login);
		console.log(`the account ${login} was deleted in Cliquet: its person gets another at their next need`);
	}

	/**
	 * Tell Cliquet the rights kept for person `email` when it may not have them, or `always`, as a mint does, once their
	 * account is made, after the last telling for them: their PUTs go one at a time, so the last one sent carries the
	 * last choice read. Each reads what is kept as it starts, and clears `untold` once Cliquet took it, unless the choice
	 * changed meanwhile, whose own telling follows. Rejects when Cliquet cannot be told, `untold` left as it was. An
	 * account Cliquet says was deleted there is forgotten (`forgetDeleted`), with nothing left to tell.
	 */
	function tell(email: string, always = false): Promise<void> {
		const turn = (telling.get(email) ?? Promise.resolve()).then(async () => {
			const kept = await keptOf(email);
			const account = kept?.account;
			if ((!always && kept?.untold !== true) || account?.made !== true) {
				return;
			}
			const rights = rightsOf(kept);
			try {
				await embed.putPerson(account.login, { email: account.email, rights });
			} catch (error) {
				if (error instanceof CliquetError && ACCOUNT_DELETED.test(error.message)) {
					return forgetDeleted(email, account.login);
				}
				throw error;
			}
			await harness.commit(async (tx) => {
				const person = (await tx.doc(CliquetPeople)).people[email];
				if (person !== undefined && told(person, rights)) {
					delete person.untold;
				}
			}, context);
		});
		const settled = turn.catch(() => undefined);
		telling.set(email, settled);
		void settled.then(() => {
			if (telling.get(email) === settled) {
				telling.delete(email);
			}
		});
		return turn;
	}

	/**
	 * Person `email`'s account: as kept once Cliquet made it, its rights told first when Cliquet may not have them, else
	 * made now, once for everyone who asks. Rejects for a person removed whose account waits to be deleted, of whom
	 * no account is kept again (`keepAccount`).
	 */
	async function accountOf(email: string): Promise<CliquetAccount> {
		let kept = await keptOf(email);
		if (kept?.account?.made === true && kept.untold === true) {
			// Waited for, so a person let build again is not refused by Cliquet at their next call; Cliquet down, it is
			// told again at the next reach, and the call goes on.
			await tell(email).catch((error) => {
				console.error("telling Cliquet who may build failed; it is told again at the next reach", error);
			});
			// Theirs no more if Cliquet said it was deleted there.
			kept = await keptOf(email);
		}
		if (kept?.account?.made === true) {
			return { login: kept.account.login, email: kept.account.email, rights: rightsOf(kept) };
		}
		let pending = making.get(email);
		if (pending === undefined) {
			pending = make(email).finally(() => making.delete(email));
			making.set(email, pending);
		}
		return pending;
	}

	/**
	 * Make `account` in Cliquet again, or find it, with its rights as kept now: a person's in their turn of telling
	 * (`tell`), so that rights read before the owner's last choice never reach Cliquet after it; the family's, which
	 * always builds, at once. One deleted in Cliquet by hand is forgotten: nobody has its login at the mint's next step.
	 */
	async function putAccount(account: CliquetAccount): Promise<void> {
		const people = (await harness.snapshot(CliquetPeople, context))?.people ?? {};
		const email = Object.keys(people).find((one) => {
			const theirs = people[one]?.account;
			return theirs?.made === true && theirs.login === account.login;
		});
		if (email === undefined) {
			await embed.putPerson(account.login, { email: account.email, rights: account.rights });
			return;
		}
		await tell(email, true);
	}

	return {
		accountOf,
		putAccount,
		/** What is under way in Cliquet for person `email`: their account being made, their rights being told. */
		underWay: (email: string): Promise<unknown>[] =>
			[making.get(email), telling.get(email)].filter((promise) => promise !== undefined),
		/**
		 * Whose each login is: the address of each person whose account Cliquet made, by login, to name who made an app.
		 * The family's account is none of them.
		 */
		async logins(): Promise<Record<string, string>> {
			const people = (await harness.snapshot(CliquetPeople, context))?.people ?? {};
			return Object.fromEntries(
				Object.entries(people).flatMap(([email, kept]) =>
					kept.account?.made === true ? [[kept.account.login, email]] : [],
				),
			);
		},
		/** Person `email`'s login in Cliquet, their account made at this first need. */
		loginOf: async (email: string): Promise<string> => (await accountOf(email)).login,
		/** Whether person `email` may build apps: yes, unless the owner turned it off for them. */
		mayBuild: async (email: string): Promise<boolean> => (await keptOf(email))?.build !== false,
		/**
		 * Let person `email` build apps or not, as the owner says: kept, marked untold in the same commit, then their
		 * account's rights in Cliquet set again, when it was made; one made later gets them as kept. Rejects when Cliquet
		 * cannot be told, the choice kept and told at the next reach.
		 */
		async setMayBuild(email: string, allowed: boolean): Promise<void> {
			await keepSetting(email, (person) => {
				if (allowed) {
					delete person.build;
				} else {
					person.build = false;
				}
				person.untold = true;
			});
			await tell(email);
		},
		/**
		 * The rights of each person whose account Cliquet may not have them for, told again, one after the other. Never
		 * throws: what it cannot send stays marked, for the next reach.
		 */
		async retellRights(): Promise<void> {
			let untold: string[];
			try {
				const people = (await harness.snapshot(CliquetPeople, context))?.people ?? {};
				untold = Object.entries(people).flatMap(([email, kept]) =>
					kept.untold === true && kept.account?.made === true ? [email] : [],
				);
			} catch (error) {
				console.error("reading whose rights Cliquet may not have failed; they are told at the next reach", error);
				return;
			}
			for (const email of untold) {
				await tell(email).catch((error) => {
					console.error("telling Cliquet who may build failed; it is told again at the next reach", error);
				});
			}
		},
		/**
		 * Whether the apps the assistant makes for person `email` are shared with the family from the start: no by
		 * default.
		 */
		sharesMade: async (email: string): Promise<boolean> => (await keptOf(email))?.sharesMade === true,
		/** Share the apps the assistant makes for person `email` with the family from the start, or not. */
		async setSharesMade(email: string, on: boolean): Promise<void> {
			await keepSetting(email, (person) => {
				if (on) {
					person.sharesMade = true;
				} else {
					delete person.sharesMade;
				}
			});
		},
	};
}
