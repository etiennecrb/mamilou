// The cards of a turn in the app: whose turn the sidebar says it is, who is told and when, two people in one shared
// conversation, a message written back, a stop and a branch. The gate itself is tested alone, and the modes with it
// (`alone-approvals.test.ts`, `modes.test.ts`).
import "./instance.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type AssistantMessage, contentText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { Conversation, InboxState, LiveState } from "@earendil-works/pi-durable";
import { type Agent, context, openAgent } from "../src/agent/agent.ts";
import { isBusy, withAsked } from "../src/agent/open-cards.ts";
import { ANSWERED, type AnsweredData } from "../src/extensions/approvals/cards.ts";
import { RECAP_PROMPT } from "../src/extensions/conversations/recap.ts";
import { NOTICE } from "../src/extensions/conversations/steps.ts";
import { TITLE_PROMPT } from "../src/extensions/conversations/title.ts";
import { byOf, viewState } from "../src/extensions/conversations/transcript.ts";
import { Entries } from "../src/ui/chat.tsx";
import { Live } from "../src/ui/live.tsx";
import { decrypt, ENDPOINT, KEYS } from "./push-service.ts";
import { scriptedModels } from "./scripted-model.ts";
import { until } from "./until.ts";

const OWNER = "me@localhost";
const ZOE = "zoe@family";
const EDIT = "note_edit";
const ROOM = { question: "Which room first?", options: [{ label: "Kitchen" }, { label: "Bathroom" }] };

/** What the push service was sent, by the device. */
const pushed: { device: string; urgency: string | null; body: string }[] = [];
const realFetch = globalThis.fetch;
/** What a search for pictures waits for, in a round that goes on beside its card. */
let searching = Promise.resolve();
/** What each notification waits for before it is sent. */
let pushing = Promise.resolve();
globalThis.fetch = async (input, init) => {
	const device = String(input);
	if (device.startsWith("https://commons.wikimedia.org/")) {
		// Closing the app, as after a test that failed, waits for a call it aborted.
		const aborted = new Promise<void>((_, reject) => {
			init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
		});
		await Promise.race([searching, aborted]);
		return Response.json({});
	}
	if (!device.startsWith(ENDPOINT)) {
		return realFetch(input, init);
	}
	await pushing;
	const { notification } = decrypt(Buffer.from(init?.body as Uint8Array));
	pushed.push({
		device: device.slice(ENDPOINT.length),
		urgency: new Headers(init?.headers).get("urgency"),
		body: String(notification.body),
	});
	return new Response(null, { status: 201 });
};
after(() => {
	globalThis.fetch = realFetch;
});

/** A round that writes `line` to a note named `note`, as the call `id`. */
const writes = (id: string, note: string, line: string) =>
	fauxAssistantMessage(fauxToolCall(EDIT, { note, append: `- [ ] ${line}` }, { id }), { stopReason: "toolUse" });

type Me = ReturnType<Agent["as"]>;

/** The requests of the conversations' turns to the model since `asking` opened its app. */
let requests = 0;
/** The recaps asked for since then: the text of each request. */
const recaps: string[] = [];

/** The app with the notes' changes on Ask, whose model answers a message with the round `rounds` has for it. */
async function asking(
	rounds: Parameters<typeof scriptedModels>[0],
	use: (agent: Agent, me: Me) => Promise<void>,
): Promise<void> {
	pushed.length = 0;
	requests = 0;
	recaps.length = 0;
	const heard = (instructions: string, text: string) => {
		if (instructions === RECAP_PROMPT) {
			recaps.push(text);
		}
		requests += [TITLE_PROMPT, RECAP_PROMPT].includes(instructions) ? 0 : 1;
	};
	const agent = await openAgent(undefined, scriptedModels(rounds, heard));
	try {
		const me = agent.as(OWNER);
		await me.catalog?.setMode(EDIT, "ask");
		await use(agent, me);
	} finally {
		await agent.close();
	}
}

