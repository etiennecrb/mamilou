// Signing in as a person, to a connector the owner added that takes each person's sign-in (`catalog.ts`). A person
// connects once, in Settings, and from then on that connector's calls in their private conversations carry their own
// token (`personalMcpServer` in `mcp.ts`).
//
// The flow is OAuth's, with PKCE, through pi-mcp's client: Mamilou reads the server's metadata and builds the address
// of its sign-in, with a state bound to the person; the browser goes there and comes back to GET
// /settings/connectors/callback, behind Access, so Mamilou knows who it is; the state must be that person's, unused
// and less than ten minutes old; Mamilou exchanges the code and keeps what the sign-in gave. The callback signs nobody
// in to Mamilou: Access says who every request is.
//
// What a sign-in keeps (its tokens, its PKCE verifier, the server's metadata) lives in `connectors.credentials`
// (`SignInsDoc`), per person and connector, sealed with CONNECTOR_KEY (`seal.ts`): a backup alone cannot act for
// anyone. This module writes the sign-ins there, and `cliquet-tokens.ts` the Cliquet tokens; the same slot holds
// instead a key a person typed for a connector that takes one (`keepPersonalKey`), which a sign-in begun replaces, and
// which this module never reads as a sign-in. A sign-in's token goes only to the connector's host and to the
// authorization server that host names, both public https, with redirects refused (`publicFetch`), never to the model,
// a page or the log. A token refused with a 401 is renewed once for every call waiting on it (`renew`), and what comes
// of it changes only the sign-in it renews, not one made meanwhile; a refused token that nothing can renew ends the
// sign-in (`end`): its tokens are let go, the call fails with a sentence the model reads (`SIGN_IN_ENDED`), and
// Settings shows Connect again. A call refused while the sign-in still holds fails with another, which says to try
// again (`SignInHeldError`).
//
// The owner's own sign-in, made to read a server at its review, is kept as theirs from the start; the client Mamilou
// registered then is handed to the review (`registeredOf`), and is the connector's once they confirm it.

import type { Context } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import type { AuthProvider, McpFetch, UnauthorizedContext } from "@earendil-works/pi-mcp";
import {
	adaptOAuthProvider,
	authorizeMcp,
	McpOAuthAuthorizationRequiredError,
	McpOAuthProvider,
	type McpOAuthState,
	type McpOAuthStateStore,
	type OAuthClientInformationMixed,
	parseWwwAuthenticate,
} from "@earendil-works/pi-mcp/oauth";
import { assistantName } from "../../i18n.ts";
import { SignInHeldError } from "../../shared/mcp-auth.ts";
import type { Sealed, Sealer } from "../../shared/seal.ts";
import { plain } from "../../shared/stored.ts";
import { signInPurpose } from "./catalog-keys.ts";
import { Catalog, CatalogError, type CatalogProblem, type CatalogState, type SignInClient } from "./catalog-model.ts";
import { type Connection, SignInsDoc } from "./connector-model.ts";

/** How long a sign-in under way may take before its state is refused. */
const PENDING_MS = 10 * 60_000;
/** How long the requests of a sign-in may take, and each one of a renewal: the metadata, the client, the tokens. */
export const FLOW_TIMEOUT_MS = 20_000;

/** Whose sign-in, for which connector, and the review it reads a server for, when it does. */
export type SignInTarget = { person: string; connector: string; review?: string };

/** Where a sign-in is made: the server's address, and the client Mamilou is there. */
type SignInServer = { address: string; client: SignInClient };

/** The sign-ins under way, as `connectors.credentials` keeps them. */
type Pending = Record<string, { person: string; connector: string; review?: string; verifier: Sealed; at: number }>;

/** What the sign-in works with. */
type SignInDeps = {
	harness: Harness;
	context: Context;
	sealer?: Sealer;
	/** The app's own address (APP_URL), where the browser comes back. */
	appUrl?: string;
	now: () => number;
	/** How requests to the server and its authorization server leave: `publicFetch`, or the faux server's. */
	fetchFor(address: string): McpFetch;
};

/**
 * The state of `person`'s sign-in to `connector`, opened; `undefined` when there is none, it does not open, or their
 * connection is a key they typed.
 */
function keptState(
	kept: { sealed: Sealed; key?: true } | undefined,
	seal: Sealer,
	person: string,
	connector: string,
): McpOAuthState | undefined {
	const opened =
		kept === undefined || kept.key === true ? undefined : seal.open(kept.sealed, signInPurpose(connector, person));
	return opened === undefined ? undefined : (JSON.parse(opened) as McpOAuthState);
}

