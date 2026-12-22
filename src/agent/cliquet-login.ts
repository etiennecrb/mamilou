// The logins of the deployment's own Cliquet: the family's account and group, and the one a person gets. It follows
// Cliquet's own rule from the address they signed in with (`identity.py`): its local part, such as `ana-k` for
// ana.k+tea@example.com, or that with a short key, `ana-k-4k2`, when it is taken or is not one.

import { randomInt } from "node:crypto";
import { FAMILY_LOGIN } from "./apps-model.ts";

/** An account in Cliquet, as Mamilou makes it: its login, its address and its rights. */
export type CliquetAccount = { login: string; email: string; rights: string[] };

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
export function* loginCandidates(email: string): Generator<string> {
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

/** The address Cliquet has for `email`: in lower case, and on a reserved domain when Cliquet would refuse it. */
export function cliquetAddress(email: string): string {
	const lower = email.trim().toLowerCase();
	return EMAIL.test(lower) ? lower : `${lower}.invalid`;
}
