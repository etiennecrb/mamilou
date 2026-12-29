// The Docker sandbox on a real Docker, end to end, through the app's own backend: what `sandbox.test.ts` checks against
// a fake Engine API, here with the kernel's own answers, and the skills' programs at work in a container shut in as the
// app makes one. Opt-in, since it needs Docker and the sandbox image; CI's `sandbox` job runs it on the image it built:
//
//   MAMILOU_DOCKER_TEST=1 DOCKER_SOCKET=/var/run/docker.sock SANDBOX_IMAGE=mamilou-sandbox:latest \
//     node --test --import tsx test/sandbox-docker-real.test.ts
//
// Asked for, it never skips: without Docker or the image, its first test fails and says which. It makes its own
// volumes and containers, under a name of its own, and removes them at the end.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import http from "node:http";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { ConversationId, ToolExecutionApi, ToolRegistration } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { SKILLS_DIR } from "../src/agent/skills-dir.ts";
import { readImageCopy } from "../src/extensions/sandbox/image-copy.ts";
import type { Sandbox } from "../src/extensions/sandbox/sandbox.ts";
import { openDockerSandbox } from "../src/extensions/sandbox/sandbox-docker.ts";
import { loadSkills, sandboxFiles } from "../src/extensions/skills/skills.ts";

const socket = process.env.DOCKER_SOCKET || "/var/run/docker.sock";
const image = process.env.SANDBOX_IMAGE || "mamilou-sandbox:latest";
const skip = process.env.MAMILOU_DOCKER_TEST ? false : "set MAMILOU_DOCKER_TEST=1, with Docker and the sandbox image";
const name = `mamilou-test-${randomUUID().slice(0, 8)}`;
const owner = randomUUID();
const IDLE_MS = 1500;
/** The repository's skills, as the app sends them. */
const skills = sandboxFiles(await loadSkills(SKILLS_DIR));