/** What pi-mcp's flow throws for a server that cannot sign in, as the refusal the page shows. */
function refused(error: unknown, what: string): CatalogError {
	if (error instanceof CatalogError) {
		return error;
	}
	console.error(`${what} failed`, error);
	return new CatalogError("signInRefused");
}

/** The sign-ins of the connectors that take one. */
export function signIns(deps: SignInDeps) {
	const { harness, context, sealer, appUrl, now } = deps;
	const redirectUrl = appUrl === undefined ? undefined : `${appUrl}/settings/connectors/callback`;

	/** The renewals under way: a refresh token is good once, so all of a person's connections to a server share one. */
	const renewing = new Map<string, Promise<void>>();

	/** What keeps sign-ins from being made, or `undefined` when they can be: CONNECTOR_KEY and APP_URL are set. */
	function problem(): CatalogProblem | undefined {
		if (sealer === undefined) {
			return "noConnectorKey";
		}
		return redirectUrl === undefined ? "noAppUrl" : undefined;
	}

	/** What the sign-in needs, or the CatalogError that says what is missing. */
	function ready(): { sealer: Sealer; redirectUrl: string } {
		const missing = problem();
		if (missing !== undefined || sealer === undefined || redirectUrl === undefined) {
			throw new CatalogError(missing ?? "noConnectorKey");
		}
		return { sealer, redirectUrl };
	}

	/** Where `target` signs in: its review's server while the owner reads it, else its connector's; none once gone. */
	function serverIn(catalog: CatalogState | undefined, target: SignInTarget): SignInServer | undefined {
		const record = target.review === undefined ? catalog?.entries[target.connector] : catalog?.reviews[target.review];
		return record?.signIn === undefined ? undefined : { address: record.address, client: record.signIn };
	}

	/**
	 * The store pi-mcp's provider keeps `target`'s sign-in in: their sealed state, with the connector's registered client
	 * when theirs has none. A state is opened once while it stays the same: pi-mcp reads it for every request. Only a
	 * sign-in under way saves here, starting a person's record or replacing a key they typed, and only while what it is
	 * for is still there; a call's renewal has its own way (`renew`).
	 */
	function storeOf(target: SignInTarget, { address: serverUrl, client }: SignInServer): McpOAuthStateStore {
		const { sealer: seal } = ready();
		const purpose = signInPurpose(target.connector, target.person);
		let last: { sealed: string; state: McpOAuthState | undefined } | undefined;
		return {
			async load() {
				const kept = (await harness.snapshot(SignInsDoc, context))?.people[target.person]?.[target.connector];
				if (kept === undefined || last?.sealed !== kept.sealed.data) {
					last = { sealed: kept?.sealed.data ?? "", state: keptState(kept, seal, target.person, target.connector) };
				}
				const state = last.state;
				if (state?.clientInformation !== undefined || client.registered === undefined) {
					return state;
				}
				// The client registered when the owner read the server: everyone's, until a person's own replaces it.
				const registered = seal.open(client.registered, signInPurpose(target.connector));
				return registered === undefined
					? state
					: { ...(state ?? { serverUrl }), clientInformation: JSON.parse(registered) as OAuthClientInformationMixed };
			},
			async save(state) {
				await harness.commit(async (tx) => {
					if (serverIn(await tx.doc(Catalog), target) === undefined) {
						throw new CatalogError("gone");
					}
					const doc = await tx.doc(SignInsDoc);
					doc.people[target.person] = {
						...doc.people[target.person],
						[target.connector]: {
							sealed: seal.seal(JSON.stringify(state), purpose),
							connected: state.tokens !== undefined,
						},
					};
				}, context);
			},
		};
	}

	/** pi-mcp's provider of `target`'s sign-in to a server, kept in `store`; the sign-in's page goes to `onRedirect`. */
	function providerOf(
		target: SignInTarget,
		{ address: serverUrl, client }: SignInServer,
		store: McpOAuthStateStore,
		onRedirect: (url: URL) => void = () => undefined,
	): McpOAuthProvider {
		const { sealer: seal, redirectUrl: back } = ready();
		const secret =
			client.clientSecret === undefined ? undefined : seal.open(client.clientSecret, signInPurpose(target.connector));
		return new McpOAuthProvider({
			serverUrl,
			redirectUrl: back,
			clientMetadata: { client_name: assistantName() },
			...(client.clientId === undefined ? {} : { clientId: client.clientId }),
			...(secret === undefined ? {} : { clientSecret: secret }),
			store,
			onRedirect,
		});
	}

	/** The pending sign-ins still recent, without `used`: the abandoned ones go at each begin and finish. */
	function fresh(pending: Pending, used?: string): Pending {
		return Object.fromEntries(
			Object.entries(plain(pending)).filter(([state, listed]) => state !== used && listed.at > now() - PENDING_MS),
		);
	}

	/** `value` sealed as `target`'s sign-in is. */
	function sealFor(value: string, target: SignInTarget): Sealed {
		return ready().sealer.seal(value, signInPurpose(target.connector, target.person));
	}

	/**
	 * Inside `tx`, `target`'s record and the token their sign-in holds: none once they disconnected, or typed a key; and
	 * another than the one a renewal was asked for once they signed in again.
	 */
	async function heldIn(tx: Tx, target: SignInTarget) {
		const kept = (await tx.doc(SignInsDoc)).people[target.person]?.[target.connector];
		return { kept, token: keptState(kept, ready().sealer, target.person, target.connector)?.tokens?.access_token };
	}

	/** Keep `renewed`, what renewing the token `refused` made of `target`'s sign-in, if that still holds `refused`. */
	async function keepRenewed(target: SignInTarget, refused: string | undefined, renewed: McpOAuthState): Promise<void> {
		await harness.commit(async (tx) => {
			const { kept, token } = await heldIn(tx, target);
			if (kept !== undefined && token !== undefined && token === refused) {
				kept.sealed = sealFor(JSON.stringify(renewed), target);
			}
		}, context);
	}

	/**
	 * End `target`'s sign-in, once the server refused its token `refused` at a call and nothing can renew it: it keeps
	 * its client and the server's metadata, but no token, nor the state and verifier the call's flow left, since a call
	 * never starts a sign-in; and it reads as not connected, so Settings offers Connect again and their next call is
	 * refused before any request. `left` is what the renewal left of it: a refresh token still there means one that
	 * failed for now, which the next call asks again. Returns whether their sign-in still holds.
	 */
	async function end(target: SignInTarget, refused: string | undefined, left: McpOAuthState): Promise<boolean> {
		return harness.commit(async (tx) => {
			const { kept, token } = await heldIn(tx, target);
			const ends = token !== undefined && token === refused && left.tokens?.refresh_token === undefined;
			if (kept === undefined || !ends) {
				return token !== undefined;
			}
			const { tokens: _tokens, tokensExpireAt: _expiry, oauthState: _state, codeVerifier: _verifier, ...ended } = left;
			kept.sealed = sealFor(JSON.stringify(ended), target);
			kept.connected = false;
			return false;
		}, context);
	}

	/**
	 * Renew `target`'s token at `server`, which a call heard is refused. It works on a copy of their sign-in, since the
	 * authorization server takes its time: what comes of it is kept only if they neither disconnected nor signed in again
	 * meanwhile. A token that nothing can renew ends their sign-in (`end`); not one short of a scope, which still works
	 * for their other tools. A call refused while their sign-in still holds throws a SignInHeldError, not one that says
	 * it ended.
	 */
	async function renew(target: SignInTarget, server: SignInServer, unauthorized: UnauthorizedContext): Promise<void> {
		let copy: McpOAuthState = (await storeOf(target, server).load()) ?? { serverUrl: server.address };
		const onCopy: McpOAuthStateStore = {
			load: () => copy,
			save(state) {
				copy = state;
			},
		};
		try {
			await adaptOAuthProvider(providerOf(target, server, onCopy)).onUnauthorized?.({
				...unauthorized,
				// Every call of theirs waits for it: an authorization server that never answers is given up.
				fetch: (input, init) => unauthorized.fetch(input, { ...init, signal: AbortSignal.timeout(FLOW_TIMEOUT_MS) }),
			});
		} catch (error) {
			// A server that forgot the app's client leaves no token to renew with either, when it registers no other.
			const lost = error instanceof McpOAuthAuthorizationRequiredError || copy.tokens === undefined;
			if (!lost) {
				throw error;
			}
			const challenge = parseWwwAuthenticate(unauthorized.response.headers.get("www-authenticate"));
			const held =
				challenge.error === "insufficient_scope" ||
				(await end(target, unauthorized.token, copy).catch((failure) => {
					// Not known to hold: the call fails as pi-mcp failed it.
					console.error(`ending a sign-in to the ${target.connector} connector failed`, failure);
					return false;
				}));
			throw held ? new SignInHeldError() : error;
		}
		await keepRenewed(target, unauthorized.token, copy);
	}

	/** The client the owner typed for `target`'s connector, its secret opened: no sign-in keeps it (`providerOf`). */
	async function typedClient(target: SignInTarget): Promise<{ id?: string; secret?: string }> {
		const client = serverIn(await harness.snapshot(Catalog, context), target)?.client;
		const secret =
			client?.clientSecret === undefined
				? undefined
				: sealer?.open(client.clientSecret, signInPurpose(target.connector));
		return {
			...(client?.clientId === undefined ? {} : { id: client.clientId }),
			...(secret === undefined ? {} : { secret }),
		};
	}

	/** Where `target` signs in, or a CatalogError when the connector or review is gone. */
	async function found(target: SignInTarget): Promise<SignInServer> {
		const server = serverIn(await harness.snapshot(Catalog, context), target);
		if (server === undefined) {
			throw new CatalogError("gone");
		}
		return server;
	}

	/**
	 * Revoke at its server the token of `kept`, the sign-in `person` had to `connector`, which a commit just forgot: the
	 * refresh token, else the access token, where the server names a revocation endpoint. A key they typed has nothing
	 * to revoke. It never throws: a server that fails, refuses or does not answer in FLOW_TIMEOUT_MS is only logged,
	 * and the token goes nowhere but in that one request.
	 */
	async function revoke(
		person: string,
		connector: string,
		kept: { sealed: Sealed; key?: true } | undefined,
	): Promise<void> {
		let state: McpOAuthState | undefined;
		try {
			state = sealer === undefined ? undefined : keptState(kept, sealer, person, connector);
		} catch {
			// Not the error: it may quote what was sealed.
			console.error(`revoking a sign-in to the ${connector} connector failed: what was kept of it does not read`);
		}
		const revocation = state?.discovery?.authorizationServerMetadata?.revocation_endpoint;
		const token = state?.tokens?.refresh_token ?? state?.tokens?.access_token;
		if (typeof revocation !== "string" || token === undefined || state === undefined) {
			return;
		}
		try {
			const typed = await typedClient({ person, connector });
			const clientId = state.clientInformation?.client_id ?? typed.id;
			const secret = state.clientInformation?.client_secret ?? typed.secret;
			// The server revokes a token for the client it gave it to, which names itself, and authenticates when it is
			// confidential, or the server refuses to revoke.
			const body = new URLSearchParams({
				token,
				...(clientId === undefined ? {} : { client_id: clientId }),
				...(secret === undefined ? {} : { client_secret: secret }),
			});
			const response = await deps.fetchFor(state.serverUrl)(revocation, {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: body.toString(),
				signal: AbortSignal.timeout(FLOW_TIMEOUT_MS),
			});
			await response.body?.cancel().catch(() => undefined);
			if (!response.ok) {
				console.error(`revoking a sign-in to the ${connector} connector failed: HTTP ${response.status}`);
			}
		} catch (error) {
			console.error(`revoking a sign-in to the ${connector} connector failed`, error);
		}
	}

	return {
		problem,

		/**
		 * Start `target`'s sign-in: the address of the server's sign-in page the browser goes to, with a new state bound to
		 * them.
		 */
		async begin(target: SignInTarget): Promise<URL> {
			// What is missing first: no CONNECTOR_KEY or APP_URL says so, whatever the connector.
			ready();
			const server = await found(target);
			// A new state and verifier each time: an old page's state is never taken.
			const store = storeOf(target, server);
			const before = await store.load();
			if (before !== undefined) {
				const { oauthState: _state, codeVerifier: _verifier, ...rest } = before;
				await store.save(rest);
			}
			let address: URL | undefined;
			const provider = providerOf(target, server, store, (url) => {
				address = url;
			});
			try {
				await authorizeMcp(provider, {
					serverUrl: server.address,
					skipRefresh: true,
					fetch: deps.fetchFor(server.address),
					signal: AbortSignal.timeout(FLOW_TIMEOUT_MS),
				});
			} catch (error) {
				throw refused(error, `starting a sign-in to the ${target.connector} connector`);
			}
			if (address === undefined) {
				throw new CatalogError("signInRefused");
			}
			const state = await provider.state();
			// Its verifier goes with its state: another sign-in started meanwhile cannot replace it.
			const verifier = sealFor(await provider.codeVerifier(), target);
			await harness.commit(async (tx) => {
				const doc = await tx.doc(SignInsDoc);
				doc.pending = { ...fresh(doc.pending), [state]: { ...target, verifier, at: now() } };
			}, context);
			return address;
		},

		/**
		 * The browser came back with `code` for `state`: the sign-in is `person`'s only if the state is theirs, unused
		 * and recent. Exchanges the code and keeps what it gave. Returns whose sign-in it was, for which connector.
		 */
		async finish(person: string, answer: { state: string; code: string; iss?: string }): Promise<SignInTarget> {
			// Before the state is used up: a sign-in that cannot be made leaves it for nobody.
			ready();
			const target = await harness.commit(async (tx) => {
				const doc = await tx.doc(SignInsDoc);
				const pending = doc.pending[answer.state];
				// Used once, whoever sent it; and the ones abandoned meanwhile go.
				doc.pending = fresh(doc.pending, answer.state);
				return pending !== undefined && pending.person === person && pending.at > now() - PENDING_MS
					? plain(pending)
					: undefined;
			}, context);
			if (target === undefined) {
				throw new CatalogError("gone");
			}
			const { at: _at, verifier, ...signed } = target;
			const server = await found(signed);
			// The verifier this state was started with, whatever started since.
			const store = storeOf(signed, server);
			const opened = ready().sealer.open(verifier, signInPurpose(signed.connector, signed.person));
			const kept = await store.load();
			if (opened === undefined || kept === undefined) {
				throw new CatalogError("gone");
			}
			await store.save({ ...kept, codeVerifier: opened, oauthState: answer.state });
			let result: string;
			try {
				result = await authorizeMcp(providerOf(signed, server, store), {
					serverUrl: server.address,
					authorizationCode: answer.code,
					...(answer.iss === undefined ? {} : { iss: answer.iss }),
					fetch: deps.fetchFor(server.address),
					signal: AbortSignal.timeout(FLOW_TIMEOUT_MS),
				});
			} catch (error) {
				throw refused(error, `finishing a sign-in to the ${signed.connector} connector`);
			}
			if (result !== "AUTHORIZED") {
				throw new CatalogError("signInRefused");
			}
			return signed;
		},

		/** The transport's auth of `target`'s calls to their connector's server: their token, renewed once refused. */
		async authProvider(target: SignInTarget): Promise<AuthProvider> {
			const server = await found(target);
			const provider = providerOf(target, server, storeOf(target, server));
			return {
				token: async () => (await provider.tokens())?.access_token,
				onUnauthorized(unauthorized) {
					const key = JSON.stringify([target.person, target.connector, unauthorized.token]);
					const renewal = renewing.get(key) ?? renew(target, server, unauthorized).finally(() => renewing.delete(key));
					renewing.set(key, renewal);
					return renewal;
				},
			};
		},

		/**
		 * The client Mamilou registered when the owner signed in to read a review's server, sealed for the connector: it
		 * is everyone's once they confirm it.
		 */
		async registeredOf(target: SignInTarget): Promise<Sealed | undefined> {
			const { sealer: seal } = ready();
			const kept = (await harness.snapshot(SignInsDoc, context))?.people[target.person]?.[target.connector];
			const information = keptState(kept, seal, target.person, target.connector)?.clientInformation;
			return information === undefined
				? undefined
				: seal.seal(JSON.stringify(information), signInPurpose(target.connector));
		},

		/** Inside `tx`, forget everyone's sign-in to connector `id`, and the ones under way: it was removed. */
		async forget(tx: Tx, id: string): Promise<void> {
			const doc = await tx.doc(SignInsDoc);
			for (const theirs of Object.values(doc.people)) {
				delete theirs[id];
			}
			for (const [state, pending] of Object.entries(doc.pending)) {
				if (pending.connector === id) {
					delete doc.pending[state];
				}
			}
		},

		/**
		 * Forget `person`'s connection to `connector`, and revoke a sign-in's token at the server when the server offers
		 * that; a key they typed has nothing to revoke.
		 */
		async disconnect(person: string, connector: string): Promise<void> {
			const kept = await harness.commit(async (tx) => {
				const theirs = (await tx.doc(SignInsDoc)).people[person];
				const had = theirs?.[connector];
				if (theirs === undefined || had === undefined) {
					return undefined;
				}
				delete theirs[connector];
				return plain(had);
			}, context);
			await revoke(person, connector, kept);
		},

		/**
		 * Once the commit that forgot everything `person` connected is stored (`forgetConnectionsOf` in
		 * `connector-model.ts`, which gives `forgotten`): revoke each sign-in's token at its server, all at once, as a
		 * disconnect does. It never throws, and takes FLOW_TIMEOUT_MS at most. Their removal calls it (`removal.ts`).
		 */
		async revokeForgotten(person: string, forgotten: Readonly<Record<string, Connection>>): Promise<void> {
			await Promise.all(Object.entries(forgotten).map(([connector, kept]) => revoke(person, connector, kept)));
		},
	};
}

export type SignIns = ReturnType<typeof signIns>;