/** What the sidebar of `me` says of conversation `id`. */
async function listed(me: Me, id: number) {
	const chat = (await me.list("en")).find((one) => one.id === id);
	return { running: chat?.running === true, waiting: chat?.waiting === true };
}

/** Sends `text` in a new conversation of `me`'s, whose call then waits on a card. */
async function started(me: Me, text: string): Promise<Conversation> {
	const id = await me.start({ text, files: [] }, `approvals-${text}`, "en");
	await until(async () => (await listed(me, id)).waiting, "the card");
	const conversation = await me.get(id);
	assert.ok(conversation);
	return conversation;
}

const entriesOf = async (conversation: Conversation) =>
	(await conversation.entries({ order: "ascending" }, 100, undefined, context)).items;

/** The results of `conversation`'s calls, as the model reads them, by the call. */
async function results(conversation: Conversation): Promise<Record<string, string>> {
	const messages = (await entriesOf(conversation)).flatMap((entry) => entry.model ?? []);
	return Object.fromEntries(
		messages.flatMap((message) =>
			message.role === "toolResult" ? [[message.toolCallId, contentText(message.content)]] : [],
		),
	);
}

/** The transcript as `me` sees it. */
async function page(me: Me, conversation: Conversation): Promise<{ html: string; busy: boolean }> {
	const state = await viewState(conversation, context);
	try {
		const view = withAsked(state.value, await me.asked(conversation.id));
		return { html: String(await Entries({ view, language: "en" }).toString()), busy: isBusy(view) };
	} finally {
		state.dispose();
	}
}

test("a turn on its card is the person's: nothing runs, whoever wrote is told, and an answer goes on with it", async () => {
	await asking({ "add milk": writes("milk", "Shopping", "milk") }, async (_agent, me) => {
		await me.push.add({ endpoint: `${ENDPOINT}owner`, ...KEYS }, "en", "https://mamilou.example");
		const conversation = await started(me, "add milk");
		assert.deepEqual(await listed(me, conversation.id), { running: false, waiting: true });
		const open = await page(me, conversation);
		assert.equal(open.busy, false, "no Stop button and no spinner");
		assert.match(open.html, /hx-post="\/c\/\d+\/approvals"/);
		await until(() => pushed.length === 1, "the notification of the card");
		assert.deepEqual(pushed[0], { device: "owner", urgency: "high", body: "Waiting for your answer" });

		assert.equal(await me.approve(conversation, "milk", EDIT, "once"), "sent");
		await conversation.waitForIdle(context);
		assert.deepEqual(await listed(me, conversation.id), { running: false, waiting: false });
		await until(() => pushed.length === 2, "the notification of the answer");
		assert.equal(pushed[1]?.urgency, "normal");
		await sleep(100);
		assert.equal(pushed.length, 2, "one for the card, one for the answer");
		const { html } = await page(me, conversation);
		assert.ok(html.indexOf("Allowed once") < html.indexOf('id="steps-tool-milk"'), "the step is under the answer");
	});
});

