// The routines on Pi Durable, with the approvals and none of the app, as another assistant would put them together: one
// the model proposes, the person allows and its clock runs at its time, over a restart; one cut off as it answers; and
// what another person's conversation reaches of them.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { contentText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { AgentDoc, type Conversation, type ConversationId, configure, type EntryId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { allowed } from "../src/extensions/approvals/gate.ts";
import { routineChanges } from "../src/extensions/routines/routine-changes.ts";
import { routineClocks } from "../src/extensions/routines/routine-clock.ts";
import type { Audience } from "../src/extensions/routines/routine-readers.ts";
import { routineRuns } from "../src/extensions/routines/routine-runs.ts";
import { routineApprovals, routinesExtension } from "../src/extensions/routines/routine-tools.ts";
import {
	NOTHING_TO_REPORT_TOOL,
	ROUTINE_MESSAGE,
	readRoutines,
	SCHEDULE_OPEN_TOOL,
	SCHEDULE_PROPOSE_TOOL,
} from "../src/extensions/routines/routines.ts";
import type { RoutinesNeeds } from "../src/extensions/routines/routines-needs.ts";
import { asking } from "./asking-fixture.ts";
import { fakeClock } from "./fake-clock.ts";
import { until } from "./until.ts";

const SAM = "sam@localhost";
const MORNING = { title: "Morning", prompt: "What is on today?", repeat: "daily", time: "07:30", family: false };
const DUE = Date.parse("2027-01-12T07:30:00Z");

/** The messages of the turn from entry `from` to entry `to`. */
async function turnOf(conversation: Conversation, from: EntryId, to: EntryId) {
	const { items } = await conversation.entries({ order: "ascending" }, 50, undefined, context);
	return items.filter(({ id }) => id >= from && id <= to).flatMap(({ model }) => model ?? []);
}

/** What an app gives the routines that keeps nothing of its own: every conversation is `place.audience`'s. */
function family(at: string) {
	const clock = fakeClock(Date.parse(at));
	const place: { audience: Audience } = { audience: { person: SAM } };
	const told: string[] = [];
	/** The runs' conversations, by their names. */
	const opened: { title: string; owner: string }[] = [];
	const later: { app?: Awaited<ReturnType<typeof asking>> } = {};
	/** Whether a run came to rest on a card, which was answered before that was kept (`checked`): not unless a test asks. */
	const rest = { heard: true, checked: Promise.withResolvers<void>() };
	const root = () => {
		assert.ok(later.app);
		return later.app.root;
	};
	const needs: RoutinesNeeds = {
		timeZone: "UTC",
		now: clock.now,
		home: async () => root().id,
		placeOf: async (_read, id) => ({ ...place, project: undefined, shared: false, run: id !== root().id }),
		reads: async () => true,
		isShared: async () => false,
		isForgotten: async () => false,
		projectsFor: async () => () => undefined,
		isFamilyProject: async () => undefined,
		names: async () => () => "Sam",
		checkEntry: (name) => assert.fail(`no entry is called ${name}`),
		pickedEntry: async () => undefined,
		missingEntry: async () => undefined,
		allowed,
		waitsOnAnswer: async () => false,
		questionWaiting: async () => undefined,
		untilRest: () => (rest.heard ? new Promise<never>(() => {}) : Promise.resolve("rests")),
		async stillRests() {
			rest.heard = true;
			rest.checked.resolve();
			return false;
		},
		answeredIn: async () => new Set(),
		async openConversation(tx, { title, owner }) {
			const { id } = await tx.createConversation({ ownership: { kind: "ownerless" } });
			const { model } = await tx.doc(AgentDoc, root().id);
			await configure(tx, id, { model });
			opened.push({ title, owner });
			return id;
		},
		isOpen: async () => true,
		sentLine: (sent) => `It is ${new Date(sent).toISOString().slice(0, 10)}.`,
		keptFromModel: async () => undefined,
		limitAfter: async () => undefined,
		explainUnanswered: async () => {},
		recapTurn: async () => {},
		async turnEnd(conversation, from, to) {
			const last = (await turnOf(conversation, from, to)).at(-1);
			return { failed: false, error: undefined, line: last === undefined ? undefined : contentText(last.content) };
		},
		async reasonOf(conversation, from, to, tool) {
			for (const message of await turnOf(conversation, from, to)) {
				for (const part of message.role === "assistant" ? message.content : []) {
					if (part.type === "toolCall" && part.name === tool) {
						return String(part.arguments.reason);
					}
				}
			}
			return undefined;
		},
		hideRun: async () => {},
		notify: async (_id, concerns, notice) => {
			if (concerns(SAM)) {
				told.push(notice("en").body);
			}
		},
	};
	return { clock, place, told, opened, rest, needs, later };
}

