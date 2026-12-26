// The reviews of the connectors' catalog. Adding a connector goes through one: the app connects once and keeps what the
// server lists and says (`catalog-listing.ts`); the owner reads it, with a mode proposed for each tool, and confirms.
// What they saw is what is offered: the stored tools build the connector's extension (`storedMcpServer` in `mcp.ts`),
// and the server is never listed again until the owner reads it again, which shows what changed and is confirmed the
// same way.
//
// A key of the family's is sealed here, for the connector. The owner's own, typed when they add one each person's, is
// kept as their connection (`keepPersonalKey`), and goes with its review when it is never confirmed.
//
// The modes are not kept here: a server read comes with the ones to propose, and each change says, inside the commit the
// app opens, which reviews and connectors it let go of (`LetGo`), whose modes go too.

import type { Context } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import { publicAddress } from "../../shared/address.ts";
import { mcpToolName } from "../../shared/mcp-names.ts";
import type { Sealed, Sealer } from "../../shared/seal.ts";
import { plain } from "../../shared/stored.ts";
import { catalogSeals, checkedKey, personalKeyOf, personalKeyPurpose } from "./catalog-keys.ts";
import { changesOf, type ReadAs, type Reviewed, reviewed, type ServerRead, serverReader } from "./catalog-listing.ts";
import {
	Catalog,
	type CatalogEntry,
	CatalogError,
	type CatalogProblem,
	checkedLabel,
	checkedSentence,
	entryOf,
	type Review,
	readCatalog,
	waitsForSignIn,
} from "./catalog-model.ts";
import { builtInServer, forgetSignIns, isPersonal, keepPersonalKey } from "./connector-model.ts";
import type { ConnectorsNeeds, LetGo } from "./connectors-needs.ts";

/** How long a review waits for the owner's answer before it is let go. */
const REVIEW_TTL_MS = 60 * 60_000;

/**
 * The ids a catalog connector cannot take: the built-in connectors' and their servers', the words that the owner's page
 * has where an id goes (`/connectors/reviews/…`, `/connectors/modes`, `connector-add`), and the one name in lower case
 * that every object already has.
 */
