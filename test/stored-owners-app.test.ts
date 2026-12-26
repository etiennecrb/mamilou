// The app started on what an older version stored (`owners.sql`): its pages show each person the connectors, the modes
// and the reviews that version showed them, and each call of the model gets the answer it gave, as `owners-seen.json`
// has them. What changes in the rows is `stored-owners.test.ts`'s. The clock is at the moment that version stopped.
import "./instance.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fakeClock } from "./fake-clock.ts";
import { rowsOf } from "./older-database.ts";

process.env.TZ = "Europe/Paris";
process.env.OWNER_EMAIL = "alex@localhost";
process.env.GOOGLE_MAPS_EMBED_KEY = "made-up";
process.env.CONNECTOR_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.APP_URL = "http://127.0.0.1:8765";

const { openAgent } = await import("../src/agent/agent.ts");
const { devCliquet } = await import("../src/agent/dev-apps.ts");
const { devSignInFetch } = await import("../src/agent/dev-mcp.ts");
const { ALEX, called, callingWhatIsAsked, NOA, SAM, shownTo } = await import("./owners-seen.ts");

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

test("everyone finds the connectors, the modes and the reviews they had, and every call is held, run or refused as it was", async () => {
	const path = join(process.env.DATA_DIR ?? "", "app.sqlite");
	const db = new DatabaseSync(path);
	db.exec(read("./owners.sql"));
	db.close();
	const catalog = rowsOf(path).documents?.find((row) => row.kind === "connectors.catalog")?.id;
	const stored = rowsOf(path).document_revisions?.find((row) => row.document_id === catalog)?.content;
	const reviews = Object.keys(JSON.parse(stored as string).reviews);

	const calling = callingWhatIsAsked();
	const agent = await openAgent(
		fakeClock(Date.parse("2026-12-14T09:01:00Z")),
		calling.built,
		undefined,
		devCliquet(),
		devSignInFetch(process.env.APP_URL ?? ""),
	);
	try {
		const before = JSON.parse(read("./owners-seen.json"));
		const shown: Record<string, unknown> = {};
		for (const person of [ALEX, SAM, NOA] as string[]) {
			shown[person] = await shownTo(agent, person, reviews);
		}
		assert.deepEqual(JSON.parse(JSON.stringify(shown)), before.shown);
		assert.deepEqual(await called(agent, calling), before.given);
	} finally {
		await agent.close();
	}
});
