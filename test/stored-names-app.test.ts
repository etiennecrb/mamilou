// The app started on what an older version stored (`stored-names.sql`): everyone finds what they had, what was under way
// goes on once, and a database it can't bring up to date is left alone. What changes in the rows is
// `stored-names.test.ts`'s. The clock is at the moment that version stopped, so no schedule is due.
import "./instance.ts";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { fakeClock } from "./fake-clock.ts";
import { bothNames, OLDER, rowsOf } from "./older-database.ts";
import { until } from "./until.ts";

process.env.TZ = "Europe/Paris";
process.env.OWNER_EMAIL = "alex@localhost";
// Maps and the family's apps, which someone switched off, are there to be on or off.
process.env.GOOGLE_MAPS_EMBED_KEY = "made-up";
process.env.CONNECTOR_KEY = Buffer.alloc(32, 7).toString("base64");

const { context, openAgent } = await import("../src/agent/agent.ts");
const { devCliquet } = await import("../src/agent/dev-apps.ts");
const { RUN_TOOLS, ROUTINE_MESSAGE, ROUTINE_PROPOSAL_TOOLS } = await import("../src/extensions/routines/routines.ts");
const { STORED_NAMES } = await import("../src/agent/stored-names.ts");
const { createApp } = await import("../src/server/app.tsx");

const [ALEX, SAM, NOA] = ["alex@localhost", "sam@localhost", "noa@localhost"];
const PATH = join(process.env.DATA_DIR ?? "", "app.sqlite");

/** Conversations of the older database, by what they are. */
const ID = {
	shared: 1 as ConversationId,
	doctor: 85 as ConversationId,
	asked: 121 as ConversationId,
	off: 191 as ConversationId,
	deleted: 384 as ConversationId,
	familyRun: 402 as ConversationId,
	samsRun: 414 as ConversationId,
};

/** Puts the older database, with `sql` run on it, in the place of the app's. */
function older(sql = ""): void {
	for (const end of ["", "-wal", "-shm"]) {
		rmSync(PATH + end, { force: true });
	}
	const db = new DatabaseSync(PATH);
	db.exec(OLDER + sql);
	db.close();
}

/** A clock at the moment the older version stopped. */
const stopped = () => fakeClock(Date.parse("2026-12-14T15:05:00Z"));
const open = (clock = stopped()) => openAgent(clock, undefined, undefined, devCliquet());
type Agent = Awaited<ReturnType<typeof open>>;

/** Waits until what was under way in the older database is over. */
async function settled(agent: Agent): Promise<void> {
	await until(async () => {
		const lists = await Promise.all([ALEX, SAM, NOA].map((person) => agent.as(person).list("en")));
		return !lists.flat().some((chat) => chat.running);
	}, "every answer");
	await until(async () => {
		const lists = await Promise.all([ALEX, SAM].map((person) => agent.as(person).routines.list()));
		return !lists.flat().some(({ runs }) => runs.some((run) => run.state === "running"));
	}, "the end of the runs");
}

/** What `person` finds of theirs and the family's. */
async function seenBy(agent: Agent, person: string) {
	const me = agent.as(person);
	return {
		conversations: (await me.list("en"))
			.map((chat) => `${chat.id} ${chat.title}${chat.routine === true ? ", a run" : ""}`)
			.sort(),
		notes: (await me.notes.read()).notes.map((note) => `${note.title}: ${note.body}`),
		schedules: (await me.routines.list()).map(({ routine }) => routine.prompt),
		files: (await me.library.read((await me.library.family()) ?? 0)).files.map((file) => file.name),
		name: (await me.people()).names[person],
		limits: await me.usage?.limits(),
	};
}

/** Where Maps and the family's apps are on, in what `settings` or `conversation` gives of the connectors. */
const on = (connectors: { connector: { id: string }; on: boolean }[]) =>
	["maps", "family-apps"].filter((id) => connectors.some(({ connector, on }) => connector.id === id && on));

