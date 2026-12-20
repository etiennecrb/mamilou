// The deployment's own Cliquet, through its embed API: the paths, methods and bodies each call sends, and what each
// answer becomes, against a fake fetch.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CliquetError, type CliquetGroup, cliquetEmbed } from "../src/agent/cliquet.ts";

const TOKEN = "embed-test-token-0123456789abcdef0123456789";

type Sent = { url: string; method: string; headers: Headers; body: unknown };

/** A client whose fetch records each request and answers the next of `answers`, a status and its JSON. */
function fake(...answers: [number, unknown?][]) {
	const sent: Sent[] = [];
	const client = cliquetEmbed({
		url: "http://cliquet:8080/",
		token: TOKEN,
		fetch: async (input, init) => {
			sent.push({
				url: String(input),
				method: init?.method ?? "GET",
				headers: new Headers(init?.headers),
				body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
			});
			const [status, body] = answers.shift() ?? [500];
			// A text is sent as it is, as a proxy's page would be.
			const text = typeof body === "string" ? body : JSON.stringify(body);
			return new Response(body === undefined ? null : text, {
				status,
				headers: { "Content-Type": "application/json" },
			});
		},
	});
	return { client, sent };
}

const family: CliquetGroup = {
	name: "family-group",
	members: [{ login: "marie", since: "2026-12-01T10:00:00+00:00" }],
	apps: [{ app: "marie/groceries", owner: "marie", role: null }],
};

test("every call sends the embed token as its bearer, to the embed API under Cliquet's address", async () => {
	const { client, sent } = fake([200, { login: "marie", email: "marie@example.com", rights: [] }]);
	await client.getPerson("marie");
	assert.equal(sent[0]?.url, "http://cliquet:8080/embed/people/marie");
	assert.equal(sent[0]?.method, "GET");
	assert.equal(sent[0]?.headers.get("authorization"), `Bearer ${TOKEN}`);
	assert.equal(sent[0]?.body, undefined);
});

test("putPerson sends the email and rights, and says whether Cliquet made the account or found it", async () => {
	const person = { login: "marie", email: "marie@example.com", rights: ["build"] };
	const { client, sent } = fake([201, person], [200, person]);
	assert.deepEqual(await client.putPerson("marie", { email: "marie@example.com", rights: ["build"] }), {
		person,
		created: true,
	});
	assert.deepEqual(await client.putPerson("marie", { email: "marie@example.com", rights: ["build"] }), {
		person,
		created: false,
	});
	assert.equal(sent[0]?.method, "PUT");
	assert.equal(sent[0]?.headers.get("content-type"), "application/json");
	assert.deepEqual(sent[0]?.body, { email: "marie@example.com", rights: ["build"] });
});

test("getPerson and getGroup answer undefined when Cliquet has nothing of that name", async () => {
	const { client, sent } = fake(
		[404, { error: "Nobody has the login 'paul' here: make the account first." }],
		[404, { error: "There is no group 'family-group' here: make it first." }],
		[200, family],
	);
	assert.equal(await client.getPerson("paul"), undefined);
	assert.equal(await client.getGroup("family-group"), undefined);
	assert.deepEqual(await client.getGroup("family-group"), family);
	assert.equal(sent[1]?.url, "http://cliquet:8080/embed/groups/family-group");
});

test("deletePerson deletes the account at its path, takes one already gone as done, and rejects when Cliquet deleted nothing", async () => {
	const { client, sent } = fake(
		[204],
		[404, { error: "Nobody has the login 'paul' here: make the account first." }],
		[500, { error: "The account paul couldn't be deleted, and nothing was: try again." }],
	);
	assert.equal(await client.deletePerson("paul"), undefined);
	assert.equal(sent[0]?.url, "http://cliquet:8080/embed/people/paul");
	assert.equal(sent[0]?.method, "DELETE");
	assert.equal(sent[0]?.body, undefined);
	assert.equal(await client.deletePerson("paul"), undefined, "a second try after a lost answer");
	await assert.rejects(
		client.deletePerson("paul"),
		(error: unknown) => error instanceof CliquetError && error.status === 500 && /nothing was/.test(error.message),
	);
});

