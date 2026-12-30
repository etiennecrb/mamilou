// The lists of apps Mamilou keeps: the family's and each person's, as the service last gave them, cleaned, and marked
// as out of date while it can't be read; what a person hides, shares or takes back; and the Apps page that shows them.
import "./instance.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRegistry, defineDoc, Harness, type JsonObject } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { CallToolResult } from "@earendil-works/pi-mcp";
import { context } from "../src/agent/agent.ts";
import { buildModels } from "../src/agent/build-models.ts";
import { fauxApps } from "../src/agent/dev-apps.ts";
import { AppsDoc, viewFor } from "../src/extensions/cliquet-apps/apps-model.ts";
import { AppsError, reachedOf } from "../src/extensions/cliquet-apps/apps-reach.ts";
import { CliquetError } from "../src/extensions/cliquet-apps/cliquet.ts";
import { FAMILY_CALLER } from "../src/extensions/cliquet-apps/cliquet-accounts.ts";
import { CliquetPeople } from "../src/extensions/cliquet-apps/cliquet-people.ts";
import { createApp } from "../src/server/app.tsx";
import {
	appsOver,
	conversationsOf,
	family,
	LEO,
	listedApp,
	loginOf,
	OWNER,
	openApps,
	promptOf,
	screensOf,
	ZOE,
} from "./apps-fixture.ts";

test("the list the service gives is kept cleaned: a name that is not owner/name and a draft are dropped, the account's own marked, and each word cut to a line", () => {
	const result: CallToolResult = {
		content: [{ type: "text", text: "…" }],
		structuredContent: {
			apps: [
				{
					app: "family/shopping",
					owner: "family",
					description: "What to buy.​\nTicked once bought.",
					roles: ["member"],
					published: true,
					changed: false,
					page: "https://cliquet.example/family/shopping",
				},
				{ app: "not an app", owner: "x", description: "dropped" },
				{ app: "family/draft", owner: "family", description: "Never published.", roles: null, published: false },
				{
					app: "marie/chores",
					owner: "marie",
					description: "x".repeat(400),
					roles: ["parent"],
					groups: ["family-group"],
					page: "javascript:x",
				},
			],
			waiting: [{ app: "marie/recipes", owner: "marie", role: "reader" }],
		},
	};
	const listed = reachedOf(result);
	assert.deepEqual(
		listed?.map((row) => row.app),
		["family/shopping", "marie/chores"],
		"nor is a share that waits read: nothing here makes one",
	);
	assert.equal(listed?.[0]?.description, "What to buy. Ticked once bought.");
	assert.match(listed?.[1]?.description ?? "", /^x{300}…$/);
	assert.ok(
		listed?.every((row) => !("page" in row)),
		"no web page is kept: there is nothing to open in the service",
	);
	assert.equal(listed?.[0]?.own, true, "the service says whether an app is published only of the account's own");
	assert.equal(listed?.[1]?.own, undefined);
	assert.deepEqual(
		listed?.map((row) => row.groups),
		[[], ["family-group"]],
		"each app comes with the groups it is reached through, the account's own through none",
	);
	assert.equal(reachedOf({ ...result, isError: true }), undefined);
});

