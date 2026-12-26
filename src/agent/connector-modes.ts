// The owner's page of the connectors, over what three extensions keep: the connectors keep the tools, the approvals who
// allows them (`modes.ts`), and the calendar the account it is opened with (`calendar-account.ts`). Each change of the
// owner's that touches the modes too is one commit, opened here, in which each does its part:
//
// | The owner… | Connectors | Approvals |
// | --- | --- | --- |
// | reads a server | keep the review, let the old ones go | keep the modes proposed for it, forget those of the old ones |
// | confirms a review | store the tools as they were read | the connector's modes are the ones the owner chose, else proposed, and no other |
// | lets a review go | forget it, and the owner's sign-in or key made for it | forget the modes it proposed |
// | removes a connector | forget it, and everyone's sign-in or key | forget its tools' modes, and those each person set |
//
// The family calendar's key goes to the calendar, and its default, on or off, to the connectors as any other's.

import type { Context } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import type { ApprovalsNeeds, Mode } from "../extensions/approvals/approvals-needs.ts";
import {
	forgetModes,
	forgetOwnModes,
	Modes,
	modeIn,
	modeOrNever,
	proposeModes,
	setModes,
	takeProposed,
} from "../extensions/approvals/modes.ts";
import type { FamilyCalendar } from "../extensions/calendar/calendar-account.ts";
import { familyAppsMode } from "../extensions/cliquet-apps/apps-service.ts";
import type { catalog } from "../extensions/connectors/catalog.ts";
import {
	type AddedRow,
	type BuiltInRow,
	Catalog,
	type CatalogEntry,
	CatalogError,
	type CatalogPage,
	type CatalogTool,
	catalogToolOf,
	entryOf,
	type Review,
} from "../extensions/connectors/catalog-model.ts";
import { isPersonal } from "../extensions/connectors/connector-model.ts";
import type { connectorPages } from "../extensions/connectors/connector-pages.ts";
import type { ConnectorsNeeds, LetGo } from "../extensions/connectors/connectors-needs.ts";
import { mcpToolName } from "../shared/mcp-names.ts";
import { plain } from "../shared/stored.ts";
import { CALENDAR } from "./built-in-connectors.ts";

/** What the name the model calls an MCP server's tool by starts with. */
const MCP_PREFIX = "mcp__";

/**
 * The mode a tool of the app's own or of a built-in connector starts in, before the owner sets one: Exa's page fetch
 * goes through the guard, since an address the model writes can carry what it knows, and the family's apps' as their
 * table says. Every other goes. A tool of any other server is a connector's the owner added, which has the mode its
 * review gave it: without one, it is on Never. `servers` are the built-in connectors' servers.
 */
export function startsOn(name: string, servers: readonly string[]): Mode {
	if (name.startsWith(MCP_PREFIX) && !servers.some((server) => name.startsWith(mcpToolName(server, "")))) {
		return "never";
	}
	return familyAppsMode(name) ?? (name === mcpToolName("exa", "web_fetch_exa") ? "auto" : "always");
}

/** The tools of connector `id`, each person's, as its person may set them (`settable` in `approvals-needs.ts`). */
export const settable: ApprovalsNeeds["settable"] = async (tx, id) => {
	const entry = entryOf(await tx.doc(Catalog), id);
	if (entry === undefined) {
		return "gone";
	}
	return isPersonal(entry)
		? entry.tools.map((tool) => ({ name: mcpToolName(entry.id, tool.name), label: tool.title ?? tool.name }))
		: "family";
};

/** Inside `tx`, forget the modes of the reviews over, and those each person set on a connector nobody has any more. */
async function forgetLetGo(tx: Tx, { reviews, connectors }: LetGo): Promise<void> {
	for (const review of reviews) {
		await takeProposed(tx, review);
	}
	for (const connector of connectors) {
		await forgetOwnModes(tx, connector);
	}
}