test("in a shared conversation another person answers, as themselves: both hear how the turn ended", async () => {
	await asking(
		{ "add milk": writes("milk", "Shopping", "milk"), "Me: add soap": writes("soap", "Shopping", "soap") },
		async (agent, me) => {
			const zoe = agent.as(ZOE);
			await me.push.add({ endpoint: `${ENDPOINT}owner`, ...KEYS }, "en", "https://mamilou.example");
			await zoe.push.add({ endpoint: `${ENDPOINT}zoe`, ...KEYS }, "en", "https://mamilou.example");
			const conversation = await started(me, "add milk");
			assert.equal(await zoe.get(conversation.id), undefined, "a card of another's conversation is not theirs to see");
			await me.share(conversation.id, true);
			assert.deepEqual(await listed(zoe, conversation.id), { running: false, waiting: true });

			// Both tap at once: one answer counts, whichever, and the call runs once.
			const theirs = await zoe.get(conversation.id);
			assert.ok(theirs);
			assert.deepEqual(
				await Promise.all([
					zoe.approve(theirs, "milk", EDIT, "once"),
					me.approve(conversation, "milk", EDIT, "refuse"),
				]),
				["sent", "sent"],
			);
			await conversation.waitForIdle(context);
			const said = (await entriesOf(conversation)).filter((entry) => entry.kind === ANSWERED);
			assert.equal(said.length, 1);
			const { answer, by } = (said[0]?.data ?? {}) as Partial<AnsweredData>;
			assert.ok((answer === "once" && by === ZOE) || (answer === "refuse" && by === OWNER));

			const ended = () => pushed.filter(({ urgency }) => urgency === "normal").length;
			await until(() => ended() === (by === ZOE ? 2 : 1), "who hears how the first turn ended");
			const before = pushed.length;
			await me.send(conversation, { text: "add soap", files: [] }, "approvals-soap", "en");
			await until(async () => (await listed(zoe, conversation.id)).waiting, "the next card");
			assert.equal(await zoe.approve(theirs, "soap", EDIT, "once"), "sent");
			await conversation.waitForIdle(context);
			await until(
				() => pushed.slice(before).filter(({ urgency }) => urgency === "normal").length >= 2,
				"both are told",
			);
			const told = pushed.slice(before).map(({ device, urgency }) => `${device} ${urgency}`);
			assert.deepEqual(told.sort(), ["owner high", "owner normal", "zoe normal"]);
		},
	);
});

test("writing back closes the card: nothing runs, and the model reads the message in the same turn", async () => {
	await asking({ "add milk": writes("milk", "Shopping", "milk") }, async (_agent, me) => {
		const conversation = await started(me, "add milk");
		await me.send(conversation, { text: "hello there", files: [] }, "approvals-back", "en");
		await conversation.waitForIdle(context);
		assert.match((await results(conversation)).milk ?? "", /^The person wrote back/);
		assert.equal(await me.approve(conversation, "milk", EDIT, "once"), "closed");
		assert.deepEqual(await listed(me, conversation.id), { running: false, waiting: false });
		const { html } = await page(me, conversation);
		assert.match(html, /id="approval-milk" data-state="closed"/);
		assert.match(html, /You said: <em>hello there/, "the dev model answered it");
	});
});

/** The conversation of a card of `me`'s, shared, as ZOE reads it, both with a device. */
async function sharedCard(agent: Agent, me: Me, text: string) {
	const zoe = agent.as(ZOE);
	await me.push.add({ endpoint: `${ENDPOINT}owner`, ...KEYS }, "en", "https://mamilou.example");
	await zoe.push.add({ endpoint: `${ENDPOINT}zoe`, ...KEYS }, "en", "https://mamilou.example");
	const conversation = await started(me, text);
	await me.share(conversation.id, true);
	const theirs = await zoe.get(conversation.id);
	assert.ok(theirs);
	return { zoe, conversation, theirs };
}

/** Who wrote the message that the turn under way in `conversation` answers. */
async function turnOf(conversation: Conversation): Promise<string | undefined> {
	const state = await viewState(conversation, context);
	try {
		const first = (state.value.docs["pi.live"] as LiveState | undefined)?.run?.first;
		return byOf((await entriesOf(conversation)).find(({ id }) => id === first));
	} finally {
		state.dispose();
	}
}

