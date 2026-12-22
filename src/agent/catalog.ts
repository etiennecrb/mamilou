// The connectors' catalog, as the owner changes it: what they add, review, change and remove (`catalog-model.ts`).
//
// Adding a connector goes through a review. The app connects once and keeps what the server lists and says
// (`catalog-listing.ts`); the owner reads it, with a mode proposed for each tool, and confirms. What they saw is what
// is offered: the stored tools build the connector's extension (`storedMcpServer` in `mcp.ts`), and the server is
// never listed again until the owner reads it again, which shows what changed and is confirmed the same way. The
// family's apps are a built-in connector, whose tools follow the service (`apps-listing.ts`), never an entry here.
//
// A typed key is sealed with CONNECTOR_KEY (`seal.ts`) here, and only `connector-access.ts` opens it, to read a server
// for a review as to install it. A person's own key is sealed for them here too, once the server listed its tools with
// it (`saveKey`), and kept as their connection (`keepPersonalKey`); the owner's own, typed when they add a connector,
// is kept the same way, and goes with its review when it is never confirmed. The sealer and the server come in as deps.

import type { Context } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import { publicAddress } from "./address.ts";
import { HEADER, HEADER_VALUE, keyPurpose, personalKeyOf, personalKeyPurpose, signInPurpose } from "./catalog-keys.ts";
import { changesOf, reviewed } from "./catalog-listing.ts";
import {
	CALENDAR_ID_MAX,
	Catalog,
	CatalogError,
	type CatalogKey,
	type CatalogProblem,
	type CatalogState,
	CLIENT_MAX,
	CONNECTOR_LABEL_MAX,
	CONNECTOR_SENTENCE_MAX,
	entryOf,
	KEY_MAX,
	type Mode,
	type PersonalKey,
	type Review,
	type SignInClient,
	waitsForSignIn,
} from "./catalog-model.ts";
import { BUILT_IN_CONNECTORS, builtInServer, isPersonal, keepPersonalKey, takesKey } from "./connectors.ts";
import { type McpListing, PersonalKeyError, SignInHeldError } from "./mcp.ts";
import type { Sealed, Sealer } from "./seal.ts";
import { plain, visibleLine } from "./text.ts";

/** How long a review waits for the owner's answer before it is let go. */
const REVIEW_TTL_MS = 60 * 60_000;

/**
 * The ids a catalog connector cannot take: the built-in connectors' and their servers', the words that the owner's page
 * has where an id goes (`/connectors/reviews/…`, `/connectors/modes`, `connector-add`), and the one name in lower case
 * that every object already has.
 */
const RESERVED_IDS = new Set([
	...BUILT_IN_CONNECTORS.flatMap((connector) => [connector.id, builtInServer(connector) ?? connector.id]),
	"reviews",
	"modes",
	"add",
	"constructor",
]);

/** A new connector's id, from its label: lower-case letters and digits, unique among `taken`. */
function connectorId(label: string, taken: ReadonlySet<string>): string {
	const base =
		label
			.normalize("NFKD")
			.toLowerCase()
			.replace(/[^a-z0-9]/g, "")
			// Room for a number after it.
			.slice(0, 18) || "connector";
	for (let n = 1; ; n++) {
		const id = n === 1 ? base : `${base}${n}`;
		if (!taken.has(id) && !RESERVED_IDS.has(id)) {
			return id;
		}
	}
}

/**
 * What the owner types for a new connector. With none of `signIn` and `personalKey`, it is the family's, with the key
 * typed in `header`, or none. With either, it is each person's, and `key` is the owner's own.
 */
type ConnectorForm = {
	label: string;
	sentence: string;
	address: string;
	/** The header the family's key goes in, or, with `personalKey`, each person's. */
	header?: string;
	/** The family's key, or, for one each person's, the owner's own, which the server is read with. */
	key?: string;
	/** Each person signs in, rather than a key of the family's; with a client ID for a server that registers none. */
	signIn?: boolean;
	clientId?: string;
	clientSecret?: string;
	/**
	 * Each person types a key of their own, sent in `header` after `prefix`, such as `Bearer`; beside `signIn`, either
	 * way. The owner types theirs in `key`; with a sign-in too, they may type none and sign in instead.
	 */
	personalKey?: boolean;
	prefix?: string;
};

/**
 * How a server is read: with a key of the family's or none; as a person who signed in to it, the owner reading it for
 * its review (`review`); with a person's own key, just typed and not kept yet (`typed`); or as a person's connection to
 * catalog connector `id` as it is kept, their sign-in or their key (`own`).
 */