test("everyone finds what they had, and nothing of anyone else's, and a second start changes nothing", async (t) => {
	older();
	const lines: string[] = [];
	t.mock.method(console, "log", (line: string) => lines.push(line));
	const shared = {
		conversation: `${ID.shared} Dev title: remember that the bins`,
		note: "Family: - the bins go out on Tuesday",
		schedule: "say nothing if the bins are out",
		files: ["lease.txt", "insurance.txt"],
	};
	const expected = {
		[ALEX]: {
			conversations: [
				shared.conversation,
				"103 Dev title: which tiles for the",
				"260 Dev schedule, a run",
				"50 Dev title: Alex only: the surprise",
				"71 Dev title: Alex only: the surprise",
			],
			notes: [shared.note, "Kitchen: "],
			schedules: ["What time is it?", shared.schedule],
			files: shared.files,
			name: "Alex",
			limits: { warnAt: 2, ceiling: 10, personCaps: { [NOA]: 20 }, budget: 150, familyCap: 200 },
		},
		[SAM]: {
			conversations: [
				shared.conversation,
				`${ID.off} Dev title: look up cat`,
				`${ID.samsRun} Dev schedule, a run`,
				`${ID.doctor} Dev title: Sam only: the doctor`,
			],
			notes: [shared.note, "Sam's gifts: - [ ] A scarf for Alex\n\n- [ ] A kite for Noa\n\n- [ ] A teapot"],
			schedules: [shared.schedule, "Is the tax form done?"],
			files: shared.files,
			name: "Sam",
			limits: undefined,
		},
		[NOA]: {
			conversations: [shared.conversation, `${ID.asked} Dev title: ask me`],
			notes: [shared.note],
			schedules: [shared.schedule],
			files: shared.files,
			name: "Noa",
			limits: undefined,
		},
	};
	for (const start of ["the first start", "the second"]) {
		const agent = await open();
		try {
			await settled(agent);
			for (const [person, had] of Object.entries(expected)) {
				assert.deepEqual(await seenBy(agent, person), had, `${person}, at ${start}`);
			}
			// Not theirs, so there is none; and one Sam had deleted, which this start erases as the last would have.
			assert.equal(await agent.as(ALEX).get(ID.doctor), undefined);
			assert.deepEqual(
				lines.filter((line) => line.startsWith("erased")),
				[`erased 1 deleted conversation(s): ${ID.deleted}`],
			);
		} finally {
			await agent.close();
		}
	}
	assert.equal(lines.filter((line) => line.startsWith("renamed what an older version stored")).length, 1);
});

test("a connector switched off stays off, for a person and for a conversation, whose extensions all have today's names", async () => {
	older();
	const agent = await open();
	try {
		await settled(agent);
		assert.deepEqual(on(await agent.as(NOA).connectors.settings()), ["family-apps"]);
		assert.deepEqual(on(await agent.as(SAM).connectors.settings()), ["maps", "family-apps"]);
		assert.deepEqual(on(await agent.as(SAM).connectors.conversation(ID.off)), []);
		assert.deepEqual(on(await agent.as(ALEX).connectors.conversation(ID.shared)), ["maps", "family-apps"]);
	} finally {
		await agent.close();
	}
	const rows = rowsOf(PATH);
	const agents = new Set(rows.documents?.filter((row) => row.kind === "pi.agent").map((row) => row.id));
	const chosen = (rows.document_revisions ?? [])
		.filter((row) => agents.has(row.document_id as number))
		.flatMap((row) => Object.values(JSON.parse(row.content as string).extensions ?? {}).flat() as string[]);
	assert.ok(chosen.includes("maps"));
	const names = [...Object.keys(STORED_NAMES.extensions), "scheduled-run"];
	assert.deepEqual(
		chosen.filter((name) => names.includes(name)),
		[],
	);
});

test("a run under way goes on: its message is sent once, it ends as it would have, and its conversation loses its tools", async () => {
	older();
	const agent = await open();
	try {
		await settled(agent);
		const me = agent.as(SAM);
		const [familys, sams] = await me.routines.list();
		assert.deepEqual([familys?.runs[0]?.conversation, familys?.runs[0]?.state], [ID.familyRun, "quiet"]);
		assert.equal(familys?.routine.paused, undefined);
		assert.deepEqual([sams?.runs[0]?.conversation, sams?.runs[0]?.state], [ID.samsRun, "answered"]);
		assert.deepEqual([sams?.routine.paused, sams?.routine.pausedBy?.reason], [true, "Dev: done"]);
		for (const id of [ID.familyRun, ID.samsRun]) {
			const conversation = await me.get(id);
			assert.ok(conversation);
			const entries = (await conversation.entries({}, 50, undefined, context)).items;
			assert.equal(entries.filter((entry) => entry.kind === ROUTINE_MESSAGE).length, 1);
			const { tools } = await conversation.agent(context);
			assert.deepEqual(
				tools.map((tool) => tool.name).filter((name) => RUN_TOOLS.includes(name)),
				[],
			);
		}
	} finally {
		await agent.close();
	}
});

test("a schedule set up before runs at its next time, and its card still says what was decided", async () => {
	older();
	const clock = stopped();
	const agent = await open(clock);
	try {
		await settled(agent);
		const me = agent.as(ALEX);
		const page = await (await createApp(agent).fetch(new Request(`http://localhost/c/${ID.shared}`))).text();
		assert.equal(page.match(/wants to schedule a task/g)?.length, 2, "both cards");
		assert.equal(page.match(/>Scheduled: Dev schedule</g)?.length, 2, "both approved");
		const conversation = await me.get(ID.shared);
		assert.ok(conversation);
		const again = await me.approve(conversation, "dev-call-8", ROUTINE_PROPOSAL_TOOLS, "once");
		assert.equal(again, "closed", "not decided again");

		const due = Date.parse("2026-12-15T06:30:00Z");
		clock.advance(due);
		await until(async () => (await me.routines.list())[0]?.runs[0]?.due === due, "the next run");
	} finally {
		await agent.close();
	}
});

test("a database with data under an older name and its new one keeps the app from starting, and changes in no row", async () => {
	older(bothNames("NULL"));
	const before = rowsOf(PATH);
	await assert.rejects(open(), /can't be brought up to date: .* app\.thread and conversations\.access\./);
	assert.deepEqual(rowsOf(PATH), before);
});
