// Dictation and read aloud's cloud voice (#55): the requests to the OpenAI-compatible endpoints, what each costs and
// whom, the limits that refuse one before it goes out, and the routes the page calls. The provider is a fake `fetch`;
// nothing reaches the network, and nothing logs the audio or the text.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, type TestContext, test } from "node:test";
import { type ConversationId, createRegistry, Harness, type SetTimer } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-voice-"));
delete process.env.MODELS;
process.env.TZ = "Europe/Paris";
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
delete process.env.ACCESS_TEAM;
delete process.env.TRANSCRIPTION;
delete process.env.SPEECH;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent } = await import("../src/agent/agent.ts");
const { buildModels } = await import("../src/agent/models.ts");
const { UsageDay } = await import("../src/agent/usage.ts");
const { audioType, pricedSeconds, speak, transcribe, VoiceFailed } = await import("../src/agent/voice.ts");
const { createApp } = await import("../src/server/app.tsx");
const { t } = await import("../src/i18n.ts");

type Agent = Awaited<ReturnType<typeof openAgent>>;
type Voices = import("../src/agent/voice.ts").Voices;
type TranscriptionSetting = import("../src/config.ts").TranscriptionSetting;
type SpeechSetting = import("../src/config.ts").SpeechSetting;

const OWNER = "me@localhost";
const OTHER = "you@localhost";
const PATH = join(process.env.DATA_DIR ?? "", "app.sqlite");

/** What the person said, which must never reach a log. */
const SPOKEN = "Remind me to call Grandma Odette about Sunday lunch";
/** What an answer read aloud says, which must never reach a log either. */
const READ = "Odette's lunch is on Sunday at noon.";

const TRANSCRIPTION: TranscriptionSetting = {
	baseUrl: "https://audio.example.test/v1",
	model: "whisper-v3",
	keyVariable: "TEST_AUDIO_KEY",
	key: "test-audio-key",
	pricePerMinute: 0.6,
};
const SPEECH: SpeechSetting = {
	baseUrl: "http://speech:8000/v1",
	model: "tts-1",
	voice: "alloy",
	pricePerMillionCharacters: 10_000,
};

/** A fake provider: every request it took, and what it answers, which a test may change. */
function provider(answer: (request: Request) => Response | Promise<Response> = answerOf()) {
	const fake = {
		requests: [] as Request[],
		answer,
		fetch: (async (input: string | URL | Request, init?: RequestInit) => {
			const request = new Request(input, init);
			fake.requests.push(request.clone());
			return fake.answer(request);
		}) as typeof fetch,
	};
	return fake;
}

/** The fake provider's answers: `transcript` as Whisper's JSON, with `extra`, and a few bytes of MP3 for speech. */
function answerOf(transcript: Record<string, unknown> = { text: ` ${SPOKEN} ` }) {
	return (request: Request) =>
		new URL(request.url).pathname.endsWith("/audio/speech")
			? new Response(new Uint8Array([0xff, 0xfb, 0x90, 0x44]), { headers: { "Content-Type": "audio/mpeg" } })
			: Response.json(transcript);
}

/** A clock that starts at `start` and moves on with real time, its timers too. */
function fakeClock(start: number) {
	const offset = start - Date.now();
	const setTimer: SetTimer = (callback, delayMs) => {
		const timer = setTimeout(callback, Math.min(Math.max(0, delayMs), 2 ** 31 - 1));
		timer.unref();
		return () => clearTimeout(timer);
	};
	return { now: () => Date.now() + offset, setTimer };
}

/**
 * The agent with `voices`, on a clock that starts on the 16th of `month`, a month of the test's own, with no limit set.
 */
async function open(month: string, voices: Partial<Voices> = {}) {
	const fake = provider();
	const agent = await openAgent(fakeClock(Date.parse(`${month}-16T09:00:00Z`)), buildModels(), {
		transcription: TRANSCRIPTION,
		speech: SPEECH,
		fetch: fake.fetch,
		...voices,
	});
	// Named, the other is listed, so they can be capped before they spend.
	await agent.as(OTHER).setName("You");
	await agent
		.as(OWNER)
		.usage?.setLimits({ warnAt: null, ceiling: null, budget: null, familyCap: null, personCaps: { [OTHER]: null } });
	return { agent, fake };
}

/** The app as `person` sees it, the agent standing for theirs whoever signs in. */
const appAs = (agent: Agent, person = OWNER) => createApp({ ...agent, as: () => agent.as(person) } as Agent);

