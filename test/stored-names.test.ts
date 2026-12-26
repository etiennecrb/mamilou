// What an older version stored: every name becomes the one of today's table, the words inside become today's, and nothing
// else changes, once, all of it or none; and an older version refuses the database after. It starts from what the app
// stored before (`stored-names.sql`), and every name is written out here, as in the module: the app's own may change
// again.
import "./instance.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { apply } from "@earendil-works/chord/delta";
import { createRegistry, defineDoc, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { buildModels } from "../src/agent/build-models.ts";
import { renameStored, STORED_NAMES } from "../src/agent/stored-names.ts";
import { FAUX_MODELS } from "../src/config.ts";
import { namesIn } from "./names.ts";
import { bothNames, OLDER, type Row, type Rows, rowsOf } from "./older-database.ts";

/**
 * What the older database lacks: a decision on a schedule waiting for its turn, one that a limit kept, a schedule
 * deleted on a card, as well as the word where it stays (the call's own argument, another tool's result), changes of
 * the schedules and of the library since they were stored whole, and a library retired, of which nothing is kept.
 */
const MORE = `
	INSERT INTO record_ids VALUES (9001, 'entry'), (9002, 'entry'), (9003, 'entry'), (9004, 'submission'),
		(9006, 'document');
	INSERT INTO documents VALUES (9006, 'app.library', 1, '9', 'session', 0, 1, 2,
		'{"id":9006,"kind":"app.library","key":"9","scope":{"kind":"session"},"createdAt":1,"retiredAt":2}');
	INSERT INTO entries SELECT record ->> 'id', record ->> 'conversationId', NULL, 9001, record FROM (
		SELECT column1 AS record FROM (VALUES
			('{"kind":"pi.assistant","model":[{"role":"assistant","content":[{"type":"toolCall","id":"call-1","name":"schedule_delete","arguments":{"schedule":1}}]}],"id":9001,"conversationId":1}'),
			('{"kind":"pi.tool-result","model":[{"role":"toolResult","toolCallId":"call-1","toolName":"schedule_delete","content":[],"details":{"schedule":{"action":"delete","id":1}}}],"id":9002,"conversationId":1}'),
			('{"kind":"pi.tool-result","model":[{"role":"toolResult","toolCallId":"call-2","toolName":"mcp__trains__times","content":[],"details":{"schedule":"at 8"}}],"id":9003,"conversationId":1}')
		));
	INSERT INTO submissions VALUES (9004, 1, 'withheld:scheduling:call-1', 'done',
		'{"conversationId":1,"requestId":"withheld:scheduling:call-1","type":"write","status":"done","entry":9001,"id":9004}');
	INSERT INTO document_revisions SELECT id, 9001, 'delta', 1, CASE kind
			WHEN 'pi.inbox' THEN '[["p",["items"],1,0,[{"id":9005,"mode":"followUp","content":"no","entry":{"kind":"app.scheduling","data":{"call":"call-1","approved":true,"schedule":1}}}]]]'
			WHEN 'app.schedules' THEN '[["s",["schedules",0,"paused"],true]]'
			ELSE '[["s",["files",0,"describedBy"],"you"]]' END
		FROM documents WHERE (kind = 'pi.inbox' AND owner_id = 1) OR kind = 'app.schedules'
			OR (kind = 'app.library' AND key_value = '2');
	UPDATE durable_metadata SET next_id = '9007', next_seq = 9002;`;

/** A path for a database, with nothing at it yet. */
function newPath(t: TestContext): string {
	const dir = mkdtempSync(join(tmpdir(), "mamilou-names-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return join(dir, "app.sqlite");
}

function run(path: string, sql: string): void {
	const db = new DatabaseSync(path);
	db.exec(sql);
	db.close();
}

/** The older database, with `sql` run on it. */
function olderDatabase(t: TestContext, sql = ""): string {
	const path = newPath(t);
	run(path, OLDER + sql);
	return path;
}

/** What the step prints, in place of printing it. */
function printed(t: TestContext) {
	const lines: string[] = [];
	for (const method of ["log", "error"] as const) {
		t.mock.method(console, method, (line: string) => lines.push(line));
	}
	return lines;
}

const kindOf = (row: Row) => (JSON.parse(row.record as string) as { kind: string }).kind;

/** The revisions of the documents of `kind`, by document and number, what they hold as a value. */
function revisionsOf(rows: Rows, kind: string): Map<string, unknown> {
	const ids = new Set(rows.documents?.filter((row) => row.kind === kind).map((row) => row.id));
	return new Map(
		(rows.document_revisions ?? [])
			.filter((row) => ids.has(row.document_id as number))
			.map((row) => [`${row.document_id}/${row.seq}`, JSON.parse(row.content as string)]),
	);
}

type Agent = { extensions?: string[] | { add?: string[]; remove?: string[] }; modelTools?: unknown };

/** The extensions named in every conversation's choices. */
const extensionsNamed = (rows: Rows) =>
	new Set(
		[...revisionsOf(rows, "pi.agent").values()].flatMap((agent) =>
			Object.values((agent as Agent).extensions ?? {}).flat(),
		),
	);

/** Whether `agent` is one the step does more to than rename: a run under way's, or one with a whole list. */
const isRemade = ({ extensions }: Agent) =>
	Array.isArray(extensions) || extensions?.add?.includes("scheduled-run") === true;

const turned = (names: Readonly<Record<string, string>>) =>
	Object.fromEntries(Object.entries(names).map(([older, name]) => [name, older]));

/** The documents with older words inside, whose changes since they were stored whole are stored whole too. */
const WHOLE = ["app.thread", "app.schedules", "app.spend", "app.usage-day", "app.library"];

/** `rows` with each document of `WHOLE` in one revision, its latest, as it is now. */
function madeWhole(rows: Rows): Rows {
	const ids = new Set(rows.documents?.filter((row) => WHOLE.includes(row.kind as string)).map((row) => row.id));
	const revisions: Row[] = [];
	for (const row of rows.document_revisions ?? []) {
		const before = revisions.at(-1);
		if (row.kind === "delta" && ids.has(row.document_id as number) && before !== undefined) {
			const value = apply(JSON.parse(before.content as string), JSON.parse(row.content as string));
			revisions[revisions.length - 1] = { ...row, kind: "base", content: JSON.stringify(value) };
		} else {
			revisions.push(row);
		}
	}
	return { ...rows, document_revisions: revisions };
}

/** Puts `older` back in the name of property `name`, in the object under `holder` (none for the whole). */
const named = (holder: string, name: string, older: string) => (key: string, held: unknown) =>
	key === holder && typeof held === "object" && held !== null && !Array.isArray(held)
		? Object.fromEntries(Object.entries(held).map(([own, value]) => [own === name ? older : own, value]))
		: held;

/** Puts the older words back in what is stored under each name: each place is one the step must have changed. */
const OLDER_WORDS: Record<string, (key: string, held: unknown) => unknown> = {
	"conversations.access": named("", "routine", "schedule"),
	"routines.definitions": named("", "routines", "schedules"),
	"usage.conversation": named("payer", "routine", "scheduled"),
	"usage.day": (key, held) => (key === "kind" && held === "routine" ? "scheduled" : held),
	"library.files": (key, held) => (key === "describedBy" && held === "assistant" ? "claudine" : held),
	"routines.message": named("data", "routine", "schedule"),
	"routines.decision": named("data", "routine", "schedule"),
	"pi.tool-result": named("details", "routine", "schedule"),
	"routines.clock": named("input", "routine", "schedule"),
	"routines.run": named("input", "routine", "schedule"),
};

/** JSON `text`, stored under `name`, with its older words back. */
function wordsBack(name: string, text: string): string {
	return JSON.stringify(JSON.parse(text, OLDER_WORDS[name] ?? ((_key, held) => held)));
}

/** What each name of `OLDER_WORDS` holds in `rows`: the documents' revisions, the messages and the tasks. */
function wordedIn(rows: Rows): Map<string, string[]> {
	const names: Record<string, string> = { ...STORED_NAMES.documents, ...STORED_NAMES.entries, ...STORED_NAMES.tasks };
	const kinds = new Map(rows.documents?.map((row) => [row.id, row.kind as string]));
	const held = [
		...(rows.document_revisions ?? []).map((row) => [kinds.get(row.document_id as number) ?? "", row.content]),
		...[...(rows.entries ?? []), ...(rows.tasks ?? [])].map((row) => [kindOf(row), row.record]),
	] as [string, string][];
	const worded = new Map<string, string[]>(Object.keys(OLDER_WORDS).map((name) => [name, []]));
	for (const [kind, text] of held) {
		worded.get(names[kind] ?? kind)?.push(text);
	}
	return worded;
}

/** `rows` without the mark, and with the older names and words back everywhere but in the agents `remade`. */
function olderAgain(rows: Rows, remade: ReadonlySet<string>): Rows {
	const [documents, entries, tasks, extensions] = [
		turned(STORED_NAMES.documents),
		turned(STORED_NAMES.entries),
		turned(STORED_NAMES.tasks),
		turned(STORED_NAMES.extensions),
	];
	const mark = rows.documents?.find((row) => row.kind === "app.sandbox")?.id;
	const agents = revisionsOf(rows, "pi.agent");
	const waiting = revisionsOf(rows, "pi.inbox");
	const back = (names: Record<string, string>, row: Row) => {
		const record = JSON.parse(row.record as string);
		const kind = names[record.kind] ?? record.kind;
		const text = wordsBack(record.kind, row.record as string);
		return { ...row, ...("kind" in row ? { kind } : {}), record: JSON.stringify({ ...JSON.parse(text), kind }) };
	};
	const kinds = new Map(rows.documents?.map((row) => [row.id, row.kind as string]));
	const requestBack = (row: Row) => {
		const record = JSON.parse(row.record as string);
		const requestId = record.requestId
			?.replace(/^(withheld:)?routine:/, "$1scheduling:")
			.replace(/^routine-run:/, "schedule:");
		assert.equal(record.requestId ?? null, row.request_id, "the column says what the record does");
		return { ...row, request_id: requestId ?? null, record: JSON.stringify({ ...record, requestId }) };
	};
	const revisionBack = (row: Row) => {
		const at = `${row.document_id}/${row.seq}`;
		const kind = kinds.get(row.document_id as number) ?? "";
		if (kind in OLDER_WORDS) {
			return { ...row, content: wordsBack(kind, row.content as string) };
		}
		if (waiting.has(at)) {
			const content = JSON.parse(row.content as string, (key, value) =>
				key === "entry"
					? { ...JSON.parse(wordsBack(value.kind, JSON.stringify(value))), kind: entries[value.kind] ?? value.kind }
					: value,
			);
			return { ...row, content: JSON.stringify(content) };
		}
		const agent = agents.get(at) as Agent | undefined;
		if (agent?.extensions === undefined || remade.has(at)) {
			return row;
		}
		const { add, remove } = agent.extensions as { add: string[]; remove: string[] };
		const older = (list: string[]) => list.map((name) => extensions[name] ?? name);
		return { ...row, content: JSON.stringify({ ...agent, extensions: { add: older(add), remove: older(remove) } }) };
	};
	return {
		...rows,
		documents: (rows.documents ?? []).filter((row) => row.id !== mark).map((row) => back(documents, row)),
		entries: (rows.entries ?? []).map((row) => back(entries, row)),
		tasks: (rows.tasks ?? []).map((row) => back(tasks, row)),
		submissions: (rows.submissions ?? []).map(requestBack),
		record_ids: (rows.record_ids ?? []).filter((row) => row.id !== mark),
		document_revisions: (rows.document_revisions ?? []).filter((row) => row.document_id !== mark).map(revisionBack),
	};
}

test("the older database holds every name of the table", () => {
	const db = new DatabaseSync(":memory:");
	db.exec(OLDER);
	const kinds = (table: string) => new Set(db.prepare(`SELECT record FROM ${table}`).all().map(kindOf));
	for (const table of ["documents", "entries", "tasks"] as const) {
		const older = Object.keys(STORED_NAMES[table]);
		assert.deepEqual([...kinds(table)].filter((kind) => kind.startsWith("app.")).sort(), older.sort(), table);
	}
	db.close();
});

test("every new name of the table is one the code stores something under", () => {
	const names = namesIn(resolve(import.meta.dirname, ".."));
	const { documents, entries, tasks, extensions } = STORED_NAMES;
	// The extensions an older one was split into, or that kept their name, are what a whole list becomes.
	const listed = ["mamilou", "questions", "plan", "people", "notes"];
	const missing = (given: string[], code: ReadonlyMap<string, unknown>) => given.filter((name) => !code.has(name));
	// What a conversation was allowed is at its owners since (`stored-owners.ts`), and nothing reads the changes to the
	// calendar an older version began to write any more: no call writes one of those.
	assert.deepEqual(missing(Object.values(documents), names.documents), ["connectors.allowed", "calendar.writes"]);
	// What older versions wrote there, which the code still reads: the answers that were messages of their own.
	const read = ["approvals.decision", "questions.answer"];
	// And those of them that are of the first kind since (`stored-owners.ts`).
	const converted = ["calendar.decision", "library.grant", "routines.decision"];
	assert.deepEqual(missing(Object.values(entries), names.messages).sort(), [...read, ...converted].sort());
	assert.deepEqual(missing(Object.values(tasks), names.tasks), []);
	assert.deepEqual(missing([...Object.values(extensions), ...listed], names.extensions), []);
});

test("what an older version stored gets its new names and words, and nothing else changes", async (t) => {
	const path = olderDatabase(t, MORE);
	const before = madeWhole(rowsOf(path));
	const lines = printed(t);
	await renameStored(path);
	const after = rowsOf(path);
	assert.equal(lines.length, 1);
	assert.match(lines[0] ?? "", /^renamed what an older version stored: documents \d+, messages \d+, tasks \d+/);

	// No older name is left, in a column or inside what one holds, but the mark's own.
	const mark = after.documents?.find((row) => row.kind === "app.sandbox")?.id;
	for (const [table, rows] of Object.entries(after)) {
		for (const row of rows) {
			for (const [column, value] of Object.entries(row)) {
				if (typeof value === "string" && !(table === "documents" && row.id === mark)) {
					assert.doesNotMatch(value, /^app\.|"app\./, `${table}.${column} of ${JSON.stringify(row)}`);
				}
			}
		}
	}
	const older = new Set<string>([...Object.keys(STORED_NAMES.extensions), "scheduled-run"]);
	assert.deepEqual([...extensionsNamed(before)].filter((name) => older.has(name)).sort(), [...older].sort());
	assert.deepEqual(
		[...extensionsNamed(after)].filter((name) => older.has(name)),
		[],
	);

	// Nor an older word where one was, but in another tool's result. Each place had one before.
	const words = /"schedules?":|"scheduled"|"claudine"/;
	const [wordedBefore, wordedAfter] = [wordedIn(before), wordedIn(after)];
	for (const name of Object.keys(OLDER_WORDS)) {
		assert.ok(
			wordedBefore.get(name)?.some((text) => words.test(text)),
			`${name} before`,
		);
		const left = wordedAfter.get(name)?.filter((text) => words.test(text)) ?? [];
		assert.deepEqual(
			left,
			wordedBefore.get(name)?.filter((text) => text.includes("mcp__trains__times")),
			name,
		);
	}
	const starts = (rows: Rows) =>
		rows.submissions
			?.map((row) => /^(withheld:)?[a-z-]+:/.exec((row.request_id as string | null) ?? "")?.[0])
			.filter((start) => start !== undefined && /^(withheld:)?(routine|schedul)/.test(start));
	assert.deepEqual(new Set(starts(before)), new Set(["scheduling:", "schedule:", "withheld:scheduling:"]));
	assert.deepEqual(new Set(starts(after)), new Set(["routine:", "routine-run:", "withheld:routine:"]));
	// A run under way finds its first message by this id, and sends it again without it.
	const underWay = after.tasks?.filter((row) => row.kind === "routines.run" && row.status === "running") ?? [];
	assert.equal(underWay.length, 2);
	for (const { record } of underWay) {
		const { conversation, routine, due } = JSON.parse(record as string).input;
		const sent = after.submissions?.filter((row) => row.conversation_id === conversation).map((row) => row.request_id);
		assert.deepEqual(sent, [`routine-run:${routine}:${due}`]);
	}
	const waiting = [...revisionsOf(after, "pi.inbox")].find(([at]) => at.endsWith("/9001"));
	assert.match(
		JSON.stringify(waiting),
		/"kind":"routines\.decision","data":\{"call":"call-1","approved":true,"routine":1\}/,
	);

	// With the older names and words back, the rows are the ones there were, but the agents remade and the mark.
	const was = revisionsOf(before, "pi.agent") as Map<string, Agent>;
	const remade = new Set([...was].filter(([, agent]) => isRemade(agent)).map(([at]) => at));
	const others = (rows: Rows) => ({
		...rows,
		durable_metadata: [],
		document_revisions: rows.document_revisions?.filter((row) => !remade.has(`${row.document_id}/${row.seq}`)),
	});
	assert.deepEqual(others(olderAgain(after, remade)), others(before));

	// The agents remade: the whole list, two runs under way and what is kept of two that are over.
	const is = revisionsOf(after, "pi.agent") as Map<string, Agent>;
	const tools = { modelTools: { add: ["nothing_to_report", "schedule_pause"] } };
	const inRun = (agent: Agent | undefined) => {
		const { extensions, ...rest } = agent as { extensions: { add: string[] } };
		const add = extensions.add
			.filter((name) => name !== "scheduled-run")
			.map((name) => (name === "tool-search" ? "connectors" : name));
		return { ...rest, ...(add.length === 0 ? {} : { extensions: { add, remove: [] } }), ...tools };
	};
	const lists = [...remade].filter((at) => Array.isArray(was.get(at)?.extensions));
	assert.deepEqual([lists.length, remade.size], [1, 5]);
	for (const at of remade) {
		if (!lists.includes(at)) {
			assert.deepEqual(is.get(at), inRun(was.get(at)));
		}
	}
	assert.deepEqual(is.get(lists[0] ?? "")?.extensions, [
		...["mamilou", "questions", "plan", "people", "notes", "conversations", "routines", "jobs", "usage", "maps"],
		...["calendar", "cliquet-apps", "mcp-family-apps", "connectors", "images", "sandbox", "library", "coding-tools"],
		"skills",
	]);

	// The mark takes the next id and the next commit's number, as any document does.
	const [{ next_id, next_seq } = {}] = before.durable_metadata ?? [];
	assert.equal(mark, Number(next_id));
	assert.deepEqual(after.durable_metadata?.[0], {
		singleton: 1,
		next_id: `${mark + 1}`,
		next_seq: Number(next_seq) + 1,
	});
	assert.deepEqual([...revisionsOf(after, "app.sandbox")], [[`${mark}/${next_seq}`, {}]]);
});

test("a conversation's extensions keep what they said, however they were chosen", async (t) => {
	const tools = ["nothing_to_report", "schedule_pause"];
	const cases: [Agent | { extensions: null }, Agent | { extensions: null }][] = [
		[{ extensions: { remove: ["map", "calendar"] } }, { extensions: { remove: ["maps", "calendar"] } }],
		[{ extensions: { add: [], remove: [] } }, { extensions: { add: [], remove: [] } }],
		[{ extensions: null }, { extensions: null }],
		[{ extensions: { add: ["claudine", "notes"] } }, { extensions: { add: ["mamilou", "notes"] } }],
		[{ extensions: ["notes", "mcp-dictionary"] }, { extensions: ["people", "notes", "mcp-dictionary"] }],
		// A run under way, with edits of its own, with tools the search loaded, and with whole lists.
		[
			{ extensions: { add: ["scheduled-run"], remove: ["map"] } },
			{ extensions: { add: [], remove: ["maps"] }, modelTools: { add: tools } },
		],
		[
			{ extensions: { add: ["scheduled-run"] }, modelTools: { add: ["look_up", "schedule_pause"], remove: ["bash"] } },
			{ modelTools: { add: ["look_up", "schedule_pause", "nothing_to_report"], remove: ["bash"] } },
		],
		[
			{ extensions: ["notes", "scheduled-run"], modelTools: ["note_open"] },
			{ extensions: ["people", "notes"], modelTools: ["note_open"] },
		],
		[{ extensions: ["scheduled-run", "map"] }, { extensions: ["maps"], modelTools: { add: tools } }],
		[{ extensions: ["scheduled-run"] }, { extensions: [], modelTools: { add: tools } }],
	];
	const agents = "SELECT id FROM documents WHERE kind = 'pi.agent'";
	const stored = cases.map(([agent], at) => `((${agents} LIMIT 1), ${at + 1}, 'base', 1, '${JSON.stringify(agent)}')`);
	const path = olderDatabase(
		t,
		`DELETE FROM document_revisions WHERE document_id IN (${agents});
			INSERT INTO document_revisions VALUES ${stored.join(", ")};`,
	);
	printed(t);
	await renameStored(path);
	assert.deepEqual(
		[...revisionsOf(rowsOf(path), "pi.agent").values()],
		cases.map(([, expected]) => expected),
	);
});

test("a name the table doesn't have stays and is told, and a second start changes nothing", async (t) => {
	const unknown = {
		document: '{"id":9010,"kind":"app.dreams","scope":{"kind":"session"},"createdAt":1}',
		task: '{"id":9011,"conversationId":14,"kind":"app.nap","version":1,"input":{"schedule":1},"background":true,"abortRequested":false,"state":{"status":"pending","checkpoint":{}}}',
		entry: '{"kind":"app.yawn","data":{"schedule":1},"id":9012,"conversationId":1}',
	};
	const path = olderDatabase(
		t,
		`${MORE}
			INSERT INTO record_ids VALUES (9010, 'document'), (9011, 'task'), (9012, 'entry');
			INSERT INTO documents VALUES (9010, 'app.dreams', 0, '', 'session', 0, 1, NULL, '${unknown.document}');
			INSERT INTO document_revisions VALUES (9010, 1, 'base', 1, '{"of":"app.thread"}'), (9010, 2, 'delta', 1, '[]');
			INSERT INTO tasks VALUES (9011, 14, 'app.nap', 'pending', 0, 1, '${unknown.task}');
			INSERT INTO entries VALUES (9012, 1, NULL, 1, '${unknown.entry}');
			UPDATE durable_metadata SET next_id = '9013';`,
	);
	const theirs = (rows: Rows) =>
		Object.values(rows)
			.flat()
			.filter((row) => [row.id, row.document_id].some((id) => [9010, 9011, 9012].includes(id as number)));
	const before = theirs(rowsOf(path));
	assert.equal(before.length, 8);
	const lines = printed(t);
	await renameStored(path);
	const once = rowsOf(path);
	assert.deepEqual(theirs(once), before);
	assert.equal(lines.length, 2);
	assert.equal(lines[1], "left as it is, stored under names this version doesn't know: app.dreams, app.nap, app.yawn");
	await renameStored(path);
	assert.deepEqual(rowsOf(path), once);
	assert.equal(lines.length, 2, "a second start has nothing to tell");
});

test("a database with data under an older name and its new one is refused whole", async (t) => {
	const lines = printed(t);
	const path = olderDatabase(t, bothNames("NULL"));
	const before = rowsOf(path);
	await assert.rejects(renameStored(path), (error: Error) => {
		assert.match(error.message, /under an older name and its new one: app\.thread and conversations\.access\./);
		assert.match(error.message, /Nothing in it was changed\..* put back the copy of the data made before the update/);
		return true;
	});
	assert.deepEqual(rowsOf(path), before);
	assert.deepEqual(lines, []);

	await renameStored(olderDatabase(t, bothNames("2")));
	assert.equal(lines.length, 1, "one that was retired is not in use");
});

test("what can't be renamed once the rest is leaves every row as it was", async (t) => {
	const path = olderDatabase(
		t,
		`UPDATE document_revisions SET kind = 'delta'
			WHERE document_id = (SELECT max(id) FROM documents WHERE kind = 'pi.agent');`,
	);
	const before = rowsOf(path);
	await assert.rejects(renameStored(path), /extensions are stored as a change.*Nothing in it was changed/);
	assert.deepEqual(rowsOf(path), before);
});

test("the format of the first public version is brought up to date, then renamed", async (t) => {
	// Pi Durable's schema 2 kept the strings it indexes as JSON.
	const path = olderDatabase(
		t,
		`${MORE}
			UPDATE tasks SET kind = json_quote(kind);
			UPDATE submissions SET request_id = json_quote(request_id) WHERE request_id IS NOT NULL;
			UPDATE documents SET kind = json_quote(kind), key_value = json_quote(key_value);
			UPDATE durable_schema SET version = 2;`,
	);
	printed(t);
	await renameStored(path);
	const expected = olderDatabase(t, MORE);
	await renameStored(expected);
	assert.deepEqual(rowsOf(path), rowsOf(expected));
});

/** The app's session on the database at `path`, as every version opens it. */
async function openSession(path: string): Promise<Harness> {
	const options = { models: buildModels(FAUX_MODELS).models, registry: createRegistry() };
	return Harness.open(await openNodeSqliteStorage(path), options, context);
}

test("a new database gets the mark alone, silently, and its first conversation is still the first", async (t) => {
	const path = newPath(t);
	const lines = printed(t);
	await renameStored(path);
	const once = rowsOf(path);
	assert.deepEqual(
		Object.entries(once).flatMap(([table, rows]) => (rows.length > 0 ? [`${table} ${rows.length}`] : [])),
		["document_revisions 1", "documents 1", "durable_metadata 1", "durable_schema 1", "record_ids 1"],
	);
	assert.equal(kindOf(once.documents?.[0] as Row), "app.sandbox");
	assert.equal(once.document_revisions?.[0]?.version, 2);
	await renameStored(path);
	assert.deepEqual(rowsOf(path), once);
	assert.deepEqual(lines, []);

	const session = await openSession(path);
	assert.equal((await session.root(context)).id, 1);
	await session.close(context);
});

test("an older version refuses a database once renamed", async (t) => {
	// As the versions before defined it, and read it first.
	const Sandbox = defineDoc<{ owner: string; forget?: number[] }>({
		kind: "app.sandbox",
		version: 1,
		scope: "session",
		initial: () => ({ owner: "", forget: [] }),
		checkpointWhen: () => true,
	});
	printed(t);
	for (const path of [olderDatabase(t), newPath(t)]) {
		await renameStored(path);
		const session = await openSession(path);
		await assert.rejects(session.snapshot(Sandbox, context), /newer version 2 than 1/);
		await assert.rejects(
			session.commit(async (tx) => void (await tx.doc(Sandbox)), context),
			/newer version 2 than 1/,
		);
		await session.close(context);
	}
});
