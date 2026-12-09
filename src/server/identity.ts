// Who a request is from, by address (`agent/people.ts`). Behind Cloudflare Access, the person its signed token names:
// Access puts the token in `Cf-Access-Jwt-Assertion` on every request it lets through, signed with the team's key, and
// this checks the signature, the issuer (the team), the audience (the Access application's AUD tag) and the expiry,
// then takes the address from its `email` claim. A token without one, such as a service token's, names nobody. The
// unsigned `Cf-Access-Authenticated-User-Email` header is never read: on Fly the app listens on `0.0.0.0`, where
// another Machine on the organisation's private network can send any header it likes.
//
// Without Access, every request is the owner's, as before Mamilou knew people, but on a host named `<name>.localhost`,
// which is the person `<name>@localhost`: two windows on two such names are two people, with no cookie for identity.
// Without Access, reachability is the only boundary anyway: whoever reaches the app could be anyone.

import { Jwt } from "hono/utils/jwt";
import type { HonoJsonWebKey } from "hono/utils/jwt/jws";

/** The address a request comes from, or `undefined` when it names nobody: it is then refused. */
export type Identify = (request: Request) => Promise<string | undefined>;

/** Where Access puts its token. */
const TOKEN_HEADER = "cf-access-jwt-assertion";
/** How long the team's keys are used before they are fetched again. Access rotates them every six weeks. */
const KEYS_TTL_MS = 60 * 60 * 1000;
/** How soon after fetching them a token signed by an unknown key fetches them again: a forged `kid` costs one fetch a minute. */
const REFETCH_MS = 60 * 1000;
/** After a fetch of the keys failed, how long the keys kept go on being used before the next try. */
const RETRY_MS = 10 * 1000;
/** How far the Machine's clock may be behind Access's for a token that is not valid yet. */
const LEEWAY_S = 60;
const FETCH_TIMEOUT_MS = 10_000;

/**
 * The person a Cloudflare Access token names, checked against the team's keys at
 * `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`, kept in memory and fetched again for a key they do not
 * have, as after a rotation. Until the keys can be fetched, every request is refused. `fetchKeys` and `now` stand in
 * for the network and the clock in tests.
 */
export function accessIdentity(
	access: { team: string; aud: string },
	{
		fetchKeys = (url) => fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }),
		now = Date.now,
	}: { fetchKeys?: (url: string) => Promise<Response>; now?: () => number } = {},
): Identify {
	const issuer = `https://${access.team}.cloudflareaccess.com`;
	const certs = `${issuer}/cdn-cgi/access/certs`;
	let keys: HonoJsonWebKey[] = [];
	let fetchedAt = Number.NEGATIVE_INFINITY;
	let failedAt = Number.NEGATIVE_INFINITY;
	let fetching: Promise<void> | undefined;

	async function refresh(): Promise<void> {
		fetching ??= (async () => {
			try {
				const response = await fetchKeys(certs);
				const body = response.ok ? ((await response.json()) as { keys?: unknown }) : {};
				if (!Array.isArray(body.keys)) {
					throw new Error(`${certs} answered ${response.status} without keys`);
				}
				keys = body.keys as HonoJsonWebKey[];
				fetchedAt = now();
			} catch (error) {
				// The keys kept go on checking tokens; none at all refuse every request until a fetch works. Either way the
				// next try waits a little, so an outage at Access does not hold every request up on a fetch of its own.
				failedAt = now();
				console.error("fetching Cloudflare Access's keys failed", error);
			} finally {
				fetching = undefined;
			}
		})();
		await fetching;
	}

	/** The keys, fetched again when they are old, or when `kid` is not among them and they were not just fetched. */
	async function keysFor(kid: string): Promise<HonoJsonWebKey[]> {
		if (now() - failedAt < RETRY_MS) {
			return keys;
		}
		const age = now() - fetchedAt;
		const known = keys.some((key) => key.kid === kid);
		if (age >= KEYS_TTL_MS || (!known && age >= REFETCH_MS)) {
			await refresh();
		}
		return keys;
	}

	return async (request) => {
		const token = request.headers.get(TOKEN_HEADER);
		if (token === null || token === "") {
			return undefined;
		}
		try {
			const { header } = Jwt.decode(token);
			const payload = await Jwt.verifyWithJwks(token, {
				keys: await keysFor(header.kid ?? ""),
				allowedAlgorithms: ["RS256"],
				// The times are checked below, on `now`: a token must say when it expires, and may start a little early.
				verification: { iss: issuer, aud: access.aud, exp: false, nbf: false, iat: false },
			});
			const seconds = now() / 1000;
			if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= seconds) {
				return undefined;
			}
			if (typeof payload.nbf === "number" && payload.nbf > seconds + LEEWAY_S) {
				return undefined;
			}
			const email = payload.email;
			return typeof email === "string" && email.includes("@") ? email.toLowerCase() : undefined;
		} catch {
			return undefined;
		}
	};
}

/** A host that names a local person: `marie.localhost`. */
const LOCAL_PERSON = /^([a-z0-9-]{1,40})\.localhost$/i;

/** Every request is `owner`'s, but on `<name>.localhost`, which is `<name>@localhost`'s. */
export function localIdentity(owner: string): Identify {
	return async (request) => {
		const match = LOCAL_PERSON.exec(new URL(request.url).hostname);
		return match?.[1] === undefined ? owner : `${match[1].toLowerCase()}@localhost`;
	};
}
