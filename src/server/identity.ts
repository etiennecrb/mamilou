// Who a request is from, by address (`agent/people.ts`), as SIGN_IN picks it (`config.ts`).
//
// Behind Cloudflare Access, the person its signed token names: Access puts the token in `Cf-Access-Jwt-Assertion` on
// every request it lets through, signed with the team's key, and this checks the signature, the issuer (the team), the
// audience (the Access application's AUD tag) and the expiry, then takes the address from its `email` claim. A token
// without one, such as a service token's, names nobody. The unsigned `Cf-Access-Authenticated-User-Email` header is
// never read: on Fly the app listens on `0.0.0.0`, where another Machine on the organisation's private network can send
// any header it likes.
//
// Behind a proxy that signs people in (Tailscale Serve, Authelia, Authentik, oauth2-proxy), the address in the header
// it names them in, believed only when the connection itself comes from the proxy's address: the socket's peer, never
// `X-Forwarded-For` or any other header, which a client writes as it likes. Someone the proxy let in who is not the
// owner or in FAMILY is told so, since a tailnet or a proxy may let in more people than the family.
//
// Locally, every request is the owner's, as before Mamilou knew people, but on a host named `<name>.localhost`, which
// is the person `<name>@localhost`: two windows on two such names are two people, with no cookie for identity.
// Reachability is then the only boundary: whoever reaches the app could be anyone.

import { type BlockList, isIP } from "node:net";
import { Jwt } from "hono/utils/jwt";
import type { HonoJsonWebKey } from "hono/utils/jwt/jws";
import { isEmailAddress } from "../config.ts";

/** Someone the sign-in names, by `address`, who is not in the family: refused with a page that says so. */
type Outsider = { outsider: string };

/**
 * The address a request comes from, given the address of the connection it came on (`peer`, when known); an
 * `Outsider`; or `undefined` when it names nobody: it is then refused.
 */
export type Identify = (request: Request, peer?: string) => Promise<string | Outsider | undefined>;

/** Where Access puts its token. */
const TOKEN_HEADER = "cf-access-jwt-assertion";
/** How long the team's keys are used before they are fetched again. Access rotates them every six weeks. */
const KEYS_TTL_MS = 60 * 60 * 1000;
/**
 * How soon after fetching them a token signed by an unknown key fetches them again: a forged `kid` costs one fetch a
 * minute.
 */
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
	const teamHost = `${access.team}.cloudflareaccess.com`;
	const certs = `https://${teamHost}/cdn-cgi/access/certs`;
	// A host's name is the same in any case, so ACCESS_TEAM is too.
	const issuer = new RegExp(`^https://${teamHost.replaceAll(".", "\\.")}$`, "i");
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

/**
 * The person a proxy names in `header`, when the connection comes from one of `trustedProxies`: an IPv4 address that
 * Node gives as IPv6 (`::ffff:10.0.0.1`) is checked as the IPv4 one. The address is lower-cased, as Access's is. The
 * owner and `family` are let in; anyone else is an `Outsider`.
 */
export function headerIdentity(
	{ header, trustedProxies, family }: { header: string; trustedProxies: BlockList; family: ReadonlySet<string> },
	owner: string,
): Identify {
	return async (request, peer) => {
		const version = peer === undefined ? 0 : isIP(peer);
		if (peer === undefined || version === 0 || !trustedProxies.check(peer, version === 4 ? "ipv4" : "ipv6")) {
			return undefined;
		}
		const address = request.headers.get(header)?.trim().toLowerCase();
		if (address === undefined || !isEmailAddress(address)) {
			return undefined;
		}
		return address === owner || family.has(address) ? address : { outsider: address };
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
