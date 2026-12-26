// The approvals on Pi Durable alone, with none of the app: a call that must ask waits until a person answers, then runs
// on what they saw, once, whatever the taps, the messages, the limits and the restarts. With a tool made up here, which
// waters a garden's beds, and a model whose answers are the test's.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { type AssistantMessage, contentText, type TranscriptContext } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {
	type Conversation,
	createRegistry,
	defineExtension,
	defineTool,
	Harness,
	type Registry,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { arr, obj, str } from "@earendil-works/pi-schema";
import { Allowances, allowedHere, allowTool } from "../src/extensions/approvals/allowances.ts";
import type { ApprovalsNeeds, Mode, Rule } from "../src/extensions/approvals/approvals-needs.ts";
import { ANSWERED, type AnsweredData } from "../src/extensions/approvals/cards.ts";
import { type Decisions, decisions } from "../src/extensions/approvals/decisions.ts";
import { allowed, approvalGate } from "../src/extensions/approvals/gate.ts";

const ANN = "ann@family";
const BOB = "bob@family";

/** How the made-up tool asks: its card shows the beds, and the person picks some of them. */
const water: Rule = {
	atLeast: "ask",
	prepare: async (args) => {
		const { beds } = args as { beds: string[] };
		return beds.includes("pond")
			? { said: "The pond needs no water.", failed: true }
			: { shown: { beds: beds.map((bed) => bed.trim()) }, runs: beds.map((bed) => bed.trim()) };
	},
	choose: (runs, choice) => {
		const beds = runs as string[];
		const picked = choice === undefined ? beds.map((_, index) => index) : (choice as number[]);
		if (picked.some((index) => beds[index] === undefined)) {
			throw new RangeError("no such bed");
		}
		const kept = beds.filter((_, index) => picked.includes(index));
		const left = beds.filter((bed) => !kept.includes(bed));
		return kept.length === 0 ? undefined : { runs: { kept, left }, choice: picked };
	},
};

/** The tools allowed for the rest of the conversation, by whom and when. */
const allowances = async ({ harness, conversation }: Garden) =>
	(await harness.snapshot(Allowances, conversation.id, context))?.tools ?? {};

type Setting = {
	/** Whether the gate is there: an app that leaves it out has the tool alone. */
	gate?: boolean;
	mode?: Mode;
	own?: Mode;
	limited?: boolean;
	verdict?: Awaited<ReturnType<ApprovalsNeeds["judge"]>>;
	/** Whom the radio's calls act as, once they act as someone. */
	actsAs?: string;
	/** Holds the tool in the middle of its work. */
	hold?: Promise<void>;
};

type Garden = {
	harness: Harness;
	registry: Registry;
	cards: Decisions;
	conversation: Conversation;
	/** What the tools did, across restarts. */
	did: string[];
	/** The cards that opened, across restarts: each call told to be open for the first time. */
	opened: string[];
	/** What the model read at each request, across restarts. */
	read: TranscriptContext["messages"][];
	/** What the setting is now, which the gate reads when it is installed again. */
	setting: Setting;
	reinstall(): void;
	restart(setting?: Setting): Promise<void>;
	/** Starts again from what is stored, with the app before stopped where it was. */
	crash(setting?: Setting): Promise<void>;
};

/** An answer that calls the made-up tool for each list of beds, or `radio` for a name. */
const calls = (...rounds: (string[] | string)[]) =>
	fauxAssistantMessage(
		rounds.map((beds, index) =>
			typeof beds === "string"
				? fauxToolCall("radio", { song: beds }, { id: `radio-${index}` })
				: fauxToolCall("water", { beds }, { id: `water-${index}` }),
		),
		{ stopReason: "toolUse" },
	);

