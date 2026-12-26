// How the server of a connector in the catalog is reached: through `publicFetch` (`address.ts`), its requests with the
// key the owner typed, or, for one each person's, with their own key, read again at each request (`keyedFetch`), or
// their sign-in (`signin.ts`). A person's key that its server refuses is checked once more on a connection of its own,
// and forgotten when it is refused there too. This is the only module that opens a connector's sealed key.

import type { ConversationId } from "@earendil-works/pi-durable";
import type { McpFetch } from "@earendil-works/pi-mcp";
import { publicFetch } from "../../shared/address.ts";
import { readMcpServer } from "../../shared/mcp.ts";
import { keyedFetch, PersonalKeyError, type RequestKey } from "../../shared/mcp-auth.ts";
import { type McpConnection, type McpServerOptions, within } from "../../shared/mcp-connection.ts";
import { type Sealed, type Sealer, sameSealed } from "../../shared/seal.ts";
import { keyPurpose, personalKeyPurpose, personalKeyValue } from "./catalog-keys.ts";
import type { ReadAs } from "./catalog-listing.ts";
import { type CatalogEntry, CatalogError, type CatalogKey, type PersonalKey } from "./catalog-model.ts";
import type { SignIns } from "./signin.ts";

/**
 * How long checking a person's key that its server refused may take (`refuses`): past it, the key is kept. Well within
 * a connection's own time to connect, since the refused request may be its handshake's.
 */
const KEY_CHECK_MS = 5_000;

/** What reaching a server works with: the seal, the way out, and what each person's connection holds. */
export type AccessDeps = {
	sealer?: Sealer;
	/** The connection to use for a catalog address instead of the network, as the faux server's (`dev-mcp.ts`). */
	connectionFor?(address: string): (() => Promise<McpConnection>) | undefined;
	/**
	 * How requests to a catalog address leave instead of `publicFetch`, as to the faux server that takes each person's
	 * key (`dev-mcp.ts`): the headers go with them, which a connection (`connectionFor`) never sees.
	 */
	fetchFor?(address: string): McpFetch | undefined;
	/** The sign-ins of the connectors each person signs in to (`signin.ts`), made once the Harness is open. */
	signIns(): SignIns;
	/**
	 * The key `person` typed for connector `connector`, sealed, when their connection to it is one; read at each request.
	 */
	personalKeyOf(person: string, connector: string): Promise<Sealed | undefined>;
	/**
	 * Forget `sealed`, the key `person` typed for connector `connector`, which its server refused, on a connection of its
	 * own too, while it is still their connection to it; returns whether they are still connected to it
	 * (`forgetPersonalKey` in `connector-model.ts`).
	 */
	forgetPersonalKey(person: string, connector: string, sealed: Sealed): Promise<boolean>;
	/** How long checking a person's key that its server refused may take; KEY_CHECK_MS without it. */
	keyCheckMs?: number;
	/**
	 * Whether `person` is connected to connector `connector` now, with their key or a sign-in's token; read at each call.
	 */
	isConnected(person: string, connector: string): Promise<boolean>;
	/**
	 * Whose sign-in or key a call of conversation `id` carries: its owner's while it is private; none once it is
	 * shared, since nobody connects for another person.
	 */
	personOf(id: ConversationId): Promise<string | undefined>;
};

/** What the model reads when a connector each person's is called in a shared conversation. */
const SHARED_REFUSED =
	"This connector acts as one person, with their own sign-in or key, so it is not used in a shared conversation.";

/**
 * What the model reads when a connector each person's is called as a person not connected to it now: they never
 * connected it or disconnected, or their sign-in was never finished or has ended.
 */
const NOT_CONNECTED =
	"The person is not connected to this connector right now, so the call was not made. Tell them they can connect it in Settings, Connectors, then try again.";