/** The routines on what the database at `path` stores, their clocks armed as a start does. */
async function start(path: string, at: string, { gate = true }: { gate?: boolean } = {}) {
	const { clock, later, needs, ...rest } = family(at);
	const clocks = routineClocks(needs, () => routineRuns(harness, needs));
	const extension = routinesExtension(needs, {
		tasks: clocks.tasks,
		carryOut: (...approved) => routineChanges({ harness, clock: clocks }, needs).carryOut(...approved),
	});
	const app = await asking(
		[extension],
		routineApprovals(needs, () => harness),
		{ gate, storage: await openNodeSqliteStorage(path), now: clock.now, setTimer: clock.setTimer },
	);
	later.app = app;
	const { harness } = app;
	await harness.commit(async (tx) => {
		const starting = clocks.starting();
		for (const task of (await tx.scanTasks({ conversationId: app.root.id }, 50)).items) {
			starting.see(task);
		}
		await starting.arm(tx);
	}, context);
	/** The one routine, and its runs as the page lists them. */
	async function routine() {
		const [item] = await routineChanges({ harness, clock: clocks }, needs).of(SAM).list();
		return item;
	}
	return {
		...app,
		...rest,
		clock,
		routine,
		/** Waits until the routine's clock sleeps until a time to come. */
		asleep: () =>
			until(async () => {
				const { items } = await harness.commit((tx) => tx.scanTasks({ status: "sleeping" }, 10), context);
				return items.some(({ state }) => state.status === "sleeping" && (state.until ?? 0) > clock.now());
			}, "the routine's clock asleep"),
		/** The routine's messages in the conversation of a run. */
		async sent(id: ConversationId) {
			const run = await harness.conversation(id, context);
			assert.ok(run);
			const { items } = await run.entries({ order: "ascending" }, 50, undefined, context);
			return items.filter(({ kind }) => kind === ROUTINE_MESSAGE);
		},
	};
}

/** A directory for the test's databases, removed after `run`. */
async function inFolder(run: (folder: string) => Promise<void>) {
	const folder = mkdtempSync(join(tmpdir(), "alone-routines-"));
	try {
		await run(folder);
	} finally {
		rmSync(folder, { recursive: true });
	}
}

test("a routine proposed and allowed runs at its time, after a restart, and tells whose it is", async () => {
	await inFolder(async (folder) => {
		const path = join(folder, "db.sqlite");
		const before = await start(path, "2027-01-11T10:00:00Z");
		const card = await before.card(SCHEDULE_PROPOSE_TOOL, MORNING);
		assert.match(JSON.stringify(card), new RegExp(`"title":"Morning".*"next":${DUE}`));
		assert.equal(await before.routine(), undefined, "nothing is scheduled before the yes");
		assert.equal(await before.decide(SCHEDULE_PROPOSE_TOOL, "once", {}, SAM), "sent");
		assert.equal((await before.result()).isError, false);
		assert.equal((await before.routine())?.routine.owner, SAM);
		await before.asleep();
		await before.close();

		const after = await start(path, "2027-01-11T20:00:00Z");
		after.harness.resume();
		await after.asleep();
		assert.deepEqual((await after.routine())?.runs, []);
		let read = "";
		after.answers([
			(transcript) => {
				read = JSON.stringify(transcript.messages);
				return fauxAssistantMessage("Swimming at six.");
			},
		]);
		after.clock.advance(DUE);
		await until(() => after.told.length > 0, "the run's end");
		assert.deepEqual(after.told, ["Swimming at six."]);
		assert.deepEqual(after.opened, [{ title: "Morning", owner: SAM }]);
		assert.match(read, /This conversation is a run of a scheduled task/);
		assert.match(read, /What is on today\?/);
		assert.match(read, /It is 2027-01-12\./);
		const [run] = (await after.routine())?.runs ?? [];
		assert.deepEqual([run?.due, run?.state, run?.text], [DUE, "answered", "Swimming at six."]);

		// The next day, it has nothing to say.
		await after.asleep();
		after.answers([
			fauxAssistantMessage(fauxToolCall(NOTHING_TO_REPORT_TOOL, { reason: "A free day" }), { stopReason: "toolUse" }),
		]);
		after.clock.advance(DUE + 86_400_000);
		await until(async () => (await after.routine())?.runs[0]?.state === "quiet", "the quiet run");
		assert.equal((await after.routine())?.runs[0]?.text, "A free day");
		assert.equal(after.told.length, 1);
		await after.close();
	});
});