const opened: Sandbox[] = [];
/** The conversations that never used their folder, as the database marks them. */
const unused = new Set<ConversationId>();
function open(options: { owner?: string; forget?: number[] } = {}): Sandbox {
	const sandbox = openDockerSandbox({
		socket,
		image,
		name,
		owner: options.owner ?? owner,
		forget: (options.forget ?? []) as ConversationId[],
		isUnused: async (id) => unused.has(id),
		onEmptied: async (id) => void unused.delete(id),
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

test("asked for, it finds Docker and the sandbox image, so it cannot pass by skipping", { skip }, async () => {
	const ping = await docker("GET", "/_ping").catch((error: Error) =>
		assert.fail(`MAMILOU_DOCKER_TEST is set, and Docker does not answer at ${socket}: ${error.message}`),
	);
	assert.equal(ping.status, 200, `MAMILOU_DOCKER_TEST is set, and Docker at ${socket} answered ${ping.status}`);
	const found = await docker("GET", `/images/${image}/json`);
	assert.equal(found.status, 200, `MAMILOU_DOCKER_TEST is set, and Docker has no image ${image}: build it first`);
});

test("each conversation runs as its own user, in its own folder, with none of the app's environment", {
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
	const environment = (await sh(env(1), "env | cut -d= -f1 | sort")).out.split("\n");
	assert.ok(!environment.some((variable) => /TOKEN|KEY|SECRET|DOCKER/.test(variable)), environment.join(" "));
});

test("a conversation cannot read another's files, by its path, through /proc, or as its user", { skip }, async () => {
	assert.equal((await sh(env(2), "echo private > /work/2/secret; echo $?")).out, "0");
	const one = env(1);
	for (const guess of [
		"/work/2/secret",
		"/work/../work/2/secret",
		"/work/1/../2/secret",
		"/proc/1/root/work/2/secret",
		"/proc/1/cwd/../2/secret",
	]) {
		assert.notEqual((await sh(one, `cat ${guess}`)).code, 0, guess);
		assert.equal((await one.readTextFile(guess, context)).ok, false, guess);
	}
	// Only its own folder of the work volume is mounted, and only its own processes, all its user's, are in sight.
	assert.equal((await sh(one, "ls -A /work")).out, "1");
	assert.equal((await sh(one, "awk '$5 ~ \"^/work\" { print $5 }' /proc/self/mountinfo")).out, "/work/1");
	assert.equal((await sh(one, "ps -e -o uid= | sort -u | tr -d ' '")).out, "100001");
	assert.equal((await sh(one, "grep -rls private /proc/[0-9]*/root/work /tmp 2>/dev/null; true")).out, "");
	// And the other conversation's folder is its own user's alone, should it ever be mounted beside.
	assert.equal((await sh(env(2), "stat -c '%u %a' /work/2; stat -c %u /work/2/secret")).out, "100002 700\n100002");
});

test("a conversation has no network: only loopback, no name resolves, and no connection leaves", { skip }, async () => {
	assert.equal((await sh(env(1), "ls /sys/class/net")).out, "lo");
	assert.notEqual((await sh(env(1), "getent hosts example.com")).code, 0);
	assert.notEqual((await sh(env(1), "timeout 5 bash -c 'echo > /dev/tcp/1.1.1.1/443'")).code, 0);
	const python = await sh(
		env(1),
		`python3 -c '
import socket
for attempt in (lambda: socket.getaddrinfo("example.com", 443), lambda: socket.create_connection(("1.1.1.1", 443), 3)):
    try:
        attempt()
        print("reached")
    except OSError as error:
        print(type(error).__name__)
'`,
	);
	assert.equal(python.code, 0, python.out);
	const failures = python.out.split("\n");
	assert.equal(failures.length, 2, python.out);
	assert.ok(!failures.includes("reached"), python.out);
});

test("the skills are in place, read-only, as is the daemon", { skip }, async () => {
	const render = skills.find((file) => file.path === "docx/scripts/render.py") ?? assert.fail("no docx skill");
	const sum = createHash("sha256").update(render.bytes).digest("hex");
	assert.equal((await sh(env(1), "sha256sum /opt/mamilou/skills/docx/scripts/render.py | cut -d' ' -f1")).out, sum);
	for (const place of ["/opt/mamilou/skills", "/opt/mamilou/skills/docx", "/opt/mamilou/bin"]) {
		assert.notEqual((await sh(env(1), `touch ${place}/x`)).code, 0, place);
	}
	assert.notEqual((await sh(env(1), "rm -f /opt/mamilou/skills/docx/SKILL.md")).code, 0);
	assert.notEqual((await sh(env(1), "echo > /opt/mamilou/bin/pi-env")).code, 0);
	assert.equal((await env(1).writeFile("/opt/mamilou/skills/docx/SKILL.md", "mine", context)).ok, false);
	const mounts = await sh(env(1), "awk '$5 ~ \"^/opt/mamilou\" { print $5, substr($6, 1, 2) }' /proc/self/mountinfo");
	assert.deepEqual(mounts.out.split("\n").sort(), ["/opt/mamilou/bin ro", "/opt/mamilou/skills ro"]);
});

test("the docx skill makes a Word file, LibreOffice renders it, and the PDF reads back", { skip }, async () => {
	const three = env(3);
	const made = await sh(
		three,
		`python3 -c '
from docx import Document
document = Document()
document.add_heading("Mamilou", 0)
document.add_paragraph("Bonjour from the sandbox")
document.save("letter.docx")
' && python3 /opt/mamilou/skills/docx/scripts/render.py letter.docx`,
	);
	assert.equal(made.code, 0, made.out);
	assert.deepEqual(made.out.split("\n"), ["render-letter/page-1.png"]);
	assert.match((await sh(three, "pdftotext render-letter/letter.pdf -")).out, /Bonjour from the sandbox/);
	// What `read` gets of them, through the conversation's daemon.
	const pdf = await three.readBinaryFile("/work/3/render-letter/letter.pdf", context);
	assert.ok(pdf.ok && Buffer.from(pdf.value.subarray(0, 5)).toString() === "%PDF-", "the PDF reads back");
	const page = await three.readBinaryFile("render-letter/page-1.png", context);
	assert.ok(page.ok && Buffer.from(page.value.subarray(1, 4)).toString() === "PNG", "the page reads back");
	// And LibreOffice by hand, as the skill tells the model to convert a file.
	const converted = await sh(
		three,
		"soffice --headless --convert-to pdf letter.docx >/dev/null && pdftotext letter.pdf -",
	);
	assert.match(converted.out, /Bonjour from the sandbox/);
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

test("read's copy of an image keeps the greys of a 16-bit scan, and nothing of it stays behind", { skip }, async () => {
	const made = `python3 -c '
from PIL import Image
scan = Image.new("I;16", (256, 100))
scan.putdata([grey * 257 for _ in range(100) for grey in range(256)])
scan.save("scan.png")
'`;
	assert.deepEqual(await sh(env(1), made), { code: 0, out: "" });
	// What Pi Durable's `read` would be given, looked at in the sandbox instead of sent to a model.
	const greys = `python3 -c '
import sys
from PIL import Image
copy = Image.open(sys.argv[1])
print(copy.format, copy.mode, [round(copy.getpixel((x, 50))[0] / 64) for x in (0, 64, 128, 192, 255)])
'`;
	const read = {
		name: "read",
		execute: async ({ path }: { path: string }) => ({
			output: [{ type: "text", text: (await sh(env(1), `${greys} ${path}`)).out }],
		}),
	} as unknown as ToolRegistration;
	const api = { env: env(1) } as unknown as ToolExecutionApi;
	const result = await readImageCopy(read, { path: "scan.png" }, api, context);
	assert.deepEqual(result, { output: [{ type: "text", text: "JPEG RGB [0, 1, 2, 3, 4]" }] });
	assert.equal((await sh(env(1), "ls -A /tmp | grep -v '^x$'")).out, "");
});

test("an idle conversation's container is removed, and its folder stays for the next one", { skip }, async () => {
	// Idle, then the daemon's exit or its removal by force, then Docker's own removal: polled, for a slow machine.
	const deadline = Date.now() + IDLE_MS + 20_000;
	while ((await containers()).length > 0 && Date.now() < deadline) {
		await delay(250);
	}
	assert.deepEqual(await containers(), [], "every container went once its daemon was idle");
	assert.equal((await sh(env(1), "cat notes/today.md")).out, "one\ntwo");
});

test("a new conversation finds its folder empty, whoever had its number before, and keeps its files after a restart", {
	skip,
}, async () => {
	const nine = async (command: string) => {
		const sandbox = open();
		try {
			return await sh(sandbox.env({ conversationId: 9 as ConversationId, read: {} as never }), command);
		} finally {
			sandbox.close();
		}
	};
	const before = await nine("mkdir -p trip && echo surprise > trip/plan.txt && chmod 500 trip && ls -A");
	assert.deepEqual(before, { code: 0, out: "trip" });
	unused.add(9 as ConversationId);
	assert.deepEqual(await nine("ls -A; stat -c '%u %a' .; echo mine > note.txt"), { code: 0, out: "100009 700" });
	assert.equal(unused.size, 0);
	assert.deepEqual(await nine("ls -A"), { code: 0, out: "note.txt" });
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
