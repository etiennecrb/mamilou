// What an older version stored in one extension for another: each has what is its own, every mode and every sealed value
// as it was, once, all of it or none, with nothing left behind; and an older version refuses the database after. It
// starts from what the app stored before (`owners.sql`), and from what it stored before the names of today
// (`stored-names.sql`). A sealed value is compared and never shown, so one that differs is told without its content.
import "./instance.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createRegistry, defineDoc, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { buildModels } from "../src/agent/build-models.ts";
import { renameStored } from "../src/agent/stored-names.ts";
import { moveToOwners } from "../src/agent/stored-owners.ts";
import { FAUX_MODELS } from "../src/config.ts";
import { mcpToolName } from "../src/shared/mcp-names.ts";
import { OLDER, type Row, type Rows, rowsOf } from "./older-database.ts";

/** The database of 1a7ce37, whose calls and conversations its first lines tell. */
const OWNERS = readFileSync(new URL("./owners.sql", import.meta.url), "utf8");

const [ALEX, SAM] = ["alex@localhost", "sam@localhost"];

/** A database's path, with what `sql` puts in it. */
function databaseOf(t: TestContext, sql: string): string {
	const dir = mkdtempSync(join(tmpdir(), "mamilou-owners-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "app.sqlite");
	run(path, sql);
	return path;
}

function run(path: string, sql: string): void {
	const db = new DatabaseSync(path);
	db.exec(sql);
	db.close();
}

/** What the conversion prints. */
function printed(t: TestContext): string[] {
	const lines: string[] = [];
	for (const method of ["log", "error"] as const) {
		t.mock.method(console, method, (line: string) => lines.push(line));
	}
	return lines;
}

// biome-ignore lint/suspicious/noExplicitAny: what an older version stored, read at each place by its name
type Json = any;
/** A document in use: its row, and its last revision, a whole value. */
type Kept = { id: number; conversation: number; version: number; value: Json };

/** The documents in use of `kind`, by id. */
function documents(rows: Rows, kind: string): Kept[] {
	return (rows.documents ?? [])
		.filter((row) => row.kind === kind && row.retired_at === null)
		.map((row) => {
			const last = (rows.document_revisions ?? []).filter((one) => one.document_id === row.id).at(-1);
			assert.equal(last?.kind, "base", kind);
			return {
				id: row.id as number,
				conversation: row.owner_id as number,
				version: last?.version as number,
				value: JSON.parse(last?.content as string),
			};
		});
}

/** The one document of `kind`. */
function only(rows: Rows, kind: string): Kept {
	const [found, ...others] = documents(rows, kind);
	assert.ok(found !== undefined && others.length === 0, kind);
	return found;
}

/** Says `what` when `a` and `b` differ, without showing either: they hold sealed values. */
const same = (a: unknown, b: unknown, what: string) => assert.ok(isDeepStrictEqual(a, b), what);

/** Every sealed value inside `value`, as JSON. */
function sealedIn(value: Json): string[] {
	if (value === null || typeof value !== "object") {
		return [];
	}
	return "iv" in value && "tag" in value ? [JSON.stringify(value)] : Object.values(value).flatMap(sealedIn);
}

/** What the conversion reads and what it writes, and the marks, whose documents may change. */
const MOVED = [
	...["connectors.catalog", "connectors.choices", "connectors.credentials", "connectors.allowed"],
	...["questions.pending", "calendar.writes", "calendar.account"],
	...["connectors.switches", "approvals.modes", "approvals.allowances", "cliquet-apps.builder", "cliquet-apps.tokens"],
	"sandbox.ownership",
];

/** The kinds of the answers to cards that were messages, whose row may change: told by a test of their own. */
const ANSWERS = ["approvals.decision", "calendar.decision", "library.grant", "routines.decision"];

const kindOf = (row: Row): string => JSON.parse(row.record as string).kind;

/** Every row but those of the documents and the answers that may change, and the counters. */
function others(rows: Rows): Rows {
	const ids = new Set((rows.documents ?? []).filter((row) => MOVED.includes(row.kind as string)).map((row) => row.id));
	const known = new Set(["documents", "record_ids", "document_revisions"]);
	return Object.fromEntries(
		Object.entries(rows)
			.filter(([table]) => table !== "durable_metadata")
			.map(([table, kept]) => [
				table,
				known.has(table)
					? kept.filter((row: Row) => !ids.has((row.id ?? row.document_id) as never))
					: kept.filter((row) => table !== "entries" || !ANSWERS.includes(kindOf(row))),
			]),
	);
}

test("every mode goes to the approvals, the owner's, those of a review that waits and each person's own, and the connectors keep the rest", async (t) => {
	const path = databaseOf(t, OWNERS);
	const before = rowsOf(path);
	const lines = printed(t);
	await moveToOwners(path);
	const after = rowsOf(path);
	assert.equal(lines[0], "gave each extension what another stored for it: 11 new documents");

	const modes = only(after, "approvals.modes");
	assert.equal(modes.version, 1);
	const { tools, reviews, people, ...rest } = modes.value;
	assert.deepEqual(rest, {});
	assert.deepEqual(tools, {
		note_edit: "ask",
		mcp__exa__web_fetch_exa: "never",
		mcp__exa__web_search_exa: "auto",
		mcp__family_apps__execute: "ask",
		mcp__familywords__lookup_word: "ask",
		mcp__familywords__save_word: "ask",
		mcp__familywords__send_postcard: "ask",
		mcp__keywords__lookup_word: "always",
		mcp__keywords__save_word: "always",
		mcp__keywords__send_postcard: "auto",
		mcp__signedwords__lookup_word: "always",
		mcp__signedwords__save_word: "auto",
		mcp__signedwords__send_postcard: "never",
	});
	assert.deepEqual(people, {
		[SAM]: { keywords: { mcp__keywords__save_word: "ask", mcp__keywords__lookup_word: "never" } },
		[ALEX]: { keywords: { mcp__keywords__send_postcard: "ask" } },
	});

	const [was, is] = [only(before, "connectors.catalog"), only(after, "connectors.catalog")];
	assert.deepEqual([is.id, is.version], [was.id, 3]);
	const proposed: Json = {};
	for (const review of Object.values<Json>(was.value.reviews)) {
		proposed[review.id] = Object.fromEntries(
			review.tools.map((tool: Json) => [mcpToolName(review.connector, tool.name), tool.mode]),
		);
	}
	assert.equal(Object.keys(proposed).length, 2);
	assert.deepEqual(reviews, proposed);
	const { modes: _set, ...catalog } = structuredClone(was.value);
	delete catalog.builtIn.calendar.key;
	delete catalog.builtIn.calendar.calendarId;
	for (const holder of [...Object.values<Json>(catalog.entries), ...Object.values<Json>(catalog.reviews)]) {
		for (const tool of holder.tools) {
			delete tool.mode;
		}
	}
	same(is.value, catalog, "the catalog is what it was, without its modes and the calendar's account");
	assert.deepEqual(only(after, "connectors.choices").value, {
		people: only(before, "connectors.choices").value.people,
	});
});

test("Cliquet's tokens go to the apps sealed as they were, and are in nothing the connectors stored, now or before", async (t) => {
	// A credential changed since the last whole value, as a version that kept its changes apart left it.
	const path = databaseOf(
		t,
		`${OWNERS}
			INSERT INTO document_revisions SELECT id, 9000, 'delta', 1, '[["s",["people","noa@localhost"],{}]]'
				FROM documents WHERE kind = 'connectors.credentials';
			INSERT INTO record_ids VALUES (9100, 'document');
			INSERT INTO documents SELECT 9100, kind, family, key_value, scope_kind, owner_id, 1, 2,
				json_set(record, '$.id', 9100, '$.retiredAt', 2) FROM documents WHERE kind = 'connectors.credentials';
			INSERT INTO document_revisions SELECT 9100, 1, 'base', 1, content FROM document_revisions
				WHERE document_id = (SELECT id FROM documents WHERE kind = 'connectors.credentials' AND id <> 9100)
				AND kind = 'base';
			UPDATE durable_metadata SET next_id = '9101', next_seq = 9001;`,
	);
	const before = rowsOf(path);
	const credentials = before.documents?.find((row) => row.kind === "connectors.credentials" && row.id !== 9100)?.id;
	const whole = before.document_revisions?.find((row) => row.document_id === credentials && row.kind === "base");
	const { cliquet, ...kept } = JSON.parse(whole?.content as string);
	assert.deepEqual(Object.keys(cliquet).sort(), ["alex", "family", "noa", "sam"]);
	printed(t);
	await moveToOwners(path);
	const after = rowsOf(path);

	same(only(after, "cliquet-apps.tokens").value, { logins: cliquet }, "each token is sealed as it was");
	kept.people["noa@localhost"] = {};
	same(only(after, "connectors.credentials").value, kept, "the rest stays, with its last change");
	assert.equal(
		after.documents?.filter((row) => row.kind === "connectors.credentials").length,
		1,
		"the retired one went",
	);

	const tokens = sealedIn(cliquet);
	assert.ok(tokens.length >= 4);
	const owner = only(after, "cliquet-apps.tokens").id;
	for (const [table, rows] of Object.entries(after)) {
		for (const row of rows.filter((one) => !(table === "document_revisions" && one.document_id === owner))) {
			const text = JSON.stringify(Object.values(row).filter((value) => typeof value === "string"));
			for (const token of tokens) {
				const { data } = JSON.parse(token);
				assert.ok(!text.includes(data), `a token is still in ${table}`);
			}
		}
	}
});

test("what a conversation was allowed, given and switched goes to three owners, its branches' and versions' too, and its held calls go", async (t) => {
	const path = databaseOf(t, OWNERS);
	const before = rowsOf(path);
	printed(t);
	await moveToOwners(path);
	const after = rowsOf(path);
	const by = (kind: string) => {
		const kept = documents(after, kind);
		return Object.fromEntries(kept.map(({ conversation, value }) => [conversation, value]));
	};
	const older = documents(before, "connectors.allowed");
	const allowed = Object.fromEntries(
		older.flatMap(({ conversation, value }) => (value.tools ? [[conversation, { tools: value.tools }]] : [])),
	);
	assert.deepEqual(by("approvals.allowances"), allowed);
	const familys = ["mcp__familywords__save_word", "mcp__familywords__send_postcard"];
	assert.deepEqual(
		Object.fromEntries(Object.entries<Json>(allowed).map(([id, { tools }]) => [id, Object.keys(tools)])),
		{
			...{ 1: familys, 83: familys, 103: familys, 198: ["mcp__familywords__save_word"] },
			...{ 122: ["mcp__keywords__save_word"], 634: ["mcp__keywords__save_word"] },
		},
	);
	assert.deepEqual(by("cliquet-apps.builder"), { 156: { given: true }, 184: { given: true } });
	const switches = by("connectors.switches");
	assert.deepEqual(
		switches,
		Object.fromEntries(older.map(({ conversation, value }) => [conversation, { connectors: value.connectors }])),
	);
	for (const id of [1, 69, 83, 103]) {
		assert.deepEqual(switches[id], { connectors: { maps: true } });
	}
	assert.deepEqual(documents(after, "connectors.allowed"), []);
	assert.ok(!(after.document_revisions ?? []).some((row) => /"held":|"brought":/.test(row.content as string)));

	// Each is a conversation's as Pi Durable writes one: found by its owner when it is deleted, and copied by a fork.
	for (const row of after.documents ?? []) {
		const record = JSON.parse(row.record as string);
		assert.deepEqual([record.id, record.kind], [row.id, row.kind]);
		if (["approvals.allowances", "cliquet-apps.builder", "connectors.switches"].includes(row.kind as string)) {
			assert.deepEqual(record.scope, { kind: "conversation", conversationId: row.owner_id });
			assert.deepEqual([record.history, record.fork, row.scope_kind], ["latest", "current", "conversation"]);
		}
	}
	assert.deepEqual(others(after), others(before), "nothing else changes");
	const ids = (after.record_ids ?? []).filter((row) => row.record_type === "document").map((row) => row.id);
	assert.deepEqual(new Set(ids), new Set(after.documents?.map((row) => row.id)), "every document has its id");
});

test("a conversation given the builder of a connector the owner had marked as the apps service has none any more", async (t) => {
	// Named after that connector, before the deployment had its own Cliquet: the version before passed over it too.
	const given = async (brought: string[]) => {
		const content = JSON.stringify({ connectors: { apps2: true }, brought });
		const path = databaseOf(t, `${OWNERS}\n${changing("connectors.allowed", `'${content}'`)}`);
		printed(t);
		await moveToOwners(path);
		const of = (kind: string) => documents(rowsOf(path), kind).find(({ conversation }) => conversation === 840)?.value;
		assert.deepEqual(of("connectors.switches"), { connectors: { apps2: true } });
		return of("cliquet-apps.builder");
	};
	assert.equal(await given(["mcp-apps2-builder"]), undefined);
	assert.deepEqual(await given(["mcp-apps2-builder", "mcp-family-apps-builder"]), { given: true });
});

test("the calendar's account goes to the calendar sealed as it was, and is in nothing else, now or before", async (t) => {
	// An ID beside another connector's key, which the owner's page could store and nothing read; and the key before this
	// one, in a revision that an app killed before it dropped it would leave.
	const path = databaseOf(
		t,
		`${OWNERS}
			INSERT INTO document_revisions SELECT document_id, seq - 1, kind, version, content FROM document_revisions
				WHERE document_id = (SELECT id FROM documents WHERE kind = 'connectors.catalog');
			${changing("connectors.catalog", `json_set(content, '$.builtIn.maps.calendarId', 'maps@example.com')`)}`,
	);
	const { maps, calendar } = only(rowsOf(path), "connectors.catalog").value.builtIn;
	assert.deepEqual([calendar.calendarId, sealedIn(calendar).length], ["family@example.com", 1]);
	printed(t);
	await moveToOwners(path);
	const after = rowsOf(path);

	const account = only(after, "calendar.account");
	assert.equal(account.version, 1);
	same(account.value, { key: calendar.key, calendarId: calendar.calendarId }, "the key is sealed as it was");
	same(
		only(after, "connectors.catalog").value.builtIn,
		{ maps: { on: false, key: maps.key }, calendar: { on: true } },
		"whether each is on stays, and the other's key",
	);
	const { data } = calendar.key;
	const holding = Object.entries(after).flatMap(([table, rows]) =>
		rows
			.filter((row) => Object.values(row).some((value) => typeof value === "string" && value.includes(data)))
			.map((row) => [table, row.document_id]),
	);
	assert.deepEqual(holding, [["document_revisions", account.id]]);
	assert.ok(!JSON.stringify(after.document_revisions).includes("maps@example.com"));
});

test("a calendar that uses the deployment's account, or none, gets no document", async (t) => {
	const path = databaseOf(
		t,
		OWNERS + changing("connectors.catalog", `json_set(content, '$.builtIn', json('{"calendar":{"on":true}}'))`),
	);
	printed(t);
	await moveToOwners(path);
	const after = rowsOf(path);
	assert.deepEqual(documents(after, "calendar.account"), []);
	assert.deepEqual(only(after, "connectors.catalog").value.builtIn, { calendar: { on: true } });
});

test("the question asked last and the calendar's writes, which nothing reads, go; and a change cut off in the middle is told of", async (t) => {
	// A call of the same id in another conversation, which was told what became of its change: it says nothing of this one.
	const path = databaseOf(
		t,
		`${OWNERS}
			INSERT INTO record_ids VALUES (9100, 'document');
			INSERT INTO documents SELECT 9100, kind, family, key_value, scope_kind, 1, 1, 2,
				json_set(record, '$.id', 9100, '$.retiredAt', 2) FROM documents WHERE kind = 'calendar.writes' LIMIT 1;
			INSERT INTO document_revisions VALUES (9100, 1, 'base', 1, '{"calls":["cal-9"]}');
			UPDATE document_revisions SET content = '{"calls":["cut-calendar","cal-1"]}' WHERE document_id =
				(SELECT id FROM documents WHERE kind = 'calendar.writes' AND owner_id = 807);
			UPDATE durable_metadata SET next_id = '9101';`,
	);
	const before = rowsOf(path);
	const writes = Object.fromEntries(
		documents(before, "calendar.writes").map(({ conversation, value }) => [conversation, value.calls]),
	);
	assert.deepEqual(writes, { 242: ["cal-1", "cal-3", "cal-4", "cal-5"], 807: ["cut-calendar", "cal-1"] });
	const asking = documents(before, "questions.pending");
	assert.equal(asking.find(({ conversation }) => conversation === 700)?.value.call, "open-question");

	const lines = printed(t);
	await moveToOwners(path);
	assert.deepEqual(lines.slice(2), [
		"a change to the calendar approved in conversation 807 was cut off as the app stopped: it may be saved or not, so look in the calendar",
	]);
	const after = rowsOf(path);
	assert.ok(!(after.documents ?? []).some((row) => row.kind === "calendar.writes"));
	assert.deepEqual(
		documents(after, "questions.pending"),
		asking.map((document) => ({ ...document, value: {} })),
	);
	const ids = new Set(after.documents?.map((row) => row.id));
	assert.ok((after.document_revisions ?? []).every((row) => ids.has(row.document_id as number)));
});

/** The entries of the conversations, by id, as their row has them: to the letter. */
const entriesOf = (rows: Rows) => new Map((rows.entries ?? []).map((row) => [row.id as number, row.record as string]));

/** An older kind of a past answer, in a message's row or in a queue. */
const olderKinds = /"kind":"(?:calendar\.decision|library\.grant|routines\.decision)"/;

test("every past answer to a card is of one kind, which names its tool, what was picked and what the app made of it, and the model reads what it read", async (t) => {
	const path = databaseOf(t, OWNERS);
	const before = entriesOf(rowsOf(path));
	printed(t);
	await moveToOwners(path);
	const rows = rowsOf(path);
	const after = entriesOf(rows);

	const by = ALEX;
	const link = "https://www.google.com/calendar/event?eid=";
	const failed = 'Rate limit (HTTP 403); the service account needs "Make changes to events" on the family calendar';
	const swimming = { title: "Swimming", result: "done", eventId: "made-1", link: `${link}made1` };
	const others = [
		{ title: "Fair", result: "refused" },
		{ title: "Too many", result: "failed", error: failed },
		{ title: "Lost", result: "unknown", error: "socket closed" },
	];
	const judo = { title: "Judo", result: "done", eventId: "made-2", link: `${link}made2` };
	const change = (action: string, ...events: object[]) => ({ outcome: { action, events }, by });
	const files = (allowed: string[], refused: string[]) => ({ outcome: { allowed, refused }, by });
	const routine = (action: string, approved: boolean, title: string, made = {}) => ({
		outcome: { action, approved, title, ...made },
		by,
	});
	const [once, refuse] = [{ answer: "once" }, { answer: "refuse" }];
	const became: Record<number, Json> = {
		303: {
			call: "cal-1",
			tool: "calendar_create",
			...once,
			choice: [0, 2, 3],
			...change("create", swimming, ...others),
		},
		313: {
			call: "cal-2",
			tool: "calendar_create",
			...refuse,
			...change("create", { title: "Party", result: "refused" }),
		},
		323: {
			...{ call: "cal-3", tool: "calendar_update", ...once, choice: [0] },
			...change("update", { title: "Piano", result: "done", eventId: "piano" }),
		},
		333: {
			...{ call: "cal-4", tool: "calendar_delete", ...once, choice: [0] },
			...change("delete", { title: "Dentist", result: "done", eventId: "dentist" }),
		},
		345: { call: "cal-5", tool: "calendar_create", ...once, choice: [0], ...change("create", judo) },
		356: {
			...{ call: "grant-1", tool: "library_request", ...once, choice: ["library/lease.txt"] },
			...files(["library/lease.txt"], ["library/will.txt"]),
		},
		366: { call: "grant-2", tool: "library_request", ...refuse, ...files([], ["library/will.txt"]) },
		378: {
			...{ call: "plan-1", tool: "schedule_propose", ...once },
			...routine("create", true, "Water the plants", { family: false, routine: 1 }),
		},
		390: {
			...{ call: "plan-2", tool: "schedule_propose", ...once },
			...routine("create", true, "Bins", { family: false, routine: 2 }),
		},
		401: { call: "plan-3", tool: "schedule_propose", ...refuse, ...routine("create", false, "Nothing") },
		412: {
			...{ call: "plan-7", tool: "schedule_propose", ...once },
			...routine("create", true, "The day", { family: false, routine: 3 }),
		},
		424: {
			...{ call: "plan-6", tool: "schedule_propose", ...once },
			...routine("create", true, "Dinner", { family: true, routine: 4 }),
		},
		596: {
			...{ call: "plan-4", tool: "schedule_propose", ...once },
			...routine("update", true, "Water the plants", { routine: 1 }),
		},
		610: { call: "plan-5", tool: "schedule_delete", ...once, ...routine("delete", true, "Bins", { routine: 2 }) },
	};
	// The tool is the one the model called, wherever in the conversation or its source it did.
	const called = new Map(
		[...after.values()].flatMap((record) =>
			(JSON.parse(record).model ?? [])
				.flatMap((message: Json) => (message.role === "assistant" ? message.content : []))
				.flatMap((part: Json) => (part.type === "toolCall" ? [[part.id, part.name]] : [])),
		),
	);
	const changed = [...before].filter(([id, record]) => after.get(id) !== record).map(([id]) => id);
	assert.deepEqual(changed, Object.keys(became).map(Number));
	for (const id of changed) {
		const record = before.get(id) ?? "";
		const { kind, data } = JSON.parse(record);
		const now = JSON.parse(after.get(id) ?? "");
		assert.deepEqual([now.kind, now.data], ["approvals.decision", became[id]], String(id));
		assert.equal(called.get(now.data.call), now.data.tool);
		const were = `{"kind":${JSON.stringify(kind)},"data":${JSON.stringify(data)},`;
		assert.ok(record.startsWith(were), "the kind and what it keeps come first");
		const are = `{"kind":"approvals.decision","data":${JSON.stringify(now.data)},`;
		assert.equal(after.get(id), are + record.slice(were.length), "the rest of the row is the same to the letter");
	}
	for (const [id, record] of after) {
		const { kind, data } = JSON.parse(record);
		if (kind === "approvals.decision" && !(id in became)) {
			assert.deepEqual(Object.keys(data), ["call", "tool", "answer", "by"], "one to a held call was of this shape");
		}
	}
	assert.doesNotMatch(JSON.stringify(rows).replaceAll('\\"', '"'), olderKinds);
	assert.equal([...after.values()].filter((record) => record.startsWith('{"kind":"questions.answer"')).length, 1);
});

test("an answer from before one said who, what it did or what had gone is read, and one a limit kept from the model stays so", async (t) => {
	const change = (id: number, what: string) => `UPDATE entries SET record = ${what} WHERE id = ${id};`;
	const path = databaseOf(
		t,
		`${OWNERS}
			${change(345, `json_set(json_remove(record, '$.model', '$.data.by'), '$.data.withheld', 1797402661502)`)}
			${change(366, `json_set(record, '$.data.refused', json('[]'), '$.data.gone', json('["library/will.txt"]'))`)}
			${change(378, `json_set(json_remove(record, '$.data.action', '$.data.by', '$.data.routine'), '$.data.missed', 'stale')`)}`,
	);
	const lines = printed(t);
	await moveToOwners(path);
	const after = entriesOf(rowsOf(path));
	const read = (id: number) => JSON.parse(after.get(id) ?? "");
	assert.deepEqual(
		[read(345).data.answer, read(345).data.withheld, "by" in read(345).data, "model" in read(345)],
		["once", 1797402661502, false, false],
	);
	assert.deepEqual(read(366).data, {
		...{ call: "grant-2", tool: "library_request", answer: "refuse" },
		outcome: { allowed: [], refused: [], gone: ["library/will.txt"] },
		by: ALEX,
	});
	assert.deepEqual(read(378).data, {
		...{ call: "plan-1", tool: "schedule_propose", answer: "once" },
		outcome: { action: "create", approved: true, title: "Water the plants", family: false, missed: "stale" },
	});
	assert.equal(lines.filter((line) => line.includes("can't be read")).length, 0);
});

test("an answer that waits in a queue becomes one of the same kind, whole or in a change of the queue, and the rest waits as it did", async (t) => {
	const decision = (call: string, title: string) => ({
		kind: "calendar.decision",
		data: { call, action: "create", events: [{ title, result: "done" }], by: SAM },
	});
	const typed = {
		id: 9001,
		mode: "steer",
		content: "hi",
		entry: { kind: "conversations.message", data: { text: "hi" } },
	};
	const [first, second] = [decision("cut-calendar", "Swim"), decision("cal-8", "Judo")];
	const waiting = { id: 9002, mode: "followUp", content: "Yes.", entry: first, onAbort: "keep" };
	const written = { id: 9003, mode: "write", entry: { ...second, data: { ...second.data, withheld: 5 } } };
	// Alex's conversation 807, where that change was begun: it was told of, so it was not cut off.
	const queue = "(SELECT id FROM documents WHERE kind = 'pi.inbox' AND owner_id = 807)";
	const path = databaseOf(
		t,
		`${OWNERS}
			UPDATE document_revisions SET content = '${JSON.stringify({ items: [typed, waiting] })}' WHERE document_id = ${queue};
			INSERT INTO document_revisions SELECT ${queue}, 9000, 'delta', 1, '${JSON.stringify([["p", ["items"], 2, 0, [written]]])}';
			UPDATE durable_metadata SET next_seq = 9001;`,
	);
	const lines = printed(t);
	await moveToOwners(path);
	const rows = rowsOf(path);
	const queues = documents(rows, "pi.inbox").filter(({ value }) => value.items.length > 0);
	const now = (title: string) => ({
		...{ tool: "calendar_create", answer: "once", choice: [0] },
		outcome: { action: "create", events: [{ title, result: "done" }] },
		by: SAM,
	});
	assert.deepEqual(
		queues.map(({ conversation, version, value }) => [conversation, version, value]),
		[
			[
				807,
				1,
				{
					items: [
						typed,
						{ ...waiting, entry: { kind: "approvals.decision", data: { call: "cut-calendar", ...now("Swim") } } },
						{ ...written, entry: { kind: "approvals.decision", data: { call: "cal-8", ...now("Judo"), withheld: 5 } } },
					],
				},
			],
		],
	);
	assert.doesNotMatch(JSON.stringify(rows).replaceAll('\\"', '"'), olderKinds);
	assert.ok(!lines.some((line) => line.includes("was cut off")));
});

test("a queue whose answers were all taken up stays as it is, row by row", async (t) => {
	const queue = "(SELECT id FROM documents WHERE kind = 'pi.inbox' AND owner_id = 807)";
	const taken = {
		items: [{ id: 9001, mode: "followUp", content: "Yes.", entry: { kind: "library.grant", data: {} } }],
	};
	const path = databaseOf(
		t,
		`${OWNERS}
			UPDATE document_revisions SET content = '${JSON.stringify(taken)}' WHERE document_id = ${queue};
			INSERT INTO document_revisions SELECT ${queue}, 9000, 'delta', 1, '${JSON.stringify([["p", ["items"], 0, 1, []]])}';
			UPDATE durable_metadata SET next_seq = 9001;`,
	);
	const kept = () => {
		const { documents = [], document_revisions = [] } = rowsOf(path);
		const id = documents.find((row) => row.kind === "pi.inbox" && row.owner_id === 807)?.id;
		return document_revisions.filter((row) => row.document_id === id);
	};
	const before = kept();
	assert.equal(before.length, 2);
	await moveToOwners(path);
	assert.deepEqual(kept(), before);
});

for (const [what, id, change] of [
	["a call it doesn't name", 303, "json_remove(record, '$.data.call')"],
	["no event", 303, "json_remove(record, '$.data.events')"],
	["an event with no title", 303, "json_remove(record, '$.data.events[1].title')"],
	["an event that became what nobody knows", 303, "json_set(record, '$.data.events[1].result', 'moved')"],
	["a change that is none", 303, "json_set(record, '$.data.action', 'copy')"],
	["files that are no list", 356, "json_set(record, '$.data.refused', 'library/will.txt')"],
	["a routine with no title", 378, "json_remove(record, '$.data.title')"],
	["a routine nobody decided on", 378, "json_remove(record, '$.data.approved')"],
	["an answer that is none, to a held call", 272, "json_set(record, '$.data.answer', 'maybe')"],
	["nothing", 356, "json_remove(record, '$.data')"],
] as const) {
	test(`a past answer that keeps ${what} doesn't stop the app: it is kept whole as a plain message, and told`, async (t) => {
		const path = databaseOf(t, `${OWNERS} UPDATE entries SET record = ${change} WHERE id = ${id};`);
		const before = entriesOf(rowsOf(path));
		const lines = printed(t);
		await moveToOwners(path);
		const after = entriesOf(rowsOf(path));
		const was = before.get(id) ?? "";
		assert.equal(after.get(id), was.replace(/"kind":"[a-z.]+"/, '"kind":"pi.user"'));
		assert.deepEqual(
			lines.filter((line) => line.includes("can't be read")),
			["a past answer to a card in conversation 242 can't be read: it is kept, and shows as the text the model read"],
		);
		assert.doesNotMatch([...after.values()].join("\n"), olderKinds);
	});
}

test("a second start changes nothing", async (t) => {
	const path = databaseOf(t, OWNERS);
	const lines = printed(t);
	await moveToOwners(path);
	const once = rowsOf(path);
	assert.equal(lines.splice(0).length, 3);
	await moveToOwners(path);
	assert.deepEqual(rowsOf(path), once);
	assert.deepEqual(lines, []);
});

/** SQL that changes the last whole value of the document of `kind`. */
const changing = (kind: string, change: string) =>
	`UPDATE document_revisions SET content = ${change} WHERE document_id = (SELECT max(id) FROM documents WHERE kind = '${kind}');`;

for (const [what, sql, said] of [
	[
		"a mode that is none of them",
		changing("connectors.catalog", "json_set(content, '$.modes.note_edit', 'sometimes')"),
		/the mode of the tool note_edit can't be read, and it would be lost/,
	],
	[
		"a reviewed tool with no mode",
		changing("connectors.catalog", "json_remove(content, '$.entries.keywords.tools[1].mode')"),
		/the mode of the tool mcp__keywords__save_word can't be read/,
	],
	[
		"a person's own mode that is none",
		changing("connectors.choices", `json_set(content, '$.modes."sam@localhost".keywords.mcp__keywords__save_word', 1)`),
		/the mode of the tool mcp__keywords__save_word can't be read/,
	],
	[
		"a document of a later version",
		"UPDATE document_revisions SET version = 7 WHERE document_id = (SELECT id FROM documents WHERE kind = 'connectors.catalog');",
		/connectors\.catalog is at version 7/,
	],
	[
		"what it writes, there already",
		`INSERT INTO record_ids VALUES (9000, 'document');
			INSERT INTO documents VALUES (9000, 'approvals.modes', 0, '', 'session', 0, 1, NULL,
				'{"id":9000,"kind":"approvals.modes","scope":{"kind":"session"},"createdAt":1}');
			INSERT INTO document_revisions VALUES (9000, 1, 'base', 1, '{"tools":{},"reviews":{},"people":{}}');
			UPDATE durable_metadata SET next_id = '9001';`,
		/it already holds approvals\.modes, beside what they come from/,
	],
	[
		"a queue that can't be read",
		changing("pi.inbox", `'{"waiting":[{"entry":{"kind":"library.grant"}}]}'`),
		/\(pi\.inbox\) can't be read/,
	],
	[
		"a failure once the rest is written",
		"CREATE TRIGGER fails BEFORE INSERT ON documents WHEN NEW.kind = 'cliquet-apps.builder' BEGIN SELECT RAISE(ABORT, 'full'); END;",
		/full/,
	],
] as const) {
	test(`${what} stops the conversion, and leaves every row as it was`, async (t) => {
		const path = databaseOf(t, OWNERS + sql);
		const before = rowsOf(path);
		const lines = printed(t);
		await assert.rejects(moveToOwners(path), said);
		assert.ok(isDeepStrictEqual(rowsOf(path), before), "a row changed");
		assert.deepEqual(lines, []);
	});
}

test("a database from before today's names is brought up to date by both conversions, in one start", async (t) => {
	const path = databaseOf(t, OLDER);
	const lines = printed(t);
	await renameStored(path);
	const before = rowsOf(path);
	await moveToOwners(path);
	const after = rowsOf(path);
	assert.deepEqual(others(after), others(before));
	assert.ok(!lines.some((line) => line.includes("can't be read")));
	assert.doesNotMatch(JSON.stringify(after).replaceAll('\\"', '"'), olderKinds);
	const [were, are] = [entriesOf(before), entriesOf(after)];
	const answers = [...were].filter(([, record]) => ANSWERS.includes(JSON.parse(record).kind));
	assert.deepEqual(
		answers.map(([id, record]) => {
			const { kind, data } = JSON.parse(are.get(id) ?? "");
			// The rest of the row, from what the model read on, is the same to the letter.
			const rest = record.slice(record.indexOf(',"model":'));
			assert.equal(are.get(id), `{"kind":"approvals.decision","data":${JSON.stringify(data)}${rest}`);
			return [kind, data.tool, data.answer, Object.keys(data.outcome ?? {})];
		}),
		[
			["approvals.decision", "library_request", "once", ["allowed", "refused"]],
			["approvals.decision", "calendar_create", "once", ["action", "events"]],
			["approvals.decision", "note_edit", "always", []],
			...Array(3).fill([
				...["approvals.decision", "schedule_propose", "once"],
				["action", "approved", "title", "family", "routine"],
			]),
		],
	);
	assert.deepEqual(documents(after, "connectors.allowed"), []);
	assert.deepEqual(
		documents(after, "connectors.switches").map(({ conversation, value }) => [conversation, value]),
		documents(before, "connectors.allowed").map(({ conversation, value }) => [
			conversation,
			{ connectors: value.connectors },
		]),
	);
	assert.equal(only(after, "sandbox.ownership").version, 2);
	same(
		only(after, "sandbox.ownership").value,
		only(before, "sandbox.ownership").value,
		"the sandbox's own document says what it said",
	);
});

test("a catalog of the first version, with an entry marked as the family's apps service, gives a plain connector its builder's tools on Never, and the built-in's tools the owner's modes", async (t) => {
	const entry = (id: string, tools: Record<string, string | undefined>, more = {}) => ({
		id,
		label: id,
		sentence: "s",
		address: `https://${id}.example/me/mcp`,
		on: true,
		tools: Object.entries(tools).map(([name, mode]) => ({
			name,
			description: name,
			inputSchema: { type: "object" },
			...(mode === undefined ? {} : { mode }),
		})),
		by: ALEX,
		at: 1,
		...more,
	});
	const cliquet = {
		list_apps: "always",
		execute: "ask",
		build_app: "always",
		delete_app: "ask",
		upload_app_file: "auto",
		create_token: "never",
		grant_access: "always",
	};
	// The marked entry followed its service, and kept the owner's mode of a tool it dropped.
	const old = {
		entries: {
			cliquet: entry("cliquet", cliquet, {
				followed: { at: 5, changes: { added: [], removed: ["docs"], changed: [], guidance: false } },
				modesKept: { docs: "never" },
			}),
			dict: entry("dict", { look_up: "ask" }),
		},
		builtIn: {},
		modes: { mcp__exa__web_fetch_exa: "always", mcp__family_apps__build_app: "ask" },
		reviews: {},
		appsService: "cliquet",
	};
	const path = databaseOf(
		t,
		`${OWNERS}
			${changing("connectors.catalog", `'${JSON.stringify(old)}'`)}
			UPDATE document_revisions SET version = 1
				WHERE document_id = (SELECT id FROM documents WHERE kind = 'connectors.catalog');`,
	);
	printed(t);
	await moveToOwners(path);
	const after = rowsOf(path);
	const nameless = (tools: object) => Object.fromEntries(Object.keys(tools).map((name) => [name, undefined]));
	assert.deepEqual(only(after, "connectors.catalog").value, {
		entries: {
			cliquet: entry("cliquet", nameless(cliquet)),
			dict: entry("dict", { look_up: undefined }),
		},
		builtIn: {},
		reviews: {},
	});
	assert.deepEqual(only(after, "approvals.modes").value.tools, {
		mcp__exa__web_fetch_exa: "always",
		// A mode the owner set for the built-in's tool already stands.
		mcp__family_apps__build_app: "ask",
		// The owner's modes carry over, as they were, but those the service's table gives the tool anyway.
		mcp__family_apps__execute: "ask",
		mcp__family_apps__delete_app: "ask",
		mcp__family_apps__upload_app_file: "auto",
		mcp__family_apps__grant_access: "always",
		mcp__family_apps__docs: "never",
		// Its builder's tools go to every conversation now, where a publish over an app's data would not ask: Never.
		mcp__cliquet__list_apps: "always",
		mcp__cliquet__execute: "ask",
		mcp__cliquet__build_app: "never",
		mcp__cliquet__delete_app: "never",
		mcp__cliquet__upload_app_file: "never",
		mcp__cliquet__create_token: "never",
		mcp__cliquet__grant_access: "always",
		mcp__dict__look_up: "ask",
	});
});

/** The app's session on the database at `path`, as every version opens it. */
async function openSession(path: string): Promise<Harness> {
	const options = { models: buildModels(FAUX_MODELS).models, registry: createRegistry() };
	return Harness.open(await openNodeSqliteStorage(path), options, context);
}

test("a new database gets the mark alone, silently, and its first conversation is still the first", async (t) => {
	const path = databaseOf(t, "");
	const lines = printed(t);
	await renameStored(path);
	await moveToOwners(path);
	const once = rowsOf(path);
	assert.deepEqual(
		(once.documents ?? []).map((row) => row.kind),
		["app.sandbox", "sandbox.ownership"],
	);
	await renameStored(path);
	await moveToOwners(path);
	assert.deepEqual(rowsOf(path), once);
	assert.deepEqual(lines, []);

	const session = await openSession(path);
	assert.equal((await session.root(context)).id, 1);
	await session.close(context);
});

test("an older version refuses a database once converted", async (t) => {
	// As the version before defined it, which reads it before it opens a conversation or a page.
	const Sandbox = defineDoc<{ owner: string; forget?: number[] }>({
		kind: "sandbox.ownership",
		version: 1,
		scope: "session",
		initial: () => ({ owner: "", forget: [] }),
		checkpointWhen: () => true,
	});
	printed(t);
	for (const path of [databaseOf(t, OWNERS), databaseOf(t, "")]) {
		await renameStored(path);
		await moveToOwners(path);
		const session = await openSession(path);
		await assert.rejects(session.snapshot(Sandbox, context), /newer version 2 than 1/);
		await assert.rejects(
			session.commit(async (tx) => void (await tx.doc(Sandbox)), context),
			/newer version 2 than 1/,
		);
		await session.close(context);
	}
});