async function garden(answers: AssistantMessage[], setting: Setting, use: (garden: Garden) => Promise<void>) {
	const folder = mkdtempSync(join(tmpdir(), "alone-approvals-"));
	let stored = join(folder, "0");
	mkdirSync(stored);
	const crashed: Harness[] = [];
	const faux = fauxProvider();
	const read: Garden["read"] = [];
	faux.setResponses(
		answers.map((answer) => (asked: TranscriptContext) => {
			read.push([...asked.messages]);
			return answer;
		}),
	);
	const models = createModels();
	models.setProvider(faux.provider);
	const did: string[] = [];
	const opened: string[] = [];
	const it = { did, opened, read, setting } as Garden;

	async function open(): Promise<void> {
		const watering = defineTool({
			name: "water",
			description: "Waters beds.",
			parameters: obj({ beds: arr(str()) }),
			execute: async (_args, api, ctx) => {
				const yes = await allowed(api, ctx);
				if (yes === undefined) {
					return { output: [{ type: "text", text: "Nobody allowed this." }], isError: true };
				}
				const { kept, left } = yes.runs as { kept: string[]; left: string[] };
				did.push(`${yes.by}: ${kept.join(", ")}`);
				await it.setting.hold;
				return { output: [{ type: "text", text: `Watered ${kept.join(", ")}; left ${left.join(", ") || "none"}.` }] };
			},
		});
		const radio = defineTool({
			name: "radio",
			description: "Plays a song.",
			parameters: obj({ song: str() }),
			execute: async ({ song }) => {
				did.push(`played ${song}`);
				return { output: [{ type: "text", text: `Playing ${song}.` }] };
			},
		});
		it.registry = createRegistry();
		it.registry.install(defineExtension({ name: "garden", tools: [watering, radio] }));
		it.reinstall = () => {
			if (it.setting.gate === false) {
				return;
			}
			it.registry.install(
				approvalGate({
					tools: [watering, radio],
					rules: { water },
					mode: () => it.setting.mode ?? "always",
					asksWhen: (name) => {
						const as = it.setting.actsAs;
						return name !== "radio" || as === undefined
							? undefined
							: {
									because: async () => undefined,
									actsAs: async () => as,
									same: (asked, now) => asked === now,
									goesAs: (_args, now) => did.push(`as ${now}`),
								};
					},
					ownMode: (name) => (name === "radio" ? async () => it.setting.own : undefined),
					allowedHere,
					judge: async () => it.setting.verdict,
					asked: async (call) => {
						const known = (await it.cards.open(call.conversation)).has(call.call);
						const answer = await it.cards.asked(call);
						if (answer === "open" && !known) {
							opened.push(call.call);
						}
						return answer;
					},
				}),
			);
		};
		it.reinstall();
		const storage = await openNodeSqliteStorage(join(stored, "garden.db"));
		it.harness = await Harness.open(storage, { models, registry: it.registry }, context);
		it.cards = decisions({
			harness: it.harness,
			now: () => 7,
			rules: { water },
			withheld: async () => it.setting.limited === true,
			answered: () => {},
			joinsTurn: async () => () => true,
		});
		const [first] = (await it.harness.commit((tx) => tx.scanConversations({}, 1), context)).items;
		const found = first === undefined ? undefined : await it.harness.conversation(first.id, context);
		it.conversation = found ?? (await it.harness.createConversation({ ownership: { kind: "ownerless" } }, context));
		await it.conversation.configure({ model: { provider: "faux", modelId: "faux-1" } }, context);
		it.harness.resume();
	}

	it.restart = async (next = it.setting) => {
		await it.harness.close(context);
		it.setting = next;
		await open();
	};
	it.crash = async (next = it.setting) => {
		crashed.push(it.harness);
		const copy = join(folder, String(crashed.length));
		cpSync(stored, copy, { recursive: true });
		stored = copy;
		it.setting = next;
		await open();
	};
	await open();
	try {
		await use(it);
	} finally {
		await Promise.all(crashed.map((harness) => harness.close(context)));
		await it.harness.close(context);
		rmSync(folder, { recursive: true });
	}
}

