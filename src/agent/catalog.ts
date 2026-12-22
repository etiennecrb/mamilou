// The connectors' catalog (`catalog-model.ts`), as the owner changes it: a connector they add, through a review
// (`catalog-reviews.ts`), then its words, its default, its tools' modes and its key, until they remove it; a built-in
// connector's default and key; and the modes of the tools that are no catalog connector's. The family's apps are a
// built-in connector, whose tools follow the service (`apps-listing.ts`), never an entry here.
//
// A typed key is sealed with CONNECTOR_KEY (`catalog-keys.ts`) here, and only `connector-access.ts` opens it, to read a
// server for a review as to install it. A person's own key is sealed for them here too, once the server listed its
// tools with it (`saveKey`), and kept as their connection (`keepPersonalKey`). The sealer and the server come in as
// deps.

import { catalogSeals, checkedKey, HEADER_VALUE, keyPurpose, personalKeyPurpose } from "./catalog-keys.ts";
import { serverReader } from "./catalog-listing.ts";
import {
	CALENDAR_ID_MAX,
	Catalog,
	CatalogError,
	checkedLabel,
	checkedSentence,
	entryOf,
	KEY_MAX,
	type Mode,
	readCatalog,
} from "./catalog-model.ts";
import { type CatalogReviewsDeps, catalogReviews } from "./catalog-reviews.ts";
import { BUILT_IN_CONNECTORS, isPersonal, keepPersonalKey, takesKey } from "./connectors.ts";
import type { Sealed } from "./seal.ts";
import { plain } from "./text.ts";

/** What the catalog works with: what its reviews do, and how a built-in connector's key is checked. */
type CatalogDeps = CatalogReviewsDeps & {
	/** Whether `value` is a key built-in connector `id` takes: the family calendar's is a service account's JSON key. */
	validKey(id: string, value: string): boolean;
};

/** The owner's catalog: what they add, review, change and remove. Only the owner reaches it (`agent.as`). */
export function catalog(deps: CatalogDeps) {
	const { harness, context, sealer } = deps;
	const readServer = serverReader(deps.read);
	const { sealing, sealedKey } = catalogSeals(sealer);

	return {
		/** The catalog as it is: the connectors added, the built-in ones' choices, the modes, the reviews waiting. */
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
				key = {
					sealed: sealing().seal(value, keyPurpose(id)),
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
