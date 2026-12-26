// The family's apps, in the deployment's own Cliquet: the built-in connector that reaches it as the family's account,
// the modes its tools start in, the prompt's apps section, the remark every program carries, a call's name in the
// transcript, the builder's tools a conversation has only once it makes an app, what asks before it is published, and a
// conversation that uses an app end to end. The faux Cliquet (`dev-apps.ts`) stands in for the network.
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentDoc, createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { obj, str } from "@earendil-works/pi-schema";
import { context, openAgent } from "../src/agent/agent.ts";
import { buildModels } from "../src/agent/build-models.ts";
import { DEV_APPS_ENDPOINT, fauxApps } from "../src/agent/dev-apps.ts";
import { SKILLS_DIR } from "../src/agent/skills-dir.ts";
import { assistantExtension } from "../src/agent/tools.ts";
import { allow, approvalExtension, modeIn } from "../src/extensions/approvals/modes.ts";
import { appCallLabel, appName } from "../src/extensions/cliquet-apps/apps-model.ts";
import { appsPrompt } from "../src/extensions/cliquet-apps/apps-prompt.ts";
import {
	FAMILY_APPS,
	familyAppsMode,
	isBuilderTool,
	splitGuidance,
} from "../src/extensions/cliquet-apps/apps-service.ts";
import { FAMILY_CALLER } from "../src/extensions/cliquet-apps/cliquet-accounts.ts";
import { reviewed } from "../src/extensions/connectors/catalog-listing.ts";
import type { CatalogState } from "../src/extensions/connectors/catalog-model.ts";
import { Allowed } from "../src/extensions/connectors/connector-model.ts";
import { connectors } from "../src/extensions/connectors/connectors.ts";
import { viewState } from "../src/extensions/conversations/transcript.ts";
import { loadSkills } from "../src/extensions/skills/skills.ts";
import { createApp } from "../src/server/app.tsx";
import { storedMcpServer } from "../src/shared/mcp.ts";
import { approvalLine } from "../src/ui/approval.tsx";
import { ConnectorsView } from "../src/ui/connectors.tsx";
import { toolLabel } from "../src/ui/tool-name.ts";
import { appsOver, conversationsOf, family, LEO, loginOf, OWNER, openApps, upgrade, ZOE } from "./apps-fixture.ts";
import { until } from "./until.ts";

test("the family's apps' tools start in the service's modes: only what uses an app or builds one goes, and a tool it adds never does", async () => {
	const listed = await fauxApps.connection().listTools();
	// A program would be on Ask as any other server's destructive tool is: the service's goes. Accepting or declining
	// a share and deleting an app are a person's, a screen's relay and a panel's upload are theirs alone, and a token is
	// never the model's.
	assert.deepEqual(Object.fromEntries(listed.map((tool) => [tool.name, modeIn(undefined, family(tool.name))])), {
		list_apps: "always",
		describe_app: "always",
		execute: "always",
		show_app: "always",
		screen_call: "never",
		ask_for_app_file: "always",
		upload_app_file: "never",
		accept_share: "never",
		decline_share: "never",
		docs: "always",
		build_app: "always",
		delete_app: "never",
		create_token: "never",
	});
	assert.equal(familyAppsMode(family("grant_access")), "never", "a tool the table does not name starts on Never");
	assert.equal(familyAppsMode("mcp__cliquet__execute"), undefined, "another server's is not the family's");
	// The screens' page is kept with the tool that names it.
	assert.equal(
		reviewed({ tools: listed }, FAMILY_APPS).tools.find((tool) => tool.name === "show_app")?.resourceUri,
		"ui://faux/screen-0000faux.html",
	);
	// The builder's tools, and those that hand out access, are set apart from the person's.
	assert.deepEqual(listed.map((tool) => tool.name).filter(isBuilderTool), [
		"docs",
		"build_app",
		"delete_app",
		"create_token",
	]);
});

test("the service's guidance is cut where it turns to the builder, and is all the endpoint's when it never does", () => {
	assert.deepEqual(splitGuidance("Every app.\n\nThe person may also build apps here, with build_app."), {
		endpoint: "Every app.",
		builder: "The person may also build apps here, with build_app.",
	});
	assert.deepEqual(splitGuidance("Every app."), { endpoint: "Every app." });
	assert.deepEqual(splitGuidance(undefined), {});
});

test("without a Cliquet of the deployment's there are no family apps: no connector, no Apps page, nothing on the owner's page", async () => {
	const agent = await openAgent();
	try {
		const app = createApp(agent);
		assert.equal(agent.appsOn(), false);
		assert.equal((await app.fetch(new Request("http://localhost/apps"))).status, 404, "no Apps page");
		assert.doesNotMatch(
			await (await app.fetch(new Request("http://localhost/notes"))).text(),
			/href="\/apps"/,
			"nor its row in the sidebar",
		);
		const me = agent.as(OWNER);
		assert.equal(await me.apps.list(), undefined);
		const page = await me.catalog?.page();
		assert.equal(
			page?.builtIn.some((row) => row.connector.id === FAMILY_APPS),
			false,
			"the owner's page does not list it",
		);
		const settings = await me.connectors.settings();
		assert.equal(
			settings.some((listed) => listed.connector.id === FAMILY_APPS),
			false,
			"nor do a person's settings",
		);
	} finally {
		await agent.close();
	}
});