async function until(check: () => Promise<boolean> | boolean, what: string) {
	const deadline = Date.now() + 10_000;
	while (!(await check())) {
		assert.ok(Date.now() < deadline, `${what} within 10 s`);
		await sleep(5);
	}
}

/** Sends the person's message, and waits until `cards` calls wait for an answer. */
async function ask(it: Garden, cards = 1) {
	const sent = await it.conversation.submit({ type: "input", content: "Water the garden" }, context);
	await until(async () => (await it.cards.open(it.conversation.id)).size === cards, "the cards");
	return sent;
}

const idle = (it: Garden) => it.conversation.waitForIdle(context);

const entriesOf = async (it: Garden) =>
	(await it.conversation.entries({ order: "ascending" }, 100, undefined, context)).items;

/** The results of the turn, as the model reads them: their text, by the call. */
async function results(it: Garden) {
	return (await entriesOf(it)).flatMap(({ model }) =>
		(model ?? []).flatMap((message) =>
			message.role === "toolResult"
				? [{ call: message.toolCallId, text: contentText(message.content), error: message.isError }]
				: [],
		),
	);
}

const textsOf = async (it: Garden) => (await results(it)).map(({ text }) => text);

const answersIn = async (it: Garden) =>
	(await entriesOf(it)).filter(({ kind }) => kind === ANSWERED).map(({ data }) => data as AnsweredData);

const DONE = fauxAssistantMessage("Done.");

test("a call that must ask waits, then runs once on what its card showed, however often the yes comes", async () => {
	await garden([calls([" roses "]), DONE], {}, async (it) => {
		await ask(it);
		const [[id, card] = []] = await it.cards.open(it.conversation.id);
		assert.deepEqual([id, card?.tool, card?.details], ["water-0", "water", { beds: ["roses"] }]);
		assert.deepEqual(it.did, [], "nothing ran");

		const yes = () => it.cards.decide(it.conversation, "water-0", "water", "once", undefined, ANN);
		assert.deepEqual(await Promise.all([yes(), yes(), yes()]), ["sent", "sent", "sent"]);
		await idle(it);
		assert.deepEqual(it.did, [`${ANN}: roses`], "once, as whoever said yes");
		assert.deepEqual(await textsOf(it), ["Watered roses; left none."], "the model reads the result of its own call");
		assert.equal(it.read.length, 2, "and made no other");
		assert.deepEqual(await answersIn(it), [
			{ call: "water-0", tool: "water", answer: "once", choice: [0], by: ANN, at: 7 },
		]);
		assert.equal(await yes(), "sent");
		assert.deepEqual(it.did, [`${ANN}: roses`]);
	});
});

test("the call runs with what the person picked, never more than was shown, and the model hears the rest", async () => {
	await garden([calls(["roses", "peas", "leeks"]), DONE], {}, async (it) => {
		await ask(it);
		const pick = (choice: number[]) => it.cards.decide(it.conversation, "water-0", "water", "once", choice, BOB);
		await assert.rejects(pick([0, 7]), RangeError, "a choice that is none is refused");
		assert.equal((await it.cards.open(it.conversation.id)).size, 1, "and the card stays open");
		assert.equal(await pick([0, 2]), "sent");
		await idle(it);
		assert.deepEqual(it.did, [`${BOB}: roses, leeks`]);
		assert.deepEqual(await textsOf(it), ["Watered roses, leeks; left peas."]);
	});
});