test("another person's message ends a turn at rest, with no other request, and has a turn of its own", async () => {
	const milk = fauxAssistantMessage(
		[
			fauxToolCall("current_time", {}, { id: "now" }),
			fauxToolCall(EDIT, { note: "Shopping", append: "- [ ] milk" }, { id: "milk" }),
		],
		{ stopReason: "toolUse" },
	);
	await asking({ "add milk": milk, "Zoe: add soap": writes("soap", "Shopping", "soap") }, async (agent, me) => {
		const { zoe, conversation, theirs } = await sharedCard(agent, me, "add milk");
		assert.equal(await turnOf(conversation), OWNER);
		await until(() => pushed.length === 1, "the notification of the card");
		assert.equal(requests, 1);

		await zoe.send(theirs, { text: "add soap", files: [] }, "approvals-apart", "en");
		await until(async () => (await results(conversation)).milk !== undefined, "the end of the call");
		await until(async () => (await listed(me, conversation.id)).waiting, "the card of the other turn");
		assert.match((await results(conversation)).milk ?? "", /^Someone wrote instead of answering/);
		assert.equal(requests, 2, "the message's own, and none for the turn it ended");
		assert.equal(await turnOf(conversation), ZOE, "it acts as its writer, and is theirs to pay");
		const { html, busy } = await page(me, conversation);
		assert.match(html, /id="approval-milk" data-state="closed"/);
		assert.ok(html.indexOf('id="approval-milk"') < html.indexOf("add soap"), "the message is in its place");
		assert.ok(html.indexOf("add soap") < html.indexOf('id="approval-soap"'));
		assert.doesNotMatch(html, /queued/i);
		assert.equal(busy, false);
		assert.equal(await me.approve(conversation, "milk", EDIT, "once"), "closed");

		await until(() => pushed.length === 2, "the notification of the other card");
		assert.equal(await zoe.approve(theirs, "soap", EDIT, "once"), "sent");
		await conversation.waitForIdle(context);
		await until(() => pushed.length === 3, "the end of the other turn");
		await sleep(200);
		assert.deepEqual(
			pushed.map(({ device }) => device),
			["owner", "zoe", "zoe"],
			"each is told of their own turn",
		);
	});
});

test("a queued message a limit kept is judged when another's ends the turn, and one moved up at rest has its own", async () => {
	const MAX = "max@family";
	const both = (id: string) =>
		fauxAssistantMessage(
			[
				fauxToolCall("find_images", { query: "milk" }, { id: `find-${id}` }),
				fauxToolCall(EDIT, { note: "Shopping", append: `- [ ] ${id}` }, { id }),
			],
			{ stopReason: "toolUse" },
		);
	for (const movedUp of [false, true]) {
		const held = Promise.withResolvers<void>();
		searching = held.promise;
		const second = writes("soap", "Shopping", "soap");
		const rounds = { "add milk": both("milk"), "Zoe: add soap": second, "Max: add soap": second };
		await asking(rounds, async (agent, me) => {
			await agent.as(ZOE).setName("Zoe");
			await agent.as(MAX).setName("Max");
			const id = await me.start({ text: "add milk", files: [] }, `approvals-judged-${movedUp}`, "en");
			const conversation = await me.get(id);
			assert.ok(conversation);
			await until(async () => (await me.asked(id))["approvals.waiting"]?.calls?.milk !== undefined, "the card");
			await me.share(id, true);
			const [theirs, other] = await Promise.all([ZOE, MAX].map((person) => agent.as(person).get(id)));
			assert.ok(theirs && other);
			await me.usage?.setLimits({ personCaps: { [ZOE]: 0 } });
			await agent.as(ZOE).send(theirs, { text: "add soap", files: [] }, `approvals-capped-${movedUp}`, "en");
			assert.equal((await results(conversation)).milk, undefined, "it closes nothing");
			held.resolve();
			await until(async () => (await listed(me, id)).waiting, "the turn at rest");
			if (movedUp) {
				await me.usage?.setLimits({ personCaps: { [ZOE]: null } });
				const state = await viewState(conversation, context);
				const [queued] = (state.value.docs["pi.inbox"] as InboxState | undefined)?.items ?? [];
				state.dispose();
				assert.ok(queued);
				assert.equal(await me.steer(conversation, queued.id, "en"), "steered");
			} else {
				await agent.as(MAX).send(other, { text: "add soap", files: [] }, "approvals-max", "en");
			}
			await until(async () => (await me.asked(id))["approvals.waiting"]?.calls?.soap !== undefined, "the next card");
			assert.equal(await turnOf(conversation), movedUp ? ZOE : MAX);
			assert.equal(requests, 2);
			await me.usage?.setLimits({ personCaps: { [ZOE]: null } });
			await conversation.abort(context);
		});
	}
});

