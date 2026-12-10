// The Docker sandbox on a real Docker, end to end: what `sandbox.test.ts` checks against a fake Engine API, here with
// the kernel's own answers. Opt-in, since it needs Docker and the sandbox image:
//
//   MAMILOU_DOCKER_TEST=1 DOCKER_SOCKET=/var/run/docker.sock SANDBOX_IMAGE=mamilou-sandbox:latest \
//     node --test --import tsx test/sandbox-docker-real.test.ts
//
// It makes its own volumes and containers, under a name of its own, and removes them at the end.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { Sandbox } from "../src/agent/sandbox.ts";
import { openDockerSandbox } from "../src/agent/sandbox-docker.ts";

const socket = process.env.DOCKER_SOCKET || "/var/run/docker.sock";
const image = process.env.SANDBOX_IMAGE || "mamilou-sandbox:latest";
const skip = process.env.MAMILOU_DOCKER_TEST ? false : "set MAMILOU_DOCKER_TEST=1, with Docker and the sandbox image";
const name = `mamilou-test-${randomUUID().slice(0, 8)}`;
const owner = randomUUID();
const IDLE_MS = 1500;
const skills = [{ path: "pdf/SKILL.md", bytes: Buffer.from("# PDF\n"), executable: false }];

const opened: Sandbox[] = [];
function open(options: { owner?: string; forget?: number[] } = {}): Sandbox {
	const sandbox = openDockerSandbox({
		socket,
		image,
		name,
		owner: options.owner ?? owner,
		forget: (options.forget ?? []) as ConversationId[],
		skills,
		idleMs: IDLE_MS,
	});
	opened.push(sandbox);
	return sandbox;
}
const sandbox = skip ? undefined : open();
const env = (conversation: number) =>
	sandbox?.env({ conversationId: conversation as ConversationId, read: {} as never }) ?? assert.fail("no sandbox");

/** A command's exit code and output, stdout and stderr together. */
async function sh(on: ExecutionEnv, command: string): Promise<{ code: number; out: string }> {
	let out = "";
	const result = await on.exec(command, { onOutput: (text) => (out += text) }, context);
	assert.ok(result.ok, result.ok ? "" : result.error.message);
	return { code: result.value.exitCode ?? -1, out: out.trim() };
}

/** A call to Docker's Engine API, outside the app, for what the test checks and cleans up. */
function docker(method: string, path: string): Promise<{ status: number; body: string }> {
	return new Promise((resolve, reject) => {
		const request = http.request({ socketPath: socket, method, path: `/v1.45${path}` }, (response) => {
			const chunks: Buffer[] = [];
			response.on("data", (chunk: Buffer) => chunks.push(chunk));
			response.on("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
		});
		request.on("error", reject);
		request.end();
	});
}

async function containers(): Promise<{ Id: string; Names: string[] }[]> {
	const filters = encodeURIComponent(JSON.stringify({ label: [`mamilou.name=${name}`] }));
	return JSON.parse((await docker("GET", `/containers/json?all=1&filters=${filters}`)).body);
}

after(async () => {
	if (skip) {
		return;
	}
	for (const one of opened) {
		one.close();
	}
	for (const container of await containers()) {
		await docker("DELETE", `/containers/${container.Id}?force=1`);
	}
	for (const volume of [`${name}-work`, `${name}-app`]) {
		await docker("DELETE", `/volumes/${volume}`);
	}
});

test("each conversation runs as its own user, in its own folder, with the skills read-only and none of the app's environment", {
	skip,
}, async () => {
	for (const conversation of [1, 2, 0]) {
		const id = await sh(env(conversation), "id -u; id -g; pwd; echo $HOME; ls -A /work");
		const uid = String(100_000 + conversation);
		assert.deepEqual(id.out.split("\n"), [
			uid,
			uid,
			`/work/${conversation}`,
			`/work/${conversation}`,
			String(conversation),
		]);
	}
	assert.deepEqual(await sh(env(1), "cat /opt/mamilou/skills/pdf/SKILL.md"), { code: 0, out: "# PDF" });
	assert.notEqual((await sh(env(1), "touch /opt/mamilou/skills/x")).code, 0);
	assert.notEqual((await sh(env(1), "touch /opt/mamilou/bin/x")).code, 0);
	const environment = (await sh(env(1), "env | cut -d= -f1 | sort")).out.split("\n");
	assert.ok(!environment.some((variable) => /TOKEN|KEY|SECRET|DOCKER/.test(variable)), environment.join(" "));
});

test("a conversation cannot reach another's folder, which is not even mounted in its container", { skip }, async () => {
	assert.equal((await sh(env(2), "echo private > /work/2/secret; echo $?")).out, "0");
	assert.notEqual((await sh(env(1), "ls /work/2")).code, 0);
	assert.notEqual((await sh(env(1), "cat /work/2/secret")).code, 0);
	const read = await env(1).readTextFile("/work/2/secret", context);
	assert.equal(read.ok, false);
});

test("a conversation has no network: no address, no name, no route", { skip }, async () => {
	assert.equal((await sh(env(1), "ls /sys/class/net")).out, "lo");
	assert.notEqual((await sh(env(1), "getent hosts example.com")).code, 0);
	assert.notEqual((await sh(env(1), "timeout 5 bash -c 'echo > /dev/tcp/1.1.1.1/53'")).code, 0);
	const python = await sh(
		env(1),
		"command -v python3 >/dev/null || exit 0; python3 -c 'import socket; socket.create_connection((\"1.1.1.1\", 53), 3)'",
	);
	assert.ok(python.code !== 0 || python.out === "", "python3 cannot connect either");
});

test("the root is read-only, every capability is dropped, and /tmp is the conversation's own", { skip }, async () => {
	assert.notEqual((await sh(env(1), "touch /etc/mamilou")).code, 0);
	assert.equal((await sh(env(1), "grep CapEff /proc/self/status")).out, "CapEff:\t0000000000000000");
	assert.equal((await sh(env(1), "echo hi > /tmp/x && cat /tmp/x")).out, "hi");
	assert.notEqual((await sh(env(2), "cat /tmp/x")).code, 0, "another conversation's /tmp is not this one");
});

test("read and write work on the conversation's files, and edit's changes stay", { skip }, async () => {
	assert.ok((await env(1).writeFile("notes/today.md", "one\n", context)).ok);
	const read = await env(1).readTextFile("/work/1/notes/today.md", context);
	assert.deepEqual(read, { ok: true, value: "one\n" });
	assert.ok((await env(1).writeFile("/work/1/notes/today.md", "one\ntwo\n", context)).ok);
	assert.equal((await sh(env(1), "cat notes/today.md; stat -c %u notes/today.md")).out, "one\ntwo\n100001");
});

test("an idle conversation's container is removed, and its folder stays for the next one", { skip }, async () => {
	await delay(IDLE_MS + 2000);
	assert.deepEqual(await containers(), [], "every container went once its daemon was idle");
	assert.equal((await sh(env(1), "cat notes/today.md")).out, "one\ntwo");
});

test("a start removes erased conversations' folders, and another database cannot use the volumes", {
	skip,
}, async () => {
	sandbox?.close();
	const next = open({ forget: [2] });
	await next.prepare();
	const two = next.env({ conversationId: 2 as ConversationId, read: {} as never });
	assert.equal((await sh(two, "ls -A")).out, "", "conversation 2's folder came back empty");
	next.close();
	await assert.rejects(open({ owner: randomUUID() }).prepare(), /belongs to another Mamilou database/);
});