test("a run cut off as it answers goes on at the next start, its message sent once", async () => {
	await inFolder(async (folder) => {
		const stored = join(folder, "before");
		mkdirSync(stored);
		const before = await start(join(stored, "db.sqlite"), "2027-01-11T10:00:00Z");
		await before.card(SCHEDULE_PROPOSE_TOOL, MORNING);
		await before.decide(SCHEDULE_PROPOSE_TOOL, "once", {}, SAM);
		await before.result();
		await before.asleep();
		const held = Promise.withResolvers<void>();
		let asked = false;
		before.answers([
			async () => {
				asked = true;
				await held.promise;
				return fauxAssistantMessage("Too late.");
			},
		]);
		before.clock.advance(DUE);
		await until(() => asked, "the run's request");
		cpSync(stored, join(folder, "after"), { recursive: true });

		const after = await start(join(folder, "after", "db.sqlite"), "2027-01-12T07:31:00Z");
		after.answers([fauxAssistantMessage("Swimming at six.")]);
		after.harness.resume();
		await until(() => after.told.length > 0, "the run's end");
		const { runs = [] } = (await after.routine()) ?? {};
		assert.deepEqual(
			runs.map(({ due, state }) => [due, state]),
			[[DUE, "answered"]],
		);
		assert.deepEqual(after.opened, [], "no second conversation");
		const id = runs[0]?.conversation;
		assert.ok(id !== undefined);
		assert.equal((await after.sent(id as ConversationId)).length, 1);
		held.resolve();
		await until(() => before.told.length > 0, "the first app's own end");
		await Promise.all([before.close(), after.close()]);
	});
});

test("a run whose card is answered just as it comes to rest goes on, and says once how it ends", async () => {
	await inFolder(async (folder) => {
		const app = await start(join(folder, "db.sqlite"), "2027-01-11T10:00:00Z");
		await app.card(SCHEDULE_PROPOSE_TOOL, MORNING);
		await app.decide(SCHEDULE_PROPOSE_TOOL, "once", {}, SAM);
		await app.result();
		await app.asleep();
		app.rest.heard = false;
		app.answers([
			async () => {
				await app.rest.checked.promise;
				return fauxAssistantMessage("Swimming at six.");
			},
		]);
		app.clock.advance(DUE);
		await until(() => app.told.length > 0, "the run's end");
		const [run] = (await app.routine())?.runs ?? [];
		assert.deepEqual([run?.state, run?.text], ["answered", "Swimming at six."]);
		assert.deepEqual(app.told, ["Swimming at six."]);
		assert.equal((await app.sent(run?.conversation as ConversationId)).length, 1, "its message is sent once");
		await app.close();
	});
});

test("without the approvals nothing is scheduled, and a person's routine is out of another's reach", async () => {
	await inFolder(async (folder) => {
		const unasked = await start(join(folder, "unasked.sqlite"), "2027-01-11T10:00:00Z", { gate: false });
		const { result } = await unasked.call(SCHEDULE_PROPOSE_TOOL, MORNING);
		assert.equal(result.isError, true);
		assert.match(contentText(result.content), /Nobody approved this/);
		assert.deepEqual((await readRoutines(unasked.harness, context)).routines, []);
		await unasked.close();

		const app = await start(join(folder, "asked.sqlite"), "2027-01-11T10:00:00Z");
		await app.card(SCHEDULE_PROPOSE_TOOL, MORNING);
		await app.decide(SCHEDULE_PROPOSE_TOOL, "once", {}, SAM);
		await app.result();
		const mine = await app.call(SCHEDULE_OPEN_TOOL, { schedule: 1 });
		assert.match(contentText(mine.result.content), /What is on today\?/);
		for (const audience of [{ person: "marie@localhost" }, { family: true }] as const) {
			app.place.audience = audience;
			const { result: refused } = await app.call(SCHEDULE_OPEN_TOOL, { schedule: 1 });
			assert.equal(refused.isError, true);
			assert.match(contentText(refused.content), /There is no schedule #1/);
		}
		await app.close();
	});
});