test("the apps kept before each person had their own move to the family's list, and what was hidden stays hidden for each until they change it", async () => {
	// As version 1 stored it: one list, the family's account's, its waiting shares, and what the family hid.
	const old: JsonObject = {
		apps: [
			{ app: "family/shopping", owner: "family", description: "What to buy.", roles: ["member"], own: true },
			{ app: "family/old-chores", owner: "family", description: "Hidden.", roles: [] },
		],
		waiting: [{ app: "marie/recipes", owner: "marie", role: "reader" }],
		hidden: ["family/old-chores"],
		renderers: { "ui://cliquet/screen.html": { sha: "0".repeat(64), size: 1, at: 1 } },
	};
	const migrated = AppsDoc.definition.migrate?.(structuredClone(old), 1);
	assert.deepEqual(migrated, {
		family: old.apps,
		people: {},
		hidden: {},
		hiddenBefore: ["family/old-chores"],
		renderers: old.renderers,
	});
	assert.ok(migrated);
	// Each person sees the family's list, without what was hidden, until they hide or show an app themselves.
	assert.deepEqual(viewFor(migrated, OWNER).hidden, ["family/old-chores"]);
	assert.deepEqual(viewFor(migrated, ZOE).hidden, ["family/old-chores"]);
	assert.deepEqual(viewFor({ ...migrated, hidden: { [ZOE]: [] } }, ZOE).hidden, [], "hers, once she changes it");
	assert.doesNotMatch(promptOf(migrated, { person: ZOE, sharesMade: false }), /old-chores/);
	assert.match(promptOf(migrated, { person: ZOE, sharesMade: false }), /^- family\/shopping: What to buy\.$/m);
	// Nor in a shared conversation, where nobody's own hidden apps apply.
	assert.doesNotMatch(promptOf(migrated), /old-chores/, "hidden for everyone stays hidden there too");
	assert.match(promptOf(migrated), /^- family\/shopping: What to buy\.$/m);
	assert.deepEqual(
		AppsDoc.definition.migrate?.({}, 1),
		{ family: [], people: {}, hidden: {} },
		"an empty list stays empty",
	);

	// And as the Harness opens a list version 1 stored.
	const dir = mkdtempSync(join(tmpdir(), "mamilou-apps-doc-"));
	const open = async () =>
		Harness.open(
			await openNodeSqliteStorage(join(dir, "app.sqlite")),
			{ models: buildModels().models, registry: createRegistry() },
			context,
		);
	const first = await open();
	const AppsV1 = defineDoc<JsonObject>({
		kind: "cliquet-apps.lists",
		version: 1,
		scope: "session",
		initial: () => ({}),
		checkpointWhen: () => true,
	});
	await first.commit(async (tx) => {
		Object.assign(await tx.doc(AppsV1), structuredClone(old));
	}, context);
	await first.close(context);
	const second = await open();
	try {
		assert.deepEqual(await second.snapshot(AppsDoc, context), migrated);
	} finally {
		await second.close(context);
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the Apps page lists its viewer's apps and the family's; they share their own, and hide any for themselves alone", async () => {
	fauxApps.reset();
	const agent = await openApps();
	const app = createApp(agent);
	const get = async (path: string) => (await app.fetch(new Request(`http://localhost${path}`))).text();
	const answerTo = (path: string, body: Record<string, string>) =>
		app.fetch(
			new Request(`http://localhost${path}`, {
				method: "POST",
				headers: { "hx-request": "true" },
				body: new URLSearchParams(body),
			}),
		);
	const post = async (path: string, body: Record<string, string>) => (await answerTo(path, body)).text();
	try {
		const page = await get("/apps");
		assert.match(page, /<a href="\/apps" aria-current="page">/, "its row in the sidebar");
		assert.match(page, /href="\/apps\/family\/shopping"/);
		assert.match(page, /The shopping list: what to buy, ticked once bought\./);
		assert.doesNotMatch(page, /apps-others|apps-waiting|>Accept</, "nothing here shares an app with one person");
		assert.doesNotMatch(page, /New app/i, "there is no New app: Mamilou makes them");
		assert.match(page, /id="app-delete-dialog"/);
		assert.match(page, /<h2 id="apps-family" class="text-sm font-medium">The family’s<\/h2>/);
		assert.doesNotMatch(page, /id="apps-mine"/, "nothing of their own yet");

		const accepting = await app.fetch(
			new Request("http://localhost/apps/shares", {
				method: "POST",
				headers: { "hx-request": "true" },
				body: new URLSearchParams({ app: "marie/recipes" }),
			}),
		);
		assert.equal(accepting.status, 404, "no share is accepted here");
		assert.equal(
			fauxApps.callers.findLast((call) => call.tool === "accept_share"),
			undefined,
		);

		const hidden = await post("/apps/hide", { app: "family/shopping", hidden: "on" });
		assert.match(hidden, /Hidden from Mamilou \(1\)/);
		assert.deepEqual((await agent.as(OWNER).apps.kept()).hidden, ["family/shopping"], "hidden from them");
		assert.deepEqual((await agent.as(ZOE).apps.kept()).hidden, [], "and only from them");
		await post("/apps/hide", { app: "family/shopping", hidden: "off" });
		assert.deepEqual((await agent.as(OWNER).apps.kept()).hidden, []);

		// Their own app, as their own conversation makes it: theirs alone, until they share it from its menu.
		const diary = `${await loginOf(agent, OWNER)}/diary`;
		fauxApps.add(diary, { description: "My days.", roles: [], items: [] });
		const mine = await get("/apps");
		assert.match(mine, /<h2 id="apps-mine" class="text-sm font-medium">Mine<\/h2>/);
		assert.match(mine, new RegExp(`id="app-${diary.replace("/", "--")}">.*?Only you</span>`, "s"));
		assert.match(mine, /hx-post="\/apps\/share"[^>]*hx-confirm="Share Diary with the family\?"/);
		// One of several roles goes to the family, and its dialog says which.
		fauxApps.add(diary.replace("diary", "budget"), { description: "", roles: ["owner", "member"], items: [] });
		assert.match(await get("/apps"), /can use it and its data as “member”, one of its roles\./);
		const shared = await post("/apps/share", { app: diary });
		assert.match(
			shared,
			new RegExp(`id="app-${diary.replace("/", "--")}">.*?</svg>Shared with the family</span>`, "s"),
		);
		assert.ok(
			(await agent.as(ZOE).apps.list())?.view.family.some((row) => row.app === diary),
			"the family has it",
		);
		const unshared = await post("/apps/unshare", { app: diary });
		assert.match(unshared, new RegExp(`id="app-${diary.replace("/", "--")}">.*?Only you</span>`, "s"));
		// Refused, the answer is why alone: the page says it in a toast, or in the dialog that asks for the app's name.
		for (const [path, body, why] of [
			["/apps/share", { app: "family/shopping" }, "Only your own apps can be shared with the family here."],
			[
				"/apps/delete",
				{ app: "marie/recipes", confirm: "recipes" },
				"Only your own apps and the family’s can be deleted here: hide one someone else made instead.",
			],
			[
				"/apps/delete",
				{ app: "family/shopping", confirm: "nope" },
				"That isn't the app's name, shopping: nothing was deleted.",
			],
		] as const) {
			const refused = await answerTo(path, body);
			assert.deepEqual([refused.status, refused.headers.get("app-reason"), await refused.text()], [409, "1", why]);
		}
		const deleted = await post("/apps/delete", { app: "family/shopping", confirm: "shopping" });
		assert.doesNotMatch(deleted, /href="\/apps\/family\/shopping"/);
		assert.deepEqual(fauxApps.calls.findLast((call) => call.tool === "delete_app")?.args, {
			app: "family/shopping",
			confirm: "shopping",
		});
	} finally {
		await agent.close();
	}
});

test("an app the model deleted is hidden no more, named whole or by its name alone, so a new one of its name shows", async () => {
	const { service } = screensOf(() => []);
	for (const [shared, deleted] of [
		[true, "family/plan"],
		[false, "zoe-a/plan"],
	] as const) {
		for (const app of ["plan", deleted]) {
			const apps = appsOver({
				service,
				...conversationsOf(ZOE, shared),
				accounts: { mayBuild: async () => true, loginOf: async () => "zoe-a" } as never,
			});
			for (const hidden of [deleted, "leo/plan"]) {
				await apps.hide(ZOE, hidden, true);
			}
			await apps.hooks().settled?.("delete_app", { app, confirm: "plan" }, { content: [] }, 1 as never);
			assert.deepEqual((await apps.kept()).hidden[ZOE], ["leo/plan"], `${app}, of ${shared ? "the family" : "hers"}`);
		}
	}
});

test("sharing an app, or taking it back, says why Cliquet refused, and that the apps can't be reached for anything else", async (t) => {
	t.mock.method(console, "error", () => {});
	const own = { app: "zoe-a/plan", owner: "zoe-a", published: true, description: "", roles: [], groups: [] };
	const reasonFor = async (failure: Error) => {
		const fails = async () => {
			throw failure;
		};
		const apps = appsOver({
			service: screensOf(() => [own]).service,
			accounts: {
				loginOf: async () => "zoe-a",
				familyShares: async () => [],
				shareWithFamily: fails,
				unshareFromFamily: fails,
			} as never,
		});
		const told: unknown[] = [];
		for (const change of [apps.share(ZOE, own.app), apps.unshare(ZOE, own.app)]) {
			await change.catch((error) => told.push(error instanceof AppsError ? [error.reason, error.text] : error));
		}
		assert.deepEqual(told[0], told[1], "said the same both ways");
		return told[0];
	};
	const refusal = new CliquetError(409, "zoe-a/plan needs a role: name one of parent and child.");
	assert.deepEqual(await reasonFor(refusal), ["refused", refusal.message], "in Cliquet's own words");
	for (const failure of [
		new TypeError("fetch failed"),
		new DOMException("The operation was aborted due to timeout", "TimeoutError"),
		new CliquetError(502, "Cliquet answered 502"),
	]) {
		assert.deepEqual(await reasonFor(failure), ["unreachable", undefined], failure.message);
	}
});

test("the lists keep 100 apps, and one past them is still known to be the family's, and published", async () => {
	const listed = Array.from({ length: 101 }, (_, index) => ({
		...listedApp(`family/app-${index}`, ["member"]),
		published: true,
	}));
	const { service } = screensOf(() => listed);
	const code = "builder.publish('More.')";
	for (const shared of [true, false]) {
		const apps = appsOver({ service, ...conversationsOf(ZOE, shared) });
		await apps.refresh();
		assert.equal((await apps.kept()).family.length, 100);
		const args = { app: "family/app-100", code };
		assert.deepEqual(await apps.callerOf(1 as never, "build_app", args), FAMILY_CALLER, "the family's, to build");
		assert.equal(
			await apps.asksWhen(family("build_app"))?.because(args, 1 as never, context),
			"approvalBecauseNewVersion",
			"a new version of it asks first",
		);
	}
});

test("the family's account's apps are shared with its group once, under each role the group lacks, as the group says", async () => {
	const own = (app: string, roles: string[]) => ({ ...listedApp(app, roles), published: true, groups: [] });
	const ready = [
		own("family/shopping", ["member"]),
		own("family/allowance", ["parent", "child"]),
		own("family/board", []),
	];
	let listed = [...ready, { ...own("family/diary", []), problem: "It isn't ready yet." }];
	const { service } = screensOf(() => listed);
	const group: { app: string; owner: string; role: string | null }[] = [
		{ app: "family/allowance", owner: "family", role: "child" },
	];
	const sent: unknown[] = [];
	const apps = appsOver({
		service,
		accounts: {
			familyShares: async () => group,
			shareWithFamily: async (owner: string, name: string, role?: string) => {
				sent.push([name, role]);
				group.push({ app: `${owner}/${name}`, owner, role: role ?? null });
			},
		} as never,
	});
	await apps.refresh();
	assert.deepEqual(
		sent,
		[
			["shopping", "member"],
			["allowance", "parent"],
			["board", undefined],
		],
		"but the one whose roles are not told yet",
	);
	await apps.refresh();
	assert.equal(sent.length, 3, "read again, nothing is left to share");
	listed = [...ready, own("family/diary", ["reader"])];
	await apps.refresh();
	assert.deepEqual(sent.slice(3), [["diary", "reader"]], "once they are told");
});

test("an error the service answered for the apps someone reaches is not kept as having none", async () => {
	let listed: ReturnType<typeof listedApp>[] | undefined;
	const { service, shown } = screensOf(() => listed);
	const apps = appsOver({ service });
	await apps.screen({ app: "family/plan" }, ZOE);
	assert.equal(shown.at(-1)?.role, undefined, "it cannot be told");
	listed = [listedApp("family/plan", ["member", "owner"])];
	await apps.screen({ app: "family/plan" }, ZOE);
	assert.equal(shown.at(-1)?.role, "member", "the next screen asks again");
});

test("the list kept says it may be out of date for as long as the last read of it failed", async () => {
	let down = true;
	const endpoint = {
		tools: [],
		direct: {
			call: async () => {
				if (down) {
					throw new Error("unreachable");
				}
				return { content: [], structuredContent: { apps: [], waiting: [] } };
			},
			read: async () => ({ contents: [] }),
			list: async () => [],
		},
	};
	const apps = appsOver({ service: () => endpoint });
	assert.equal(apps.reachable(), true, "until a read fails, nothing says otherwise");
	assert.equal(await apps.refresh(), undefined);
	assert.equal(apps.reachable(), false, "so a page drawn from the kept list says so, its stream too");
	down = false;
	assert.ok(await apps.refresh());
	assert.equal(apps.reachable(), true);
});

test("while the service is not installed, as one that could not be listed since the start, the lists kept say they may be out of date", async () => {
	const apps = appsOver({ service: () => undefined, accounts: { loginOf: async () => "zoe" } as never });
	assert.equal(await apps.refresh(), undefined);
	assert.equal(apps.reachable(), false, "the family's list was not read");
	assert.equal(await apps.refreshPerson(ZOE), undefined);
	assert.equal(apps.reachable(ZOE), false, "nor was theirs");
});

test("a read of the list that waited for another goes to the service as installed when its turn comes", async () => {
	/** The service as one listing installed it: `closed` once the next replaced it. */
	const installed = () => {
		const one = { closed: false, reads: 0 };
		const endpoint = {
			tools: [],
			direct: {
				call: async () => {
					if (one.closed) {
						throw new Error("The family-apps MCP server is closed.");
					}
					one.reads += 1;
					await new Promise((resolve) => setTimeout(resolve, 5));
					return { content: [], structuredContent: { apps: [], waiting: [] } };
				},
				read: async () => ({ contents: [] }),
				list: async () => [],
			},
		};
		return { one, endpoint };
	};
	const before = installed();
	const after = installed();
	let endpoint = before.endpoint;
	const apps = appsOver({ service: () => endpoint });
	const first = apps.refresh();
	const second = apps.refresh();
	// Its tools are listed anew meanwhile: the one before is closed once its calls are done.
	endpoint = after.endpoint;
	assert.ok(await first);
	before.one.closed = true;
	assert.ok(await second, "the second read is not made on the one just closed");
	assert.deepEqual([before.one.reads, after.one.reads], [1, 1]);
	assert.equal(apps.reachable(), true);
});

test("each person's list is kept apart, and when a read of it fails they still see it as kept, told it may be out of date", async () => {
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	let down = false;
	const shopping = { app: "family/shopping", owner: "family" };
	const diary = { app: "zoe-1/diary", owner: "zoe-1", description: "Her days.", published: true };
	const endpoint = {
		tools: [],
		direct: {
			// The family's account's own connection has no key; a person's has theirs.
			call: async (_name: string, _args: unknown, key?: unknown) => {
				if (down) {
					throw new Error("unreachable");
				}
				const apps =
					key === undefined ? [{ ...shopping, published: true }] : [diary, { ...shopping, groups: ["family-group"] }];
				return { content: [], structuredContent: { apps, waiting: [] } };
			},
			read: async () => ({ contents: [] }),
			list: async () => [],
		},
	};
	try {
		const apps = appsOver({
			harness,
			service: () => endpoint,
			accounts: {
				loginOf: async (email: string) => (email === ZOE ? "zoe-1" : "leo-1"),
				familyShares: async () => [{ app: "family/shopping", owner: "family", role: null }],
			} as never,
		});
		// Her account as kept once the service made it: a list is kept only for the account it was read as.
		await harness.commit(async (tx) => {
			(await tx.doc(CliquetPeople)).people[ZOE] = { account: { login: "zoe-1", email: ZOE, made: true } };
		}, context);
		await apps.refresh();
		await apps.refreshPerson(ZOE);
		const hers = await apps.view(ZOE);
		assert.deepEqual(
			hers.own.map((row) => [row.app, row.shared]),
			[["zoe-1/diary", undefined]],
			"hers alone",
		);
		assert.deepEqual(
			hers.family.map((row) => row.app),
			["family/shopping"],
		);
		assert.deepEqual((await apps.view(LEO)).own, [], "his list holds nothing of hers");

		down = true;
		assert.equal(await apps.refreshPerson(ZOE), undefined);
		assert.equal(apps.reachable(ZOE), false, "her page says the list may be out of date");
		assert.equal(apps.reachable(LEO), true, "his says nothing: his last read did not fail");
		assert.deepEqual(await apps.view(ZOE), hers, "she still sees her apps as kept");
	} finally {
		await harness.close(context);
	}
});

test("a shared app is shared again under a new role only while its owner still shares it, and a share that fails is tried again", async (t) => {
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	t.mock.method(console, "error", () => {});
	const diary = { app: "zoe-1/diary", owner: "zoe-1", published: true, roles: ["parent", "child"] };
	const whole = { app: "zoe-1/diary", owner: "zoe-1", role: null as string | null };
	let shares = [whole];
	let failing = true;
	/** What a description of the app waits for, once asked for: the owner acts meanwhile. */
	let meanwhile = async () => {};
	const sent: string[] = [];
	let familyReads = 0;
	const endpoint = {
		tools: [],
		direct: {
			call: async (name: string, _args: unknown, key?: unknown) => {
				if (name === "describe_app") {
					await meanwhile();
					return { content: [], structuredContent: { functions: [], views: [] } };
				}
				// The family's account's own connection has no key.
				familyReads += key === undefined ? 1 : 0;
				return { content: [], structuredContent: { apps: key === undefined ? [] : [diary], waiting: [] } };
			},
			read: async () => ({ contents: [] }),
			list: async () => [],
		},
	};
	try {
		const apps = appsOver({
			harness,
			service: () => endpoint,
			accounts: {
				loginOf: async () => "zoe-1",
				sharesMade: async () => false,
				familyShares: async () => shares,
				shareWithFamily: async (_owner: string, name: string, role: string) => {
					sent.push(`share ${name} as ${role}`);
					if (failing) {
						throw new Error("unreachable");
					}
					shares = [...shares, { app: "zoe-1/diary", owner: "zoe-1", role }];
				},
				unshareFromFamily: async () => {
					sent.push("unshare");
					shares = [];
				},
			} as never,
		});
		await harness.commit(async (tx) => {
			(await tx.doc(CliquetPeople)).people[ZOE] = { account: { login: "zoe-1", email: ZOE, made: true } };
		}, context);
		assert.equal((await apps.refreshPerson(ZOE))?.own.length, 1, "her list is read all the same");
		assert.equal(apps.reachable(ZOE), true);

		let stopped: Promise<void> | undefined;
		meanwhile = async () => {
			meanwhile = async () => {};
			stopped = apps.unshare(ZOE, "zoe-1/diary");
			while (shares.length > 0) {
				await new Promise((resolve) => setTimeout(resolve, 1));
			}
		};
		failing = false;
		await apps.refreshPerson(ZOE);
		await stopped;
		assert.deepEqual(sent, ["share diary as child", "unshare"], "not again once she stopped");

		shares = [whole];
		const before = familyReads;
		await apps.refreshPerson(ZOE);
		await apps.refreshPerson(ZOE);
		assert.deepEqual(sent.slice(2), ["share diary as child"], "tried again, then once it is right no more");
		assert.equal(familyReads - before, 1, "and the family's list, which has another role in it now, is read again");
	} finally {
		await harness.close(context);
	}
});

test("a read of the list asked while another runs waits for the next one, which sees the change made meanwhile", async () => {
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	const chores = { app: "family/chores", owner: "family", published: true };
	let apps = [chores];
	let release: () => void = () => undefined;
	let reads = 0;
	const endpoint = {
		tools: [],
		direct: {
			call: async () => {
				reads += 1;
				const answer = { content: [], structuredContent: { apps, waiting: [] } };
				if (reads === 1) {
					await new Promise<void>((resolve) => {
						release = resolve;
					});
				}
				return answer;
			},
			read: async () => ({ contents: [] }),
			list: async () => [],
		},
	};
	try {
		const family = appsOver({ harness, service: () => endpoint });
		const first = family.refresh();
		await new Promise((resolve) => setTimeout(resolve, 10));
		// The app is deleted while the first read runs: a read asked now must not answer the list from before.
		apps = [];
		const after = family.refresh();
		const alsoAfter = family.refresh();
		release();
		assert.equal((await first)?.length, 1);
		assert.deepEqual(await after, []);
		assert.equal(await alsoAfter, await after, "those who came meanwhile share one read");
		assert.equal(reads, 2);
		assert.deepEqual((await family.kept()).family, [], "the list kept is the last read");
	} finally {
		await harness.close(context);
	}
});
