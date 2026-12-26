// The routines' tools with the approvals and none of the app: a routine proposed waits for a yes, does what its card
// showed with what was picked there, and changes nothing without the approvals.
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { contentText } from "@earendil-works/pi-ai";
import type { DocumentReader } from "@earendil-works/pi-durable";
import { AskedCalls } from "../src/extensions/approvals/cards.ts";
import { allowed } from "../src/extensions/approvals/gate.ts";
import { type RoutineChanges, routineChanges } from "../src/extensions/routines/routine-changes.ts";
import { routineApprovals, routinesExtension } from "../src/extensions/routines/routine-tools.ts";
import {
	addRoutine,
	Routines,
	SCHEDULE_DELETE_TOOL,
	SCHEDULE_PROPOSE_TOOL,
} from "../src/extensions/routines/routines.ts";
import { asking } from "./asking-fixture.ts";

const BINS = { title: "Bins", prompt: "Take them out", repeat: "weekly", days: ["tue"], time: "19:00" };

type CarryOut = RoutineChanges["carryOut"];

/** What the routines need of a private conversation of Ann's, in no project. */
const needs = {
	timeZone: "Europe/Paris",
	now: Date.now,
	placeOf: async () => ({ audience: { person: "ann@family" }, project: undefined, shared: false, run: false }),
	projectsFor: async () => () => undefined,
	waitsOnAnswer: async () => false,
};

/** The routines' tools, held by the approvals unless `gate` is false, and what their calls carried out. */
async function family({ gate = true, missing }: { gate?: boolean; missing?: string } = {}) {
	const done: Parameters<CarryOut>[] = [];
	const reader: { now?: DocumentReader } = {};
	const carryOut: CarryOut = async (...change) => {
		done.push(change);
		return { routine: change[0].id ?? 1, family: change[1].family === true };
	};
	const extension = routinesExtension({ ...needs, allowed }, { tasks: [], carryOut });
	const checkEntry = (name: string) => assert.equal(name, "Deep", "no such entry");
	const rules = routineApprovals({ ...needs, checkEntry, missingEntry: async () => missing }, () => {
		assert.ok(reader.now);
		return reader.now;
	});
	const app = await asking([extension], rules, { gate });
	reader.now = app.harness;
	return { ...app, done };
}

test("a routine proposed waits for a yes, then its call makes it as the card showed it, with what was picked", async () => {
	const app = await family();
	const shown = await app.card(SCHEDULE_PROPOSE_TOOL, BINS);
	assert.deepEqual(app.done, [], "nothing before the answer");
	await assert.rejects(app.decide(SCHEDULE_PROPOSE_TOOL, "once", { entry: "Nope" }), /no such entry/);
	assert.deepEqual(app.done, [], "a name that is none leaves the card open");
	const picked = { family: true, entry: "Deep", language: "fr", title: "Not on the card" };
	assert.equal(await app.decide(SCHEDULE_PROPOSE_TOOL, "once", picked), "sent");
	const { text, isError } = await app.result();
	assert.equal(isError, false);
	assert.match(
		text,
		/^The person approved the schedule #1 "Bins": it is the family's, and runs every Tuesday at 19:00/,
	);
	assert.deepEqual(app.done, [
		[
			(shown as { routine: unknown }).routine,
			{ family: true, entry: "Deep", language: "fr" },
			{ conversation: app.root.id, call: "change", person: "ann@family" },
		],
	]);
	await app.close();
});

test("the conversation's own entry is taken though MODELS no longer has it, as its card offers it", async () => {
	const app = await family({ missing: "Old" });
	await app.card(SCHEDULE_PROPOSE_TOOL, BINS);
	assert.equal(await app.decide(SCHEDULE_PROPOSE_TOOL, "once", { entry: "Old" }), "sent");
	assert.equal((await app.result()).isError, false);
	assert.equal(app.done[0]?.[1].entry, "Old");
	await app.close();
});