test("mintToken posts its body, and hands back the secret apart from the token and what it replaced", async () => {
	const token = {
		id: "tok_new",
		name: "embed: Mamilou",
		apps: null,
		group: "family-group",
		created_at: "2026-12-16T10:00:00+00:00",
		last_used_at: null,
		expires_at: null,
	};
	const revoked = [{ id: "tok_old", name: "embed: Mamilou" }];
	const { client, sent } = fake([201, { token: "cliquet_secret", ...token, revoked }]);
	assert.deepEqual(await client.mintToken("marie", { name: "Mamilou", group: "family-group" }), {
		secret: "cliquet_secret",
		token,
		revoked,
	});
	assert.equal(sent[0]?.url, "http://cliquet:8080/embed/people/marie/tokens");
	assert.equal(sent[0]?.method, "POST");
	assert.deepEqual(sent[0]?.body, { name: "Mamilou", group: "family-group" });
});

test("putGroup sends the members and says whether Cliquet made the group", async () => {
	const { client, sent } = fake([201, family], [200, family]);
	assert.deepEqual(await client.putGroup("family-group", ["marie"]), { group: family, created: true });
	assert.deepEqual(await client.putGroup("family-group", ["marie"]), { group: family, created: false });
	assert.equal(sent[0]?.method, "PUT");
	assert.deepEqual(sent[0]?.body, { members: ["marie"] });
});

test("putGroup rejects when Cliquet deleted the group instead, with no group to answer", async () => {
	const { client } = fake([204]);
	await assert.rejects(
		client.putGroup("family-group", []),
		(error) => error instanceof CliquetError && error.status === 204,
	);
});

test("a member is added and taken out at the group's member path", async () => {
	const { client, sent } = fake([201, family], [204]);
	assert.deepEqual(await client.putMember("family-group", "marie"), family);
	assert.equal(await client.deleteMember("family-group", "marie"), undefined);
	assert.deepEqual(
		sent.map(({ method, url, body }) => [method, url, body]),
		[
			["PUT", "http://cliquet:8080/embed/groups/family-group/members/marie", undefined],
			["DELETE", "http://cliquet:8080/embed/groups/family-group/members/marie", undefined],
		],
	);
});

test("an app is shared with a group under a role or none, and taken back under one role or all", async () => {
	const { client, sent } = fake([201, family], [200, family], [204], [204]);
	await client.shareWithGroup("family-group", "marie", "groceries", "member");
	await client.shareWithGroup("family-group", "marie", "groceries");
	await client.unshareFromGroup("family-group", "marie", "groceries", "member");
	await client.unshareFromGroup("family-group", "marie", "groceries");
	const app = "http://cliquet:8080/embed/groups/family-group/apps/marie/groceries";
	assert.deepEqual(
		sent.map(({ method, url, body }) => [method, url, body]),
		[
			["PUT", app, { role: "member" }],
			// Cliquet reads a JSON body even with no role.
			["PUT", app, {}],
			["DELETE", `${app}?role=member`, undefined],
			["DELETE", app, undefined],
		],
	);
});

test("each part of a path is encoded, so a name cannot reach another path", async () => {
	const { client, sent } = fake([404, { error: "no" }]);
	await client.getPerson("../groups/x?y");
	assert.equal(sent[0]?.url, "http://cliquet:8080/embed/people/..%2Fgroups%2Fx%3Fy");
});

test("an error answer rejects with Cliquet's own error text and its status", async () => {
	const { client } = fake(
		[409, { error: "Another account has the email marie@example.com." }],
		[401, { error: "That isn't the server's CLIQUET_EMBED_TOKEN: send the secret the server was started with." }],
		[502, "<html>Bad gateway</html>"],
	);
	await assert.rejects(client.putPerson("marie", { email: "marie@example.com", rights: [] }), {
		name: "CliquetError",
		status: 409,
		message: "Another account has the email marie@example.com.",
	});
	await assert.rejects(client.getPerson("marie"), { status: 401, message: /isn't the server's CLIQUET_EMBED_TOKEN/ });
	await assert.rejects(client.getGroup("family-group"), { status: 502, message: "Cliquet answered 502" });
});

test("no error carries the embed token or a minted secret", async () => {
	const { client } = fake([500, { error: "PUT /embed/people/marie failed unexpectedly: try again later." }]);
	await assert.rejects(
		client.putPerson("marie", { email: "marie@example.com", rights: [] }),
		(error: Error) => !`${error.message}${error.stack}`.includes(TOKEN),
	);
});
