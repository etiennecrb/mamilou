// The accounts Mamilou keeps in the deployment's own Cliquet (`cliquet.ts`), and the tokens that act as them: one for
// each person, made at their first need, since behind Cloudflare Access there is no list of people, and the family's,
// `family`, which owns the apps made in shared conversations. The family's apps are those shared with the group
// `family-group`, whose first member is the family's account, so it is never empty; each person's account joins it as
// it is made, and leaves it only with the account, once the administrator removed them.
//
// A person's login follows Cliquet's own rule from the address they signed in with (`identity.py`): its local part,
// such as `ana-k` for ana.k+tea@example.com, or that with a short key, `ana-k-4k2`, when it is taken or is not one. It
// is chosen once and kept by address (`CliquetPeople`), never worked out again: a login never changes in Cliquet. So is
// the address Cliquet has, which can't change there either; a dev address such as ana@localhost, which Cliquet would
// refuse, goes as ana@localhost.invalid. An address Cliquet has under another login already, as after Mamilou's data
// was restored from before the account was made, gets that login back when the family's group has it and no other
// address keeps it, as the owner's new one keeps theirs after their address changed (`make`).
//
// Each account has a token of each scope it uses: `own`, for everywhere it may go, and `family`, limited to the
// family's group, which a person's calls in a shared conversation carry. Mamilou mints it through the embed API, and
// keeps its secret sealed with CONNECTOR_KEY (`seal.ts`) in `app.sign-ins`, by login then scope, sealed for that pair
// alone, and sends it nowhere but Cliquet's address: never to the model, a page or the log. It is minted again only
// when none is kept, or when Cliquet refuses the one kept with a 401, as after a dev restart, when the faux Cliquet
// forgot everything: the account and its place in the group are made again first. Without CONNECTOR_KEY, which only a
// dev instance runs without, the secret is kept in memory alone.
//
// A token is minted under a name of its own scope, since Cliquet replaces a person's token of the same name: two scopes
// of one login never revoke each other's.
//
// Who may build is the owner's choice, kept here first; each person's rights in Cliquet follow it. A change is marked
// untold in the commit that keeps it, until Cliquet took it, and sent again at each reach while it is: before a call
// as that person, and in the start-up's and each night's round (`retell`). So Cliquet does not go on refusing someone
// the owner let build again while it was down. A mint, which sends the account again, sends its rights in the same
// queue, as kept when its turn comes.
//
// A person the administrator removed loses their account: the commit that removes them (`removeCliquetPerson`) forgets
// what is kept of them and their tokens, and marks the login kept for them to delete in Cliquet (`deleting`), which
// deletes everything the account owns. Until Cliquet confirmed it, nothing makes an account for their address or
// mints a token of that login, so nothing under way for them brings the account back; it is tried after the commit,
// then at each start and each night (`deleteLeft`). Cliquet keeps a deleted login for ever, so the same address, back
// later, gets an account under another one. The family's account is never deleted.

import { randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Context } from "@earendil-works/chord/context";
import { defineDoc, type Harness, type Tx } from "@earendil-works/pi-durable";
import { FAMILY_LOGIN } from "./apps-model.ts";
import { endpointAddress } from "./apps-service.ts";
import { type CliquetEmbed, CliquetError, type CliquetGroup } from "./cliquet.ts";
import { SignInsDoc } from "./connectors.ts";
import type { Bearer } from "./mcp.ts";
import type { Sealer } from "./seal.ts";
import { plain } from "./text.ts";

/** An account in Cliquet, as Mamilou makes it: its login, its address and its rights. */
export type CliquetAccount = { login: string; email: string; rights: string[] };

/** What a token reaches: `own`, everywhere the account does; `family`, only the apps of the family's group. */
export type TokenScope = "own" | "family";

/** The name each scope's token has in Cliquet, which a new mint of that scope replaces. */
const TOKEN_NAMES: Record<TokenScope, string> = { own: "Mamilou", family: "Mamilou, family" };

