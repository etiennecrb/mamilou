// The app started on what an older version stored (`owners.sql`): its pages show each person the connectors, the modes
// and the reviews that version showed them, and each call of the model gets the answer it gave, as `owners-seen.json`
// has them. A card that version left open takes no answer any more, and its conversation goes on. What changes in the
// rows is `stored-owners.test.ts`'s. The clock is at the moment that version stopped.
import "./instance.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { fakeClock } from "./fake-clock.ts";
import { rowsOf } from "./older-database.ts";
import { until } from "./until.ts";

process.env.TZ = "Europe/Paris";
process.env.OWNER_EMAIL = "alex@localhost";
process.env.GOOGLE_MAPS_EMBED_KEY = "made-up";
process.env.CONNECTOR_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.APP_URL = "http://127.0.0.1:8765";
// That version had a computer, without which there is no library: this one answers nothing.
process.env.DOCKER_SOCKET = "/nowhere/docker.sock";

/** The addresses the app asked, none of which answers. */
const asked: string[] = [];
globalThis.fetch = (async (input: string | URL | Request) => {
	asked.push(new URL(input instanceof Request ? input.url : input).host);
	throw new Error("no network in this test");
}) as typeof fetch;

const { openAgent } = await import("../src/agent/agent.ts");
const { devCliquet } = await import("../src/agent/dev-apps.ts");
const { devSignInFetch } = await import("../src/agent/dev-mcp.ts");
const { createApp } = await import("../src/server/app.tsx");
const { ALEX, called, callingWhatIsAsked, NOA, SAM, shownTo } = await import("./owners-seen.ts");

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

const calling = callingWhatIsAsked();
let agent: Awaited<ReturnType<typeof openAgent>>;
let reviews: string[];

before(async () => {
	const path = join(process.env.DATA_DIR ?? "", "app.sqlite");
	const db = new DatabaseSync(path);
	db.exec(read("./owners.sql"));
	db.close();
	const catalog = rowsOf(path).documents?.find((row) => row.kind === "connectors.catalog")?.id;
	const stored = rowsOf(path).document_revisions?.find((row) => row.document_id === catalog)?.content;
	reviews = Object.keys(JSON.parse(stored as string).reviews);
	agent = await openAgent(
		fakeClock(Date.parse("2026-12-16T06:34:00Z")),
		calling.built,
		undefined,
		devCliquet(),
		devSignInFetch(process.env.APP_URL ?? ""),
	);
});

after(() => agent.close());

test("everyone finds the connectors, the modes, the reviews and the calendar they had, and every call is held, run or refused as it was", async () => {
	const seen = JSON.parse(read("./owners-seen.json"));
	const shown: Record<string, unknown> = {};
	for (const person of [ALEX, SAM, NOA] as string[]) {
		shown[person] = await shownTo(agent, person, reviews);
	}
	assert.deepEqual(JSON.parse(JSON.stringify(shown)), seen.shown);
	assert.deepEqual(await called(agent, calling), seen.given);
});

/** The cards that version left open: each with its call, what its form sent, and where. */
const CARDS = {
	"a held call": [670, "open-tool", "approvals", { tool: "mcp__familywords__save_word", answer: "once" }],
	"a question": [700, "open-question", "answers", { q0: "0" }],
	"a change to the calendar": [746, "open-calendar", "calendar", { decision: "approve", pick: "0" }],
	"a request to read a file": [765, "open-grant", "grants", { decision: "allow", path: "library/will.txt" }],
	"a routine": [786, "open-routine", "schedule", { decision: "approve", family: "0" }],
	"a change to the calendar cut off in the middle": [
		807,
		"cut-calendar",
		"calendar",
		{ decision: "approve", pick: "0" },
	],
} as const;

for (const [what, [id, call, route, answer]] of Object.entries(CARDS)) {
	test(`${what} left open shows closed, a tap on it changes nothing, and the conversation goes on`, async () => {
		const app = createApp(agent, { identify: async () => ALEX });
		const me = agent.as(ALEX);
		const card = async () => {
			const page = await (await app.fetch(new Request(`http://localhost/c/${id}`))).text();
			return page.match(new RegExp(`<div[^>]*id="[a-z-]*-${call}"[^>]*>`))?.[0];
		};
		assert.match((await card()) ?? "", /data-state="closed"/);
		assert.equal((await me.list("en", id as ConversationId)).find((one) => one.id === id)?.waiting, false);

		const routines = (await me.routines.list()).length;
		const tapped = await app.fetch(
			new Request(`http://localhost/c/${id}/${route}`, {
				method: "POST",
				headers: { "hx-request": "true" },
				body: new URLSearchParams({ call, ...answer }),
			}),
		);
		assert.equal(tapped.status, 409);
		assert.equal((await me.routines.list()).length, routines);
		const google = asked.filter((host) => ["oauth2.googleapis.com", "www.googleapis.com"].includes(host));
		assert.deepEqual(google, [], "nothing is written in the calendar, whose key Google is asked about first");

		const conversation = await me.get(id as ConversationId);
		assert.ok(conversation);
		const before = calling.last();
		const text = 'call tool_search {"query":"word lookup save postcard"}';
		await me.send(conversation, { text, files: [] }, `after-${call}`, "en");
		await until(async () => {
			const chat = (await me.list("en", id as ConversationId)).find((one) => one.id === id);
			return calling.last() !== before && chat?.running !== true;
		}, `the answer in ${id}`);
		assert.match((await card()) ?? "", /data-state="closed"/);
	});
}