test("a wrong call is refused before anybody is asked, and a no reaches the model, which nothing answers late", async () => {
	await garden([calls(["pond"]), calls(["roses"]), calls(["peas"]), DONE], {}, async (it) => {
		await ask(it);
		assert.deepEqual(await textsOf(it), ["The pond needs no water."]);
		assert.equal(it.opened.length, 1, "for the second call alone");
		assert.equal(await it.cards.decide(it.conversation, "water-0", "water", "refuse", undefined, ANN), "sent");
		await until(() => it.opened.length === 2, "the next card");
		assert.match((await textsOf(it))[1] ?? "", /^The person refused this call/);
		assert.equal(await it.cards.decide(it.conversation, "water-0", "radio", "once", undefined, ANN), "closed");
		assert.equal(await it.cards.decide(it.conversation, "water-0", "water", "once", [], ANN), "sent");
		await idle(it);
		assert.match((await textsOf(it))[2] ?? "", /^The person refused this call/, "picking nothing is a no");
		assert.deepEqual(it.did, []);
	});
});

/**
 * Writes `text` back instead of an answer, as the app does: the open cards close in the commit of the message, which the
 * turn reads, or which starts a run of its own when it is to be read `apart`.
 */
async function writeBack(it: Garden, text: string, apart?: "goesOn" | "ends") {
	const reply = await it.harness.commit(async (tx) => {
		(await it.cards.closing(tx, it.conversation.id)).close(apart);
		const whenBusy = apart === undefined ? "steer" : "followUp";
		const input = { type: "input", content: text, requestId: `back:${text}`, whenBusy } as const;
		return it.conversation.admit(tx, input);
	}, context);
	return it.harness.submission(reply, context);
}

test("a message written back closes every open card in its own commit, and the model reads it in the same turn", async () => {
	await garden([calls(["roses"], ["peas"], ["leeks"]), DONE], {}, async (it) => {
		const asked = await ask(it, 3);
		assert.equal(await it.cards.decide(it.conversation, "water-1", "water", "once", undefined, ANN), "sent");
		const reply = await writeBack(it, "Use the rain barrel");
		assert.equal(await it.cards.decide(it.conversation, "water-0", "water", "once", undefined, ANN), "closed");
		await it.cards.wake(it.conversation.id);
		await idle(it);
		assert.deepEqual(it.did, [`${ANN}: peas`], "the one answered before runs, and no other");
		const texts = await textsOf(it);
		assert.equal(texts.filter((text) => text.startsWith("The person wrote back")).length, 2);
		assert.equal(it.read.length, 2);
		const last = it.read[1]?.findLast((message) => message.role === "user");
		assert.equal(last?.role === "user" && contentText(last.content), "Use the rain barrel");
		const answers = await Promise.all([asked, reply].map((sent) => sent?.wait(context)));
		assert.ok(answers.every((settled) => settled?.status === "done"));
		assert.equal(await it.cards.decide(it.conversation, "water-0", "water", "once", undefined, ANN), "closed");
	});
});

test("an app stopped just after a message closed a card ends its call when it starts again", async () => {
	await garden([calls(["roses"]), DONE], {}, async (it) => {
		await ask(it);
		await writeBack(it, "Never mind");
		await it.restart();
		await idle(it);
		assert.deepEqual([it.did, it.read.length], [[], 2]);
		assert.match((await textsOf(it))[0] ?? "", /^The person wrote back/);
	});
});

/** The messages the model read last of request `index`, up to the person's, as their text. */
const readAt = (it: Garden, index: number) => {
	const last = it.read[index]?.findLast((message) => message.role === "user");
	return last?.role === "user" ? contentText(last.content) : undefined;
};

test("a message read apart ends the turn at rest with no other request, a call that is done beside, and comes next", async () => {
	for (const restarts of [false, true]) {
		await garden([calls(["roses"], ["peas"]), DONE], {}, async (it) => {
			const asked = await ask(it, 2);
			assert.equal(await it.cards.decide(it.conversation, "water-1", "water", "once", undefined, ANN), "sent");
			await until(async () => (await results(it)).length === 1, "the call allowed");
			await writeBack(it, "Never mind", "ends");
			await (restarts ? it.restart() : it.cards.wake(it.conversation.id));
			await idle(it);
			assert.deepEqual(it.did, [`${ANN}: peas`]);
			assert.equal(it.read.length, 2, "the turn's one request, then the message's own");
			assert.equal(readAt(it, 1), "Never mind");
			const texts = Object.fromEntries((await results(it)).map(({ call, text }) => [call, text]));
			assert.match(texts["water-0"] ?? "", /^Someone wrote instead of answering.*comes after this turn\.$/);
			if (!restarts) {
				const settled = await asked.wait(context);
				const [calling] = (await entriesOf(it)).filter(({ kind }) => kind === "pi.assistant");
				assert.equal(settled.type === "input" && settled.status === "done" && settled.answer, calling?.id);
			}
		});
	}
});