export type ReadAs =
	| { key?: CatalogKey }
	| { signIn: { person: string; review?: string } }
	| { typed: PersonalKey & { value: string } }
	| { own: string };

/** What the catalog works with: the open Harness, the sealer when CONNECTOR_KEY is set, and how a server is read. */
type CatalogDeps = {
	harness: Harness;
	context: Context;
	sealer?: Sealer;
	now: () => number;
	/**
	 * Connects to the server at `address` for connector `id`, as `as` says, once: what it lists and says. A person's
	 * own key that is gone or refused throws a PersonalKeyError; the one they keep is forgotten once the server refuses
	 * it with a 401 and on a connection of its own too.
	 */
	read(address: string, as: ReadAs, id: string): Promise<McpListing>;
	/** Whether a connector can take each person's sign-in: CONNECTOR_KEY and APP_URL are set, or what is missing. */
	signIn(): CatalogProblem | undefined;
	/** Mamilou's tidying of a connector's sentence, or `undefined` when she gave none. */
	tidy(label: string, sentence: string): Promise<string | undefined>;
	/** Whether `value` is a key built-in connector `id` takes: the family calendar's is a service account's JSON key. */
	validKey(id: string, value: string): boolean;
	/** Called after every change, outside the commit: the app installs and uninstalls what it now says. */
	changed(): Promise<void>;
	/** Inside `tx`, forget everyone's sign-in to connector `id` (`signin.ts`): it is removed, or was never kept. */
	forgetSignIns(tx: Tx, id: string): Promise<void>;
};

/** A label as the owner typed it, cleaned, or a CatalogError when it is empty or too long. */
function labelOf(text: string): string {
	const label = visibleLine(text).trim();
	if (label === "" || label.length > CONNECTOR_LABEL_MAX) {
		throw new CatalogError("noLabel");
	}
	return label;
}

/** A sentence as the owner typed it, cleaned, or a CatalogError when it is empty or too long. */
function sentenceOf(text: string): string {
	const sentence = visibleLine(text).trim();
	if (sentence === "" || sentence.length > CONNECTOR_SENTENCE_MAX) {
		throw new CatalogError("noSentence");
	}
	return sentence;
}

