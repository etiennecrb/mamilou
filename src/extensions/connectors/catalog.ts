// The connectors' catalog (`catalog-model.ts`), as the owner changes it: a connector they add, through a review
// (`catalog-reviews.ts`), then its words, its default and its key, until they remove it; and a built-in connector's
// default and key.
//
// A change that others keep something of, such as who allows a connector's tools, is made inside a commit the app
// opens: it takes the commit, and says what it changed. The app has what changed installed after it.
//
// A typed key is sealed with CONNECTOR_KEY (`catalog-keys.ts`) here, and only `connector-access.ts` opens it, to read a
// server for a review as to install it. A person's own key is sealed for them here too, once the server listed its
// tools with it (`saveKey`), and kept as their connection (`keepPersonalKey`). The sealer and the server come in as
// deps.

import type { Tx } from "@earendil-works/pi-durable";
import type { Sealed } from "../../shared/seal.ts";
import { plain } from "../../shared/stored.ts";
import { catalogSeals, checkedKey, HEADER_VALUE, keyPurpose, personalKeyPurpose } from "./catalog-keys.ts";
import { serverReader } from "./catalog-listing.ts";
import {
	CALENDAR_ID_MAX,
	Catalog,
	type CatalogEntry,
	CatalogError,
	checkedLabel,
	checkedSentence,
	entryOf,
	KEY_MAX,
	readCatalog,
} from "./catalog-model.ts";
import { type CatalogReviewsDeps, catalogReviews } from "./catalog-reviews.ts";
import { forgetSignIns, isPersonal, keepPersonalKey, takesKey } from "./connector-model.ts";
import type { BuiltInConnector, ConnectorsNeeds } from "./connectors-needs.ts";

/** What the catalog works with: what its reviews do, and what tells an account's key. */
type CatalogDeps = CatalogReviewsDeps & Pick<ConnectorsNeeds, "isAccount">;

/** The owner's catalog: what they add, review, change and remove. Only the owner reaches it (`agent.as`). */
export function catalog(deps: CatalogDeps) {
	const { harness, context, sealer } = deps;
	const readServer = serverReader(deps.read);
	const { sealing, sealedKey } = catalogSeals(sealer);

	/** The key the owner typed for built-in connector `id`, checked and sealed, with the ID of what it opens. */
	function builtInKey(
		{ id, account }: BuiltInConnector,
		typed: { value: string; calendarId?: string },
	): { key: Sealed; calendarId?: string } {
		const value = typed.value.trim();
		const calendarId = typed.calendarId?.trim();
		// An account's key is a JSON file, sent in no header, and goes with the ID of what it opens.
		const usable = account === undefined ? HEADER_VALUE.test(value) : value !== "" && deps.isAccount(id, value);
		const named =
			calendarId === undefined ? account === undefined : calendarId !== "" && calendarId.length <= CALENDAR_ID_MAX;
		if (!usable || value.length > KEY_MAX || !named) {
			throw new CatalogError("badKey");
		}
		return { key: sealing().seal(value, keyPurpose(id)), ...(calendarId === undefined ? {} : { calendarId }) };
	}

	return {
		/** The catalog as it is: the connectors added, the built-in ones' choices, the reviews waiting. */
		state: () => readCatalog(harness, context),

		/** Whether keys can be typed: CONNECTOR_KEY is set. */
		sealing: sealer !== undefined,

		/** Adding a connector, and reading one again, each through a review the owner confirms (`catalog-reviews.ts`). */
		...catalogReviews(deps),

		/**
		 * Keep `value`, the key `person` typed for connector `id`, which takes each person's own, as their connection to
		 * it, in place of a sign-in: only once its server listed its tools with it. A key it refuses, or a server it cannot
		 * reach, throws a CatalogError and keeps nothing. It needs CONNECTOR_KEY alone.
		 */
		async saveKey(person: string, id: string, value: string): Promise<void> {
			const entry = entryOf(await readCatalog(harness, context), id);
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
		 * Inside `tx`, change connector `id` in place: its label, its sentence, its default, or its key (`null` drops it).
		 * Returns it. A new address is a new connector, read and reviewed.
		 */
		async update(
			tx: Tx,
			id: string,
			change: {
				label?: string;
				sentence?: string;
				on?: boolean;
				key?: { header: string; value: string } | null;
			},
		): Promise<CatalogEntry> {
			const label = change.label === undefined ? undefined : checkedLabel(change.label);
			const sentence = change.sentence === undefined ? undefined : checkedSentence(change.sentence);
			// An empty key is a mistake, not a removal, which is its own button.
			const key =
				change.key === undefined || change.key === null
					? change.key
					: sealedKey(id, change.key.header, change.key.value);
			if (key === undefined && change.key !== undefined) {
				throw new CatalogError("badKey");
			}
			const entry = entryOf(await tx.doc(Catalog), id);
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
			if (key === null) {
				delete entry.key;
			} else if (key !== undefined) {
				entry.key = key;
			}
			return plain(entry);
		},

		/**
		 * Inside `tx`, remove connector `id`, with everyone's sign-in or key to it: once installed again, conversations
		 * stop being offered its tools. Returns it, when it was there.
		 */
		async remove(tx: Tx, id: string): Promise<CatalogEntry | undefined> {
			const doc = await tx.doc(Catalog);
			const entry = entryOf(doc, id);
			if (entry === undefined) {
				return undefined;
			}
			const removed = plain(entry);
			delete doc.entries[id];
			doc.retired = [...(doc.retired ?? []), id];
			await forgetSignIns(tx, id);
			return removed;
		},

		/**
		 * Change built-in connector `id`: its default, or the key typed in place of the deployment's (`null` drops it, and
		 * the deployment's is used again), with an account's the ID of what it opens (`calendarId`).
		 */
		async builtIn(
			id: string,
			change: { on?: boolean; key?: { value: string; calendarId?: string } | null },
		): Promise<void> {
			const connector = deps.builtIn.find((listed) => listed.id === id);
			if (connector === undefined) {
				throw new CatalogError("gone");
			}
			// The family's apps take no key: the deployment's Cliquet sets them up.
			if (change.key !== undefined && change.key !== null && !takesKey(connector)) {
				throw new CatalogError("badKey");
			}
			const typed = change.key === undefined || change.key === null ? {} : builtInKey(connector, change.key);
			await harness.commit(async (tx) => {
				const doc = await tx.doc(Catalog);
				const choice = plain(doc.builtIn[id] ?? {});
				if (change.key !== undefined) {
					// The key and the calendar it opens change together, and go together.
					delete choice.key;
					delete choice.calendarId;
				}
				doc.builtIn[id] = { ...choice, ...(change.on === undefined ? {} : { on: change.on }), ...typed };
			}, context);
		},
	};
}

export type OwnersCatalog = ReturnType<typeof catalog>;