/** POST a recording to `/transcribe` as the page does, from the page `on`, in `language`. */
function postRecording(
	app: ReturnType<typeof createApp>,
	options: { body?: BodyInit; type?: string; seconds?: string; on?: string; language?: string; htmx?: boolean } = {},
) {
	const headers: Record<string, string> = { "Content-Type": options.type ?? "audio/webm;codecs=opus" };
	if (options.htmx !== false) {
		headers["HX-Request"] = "true";
	}
	if (options.seconds !== undefined) {
		headers["X-Recording-Seconds"] = options.seconds;
	}
	if (options.on !== undefined) {
		headers["HX-Current-URL"] = `http://localhost${options.on}`;
	}
	headers.cookie = `lang=${options.language ?? "en"}`;
	const body = options.body ?? new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]);
	return app.fetch(new Request("http://localhost/transcribe", { method: "POST", headers, body }));
}

/** POST `body` to `/speech` as the page does, from the page `on`, in `language`. */
function postSpeech(
	app: ReturnType<typeof createApp>,
	body: unknown,
	options: { on?: string; language?: string } = {},
) {
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
		"HX-Request": "true",
		cookie: `lang=${options.language ?? "en"}`,
	};
	if (options.on !== undefined) {
		headers["HX-Current-URL"] = `http://localhost${options.on}`;
	}
	const text = typeof body === "string" ? body : JSON.stringify(body);
	return app.fetch(new Request("http://localhost/speech", { method: "POST", headers, body: text }));
}

/** A conversation of `person`'s, once its answer is in. */
async function chat(agent: Agent, person = OWNER): Promise<ConversationId> {
	const id = await agent.as(person).start({ text: "hello", files: [] }, `voice-${Math.random()}`, "en");
	await (await agent.as(person).get(id))?.waitForIdle(context);
	await agent.usageRecorded();
	return id;
}

/** What `person` spent this month, once every request so far is recorded. */
async function spent(agent: Agent, person = OWNER): Promise<number> {
	await agent.usageRecorded();
	return agent.as(person).spend();
}

/** Everything written to `console.error` and `console.log` while `t` runs, which it keeps out of the test's output. */
function logs(run: TestContext): () => string {
	const error = run.mock.method(console, "error", () => {});
	const log = run.mock.method(console, "log", () => {});
	return () =>
		[...error.mock.calls, ...log.mock.calls]
			.flatMap((call) => call.arguments)
			.map((argument) => (argument instanceof Error ? `${argument.stack} ${String(argument.cause)}` : String(argument)))
			.join("\n");
}