/** Keeps a review and the modes it proposes in one commit (`keepReview` in `connectors-needs.ts`). */
export function reviewKeeper(harness: () => Harness, context: Context): ConnectorsNeeds["keepReview"] {
	return ({ review, proposed, known, keep }) =>
		harness().commit(async (tx) => {
			await forgetLetGo(tx, await keep(tx));
			const { tools } = await tx.doc(Modes);
			// A tool the connector has already keeps its mode, until the owner says otherwise.
			const kept = Object.fromEntries(known.map((name) => [name, modeOrNever(tools, name)]));
			await proposeModes(tx, review, { ...proposed, ...kept });
		}, context);
}

/** The names the model calls the tools of `entry` by. */
const namesOf = (entry: Pick<CatalogEntry, "id" | "tools">) =>
	entry.tools.map((tool) => mcpToolName(entry.id, tool.name));

/**
 * A tool as the owner's page lists it: the name the model calls it by, its mode, and whether each of its calls asks a
 * person whatever it says, so that it has none to set (`closed`).
 */
export type ToolRow = { name: string; mode: Mode; closed: boolean };
/** A built-in connector's row, and whether its key is the family calendar's account, with the calendar's ID beside it. */
type AppsRow = Omit<BuiltInRow, "tools"> & { tools: ToolRow[]; calendar: boolean; calendarId?: string };
/** The owner's page, its tools with their modes. */
export type ModesPage = Omit<CatalogPage, "builtIn" | "added" | "own"> & {
	builtIn: AppsRow[];
	added: (Omit<AddedRow, "tools"> & { tools: ToolRow[] })[];
	own: ToolRow[];
};
/** A review as its page shows it: each tool with the mode proposed for it. */
export type ReviewShown = Omit<Review, "tools"> & { tools: (CatalogTool & { mode: Mode })[] };

/** What the owner's catalog works with: the two it keeps in step, and what installs what it now says. */
type OwnersCatalogDeps = {
	harness: Harness;
	context: Context;
	catalog: ReturnType<typeof catalog>;
	/** What the owner sets the family calendar up with. */
	calendar: Pick<FamilyCalendar, "keep" | "shown">;
	/** The mode tool `name` starts in, before the owner sets one. */
	startOf: (name: string) => Mode;
	/** Whether each call of tool `name` asks a person whatever its mode. */
	alwaysAsks: (name: string) => boolean;
	/** Installs what was changed; called after each commit. */
	changed: () => Promise<void>;
};