const search = fauxToolCall("find_images", { query: "milk" }, { id: "search" });

/** A shared conversation of `me`'s whose turn searches until `searching` settles, as ZOE reads it too. */
async function atWork(agent: Agent, me: Me, text: string) {
	await agent.as(ZOE).setName("Zoe");
	const id = await me.start({ text, files: [] }, `approvals-${text}`, "en");
	const conversation = await me.get(id);
	assert.ok(conversation);
	await until(async () => (await listed(me, id)).running, "the turn");
	await me.share(id, true);
	const theirs = await agent.as(ZOE).get(id);
	assert.ok(theirs);
	return { zoe: agent.as(ZOE), conversation, theirs };
}

test("a turn asks on while another person's message waits for it to end, and not while one of its own does", async () => {
	const milk = fauxToolCall(EDIT, { note: "Shopping", append: "- [ ] milk" }, { id: "milk" });
	const next = fauxAssistantMessage(
		[
			fauxToolCall(EDIT, { note: "Shopping", append: "- [ ] bread" }, { id: "bread" }),
			fauxToolCall("ask_user", { questions: [ROOM] }, { id: "room" }),
		],
		{ stopReason: "toolUse" },
	);
	for (const [who, closes] of [
		[ZOE, true],
		[ZOE, false],
		[OWNER, false],
	] as const) {
		const held = Promise.withResolvers<void>();
		searching = held.promise;
		const first = fauxAssistantMessage(closes ? [search, milk] : [search], { stopReason: "toolUse" });
		const rounds = { "add milk": [first, next], "Zoe: add soap": writes("soap", "Shopping", "soap") };
		await asking(rounds, async (agent, me) => {
			const { zoe, conversation, theirs } = await atWork(agent, me, "add milk");
			const asked = async () => Object.keys((await me.asked(conversation.id))["approvals.waiting"]?.calls ?? {});
			if (closes) {
				await until(async () => (await asked()).includes("milk"), "the first card");
			}
			await (who === ZOE ? zoe : me).send(
				who === ZOE ? theirs : conversation,
				{ text: "add soap", files: [] },
				"s",
				"en",
			);
			held.resolve();
			if (who === OWNER) {
				await until(async () => Object.keys(await results(conversation)).length === 3, "the round");
				const { bread = "", room = "" } = await results(conversation);
				assert.match(bread, /^The person wrote again meanwhile/);
				assert.match(room, /^The person wrote again meanwhile/);
				assert.deepEqual(await asked(), []);
				await conversation.abort(context);
				return;
			}
			await until(async () => (await listed(me, conversation.id)).waiting, "the cards of the next round");
			assert.equal(await turnOf(conversation), OWNER);
			assert.ok((await asked()).includes("bread"), "the call asks");
			assert.equal(await me.approve(conversation, "bread", EDIT, "once"), "sent");
			assert.equal(await me.answer(conversation, "room", { picked: [[1]], texts: [""] }), "sent", "and the question");
			await until(async () => (await asked()).includes("soap"), "the other's own turn, next");
			assert.equal(await turnOf(conversation), ZOE);
			const { bread = "" } = await results(conversation);
			assert.doesNotMatch(bread, /did not run/);
			await conversation.abort(context);
		});
	}
});