test("a message read apart waits for the end of a turn that goes on with another call", async () => {
	const release = Promise.withResolvers<void>();
	await garden([calls(["roses"], ["peas"]), DONE, DONE], { hold: release.promise }, async (it) => {
		await ask(it, 2);
		await it.cards.decide(it.conversation, "water-1", "water", "once", undefined, ANN);
		await until(() => it.did.length === 1, "the call allowed");
		await writeBack(it, "Never mind", "goesOn");
		await it.cards.wake(it.conversation.id);
		release.resolve();
		await idle(it);
		assert.deepEqual(
			[0, 1, 2].map((index) => readAt(it, index)),
			["Water the garden", "Water the garden", "Never mind"],
		);
		assert.ok((await textsOf(it)).some((text) => text.startsWith("Someone wrote instead of answering")));
	});
});

test("a message that waits already when a call would ask is read first: the person is not asked", async () => {
	const release = Promise.withResolvers<void>();
	await garden([calls(["roses"]), calls(["peas"]), DONE, DONE], { hold: release.promise }, async (it) => {
		await ask(it);
		await it.cards.decide(it.conversation, "water-0", "water", "once", undefined, ANN);
		await until(() => it.did.length === 1, "the first call's work");
		await it.conversation.submit({ type: "input", content: "Stop at the roses" }, context);
		release.resolve();
		await idle(it);
		assert.match((await textsOf(it))[1] ?? "", /^The person wrote again meanwhile/);
		assert.deepEqual([it.did, it.opened.length], [[`${ANN}: roses`], 1]);
	});
});

test("while a limit keeps the answer from the model the card stays open, and takes it once the limit is raised", async () => {
	await garden([calls(["roses"]), DONE], { limited: true }, async (it) => {
		await ask(it);
		const yes = () => it.cards.decide(it.conversation, "water-0", "water", "once", undefined, ANN);
		assert.equal(await yes(), "sent");
		assert.equal((await it.cards.open(it.conversation.id)).size, 1);
		assert.deepEqual([it.did, await answersIn(it)], [[], []]);
		it.setting.limited = false;
		await yes();
		await idle(it);
		assert.deepEqual(it.did, [`${ANN}: roses`]);
	});
});

test("a card open at a restart is still there, once, and takes its answer", async () => {
	await garden([calls(["roses"]), DONE], {}, async (it) => {
		await ask(it);
		await it.restart();
		await it.restart();
		await until(async () => (await it.cards.open(it.conversation.id)).size === 1, "the card");
		assert.equal(it.opened.length, 1, "nobody is told again");
		assert.equal(await it.cards.decide(it.conversation, "water-0", "water", "once", undefined, ANN), "sent");
		await idle(it);
		assert.deepEqual(it.did, [`${ANN}: roses`]);
	});
});

test("without the gate a call does nothing, one that waited at a restart included", async () => {
	await garden([calls(["roses"]), DONE, calls(["peas"]), DONE], {}, async (it) => {
		await ask(it);
		await it.restart({ gate: false });
		await idle(it);
		assert.deepEqual([it.did, await textsOf(it)], [[], ["Nobody allowed this."]]);
		await (await it.conversation.submit({ type: "input", content: "Again" }, context)).wait(context);
		assert.deepEqual([it.did, (await textsOf(it))[1]], [[], "Nobody allowed this."]);
	});
});

