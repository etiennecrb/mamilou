// Titles: the model request that names a conversation, the line shown until it lands, and the stored document.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Models } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";

// The settings are read once, by the first module that needs them, which the dev model's imports reach: the last test
// opens the agent in a directory of its own, so it is set before anything is imported.
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-title-"));
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { devModelProvider } = await import("../src/agent/dev-model.ts");
const { cleanTitle, generateTitle, TITLE_MAX, titleFrom } = await import("../src/agent/title.ts");

/** Every request in these tests is the owner's, as without Cloudflare Access. */
const OWNER = "me@localhost";

function fauxModel(models: Models) {
	const model = models.getModel("faux", "faux-1");
	assert.ok(model, "the faux provider registers the default model");
	return model;
}

function fauxModels() {
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	return { faux, models };
}

test("a first message becomes one line, cut to the sidebar width", () => {
	assert.equal(titleFrom("  hello\n\nworld  "), "hello world");
	assert.equal(titleFrom("x".repeat(TITLE_MAX)), "x".repeat(TITLE_MAX));
	assert.equal(titleFrom("x".repeat(TITLE_MAX + 10)), `${"x".repeat(TITLE_MAX)}…`);
});

test("a model's answer is cleaned of the wrapping models add anyway", () => {
	assert.equal(cleanTitle('  "Migration des données."  '), "Migration des données");
	assert.equal(cleanTitle("**Deploy on Fly**"), "Deploy on Fly");
	assert.equal(cleanTitle("`vite config`"), "vite config");
	assert.equal(cleanTitle("# Weekly review"), "Weekly review");
	assert.equal(cleanTitle("- Sujets ouverts"), "Sujets ouverts");
	assert.equal(cleanTitle("« Refonte du site »"), "Refonte du site");
	assert.equal(cleanTitle("   \n "), undefined);
	assert.equal(cleanTitle('""'), undefined);
});

test("a title request keeps the model's answer as the title", async () => {
	const { faux, models } = fauxModels();
	faux.setResponses([fauxAssistantMessage('"Titling conversations"')]);
	const title = await generateTitle(
		models,
		fauxModel(models),
		"Can we title with a model?",
		new AbortController().signal,
		() => {},
	);
	assert.equal(title, "Titling conversations");
});

test("a title request that failed throws, so the caller can log it", async () => {
	const { faux, models } = fauxModels();
	faux.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "overloaded" })]);
	await assert.rejects(
		generateTitle(models, fauxModel(models), "hi", new AbortController().signal, () => {}),
		/overloaded/,
	);
});

test("the dev model answers a title request without an API key", async () => {
	const dev = devModelProvider();
	const models = createModels();
	models.setProvider(dev);
	const title = await generateTitle(
		models,
		fauxModel(models),
		"Comment déployer l'application sur Fly ?",
		new AbortController().signal,
		() => {},
	);
	assert.equal(title, "Dev title: Comment déployer l'application sur");
});

// The whole path: a first message, the model's title, the document in SQLite, and the sidebar event.
test("the first message names the conversation from the model", async () => {
	const { context, openAgent } = await import("../src/agent/agent.ts");
	const agent = await openAgent();
	let conversation: Awaited<ReturnType<ReturnType<typeof agent.as>["get"]>>;
	let unsubscribe: (() => void) | undefined;
	try {
		// The sidebar also hears when the run starts: the title is the event after which the list shows it. The listener
		// runs inside the commit, so the list is read after it.
		const titled = new Promise<void>((resolve) => {
			unsubscribe = agent.subscribeThreads(() => {
				setTimeout(() => {
					agent
						.as(OWNER)
						.list("en")
						.then((chats) => chats.some((chat) => chat.title === "Dev title: Comment migrer la base") && resolve())
						.catch(() => undefined);
				});
			});
		});
		conversation = await agent
			.as(OWNER)
			.get(
				await agent
					.as(OWNER)
					.start({ text: "Comment migrer la base de données ?", files: [] }, "title-test-request", "en"),
			);
		// Until the title is stored, the sidebar shows the first line of the message as its title.
		const timeout = new AbortController();
		const late = sleep(5_000, undefined, { signal: timeout.signal })
			.then(() => "timeout" as const)
			.catch(() => "aborted" as const);
		const outcome = await Promise.race([titled.then(() => "titled" as const), late]);
		timeout.abort();
		assert.equal(outcome, "titled");
		const chat = (await agent.as(OWNER).list("en")).find((candidate) => candidate.id === conversation?.id);
		assert.equal(chat?.title, "Dev title: Comment migrer la base");
	} finally {
		unsubscribe?.();
		// Stop the answer the dev model is still streaming, so closing does not race it.
		await conversation?.abort(context);
		await agent.close();
	}
});