/** Day `day`'s records, read once the agent is closed. */
async function recordsOf(day: string) {
	const harness = await Harness.open(
		await openNodeSqliteStorage(PATH),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	try {
		return (await harness.snapshot(UsageDay, day, context))?.requests ?? [];
	} finally {
		await harness.close(context);
	}
}

const near = (actual: number, expected: number, what: string) =>
	assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual}, not ${expected}`);

test("a recording goes out as multipart model and file, named for its type, with the key only when there is one", async () => {
	for (const [header, name] of [
		["audio/webm;codecs=opus", "audio.webm"],
		["audio/mp4", "audio.mp4"],
		["Audio/Ogg; codecs=opus", "audio.ogg"],
		["audio/mpeg", "audio.mp3"],
		["audio/wav", "audio.wav"],
	] as const) {
		const type = audioType(header);
		assert.ok(type, header);
		const fake = provider();
		const bytes = new Uint8Array([1, 2, 3, 4]);
		assert.deepEqual(await transcribe(TRANSCRIPTION, { bytes, type }, fake.fetch), { text: SPOKEN });
		const [request] = fake.requests;
		assert.ok(request);
		assert.equal(request.method, "POST");
		assert.equal(request.url, "https://audio.example.test/v1/audio/transcriptions");
		assert.equal(request.headers.get("authorization"), "Bearer test-audio-key");
		assert.equal(request.redirect, "error");
		const form = await request.formData();
		assert.deepEqual([...form.keys()].sort(), ["file", "model"], "no language, no response_format");
		assert.equal(form.get("model"), "whisper-v3");
		const file = form.get("file") as File;
		assert.equal(file.name, name, header);
		assert.equal(file.type, type);
		assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes);
	}
	for (const header of [undefined, "", "video/webm", "audio/flac", "text/plain", "multipart/form-data"]) {
		assert.equal(audioType(header), undefined, header);
	}
	const keyless = provider();
	const { key: _key, keyVariable: _variable, ...selfHosted } = TRANSCRIPTION;
	await transcribe(
		{ ...selfHosted, baseUrl: "http://whisper:8000/v1" },
		{ bytes: new Uint8Array([1]), type: "audio/webm" },
		keyless.fetch,
	);
	assert.equal(keyless.requests[0]?.url, "http://whisper:8000/v1/audio/transcriptions");
	assert.equal(keyless.requests[0]?.headers.has("authorization"), false);
});

test("a recording's seconds are the provider's duration or usage, else the page's held to 5 minutes, else 5 minutes", async () => {
	const recording = { bytes: new Uint8Array([1]), type: "audio/webm" as const };
	for (const [answer, seconds] of [
		[{ text: "hi", duration: 12.5 }, 12.5],
		[{ text: "hi", usage: { type: "duration", seconds: 7 } }, 7],
		[{ text: "hi", usage: { prompt_audio_seconds: 6, total_tokens: 405 } }, 6],
		[{ text: "hi", duration: "12", usage: { seconds: -1 } }, undefined],
		[{ text: "hi", usage: "12" }, undefined],
		[{ text: "hi", usage: null }, undefined],
		[{ text: "hi" }, undefined],
	] as const) {
		const fake = provider(answerOf(answer));
		assert.equal((await transcribe(TRANSCRIPTION, recording, fake.fetch)).seconds, seconds, JSON.stringify(answer));
	}
	assert.equal(pricedSeconds(12.5, 40), 12.5, "the provider's first");
	assert.equal(pricedSeconds(undefined, 40), 40);
	assert.equal(pricedSeconds(undefined, 4_000), 300, "the page's held to the cap");
	assert.equal(pricedSeconds(undefined, undefined), 300);
	assert.equal(pricedSeconds(undefined, Number.NaN), 300);
	assert.equal(pricedSeconds(undefined, -3), 300);
	assert.equal(pricedSeconds(0, 40), 0);
});

test("speech goes out as JSON with the voice and mp3, and answers the provider's bytes", async () => {
	const fake = provider();
	const audio = await speak({ ...SPEECH, key: "test-speech-key" }, READ, fake.fetch);
	assert.deepEqual(audio, new Uint8Array([0xff, 0xfb, 0x90, 0x44]));
	const [request] = fake.requests;
	assert.ok(request);
	assert.equal(request.url, "http://speech:8000/v1/audio/speech");
	assert.equal(request.headers.get("authorization"), "Bearer test-speech-key");
	assert.equal(request.headers.get("content-type"), "application/json");
	assert.deepEqual(await request.json(), { model: "tts-1", voice: "alloy", input: READ, response_format: "mp3" });
	await speak(SPEECH, READ, fake.fetch);
	assert.equal(fake.requests[1]?.headers.has("authorization"), false);
});

test("speech as base64 in JSON, as Mistral answers it, is its audio; JSON with none is no audio", async (run) => {
	const logged = logs(run);
	const bytes = new Uint8Array([0x49, 0x44, 0x33, 0x04]);
	const json = (body: unknown) => provider(() => Response.json(body)).fetch;
	assert.deepEqual(await speak(SPEECH, READ, json({ audio_data: Buffer.from(bytes).toString("base64") })), bytes);
	for (const body of [{ audio_data: "" }, { audio_data: 12 }, { message: READ }, null]) {
		await assert.rejects(speak(SPEECH, READ, json(body)), VoiceFailed, JSON.stringify(body));
	}
	assert.equal(logged().match(/^speech at speech:8000 failed: HTTP 200, UnreadableAnswer$/gm)?.length, 4);
});

test("a provider's failure logs its host and status alone, and throws nothing of the audio or the text", async (run) => {
	const logged = logs(run);
	const recording = { bytes: new TextEncoder().encode(SPOKEN), type: "audio/webm" as const };
	const failures: [string, (request: Request) => Response | Promise<Response>, RegExp][] = [
		["a refusal that echoes it", () => new Response(`bad input: ${SPOKEN} ${READ}`, { status: 500 }), /HTTP 500$/],
		["an answer that is not JSON", () => new Response(`<p>${SPOKEN}</p>`), /HTTP 200, SyntaxError$/],
		["JSON with no text", () => Response.json({ message: SPOKEN }), /HTTP 200, UnreadableAnswer$/],
		[
			"an answer cut off by the timeout",
			() =>
				new Response(
					new ReadableStream({
						start: (controller) => controller.error(new DOMException(SPOKEN, "TimeoutError")),
					}),
					{ headers: { "Content-Type": "audio/mpeg" } },
				),
			/HTTP 200, TimeoutError$/,
		],
		["no answer", () => Promise.reject(new TypeError(`fetch failed: ${SPOKEN}`)), /TypeError$/],
	];
	for (const [what, answer, line] of failures) {
		const fake = provider(answer);
		await assert.rejects(
			transcribe(TRANSCRIPTION, recording, fake.fetch),
			(error: Error) => error instanceof VoiceFailed && !error.message.includes("Odette"),
			what,
		);
		await assert.rejects(
			speak(SPEECH, READ, fake.fetch),
			(error: Error) => error instanceof VoiceFailed && !error.message.includes("Odette"),
		);
		assert.match(logged(), new RegExp(`^transcription at audio\\.example\\.test failed: ${line.source}`, "m"), what);
	}
	await assert.rejects(speak(SPEECH, READ, provider(() => new Response(new Uint8Array())).fetch), VoiceFailed);
	assert.match(logged(), /^speech at speech:8000 failed: HTTP 500$/m);
	assert.match(logged(), /^speech at speech:8000 failed: HTTP 200, TimeoutError$/m);
	assert.match(logged(), /^speech at speech:8000 failed: HTTP 200, UnreadableAnswer$/m);
	assert.doesNotMatch(logged(), /Odette|test-audio-key/);
});

test("a transcription answers the text, trimmed, and is recorded at its price per minute for whoever asked", async () => {
	const { agent, fake } = await open("2027-01");
	try {
		const app = appAs(agent, OTHER);
		const before = await spent(agent, OTHER);
		const response = await postRecording(app, { seconds: "39.99999999999999999999" });
		assert.equal(response.status, 200);
		assert.match(response.headers.get("content-type") ?? "", /^text\/plain;\s?charset=utf-8$/i);
		assert.equal(await response.text(), SPOKEN);
		near((await spent(agent, OTHER)) - before, (40 / 60) * 0.6, "the page's seconds, as a page measures them");
		fake.answer = answerOf({ text: "", duration: 30 });
		const empty = await postRecording(app, { seconds: "200" });
		assert.equal(empty.status, 200);
		assert.equal(await empty.text(), "", "an empty transcript is a transcript");
		near((await spent(agent, OTHER)) - before, (70 / 60) * 0.6, "the provider's seconds first");
		fake.answer = answerOf({ text: "hi" });
		await postRecording(app, { seconds: "1e3" });
		near((await spent(agent, OTHER)) - before, (370 / 60) * 0.6, "the cap when the page's are nonsense");
		const speech = await postSpeech(app, { text: READ });
		assert.equal(speech.status, 200);
		assert.equal(speech.headers.get("content-type"), "audio/mpeg");
		assert.deepEqual(new Uint8Array(await speech.arrayBuffer()), new Uint8Array([0xff, 0xfb, 0x90, 0x44]));
		near((await spent(agent, OTHER)) - before, (370 / 60) * 0.6 + READ.length / 100, "the characters sent");
		// 13 characters, 14 UTF-16 code units.
		assert.equal((await postSpeech(app, { text: "Bon appétit 🍝" })).status, 200);
		near((await spent(agent, OTHER)) - before, (370 / 60) * 0.6 + (READ.length + 13) / 100, "an emoji is one");
		assert.equal(await spent(agent, OWNER), 0, "nobody else pays");
	} finally {
		await agent.close();
	}
	const records = (await recordsOf("2027-01-16")).filter((record) => record.kind !== "conversation");
	assert.deepEqual(
		records.map(({ kind, person, model, input, output, cacheRead, cacheWrite }) => ({
			kind,
			person,
			model,
			tokens: input + output + cacheRead + cacheWrite,
		})),
		[
			...Array.from({ length: 3 }, () => ({
				kind: "transcription",
				person: OTHER,
				model: "transcription:whisper-v3",
				tokens: 0,
			})),
			...Array.from({ length: 2 }, () => ({ kind: "speech", person: OTHER, model: "speech:tts-1", tokens: 0 })),
		],
	);
	near(records[0]?.cost ?? 0, 0.4, "the first record's cost");
});

test("from the person's own conversation a voice adds to its spend; from one they do not read, it is as from none", async () => {
	const { agent } = await open("2027-02");
	try {
		const mine = await chat(agent, OWNER);
		const theirs = await chat(agent, OTHER);
		const owner = appAs(agent, OWNER);
		const spendOf = async (id: ConversationId, person: string) => (await agent.as(person).conversationSpend(id)).spent;
		const [mineBefore, theirsBefore] = [await spendOf(mine, OWNER), await spendOf(theirs, OTHER)];
		assert.equal((await postRecording(owner, { seconds: "60", on: `/c/${mine}` })).status, 200);
		assert.equal((await postSpeech(owner, { text: READ }, { on: `/c/${mine}` })).status, 200);
		await agent.usageRecorded();
		near((await spendOf(mine, OWNER)) - mineBefore, 0.6 + READ.length / 100, "their conversation's spend");
		for (const on of [`/c/${theirs}`, "/c/999999", "/notes"]) {
			assert.equal((await postRecording(owner, { seconds: "60", on })).status, 200, on);
			assert.equal((await postSpeech(owner, { text: READ }, { on })).status, 200, on);
		}
		await agent.usageRecorded();
		assert.equal(await spendOf(theirs, OTHER), theirsBefore, "another's conversation spends nothing");
		near(await spent(agent, OWNER), 4 * (0.6 + READ.length / 100), "all of it the owner's");
		near((await spendOf(mine, OWNER)) - mineBefore, 0.6 + READ.length / 100, "only from their own conversation");
	} finally {
		await agent.close();
	}
});

test("a reached cap or ceiling refuses a voice as it would a message, without asking the provider or recording", async () => {
	const { agent, fake } = await open("2027-03");
	try {
		const usage = agent.as(OWNER).usage;
		assert.ok(usage);
		const owner = appAs(agent, OWNER);
		const other = appAs(agent, OTHER);
		const refused = async (
			response: Response,
			limit: string,
			key: Parameters<typeof t>[1],
			language: "en" | "fr" = "en",
		) => {
			assert.equal(response.status, 409);
			assert.equal(response.headers.get("limit-reached"), limit);
			assert.equal(await response.text(), t(language, key));
		};

		await usage.setLimits({ personCaps: { [OTHER]: 0 } });
		await refused(await postRecording(other), "person", "noticeCapped");
		await refused(await postSpeech(other, { text: READ }, { language: "fr" }), "person", "noticeCapped", "fr");
		assert.equal((await postRecording(owner)).status, 200, "the owner has no cap of their own");

		await usage.setLimits({ personCaps: { [OTHER]: null }, familyCap: 0.5 });
		await refused(await postRecording(owner), "family", "noticeCappedOwner");
		await refused(await postSpeech(other, { text: READ }), "family", "noticeCapped");

		await usage.setLimits({ familyCap: null, ceiling: 0.5 });
		const id = await chat(agent, OWNER);
		assert.equal((await postRecording(owner, { seconds: "60", on: `/c/${id}` })).status, 200);
		await refused(await postRecording(owner, { on: `/c/${id}` }), "ceiling", "noticeCeilingOwner");
		await refused(await postSpeech(owner, { text: READ }, { on: `/c/${id}` }), "ceiling", "noticeCeilingOwner");
		assert.equal((await postRecording(owner)).status, 200, "outside the conversation, no ceiling");

		const asked = fake.requests.length;
		await agent.usageRecorded();
		const total = await usage.report();
		await usage.setLimits({ familyCap: 0 });
		await refused(await postRecording(owner), "family", "noticeCappedOwner");
		assert.equal(fake.requests.length, asked, "no provider was asked");
		await agent.usageRecorded();
		assert.equal((await usage.report()).total, total.total, "nothing was recorded");
	} finally {
		await agent.close();
	}
});

test("what the voices cost counts toward the budget, whose 80% and 100% alert the owner once each", async () => {
	const { agent } = await open("2027-04");
	try {
		const usage = agent.as(OWNER).usage;
		await usage?.setLimits({ budget: 1 });
		const alerts: number[] = [];
		agent.onBudgetAlert((level) => alerts.push(level));
		const app = appAs(agent, OTHER);
		assert.equal((await postRecording(app, { seconds: "60" })).status, 200);
		await agent.usageRecorded();
		assert.deepEqual(alerts, [], "60% of the budget");
		assert.equal((await postRecording(app, { seconds: "30" })).status, 200);
		await agent.usageRecorded();
		assert.deepEqual(alerts, [80], "90%");
		assert.equal((await postRecording(app, { seconds: "30" })).status, 200);
		await agent.usageRecorded();
		assert.deepEqual(alerts, [80, 100], "120%");
		assert.deepEqual(
			(await usage?.report())?.alerts.map((alert) => alert.level),
			[80, 100],
		);
	} finally {
		await agent.close();
	}
});

test("each route answers its refusals in the page's language, and without its setting is not found", async (run) => {
	const logged = logs(run);
	const { agent, fake } = await open("2027-05");
	try {
		const app = appAs(agent);
		const say = (key: Parameters<typeof t>[1], language: "en" | "fr" = "en") => t(language, key);
		const expect = async (response: Response, status: number, body: string) => {
			assert.equal(response.status, status, body);
			assert.equal(await response.text(), body);
		};
		await expect(await postRecording(app, { htmx: false }), 400, "Bad request");
		await expect(await postRecording(app, { type: "video/webm" }), 415, say("voiceNotAudio"));
		await expect(await postRecording(app, { type: "text/plain", language: "fr" }), 415, say("voiceNotAudio", "fr"));
		await expect(await postRecording(app, { body: new Uint8Array() }), 400, say("voiceEmpty"));
		const tooLarge = new Uint8Array(10 * 1024 * 1024 + 1);
		await expect(await postRecording(app, { body: tooLarge, language: "fr" }), 413, say("voiceTooLarge", "fr"));
		await expect(await postSpeech(app, { text: " \n" }), 400, say("voiceSpeakEmpty"));
		await expect(await postSpeech(app, { words: READ }), 400, say("voiceSpeakEmpty"));
		await expect(await postSpeech(app, "{text:"), 400, say("voiceSpeakEmpty"));
		await expect(await postSpeech(app, { text: "a".repeat(4_001) }), 413, say("voiceSpeakTooLong"));
		assert.equal((await postSpeech(app, { text: "a".repeat(4_000) })).status, 200);
		await expect(await postSpeech(app, { text: "🍝".repeat(4_001) }), 413, say("voiceSpeakTooLong"));
		assert.equal((await postSpeech(app, { text: "🍝".repeat(4_000) })).status, 200, "4,000 characters, 8,000 units");
		const asked = fake.requests.length;
		assert.equal(asked, 2, "only the speech that passed reached the provider");

		fake.answer = () => new Response(`upstream error for ${SPOKEN} ${READ}`, { status: 503 });
		await expect(await postRecording(app, { language: "fr" }), 424, say("voiceTranscribeFailed", "fr"));
		await expect(await postSpeech(app, { text: READ }), 424, say("voiceSpeakFailed"));
		fake.answer = () => Response.json({ error: `${SPOKEN}` });
		await expect(await postRecording(app), 424, say("voiceTranscribeFailed"));
		const before = await spent(agent);
		await agent.usageRecorded();
		assert.equal(await spent(agent), before, "a failure costs nothing");
		fake.answer = answerOf();
		assert.equal(await (await postRecording(app)).text(), SPOKEN);
		assert.equal((await postSpeech(app, { text: READ })).status, 200);
	} finally {
		await agent.close();
	}
	const off = await open("2027-06", { transcription: undefined, speech: undefined });
	try {
		const app = appAs(off.agent);
		assert.equal(off.agent.as(OWNER).transcribe, undefined);
		assert.equal(off.agent.as(OWNER).speak, undefined);
		const response = await postRecording(app, { language: "fr" });
		assert.equal(response.status, 404);
		assert.equal(await response.text(), t("fr", "voiceOff"));
		assert.equal((await postSpeech(app, { text: READ })).status, 404);
		assert.equal(off.fake.requests.length, 0);
	} finally {
		await off.agent.close();
	}
	assert.doesNotMatch(
		logged(),
		/Odette|Grandma|test-audio-key/,
		"no log holds the audio's text, the answer or the key",
	);
	assert.match(logged(), /^transcription at audio\.example\.test failed: HTTP 503$/m);
});

test("the composer has a mic only while transcription is set", async () => {
	const page = async (voices: Partial<Voices>) => {
		const { agent } = await open("2027-07", voices);
		try {
			const response = await appAs(agent).fetch(new Request("http://localhost/", { headers: { cookie: "lang=en" } }));
			assert.equal(response.status, 200);
			return await response.text();
		} finally {
			await agent.close();
		}
	};
	assert.match(await page({}), /<button class="btn composer-dictate"[^>]*type="button"[^>]*aria-label="Dictate"/);
	const off = await page({ transcription: undefined });
	assert.ok(off.includes('id="composer"'));
	assert.doesNotMatch(off, /composer-dictate/);
});
