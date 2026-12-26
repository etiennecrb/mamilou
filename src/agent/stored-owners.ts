// What an older version of the app stored, brought up to date before anything else reads the database: what one
// extension kept for another is its owner's now, and what nothing reads any more is gone. The connectors kept the modes
// of every tool, the tools a person allowed in a conversation, the family's apps' builder, Cliquet's tokens and the
// calendar's account. And the answers to cards that were messages, a kind for each card, are of one kind, the
// approvals'. It runs after the renaming (`stored-names.ts`).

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

/** A message as it is stored: of which kind, and what it keeps beside what the model reads. */
type Message = { kind: string; data?: unknown };

/** The answers to cards that were messages: those in the transcripts, by their row, and the queues with one waiting. */
type Answers = {
	placed: (Message & { id: number; conversation: number })[];
	queues: { id: number; conversation: number; version: number; items: Waiting[] }[];
};
/** An item of a conversation's queue, with the message it becomes. */
type Waiting = { entry?: Message };

/**
 * What the conversion writes: new documents, and what the older ones hold now, under `kind`; and the messages that
 * change, by their row. And what it says after: the conversations where a change to the calendar was cut off
 * (`cutOff`), and those with an answer it can't read (`unread`).
 */
type Plan = {
	added: NewDocument[];
	changed: { id: number; kind: string; version: number; content: unknown }[];
	answers: (Message & { id: number })[];
	cutOff: number[];
	unread: number[];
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
		const { added, changed, answers, cutOff, unread } = planned(path, older, await pastAnswers(db, storage));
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
			for (const answer of answers) {
				await storeAnswer(tx, answer);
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
		if (answers.length > 0) {
			console.log(`made one kind of the past answers to cards: ${answers.length} messages`);
		}
		for (const conversation of unread) {
			console.error(
				`a past answer to a card in conversation ${conversation} can't be read: it is kept, and shows as the text the ` +
					"model read",
			);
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

/** The kinds of an answer to a card that was a message. That of the questions stays as it is. */
const ANSWERS = ["approvals.decision", "calendar.decision", "library.grant", "routines.decision"];

/** The answers to cards that were messages, in the transcripts and in the queues. */
async function pastAnswers(db: SqliteExecutor, storage: SqliteStorage): Promise<Answers> {
	const kinds = JSON.stringify(ANSWERS);
	const rows = await db.all<{ id: number; conversation: number; kind: string; data: string | null }>(
		`SELECT id, conversation_id AS conversation, record ->> '$.kind' AS kind, record -> '$.data' AS data FROM entries
			WHERE record ->> '$.kind' IN (SELECT value FROM json_each(?)) ORDER BY id`,
		kinds,
	);
	const placed = rows.map(({ data, ...row }) => ({ ...row, data: data === null ? undefined : JSON.parse(data) }));
	const waiting = await db.all<{ id: number; conversation: number }>(
		`SELECT id, owner_id AS conversation FROM documents
			WHERE kind = 'pi.inbox' AND retired_at IS NULL AND EXISTS (SELECT 1 FROM document_revisions, json_each(?)
				WHERE document_id = documents.id AND instr(content, '"' || value || '"') > 0) ORDER BY id`,
		kinds,
	);
	const queues: Answers["queues"] = [];
	for (const row of waiting) {
		const stored = await storage.document(row.id as DocumentId, "current", BACKGROUND_CONTEXT);
		const { items } = (stored?.value ?? {}) as { items?: Waiting[] };
		if (stored === undefined || !Array.isArray(items)) {
			throw new Error(`document ${row.id} (pi.inbox) can't be read`);
		}
		// The rows say what the queue ever held: one whose answers were all taken up stays as it is.
		if (items.some(({ entry }) => entry !== undefined && ANSWERS.includes(entry.kind))) {
			queues.push({ ...row, version: stored.version, items });
		}
	}
	return { placed, queues };
}

/** Every change to make of `older` and of `answers`, or an error that says why nothing is changed. */
function planned(path: string, older: readonly Older[], answers: Answers): Plan {
	for (const { kind, version } of older) {
		if (READ[kind]?.includes(version) !== true) {
			throw notRenamed(path, `${kind} is at version ${version}, which this version of the app can't read`);
		}
	}
	const plan: Plan = { added: [], changed: [], answers: [], cutOff: [], unread: [] };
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
	const decided = decidedCalls(answers);
	for (const { conversation, value } of older.filter(({ kind }) => kind === "calendar.writes")) {
		if ((value as { calls: string[] }).calls.some((call) => !decided.has(`${conversation} ${call}`))) {
			plan.cutOff.push(conversation);
		}
	}
	answersMoved(plan, answers);
	return plan;
}

/** The calls that proposed a change to the calendar and were told what became of it, each after its conversation. */
function decidedCalls({ placed, queues }: Answers): ReadonlySet<string> {
	const waiting = queues.flatMap(({ conversation, items }) =>
		items.flatMap(({ entry }) => (entry === undefined ? [] : [{ ...entry, conversation }])),
	);
	return new Set(
		[...placed, ...waiting]
			.filter(({ kind }) => kind === "calendar.decision")
			.map(({ conversation, data }) => `${conversation} ${(data as { call?: unknown } | null | undefined)?.call}`),
	);
}

/**
 * Every answer to a card that was a message becomes an `approvals.decision`: the call, its tool, whether it was allowed,
 * what was picked on the card, and what the app, which carried it out itself, made of it (`outcome`). What the model
 * read of it does not change.
 *
 * One that can't be read decides on nothing any more, unlike a mode: it doesn't keep the app from starting. It is kept
 * whole as a plain message, `pi.user`, which shows the text the model read, and the app says so.
 */
function answersMoved(plan: Plan, { placed, queues }: Answers): void {
	const moved = (message: Message, conversation: number): Message => {
		const data = answerOf(message);
		if (data === undefined) {
			plan.unread.push(conversation);
			return { ...message, kind: "pi.user" };
		}
		return { ...message, kind: "approvals.decision", data };
	};
	for (const { id, conversation, kind, data } of placed) {
		const answer = moved({ kind, data }, conversation);
		// Those the approvals had already are of that shape, with nothing carried out.
		if (answer.kind !== kind) {
			plan.answers.push({ id, ...answer });
		}
	}
	for (const { id, conversation, version, items } of queues) {
		const content = {
			items: items.map((item) =>
				item.entry !== undefined && ANSWERS.includes(item.entry.kind)
					? { ...item, entry: moved(item.entry, conversation) }
					: item,
			),
		};
		plan.changed.push({ id, kind: "pi.inbox", version, content });
	}
}

/** What an older answer to a card keeps: the fields of each kind, and of all of them the call, who, and when a limit kept it. */
type StoredAnswer = {
	call?: unknown;
	by?: unknown;
	withheld?: unknown;
	tool?: unknown;
	answer?: unknown;
	action?: unknown;
	events?: unknown;
	allowed?: unknown;
	refused?: unknown;
	gone?: unknown;
	approved?: unknown;
	title?: unknown;
	missed?: unknown;
};

/** What an answer to a card keeps now, from what an older version kept; `undefined` when it can't be read. */
function answerOf({ kind, data }: Message): object | undefined {
	const stored = (typeof data === "object" && data !== null ? data : {}) as StoredAnswer;
	const { call, by, withheld, ...outcome } = stored;
	if (typeof call !== "string" || (by !== undefined && typeof by !== "string")) {
		return undefined;
	}
	const whose = { ...(by === undefined ? {} : { by }), ...(withheld === undefined ? {} : { withheld }) };
	const carriedOut = (tool: string, picked: boolean, choice: unknown[] | undefined, made: object) => ({
		call,
		tool,
		answer: picked ? "once" : "refuse",
		...(picked && choice !== undefined ? { choice } : {}),
		outcome: made,
		...whose,
	});
	const { action = "create" } = outcome;
	const known = action === "create" || action === "update" || action === "delete";
	switch (kind) {
		case "approvals.decision":
			return typeof stored.tool === "string" && ["once", "always", "refuse"].includes(stored.answer as string)
				? stored
				: undefined;
		case "calendar.decision": {
			const { events } = outcome;
			if (outcome.action === undefined || !known || !Array.isArray(events) || !events.every(isEvent)) {
				return undefined;
			}
			// What was picked, by its place on the card: whatever became of it, but a no.
			const choice = events.flatMap(({ result }, index) => (result === "refused" ? [] : [index]));
			return carriedOut(`calendar_${action}`, choice.length > 0, choice, outcome);
		}
		case "library.grant": {
			const { allowed, refused, gone = [] } = outcome;
			return isPaths(allowed) && isPaths(refused) && isPaths(gone)
				? carriedOut("library_request", allowed.length > 0, allowed, outcome)
				: undefined;
		}
		case "routines.decision": {
			const { approved, title, missed } = outcome;
			if (!known || typeof approved !== "boolean" || typeof title !== "string") {
				return undefined;
			}
			if (missed !== undefined && missed !== "stale" && missed !== "gone") {
				return undefined;
			}
			const tool = action === "delete" ? "schedule_delete" : "schedule_propose";
			return carriedOut(tool, approved, undefined, { ...outcome, action });
		}
		default:
			return undefined;
	}
}

/** Whether `event` says what became of one event of a change to the calendar. */
function isEvent(event: unknown): event is { title: string; result: string } {
	const { title, result } = (event ?? {}) as { title?: unknown; result?: unknown };
	return typeof title === "string" && ["done", "refused", "failed", "unknown"].includes(result as string);
}

const isPaths = (paths: unknown): paths is string[] =>
	Array.isArray(paths) && paths.every((path) => typeof path === "string");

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

/** Give message `id` its kind and what it keeps, and leave the rest of its row to the letter: the model read it. */
async function storeAnswer(tx: SqliteExecutor, { id, kind, data }: Message & { id: number }): Promise<void> {
	await tx.run(
		data === undefined
			? "UPDATE entries SET record = json_set(record, '$.kind', ?1) WHERE id = ?2"
			: "UPDATE entries SET record = json_set(record, '$.kind', ?1, '$.data', json(?3)) WHERE id = ?2",
		...(data === undefined ? [kind, id] : [kind, id, JSON.stringify(data)]),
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
