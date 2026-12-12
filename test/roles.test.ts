// The roles of MODELS at work: the conversations, the guard and the one-shot requests each ask the model of their
// role, the conversations alone with their entry's thinking level, the others thinking as little as the model allows.
// Three names of the dev model stand in for three models, with no network.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { contentText, type Provider } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-roles-"));
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
delete process.env.ACCESS_TEAM;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { completeText } = await import("../src/agent/complete.ts");
const { devModelProvider } = await import("../src/agent/dev-model.ts");
const { GUARD_PROMPT } = await import("../src/agent/guard.ts");
const { entriesOf } = await import("../src/agent/models.ts");
const { RECAP, RECAP_PROMPT } = await import("../src/agent/recap.ts");
const { TITLE_PROMPT } = await import("../src/agent/title.ts");

const OWNER = "me@localhost";

/** One request the dev model got: which of its names was asked, what for, and the thinking level it was sent. */
type Request = { model: string; kind: Kind; reasoning: string | undefined };
type Kind = "conversation" | "guard" | "title" | "recap";

/** What a request is for, from its system prompt. */
function kindOf(prompt: string): Kind {
	const prompts: [string, Kind][] = [
		[GUARD_PROMPT, "guard"],
		[TITLE_PROMPT, "title"],
		[RECAP_PROMPT, "recap"],
	];
	return prompts.find(([text]) => prompt.includes(text))?.[1] ?? "conversation";
}

/** Waits until `check` holds, for at most 15 s. */
async function until(check: () => Promise<boolean>, what: string): Promise<void> {
	const deadline = Date.now() + 15_000;
	while (!(await check())) {
		assert.ok(Date.now() < deadline, `${what} within 15 s`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

/** The dev model under three names, recording each request it gets. */
function recordingModels() {
	const requests: Request[] = [];
	const dev = devModelProvider(["faux-chat", "faux-judge", "faux-quick"]);
	const recording: Provider = {
		...dev,
		streamSimple: (model, transcript, options) => {
			const system = transcript.messages.find((message) => message.role === "system");
			const prompt = system === undefined ? "" : contentText(system.content);
			requests.push({ model: model.id, kind: kindOf(prompt), reasoning: options?.reasoning });
			return dev.streamSimple(model, transcript, options);
		},
	};
	const models = createModels();
	models.setProvider(recording);
	return { models, requests };
}

test("the conversations, the guard and the one-shot requests each ask the model of their role", async () => {
	const { models, requests } = recordingModels();
	const resolved = entriesOf(models, {
		models: {
			chat: { model: "faux/faux-chat", thinking: "low" },
			judge: { model: "faux/faux-judge", thinking: "high" },
			quick: { model: "faux/faux-quick", thinking: "high" },
		},
		default: "chat",
		guard: "judge",
		light: "quick",
	});
	const agent = await openAgent(undefined, { models, ...resolved });
	const me = agent.as(OWNER);
	try {
		// Saving a note on auto mode: the guard judges the call before it runs.
		await me.catalog?.setMode("note_edit", "auto");
		const saved = await me.start({ text: "remember that the bins go out on Tuesday", files: [] }, "roles-1", "en");
		await (await me.get(saved))?.waitForIdle(context);
		// Reading the clock twice makes a group of steps, which a recap names.
		const timed = await me.start({ text: "check the time twice", files: [] }, "roles-2", "en");
		const titled = async () => (await me.list("en")).filter((chat) => chat.title.startsWith("Dev title")).length === 2;
		await until(titled, "both conversations titled");
		const recapped = async () => {
			const conversation = await me.get(timed);
			const page = await conversation?.entries({ order: "ascending" }, 100, undefined, context);
			return page?.items.some((entry) => entry.kind === RECAP) ?? false;
		};
		await until(recapped, "the steps recapped");

		/** The models and thinking levels the requests of `kind` were sent with. */
		const sent = (kind: Kind) => [
			...new Set(
				requests.filter((request) => request.kind === kind).map(({ model, reasoning }) => `${model} ${reasoning}`),
			),
		];
		assert.deepEqual(sent("conversation"), ["faux-chat low"]);
		assert.deepEqual(sent("guard"), ["faux-judge undefined"]);
		assert.deepEqual(sent("title"), ["faux-quick undefined"]);
		assert.deepEqual(sent("recap"), ["faux-quick undefined"]);
	} finally {
		await agent.close();
	}
});

test("a one-shot request thinks as little as its model allows: not at all when it can stop, else at its lowest level", async () => {
	const { models, requests } = recordingModels();
	const quick = models.getModel("faux", "faux-quick");
	assert.ok(quick);
	const variants = [
		{ ...quick, reasoning: false },
		{ ...quick, reasoning: true },
		{ ...quick, reasoning: true, thinkingLevelMap: { off: null } },
		{ ...quick, reasoning: true, thinkingLevelMap: { off: null, minimal: null } },
	];
	for (const model of variants) {
		const request = { systemPrompt: TITLE_PROMPT, text: "Hello", maxTokens: 50, what: "title", charge: () => {} };
		await completeText(models, model, request, AbortSignal.timeout(5_000));
	}
	assert.deepEqual(
		requests.map((request) => request.reasoning),
		[undefined, undefined, "minimal", "low"],
	);
});
