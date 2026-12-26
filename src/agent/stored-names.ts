// What an older version of the app stored, brought up to date before anything else reads the database: the names of what
// a feature stores, which are its extension's now, and the older words inside it.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { SqliteExecutor } from "@earendil-works/chord/sqlite";
import type { DocumentId } from "@earendil-works/pi-durable";
import { CURRENT_SQLITE_SCHEMA_VERSION, type SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { openDatabase } from "../extensions/conversations/threads.ts";

/**
 * Each older name with its new one: of the documents, the messages in a conversation, the background tasks, and the
 * extensions a conversation switched on or off. This is history: every name here, and in this module, is written out,
 * never one of the app's own constants, or a later renaming would change what this one does.
 */
export const STORED_NAMES = {
	documents: {
		"app.thread": "conversations.access",
		"app.title": "conversations.title",
		"app.fork": "conversations.lineage",
		"app.model": "conversations.model",
		"app.files": "conversations.files",
		"app.people": "people.profiles",
		"app.removals": "people.removals",
		"app.push": "notifications.devices",
		"app.clocks": "jobs.home",
		"app.asking": "questions.pending",
		"app.notes": "notes.notebook",
		"app.note-history": "notes.versions",
		"app.notes-seen": "notes.seen",
		"app.library": "library.files",
		"app.schedules": "routines.definitions",
		"app.schedule-runs": "routines.latest-runs",
		"app.connectors": "connectors.catalog",
		"app.connections": "connectors.choices",
		"app.sign-ins": "connectors.credentials",
		"app.allowed": "connectors.allowed",
		"app.calendar-writes": "calendar.writes",
		"app.apps": "cliquet-apps.lists",
		"app.cliquet-people": "cliquet-apps.accounts",
		"app.usage-day": "usage.day",
		"app.usage-month": "usage.month",
		"app.usage-limits": "usage.limits",
		"app.spend": "usage.conversation",
		"app.sandbox": "sandbox.ownership",
	},
	entries: {
		"app.message": "conversations.message",
		"app.notice": "conversations.notice",
		"app.recap": "conversations.steps-recap",
		"app.answer": "questions.answer",
		"app.approval": "approvals.decision",
		"app.grant": "library.grant",
		"app.calendar": "calendar.decision",
		"app.scheduling": "routines.decision",
		"app.scheduled": "routines.message",
		"app.screenMessage": "cliquet-apps.screen-message",
	},
	tasks: {
		"app.schedule-clock": "routines.clock",
		"app.schedule-run": "routines.run",
		"app.withhold": "usage.blocked-messages",
		"app.ceiling-stop": "usage.ceiling-stop",
		"app.job": "jobs.clock",
	},
	extensions: {
		claudine: "mamilou",
		"conversation-search": "conversations",
		schedules: "routines",
		"tool-search": "connectors",
		apps: "cliquet-apps",
		map: "maps",
		commons: "images",
		workspace: "sandbox",
		limits: "usage",
		clocks: "jobs",
	},
} as const;

/**
 * The older words inside what is stored, by the new name of what holds them: a property's name, or what it holds. The
 * tools the model calls, with their parameters, and the prompt's sections keep the word "schedule": it is the one people
 * and the model read.
 */
const STORED_WORDS: Record<"documents" | "entries" | "tasks", Record<string, (stored: unknown) => unknown>> = {
	documents: {
		"conversations.access": renameProperty([], "schedule", "routine"),
		"routines.definitions": renameProperty([], "schedules", "routines"),
		"usage.conversation": renameProperty(["payer"], "scheduled", "routine"),
		"usage.day": changeValue(["requests", "each", "kind"], "scheduled", "routine"),
		"library.files": changeValue(["files", "each", "describedBy"], "claudine", "assistant"),
	},
	entries: {
		"routines.message": renameProperty(["data"], "schedule", "routine"),
		"routines.decision": renameProperty(["data"], "schedule", "routine"),
		// Of the tools' results, only those of the two that propose something say it.
		"pi.tool-result": (record) =>
			at(record, ["model", "each"], (message) =>
				["schedule_propose", "schedule_delete"].includes((message as { toolName: string }).toolName)
					? renameProperty(["details"], "schedule", "routine")(message)
					: message,
			),
	},
	tasks: {
		"routines.clock": renameProperty(["input"], "schedule", "routine"),
		"routines.run": renameProperty(["input"], "schedule", "routine"),
	},
};

/** How the ids that keep a message from being sent twice start: a run's first, a decision's, and one a limit kept. */
const REQUEST_IDS = {
	"schedule:": "routine-run:",
	"scheduling:": "routine:",
	"withheld:scheduling:": "withheld:routine:",
};

/** The same table, asked for a name it may not have. */
const NAMES: Record<keyof typeof STORED_NAMES, Readonly<Record<string, string>>> = STORED_NAMES;

/**
 * The document that says the names are up to date. It keeps an older name, the first that older versions read at their
 * start, at a version they don't know: they stop there, where they would otherwise find none of their documents and
 * start over as if the database were empty. By then only Pi Durable has written, that the tasks under way start again.
 * Nothing else in the app defines or reads it.
 */
const MARK = { kind: "app.sandbox", version: 2 };

/**
 * The Pi Durable schema the SQL below was written against, as `PURGE_SCHEMA_VERSION` in `threads.ts`. With a release
 * that migrates it, no database without the mark opens, a new one included, until this code is checked against the new
 * schema and this number changed.
 */
export const SCHEMA_VERSION = 3;

/** The extension a scheduled run's conversation had until the run ended, and the tools it is now offered instead. */
const RUN_EXTENSION = "scheduled-run";
const RUN_TOOLS = ["nothing_to_report", "schedule_pause"];

/** A conversation's own choices, as Pi Durable stores them: edits of the app's list, or a whole list. */
type Edits = { add?: string[]; remove?: string[] };
type Choice = string[] | Edits;
type StoredAgent = { extensions?: Choice | null; modelTools?: Choice | null };

/**
 * Bring the names and the words stored in the database at `path` up to date, all in one transaction, or throw and leave
 * them as they were. What is under an `app.` name the table doesn't have stays as it is, and is told: this deletes
 * nothing. It runs before anything else opens the file, and once: a database that has the mark is left as it is.
 */
export async function renameStored(path: string): Promise<void> {
	const context = BACKGROUND_CONTEXT;
	const { db, storage } = await openDatabase(path);
	try {
		// Asked before the schema's version: a database already renamed opens whatever that is.
		const mark = await storage.findDocument({ kind: MARK.kind, scope: { kind: "session" } }, "current", context);
		const stored = mark === undefined ? undefined : await storage.document(mark.id, "current", context);
		if (stored !== undefined && stored.version >= MARK.version) {
			return;
		}
		if (CURRENT_SQLITE_SCHEMA_VERSION !== SCHEMA_VERSION) {
			throw notRenamed(
				path,
				`its format is version ${CURRENT_SQLITE_SCHEMA_VERSION} of Pi Durable's, and this version of the app renames ` +
					`version ${SCHEMA_VERSION} only`,
			);
		}
		// Read before the transaction, as `storage` can't be asked within it. Nothing else writes in the file.
		const whole = await wholeDocuments(db, storage);
		const { renamed, unknown } = await db.transaction(async (tx) => {
			const twice = await storedTwice(tx);
			if (twice.length > 0) {
				throw notRenamed(path, `it holds the same data under an older name and its new one: ${twice.join(", ")}`);
			}
			const done = {
				renamed: { ...(await renameAll(tx, path)), "words inside": await convertWords(tx, whole) },
				unknown: await unknownNames(tx),
			};
			// Last: the mark has an older name.
			await writeMark(tx);
			return done;
		});
		const counts = Object.entries(renamed).filter(([, count]) => count > 0);
		if (counts.length > 0) {
			console.log(
				`renamed what an older version stored: ${counts.map(([what, count]) => `${what} ${count}`).join(", ")}`,
			);
		}
		if (unknown.length > 0) {
			console.log(`left as it is, stored under names this version doesn't know: ${unknown.join(", ")}`);
		}
	} finally {
		await storage.close(context);
	}
}

/** A database that can't be brought up to date: its message is for the person who runs the app. */
export class NotRenamed extends Error {}

/** Why what is stored stays as it is, and what the person can do about it. */
export function notRenamed(path: string, why: string): NotRenamed {
	return new NotRenamed(
		`What is stored in ${path} can't be brought up to date: ${why}. Nothing in it was changed. To go back to the ` +
			"version you ran before, put back the copy of the data made before the update.",
	);
}

/** The older names that are in use beside their new one: which of the two is the family's data can't be told. */
async function storedTwice(tx: SqliteExecutor): Promise<string[]> {
	const rows = await tx.all<{ kind: string }>("SELECT DISTINCT kind FROM documents WHERE retired_at IS NULL");
	const alive = new Set(rows.map((row) => row.kind));
	return Object.entries(NAMES.documents)
		.filter(([older, name]) => alive.has(older) && alive.has(name))
		.map(([older, name]) => `${older} and ${name}`);
}

/** Rename everything, whatever its state, and count it. The indexed `kind` columns repeat what the records say. */
async function renameAll(tx: SqliteExecutor, path: string) {
	return {
		documents: await tx.runCounted(
			`UPDATE documents SET kind = name.value, record = json_set(record, '$.kind', name.value)
				FROM json_each(?) AS name WHERE documents.kind = name.key`,
			JSON.stringify(NAMES.documents),
		),
		messages: await tx.runCounted(
			`UPDATE entries SET record = json_set(record, '$.kind', name.value)
				FROM json_each(?) AS name WHERE entries.record ->> '$.kind' = name.key`,
			JSON.stringify(NAMES.entries),
		),
		tasks: await tx.runCounted(
			`UPDATE tasks SET kind = name.value, record = json_set(record, '$.kind', name.value)
				FROM json_each(?) AS name WHERE tasks.kind = name.key`,
			JSON.stringify(NAMES.tasks),
		),
		"request ids": await renameRequests(tx),
		"messages waiting": await rewrite(tx, "pi.inbox", ({ content }) => JSON.parse(content, waitingRenamed)),
		"conversations' extensions": await rewrite(tx, "pi.agent", ({ kind, content }) => {
			// Pi Durable stores this document whole each time. A change of it names an extension by its place in a list.
			if (kind !== "base") {
				throw notRenamed(path, "a conversation's extensions are stored as a change, which this version can't read");
			}
			return agentRenamed(JSON.parse(content));
		}),
	};
}

type Revision = { document_id: number; seq: number; kind: string; content: string };

/** Store what `renamed` makes of every revision of the documents of `kind`, where it differs, and count those. */
async function rewrite(tx: SqliteExecutor, kind: string, renamed: (revision: Revision) => unknown): Promise<number> {
	const revisions = await tx.all<Revision>(
		`SELECT document_id, seq, document_revisions.kind, content FROM documents
			JOIN document_revisions ON document_id = documents.id WHERE documents.kind = ?`,
		kind,
	);
	let count = 0;
	for (const revision of revisions) {
		const content = JSON.stringify(renamed(revision));
		if (content !== revision.content) {
			await tx.run(
				"UPDATE document_revisions SET content = ? WHERE document_id = ? AND seq = ?",
				content,
				revision.document_id,
				revision.seq,
			);
			count += 1;
		}
	}
	return count;
}

/** A waiting message is stored in its conversation's queue as the `entry` it becomes, whole or in a change of it. */
function waitingRenamed(key: string, stored: unknown): unknown {
	const kind = key === "entry" ? (stored as { kind?: string } | null)?.kind : undefined;
	const name = kind === undefined ? undefined : NAMES.entries[kind];
	if (name === undefined) {
		return stored;
	}
	const entry = { ...(stored as object), kind: name };
	return STORED_WORDS.entries[name]?.(entry) ?? entry;
}

/** Rename how request ids start, and count them. The indexed column repeats what the record says. */
async function renameRequests(tx: SqliteExecutor): Promise<number> {
	return tx.runCounted(
		`UPDATE submissions SET request_id = start.value || substr(request_id, length(start.key) + 1),
				record = json_set(record, '$.requestId', start.value || substr(request_id, length(start.key) + 1))
			FROM json_each(?) AS start WHERE substr(request_id, 1, length(start.key)) = start.key`,
		JSON.stringify(REQUEST_IDS),
	);
}

type Whole = { id: number; name: string; value: unknown };

/**
 * The documents with older words, as they are now, by their new name. Pi Durable keeps nothing of them but that, as a
 * whole value and the changes since, which would name a word by its place: each is stored again whole.
 */
async function wholeDocuments(db: SqliteExecutor, storage: SqliteStorage): Promise<Whole[]> {
	const older = Object.entries(NAMES.documents).filter(([, name]) => name in STORED_WORDS.documents);
	const rows = await db.all<{ id: number; name: string }>(
		`SELECT documents.id AS id, name.value AS name FROM documents JOIN json_each(?) AS name ON documents.kind = name.key
			WHERE retired_at IS NULL`,
		JSON.stringify(Object.fromEntries(older)),
	);
	const whole: Whole[] = [];
	for (const row of rows) {
		const stored = await storage.document(row.id as DocumentId, "current", BACKGROUND_CONTEXT);
		whole.push({ ...row, value: stored?.value });
	}
	return whole;
}

/** Convert the older words inside what is stored, renamed already, and count what held some. */
async function convertWords(tx: SqliteExecutor, whole: readonly Whole[]): Promise<number> {
	let count = 0;
	for (const { id, name, value } of whole) {
		const content = JSON.stringify(value);
		const converted = JSON.stringify(STORED_WORDS.documents[name]?.(value));
		// The latest revision becomes the whole value, at its own number and version.
		await tx.run(
			`DELETE FROM document_revisions WHERE document_id = ?1
				AND seq < (SELECT max(seq) FROM document_revisions WHERE document_id = ?1)`,
			id,
		);
		await tx.run("UPDATE document_revisions SET kind = 'base', content = ? WHERE document_id = ?", converted, id);
		count += converted === content ? 0 : 1;
	}
	for (const table of ["entries", "tasks"] as const) {
		// All the words there are this one property: the rows without it, most of the tools' results, are not read.
		const rows = await tx.all<{ id: number; name: string; record: string }>(
			`SELECT id, record ->> '$.kind' AS name, record FROM ${table}
				WHERE instr(record, '"schedule":') > 0 AND name IN (SELECT value FROM json_each(?))`,
			JSON.stringify(Object.keys(STORED_WORDS[table])),
		);
		for (const { id, name, record } of rows) {
			const converted = JSON.stringify(STORED_WORDS[table][name]?.(JSON.parse(record)));
			if (converted !== record) {
				await tx.run(`UPDATE ${table} SET record = ? WHERE id = ?`, converted, id);
				count += 1;
			}
		}
	}
	return count;
}

/** What renames property `older` of the object at `path`. */
function renameProperty(path: readonly string[], older: string, name: string): (stored: unknown) => unknown {
	return (stored) =>
		at(stored, path, (holder) =>
			Object.fromEntries(Object.entries(holder as object).map(([key, held]) => [key === older ? name : key, held])),
		);
}

/** What puts `now` where `path` leads to `older`. */
function changeValue(path: readonly string[], older: string, now: string): (stored: unknown) => unknown {
	return (stored) => at(stored, path, (held) => (held === older ? now : held));
}

/** `stored` with `change` made where `path` leads, `each` being every item of a list. Without that place, as it is. */
function at(stored: unknown, path: readonly string[], change: (held: unknown) => unknown): unknown {
	const [step, ...rest] = path;
	if (step === undefined) {
		return change(stored);
	}
	if (step === "each") {
		return (stored as unknown[]).map((item) => at(item, rest, change));
	}
	const held = (stored as Record<string, unknown>)[step];
	return held === undefined ? stored : { ...(stored as object), [step]: at(held, rest, change) };
}

/** A conversation's agent with its extensions renamed, and a run under way given its two tools in place of its own. */
function agentRenamed(agent: StoredAgent): StoredAgent {
	const { extensions, modelTools } = agent;
	if (extensions === undefined || extensions === null) {
		return agent;
	}
	const choice = choiceRenamed(extensions);
	const renamed: StoredAgent = { ...agent, extensions: choice };
	const added = Array.isArray(extensions) ? extensions : extensions.add;
	if (added?.includes(RUN_EXTENSION) !== true) {
		return renamed;
	}
	// Edits that only made the conversation a run's say nothing any more. A list left empty still says "none".
	if (!Array.isArray(choice) && Object.values(choice).flat().length === 0) {
		delete renamed.extensions;
	}
	// A whole list of tools stays: it is all the conversation is offered.
	if (!Array.isArray(modelTools)) {
		renamed.modelTools = { ...modelTools, add: [...new Set([...(modelTools?.add ?? []), ...RUN_TOOLS])] };
	}
	return renamed;
}

function choiceRenamed(choice: Choice): Choice {
	if (Array.isArray(choice)) {
		return choice.flatMap(namesInList);
	}
	const { add, remove } = choice;
	return {
		...choice,
		...(add === undefined ? {} : { add: add.flatMap(namesInEdit) }),
		...(remove === undefined ? {} : { remove: remove.flatMap(namesInEdit) }),
	};
}

/** What `extension` is named now, in an edit of the app's list. */
function namesInEdit(extension: string): string[] {
	return extension === RUN_EXTENSION ? [] : [NAMES.extensions[extension] ?? extension];
}

/** What stands for `extension` in a whole list, where the extensions split from it must be named too. */
function namesInList(extension: string): string[] {
	if (extension === "claudine") {
		return ["mamilou", "questions", "plan"];
	}
	return extension === "notes" ? ["people", "notes"] : namesInEdit(extension);
}

/** The `app.` names still stored once the table's are gone, of documents, tasks and messages. */
async function unknownNames(tx: SqliteExecutor): Promise<string[]> {
	const rows = await tx.all<{ kind: string }>(
		`SELECT kind FROM documents WHERE kind GLOB 'app.*'
			UNION SELECT kind FROM tasks WHERE kind GLOB 'app.*'
			UNION SELECT record ->> '$.kind' FROM entries WHERE record ->> '$.kind' GLOB 'app.*'
			ORDER BY 1`,
	);
	return rows.map((row) => row.kind);
}

/** Write the mark. */
const writeMark = (tx: SqliteExecutor) =>
	addDocument(tx, { kind: MARK.kind, version: MARK.version, scope: { kind: "session" }, content: {} });

/** A document to store, as Pi Durable has it: with its scope, how it is kept and forked when it is a conversation's. */
export type NewDocument = {
	kind: string;
	version: number;
	content: unknown;
} & ({ scope: { kind: "session" } } | { scope: object; history: string; fork: string });

/**
 * Store `document` inside `tx` as Pi Durable stores a document's first revision, with the next id and the next commit's
 * number, in the columns of the schema `SCHEMA_VERSION` says.
 */
export async function addDocument(tx: SqliteExecutor, document: NewDocument): Promise<void> {
	const next = await tx.get<{ id: string; seq: number }>("SELECT next_id AS id, next_seq AS seq FROM durable_metadata");
	if (next === undefined) {
		throw new Error("the database has no next id");
	}
	const { seq } = next;
	const id = Number(next.id);
	const { kind, version, content, ...kept } = document;
	const { scope } = kept as { scope: { kind: string; conversationId?: number } };
	await tx.run("INSERT INTO record_ids (id, record_type) VALUES (?, 'document')", id);
	await tx.run(
		`INSERT INTO documents (id, kind, family, key_value, scope_kind, owner_id, created_at, record)
			VALUES (?, ?, 0, '', ?, ?, ?, ?)`,
		id,
		kind,
		scope.kind,
		scope.conversationId ?? 0,
		seq,
		JSON.stringify({ id, kind, ...kept, createdAt: seq }),
	);
	await tx.run(
		"INSERT INTO document_revisions (document_id, seq, kind, version, content) VALUES (?, ?, 'base', ?, ?)",
		id,
		seq,
		version,
		JSON.stringify(content),
	);
	await tx.run("UPDATE durable_metadata SET next_id = ?, next_seq = ?", String(id + 1), seq + 1);
}