/** The owner's catalog: what they add, review, change and remove. Only the owner reaches it (`agent.as`). */
export function catalog(deps: CatalogDeps) {
	const { harness, context, sealer, now } = deps;

	/** The ids of the connectors being proposed, whose servers are read before their reviews are stored. */
	const proposing = new Set<string>();

	/** Reads the server, as a CatalogError when it cannot be reached or listed. */
	async function readServer(address: string, as: ReadAs, id: string) {
		try {
			return await deps.read(address, as, id);
		} catch (error) {
			if (error instanceof CatalogError) {
				throw error;
			}
			// Read with a sign-in that still holds, which the server refused all the same (its renewal failed for now,
			// say): they try again later, not connect it.
			if (error instanceof SignInHeldError) {
				throw new CatalogError("signInRefused");
			}
			// Read as the owner's own connection, a sign-in that ended, or none, or no key kept: they connect it in
			// Settings first. Read for a review, with the sign-in they just made for it: the server refused it.
			if (error instanceof McpOAuthAuthorizationRequiredError) {
				throw new CatalogError("signIn" in as ? "signInRefused" : "notConnected");
			}
			// A key typed, or the owner's own that the server refused on a connection of its own too, forgotten now: they type
			// it again. Their own that is kept, refused for this read only maybe: they try again later. None: they connect it
			// in Settings first.
			if (error instanceof PersonalKeyError) {
				const problems = { gone: "notConnected", refused: "keyRefused", held: "keyHeld" } as const;
				throw new CatalogError(problems[error.outcome]);
			}
			console.error(`reading the MCP server at ${new URL(address).host} for the catalog failed`, error);
			throw new CatalogError("unreachable");
		}
	}

	/**
	 * Store `review`, letting go of the ones that waited too long, with the owner's own connection made for one when no
	 * connector keeps it; and keep `ownKey`, the key the owner typed to read it, as their connection to it.
	 */
	async function keep(review: Review, ownKey?: Sealed): Promise<void> {
		await harness.commit(async (tx) => {
			const doc = await tx.doc(Catalog);
			for (const [id, listed] of Object.entries(doc.reviews)) {
				if (listed.at <= now() - REVIEW_TTL_MS) {
					delete doc.reviews[id];
					if (
						isPersonal(listed) &&
						!Object.hasOwn(doc.entries, listed.connector) &&
						listed.connector !== review.connector
					) {
						await deps.forgetSignIns(tx, listed.connector);
					}
				}
			}
			doc.reviews[review.id] = review;
			if (ownKey !== undefined) {
				await keepPersonalKey(tx, review.by, review.connector, ownKey);
			}
		}, context);
	}

	/** The client the owner typed for connector `id`, its secret sealed; none when they typed no ID. */
	function clientOf(id: string, clientId: string | undefined, secret: string | undefined): SignInClient {
		const typedId = clientId?.trim() ?? "";
		const typedSecret = secret?.trim() ?? "";
		if (typedId === "") {
			return {};
		}
		if (sealer === undefined) {
			throw new CatalogError("noConnectorKey");
		}
		if (typedId.length > CLIENT_MAX || typedSecret.length > CLIENT_MAX) {
			throw new CatalogError("badKey");
		}
		return {
			clientId: typedId,
			...(typedSecret === "" ? {} : { clientSecret: sealer.seal(typedSecret, signInPurpose(id)) }),
		};
	}

	/** What a review of a server each person signs in to starts with: its client, and no tool until the owner signs in. */
	function signInRead(id: string, form: ConnectorForm): Pick<Review, "signIn" | "tools"> {
		const missing = deps.signIn();
		if (missing !== undefined) {
			throw new CatalogError(missing);
		}
		// One each person signs in to takes no key of the family's.
		if ((form.key?.trim() ?? "") !== "") {
			throw new CatalogError("badKey");
		}
		return { signIn: clientOf(id, form.clientId, form.clientSecret), tools: [] };
	}

	/** What a review of a server with a key of the family's, or none, starts with: the key, and the server read with it. */
	async function keyRead(
		id: string,
		address: string,
		form: ConnectorForm,
	): Promise<Partial<Review> & Pick<Review, "tools">> {
		const key = sealedKey(id, form.header, form.key);
		const read = reviewed(await readServer(address, { ...(key === undefined ? {} : { key }) }, id), id);
		return { ...(key === undefined ? {} : { key }), ...read };
	}

	/**
	 * What a review of a server each person types a key for starts with: the header and word the owner named, and the
	 * server read with the owner's own key, which is kept as theirs (`ownKey`). With a sign-in too, the owner may type
	 * none: the review then waits for them to sign in, as one each person signs in to does.
	 */
	async function personalKeyRead(
		id: string,
		address: string,
		by: string,
		form: ConnectorForm,
	): Promise<{ read: Partial<Review> & Pick<Review, "tools">; ownKey?: Sealed }> {
		const personalKey = personalKeyOf(form.header, form.prefix);
		const signIn = form.signIn === true ? signInRead(id, { ...form, key: "" }) : undefined;
		const typed = (form.key ?? "").trim();
		if (typed === "") {
			if (signIn === undefined) {
				throw new CatalogError("badKey");
			}
			return { read: { personalKey, ...signIn } };
		}
		const value = checkedKey(personalKey.header, typed);
		const seal = sealing();
		const listing = await readServer(address, { typed: { ...personalKey, value } }, id);
		return {
			read: { personalKey, ...(signIn === undefined ? {} : { signIn: signIn.signIn }), ...reviewed(listing, id) },
			ownKey: seal.seal(value, personalKeyPurpose(id, by)),
		};
	}

	/** The sealer, or a CatalogError without CONNECTOR_KEY. */
	function sealing(): Sealer {
		if (sealer === undefined) {
			throw new CatalogError("noConnectorKey");
		}
		return sealer;
	}

	/** A key typed for header `header`, trimmed; a CatalogError for a header or a key that cannot be sent. */
	function checkedKey(header: string, typed: string): string {
		const value = typed.trim();
		if (!HEADER.test(header) || value.length > KEY_MAX || !HEADER_VALUE.test(value)) {
			throw new CatalogError("badKey");
		}
		return value;
	}

	/** A key typed with a header, checked and sealed for connector `id`; `undefined` for none. */
	function sealedKey(id: string, header: string | undefined, value: string | undefined): CatalogKey | undefined {
		const typed = value?.trim() ?? "";
		if (typed === "") {
			return undefined;
		}
		const name = header?.trim() ?? "";
		return { header: name, sealed: sealing().seal(checkedKey(name, typed), keyPurpose(id)) };
	}

	return {
		/** The catalog as it is: the connectors added, the built-in ones' choices, the modes, the reviews waiting. */
		async state(): Promise<CatalogState> {
			return (await harness.snapshot(Catalog, context)) ?? Catalog.definition.initial();
		},

		/** Whether keys can be typed: CONNECTOR_KEY is set. */
		sealing: sealer !== undefined,

		/**
		 * A new connector from the owner's form: its address checked, the server read with its key, and its review stored
		 * for the owner to confirm. Returns the review's id.
		 */
		async propose(by: string, form: ConnectorForm): Promise<string> {
			const label = labelOf(form.label);
			const sentence = sentenceOf(form.sentence);
			const address = publicAddress(form.address);
			if (typeof address === "string") {
				throw new CatalogError(address);
			}
			const state = await this.state();
			// Not one an entry, a review waiting or being made, or a connector removed has.
			const taken = [
				...Object.keys(state.entries),
				...Object.values(state.reviews).map((listed) => listed.connector),
				...(state.retired ?? []),
				...proposing,
			];
			const id = connectorId(label, new Set(taken));
			proposing.add(id);
			try {
				// Tidied while the server is read: the two wait on nothing of each other.
				const tidying = deps.tidy(label, sentence).catch(() => undefined);
				const { read, ownKey } =
					form.personalKey === true
						? await personalKeyRead(id, address.href, by, form)
						: { read: form.signIn === true ? signInRead(id, form) : await keyRead(id, address.href, form) };
				const tidied = await tidying;
				const review: Review = {
					id: crypto.randomUUID(),
					connector: id,
					label,
					sentence,
					...(tidied === undefined || tidied === sentence ? {} : { tidied }),
					address: address.href,
					...read,
					by,
					at: now(),
				};
				await keep(review, ownKey);
				return review.id;
			} finally {
				proposing.delete(id);
			}
		},

		/**
		 * Read connector `id` again, for a review of what changed: as the owner's own connection to it when it is each
		 * person's. Returns the review's id.
		 */
		async reread(by: string, id: string): Promise<string> {
			const entry = entryOf(await this.state(), id);
			if (entry === undefined) {
				throw new CatalogError("gone");
			}
			const as: ReadAs = isPersonal(entry) ? { own: by } : { ...(entry.key === undefined ? {} : { key: entry.key }) };
			const next = reviewed(await readServer(entry.address, as, id), id, entry.tools);
			const review: Review = {
				id: crypto.randomUUID(),
				connector: id,
				again: true,
				label: entry.label,
				sentence: entry.sentence,
				address: entry.address,
				...(entry.key === undefined ? {} : { key: plain(entry.key) }),
				...(entry.signIn === undefined ? {} : { signIn: plain(entry.signIn) }),
				...(entry.personalKey === undefined ? {} : { personalKey: plain(entry.personalKey) }),
				...next,
				changes: changesOf(entry, next),
				by,
				at: now(),
			};
			await keep(review);
			return review.id;
		},

		/** Review `id`, while it waits. */
		async review(id: string): Promise<Review | undefined> {
			const review = (await this.state()).reviews[id];
			return review !== undefined && review.at > now() - REVIEW_TTL_MS ? review : undefined;
		},

		/**
		 * Read review `id`'s server as its owner, who just signed in to it, with the client registered then
		 * (`registered`): its review then shows the tools.
		 */
		async readSignedIn(id: string, registered?: Sealed): Promise<void> {
			const review = await this.review(id);
			if (review?.signIn === undefined) {
				throw new CatalogError("gone");
			}
			const listing = await readServer(review.address, { signIn: { person: review.by, review: id } }, review.connector);
			const next = reviewed(listing, review.connector);
			await harness.commit(async (tx) => {
				const waiting = (await tx.doc(Catalog)).reviews[id];
				if (waiting?.signIn === undefined) {
					throw new CatalogError("gone");
				}
				waiting.tools = next.tools;
				if (next.guidance === undefined) {
					delete waiting.guidance;
				} else {
					waiting.guidance = next.guidance;
				}
				if (registered !== undefined && waiting.signIn.clientId === undefined) {
					waiting.signIn.registered = registered;
				}
			}, context);
		},

		/**
		 * The owner confirms review `id`, with a mode for each tool and the sentence they keep: the connector is stored as
		 * it was read, and installed. Returns its id.
		 */
		async confirm(
			by: string,
			id: string,
			choice: { modes: Readonly<Record<string, Mode>>; sentence: "tidied" | "yours" },
		): Promise<string> {
			let made: string | undefined;
			await harness.commit(async (tx) => {
				const doc = await tx.doc(Catalog);
				const review = doc.reviews[id];
				if (review === undefined || review.at <= now() - REVIEW_TTL_MS) {
					throw new CatalogError("gone");
				}
				// A server each person signs in to is read only once the owner did, on its review: it is in no Settings yet.
				if (waitsForSignIn(review)) {
					throw new CatalogError("notSignedIn");
				}
				const entryId = review.connector;
				const before = doc.entries[entryId];
				// A connector read again must still be there, and a new one's id must still be free.
				if ((review.again === true) !== (before !== undefined)) {
					throw new CatalogError("gone");
				}
				// One read again keeps the key it has now, which the owner may have changed while the review waited.
				const kept = before === undefined ? review.key : before.key;
				const key = kept === undefined ? undefined : plain(kept);
				const tools = review.tools.map((tool) => ({
					...plain(tool),
					mode: (Object.hasOwn(choice.modes, tool.name) ? choice.modes[tool.name] : undefined) ?? tool.mode,
				}));
				// A connector read again keeps its words; a new one takes Mamilou's sentence, keeping the owner's beside it,
				// or the owner's own.
				const tidied = choice.sentence === "tidied" ? review.tidied : undefined;
				const words =
					before === undefined
						? {
								sentence: tidied ?? review.sentence,
								...(tidied === undefined ? {} : { sentenceYours: review.sentence }),
							}
						: {
								sentence: before.sentence,
								...(before.sentenceYours === undefined ? {} : { sentenceYours: before.sentenceYours }),
							};
				doc.entries[entryId] = {
					id: entryId,
					label: before?.label ?? review.label,
					...words,
					address: review.address,
					...(key === undefined ? {} : { key }),
					...(review.signIn === undefined ? {} : { signIn: plain(review.signIn) }),
					...(review.personalKey === undefined ? {} : { personalKey: plain(review.personalKey) }),
					on: before?.on ?? true,
					tools,
					...(review.guidance === undefined ? {} : { guidance: review.guidance }),
					by,
					at: now(),
				};
				delete doc.reviews[id];
				made = entryId;
			}, context);
			await deps.changed();
			return made ?? "";
		},

		/**
		 * Keep `value`, the key `person` typed for connector `id`, which takes each person's own, as their connection to
		 * it, in place of a sign-in: only once its server listed its tools with it. A key it refuses, or a server it cannot
		 * reach, throws a CatalogError and keeps nothing. It needs CONNECTOR_KEY alone.
		 */
		async saveKey(person: string, id: string, value: string): Promise<void> {
			const entry = entryOf(await this.state(), id);
			const personalKey = entry?.personalKey;
			if (entry === undefined || personalKey === undefined) {
				throw new CatalogError("gone");
			}
			const checked = checkedKey(personalKey.header, value);
			const seal = sealing();
			await readServer(entry.address, { typed: { ...plain(personalKey), value: checked } }, id);
			const sealed = seal.seal(checked, personalKeyPurpose(id, person));
			await harness.commit(async (tx) => {
				// Removed while it was read: nothing to keep it for.
				if ((await tx.doc(Catalog)).entries[id]?.personalKey === undefined) {
					throw new CatalogError("gone");
				}
				await keepPersonalKey(tx, person, id, sealed);
			}, context);
		},

		/**
		 * Let review `id` go unconfirmed: the owner's own connection made for it, a sign-in or a key, goes too, when no
		 * connector keeps it.
		 */
		async cancel(id: string): Promise<void> {
			await harness.commit(async (tx) => {
				const doc = await tx.doc(Catalog);
				const review = doc.reviews[id];
				delete doc.reviews[id];
				if (review !== undefined && isPersonal(review) && !Object.hasOwn(doc.entries, review.connector)) {
					await deps.forgetSignIns(tx, review.connector);
				}
			}, context);
		},

		/**
		 * Change connector `id` in place: its label, its sentence, its default, its tools' modes, or its key (`null`
		 * drops it). A new address is a new connector, read and reviewed.
		 */
		async update(
			id: string,
			change: {
				label?: string;
				sentence?: string;
				on?: boolean;
				modes?: Readonly<Record<string, Mode>>;
				key?: { header: string; value: string } | null;
			},
		): Promise<void> {
			const label = change.label === undefined ? undefined : labelOf(change.label);
			const sentence = change.sentence === undefined ? undefined : sentenceOf(change.sentence);
			// An empty key is a mistake, not a removal, which is its own button.
			const key =
				change.key === undefined || change.key === null
					? change.key
					: sealedKey(id, change.key.header, change.key.value);
			if (key === undefined && change.key !== undefined) {
				throw new CatalogError("badKey");
			}
			await harness.commit(async (tx) => {
				const doc = await tx.doc(Catalog);
				const entry = entryOf(doc, id);
				if (entry === undefined) {
					throw new CatalogError("gone");
				}
				// One each person's takes no key of the family's.
				if (isPersonal(entry) && key !== undefined && key !== null) {
					throw new CatalogError("badKey");
				}
				if (label !== undefined) {
					entry.label = label;
				}
				if (sentence !== undefined && sentence !== entry.sentence) {
					entry.sentence = sentence;
					delete entry.sentenceYours;
				}
				if (change.on !== undefined) {
					entry.on = change.on;
				}
				for (const tool of entry.tools) {
					if (change.modes !== undefined && Object.hasOwn(change.modes, tool.name)) {
						tool.mode = change.modes[tool.name] ?? tool.mode;
					}
				}
				if (key === null) {
					delete entry.key;
				} else if (key !== undefined) {
					entry.key = key;
				}
			}, context);
			await deps.changed();
		},

		/** Remove connector `id`: its extension is uninstalled, and conversations stop being offered its tools. */
		async remove(id: string): Promise<void> {
			await harness.commit(async (tx) => {
				const doc = await tx.doc(Catalog);
				if (Object.hasOwn(doc.entries, id)) {
					delete doc.entries[id];
					doc.retired = [...(doc.retired ?? []), id];
					// Everyone's sign-in to it goes with it.
					await deps.forgetSignIns(tx, id);
				}
			}, context);
			await deps.changed();
		},

		/**
		 * Change built-in connector `id`: its default, or the key typed in place of the deployment's (`null` drops it, and
		 * the deployment's is used again), with the family calendar's ID.
		 */
		async builtIn(
			id: string,
			change: { on?: boolean; key?: { value: string; calendarId?: string } | null },
		): Promise<void> {
			const connector = BUILT_IN_CONNECTORS.find((listed) => listed.id === id);
			if (connector === undefined) {
				throw new CatalogError("gone");
			}
			// The family's apps take no key: the deployment's Cliquet sets them up.
			if (change.key !== undefined && change.key !== null && !takesKey(connector)) {
				throw new CatalogError("badKey");
			}
			let key: { sealed: Sealed; calendarId?: string } | null | undefined;
			if (change.key === null) {
				key = null;
			} else if (change.key !== undefined) {
				const value = change.key.value.trim();
				const calendarId = change.key.calendarId?.trim();
				// The family calendar's key is a JSON file, sent in no header, and goes with the calendar it opens.
				const needsCalendar = id === "calendar";
				const typed = needsCalendar ? value !== "" : HEADER_VALUE.test(value);
				if (!typed || value.length > KEY_MAX || !deps.validKey(id, value)) {
					throw new CatalogError("badKey");
				}
				if (
					(needsCalendar && calendarId === undefined) ||
					(calendarId !== undefined && (calendarId === "" || calendarId.length > CALENDAR_ID_MAX))
				) {
					throw new CatalogError("badKey");
				}
				if (sealer === undefined) {
					throw new CatalogError("noConnectorKey");
				}
				key = {
					sealed: sealer.seal(value, keyPurpose(id)),
					...(calendarId === undefined ? {} : { calendarId }),
				};
			}
			await harness.commit(async (tx) => {
				const doc = await tx.doc(Catalog);
				const choice = { ...plain(doc.builtIn[id] ?? {}) };
				if (change.on !== undefined) {
					choice.on = change.on;
				}
				if (key === null) {
					delete choice.key;
					delete choice.calendarId;
				} else if (key !== undefined) {
					choice.key = key.sealed;
					if (key.calendarId === undefined) {
						delete choice.calendarId;
					} else {
						choice.calendarId = key.calendarId;
					}
				}
				doc.builtIn[id] = choice;
			}, context);
			await deps.changed();
		},

		/**
		 * The modes of tools that are not a catalog connector's, by name. Always is kept too: it overrides a tool that
		 * starts on another mode, as Exa's page fetch does.
		 */
		async modes(change: Readonly<Record<string, Mode>>): Promise<void> {
			await harness.commit(async (tx) => {
				const doc = await tx.doc(Catalog);
				doc.modes = { ...doc.modes, ...change };
			}, context);
			await deps.changed();
		},
	};
}

export type OwnersCatalog = ReturnType<typeof catalog>;
