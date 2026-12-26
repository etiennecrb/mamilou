// The cards of a turn in the app: whose turn the sidebar says it is, who is told and when, two people in one shared
// conversation, a message written back, a stop and a branch. The gate itself is tested alone, and the modes with it
// (`alone-approvals.test.ts`, `modes.test.ts`).
import "./instance.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { contentText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { Conversation } from "@earendil-works/pi-durable";
import { type Agent, context, openAgent } from "../src/agent/agent.ts";
import { isBusy, withAsked } from "../src/agent/open-cards.ts";
import { ANSWERED, type AnsweredData } from "../src/extensions/approvals/cards.ts";
import { viewState } from "../src/extensions/conversations/transcript.ts";
import { Entries } from "../src/ui/chat.tsx";
import { decrypt, ENDPOINT, KEYS } from "./push-service.ts";
import { scriptedModels } from "./scripted-model.ts";
import { until } from "./until.ts";

const OWNER = "me@localhost";
const ZOE = "zoe@family";
const EDIT = "note_edit";

/** What the push service was sent, by the device. */
const pushed: { device: string; urgency: string | null; body: string }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
	const device = String(input);
	if (!device.startsWith(ENDPOINT)) {
		return realFetch(input, init);
	}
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

/** The app with the notes' changes on Ask, whose model answers a message with the round `rounds` has for it. */
async function asking(
	rounds: Parameters<typeof scriptedModels>[0],
	use: (agent: Agent, me: Me) => Promise<void>,
): Promise<void> {
	pushed.length = 0;
	const agent = await openAgent(undefined, scriptedModels(rounds));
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