test("an app stopped in the middle of the call never runs it again: the model reads that it may have run", async () => {
	const held = Promise.withResolvers<void>();
	await garden([calls(["roses"]), DONE], { hold: held.promise }, async (it) => {
		await ask(it);
		await it.cards.decide(it.conversation, "water-0", "water", "once", undefined, ANN);
		await until(() => it.did.length === 1, "the call's work");
		await it.crash({});
		await idle(it);
		assert.deepEqual(it.did, [`${ANN}: roses`]);
		assert.match((await textsOf(it))[0] ?? "", /interrupted and may have partially run/);
		held.resolve();
	});
});

test("a stop closes the card, and a yes after it does nothing", async () => {
	await garden([calls(["roses"])], {}, async (it) => {
		await ask(it);
		await it.conversation.abort(context);
		assert.equal(await it.cards.decide(it.conversation, "water-0", "water", "once", undefined, ANN), "closed");
		assert.deepEqual(it.did, []);
		const result = (await entriesOf(it)).flatMap(({ model }) => model ?? []).find(({ role }) => role === "toolResult");
		assert.deepEqual(result?.role === "toolResult" && result.details, { beds: ["roses"], asked: {} });
	});
});

for (const [what, setting] of Object.entries({
	"its mode on Always": { mode: "always" },
	"a judge that allows it": { mode: "auto", verdict: { decision: "allow" } },
	"the tool allowed for the rest of the conversation": { mode: "ask" },
} satisfies Record<string, Setting>)) {
	test(`a tool with a floor asks at each call, whatever says otherwise: ${what}`, async () => {
		await garden([calls(["roses"]), calls(["peas"]), DONE], setting, async (it) => {
			const allowance = { by: BOB, at: 1 };
			if (setting.mode === "ask") {
				await it.harness.commit((tx) => allowTool(tx, it.conversation.id, "water", allowance), context);
			}
			await ask(it);
			await it.cards.decide(it.conversation, "water-0", "water", "always", undefined, ANN);
			await until(() => it.opened.length === 2, "the next card");
			assert.deepEqual(
				await allowances(it),
				setting.mode === "ask" ? { water: allowance } : {},
				"an answer for the rest of the conversation is for that call",
			);
			assert.equal((await answersIn(it))[0]?.answer, "once");
			assert.deepEqual(it.did, [`${ANN}: roses`]);
		});
	});
}

test("a tool with no rule asks as its mode says: once, or for the rest of the conversation", async () => {
	const answers = [calls("jazz"), calls("rock"), calls("folk"), DONE];
	await garden(answers, { mode: "ask" }, async (it) => {
		await ask(it);
		await it.cards.decide(it.conversation, "radio-0", "radio", "once", undefined, ANN);
		await until(() => it.opened.length === 2, "the next one asks too");
		await it.cards.decide(it.conversation, "radio-0", "radio", "always", undefined, ANN);
		await idle(it);
		assert.deepEqual([it.did, it.opened.length], [["played jazz", "played rock", "played folk"], 2]);
		assert.deepEqual(await allowances(it), { radio: { by: ANN, at: 7 } }, "kept with who allowed it, and when");
	});
});

test("on auto a judge lets a call go, blocks it with its reason, or has it ask for that call only", async () => {
	const setting: Setting = { mode: "auto", verdict: { decision: "block", reason: "too loud" } };
	await garden([calls("jazz"), DONE, calls("rock"), DONE, calls("folk"), DONE], setting, async (it) => {
		const send = async () => (await it.conversation.submit({ type: "input", content: "Play" }, context)).wait(context);
		await send();
		assert.deepEqual(await textsOf(it), ["Auto mode blocked this call: too loud. Do not make it again as it is."]);
		it.setting.verdict = { decision: "allow" };
		await send();
		assert.deepEqual(it.did, ["played rock"]);
		it.setting.verdict = { decision: "ask", reason: "is Ann asleep?" };
		await ask(it);
		const [card] = (await it.cards.open(it.conversation.id)).values();
		assert.deepEqual(card?.details, { approval: true, auto: { reason: "is Ann asleep?" } });
		await it.cards.decide(it.conversation, "radio-0", "radio", "always", undefined, ANN);
		await idle(it);
		assert.deepEqual([it.did.length, await allowances(it)], [2, {}]);
	});
});