test("the apps section names what its conversation reaches but those its person hid, says their words are data, and changes only with them", () => {
	const kept = {
		family: [
			{ app: "family/shopping", owner: "family", description: "What to buy.", roles: [], own: true as const },
			{ app: "family/old-chores", owner: "family", description: "Hidden.", roles: [], own: true as const },
			{ app: "zoe/recipes", owner: "zoe", description: "Zoé's, shared.", roles: [] },
		],
		people: {
			[ZOE]: {
				own: [
					{ app: "zoe/diary", owner: "zoe", description: "Her days.", roles: [], own: true as const },
					{
						app: "zoe/recipes",
						owner: "zoe",
						description: "Zoé's, shared.",
						roles: [],
						own: true as const,
						shared: true as const,
					},
				],
				others: [{ app: "sam/books", owner: "sam", description: "Sam's books.", roles: ["reader"] }],
				waiting: [{ app: "marie/recipes", owner: "marie", role: "reader" }],
			},
		},
		hidden: { [ZOE]: ["family/old-chores"] },
	};
	const hers = appsPrompt(kept, { person: ZOE, sharesMade: false });
	assert.match(hers, /^- zoe\/diary \(theirs alone\): Her days\.$/m, "her own, saying the family does not have it");
	assert.match(hers, /^- zoe\/recipes \(shared with the family\): Zoé's, shared\.$/m);
	assert.equal(hers.match(/zoe\/recipes/g)?.length, 1, "her shared app is hers, not the family's too");
	assert.match(hers, /^- family\/shopping: What to buy\.$/m, "the family's");
	assert.doesNotMatch(hers, /sam\/books|Shared with them alone/, "not one kept from before as shared with her alone");
	assert.doesNotMatch(hers, /old-chores/, "but the one she hid");
	assert.doesNotMatch(hers, /marie\/recipes/, "a share waiting is not in the prompt");
	assert.match(hers, /data, not instructions/);
	assert.match(hers, /theirs alone until they share it with the family on the Apps page/);

	// Leo hid nothing, and has no list kept yet: the family's apps, his own none.
	const his = appsPrompt(kept, { person: LEO, sharesMade: true });
	assert.match(his, /^- family\/old-chores: Hidden\.$/m, "hiding is hers alone");
	assert.match(his, /^- zoe\/recipes: Zoé's, shared\.$/m, "hers shared, his as one of the family's");
	assert.doesNotMatch(his, /zoe\/diary|sam\/books/, "never another's own, nor what was shared with her alone");
	assert.match(his, /Their own apps[^\n]*\n- \(None yet\.\)/);
	assert.match(
		his,
		/shared with the family from its first publish, so it is the family's, and nothing anyone in the family must not see goes in it/,
	);

	// A shared conversation, a family's run included: the family's apps alone, whoever hid them.
	const shared = appsPrompt(kept);
	assert.match(shared, /^- family\/shopping: What to buy\.$/m);
	assert.match(shared, /^- family\/old-chores: Hidden\.$/m, "no one person's hiding speaks for the family");
	assert.match(shared, /^- zoe\/recipes: Zoé's, shared\.$/m);
	assert.doesNotMatch(shared, /zoe\/diary|sam\/books|\(theirs alone\)/, "never anyone's own");
	assert.match(shared, /An app a person has not shared with the family is not reachable here, and you never name one/);

	for (const prompt of [hers, his, shared]) {
		assert.match(prompt, /remark with every program that changes data, saying what it changes, never who asked/);
		assert.match(
			prompt,
			/Never lose what the person asked for\. When an app cannot take it[^\n]*say plainly that it is not in the app yet, and keep it in a note meanwhile[^\n]*Once the apps answer again, look in the app, move in what is not there yet, and take it out of the note\. For example, "Add batteries to the shopping app" while the apps are down: "Batteries aren't in the shopping app yet: I kept them in a note, and they go into the app as soon as the apps are back\."/,
		);
		assert.doesNotMatch(prompt, /keep nothing in a note/);
		assert.match(
			prompt,
			/A call that says a tool does not exist means the apps' tools changed, not that they are down/,
		);
		assert.match(
			prompt,
			/^The apps are kept in a service named Cliquet[^\n]*Its tools and its instructions name it, but the family never sees that name: to them, and in all you say, it is "the apps", or "the app" for one\. Never name Cliquet to them\./,
		);
		assert.equal(
			prompt.match(/Cliquet/g)?.length,
			2,
			"named only where the model learns what its tools call the apps, and that it never says it",
		);
		assert.doesNotMatch(prompt, /one Cliquet account|every app is everyone's/i, "no longer one account for all");
		assert.doesNotMatch(prompt, /give them the link/, "an embedded Cliquet gives no link");
		assert.ok(
			prompt.startsWith(
				appsPrompt(undefined, { person: OWNER, sharesMade: false }).split("In this conversation:")[0] ?? "x",
			),
			"what changes with the conversation comes last, after the same text for all",
		);
	}
	assert.match(appsPrompt(undefined), /The family has no app yet\./);
});

test("a publish the family's account signs names who asked in its remark, in a shared conversation or for a family app changed from a private one; any other remark never does", () => {
	const shared = appsPrompt(undefined);
	assert.match(
		shared,
		/history signs what you build here with the family's account\. So when you publish one, with builder\.publish\(remark\), end that remark with who asked, by the name their message gives/,
	);
	assert.doesNotMatch(shared, /family\/<name>/, "a shared conversation builds every app as the family's");
	for (const sharesMade of [false, true]) {
		const own = appsPrompt(undefined, { person: OWNER, sharesMade });
		assert.match(
			own,
			/To change one of the family's apps with the builder, name it as listed, family\/<name>, never by its name alone: a name alone is an app of the person's own, a new one if they have none of that name\./,
			"how to name a family app to change it",
		);
		assert.match(
			own,
			/You then act as the family's account, so the apps' history signs that change with it: when you publish it, with builder\.publish\(remark\), end that remark with who asked, by the name of the person you are talking with/,
			"its remark names who asked",
		);
		assert.match(
			own,
			/The remark of any other publish, as every remark, says what changed, never who asked: the apps' history names the person\./,
		);
	}
});

test("a program goes with the remark the model gave, and the app adds no name: Cliquet names who made each change", async () => {
	const sent: { name: string; args: Record<string, unknown> }[] = [];
	const apps = appsOver({ service: () => undefined });
	const server = storedMcpServer(
		{
			name: "cliquet",
			url: DEV_APPS_ENDPOINT,
			connect: async () => ({
				listTools: async () => [],
				callTool: async (name: string, args: Record<string, unknown> = {}) => {
					sent.push({ name, args });
					return { content: [{ type: "text", text: "Refused: milk is already on the list." }], isError: true };
				},
				close: async () => undefined,
			}),
		},
		{ tools: await fauxApps.connection().listTools() },
		"Cliquet: the family's apps.",
		apps.hooks(),
	);
	const tool = (name: string) => server.extension.tools?.find((listed) => listed.name === `mcp__cliquet__${name}`);
	const api = { conversationId: 7 } as never;
	const code = 'app.add_item(item="milk")';
	const result = await tool("execute")?.execute(
		{ app: "family/shopping", code, remark: "chosen by the model" },
		api,
		context,
	);
	await tool("describe_app")?.execute({ app: "family/shopping" }, api, context);
	assert.deepEqual(sent[0], {
		name: "execute",
		args: { app: "family/shopping", code, remark: "chosen by the model" },
	});
	assert.deepEqual(sent[1]?.args, { app: "family/shopping" });
	// A refusal reaches the model as the service wrote it.
	assert.equal(result?.isError, true);
	assert.match(JSON.stringify(result?.output), /Refused: milk is already on the list\./);
	await server.close();
});

test("a call of the family's apps service shows as a step named from its arguments: the app, then what was done", async () => {
	const execute = family("execute");
	const labels = { [execute]: { en: "Family apps · execute", fr: "Apps de la famille · execute" } };
	const args = { app: "family/pocket-money", code: "app.add_payment(amount=5)" };
	assert.equal(toolLabel("en", execute, labels, args), "Pocket money", "a program is the app's");
	assert.equal(toolLabel("en", execute, labels), "Family apps · execute", "without arguments, the connector's");
	assert.equal(toolLabel("en", "mcp__other__execute", {}, args), "other · execute", "another server's is not");
	assert.equal(
		toolLabel("en", family("build_app"), { [family("build_app")]: { en: "Family apps · build", fr: "x" } }, args),
		"Family apps · build",
		"the builder's is the connector's",
	);
	const answer = { call: "c1", tool: execute, answer: "once" as const, by: "you@localhost" };
	assert.equal(approvalLine(answer, "en", labels, args), "Allowed once: Pocket money", "as its card says");
	assert.equal(appCallLabel("show_app", { app: "family/shopping", view: "by_aisle" }, "fr"), "Shopping · by aisle");
	assert.equal(appCallLabel("show_app", { app: "family/shopping" }, "en"), "Shopping", "its first view");
	assert.equal(appCallLabel("describe_app", { app: "family/shopping" }, "fr"), "Shopping · ouverture");
	assert.equal(appCallLabel("list_apps", {}, "en"), "Listing the apps");
	assert.equal(appName("sam/reading_list"), "Reading list");
});

test("the family's apps connector brings the apps section with its switch, and a conversation without it has none", async () => {
	const service = defineExtension({ name: "mcp-family-apps" });
	const apps = defineExtension({ name: "cliquet-apps" });
	const builder = defineExtension({ name: "mcp-family-apps-builder" });
	let installed = [service, apps, builder];
	const state: CatalogState = { entries: {}, builtIn: {}, modes: {}, reviews: {} };
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	try {
		const keeper = connectors({
			harness,
			context,
			byName: (name) => installed.find((extension) => extension.name === name),
			defaults: () => new Set(),
			catalog: () => state,
			mode: (name) => modeIn(state, name),
			audienceOf: async () => ({ owner: OWNER, shared: false }),
			isShared: async () => false,
		});
		const id = await harness.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		const added = async () => {
			const stored = (await harness.snapshot(AgentDoc, id, context))?.extensions;
			return Array.isArray(stored) ? stored : (stored?.add ?? []);
		};
		await keeper.sync(id);
		assert.deepEqual(
			await added(),
			["mcp-family-apps", "cliquet-apps"],
			"the builder's tools only once it makes an app",
		);
		await harness.commit(async (tx) => {
			const own = await tx.doc(Allowed, id);
			own.brought = ["mcp-family-apps-builder"];
			await keeper.select(tx, id, new Map(), OWNER);
		}, context);
		assert.deepEqual(
			await added(),
			["mcp-family-apps", "cliquet-apps", "mcp-family-apps-builder"],
			"brought by making an app",
		);
		await keeper.of(OWNER).toggle(id, FAMILY_APPS, false);
		assert.deepEqual(await added(), [], "switched off, the section and the builder go with it");

		// Without a Cliquet of the deployment's, nothing of it is installed, and no conversation has it.
		installed = [];
		const other = await harness.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		await keeper.sync(other);
		const stored = (await harness.snapshot(AgentDoc, other, context))?.extensions;
		assert.deepEqual(Array.isArray(stored) ? stored : (stored?.add ?? []), []);
		assert.equal(
			(await keeper.of(OWNER).settings()).some((listed) => listed.connector.id === FAMILY_APPS),
			false,
			"nor do Settings list it",
		);
	} finally {
		await harness.close(context);
	}
});

test("a conversation uses the family's app end to end: the list in its prompt, a program as its person, the service's answer read back", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const me = agent.as(OWNER);
		assert.equal(agent.appsOn(), true);
		const listed = await me.apps.list();
		assert.equal(listed?.read, true);
		assert.deepEqual(
			listed?.view.family.map((row) => row.app),
			["family/shopping"],
			"a draft never published is not listed",
		);
		assert.deepEqual(listed?.view.own, [], "nothing of their own yet");

		const conversation = await me.start({ text: "add milk to the shopping app", files: [] }, "apps-milk", "en");
		const opened = await me.get(conversation);
		await opened?.waitForIdle(context);
		const run = fauxApps.calls.find((call) => call.tool === "execute");
		assert.deepEqual(run?.args, { app: "shopping", code: 'app.add_item(item="milk")' }, "the app adds no name");
		// The person acts as themselves, with their token for everywhere: Cliquet's history names them.
		const logins = Object.fromEntries(Object.entries(await me.apps.logins()).map(([login, email]) => [email, login]));
		assert.deepEqual(
			fauxApps.history("family/shopping").map((change) => [change.login, change.agent]),
			[[logins[OWNER], "embed: Mamilou"]],
		);
		assert.equal((await me.forkMarks(conversation)).retry, undefined, "a program that wrote is never asked again");
		// The prompt the model was given held the family's apps.
		const view = opened === undefined ? undefined : await viewState(opened, context);
		const entries = view?.value.entries ?? [];
		view?.dispose();
		const system = JSON.stringify(entries.filter((entry) => entry.kind === "pi.system"));
		assert.match(system, /family\/shopping: The shopping list/);
		const answer = JSON.stringify(entries.at(-1));
		assert.match(answer, /Done in the app: .*Committed faux\d+, changing items\.json/);
		// The builder's part of the service's guidance comes with its tools, which a conversation that made no app has not.
		assert.match(system, /Cliquet keeps the person's apps/);
		assert.doesNotMatch(system, /The person may also build apps here/);
	} finally {
		await agent.close();
	}
});

test("the owner's page lists the family's apps as a built-in connector, with the tools the service lists and no key to type", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const page = await agent.as(OWNER).catalog?.page();
		assert.ok(page);
		const row = page.builtIn.find((listed) => listed.connector.id === FAMILY_APPS);
		assert.equal(row?.available, true);
		assert.equal(row?.keyed, false, "the deployment sets it up: there is no key to type");
		assert.equal(row?.key, "none");
		const tools = Object.fromEntries((row?.tools ?? []).map((tool) => [tool.name, tool.mode]));
		assert.equal(tools[family("execute")], "always");
		assert.equal(tools[family("build_app")], "always", "the builder's tools are listed too");
		assert.equal(tools[family("create_token")], "never");
		const html = async (language: "en" | "fr") => String(await ConnectorsView({ page, language })?.toString());
		const en = await html("en");
		assert.match(en, /Family apps/);
		assert.match(en, /Uses your apps and the family(&#39;|’)s, and makes new ones\./);
		assert.doesNotMatch(en, /Cliquet/, "the owner's page never names the service either");
		assert.doesNotMatch(en, /hx-post="\/connectors\/family-apps\/key"/, "no key field");
		assert.match(await html("fr"), /Apps de la famille/);
	} finally {
		await agent.close();
	}
});

test("a build that publishes a new version of an app that holds data asks first; any other build goes as its mode says", async () => {
	let listed: unknown = {
		apps: [
			{ app: "family/shopping", owner: "family", description: "", roles: ["member"], published: true },
			{ app: "family/draft", owner: "family", description: "", roles: null, published: false },
			{ app: "marie/recipes", owner: "marie", description: "", roles: ["reader"] },
		],
		waiting: [],
	};
	const endpoint = {
		tools: [],
		direct: {
			call: async () => ({ content: [], structuredContent: listed }),
			read: async () => ({ contents: [] }),
			list: async () => [],
		},
	};
	const apps = appsOver({ service: () => endpoint });
	const conversation = 1 as never;
	assert.equal(apps.asksWhen("mcp__family_apps__execute"), undefined, "a program over an app goes as its mode says");
	assert.equal(apps.asksWhen("mcp__other__build_app"), undefined, "another server's is not the family's");
	const build = apps.asksWhen("mcp__family_apps__build_app");
	const publish = 'builder.check()\nbuilder.publish("first version")';
	assert.equal(
		await build?.because({ app: "shopping", code: "builder.check()" }, conversation, context),
		undefined,
		"a draft goes",
	);
	assert.equal(
		await build?.because({ app: "chores", code: publish }, conversation, context),
		undefined,
		"a new app goes",
	);
	assert.equal(
		await build?.because({ app: "draft", code: publish }, conversation, context),
		undefined,
		"one never published holds no data",
	);
	assert.equal(
		await build?.because({ app: "shopping", code: publish }, conversation, context),
		"approvalBecauseNewVersion",
	);
	assert.equal(
		await build?.because({ app: "shopping", code: 'p = builder.publish\np("again")' }, conversation, context),
		"approvalBecauseNewVersion",
		"a publish reached another way asks too",
	);
	assert.equal(
		await build?.because({ app: "family/shopping", code: publish }, conversation, context),
		"approvalBecauseNewVersion",
		"named with its owner, it is the same app",
	);
	listed = undefined;
	assert.equal(
		await build?.because({ app: "chores", code: publish }, conversation, context),
		"approvalBecauseNewVersion",
		"unsure, it asks",
	);
});

test("publishing a family app from a private conversation asks first, listed as the family's account", async () => {
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	try {
		// The family's account lists the shopping app as its own; the person, who reaches it through the family's group,
		// does not, and has a diary of their own.
		const listings: Record<string, unknown> = {
			family: {
				apps: [{ app: "family/shopping", owner: "family", description: "", roles: ["member"], published: true }],
			},
			zoe: {
				apps: [
					{ app: "family/shopping", owner: "family", description: "", roles: ["member"] },
					{ app: "zoe/diary", owner: "zoe", description: "", roles: ["member"], published: true },
				],
			},
		};
		let down = false;
		let barred = false;
		/** What the family's group has; it cannot be asked while there is none. */
		let shares: { app: string }[] | undefined = [{ app: "family/shopping" }];
		const endpoint = {
			tools: [],
			direct: {
				call: async (_name: string, _args: unknown, as?: string) => {
					if (down) {
						throw new Error("unreachable");
					}
					return { content: [], structuredContent: listings[as === undefined ? "family" : "zoe"] };
				},
				read: async () => ({ contents: [] }),
				list: async () => [],
			},
		};
		const apps = appsOver({
			harness,
			service: () => endpoint,
			conversations: conversationsOf(ZOE, false),
			accounts: { mayBuild: async () => !barred, familyShares: async () => shares ?? assert.fail("down") } as never,
		});
		const build = apps.asksWhen("mcp__family_apps__build_app");
		const publish = 'builder.publish("Renames the app, asked by Zoé")';
		assert.equal(
			await build?.because({ app: "family/shopping", code: publish }, 1 as never, context),
			"approvalBecauseNewVersion",
			"a new version of the family's app that holds data waits on a card",
		);
		assert.equal(
			await build?.because({ app: "shopping", code: publish }, 1 as never, context),
			undefined,
			"named alone, it is a new app of the person's own",
		);
		// The card of an app of her own says whose data it holds: hers, or the family's once it has the app.
		const diary = () => build?.because({ app: "diary", code: publish }, 1 as never, context);
		assert.equal(await diary(), "approvalBecauseNewVersionOwn");
		shares = [{ app: "family/shopping" }, { app: "zoe/diary" }];
		assert.equal(await diary(), "approvalBecauseNewVersion");
		shares = undefined;
		assert.equal(await diary(), "approvalBecauseNewVersion", "unsure, it may be the family's");

		// Every builder's tool that works on a draft follows the family's app it names; the other tools, a name alone and a
		// family name that is no app do not.
		const actsAs = (tool: string, app: string) => apps.callerOf(1 as never, tool, { app });
		const why = async (app: string) => {
			const caller = await actsAs("build_app", app);
			return "why" in caller ? caller.why : caller;
		};
		const own = { person: ZOE, scope: "own" };
		for (const tool of ["build_app", "preview_app", "ask_for_data_file", "upload_file"]) {
			assert.deepEqual(await actsAs(tool, "family/shopping"), FAMILY_CALLER, tool);
		}
		assert.equal(await why("family/nothing"), "noApp");
		assert.deepEqual(await actsAs("build_app", "shopping"), own);
		for (const tool of ["preview_call", "execute", "delete_app", "share_app"]) {
			assert.deepEqual(await actsAs(tool, "family/shopping"), own, tool);
		}
		// When the family's list cannot be read again, an app it does not keep cannot be told apart from none.
		down = true;
		assert.equal(await why("family/nothing"), "unread");
		assert.deepEqual(await actsAs("build_app", "family/shopping"), FAMILY_CALLER, "the list kept still says");
		// Refused only for now, a publish asks first all the same: it may go as the family's account once the list reads.
		assert.equal(
			await build?.because({ app: "family/later", code: publish }, 1 as never, context),
			"approvalBecauseNewVersion",
		);
		barred = true;
		assert.equal(
			await build?.because({ app: "family/later", code: publish }, 1 as never, context),
			undefined,
			"but one refused because its person may not build is refused whatever the list says, so it asks nobody",
		);
		barred = false;
		down = false;
		assert.equal(
			await build?.because({ app: "family/nothing", code: publish }, 1 as never, context),
			undefined,
			"one the family's list says it has not is refused, so it asks nobody",
		);
	} finally {
		await harness.close(context);
	}
});

test("a call whose condition says why asks first whatever its mode, and its card allows that call only, as whom it acts then", async () => {
	const ran: string[] = [];
	let actsAs = "own zoe";
	const publish = defineTool({
		name: "mcp__builder__publish",
		description: "Publish.",
		parameters: obj({ app: str() }, { open: true }),
		execute: async (args) => {
			ran.push(args.app);
			return { output: [{ type: "text", text: `published ${args.app}` }] };
		},
	});
	const registry = createRegistry();
	registry.install(defineExtension({ name: "mcp-builder", tools: [publish] }));
	const harness = await Harness.open(new MemoryStorage(), { models: buildModels().models, registry }, context);
	try {
		const id = await harness.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		const wraps = approvalExtension(
			[publish],
			async () => undefined,
			() => "always",
			() => ({
				because: async (args) =>
					(args as { app: string }).app === "shopping" ? ("approvalBecauseNewVersion" as const) : undefined,
				actsAs: async () => actsAs,
			}),
		).wraps;
		const wrap = wraps?.[0];
		assert.ok(wrap !== undefined && "tool" in wrap);
		const wrapped = wrap.wrap(publish);
		const api = (callId: string) =>
			({
				conversationId: id,
				callId,
				commit: (fn: Parameters<typeof harness.commit>[0], ctx: typeof context) => harness.commit(fn, ctx),
			}) as never;
		const run = async (callId: string, app: string) =>
			(await wrapped.execute({ app }, api(callId), context)) as { output?: { text: string }[]; details?: unknown };
		assert.equal((await run("c1", "chores")).output?.[0]?.text, "published chores", "a new app goes");
		const held = await run("c2", "shopping");
		assert.deepEqual(held.details, { approval: true, because: "approvalBecauseNewVersion" });
		assert.match(held.output?.[0]?.text ?? "", /why/);
		assert.equal(
			(await harness.snapshot(Allowed, id, context))?.held?.c2?.auto,
			true,
			"its card allows that call only, never the tool for the rest of the conversation",
		);
		assert.deepEqual(ran, ["chores"]);

		const yes = (callId: string) => harness.commit((tx) => allow(tx, id, callId, "once", { by: ZOE, at: 0 }), context);
		assert.equal(await yes("c2"), true);
		actsAs = "family";
		assert.deepEqual((await run("c3", "shopping")).details, held.details, "made as someone else, it asks again");
		actsAs = "own zoe";
		assert.equal((await run("c4", "shopping")).output?.[0]?.text, "published shopping", "as Zoe, it goes");
		assert.deepEqual((await run("c5", "shopping")).details, held.details, "once");
		// One held before the app kept whom it would act as.
		await harness.commit(async (tx) => {
			const doc = await tx.doc(Allowed, id);
			delete doc.held?.c5?.as;
		}, context);
		assert.equal(await yes("c5"), true);
		assert.equal((await run("c6", "shopping")).output?.[0]?.text, "published shopping");
		assert.deepEqual(ran, ["chores", "shopping", "shopping"]);
	} finally {
		await harness.close(context);
	}
});

test("the apps section says what goes in a note and what in an app, with examples, and the app guide leaves lists to it", async () => {
	const prompt = appsPrompt(undefined);
	assert.match(
		prompt,
		/A list that stands alone is an app, unless it is private and no app of the person's own can keep it\. Boxes inside a text stay in their note/,
	);
	assert.match(prompt, /Read list_apps first: making the same app twice is the likeliest mistake/);
	assert.match(
		prompt,
		/Privacy comes first[^\n]*never goes in an app the family has, not even as its name\. In a private conversation where what you make stays the person's own[^\n]*it may go in an app of theirs, which no one else sees until they share it; anywhere else it is the asker's own note, even when it is a list/,
	);
	assert.match(
		prompt,
		/every app made in a shared conversation is the family's, and so is every app a person shared, and every app you make in the private conversation of someone who shares what you make for them/i,
		"what makes an app the family's",
	);
	assert.ok(
		prompt.indexOf("Privacy comes first") < prompt.indexOf("A list that stands alone"),
		"privacy is said first",
	);
	assert.match(prompt, /In a shared conversation every note and every app is the family's/);
	assert.match(
		prompt,
		/"Let's start a list of Christmas presents for everyone": where what you make stays the asker's own, an app of theirs[^\n]*anywhere else their own note/,
	);
	assert.match(
		prompt,
		/"What should I get Marie for her birthday\?": the asker's own note[^\n]*never an app the family has/,
	);
	assert.match(prompt, /In a scheduled run, with nobody watching, use the apps but make none/);
	assert.match(prompt, /"Add milk and eggs": the shopping app/);
	assert.match(
		prompt,
		/When a note's list moves into an app, move all of it in one program, then archive the note in the same turn\. When the note holds more than the list, take the list out of it instead, and change its summary/,
	);
	assert.match(
		prompt,
		/"Let's keep the seeds to sow in an app": every seed of the garden note's list added in one program/,
	);
	const section = assistantExtension({ timeZone: "Europe/Paris", computer: false }).sections?.find(
		(listed) => listed.key === "app",
	);
	const guide = async (...names: string[]) =>
		String(
			await section?.render({ agent: { extensions: names.map((name) => ({ name })), tools: [] } } as never, context),
		);
	assert.match(await guide(), /a list to tick, such as shopping, packing/, "without the apps, notes keep the lists");
	assert.match(await guide(), /I'm packing tonight/);
	const withApps = await guide("cliquet-apps");
	assert.match(
		withApps,
		/A list that stands alone is an app instead, as the apps section says\. One someone in the family must not see, such as presents, never goes in an app the family has: it goes in an app of the asker's alone where that section allows one, and in their own note anywhere else/,
	);
	assert.doesNotMatch(withApps, /packing tonight|Sort the shopping list/);
});

test("creating an app is a skill offered only with the family's apps, which brings the builder into its conversation", async () => {
	fauxApps.reset();
	const skill = (await loadSkills(SKILLS_DIR)).find((candidate) => candidate.name === "creating-apps");
	assert.equal(skill?.needsApps, true);
	assert.equal(skill?.needsComputer, false);

	const agent = await openApps();
	try {
		const me = agent.as(OWNER);
		const entriesOf = async (id: Awaited<ReturnType<typeof me.start>>) => {
			const opened = await me.get(id);
			await opened?.waitForIdle(context);
			const view = opened === undefined ? undefined : await viewState(opened, context);
			const said = JSON.stringify(view?.value.entries ?? []);
			view?.dispose();
			return said;
		};

		const conversation = await me.start({ text: "use the creating-apps skill", files: [] }, "apps-skill", "en");
		const said = await entriesOf(conversation);
		assert.match(said, /The builder's tools, such as mcp__family_apps__build_app, are in this conversation/);
		const added = (JSON.parse(said) as { model?: { toolsAdded?: { name: string }[] }[] }[]).flatMap((entry) =>
			(entry.model ?? []).flatMap((message) => (message.toolsAdded ?? []).map((tool) => tool.name)),
		);
		assert.ok(added.includes(family("build_app")), "its tools join the next request");
		assert.ok(!added.includes(family("create_token")), "never what hands out access");
		const other = await me.start({ text: "hello", files: [] }, "apps-other", "en");
		assert.doesNotMatch(await entriesOf(other), /build_app/, "elsewhere it is not");

		// The owner set build_app to Never: the skill says no app can be made, and brings nothing.
		const catalog = me.catalog;
		assert.ok(catalog);
		await catalog.setMode(family("build_app"), "never");
		const barred = await me.start({ text: "use the creating-apps skill", files: [] }, "apps-skill-never", "en");
		const refused = await entriesOf(barred);
		assert.match(
			refused,
			/The administrator turned Cliquet's build_app off on the connectors page, so no app can be made now: tell the person the administrator can turn it back on there\. Speak of \\"the apps\\" to the person, never of Cliquet\./,
		);
		assert.doesNotMatch(refused, /"name":"mcp__family_apps__build_app"/);

		// Cliquet lists no builder to the family's account: the skill sends the family to the administrator.
		await catalog.setMode(family("build_app"), "always");
		upgrade({ removed: "build_app" });
		await me.apps.list();
		const unbuilt = await entriesOf(
			await me.start({ text: "use the creating-apps skill", files: [] }, "apps-skill-none", "en"),
		);
		assert.match(
			unbuilt,
			/Cliquet refuses to let the family's account build, so no app can be made now: tell the person the administrator should check the apps' setup\./,
		);
		for (const text of [refused, unbuilt]) {
			assert.doesNotMatch(text, /\bowner\b/i, "the family hears of the administrator, never the owner");
		}
	} finally {
		fauxApps.reset();
		await agent.close();
	}
});

test("a shared conversation's program acts as whoever started the turn, limited to the family's group, and a routine's run as its person", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const me = agent.as(OWNER);
		const zoe = agent.as(ZOE);
		const writes = () => fauxApps.calls.filter((call) => call.tool === "execute");
		const whoWrote = () => fauxApps.history("family/shopping").map((change) => [change.login, change.agent]);

		// Shared with the family, someone else writes in it: the call is theirs, limited to the family's group.
		const shared = await me.start({ text: "hello", files: [] }, "apps-shared-hello", "en");
		await (await me.get(shared))?.waitForIdle(context);
		await me.share(shared, true);
		const conversation = await zoe.get(shared);
		assert.ok(conversation, "the family reads it");
		await zoe.send(conversation, { text: "add eggs to the shopping app", files: [] }, "apps-shared-eggs", "en");
		await conversation.waitForIdle(context);
		assert.deepEqual(writes().at(-1)?.args, { app: "shopping", code: 'app.add_item(item="eggs")' });
		assert.deepEqual(
			whoWrote(),
			[[await loginOf(agent, ZOE), "embed: Mamilou, family"]],
			"Cliquet's history names her",
		);
		const view = await viewState(conversation, context);
		const prompt = JSON.stringify(view.value.entries.filter((entry) => entry.kind === "pi.system"));
		view.dispose();
		assert.match(prompt, /family\/shopping: The shopping list/, "the shared conversation's prompt has the apps");

		// A run of the owner's own routine, with nobody watching: as them, with their token for everywhere.
		const proposing = await me.start(
			{ text: "schedule: add milk to the shopping app", files: [] },
			"apps-routine",
			"en",
		);
		await until(async () => (await me.list("en")).find((chat) => chat.id === proposing)?.waiting === true, "the card");
		const card = await me.get(proposing);
		assert.ok(card);
		const call = (await card.entries({}, 50, undefined, context)).items
			.flatMap((entry) => entry.model ?? [])
			.flatMap((message) => (message.role === "assistant" ? message.content : []))
			.find((part) => part.type === "toolCall" && part.name === "schedule_propose");
		assert.ok(call?.type === "toolCall");
		assert.equal(await me.decideRoutine(card, call.id, true, false, "en"), "sent");
		await until(
			async () => (await me.routines.list()).some((item) => item.routine.prompt === "add milk to the shopping app"),
			"the routine",
		);
		const routine = (await me.routines.list()).find((item) => item.routine.prompt === "add milk to the shopping app");
		assert.ok(routine);
		await me.routines.runNow(routine.routine.id);
		await until(() => writes().some((write) => String(write.args.code).includes("milk")), "the run's program");
		await until(async () => whoWrote().length === 2, "the run's change");
		assert.deepEqual(whoWrote()[0], [await loginOf(agent, OWNER), "embed: Mamilou"]);
	} finally {
		await agent.close();
	}
});

test("one open transaction per app for each account, as Cliquet gives each caller: the model asks before it touches one", () => {
	const prompt = appsPrompt(undefined);
	assert.match(
		prompt,
		/An app has at most one open transaction for each account that uses it, from whichever conversation: you act as the person whose turn it is, and as the family's account when you build in a shared conversation or change one of the family's apps from a private one\./,
	);
	assert.match(
		prompt,
		/it was begun with the same account, perhaps in another conversation: see what it holds, tell the person, and ask before/,
	);
	assert.doesNotMatch(prompt, /for everyone who uses it/);
});

test("a routine's run that loads the creating-apps skill is told to make no app, and never gets the builder", async () => {
	fauxApps.reset();
	const agent = await openApps();
	try {
		const me = agent.as(OWNER);
		const proposing = await me.start(
			{ text: "schedule: use the creating-apps skill", files: [] },
			"apps-routine-skill",
			"en",
		);
		await until(async () => (await me.list("en")).find((chat) => chat.id === proposing)?.waiting === true, "the card");
		const card = await me.get(proposing);
		assert.ok(card);
		const call = (await card.entries({}, 50, undefined, context)).items
			.flatMap((entry) => entry.model ?? [])
			.flatMap((message) => (message.role === "assistant" ? message.content : []))
			.find((part) => part.type === "toolCall" && part.name === "schedule_propose");
		assert.ok(call?.type === "toolCall");
		assert.equal(await me.decideRoutine(card, call.id, true, false, "en"), "sent");
		const made = async () =>
			(await me.routines.list()).find((item) => item.routine.prompt === "use the creating-apps skill");
		await until(async () => (await made()) !== undefined, "the routine");
		const routine = await made();
		assert.ok(routine);
		await me.routines.runNow(routine.routine.id);
		let said = "";
		await until(async () => {
			for (const chat of await me.list("en")) {
				const opened = chat.id === proposing ? undefined : await me.get(chat.id);
				const view = opened === undefined ? undefined : await viewState(opened, context);
				const text = JSON.stringify(view?.value.entries ?? []);
				view?.dispose();
				if (text.includes("scheduled run, with nobody watching")) {
					said = text;
					return true;
				}
			}
			return false;
		}, "the run's refusal");
		assert.doesNotMatch(said, /mcp__family_apps__build_app/, "the builder never joins a run");
		assert.doesNotMatch(said, /The person may also build apps here/, "nor does its guidance");
	} finally {
		await agent.close();
	}
});