const reservedIds = (builtIn: ConnectorsNeeds["builtIn"]) => [
	...builtIn.flatMap((connector) => [connector.id, builtInServer(connector) ?? connector.id]),
	"reviews",
	"modes",
	"add",
	"constructor",
];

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
		if (!taken.has(id)) {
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

/** Whose sentence the owner keeps of a review: Mamilou's or their own. */
type Choice = { sentence: "tidied" | "yours" };

/**
 * What a new connector says of itself: Mamilou's sentence, with the owner's kept beside it, or the owner's own.
 */
function wordsOf(review: Review, choice: Choice): Pick<CatalogEntry, "label" | "sentence" | "sentenceYours"> {
	const { label, sentence, tidied } = review;
	return choice.sentence === "tidied" && tidied !== undefined
		? { label, sentence: tidied, sentenceYours: sentence }
		: { label, sentence };
}

/**
 * The connector that `review` makes, as the owner confirmed it. One read again (`before`) keeps its words, its default
 * and the key it has now, which the owner may have changed while the review waited.
 */
function confirmed(review: Review, before: CatalogEntry | undefined, choice: Choice): Omit<CatalogEntry, "by" | "at"> {
	const { label, sentence, sentenceYours } = before ?? wordsOf(review, choice);
	const key = before === undefined ? review.key : before.key;
	return {
		id: review.connector,
		label,
		sentence,
		...(sentenceYours === undefined ? {} : { sentenceYours }),
		address: review.address,
		...(key === undefined ? {} : { key: plain(key) }),
		...(review.signIn === undefined ? {} : { signIn: plain(review.signIn) }),
		...(review.personalKey === undefined ? {} : { personalKey: plain(review.personalKey) }),
		on: before?.on ?? true,
		tools: plain(review.tools),
		...(review.guidance === undefined ? {} : { guidance: review.guidance }),
	};
}

/** What the reviews work with: the open Harness, the sealer when CONNECTOR_KEY is set, and how a server is read. */
export type CatalogReviewsDeps = Pick<ConnectorsNeeds, "builtIn" | "handsOutAccess" | "keepReview" | "tidy"> & {
	harness: Harness;
	context: Context;
	sealer?: Sealer;
	now: () => number;
	read: ServerRead;
	/** Whether a connector can take each person's sign-in: CONNECTOR_KEY and APP_URL are set, or what is missing. */
	signIn(): CatalogProblem | undefined;
};

/** The reviews: a connector proposed or read again, then confirmed by the owner, or let go of. */
export function catalogReviews(deps: CatalogReviewsDeps) {
	const { harness, context, sealer, now, handsOutAccess } = deps;
	const reserved = reservedIds(deps.builtIn);
	const readServer = serverReader(deps.read);
	const { sealing, sealedKey, clientOf } = catalogSeals(sealer);

	/** The ids of the connectors being proposed, whose servers are read before their reviews are stored. */
	const proposing = new Set<string>();

	/**
	 * Store `review` with the modes proposed for its tools (`read`), letting go of the ones that waited too long, with
	 * the owner's own connection made for one when no connector keeps it; and keep `ownKey`, the key the owner typed to
	 * read it, as their connection to it. `known` are the tools the connector has already.
	 */
	const keep = (review: Review, proposed: Reviewed["proposed"], known: readonly string[], ownKey?: Sealed) =>
		deps.keepReview({
			review: review.id,
			proposed,
			known,
			keep: async (tx) => {
				const letGo: LetGo = { reviews: [], connectors: [] };
				const doc = await tx.doc(Catalog);
				for (const [id, listed] of Object.entries(doc.reviews)) {
					if (listed.at <= now() - REVIEW_TTL_MS) {
						const { connector } = listed;
						const nobodys = isPersonal(listed) && !Object.hasOwn(doc.entries, connector);
						delete doc.reviews[id];
						letGo.reviews.push(id);
						if (nobodys && connector !== review.connector) {
							await forgetSignIns(tx, connector);
							letGo.connectors.push(connector);
						}
					}
				}
				doc.reviews[review.id] = review;
				if (ownKey !== undefined) {
					await keepPersonalKey(tx, review.by, review.connector, ownKey);
				}
				return letGo;
			},
		});

	/**
	 * What a review of a server each person signs in to starts with: its client, and no tool until the owner signs in.
	 */
	function signInRead(id: string, form: ConnectorForm): Pick<Review, "signIn"> & Reviewed {
		const missing = deps.signIn();
		if (missing !== undefined) {
			throw new CatalogError(missing);
		}
		// One each person signs in to takes no key of the family's.
		if ((form.key?.trim() ?? "") !== "") {
			throw new CatalogError("badKey");
		}
		return { signIn: clientOf(id, form.clientId, form.clientSecret), tools: [], proposed: {} };
	}

	/**
	 * What a review of a server with a key of the family's, or none, starts with: the key, and the server read with it.
	 */
	async function keyRead(id: string, address: string, form: ConnectorForm): Promise<Partial<Review> & Reviewed> {
		const key = sealedKey(id, form.header, form.key);
		const read = reviewed(await readServer(address, { ...(key === undefined ? {} : { key }) }, id), id, handsOutAccess);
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
	): Promise<{ read: Partial<Review> & Reviewed; ownKey?: Sealed }> {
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
			read: {
				personalKey,
				...(signIn === undefined ? {} : { signIn: signIn.signIn }),
				...reviewed(listing, id, handsOutAccess),
			},
			ownKey: seal.seal(value, personalKeyPurpose(id, by)),
		};
	}

	/**
	 * A new connector from the owner's form: its address checked, the server read with its key, and its review stored
	 * for the owner to confirm. Returns the review's id.
	 */
	async function propose(by: string, form: ConnectorForm): Promise<string> {
		const label = checkedLabel(form.label);
		const sentence = checkedSentence(form.sentence);
		const address = publicAddress(form.address);
		if (typeof address === "string") {
			throw new CatalogError(address);
		}
		const state = await readCatalog(harness, context);
		// Not one an entry, a review waiting or being made, or a connector removed has.
		const taken = [
			...Object.keys(state.entries),
			...Object.values(state.reviews).map((listed) => listed.connector),
			...(state.retired ?? []),
			...proposing,
			...reserved,
		];
		const id = connectorId(label, new Set(taken));
		proposing.add(id);
		try {
			// Tidied while the server is read: the two wait on nothing of each other.
			const tidying = deps.tidy(label, sentence).catch(() => undefined);
			const { read: made, ownKey } =
				form.personalKey === true
					? await personalKeyRead(id, address.href, by, form)
					: { read: form.signIn === true ? signInRead(id, form) : await keyRead(id, address.href, form) };
			const { proposed, ...read } = made;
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
			await keep(review, proposed, [], ownKey);
			return review.id;
		} finally {
			proposing.delete(id);
		}
	}

	/**
	 * Read connector `id` again, for a review of what changed: as the owner's own connection to it when it is each
	 * person's. Returns the review's id.
	 */
	async function reread(by: string, id: string): Promise<string> {
		const entry = entryOf(await readCatalog(harness, context), id);
		if (entry === undefined) {
			throw new CatalogError("gone");
		}
		const as: ReadAs = isPersonal(entry) ? { own: by } : { ...(entry.key === undefined ? {} : { key: entry.key }) };
		const { proposed, ...next } = reviewed(await readServer(entry.address, as, id), id, handsOutAccess);
		const before = new Set(entry.tools.map((tool) => tool.name));
		const known = next.tools.filter((tool) => before.has(tool.name)).map((tool) => mcpToolName(id, tool.name));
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
		await keep(review, proposed, known);
		return review.id;
	}

	/** Review `id`, while it waits. */
	async function waitingReview(id: string): Promise<Review | undefined> {
		const review = (await readCatalog(harness, context)).reviews[id];
		return review !== undefined && review.at > now() - REVIEW_TTL_MS ? review : undefined;
	}

	/**
	 * Read review `id`'s server as its owner, who just signed in to it, with the client registered then
	 * (`registered`): its review then shows the tools.
	 */
	async function readSignedIn(id: string, registered?: Sealed): Promise<void> {
		const review = await waitingReview(id);
		if (review?.signIn === undefined) {
			throw new CatalogError("gone");
		}
		const listing = await readServer(review.address, { signIn: { person: review.by, review: id } }, review.connector);
		const { proposed, ...next } = reviewed(listing, review.connector, handsOutAccess);
		await deps.keepReview({
			review: id,
			proposed,
			known: [],
			keep: async (tx) => {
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
				return { reviews: [], connectors: [] };
			},
		});
	}

	/**
	 * Inside `tx`, the owner confirms review `id`, with the sentence they keep: the connector is stored as it was read.
	 * Returns it, with the connector it takes the place of when it was read again.
	 */
	async function confirm(
		tx: Tx,
		by: string,
		id: string,
		choice: Choice,
	): Promise<{ entry: CatalogEntry; before: CatalogEntry | undefined }> {
		const doc = await tx.doc(Catalog);
		const review = doc.reviews[id];
		if (review === undefined || review.at <= now() - REVIEW_TTL_MS) {
			throw new CatalogError("gone");
		}
		// A server each person signs in to is read only once the owner did, on its review: it is in no Settings yet.
		if (waitsForSignIn(review)) {
			throw new CatalogError("notSignedIn");
		}
		const kept = doc.entries[review.connector];
		// A connector read again must still be there, and a new one's id must still be free.
		if ((review.again === true) !== (kept !== undefined)) {
			throw new CatalogError("gone");
		}
		const before = kept === undefined ? undefined : plain(kept);
		const entry = { ...confirmed(review, before, choice), by, at: now() };
		doc.entries[entry.id] = entry;
		delete doc.reviews[id];
		return { entry: plain(entry), before };
	}

	/**
	 * Inside `tx`, let review `id` go unconfirmed: the owner's own connection made for it, a sign-in or a key, goes too,
	 * when no connector keeps it.
	 */
	async function cancel(tx: Tx, id: string): Promise<LetGo> {
		const doc = await tx.doc(Catalog);
		const review = doc.reviews[id];
		if (review === undefined) {
			return { reviews: [id], connectors: [] };
		}
		const { connector } = review;
		const nobodys = isPersonal(review) && !Object.hasOwn(doc.entries, connector);
		delete doc.reviews[id];
		if (nobodys) {
			await forgetSignIns(tx, connector);
		}
		return { reviews: [id], connectors: nobodys ? [connector] : [] };
	}

	return { propose, reread, review: waitingReview, readSignedIn, confirm, cancel };
}