test("a call that asked waits for its answer whatever its tool's mode becomes, and one turned off stays off", async () => {
	await garden([calls("jazz"), calls("rock"), DONE], { mode: "ask" }, async (it) => {
		await ask(it);
		it.setting.mode = "always";
		it.reinstall();
		await sleep(50);
		assert.deepEqual([it.did, it.opened.length], [[], 1]);
		it.setting.mode = "ask";
		it.reinstall();
		await sleep(50);
		await it.cards.decide(it.conversation, "radio-0", "radio", "once", undefined, ANN);
		await until(() => it.opened.length === 2, "the next card");
		assert.deepEqual(it.did, ["played jazz"], "the answer reaches a call woken before it");
		it.setting.own = "never";
		await it.cards.decide(it.conversation, "radio-0", "radio", "once", undefined, ANN);
		await idle(it);
		assert.match((await textsOf(it))[1] ?? "", /^The person turned this tool off/);
		assert.deepEqual(it.did, ["played jazz"]);
	});
});

test("a tool turned off for everyone while its card is open stays off, whatever is answered", async () => {
	await garden([calls("jazz"), DONE], { mode: "ask" }, async (it) => {
		await ask(it);
		it.setting.mode = "never";
		it.reinstall();
		await it.cards.decide(it.conversation, "radio-0", "radio", "once", undefined, ANN);
		await idle(it);
		assert.deepEqual(it.did, []);
		assert.equal((await results(it))[0]?.error, true);
	});
});

test("a yes lets a call go as whom its card was about alone", async () => {
	const cases: [string, string | undefined, string | undefined, string[]][] = [
		["the same", ANN, ANN, [`as ${ANN}`, "played jazz"]],
		["someone else", ANN, BOB, []],
		["someone, where the card said nobody", undefined, BOB, []],
		["nobody, where the card said someone", ANN, undefined, []],
	];
	for (const [what, asked, now, did] of cases) {
		const as = (actsAs: string | undefined) => (actsAs === undefined ? {} : { actsAs });
		await garden([calls("jazz"), DONE], { mode: "ask", ...as(asked) }, async (it) => {
			await ask(it);
			it.setting = { mode: "ask", ...as(now) };
			it.reinstall();
			await it.cards.decide(it.conversation, "radio-0", "radio", "once", undefined, ANN);
			await idle(it);
			assert.deepEqual(it.did, did, what);
		});
	}
});

test("a fork made where a call waits reads that it did not complete, and holds no card", async () => {
	await garden([calls(["roses"]), DONE], {}, async (it) => {
		await ask(it);
		const at = (await entriesOf(it)).at(-1)?.id;
		assert.ok(at !== undefined);
		const { id } = await it.harness.commit(
			(tx) => tx.forkConversation(it.conversation.id, at, { ownership: { kind: "ownerless" } }),
			context,
		);
		assert.equal((await it.cards.open(id)).size, 0);
		const fork = await it.harness.conversation(id, context);
		assert.equal(await it.cards.decide(fork as Conversation, "water-0", "water", "once", undefined, ANN), "closed");
		await (await fork?.submit({ type: "input", content: "And now?" }, context))?.wait(context);
		const result = it.read[1]?.find((message) => message.role === "toolResult");
		assert.match(result?.role === "toolResult" ? contentText(result.content) : "", /before this call completed/);
		assert.equal((await it.cards.open(it.conversation.id)).size, 1, "the source waits still");
	});
});