/** The connectors' catalog as the owner changes it, with their tools' modes. */
export function ownersCatalog({
	harness,
	context,
	catalog,
	calendar,
	startOf,
	alwaysAsks,
	changed,
}: OwnersCatalogDeps) {
	/** Commits `change`, then has what it changed installed. */
	async function changing<T>(change: (tx: Tx) => Promise<T>): Promise<T> {
		const made = await harness.commit(change, context);
		await changed();
		return made;
	}

	/** Change connector `id` in place, the modes of its tools by their names on its server with the rest. */
	const update = (
		id: string,
		{ modes, ...change }: Parameters<typeof catalog.update>[2] & { modes?: Readonly<Record<string, Mode>> },
	): Promise<void> =>
		changing(async (tx) => {
			const { tools } = await catalog.update(tx, id, change);
			const set: Record<string, Mode> = {};
			for (const { name } of tools) {
				const chosen = modes !== undefined && Object.hasOwn(modes, name) ? modes[name] : undefined;
				if (chosen !== undefined) {
					set[mcpToolName(id, name)] = chosen;
				}
			}
			if (Object.keys(set).length > 0) {
				await setModes(tx, set);
			}
		});

	/**
	 * The owner confirms review `id`, with a mode for each tool, by its name on its server, and the sentence kept.
	 * Returns the connector's id.
	 */
	const confirm = (
		by: string,
		id: string,
		{ modes, ...choice }: { modes: Readonly<Record<string, Mode>>; sentence: "tidied" | "yours" },
	): Promise<string> =>
		changing(async (tx) => {
			const { entry, before } = await catalog.confirm(tx, by, id, choice);
			const proposed = await takeProposed(tx, id);
			if (before !== undefined) {
				await forgetModes(tx, namesOf(before));
			}
			await setModes(
				tx,
				Object.fromEntries(
					entry.tools.map(({ name }) => {
						const called = mcpToolName(entry.id, name);
						const chosen = Object.hasOwn(modes, name) ? modes[name] : undefined;
						return [called, chosen ?? modeOrNever(proposed, called)];
					}),
				),
			);
			return entry.id;
		});

	/** Let review `id` go unconfirmed. */
	const cancel = (id: string): Promise<void> =>
		harness.commit(async (tx) => forgetLetGo(tx, await catalog.cancel(tx, id)), context);

	/** Remove connector `id`. */
	const remove = (id: string): Promise<void> =>
		changing(async (tx) => {
			const removed = await catalog.remove(tx, id);
			if (removed !== undefined) {
				await forgetModes(tx, namesOf(removed));
				await forgetOwnModes(tx, id);
			}
		});

	/** Review `id`, waiting for the owner, with the modes proposed. */
	async function review(id: string): Promise<ReviewShown | undefined> {
		const found = await catalog.review(id);
		if (found === undefined) {
			return undefined;
		}
		const proposed = (await harness.snapshot(Modes, context))?.reviews[id];
		const { connector, tools, ...rest } = found;
		return {
			...rest,
			connector,
			tools: tools.map((tool) => ({ ...tool, mode: modeOrNever(proposed, mcpToolName(connector, tool.name)) })),
		};
	}

	/** Set tool `name`'s mode. Always is kept too: it takes the place of the mode a tool starts on. */
	const setMode = (name: string, to: Mode): Promise<void> =>
		changing(async (tx) => {
			// A connector's tool is there only while the connector is, and a built-in one that always asks has none to set.
			if (catalogToolOf(plain(await tx.doc(Catalog)), name) === undefined && alwaysAsks(name)) {
				throw new CatalogError("gone");
			}
			await setModes(tx, { [name]: to });
		});

	/**
	 * Change built-in connector `id`: its default, or the key typed for it (`null` drops it), which for the family
	 * calendar is its account, with the calendar's ID.
	 */
	const builtIn = (
		id: string,
		{ key, on }: { on?: boolean; key?: { value: string; calendarId?: string } | null },
	): Promise<void> =>
		changing(async (tx) => {
			if (id === CALENDAR && key !== undefined) {
				const problem = await calendar.keep(tx, key);
				if (problem !== undefined) {
					throw new CatalogError(problem);
				}
			}
			await catalog.builtIn(tx, id, {
				...(on === undefined ? {} : { on }),
				...(id === CALENDAR || key === undefined ? {} : { key: key?.value ?? null }),
			});
		});

	return {
		sealing: catalog.sealing,
		state: catalog.state,
		propose: catalog.propose,
		reread: catalog.reread,
		review,
		confirm,
		cancel,
		update,
		remove,
		setMode,
		builtIn,
		/** The owner's page `listed`, with its tools' modes. */
		async withModes({ builtIn, added, own, ...rest }: CatalogPage): Promise<ModesPage> {
			const set = (await harness.snapshot(Modes, context))?.tools;
			const { key, calendarId } = await calendar.shown(harness, context);
			// What the owner sets the family calendar up with is the calendar's to keep, so the connectors say nothing of it.
			const account = { keyed: true, key, calendar: true, ...(calendarId === undefined ? {} : { calendarId }) };
			const row = (name: string): ToolRow => ({
				name,
				mode: modeIn(set, name, startOf),
				closed: alwaysAsks(name),
			});
			return {
				...rest,
				builtIn: builtIn.map((listed) => ({
					...listed,
					...(listed.connector.id === CALENDAR ? account : { calendar: false }),
					tools: listed.tools.map(row),
				})),
				added: added.map((listed) => ({ ...listed, tools: listed.tools.map(row) })),
				own: own.map(row),
			};
		},
	};
}

/** What the owner, `person`, sees and does with the connectors' catalog, from `pages`, their tools' modes included. */
export function ownersPages(
	{ withModes, ...catalog }: ReturnType<typeof ownersCatalog>,
	pages: Pick<ReturnType<typeof connectorPages>, "owners">,
) {
	return (person: string) => {
		const { page, signInFor } = pages.owners(person);
		return { ...catalog, signInFor, page: async () => withModes(await page()) };
	};
}