/** How servers are reached, with `entryOf` the catalog's entry now. */
export function connectorAccess(deps: AccessDeps & { entryOf(id: string): CatalogEntry | undefined }) {
	const { entryOf } = deps;
	/** The checks of a person's key under way, by connector and person (`forgetRefused`). */
	const checking = new Map<string, Promise<boolean>>();

	/** `sealed`, a key for connector `id`, opened; `undefined` when it does not open, which the log says. */
	function opened(sealed: Sealed, id: string): string | undefined {
		const value = deps.sealer?.open(sealed, keyPurpose(id));
		if (value === undefined) {
			console.error(`the key typed for the ${id} connector does not open with CONNECTOR_KEY; it is left out`);
		}
		return value;
	}

	/** Catalog connector `id`'s key, as the header it goes in. */
	function headersOf(key: CatalogKey | undefined, id: string): Record<string, string> {
		const value = key === undefined ? undefined : opened(key.sealed, id);
		return key === undefined || value === undefined ? {} : { [key.header]: value };
	}

	/** Whether `sealed`, a key for connector `id`, opens. */
	const opens = (sealed: Sealed, id: string) => deps.sealer?.open(sealed, keyPurpose(id)) !== undefined;

	/** Server options for catalog connector `id` at `address`: through `publicFetch`, with its key opened. */
	function optionsOf(id: string, address: string, key: CatalogKey | undefined): McpServerOptions {
		const connect = deps.connectionFor?.(address);
		return {
			name: id,
			url: address,
			headers: headersOf(key, id),
			fetch: deps.fetchFor?.(address) ?? publicFetch,
			...(connect === undefined ? {} : { connect }),
		};
	}

	/**
	 * Server options for connector `id` at `address` with a person's own key: `personalKey`'s header carries what `key`
	 * gives, read again at each request. Never through a connection that skips the headers (`connectionFor`).
	 */
	function keyedOptions(
		id: string,
		address: string,
		personalKey: PersonalKey,
		key: () => Promise<RequestKey | undefined>,
	): McpServerOptions {
		const { connect: _connect, fetch: send = publicFetch, ...options } = optionsOf(id, address, undefined);
		return {
			...options,
			fetch: keyedFetch(send, personalKey.header, async () => {
				const sent = await key();
				return sent === undefined ? undefined : { ...sent, value: personalKeyValue(personalKey, sent.value) };
			}),
		};
	}

	/**
	 * The key `person` keeps for connector `id` at `address`, opened, with how to forget it once its server refuses it;
	 * `undefined` for none, or one that does not open, which the log says.
	 */
	async function personalKey(
		person: string,
		id: string,
		address: string,
		keyed: PersonalKey,
	): Promise<RequestKey | undefined> {
		const sealed = await deps.personalKeyOf(person, id);
		if (sealed === undefined) {
			return undefined;
		}
		const value = deps.sealer?.open(sealed, personalKeyPurpose(id, person));
		if (value === undefined) {
			console.error(`a key typed for the ${id} connector does not open with CONNECTOR_KEY; its calls are refused`);
			return undefined;
		}
		const refused = () => refuses(person, id, address, keyed, sealed, value);
		return { value, forget: () => forgetRefused(person, id, sealed, refused) };
	}

	/**
	 * Forget `sealed`, the key `person` keeps for connector `id`, which its server refused, if `refused` finds it refused
	 * on a connection of its own too, while it is still their connection; returns whether they are still connected. Their
	 * refusals at the same time share one check: one of a key typed meanwhile reads it kept, and its next call checks it.
	 */
	function forgetRefused(
		person: string,
		id: string,
		sealed: Sealed,
		refused: () => Promise<boolean>,
	): Promise<boolean> {
		const at = JSON.stringify([id, person]);
		const under = checking.get(at);
		if (under !== undefined) {
			return under;
		}
		const held = (async () => {
			if (!(await refused())) {
				return true;
			}
			return deps.forgetPersonalKey(person, id, sealed).catch((error: unknown) => {
				// Not forgotten: it is still their connection, which Settings shows.
				console.error(`forgetting a key the ${id} connector refused failed`, error);
				return true;
			});
		})();
		checking.set(at, held);
		void held.finally(() => checking.delete(at));
		return held;
	}

	/**
	 * Whether the server at `address` refuses `value`, the key `person` keeps for connector `id`, sealed as `sealed`,
	 * with a 401, read once on a connection of its own, as when they typed it (`readOptions`). Not when it lists its
	 * tools, nor when it answers with a 403, which a firewall or a rate limit may, fails any other way, or takes longer
	 * than KEY_CHECK_MS: it may well take the key later. Once this is over, or the key is not their connection any more,
	 * it sends nothing more; in the second case `forgetPersonalKey` says whether they are still connected.
	 */
	async function refuses(
		person: string,
		id: string,
		address: string,
		keyed: PersonalKey,
		sealed: Sealed,
		value: string,
	): Promise<boolean> {
		const ms = deps.keyCheckMs ?? KEY_CHECK_MS;
		let over = false;
		const options = keyedOptions(id, address, keyed, async () => {
			const kept = await deps.personalKeyOf(person, id);
			return !over && kept !== undefined && sameSealed(kept, sealed) ? { value } : undefined;
		});
		try {
			await within(readMcpServer(options), ms, `checking a key of the ${id} connector`);
			return false;
		} catch (error) {
			return error instanceof PersonalKeyError && (error.status === 401 || error.outcome === "gone");
		} finally {
			over = true;
		}
	}

	/**
	 * Server options for connector `entry`, each person's, as `person`, by what their connection to it holds: their key,
	 * when it is one or the connector takes no sign-in, else their sign-in. One or the other, never both.
	 */
	async function personalOptions(
		entry: Pick<CatalogEntry, "id" | "address" | "signIn" | "personalKey">,
		person: string,
	): Promise<McpServerOptions> {
		const { id, address, personalKey: keyed } = entry;
		if (keyed !== undefined && (entry.signIn === undefined || (await deps.personalKeyOf(person, id)) !== undefined)) {
			return keyedOptions(id, address, keyed, () => personalKey(person, id, address, keyed));
		}
		return signedInOptions(id, address, { person });
	}

	/** Server options to read the server at `address` once for connector `id`, as `as` says. */
	async function readOptions(address: string, as: ReadAs, id: string): Promise<McpServerOptions> {
		// A key typed is no one's connection yet: one the server refuses ends nothing, so it is never checked again.
		if ("typed" in as) {
			const { value, ...keyed } = as.typed;
			return keyedOptions(id, address, keyed, async () => ({ value }));
		}
		if ("own" in as) {
			const entry = entryOf(id);
			if (entry === undefined) {
				throw new CatalogError("gone");
			}
			return personalOptions(entry, as.own);
		}
		return "signIn" in as ? signedInOptions(id, address, as.signIn) : optionsOf(id, address, as.key);
	}

	/**
	 * The person whose connection a call of conversation `id` to connector `connector`, each person's, carries; else the
	 * sentence the model reads, before any request: nobody's in a shared conversation, and nothing for a person not
	 * connected to it now, whose call would reach the server with no key or token.
	 */
	async function connectedPersonOf(connector: string, id: ConversationId): Promise<string | { refused: string }> {
		const person = await deps.personOf(id);
		if (person === undefined) {
			return { refused: SHARED_REFUSED };
		}
		return (await deps.isConnected(person, connector)) ? person : { refused: NOT_CONNECTED };
	}

	/** Server options for connector `id` at `address` as a person who signed in to it, with their sign-in. */
	async function signedInOptions(
		id: string,
		address: string,
		as: { person: string; review?: string },
	): Promise<McpServerOptions> {
		const target = { connector: id, ...as };
		return { ...optionsOf(id, address, undefined), authProvider: await deps.signIns().authProvider(target) };
	}

	return { opened, opens, optionsOf, personalOptions, readOptions, connectedPersonOf };
}