/**
 * The family's account, which owns the family's apps: those made in shared conversations, and those moved from before.
 * Its address is on a reserved domain, so no person can have it.
 */
export const FAMILY_ACCOUNT: CliquetAccount = {
	login: FAMILY_LOGIN,
	email: "family@mamilou.invalid",
	rights: ["build"],
};

/** The family's group: every app it has is one of the family's, and every person's account is in it. */
export const FAMILY_GROUP = "family-group";

/** The purpose a token's secret is sealed for: its login and scope, so it opens for no other. */
export function tokenPurpose(login: string, scope: TokenScope): string {
	return `cliquet-account:${login}:${scope}`;
}

/**
 * Whom a call of the family's apps acts as: a person, by the address they signed in with, with their token of `scope`;
 * or the family's account, with its token for everywhere.
 */
export type AppsCaller = { person: string; scope: TokenScope } | { family: true };

/** The family's account as a caller. */
export const FAMILY_CALLER: AppsCaller = { family: true };

/** A caller as a key, one for each token: the family's, or a scope then an address, which holds no space. */
export function callerKey(caller: AppsCaller): string {
	return "family" in caller ? "family" : `${caller.scope} ${caller.person}`;
}

/** The caller a key names (`callerKey`); it throws for one that names none, never taken for the family's account. */
export function callerOfKey(key: string): AppsCaller {
	const [scope, person] = key.split(" ");
	if (key === callerKey(FAMILY_CALLER)) {
		return FAMILY_CALLER;
	}
	if ((scope !== "own" && scope !== "family") || person === undefined) {
		throw new Error(`no caller of the family's apps has the key ${JSON.stringify(key)}`);
	}
	return { person, scope };
}

/** How the family's apps service is reached as an account: its endpoint's address, and the bearer its requests carry. */
export type AppsConnection = Bearer & { url: string };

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
 * Cliquet has it with that address (`deleteLeft`).
 */
type Leaving = { address: string; email: string; made?: true };
/** `deleting`, by login: the accounts of the people removed, from that commit until Cliquet confirmed each is gone. */
type CliquetPeopleData = { people: Record<string, KeptPerson>; deleting?: Record<string, Leaving> };