/** What waits in `conversation`, as `reader` sees it: the live part of the page, and the queue. */
async function waitingFor(reader: Me, conversation: Conversation) {
	const state = await viewState(conversation, context);
	try {
		const { id } = conversation;
		const view = withAsked(state.value, await reader.asked(id));
		const authors = { viewer: reader.person, owner: await reader.owner(id), people: await reader.people() };
		return {
			html: String(await Live({ view, language: "en", authors }).toString()),
			items: (state.value.docs["pi.inbox"] as InboxState | undefined)?.items ?? [],
		};
	} finally {
		state.dispose();
	}
}

test("Send now never puts another person's message in a turn at work: it has its own, next, and no button", async () => {
	const held = Promise.withResolvers<void>();
	searching = held.promise;
	const first = fauxAssistantMessage([search], { stopReason: "toolUse" });
	const own = { "Zoe: add soap": writes("soap", "Shopping", "soap") };
	await asking({ "add milk": first, ...own }, async (agent, me) => {
		const { zoe, conversation, theirs } = await atWork(agent, me, "add milk");
		await me.send(conversation, { text: "and bread", files: [] }, "approvals-later", "en");
		const [mine] = (await waitingFor(me, conversation)).items;
		await zoe.send(theirs, { text: "add soap", files: [] }, "approvals-mine", "en");
		const { html, items } = await waitingFor(zoe, theirs);
		const soap = items[1];
		assert.ok(mine && soap);
		assert.match(html, new RegExp(`/queue/${mine.id}/steer`), "the turn's own can be read in it");
		assert.doesNotMatch(html, new RegExp(`/queue/${soap.id}/steer`));

		// A page drawn before still has its button, as its writer's or the other's.
		assert.equal(await me.steer(conversation, soap.id, "en"), "steered");
		assert.equal(await zoe.steer(theirs, soap.id, "en"), "steered", "a second tap changes nothing");
		const moved = (await waitingFor(zoe, theirs)).items;
		assert.deepEqual(
			moved.map((item) => [item.mode, item.mode === "write" ? undefined : byOf(item.entry)]),
			[
				["followUp", ZOE],
				["followUp", OWNER],
			],
		);
		held.resolve();
		await until(async () => (await me.asked(conversation.id))["approvals.waiting"]?.calls?.soap !== undefined, "it");
		assert.equal(await turnOf(conversation), ZOE);
		const kinds = (await entriesOf(conversation)).map(({ kind }) => kind);
		assert.equal(kinds[kinds.lastIndexOf("conversations.message") - 1], "pi.assistant", "after the answer");
		// At rest, the one left behind can end the turn, whoever's it is.
		assert.match((await waitingFor(me, conversation)).html, /\/queue\/\d+\/steer/);
		await conversation.abort(context);
	});
});

/** An answer the provider fails to give, and that is not asked for again. */
const fails = fauxAssistantMessage("", { stopReason: "error", errorMessage: "Told to fail." });