test("a no, or no approvals at all, changes no routine", async () => {
	const app = await family();
	await app.card(SCHEDULE_PROPOSE_TOOL, BINS);
	assert.equal(await app.decide(SCHEDULE_PROPOSE_TOOL, "refuse"), "sent");
	assert.equal((await app.result()).isError, true);
	assert.deepEqual(app.done, []);
	await app.close();

	const bare = await family({ gate: false });
	for (const [tool, args] of [
		[SCHEDULE_PROPOSE_TOOL, BINS],
		[SCHEDULE_DELETE_TOOL, { schedule: 1 }],
	] as const) {
		const { result } = await bare.call(tool, args);
		assert.equal(result.isError, true);
		assert.equal(contentText(result.content), "Nobody approved this, so nothing was scheduled or changed.");
	}
	assert.deepEqual(bare.done, []);
	await bare.close();
});

test("a wrong proposal is refused with its reason, and nobody is asked: another's routine is as none", async () => {
	const app = await family();
	await app.harness.commit(async (tx) => {
		const fields = { title: "Theirs", prompt: "x", family: false, rule: { repeat: "daily", time: "07:00" } as const };
		addRoutine(await tx.doc(Routines), { ...fields, project: undefined, entry: undefined }, "zoe@family", 1);
	}, context);
	for (const [tool, args, reason] of [
		[SCHEDULE_PROPOSE_TOOL, { ...BINS, title: " " }, /A schedule needs a name/],
		[SCHEDULE_PROPOSE_TOOL, { ...BINS, repeat: "once", days: undefined, date: "2020-01-01" }, /That time has passed/],
		[SCHEDULE_PROPOSE_TOOL, { schedule: 1, title: "Mine" }, /There is no schedule #1/],
		[SCHEDULE_DELETE_TOOL, { schedule: 1 }, /There is no schedule #1/],
	] as const) {
		const { result } = await app.call(tool, JSON.parse(JSON.stringify(args)));
		assert.equal(result.isError, true);
		assert.match(contentText(result.content), reason);
	}
	assert.equal(await app.harness.snapshot(AskedCalls, app.root.id, context), undefined);
	assert.deepEqual(app.done, []);
	await app.close();
});

test("a call made again after a crash finds what it did, and one whose conversation is gone names it nowhere", async () => {
	const app = await family();
	const { harness, root } = app;
	let now = Date.parse("2027-01-11T05:00:00Z");
	let gone = false;
	const { carryOut } = routineChanges(
		{ harness, clock: { arm: async () => undefined, openRun: async () => {} } },
		{
			...needs,
			now: () => now,
			checkEntry: () => {},
			pickedEntry: async () => undefined,
			isFamilyProject: async () => undefined,
			isForgotten: async () => gone,
			isShared: async () => false,
			reads: async () => true,
		},
	);
	const stored = async () => (await harness.snapshot(Routines, context))?.routines ?? [];
	const card = { conversation: root.id, call: "one", person: "ann@family" };
	const rule = { repeat: "once", date: "2027-01-11", time: "19:00" } as const;
	const proposal = { title: "Bins", prompt: "Take them out", rule, family: false };

	assert.deepEqual(await carryOut(proposal, {}, card), { family: false, routine: 1 });
	now = Date.parse("2027-01-12T05:00:00Z");
	assert.deepEqual(await carryOut(proposal, {}, card), { family: false, routine: 1 }, "though its time passed since");
	assert.deepEqual(await carryOut(proposal, {}, { ...card, call: "late" }), { family: false }, "a new one is too late");
	assert.deepEqual(
		(await stored()).map(({ id, from }) => [id, from]),
		[[1, root.id]],
	);

	const [made] = await stored();
	assert.ok(made);
	const change = {
		...proposal,
		action: "update" as const,
		id: 1,
		version: made.changedAt,
		rule: { repeat: "daily", time: "08:00" } as const,
	};
	const again = { ...card, call: "two" };
	assert.deepEqual(await carryOut(change, {}, again), { routine: 1 });
	assert.deepEqual(await carryOut(change, {}, again), { routine: 1 }, "changed already, as the card said");
	assert.deepEqual(await carryOut({ ...change, title: "Other" }, {}, again), { routine: 1, missed: "stale" });

	gone = true;
	const daily = { ...proposal, rule: change.rule };
	assert.deepEqual(await carryOut(daily, {}, { ...card, call: "three" }), { family: false, routine: 2 });
	assert.equal((await stored()).find(({ id }) => id === 2)?.from, undefined);
	await app.close();
});