/** A few lines, changed when a person first needs Cliquet or a setting changes: every change is stored whole. */
export const CliquetPeople = defineDoc<CliquetPeopleData>({
	kind: "app.cliquet-people",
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
export function isLeaving(doc: CliquetPeopleData, email: string): boolean {
	return Object.values(doc.deleting ?? {}).some((left) => left.address === email);
}

/**
 * Whether `login` waits to be deleted in Cliquet, as `doc` says, the family's never: no token of it is minted, and its
 * apps are out of the family's list (`apps.ts`).
 */
export function isLeavingLogin(doc: Pick<CliquetPeopleData, "deleting"> | undefined, login: string): boolean {
	return login !== FAMILY_ACCOUNT.login && doc?.deleting?.[login] !== undefined;
}

/** Why the family's account is neither removed nor deleted in Cliquet. */
const FAMILY_STAYS = "the family's account in Cliquet is never deleted";

/** Why nothing is made or minted for a person removed whose account Cliquet may still have. It names nobody. */
function removed(): Error {
	return new Error(
		"a person was removed, and their account in Cliquet is still to be deleted: nothing is made for them or acts as them until it is",
	);
}

/**
 * Inside commit `tx`, forget the Cliquet account of person `email`, whom the administrator removed: what is kept of
 * them goes, with who may build and what they share; the login kept for them is marked to delete in Cliquet
 * (`deleting`), made there or not, since a login is kept before it is sent; and the tokens kept for it go. The logins
 * that wait to be deleted for them: none when no login was ever kept, so nothing is sent. Needs no Cliquet, and is
 * safe to run again. Throws for the family's account, which is never deleted. `removeAppsPerson` (`apps.ts`) calls
 * it; `deleteLeft` deletes the account after the commit.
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

/** Cliquet's own names, which no login may be (`RESERVED` in `identity.py`), and the family's, which only it has. */
const RESERVED = new Set(
	"about account admin api app apps auth build builder callback console embed help healthz home login logout manage mcp me new root settings shares sharing static cliquet support system tokens welcome well-known".split(
		" ",
	),
);
const FAMILY_NAMES = new Set([FAMILY_ACCOUNT.login, FAMILY_GROUP]);
const LOGIN_SHAPE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_LOGIN = 39;
/** A key's letters and length, and the words of a login when the address gives none (`identity.py`). */
const KEY_LETTERS = [..."abcdefghjkmnpqrstuvwxyz23456789"];
const KEY_LENGTH = 3;
const WORDS =
	"amber apple aspen badger basil beacon birch bright brook calm cedar clever cloud clover coral cosy cotton crane daisy dawn dune eager ember fern finch fjord flint frost gentle ginger glade golden harbor hazel heron honey indigo iris ivy jolly juniper kind lark lemon lilac linen lively lotus maple meadow mellow merry mint misty moss nimble oak olive orchid otter pebble pine plum polar quiet quill raven reed river robin rowan sage sandy silver sky slate snowy sparrow spruce steady sunny swift thistle tidy topaz tulip velvet willow wren zesty".split(
		" ",
	);
/** Letters NFKD leaves whole, spelt as ASCII, so that søren reads as soren. */
const SPELT: Record<string, string> = { ø: "o", ß: "ss", ł: "l", æ: "ae", œ: "oe", đ: "d", ð: "d", þ: "th", ı: "i" };
/** An address as Cliquet takes one (`is_email`). */
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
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

/** Whether `login` can be a login in Cliquet (`login_problem`), and is none of the family's. */
function canBeLogin(login: string): boolean {
	return (
		!RESERVED.has(login) &&
		!FAMILY_NAMES.has(login) &&
		!login.startsWith("app-") &&
		login.length >= 3 &&
		login.length <= MAX_LOGIN &&
		LOGIN_SHAPE.test(login)
	);
}

/**
 * The login an address's local part reads as, before a `+`, as Cliquet's `email_login` reads it: `sam-smith` for
 * Sam.Smith+tea@example.com, short enough to take a key; `undefined` when it reads as none or as one of Cliquet's own
 * names.
 */
export function emailLogin(email: string): string | undefined {
	if (!email.includes("@")) {
		return undefined;
	}
	const local = (email.slice(0, email.lastIndexOf("@")).split("+")[0] ?? "").toLowerCase();
	const spelt = [...local]
		.map((letter) => SPELT[letter] ?? letter)
		.join("")
		.normalize("NFKD")
		.replace(/[^\p{ASCII}]/gu, "");
	const login = (spelt.match(/[a-z0-9]+/g) ?? [])
		.join("-")
		.slice(0, MAX_LOGIN - KEY_LENGTH - 1)
		.replace(/^-+|-+$/g, "");
	return login === "" || RESERVED.has(login) ? undefined : login;
}

/**
 * The logins to try for `email`, best first, as Cliquet's `login_suggestions` gives them: the local part's, then it
 * with a short key, or, when the address gives none, one or two words and a key.
 */
function* loginCandidates(email: string): Generator<string> {
	const base = emailLogin(email);
	if (base !== undefined && canBeLogin(base)) {
		yield base;
	}
	const pick = <T>(list: readonly T[]) => list[randomInt(list.length)] as T;
	for (;;) {
		const key = Array.from({ length: KEY_LENGTH }, () => pick(KEY_LETTERS)).join("");
		const keyed = base === undefined ? undefined : `${base}-${key}`;
		yield keyed !== undefined && canBeLogin(keyed)
			? keyed
			: [...Array.from({ length: pick([1, 2]) }, () => pick(WORDS)), key].join("-");
	}
}

/** The address Cliquet has for `email`: as it is, in lower case, or on a reserved domain when Cliquet would refuse it. */
function cliquetAddress(email: string): string {
	const lower = email.trim().toLowerCase();
	return EMAIL.test(lower) ? lower : `${lower}.invalid`;
}

/**
 * How long the deletion of a removed person's account waits for what was under way for them, an account being made or
 * a token minted: each of their calls of Cliquet ends within its own timeout.
 */
const LEFT_WAIT_MS = 20_000;

/** What the accounts work with: the open Harness, the deployment's Cliquet, and the sealer when CONNECTOR_KEY is set. */
type AccountsDeps = {
	harness: Harness;
	context: Context;
	/** The address of the deployment's Cliquet. */
	url: string;
	embed: CliquetEmbed;
	sealer?: Sealer;
};

/** The accounts in the deployment's Cliquet and their tokens. */
export function cliquetAccounts(deps: AccountsDeps) {
	const { harness, context, embed, sealer } = deps;
	/** The secrets kept in memory, by `login scope`: the ones opened, and without a sealer the only copy. */
	const known = new Map<string, string>();
	/** The mints under way, by `login scope`, which a second asker shares: a second mint would revoke the first. */
	const minting = new Map<string, Promise<string>>();
	/** The accounts being made, by address, which a second asker shares. */
	const making = new Map<string, Promise<CliquetAccount>>();
	/** The family's group being made, which a second asker shares. */
	let grouping: Promise<void> | undefined;
	/** The last telling of each person's rights to Cliquet, by address, settled: the next one waits for it (`tell`). */
	const telling = new Map<string, Promise<void>>();
	const keyOf = (login: string, scope: TokenScope) => `${login} ${scope}`;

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
				throw removed();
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
		let login = kept?.account?.login;
		for (let tries = 0; tries < LOGIN_TRIES; tries += 1) {
			if (login === undefined) {
				const next = candidates.next().value as string;
				// Another person's already, as the owner's old address's after their address changed: never shared. Or going.
				if (await taken(next, email)) {
					continue;
				}
				await keepAccount(email, (person) => {
					person.account = { login: next, email: address };
				});
				login = next;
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
				if (ADDRESS_HELD.test(error.message)) {
					const holder = WAITING_LOGIN.exec(error.message)?.[1] ?? (await memberWith(address));
					if (holder === undefined || holder === login || (await taken(holder, email))) {
						throw new Error(
							"another account in Cliquet has a person's address, and none Mamilou may give them: no account can be made for them",
						);
					}
					await keepAccount(email, (person) => {
						person.account = { login: holder, email: address };
					});
					login = holder;
					continue;
				}
				// A login taken, or one Cliquet refuses: the next is tried.
				login = undefined;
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
	 * Tell Cliquet the rights kept for person `email` when it may not have them, or `always`, as a mint does, once their
	 * account is made, after the last telling for them: their PUTs go one at a time, so the last one sent carries the
	 * last choice read. Each reads what is kept as it starts, and clears `untold` once Cliquet took it, unless the choice
	 * changed meanwhile, whose own telling follows. Rejects when Cliquet cannot be told, `untold` left as it was.
	 */
	function tell(email: string, always = false): Promise<void> {
		const turn = (telling.get(email) ?? Promise.resolve()).then(async () => {
			const kept = await keptOf(email);
			const account = kept?.account;
			if ((!always && kept?.untold !== true) || account?.made !== true) {
				return;
			}
			const rights = rightsOf(kept);
			await embed.putPerson(account.login, { email: account.email, rights });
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
		const kept = await keptOf(email);
		if (kept?.account?.made === true) {
			if (kept.untold === true) {
				// Waited for, so a person let build again is not refused by Cliquet at their next call; Cliquet down, it
				// is told again at the next reach, and the call goes on.
				await tell(email).catch((error) => {
					console.error("telling Cliquet who may build failed; it is told again at the next reach", error);
				});
			}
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
	 * The family's group, made when Cliquet has none, with the family's account as its first member. Never sent whole
	 * once it is there: a list of members replaces them all, and would take out whoever joined meanwhile.
	 */
	function familyGroup(): Promise<void> {
		grouping ??= (async () => {
			if ((await embed.getGroup(FAMILY_GROUP)) === undefined) {
				await embed.putPerson(FAMILY_ACCOUNT.login, { email: FAMILY_ACCOUNT.email, rights: FAMILY_ACCOUNT.rights });
				await embed.putGroup(FAMILY_GROUP, [FAMILY_ACCOUNT.login]);
			}
		})().finally(() => {
			grouping = undefined;
		});
		return grouping;
	}

	/** `login` in the family's group, which is made first when Cliquet has none. */
	async function joinFamily(login: string): Promise<void> {
		await familyGroup();
		await embed.putMember(FAMILY_GROUP, login);
	}

	/** The secret kept for `login`'s token of `scope`, opened; `undefined` when none is kept or it does not open. */
	async function kept(login: string, scope: TokenScope): Promise<string | undefined> {
		const inMemory = known.get(keyOf(login, scope));
		if (inMemory !== undefined || sealer === undefined) {
			return inMemory;
		}
		const sealed = (await harness.snapshot(SignInsDoc, context))?.cliquet?.[login]?.[scope];
		const opened = sealed === undefined ? undefined : sealer.open(sealed, tokenPurpose(login, scope));
		if (sealed !== undefined && opened === undefined) {
			console.error(`the Cliquet token kept for ${login} does not open with CONNECTOR_KEY; a new one is minted`);
		}
		if (opened !== undefined) {
			known.set(keyOf(login, scope), opened);
		}
		return opened;
	}

	/**
	 * Make `account` in Cliquet again, or find it, with its rights as kept now: a person's in their turn of telling
	 * (`tell`), so that rights read before the owner's last choice never reach Cliquet after it; the family's, which
	 * always builds, at once.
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

	/**
	 * Make `account` in Cliquet, or find it, with its rights as kept (`putAccount`), put it in the family's group, mint a
	 * token of `scope` for it, and keep its secret. Rejects for a login that waits to be deleted, before anything is
	 * sent, and again rather than keep the token of one removed meanwhile.
	 */
	async function mint(account: CliquetAccount, scope: TokenScope): Promise<string> {
		const { login } = account;
		if (isLeavingLogin(await harness.snapshot(CliquetPeople, context), login)) {
			throw removed();
		}
		await putAccount(account);
		await joinFamily(login);
		const { secret } = await embed.mintToken(login, {
			name: TOKEN_NAMES[scope],
			...(scope === "family" ? { group: FAMILY_GROUP } : {}),
		});
		if (sealer !== undefined) {
			const sealed = sealer.seal(secret, tokenPurpose(login, scope));
			await harness.commit(async (tx) => {
				if (isLeavingLogin(await tx.doc(CliquetPeople), login)) {
					throw removed();
				}
				const doc = await tx.doc(SignInsDoc);
				doc.cliquet = { ...doc.cliquet, [login]: { ...doc.cliquet?.[login], [scope]: sealed } };
			}, context);
		}
		known.set(keyOf(login, scope), secret);
		return secret;
	}

	/** A mint of `account`'s token of `scope`, or the one under way. */
	function minted(account: CliquetAccount, scope: TokenScope): Promise<string> {
		const key = keyOf(account.login, scope);
		let pending = minting.get(key);
		if (pending === undefined) {
			pending = mint(account, scope).finally(() => minting.delete(key));
			minting.set(key, pending);
		}
		return pending;
	}

	/** The secret of `account`'s token of `scope`: the one kept, else one minted now, once for everyone who asks. */
	async function secret(account: CliquetAccount, scope: TokenScope): Promise<string> {
		const under = minting.get(keyOf(account.login, scope));
		if (under !== undefined) {
			return under;
		}
		// A mint may start while the kept one is read: then it is the one to use.
		const found = await kept(account.login, scope);
		return minting.get(keyOf(account.login, scope)) ?? found ?? minted(account, scope);
	}

	/**
	 * Cliquet refused `refusedSecret`, `account`'s token of `scope`: a new one is minted, unless one was minted since
	 * the refused one was sent. Settles once the new one is kept; a mint that fails is the next asker's to try again.
	 */
	async function refused(account: CliquetAccount, scope: TokenScope, refusedSecret: string | undefined): Promise<void> {
		const key = keyOf(account.login, scope);
		if (minting.has(key) || (await kept(account.login, scope)) !== refusedSecret || minting.has(key)) {
			await minting.get(key)?.catch(() => undefined);
			return;
		}
		known.delete(key);
		await minted(account, scope).catch((error) => {
			console.error(`minting a Cliquet token for ${account.login} failed`, error);
		});
	}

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
		known.delete(keyOf(login, "own"));
		known.delete(keyOf(login, "family"));
		const under = [
			making.get(one.address),
			telling.get(one.address),
			minting.get(keyOf(login, "own")),
			minting.get(keyOf(login, "family")),
		].filter((promise) => promise !== undefined);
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
	 * one is named, at once: after the commit that removed them (`left` in `apps.ts`), and for everyone at start-up and
	 * each night (`retell`). Never throws: an account it cannot delete stays marked, for the next round.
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

	/** The account `caller` acts as, and the scope of its token. */
	async function accountAs(caller: AppsCaller): Promise<[CliquetAccount, TokenScope]> {
		return "family" in caller ? [FAMILY_ACCOUNT, "own"] : [await accountOf(caller.person), caller.scope];
	}

	return {
		secret,
		refused,
		accountOf,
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
		/**
		 * How the family's apps service is reached as `caller`, the family's account when none is given: the address of
		 * its person's endpoint, and the bearer its requests carry, whose account is made at its first request.
		 */
		connection(caller: AppsCaller = FAMILY_CALLER): AppsConnection {
			return {
				url: endpointAddress(deps.url),
				token: async () => secret(...(await accountAs(caller))),
				refused: async (token) => refused(...(await accountAs(caller)), token),
			};
		},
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
		deleteLeft,
		/**
		 * What Cliquet may not have taken yet, sent again, as at start-up and each night: the account of each person
		 * removed is deleted (`deleteLeft`), then the rights of each person whose account it may not have them for are
		 * told, one after the other. Never throws: what it cannot send stays marked, for the next reach.
		 */
		async retell(): Promise<void> {
			await deleteLeft();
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
		/** Whether the apps the assistant makes for person `email` are shared with the family from the start: no by default. */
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
		/**
		 * Share app `name` of `owner`, a login, with the family's group, as `role`, left out when the app has one role or
		 * none: the owner is put in the group first, as Cliquet asks.
		 */
		async shareWithFamily(owner: string, name: string, role?: string): Promise<void> {
			await joinFamily(owner);
			await embed.shareWithGroup(FAMILY_GROUP, owner, name, role);
		},
		/** The apps shared with the family's group, each under a role: none while Cliquet has no such group. */
		async familyShares(): Promise<CliquetGroup["apps"]> {
			return (await embed.getGroup(FAMILY_GROUP))?.apps ?? [];
		},
		/** Take app `name` of `owner`, a login, back from the family's group, under every role. */
		async unshareFromFamily(owner: string, name: string): Promise<void> {
			await embed.unshareFromGroup(FAMILY_GROUP, owner, name);
		},
	};
}

export type CliquetAccounts = ReturnType<typeof cliquetAccounts>;
