// The app with a sandbox on Docker, its model asking for commands: whose files a conversation finds in its folder, when
// a database restored from a copy gives again a number it had given. Docker's Engine API is a fake one
// (`fake-docker.ts`), but the root scripts and the conversations' daemons run for real, in a scratch folder.
import "./instance.ts";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { contentText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { Conversation, ConversationId } from "@earendil-works/pi-durable";
import { fakeDocker, idMaps, realDaemon, scratchSteps } from "./fake-docker.ts";
import { scriptedModels } from "./scripted-model.ts";

/** What stands for the sandbox's volumes, and the user namespace's maps: every ID. */
const volumes = await mkdtemp(join(tmpdir(), "mamilou-volumes-"));
const work = join(volumes, "work");
await idMaps(volumes);
const steps = scratchSteps(volumes);
const daemon = realDaemon(volumes, { work });
const docker = await fakeDocker({ program: ({ config }) => (config.User === "0:0" ? steps : daemon) });
after(async () => {
	await docker.close();
	await rm(volumes, { recursive: true, force: true });
});
process.env.DOCKER_SOCKET = docker.socket;
const DATA = process.env.DATA_DIR ?? "";

const { context, openAgent } = await import("../src/agent/agent.ts");

const [ALEX, SAM] = ["alex@localhost", "sam@localhost"];
type Agent = Awaited<ReturnType<typeof openAgent>>;

/** The app, whose model answers a message that starts with `$` with the call it is told of there. */
async function withApp<T>(use: (agent: Agent) => Promise<T>): Promise<T> {
	const round = (tool: string, args: Record<string, string>) => [
		fauxAssistantMessage(fauxToolCall(tool, args), { stopReason: "toolUse" }),
		fauxAssistantMessage("Done."),
	];
	const bash = (command: string) => [`$ ${command}`, round("bash", { command })] as const;
	const agent = await openAgent(
		undefined,
		scriptedModels({
			...Object.fromEntries([WRITE, LIST, PLAN].map(bash)),
			[HAND_OVER]: round("create_artifact", { path: "plan.txt" }),
			hello: fauxAssistantMessage("Hi."),
		}),
	);
	try {
		return await use(agent);
	} finally {
		await agent.close();
	}
}
const WRITE = "echo 'a surprise for Sam' > plan.txt; echo draft > draft.txt";
const LIST = "echo here:; ls -A";
const PLAN = "ls -A; cat plan.txt";
const HAND_OVER = "hand over the plan";

/** What the calls of `conversation` gave, once nothing runs. */
async function results(conversation: Conversation): Promise<string[]> {
	await conversation.waitForIdle(context);
	return (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items
		.flatMap((entry) => entry.model ?? [])
		.flatMap((message) => (message.role === "toolResult" ? [contentText(message.content).trim()] : []));
}

let requests = 0;
/** Starts a conversation of `person`'s with `text`. */
async function start(agent: Agent, person: string, text: string): Promise<Conversation> {
	const me = agent.as(person);
	const id = await me.start({ text, files: [] }, `sandbox-app-${requests++}`, "en");
	return (await me.get(id)) ?? assert.fail("no conversation");
}
/** Sends `text` in conversation `id`, of `person`'s, and gives what its last call gave. */
async function send(agent: Agent, person: string, id: ConversationId, text: string) {
	const me = agent.as(person);
	const conversation = (await me.get(id)) ?? assert.fail("no conversation");
	await me.send(conversation, { text, files: [] }, `sandbox-app-${requests++}`, "en");
	return (await results(conversation)).at(-1);
}

test("after a restore, a new conversation whose number was someone else's finds its folder empty, and keeps its own files from then on", async () => {
	await withApp(async () => {});
	const copy = `${DATA}-copy`;
	await cp(DATA, copy, { recursive: true });
	try {
		const given = await withApp(async (agent) => {
			const alexs = await start(agent, ALEX, `$ ${WRITE}`);
			await results(alexs);
			assert.equal(await agent.as(SAM).get(alexs.id), undefined, "it is Alex's alone");
			return alexs.id;
		});
		assert.deepEqual((await readdir(join(work, String(given)))).sort(), ["draft.txt", "plan.txt"]);

		// The copy put back, and the sandbox's volumes as they are.
		await rm(DATA, { recursive: true });
		await cp(copy, DATA, { recursive: true });
		await withApp(async (agent) => {
			const sams = await start(agent, SAM, `$ ${LIST}`);
			assert.equal(sams.id, given, "the restored database gives the number again");
			assert.deepEqual(await results(sams), ["here:"]);
			await send(agent, SAM, sams.id, `$ ${WRITE}`);
		});
		await withApp(async (agent) => {
			const listed = await send(agent, SAM, given, `$ ${LIST}`);
			assert.equal(listed, "here:\ndraft.txt\nplan.txt", "a restart empties nothing");
		});
	} finally {
		await rm(copy, { recursive: true });
	}
});

test("a conversation from before there were marks keeps its files", async () => {
	const id = await withApp(async (agent) => {
		const conversation = await start(agent, ALEX, "hello");
		await conversation.waitForIdle(context);
		return conversation.id;
	});
	// Its files, and its documents without the mark, as an older version of the app leaves them.
	await mkdir(join(work, String(id)), { recursive: true });
	await writeFile(join(work, String(id), "plan.txt"), "from before\n");
	const db = new DatabaseSync(join(DATA, "app.sqlite"));
	const marks = `SELECT id FROM documents WHERE kind = 'sandbox.unused' AND owner_id = ${id}`;
	assert.equal(db.prepare(marks).all().length, 1);
	db.exec(`DELETE FROM document_revisions WHERE document_id IN (${marks})`);
	db.exec(`DELETE FROM record_ids WHERE id IN (${marks})`);
	db.exec(`DELETE FROM documents WHERE id IN (${marks})`);
	db.close();
	await withApp(async (agent) => {
		assert.equal(await send(agent, ALEX, id, `$ ${PLAN}`), "plan.txt\nfrom before");
	});
});

test("a branch starts with the files its history gave back, and with nothing its number's folder held", async () => {
	await withApp(async (agent) => {
		const source = await start(agent, ALEX, `$ ${WRITE}`);
		await results(source);
		await send(agent, ALEX, source.id, HAND_OVER);
		const answer = (await source.entries({ order: "descending" }, 100, undefined, context)).items.find(
			(entry) => entry.kind === "pi.assistant",
		);
		assert.ok(answer);
		const branch = await agent.as(ALEX).branch(source, answer.id);
		await mkdir(join(work, String(branch)), { recursive: true });
		await writeFile(join(work, String(branch), "plan.txt"), "someone else's\n");
		await writeFile(join(work, String(branch), "secret.txt"), "someone else's\n");
		assert.equal(await send(agent, ALEX, branch, `$ ${PLAN}`), "plan.txt\na surprise for Sam");
	});
});