test("another person's message has its turn once the one it waited for fails, which each hears of, and not once stopped", async () => {
	const milk = fauxToolCall(EDIT, { note: "Shopping", append: "- [ ] milk" }, { id: "milk" });
	for (const closes of [true, false]) {
		const held = Promise.withResolvers<void>();
		searching = held.promise;
		const first = fauxAssistantMessage(closes ? [search, milk] : [search], { stopReason: "toolUse" });
		const rounds = { "add milk": [first, fails], "Zoe: add soap": writes("soap", "Shopping", "soap") };
		await asking(rounds, async (agent, me) => {
			const { zoe, conversation, theirs } = await atWork(agent, me, "add milk");
			await me.push.add({ endpoint: `${ENDPOINT}owner`, ...KEYS }, "en", "https://mamilou.example");
			await zoe.push.add({ endpoint: `${ENDPOINT}zoe`, ...KEYS }, "fr", "https://mamilou.example");
			if (closes) {
				await until(
					async () => (await me.asked(conversation.id))["approvals.waiting"]?.calls?.milk !== undefined,
					"it",
				);
			} else {
				await me.send(conversation, { text: "and bread", files: [] }, "approvals-own", "en");
			}
			await zoe.send(theirs, { text: "add soap", files: [] }, "approvals-left", "fr");
			held.resolve();
			await until(async () => (await listed(me, conversation.id)).waiting, "the card of the other turn");
			assert.equal(await turnOf(conversation), ZOE);
			await until(() => pushed.length === 2, "the notifications");
			await sleep(200);
			assert.deepEqual(
				pushed.map(({ device, body }) => [device, body]),
				[
					["owner", "Something went wrong, try again later."],
					["zoe", "Attend ta réponse"],
				],
			);
			const { items } = await waitingFor(me, conversation);
			assert.deepEqual(
				items.map((item) => (item.mode === "write" ? undefined : byOf(item.entry))),
				closes ? [] : [OWNER],
				"their own starts nothing by itself",
			);
			const entries = await entriesOf(conversation);
			assert.ok(!entries.some(({ kind }) => kind === NOTICE), "the failed answer says it, and nothing else does");
			assert.equal(requests, 3);
			assert.equal(await me.approve(conversation, "soap", EDIT, "refuse"), "sent");
			await conversation.waitForIdle(context);
			assert.deepEqual((await waitingFor(me, conversation)).items, [], "and goes after the next turn");
			const read = (await entriesOf(conversation)).filter(({ model }) => model?.some(({ role }) => role === "user"));
			assert.deepEqual(read.map(byOf), closes ? [OWNER, ZOE] : [OWNER, ZOE, OWNER]);
		});
	}

	const held = Promise.withResolvers<void>();
	searching = held.promise;
	await asking({ "add milk": fauxAssistantMessage([search], { stopReason: "toolUse" }) }, async (agent, me) => {
		const { zoe, conversation, theirs } = await atWork(agent, me, "add milk");
		await zoe.send(theirs, { text: "add soap", files: [] }, "approvals-stopped", "en");
		await conversation.abort(context);
		await conversation.waitForIdle(context);
		await until(async () => (await entriesOf(conversation)).some(({ kind }) => kind === NOTICE), "why it is gone");
		assert.deepEqual((await waitingFor(me, conversation)).items, []);
		assert.equal(requests, 1, "a stop withdraws it");
	});
});

test("a message that has its turn after a failed one is recapped in the language it was sent in, not its writer's device's", async () => {
	const held = Promise.withResolvers<void>();
	searching = held.promise;
	const looks = fauxAssistantMessage([search], { stopReason: "toolUse" });
	const twice = fauxAssistantMessage([search, { ...search, id: "again" }], { stopReason: "toolUse" });
	await asking({ "add milk": [looks, fails], "Zoe: add soap": twice }, async (agent, me) => {
		const { zoe, theirs } = await atWork(agent, me, "add milk");
		await zoe.push.add({ endpoint: `${ENDPOINT}zoe`, ...KEYS }, "en", "https://mamilou.example");
		await zoe.send(theirs, { text: "add soap", files: [] }, "approvals-recap", "fr");
		held.resolve();
		await until(() => recaps.length > 0, "the recap");
		assert.match(recaps[0] ?? "", /^Language: French/);
	});
});

test("another person's message left by a turn that failed just before a restart has its turn after it", async () => {
	const held = Promise.withResolvers<void>();
	searching = held.promise;
	const told = Promise.withResolvers<void>();
	const looks = fauxAssistantMessage([search], { stopReason: "toolUse" });
	let id: Conversation["id"] | undefined;
	try {
		await asking({ "add milk": [looks, fails] }, async (agent, me) => {
			const { zoe, conversation, theirs } = await atWork(agent, me, "add milk");
			id = conversation.id;
			await me.push.add({ endpoint: `${ENDPOINT}owner`, ...KEYS }, "en", "https://mamilou.example");
			pushing = told.promise;
			await zoe.send(theirs, { text: "add soap", files: [] }, "approvals-restart", "en");
			held.resolve();
			await conversation.waitForIdle(context);
			await sleep(200);
			assert.equal((await waitingFor(me, conversation)).items.length, 1, "it goes once the failure was told");
		});
	} finally {
		pushing = Promise.resolve();
		told.resolve();
	}
	await asking({ "Zoe: add soap": writes("soap", "Shopping", "soap") }, async (_agent, me) => {
		assert.ok(id !== undefined);
		const conversation = await me.get(id);
		assert.ok(conversation);
		await until(async () => (await me.asked(conversation.id))["approvals.waiting"]?.calls?.soap !== undefined, "it");
		assert.equal(await turnOf(conversation), ZOE);
		assert.equal(requests, 1);
		await conversation.abort(context);
	});
});

