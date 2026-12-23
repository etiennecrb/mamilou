// The faux Cliquet in embed mode: its embed API's answers and refusals, and its person's endpoint as each token reaches
// it, for everywhere or limited to a group, building for the group, and a member taken out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { McpHttpError } from "@earendil-works/pi-mcp";
import { DEV_APPS_ENDPOINT, DEV_EMBED_TOKEN, type FauxCliquet, fauxApps, fauxCliquet } from "../src/agent/dev-apps.ts";

/** A request of the embed API, at a base address of its own, with the secret unless another is given. */
async function api(
	cliquet: FauxCliquet,
	method: string,
	path: string,
	body?: unknown,
	secret: string | null = DEV_EMBED_TOKEN,
): Promise<{ status: number; json: Record<string, unknown> }> {
	const response = await cliquet.fetch(`http://cliquet:8080${path}`, {
		method,
		headers: {
			"content-type": "application/json",
			...(secret === null ? {} : { authorization: `Bearer ${secret}` }),
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await response.text();
	return { status: response.status, json: text === "" ? {} : JSON.parse(text) };
}

/** A token's secret, minted for `login` with this body. */
async function mint(cliquet: FauxCliquet, login: string, body: Record<string, unknown>): Promise<string> {
	const made = await api(cliquet, "POST", `/embed/people/${login}/tokens`, body);
	assert.equal(made.status, 201, JSON.stringify(made.json));
	return String(made.json.token);
}

/** A tool's call as a token: its structured content, or its text when refused. */
async function call(cliquet: FauxCliquet, secret: string, tool: string, args: Record<string, unknown> = {}) {
	const connection = await cliquet.connectionAs(secret);
	const result = await connection.callTool(tool, args);
	const text = result.content[0]?.type === "text" ? result.content[0].text : "";
	return { refused: result.isError === true, text, data: result.structuredContent as Record<string, unknown> };
}

/** The apps `list_apps` gives a token, by id. */
async function appsOf(cliquet: FauxCliquet, secret: string): Promise<string[]> {
	const { data } = await call(cliquet, secret, "list_apps");
	return (data.apps as { app: string }[]).map((one) => one.app);
}

/** The tools a token's connection lists. */
async function toolsOf(cliquet: FauxCliquet, secret: string): Promise<string[]> {
	return (await (await cliquet.connectionAs(secret)).listTools()).map((tool) => tool.name);
}

/**
 * A family as Mamilou makes it: `family`, who may build, Alice, who may too, Bob, who may not, all in `family-group`;
 * the family's shopping list shared with it, and Alice's private diary.
 */
async function family() {
	const cliquet = fauxCliquet();
	for (const [login, rights] of [
		["family", ["build"]],
		["alice", ["build"]],
		["bob", []],
	] as const) {
		assert.equal(
			(await api(cliquet, "PUT", `/embed/people/${login}`, { email: `${login}@example.com`, rights })).status,
			201,
		);
	}
	assert.equal(
		(await api(cliquet, "PUT", "/embed/groups/family-group", { members: ["family", "alice", "bob"] })).status,
		201,
	);
	const familyToken = await mint(cliquet, "family", { name: "Family" });
	const aliceToken = await mint(cliquet, "alice", { name: "Mamilou" });
	for (const [secret, name] of [
		[familyToken, "shopping"],
		[aliceToken, "diary"],
	] as const) {
		await call(cliquet, secret, "build_app", { app: name, code: 'builder.publish("made")' });
	}
	assert.equal((await api(cliquet, "PUT", "/embed/groups/family-group/apps/family/shopping", {})).status, 201);
	return { cliquet, familyToken, aliceToken };
}

test("the embed API takes only its secret, and answers a path or a method it doesn't have as JSON", async () => {
	const cliquet = fauxCliquet({ embedToken: "a-secret-of-thirty-two-characters-at-least" });
	const none = await api(cliquet, "GET", "/embed/people/alice", undefined, null);
	assert.equal(none.status, 401);
	assert.match(String(none.json.error), /CLIQUET_EMBED_TOKEN/);
	assert.equal((await api(cliquet, "GET", "/embed/people/alice")).status, 401, "the default secret is not this one's");
	const secret = "a-secret-of-thirty-two-characters-at-least";
	assert.equal((await api(cliquet, "GET", "/embed/people/alice", undefined, secret)).status, 404);
	assert.equal((await api(cliquet, "GET", "/embed/nothing/here", undefined, secret)).status, 404);
	const method = await api(cliquet, "POST", "/embed/people/alice", {}, secret);
	assert.equal(method.status, 405);
	assert.match(String(method.json.error), /POST isn't taken/);
	const prefixed = await fauxCliquet().fetch(
		new Request("http://localhost/cliquet/embed/people/alice", {
			method: "PUT",
			headers: { authorization: `Bearer ${DEV_EMBED_TOKEN}` },
			body: JSON.stringify({ email: "Alice@Example.com", rights: [] }),
		}),
	);
	assert.equal(prefixed.status, 201, "at any base address, from a Request too");
	assert.deepEqual(await prefixed.json(), { login: "alice", email: "alice@example.com", rights: [] });
});

test("an account is made once, found again with its rights set anew, and refused a login or an email held otherwise", async () => {
	const cliquet = fauxCliquet();
	const made = await api(cliquet, "PUT", "/embed/people/alice", { email: "alice@example.com", rights: ["build"] });
	assert.deepEqual([made.status, made.json], [201, { login: "alice", email: "alice@example.com", rights: ["build"] }]);
	const again = await api(cliquet, "PUT", "/embed/people/alice", { email: "alice@example.com", rights: [] });
	assert.deepEqual([again.status, again.json.rights], [200, []], "a PUT sets the rights as it says");
	assert.deepEqual((await api(cliquet, "GET", "/embed/people/alice")).json.rights, []);

	for (const login of ["al", "embed", "app-alice", "Alice", "al--ice", "-alice", "a".repeat(40)]) {
		const refused = await api(cliquet, "PUT", `/embed/people/${login}`, { email: "x@example.com", rights: [] });
		assert.equal(refused.status, 400, `${login}: ${JSON.stringify(refused.json)}`);
		assert.equal(typeof refused.json.error, "string");
	}
	assert.equal((await api(cliquet, "PUT", "/embed/people/bob", { email: "bob@example.com" })).status, 400);
	assert.equal((await api(cliquet, "PUT", "/embed/people/bob", { email: "bob", rights: [] })).status, 400);
	assert.equal(
		(await api(cliquet, "PUT", "/embed/people/bob", { email: "b@example.com", rights: ["plus"] })).status,
		400,
	);
	assert.equal(
		(await api(cliquet, "PUT", "/embed/people/bob", { email: "b@example.com", rights: [], x: 1 })).status,
		400,
	);

	const other = await api(cliquet, "PUT", "/embed/people/alice", { email: "alice@elsewhere.com", rights: [] });
	assert.equal(other.status, 409, "another email");
	assert.equal(
		(await api(cliquet, "PUT", "/embed/people/ally", { email: "alice@example.com", rights: [] })).status,
		409,
	);
	assert.equal((await api(cliquet, "PUT", "/embed/groups/crew", { members: [] })).status, 201);
	const group = await api(cliquet, "PUT", "/embed/people/crew", { email: "crew@example.com", rights: [] });
	assert.equal(group.status, 409, "one namespace for logins and groups");
	assert.equal((await api(cliquet, "PUT", "/embed/groups/alice", { members: [] })).status, 409);

	assert.equal((await api(cliquet, "DELETE", "/embed/people/alice")).status, 204);
	assert.equal((await api(cliquet, "GET", "/embed/people/alice")).status, 404);
	assert.equal(
		(await api(cliquet, "PUT", "/embed/people/alice", { email: "alice@example.com", rights: [] })).status,
		409,
		"a deleted account's login stays reserved",
	);
	const back = await api(cliquet, "PUT", "/embed/people/alice-2", { email: "alice@example.com", rights: [] });
	assert.deepEqual(
		[back.status, back.json],
		[201, { login: "alice-2", email: "alice@example.com", rights: [] }],
		"its address is free: the same person gets a new account, under another login",
	);
});

test("a token is minted as `embed: <name>`, replaces the person's token of that name, and is refused once revoked", async () => {
	const cliquet = fauxCliquet();
	await api(cliquet, "PUT", "/embed/people/alice", { email: "alice@example.com", rights: [] });
	const first = await api(cliquet, "POST", "/embed/people/alice/tokens", { name: "Mamilou" });
	assert.equal(first.status, 201);
	assert.equal(first.json.name, "embed: Mamilou");
	assert.deepEqual(
		[first.json.apps, first.json.group, first.json.expires_at, first.json.revoked],
		[null, null, null, []],
	);
	assert.match(String(first.json.id), /^tok_/);
	const old = String(first.json.token);
	assert.deepEqual(await appsOf(cliquet, old), [], "it works at the person's endpoint");

	const second = await api(cliquet, "POST", "/embed/people/alice/tokens", { name: "Mamilou", days: 30 });
	assert.deepEqual(second.json.revoked, [{ id: first.json.id, name: "embed: Mamilou" }]);
	assert.notEqual(second.json.token, old);
	assert.equal(typeof second.json.expires_at, "string");
	await assert.rejects(
		cliquet.connectionAs(old),
		(error: unknown) => error instanceof McpHttpError && error.status === 401,
	);
	const listed = await api(cliquet, "GET", "/embed/people/alice/tokens");
	assert.deepEqual(
		(listed.json.tokens as { id: string }[]).map((one) => one.id),
		[second.json.id],
	);
	assert.equal("token" in ((listed.json.tokens as object[])[0] ?? {}), false, "never a secret");

	const connection = await cliquet.connectionAs(String(second.json.token));
	assert.equal((await api(cliquet, "DELETE", `/embed/people/alice/tokens/${second.json.id}`)).status, 204);
	await assert.rejects(
		connection.listTools(),
		/requires authentication/,
		"a connection open is refused at its next request",
	);
	assert.equal((await api(cliquet, "DELETE", `/embed/people/alice/tokens/${second.json.id}`)).status, 404);
	await assert.rejects(
		cliquet.connectionAs("cliquet_unknown"),
		(error: unknown) => error instanceof McpHttpError && error.status === 401,
	);

	for (const body of [
		{ name: "" },
		{ name: "x".repeat(54) },
		{ name: "Days", days: 8 },
		{ name: "Both", apps: [], group: "g" },
	]) {
		assert.equal((await api(cliquet, "POST", "/embed/people/alice/tokens", body)).status, 400, JSON.stringify(body));
	}
	assert.equal(
		(await api(cliquet, "POST", "/embed/people/alice/tokens", { name: "Chat", group: "nowhere" })).status,
		409,
	);
	assert.equal((await api(cliquet, "POST", "/embed/people/nobody/tokens", { name: "Chat" })).status, 404);
});

test("a group's members are set, added and taken out; an app is shared with it once published, by a member's", async () => {
	const { cliquet, aliceToken } = await family();
	const found = await api(cliquet, "GET", "/embed/groups/family-group");
	assert.deepEqual(
		(found.json.members as { login: string }[]).map((one) => one.login),
		["alice", "bob", "family"],
	);
	assert.deepEqual(found.json.apps, [{ app: "family/shopping", owner: "family", role: "member" }]);
	assert.equal((await api(cliquet, "PUT", "/embed/groups/family-group/apps/family/shopping", {})).status, 200);
	assert.equal(
		(await api(cliquet, "PUT", "/embed/groups/family-group/apps/family/shopping", { role: "admin" })).status,
		409,
	);
	assert.equal((await api(cliquet, "PUT", "/embed/groups/family-group/apps/family/nothing", {})).status, 404);
	assert.equal((await api(cliquet, "PUT", "/embed/groups/nowhere/apps/family/shopping", {})).status, 404);
	await call(cliquet, aliceToken, "build_app", { app: "draft" });
	assert.equal(
		(await api(cliquet, "PUT", "/embed/groups/family-group/apps/alice/draft", {})).status,
		409,
		"not published",
	);

	await api(cliquet, "PUT", "/embed/people/carol", { email: "carol@example.com", rights: [] });
	assert.equal((await api(cliquet, "PUT", "/embed/groups/family-group/members/carol")).status, 201);
	assert.equal((await api(cliquet, "PUT", "/embed/groups/family-group/members/carol")).status, 200);
	assert.equal((await api(cliquet, "PUT", "/embed/groups/family-group/members/nobody")).status, 404);
	assert.equal((await api(cliquet, "DELETE", "/embed/groups/family-group/members/carol")).status, 204);
	assert.equal((await api(cliquet, "PUT", "/embed/groups/family-group", { members: ["family", "ghost"] })).status, 409);
	assert.equal(
		((await api(cliquet, "GET", "/embed/groups/family-group")).json.members as unknown[]).length,
		3,
		"a refused list changes nothing",
	);
	const set = await api(cliquet, "PUT", "/embed/groups/family-group", { members: ["family", "alice"] });
	assert.equal(set.status, 200);
	assert.deepEqual(
		(set.json.members as { login: string }[]).map((one) => one.login),
		["alice", "family"],
	);

	assert.equal(
		(await api(cliquet, "DELETE", "/embed/groups/family-group/apps/family/shopping?role=reader")).status,
		204,
	);
	assert.equal(((await api(cliquet, "GET", "/embed/groups/family-group")).json.apps as unknown[]).length, 1);
	assert.equal((await api(cliquet, "DELETE", "/embed/groups/family-group/apps/family/shopping")).status, 204);
	assert.deepEqual((await api(cliquet, "GET", "/embed/groups/family-group")).json.apps, []);
	// As Cliquet's `_settle`: a group the embed API made stays once emptied; only one made in a console goes then.
	const emptied = await api(cliquet, "PUT", "/embed/groups/family-group", { members: [] });
	assert.deepEqual([emptied.status, emptied.json.members], [200, []]);
	assert.equal((await api(cliquet, "GET", "/embed/groups/family-group")).status, 200);
	assert.equal((await api(cliquet, "DELETE", "/embed/groups/family-group")).status, 204);
	assert.equal((await api(cliquet, "GET", "/embed/groups/family-group")).status, 404);
});

test("a token for everywhere is its person: their own apps and the group's, and the builder's tools only if they build", async () => {
	const { cliquet, aliceToken } = await family();
	assert.deepEqual(await appsOf(cliquet, aliceToken), ["family/shopping", "alice/diary"]);
	const tools = await toolsOf(cliquet, aliceToken);
	for (const name of ["accept_share", "decline_share", "leave_group", "build_app", "share_app", "delete_app"]) {
		assert.ok(tools.includes(name), name);
	}
	const bobToken = await mint(cliquet, "bob", { name: "Mamilou" });
	const bobs = await toolsOf(cliquet, bobToken);
	assert.ok(bobs.includes("accept_share"));
	assert.equal(bobs.includes("build_app"), false, "Bob doesn't build");
	assert.match((await call(cliquet, bobToken, "build_app", { app: "x" })).text, /Unknown tool/);

	// A share by email waits for Bob, who accepts it.
	await call(cliquet, aliceToken, "share_app", { app: "diary", email: "bob@example.com" });
	assert.deepEqual(
		((await call(cliquet, bobToken, "list_apps")).data.waiting as { app: string }[])[0]?.app,
		"alice/diary",
	);
	await call(cliquet, bobToken, "accept_share", { app: "alice/diary" });
	assert.deepEqual(await appsOf(cliquet, bobToken), ["family/shopping", "alice/diary"]);
});

test("a token limited to a group reaches only the group's apps, as its role, and never the tools that let people in", async () => {
	const { cliquet } = await family();
	const chat = await mint(cliquet, "alice", { name: "Family chat", group: "family-group" });
	const made = await api(cliquet, "GET", "/embed/people/alice/tokens");
	assert.equal((made.json.tokens as { group: string }[])[0]?.group, "family-group");
	assert.deepEqual(await appsOf(cliquet, chat), ["family/shopping"], "never Alice's diary");
	assert.match((await call(cliquet, chat, "describe_app", { app: "alice/diary" })).text, /no app alice\/diary/);
	assert.deepEqual((await call(cliquet, chat, "describe_app", { app: "shopping" })).data.roles, ["member"]);

	const tools = await toolsOf(cliquet, chat);
	for (const name of ["accept_share", "decline_share", "leave_group", "delete_app", "create_token"]) {
		assert.equal(tools.includes(name), false, name);
	}
	for (const name of ["list_apps", "describe_app", "execute", "show_app", "build_app", "share_app", "revoke_share"]) {
		assert.ok(tools.includes(name), name);
	}
	const refused = await call(cliquet, chat, "accept_share", { app: "alice/diary" });
	assert.ok(refused.refused);
	assert.match(refused.text, /limited to the group family-group/);

	const bobChat = await mint(cliquet, "bob", { name: "Family chat", group: "family-group" });
	assert.equal((await toolsOf(cliquet, bobChat)).includes("build_app"), false, "Bob doesn't build, even for the group");

	await call(cliquet, chat, "execute", {
		app: "shopping",
		code: 'app.add_item(item="milk")',
		remark: "asked for milk",
	});
	const [change] = cliquet.history("family/shopping");
	assert.deepEqual(
		{ ...change, commit: undefined },
		{
			commit: undefined,
			login: "alice",
			role: "member",
			action: "add_item",
			remark: "asked for milk",
			agent: "embed: Family chat",
		},
	);
	assert.match(
		(await call(cliquet, chat, "execute", { app: "shopping", code: "cliquet.history()" })).text,
		/embed: Family chat/,
	);
	assert.deepEqual(cliquet.callers.at(-1), { tool: "execute", login: "alice", token: "embed: Family chat" });
});

test("an app's owner is told of no group it is shared with, but by a token limited to one, which says nothing of a draft made elsewhere", async () => {
	const { cliquet, aliceToken } = await family();
	assert.equal((await api(cliquet, "PUT", "/embed/groups/family-group/apps/alice/diary", {})).status, 201);
	const rows = async (secret: string) =>
		((await call(cliquet, secret, "list_apps")).data.apps as Record<string, unknown>[]).map((row) => [
			row.app,
			row.groups,
			row.published,
		]);
	assert.deepEqual(await rows(aliceToken), [
		["family/shopping", ["family-group"], undefined],
		["alice/diary", undefined, true],
	]);
	const chat = await mint(cliquet, "alice", { name: "Family chat", group: "family-group" });
	assert.deepEqual(await rows(chat), [
		["family/shopping", ["family-group"], undefined],
		["alice/diary", ["family-group"], undefined],
	]);
});

test("a share gives only a role the app declares now, or naming none, an app that declares none", async () => {
	const { cliquet, aliceToken } = await family();
	const bobToken = await mint(cliquet, "bob", { name: "Mamilou" });
	const path = "/embed/groups/family-group/apps/alice/diary";
	const share = async (body: Record<string, string>) => (await api(cliquet, "PUT", path, body)).status;
	const version = (...roles: string[]) => cliquet.add("alice/diary", { description: "", roles, items: [] });
	const opens = async (args: Record<string, string> = {}) => {
		const { refused, text } = await call(cliquet, bobToken, "show_app", { app: "alice/diary", ...args });
		return refused ? text : "opens";
	};
	const NONE = "You hold no role in alice/diary: ask its owner to share it again.";
	version("a", "b");
	assert.equal(await share({}), 400, "several: one is named");
	assert.equal(await share({ role: "a" }), 201);
	assert.equal(await opens(), "opens");
	version();
	assert.equal(await opens(), NONE);
	assert.equal(await opens({ role: "a" }), "alice/diary has no roles: leave role out.");
	assert.equal(await share({ role: "a" }), 409);
	assert.equal(await share({}), 201);
	assert.equal(await opens(), "opens");
	version("c");
	assert.equal(await opens(), NONE);
	assert.equal(await opens({ role: "a" }), "You don't hold the role a in alice/diary. You hold none.");
	assert.equal(await share({}), 201, "its one role");
	assert.equal(await opens(), "opens");
	const listed = (await call(cliquet, bobToken, "list_apps")).data.apps as { app: string; roles: string[] }[];
	assert.deepEqual(listed.find((row) => row.app === "alice/diary")?.roles, ["a", "c"], "as shared, declared or not");
	assert.equal((await call(cliquet, aliceToken, "show_app", { app: "alice/diary" })).refused, false, "its owner's");
});

test("a token limited to a group builds for the group: it changes and shares only the apps it started, with that group", async () => {
	const { cliquet, aliceToken } = await family();
	const chat = await mint(cliquet, "alice", { name: "Family chat", group: "family-group" });
	assert.match(
		(await call(cliquet, chat, "build_app", { app: "diary", code: "builder.publish()" })).text,
		/only the apps it started/,
	);
	assert.match((await call(cliquet, chat, "build_app", { app: "family/shopping" })).text, /Only family builds/);

	await call(cliquet, chat, "build_app", { app: "chores", code: 'builder.publish("a list of chores")' });
	const listed = (await call(cliquet, chat, "list_apps")).data.apps as { app: string; problem?: string }[];
	assert.match(String(listed.find((one) => one.app === "alice/chores")?.problem), /doesn't have it yet/);
	assert.ok(
		(await call(cliquet, chat, "execute", { app: "alice/chores", code: "app.items()" })).refused,
		"not shared yet",
	);
	assert.ok(
		(await call(cliquet, chat, "share_app", { app: "chores", email: "bob@example.com" })).refused,
		"never an email",
	);

	assert.equal((await call(cliquet, chat, "share_app", { app: "chores" })).data.group, "family-group");
	assert.ok(!(await call(cliquet, chat, "execute", { app: "alice/chores", code: 'app.add_item("dishes")' })).refused);
	assert.deepEqual(
		cliquet.history("alice/chores").map(({ action, agent, remark }) => ({ action, agent, remark })),
		[
			{ action: "add_item", agent: "embed: Family chat", remark: null },
			{ action: "publish", agent: "embed: Family chat", remark: "a list of chores" },
		],
	);
	assert.equal((await call(cliquet, chat, "revoke_share", { app: "chores" })).data.group, "family-group");
	assert.ok((await call(cliquet, chat, "execute", { app: "alice/chores", code: "app.items()" })).refused, "taken back");
	// A token minted again under the same name still builds what the group's token started.
	const again = await mint(cliquet, "alice", { name: "Family chat", group: "family-group" });
	assert.match((await call(cliquet, again, "build_app", { app: "chores" })).text, /written/);
	// The person's own token, for everywhere, builds it too.
	assert.match((await call(cliquet, aliceToken, "build_app", { app: "chores" })).text, /written/);
});

test("a member taken out loses the group's apps and their tokens limited to it, and their apps' shares with it go", async () => {
	const { cliquet, aliceToken } = await family();
	const chat = await mint(cliquet, "alice", { name: "Family chat", group: "family-group" });
	const open = await cliquet.connectionAs(chat);
	assert.equal((await api(cliquet, "PUT", "/embed/groups/family-group/apps/alice/diary", {})).status, 201);

	assert.equal((await api(cliquet, "DELETE", "/embed/groups/family-group/members/alice")).status, 204);
	assert.deepEqual(await appsOf(cliquet, aliceToken), ["alice/diary"], "the family's list is gone");
	await assert.rejects(
		open.callTool("list_apps"),
		(error: unknown) => error instanceof McpHttpError && error.status === 401,
	);
	assert.deepEqual((await api(cliquet, "GET", "/embed/groups/family-group")).json.apps, [
		{ app: "family/shopping", owner: "family", role: "member" },
	]);
	assert.deepEqual(
		((await api(cliquet, "GET", "/embed/people/alice/tokens")).json.tokens as { name: string }[]).map(
			(one) => one.name,
		),
		["embed: Mamilou"],
	);
});

test("an app moves to another account with its data and history, keeping the groups its new owner is in", async () => {
	const { cliquet, familyToken, aliceToken } = await family();
	const move = (path: string, body: unknown) => api(cliquet, "POST", `/embed/apps/${path}/move`, body);
	const add = 'app.add_item(item="Monday")';
	assert.equal((await call(cliquet, aliceToken, "execute", { app: "alice/diary", code: add })).refused, false);
	await call(cliquet, aliceToken, "build_app", { app: "sketch", code: "" });
	await call(cliquet, familyToken, "build_app", { app: "diary", code: 'builder.publish("made")' });
	assert.equal((await api(cliquet, "PUT", "/embed/groups/friends", { members: ["alice", "bob"] })).status, 201);
	for (const group of ["family-group", "friends"]) {
		assert.equal((await api(cliquet, "PUT", `/embed/groups/${group}/apps/alice/diary`, {})).status, 201);
	}

	for (const [path, body, status] of [
		["alice/diary", { name: "days" }, 400],
		["alice/diary", { owner: "family", name: "No name" }, 400],
		["alice/diary", { owner: "family", name: "a".repeat(46) }, 400],
		["alice/nothing", { owner: "family" }, 404],
		["nobody/diary", { owner: "family" }, 404],
		["alice/diary", { owner: "nobody" }, 409],
		["alice/diary", { owner: "alice", name: "days" }, 409],
		["alice/diary", { owner: "family" }, 409],
		["alice/sketch", { owner: "family" }, 409],
	] as const) {
		const refused = await move(path, body);
		assert.equal(refused.status, status, `${path} ${JSON.stringify(body)}`);
		assert.ok(refused.json.error);
	}
	assert.equal(cliquet.history("alice/diary").length, 2, "a refusal changes nothing");

	const history = cliquet.history("alice/diary");
	assert.deepEqual(await move("alice/diary", { owner: "family", name: "days" }), {
		status: 200,
		json: { app: "family/days", owner: "family" },
	});
	assert.deepEqual(cliquet.history("family/days"), history);
	assert.match(
		(await call(cliquet, familyToken, "execute", { app: "family/days", code: "app.items()" })).text,
		/Monday/,
	);
	const shares = async (group: string) =>
		((await api(cliquet, "GET", `/embed/groups/${group}`)).json.apps as { app: string }[]).map((share) => share.app);
	assert.deepEqual(await shares("family-group"), ["family/shopping", "family/days"]);
	assert.deepEqual(await shares("friends"), []);
	assert.deepEqual(await appsOf(cliquet, aliceToken), ["family/shopping", "alice/sketch", "family/days"]);
	assert.equal((await move("alice/diary", { owner: "family", name: "days" })).status, 404, "it moved already");
});

test("an address with a bearer token reaches the faux Cliquet as that token, and the family's own address as before", async () => {
	const { cliquet, aliceToken } = await family();
	const connect = cliquet.connectionFor("http://cliquet:8080/me/mcp", { Authorization: `Bearer ${aliceToken}` });
	assert.ok(connect);
	assert.deepEqual(
		((await (await connect()).callTool("list_apps")).structuredContent as { apps: unknown[] }).apps.length,
		2,
	);
	const unknown = cliquet.connectionFor("http://cliquet:8080/me/mcp", { authorization: "Bearer cliquet_nope" });
	await assert.rejects(unknown?.() ?? Promise.resolve(), /requires authentication/);
	assert.equal(cliquet.connectionFor("http://cliquet:8080/elsewhere", { authorization: "Bearer x" }), undefined);

	fauxApps.reset();
	const own = fauxApps.connectionFor(DEV_APPS_ENDPOINT);
	assert.ok(own);
	const data = (await (await own()).callTool("list_apps")).structuredContent as {
		apps: { app: string; page?: string }[];
		waiting: { app: string }[];
	};
	assert.deepEqual(
		data.apps.map((one) => one.app),
		["family/shopping", "family/chores"],
	);
	assert.ok(data.apps[0]?.page, "the family's own connection still gives pages");
	assert.deepEqual(data.waiting, [], "seeded, no share waits for anyone");
	// A person of the development instance finds the family's apps through the group alone, and no share waiting.
	const me = await api(fauxApps, "PUT", "/embed/people/me-1", { email: "me@localhost.invalid", rights: [] });
	assert.equal(me.status, 201, JSON.stringify(me.json));
	const mine = await call(fauxApps, await mint(fauxApps, "me-1", { name: "Me" }), "list_apps");
	assert.deepEqual(mine.data.waiting, []);
	// Its family account, made with no email, takes the one the embed API sends, and keeps its apps.
	const taken = await api(fauxApps, "PUT", "/embed/people/family", {
		email: "family@mamilou.invalid",
		rights: ["build"],
	});
	assert.equal(taken.status, 200);
	const token = await mint(fauxApps, "family", { name: "Family" });
	assert.deepEqual(await appsOf(fauxApps, token), ["family/shopping", "family/chores"]);
	fauxApps.reset();
});
