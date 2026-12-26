// What an older version of the app stored, brought up to date before anything else reads the database: what one
// extension kept for another is its owner's now, and what nothing reads any more is gone. The connectors kept the modes
// of every tool, the tools a person allowed in a conversation, the family's apps' builder, Cliquet's tokens and the
// calendar's account. It runs after the renaming (`stored-names.ts`).

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { SqliteExecutor } from "@earendil-works/chord/sqlite";
import type { DocumentId } from "@earendil-works/pi-durable";
import { CURRENT_SQLITE_SCHEMA_VERSION, type SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { openDatabase } from "../extensions/conversations/threads.ts";
import { mcpToolName } from "../shared/mcp-names.ts";
import { addDocument, type NewDocument, notRenamed, SCHEMA_VERSION } from "./stored-names.ts";

/**
 * The document that says it is done, by its version: the sandbox's own, which changes in nothing else. It is the first
 * that the versions since the renaming read once Pi Durable has opened the database. They don't know this version of
 * it and stop there, where they would otherwise find no mode for a tool and let it go.
 */
const MARK = { kind: "sandbox.ownership", version: 2 };

/** A document as an older version stored it, of the kinds below, by its row. */
type Older = { id: number; kind: string; conversation: number; version: number; value: unknown };

/**
 * What the conversion writes: new documents, and what the older ones hold now, under `kind`. And the conversations where
 * a change to the calendar was cut off (`cutOff`).
 */
type Plan = {
	added: NewDocument[];
	changed: { id: number; kind: string; version: number; content: unknown }[];
	cutOff: number[];
};

/** The older documents that hold something of another extension's or of nobody's, with the versions this code reads. */
const READ: Readonly<Record<string, readonly number[]>> = {
	"connectors.catalog": [1, 2],
	"connectors.choices": [1],
	"connectors.credentials": [1],
	"connectors.allowed": [1],
	"questions.pending": [1],
	"calendar.writes": [1],
	[MARK.kind]: [1],
};

/** The documents their owners have now, none of which an older version stored. */
const NEW = [
	"approvals.modes",
	"approvals.allowances",
	"calendar.account",
	"cliquet-apps.builder",
	"cliquet-apps.tokens",
	"connectors.switches",
];

/**
 * Give each extension what is its own in the database at `path`, all in one transaction, or throw and leave everything
 * as it was. Like the renaming, it is history: every name and value here is written out, never one of the app's own
 * constants. It runs once: a database that has the mark is left as it is.
 */
export async function moveToOwners(path: string): Promise<void> {
	const { db, storage } = await openDatabase(path);
	try {
		// Read before the transaction, as `storage` can't be asked within it. Nothing else writes in the file.
		const older = await olderDocuments(db, storage);
		const mark = older.find(({ kind }) => kind === MARK.kind);
		if (mark !== undefined && mark.version >= MARK.version) {
			return;
		}
		if (CURRENT_SQLITE_SCHEMA_VERSION !== SCHEMA_VERSION) {
			throw notRenamed(
				path,
				`its format is version ${CURRENT_SQLITE_SCHEMA_VERSION} of Pi Durable's, and this version of the app converts ` +
					`version ${SCHEMA_VERSION} only`,
			);
		}
		const { added, changed, cutOff } = planned(path, older, await decidedCalls(db));
		await db.transaction(async (tx) => {
			const there = await tx.all<{ kind: string }>(
				"SELECT DISTINCT kind FROM documents WHERE kind IN (SELECT value FROM json_each(?))",
				JSON.stringify(NEW),
			);
			if (there.length > 0) {
				throw notRenamed(
					path,
					`it already holds ${there.map(({ kind }) => kind).join(", ")}, beside what they come from`,
				);
			}
			for (const document of changed) {
				await storeWhole(tx, document);
			}
			for (const document of added) {
				await addDocument(tx, document);
			}
			await dropUnread(tx);
			if (mark === undefined) {
				await addDocument(tx, { ...MARK, scope: { kind: "session" }, content: { owner: "", forget: [] } });
			} else {
				await storeWhole(tx, { id: mark.id, ...MARK, content: mark.value });
			}
		});
		if (added.length > 0) {
			console.log(`gave each extension what another stored for it: ${added.length} new documents`);
		}
		for (const conversation of cutOff) {
			console.error(
				`a change to the calendar approved in conversation ${conversation} was cut off as the app stopped: it may be ` +
					"saved or not, so look in the calendar",
			);
		}
	} finally {
		await storage.close(BACKGROUND_CONTEXT);
	}
}

/** The documents in use of the kinds the conversion reads, as they are now, changes since the last whole one included. */
async function olderDocuments(db: SqliteExecutor, storage: SqliteStorage): Promise<Older[]> {
	const rows = await db.all<{ id: number; kind: string; conversation: number }>(
		`SELECT id, kind, owner_id AS conversation FROM documents
			WHERE retired_at IS NULL AND kind IN (SELECT value FROM json_each(?)) ORDER BY id`,
		JSON.stringify(Object.keys(READ)),
	);
	const older: Older[] = [];
	for (const row of rows) {
		const stored = await storage.document(row.id as DocumentId, "current", BACKGROUND_CONTEXT);
		if (stored === undefined) {
			throw new Error(`document ${row.id} (${row.kind}) can't be read`);
		}
		older.push({ ...row, version: stored.version, value: stored.value });
	}
	return older;
}

/** The calls that proposed a change to the calendar and were told what became of it, each after its conversation. */
async function decidedCalls(db: SqliteExecutor): Promise<ReadonlySet<string>> {
	const rows = await db.all<{ decided: string }>(
		"SELECT conversation_id || ' ' || (record->>'$.data.call') AS decided FROM entries WHERE record->>'$.kind' = 'calendar.decision'",
	);
	return new Set(rows.map(({ decided }) => decided));
}

/** Every change to make of `older`, or an error that says why nothing is changed. `decided` is `decidedCalls`. */
function planned(path: string, older: readonly Older[], decided: ReadonlySet<string>): Plan {
	for (const { kind, version } of older) {
		if (READ[kind]?.includes(version) !== true) {
			throw notRenamed(path, `${kind} is at version ${version}, which this version of the app can't read`);
		}
	}
	const plan: Plan = { added: [], changed: [], cutOff: [] };
	const only = (kind: string) => older.find((document) => document.kind === kind);
	modesMoved(path, plan, only("connectors.catalog"), only("connectors.choices"));
	tokensMoved(plan, only("connectors.credentials"));
	for (const document of older.filter(({ kind }) => kind === "connectors.allowed")) {
		conversationMoved(path, plan, document);
	}
	for (const { id, value } of older.filter(({ kind }) => kind === "questions.pending")) {
		// The call that asked last, which nothing reads: a question now waits in its turn, in `calls`.
		const { call, ...kept } = value as { call?: string };
		if (call !== undefined) {
			plan.changed.push({ id, kind: "questions.pending", version: 1, content: kept });
		}
	}
	// `calendar.writes` goes whole (`dropUnread`): the calls whose change the app began to write. One that was told
	// nothing since is a change the app stopped in the middle of, which its card can't tell any more.
	for (const { conversation, value } of older.filter(({ kind }) => kind === "calendar.writes")) {
		if ((value as { calls: string[] }).calls.some((call) => !decided.has(`${conversation} ${call}`))) {
			plan.cutOff.push(conversation);
		}
	}
	// What comes next goes here, in the same conversion, before a version of the app that has it is released: the past
	// answers in the transcripts (`calendar.decision`, `library.grant` and `routines.decision`, which become
	// `approvals.decision`).
	return plan;
}

type Mode = "never" | "ask" | "auto" | "always";
type Modes = Record<string, Mode>;

/** The modes as an older version stored them, each beside what it was the mode of. */
type StoredTool = { name: string; mode?: unknown };
type StoredEntry = { id: string; tools: StoredTool[]; followed?: unknown; modesKept?: Record<string, unknown> };
type StoredReview = { id: string; connector: string; tools: StoredTool[] };
type StoredBuiltIn = { on?: boolean; key?: unknown; calendarId?: string };
type StoredCatalog = {
	entries: Record<string, StoredEntry>;
	builtIn: Record<string, StoredBuiltIn>;
	modes: Record<string, unknown>;
	reviews: Record<string, StoredReview>;
	/** In version 1 only: the entry marked as the family's apps service. */
	appsService?: string;
};
type StoredChoices = { people: unknown; modes?: Record<string, Record<string, Record<string, unknown>>> };

/**
 * Every mode goes to `approvals.modes`, by the name the model calls its tool by: the owner's, an added connector's as
 * another tool's; the ones proposed in a review that waits, by review; and each person's own, by person then connector.
 * One that is no mode stops the conversion, since nothing says what it stood for.
 */
function modesMoved(path: string, plan: Plan, catalog: Older | undefined, choices: Older | undefined): void {
	const read = (tool: string, mode: unknown): Mode => {
		if (mode === "never" || mode === "ask" || mode === "auto" || mode === "always") {
			return mode;
		}
		throw notRenamed(path, `the mode of the tool ${tool} can't be read, and it would be lost`);
	};
	const all = (modes: Record<string, unknown>): Modes =>
		Object.fromEntries(Object.entries(modes).map(([tool, mode]) => [tool, read(tool, mode)]));
	const ofTools = (connector: string, tools: readonly StoredTool[]): Modes =>
		Object.fromEntries(
			tools.map((tool) => {
				const name = mcpToolName(connector, tool.name);
				return [name, read(name, tool.mode)];
			}),
		);
	const withoutModes = <T extends { tools: StoredTool[] }>(holder: T) => ({
		...holder,
		tools: holder.tools.map(({ mode: _mode, ...tool }) => tool),
	});
	const modes = {
		tools: {} as Modes,
		reviews: {} as Record<string, Modes>,
		people: {} as Record<string, Record<string, Modes>>,
	};
	if (catalog !== undefined) {
		const { value } = catalog as { value: StoredCatalog };
		const { modes: set, ...kept } = catalog.version === 1 ? unmarked(value) : value;
		const entries = Object.values(kept.entries);
		const reviews = Object.values(kept.reviews);
		modes.tools = Object.assign(all(set), ...entries.map((entry) => ofTools(entry.id, entry.tools)));
		modes.reviews = Object.fromEntries(reviews.map((review) => [review.id, ofTools(review.connector, review.tools)]));
		plan.changed.push({
			id: catalog.id,
			kind: "connectors.catalog",
			version: 3,
			content: {
				...kept,
				builtIn: accountMoved(plan, kept.builtIn),
				entries: Object.fromEntries(Object.entries(kept.entries).map(([id, entry]) => [id, withoutModes(entry)])),
				reviews: Object.fromEntries(Object.entries(kept.reviews).map(([id, review]) => [id, withoutModes(review)])),
			},
		});
	}
	if (choices !== undefined) {
		const { modes: own, ...kept } = choices.value as StoredChoices;
		if (own !== undefined) {
			modes.people = Object.fromEntries(
				Object.entries(own).map(([person, connectors]) => [
					person,
					Object.fromEntries(Object.entries(connectors).map(([id, theirs]) => [id, all(theirs)])),
				]),
			);
			plan.changed.push({ id: choices.id, kind: "connectors.choices", version: 1, content: kept });
		}
	}
	if (catalog !== undefined || choices !== undefined) {
		plan.added.push({ kind: "approvals.modes", version: 1, scope: { kind: "session" }, content: modes });
	}
}

/**
 * What the owner chose for the app's own connectors, `builtIn`, without the calendar's account, which goes to
 * `calendar.account` with its key sealed as it is. A calendar's ID beside another connector's key was never read.
 */
function accountMoved(plan: Plan, builtIn: Readonly<Record<string, StoredBuiltIn>>): Record<string, StoredBuiltIn> {
	const { key, calendarId } = builtIn.calendar ?? {};
	if (key !== undefined || calendarId !== undefined) {
		plan.added.push({
			kind: "calendar.account",
			version: 1,
			scope: { kind: "session" },
			content: { key, calendarId },
		});
	}
	return Object.fromEntries(
		Object.entries(builtIn).map(([id, { calendarId: _named, key: kept, ...choice }]) => [
			id,
			kept === undefined || id === "calendar" ? choice : { ...choice, key: kept },
		]),
	);
}

/** The start of the names of the family's apps' tools, and those that went without a card before the owner said so. */
const APPS_TOOLS = "family-apps";
const APPS_GO = [
	"list_apps",
	"describe_app",
	"execute",
	"show_app",
	"ask_for_app_file",
	"docs",
	"build_app",
	"ask_for_data_file",
];

/** The tools of the family's apps service that a plain connector must not offer every conversation. */
const APPS_KEPT_BACK = [
	"docs",
	"build_app",
	"preview_app",
	"ask_for_data_file",
	"upload_file",
	"upload_app_file",
	"preview_call",
	"delete_app",
	"share_app",
	"revoke_share",
	"create_token",
	"issue_token",
	"list_tokens",
	"revoke_token",
	"create_webhook",
	"list_webhooks",
	"delete_webhook",
	"choose_login",
];

/**
 * A catalog of version 1, where the owner marked an entry as the family's apps service, `appsService`, as version 2
 * had it. The marked entry is a plain connector: the builder's tools, deleting an app and the panels' uploads go Never,
 * since they would now go to every conversation. The modes the owner gave its tools, but those the service's tools
 * start on anyway, go with the built-in connector's tools of the same name, unless the owner set one of those already.
 */
function unmarked({ appsService, ...old }: StoredCatalog): StoredCatalog {
	const entries = Object.fromEntries(
		Object.entries(old.entries).map(([id, { followed: _followed, modesKept: _kept, ...entry }]) => [
			id,
			id === appsService
				? {
						...entry,
						tools: entry.tools.map((tool) => (APPS_KEPT_BACK.includes(tool.name) ? { ...tool, mode: "never" } : tool)),
					}
				: entry,
		]),
	);
	const marked = appsService === undefined ? undefined : old.entries[appsService];
	const modes = { ...old.modes };
	const owners = [
		...(marked?.tools ?? []).map((tool): [string, unknown] => [tool.name, tool.mode]),
		...Object.entries(marked?.modesKept ?? {}),
	];
	for (const [tool, mode] of owners) {
		const name = mcpToolName(APPS_TOOLS, tool);
		if (mode !== (APPS_GO.includes(tool) ? "always" : "never") && !Object.hasOwn(modes, name)) {
			modes[name] = mode;
		}
	}
	return { ...old, entries, modes };
}

/** Cliquet's tokens, sealed as they are, go to `cliquet-apps.tokens`: by login, then by what each reaches. */
function tokensMoved(plan: Plan, credentials: Older | undefined): void {
	const { cliquet, ...kept } = (credentials?.value ?? {}) as { cliquet?: Record<string, unknown> };
	if (credentials === undefined || cliquet === undefined) {
		return;
	}
	plan.changed.push({ id: credentials.id, kind: "connectors.credentials", version: 1, content: kept });
	plan.added.push({
		kind: "cliquet-apps.tokens",
		version: 1,
		scope: { kind: "session" },
		content: { logins: cliquet },
	});
}

/** The extension a conversation that makes an app was given, the only one ever brought into one. */
const BUILDER = "mcp-family-apps-builder";

/**
 * What a conversation was allowed or given: the tools go to `approvals.allowances`, the builder to
 * `cliquet-apps.builder`, and its switches stay, in `connectors.switches`. The calls held for an answer, and those
 * allowed once, go: a call now waits in its turn (`gate.ts`).
 */
function conversationMoved(path: string, plan: Plan, { id, conversation, value }: Older): void {
	const {
		connectors,
		tools,
		brought = [],
	} = value as {
		connectors: Record<string, boolean>;
		tools?: Record<string, unknown>;
		brought?: string[];
	};
	const other = brought.find((extension) => extension !== BUILDER);
	if (other !== undefined) {
		throw notRenamed(
			path,
			`conversation ${conversation} was given ${other}, which this version of the app doesn't know`,
		);
	}
	const add = (kind: string, content: unknown) =>
		plan.added.push({
			kind,
			version: 1,
			scope: { kind: "conversation", conversationId: conversation },
			history: "latest",
			fork: "current",
			content,
		});
	if (tools !== undefined && Object.keys(tools).length > 0) {
		add("approvals.allowances", { tools });
	}
	if (brought.length > 0) {
		add("cliquet-apps.builder", { given: true });
	}
	plan.changed.push({ id, kind: "connectors.switches", version: 1, content: { connectors } });
}

/**
 * Store `content` as all there is of document `id`, under `kind`: its last revision becomes the whole value, at its own
 * number, and what came before it is deleted, so nothing keeps what moved.
 */
async function storeWhole(
	tx: SqliteExecutor,
	{ id, kind, version, content }: { id: number; kind: string; version: number; content: unknown },
): Promise<void> {
	await tx.run("UPDATE documents SET kind = ?1, record = json_set(record, '$.kind', ?1) WHERE id = ?2", kind, id);
	await tx.run(
		`DELETE FROM document_revisions WHERE document_id = ?1
			AND seq < (SELECT max(seq) FROM document_revisions WHERE document_id = ?1)`,
		id,
	);
	await tx.run(
		"UPDATE document_revisions SET kind = 'base', version = ?, content = ? WHERE document_id = ?",
		version,
		JSON.stringify(content),
		id,
	);
}

/** Delete what nothing can read any more: the calendar's writes, and the older documents no longer in use. */
async function dropUnread(tx: SqliteExecutor): Promise<void> {
	for (const statement of [
		"DELETE FROM document_revisions WHERE document_id IN",
		"DELETE FROM record_ids WHERE id IN",
		"DELETE FROM documents WHERE id IN",
	]) {
		await tx.run(
			`${statement} (SELECT id FROM documents WHERE kind = 'calendar.writes'
				OR retired_at IS NOT NULL AND kind IN (SELECT value FROM json_each(?)))`,
			JSON.stringify(Object.keys(READ).filter((kind) => kind !== MARK.kind)),
		);
	}
}