test("a turn a restart carries on, and that fails then, tells its writer before another person's message has its turn", async () => {
	const never = new Promise<AssistantMessage>(() => {});
	let id: Conversation["id"] | undefined;
	await asking({ "add milk": never }, async (agent, me) => {
		const { zoe, conversation, theirs } = await atWork(agent, me, "add milk");
		id = conversation.id;
		await me.push.add({ endpoint: `${ENDPOINT}owner`, ...KEYS }, "en", "https://mamilou.example");
		await zoe.send(theirs, { text: "add soap", files: [] }, "approvals-carried", "en");
	});
	const rounds = { "add milk": fails, "Me: add milk": fails, "Zoe: add soap": writes("soap", "Shopping", "soap") };
	await asking(rounds, async (_agent, me) => {
		assert.ok(id !== undefined);
		const conversation = await me.get(id);
		assert.ok(conversation);
		await until(async () => (await me.asked(conversation.id))["approvals.waiting"]?.calls?.soap !== undefined, "it");
		assert.equal(await turnOf(conversation), ZOE);
		await sleep(200);
		assert.deepEqual(
			pushed.filter(({ device }) => device === "owner").map(({ body }) => body),
			["Something went wrong, try again later."],
		);
		assert.ok(!(await entriesOf(conversation)).some(({ kind }) => kind === NOTICE));
		await conversation.abort(context);
	});
});

test("a stop closes the card, and so does the deletion of its conversation", async () => {
	await asking(
		{ "add milk": writes("milk", "Shopping", "milk"), "add soap": writes("soap", "Shopping", "soap") },
		async (_agent, me) => {
			const conversation = await started(me, "add milk");
			await conversation.abort(context);
			assert.equal(await me.approve(conversation, "milk", EDIT, "once"), "closed");
			assert.match((await page(me, conversation)).html, /id="approval-milk" data-state="closed"/);

			const gone = await started(me, "add soap");
			await me.remove(gone);
			assert.equal(await me.get(gone.id), undefined, "nobody opens it to answer");
		},
	);
});

test("a branch made at an open card shows it closed and goes on, while the source waits still", async () => {
	await asking({ "add milk": writes("milk", "Shopping", "milk") }, async (_agent, me) => {
		const conversation = await started(me, "add milk");
		const answer = (await entriesOf(conversation)).findLast((entry) => entry.kind === "pi.assistant");
		assert.ok(answer);
		assert.equal((await me.forkMarks(conversation.id)).branch, true, "a turn that waits may be branched from");
		const branched = await me.get(await me.branch(conversation, answer.id));
		assert.ok(branched);
		assert.match((await page(me, branched)).html, /id="approval-milk" data-state="closed"/);
		assert.equal(await me.approve(branched, "milk", EDIT, "once"), "closed");
		await me.send(branched, { text: "hello there", files: [] }, "approvals-branch", "en");
		await branched.waitForIdle(context);
		assert.match((await results(branched)).milk ?? "", /branched off before the person answered/);
		assert.deepEqual(await listed(me, conversation.id), { running: false, waiting: true });
		assert.equal(await me.approve(conversation, "milk", EDIT, "once"), "sent");
		await conversation.waitForIdle(context);
	});
});
