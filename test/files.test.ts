// Files: what the store keeps and sweeps, what a file's bytes say it is, how uploads and assets are named in the
// workspace, how they reach it and artifacts leave it, and a message with files sent through the agent without a sandbox.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { EntryRecord, ToolExecutionApi, ToolRegistration } from "@earendil-works/pi-durable";

/** Every request in these tests is the owner's, as without Cloudflare Access. */
const OWNER = "me@localhost";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-files-"));
delete process.env.MODELS;
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const files = await import("../src/agent/files.ts");
const { addUploads, cleanName, FileTooLarge, fileType, isInlineImage, keepAsset, openFileStore } = files;
const { artifactPath, workspaceExtension } = await import("../src/agent/workspace.ts");
const { ARTIFACT_TOOL } = await import("../src/agent/files.ts");

const context = BACKGROUND_CONTEXT;
const bytes = (text: string) => new TextEncoder().encode(text);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 16]);
const ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 20, 0, 0, 0]);
const tempStore = () => openFileStore(mkdtempSync(join(tmpdir(), "mamilou-store-")));

test("a result's assets are its one picture or file, or each picture it showed together, and nothing else", () => {
	const shown = (name: string, extra: Record<string, unknown> = {}) => ({
		asset: { sha: "a".repeat(64), name, size: 10, type: "image/png", origin: "asset" },
		source: { site: "Wikimedia Commons", url: `https://commons.wikimedia.org/wiki/File:${name}`, title: name },
		shown: true,
		...extra,
	});
	const names = (details: unknown) => files.assetsOf(details).map((asset) => asset.asset.name);
	assert.deepEqual(names(shown("one.png")), ["one.png"]);
	assert.deepEqual(names({ pictures: [shown("a.png", { caption: "A" }), shown("b.png")] }), ["a.png", "b.png"]);
	assert.deepEqual(
		names({ pictures: [shown("a.png"), shown("b.png", { source: { url: "javascript:alert(1)" } }), "x"] }),
		["a.png"],
		"a picture whose source is no web page is left out",
	);
	assert.deepEqual(names({ pictures: [shown("c.png", { caption: 3 })] }), [], "a caption is text or nothing");
	assert.deepEqual(names(undefined), []);
	assert.deepEqual(names({ artifact: {} }), []);
});

test("a file's type comes from its bytes, and from its name only among the formats the bytes allow", () => {
	assert.equal(fileType(PNG, "notes.txt"), "image/png");
	assert.equal(fileType(bytes("%PDF-1.7\n"), "scan"), "application/pdf");
	assert.equal(fileType(ZIP, "budget.xlsx"), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
	assert.equal(fileType(ZIP, "budget.pdf"), "application/zip");
	assert.equal(fileType(bytes("a,b\n1,2\n"), "data.csv"), "text/csv");
	// HTML named like a picture is text, never an image a page would show.
	assert.equal(fileType(bytes("<script>alert(1)</script>"), "photo.png"), "text/plain");
	assert.equal(fileType(bytes("<svg xmlns='http://www.w3.org/2000/svg'/>"), "logo.svg"), "image/svg+xml");
	assert.equal(fileType(new Uint8Array([0, 1, 2, 255]), "blob.bin"), "application/octet-stream");
	assert.equal(fileType(new Uint8Array([0, 0, 0, 24, ...bytes("ftypheic")]), "IMG_0001.HEIC"), "image/heic");
	// Text cut in the middle of a character still reads as text.
	assert.equal(fileType(bytes("café").subarray(0, 4), "a.txt"), "text/plain");

	assert.ok(isInlineImage("image/png"));
	assert.ok(!isInlineImage("image/svg+xml"));
	assert.ok(!isInlineImage("image/heic"));
});

test("a file name keeps its last path segment, loses control characters, and is cut keeping its extension", () => {
	assert.equal(cleanName("C:\\Users\\me\\facture.pdf"), "facture.pdf");
	assert.equal(cleanName("../../etc/passwd"), "passwd");
	assert.equal(cleanName("a\u0000b\nc.txt"), "abc.txt");
	assert.equal(cleanName(".."), "file");
	assert.equal(cleanName("   "), "file");
	const long = cleanName(`${"x".repeat(300)}.docx`);
	assert.equal(long.length, 120);
	assert.ok(long.endsWith(".docx"));
	// The cut never leaves half an emoji, and a lone surrogate from a model's string is replaced.
	const emoji = cleanName(`${"a".repeat(115)}😀😀😀😀.txt`);
	assert.ok(emoji.isWellFormed());
	assert.equal(emoji, `${"a".repeat(115)}.txt`, "the emoji the cut fell in is left out whole");
	assert.equal(cleanName("a\ud83d.txt"), "a\ufffd.txt");
	// Nor anything a reader cannot see, which could pass `fdp.exe` off as `exe.pdf` or hide words from the prompt.
	assert.equal(cleanName("photo\u202Egnp.exe"), "photognp.exe");
	assert.equal(cleanName("report\u{E0049}\u{E0047}.pdf"), "report.pdf");
});

test("the store keeps one copy per content, and refuses a file past the limit leaving nothing behind", async () => {
	const store = tempStore();
	const first = await store.put([bytes("hello "), bytes("world")]);
	const again = await store.put([bytes("hello world")]);
	assert.equal(first.sha, again.sha);
	assert.equal(first.size, 11);
	assert.equal((await store.read(first.sha)).toString(), "hello world");
	assert.equal(await store.size("0".repeat(64)), undefined);
	assert.throws(() => store.path("../app.sqlite"));

	await assert.rejects(store.put([new Uint8Array(6), new Uint8Array(6)], 10), FileTooLarge);
	assert.deepEqual(readdirSync(join(store.path(first.sha), "..")), [first.sha]);
});

test("the sweep removes the stored files no conversation lists, once they are a day old", async () => {
	const store = tempStore();
	const kept = await store.put([bytes("listed")]);
	const dropped = await store.put([bytes("never sent")]);
	assert.equal(await store.sweep(new Set([kept.sha])), 0, "an upload of today may still be sent");
	assert.equal(await store.sweep(new Set([kept.sha]), Date.now() + 2 * 24 * 60 * 60 * 1000), 1);
	assert.notEqual(await store.size(kept.sha), undefined);
	assert.equal(await store.size(dropped.sha), undefined);
});

test("a message's uploads get names of their own in the workspace, and a retried send lists nothing twice", () => {
	const list: import("../src/agent/files.ts").StoredFile[] = [];
	const upload = (sha: string, name: string) => ({ sha: sha.repeat(64), name, size: 1, type: "text/plain" });

	assert.deepEqual(
		addUploads(list, [upload("a", "facture.pdf")]).map((file) => file.name),
		["facture.pdf"],
	);
	// Another file under the same name is numbered; the same file again keeps its name.
	assert.deepEqual(
		addUploads(list, [upload("b", "facture.pdf"), upload("a", "facture.pdf")]).map((file) => file.name),
		["facture (2).pdf", "facture.pdf"],
	);
	// A retried send finds what the first one listed.
	assert.deepEqual(
		addUploads(list, [upload("b", "facture.pdf")]).map((file) => file.name),
		["facture (2).pdf"],
	);
	assert.equal(list.length, 2);
	assert.ok(list.every((file) => file.origin === "upload"));
});

/**
 * A workspace in memory: the few operations the workspace extension uses, on a map of paths to bytes. A command is the
 * Pillow script that copies an image for `read`: it writes JPEG bytes to its target and prints `printed`, or fails with
 * `failure` as its last line.
 */
function memoryEnv(workspace: Map<string, Uint8Array>, image: { printed?: string; failure?: string } = {}) {
	const ok = <T>(value: T) => ({ ok: true as const, value });
	const missing = (path: string) => ({ ok: false as const, error: new Error(`not found: ${path}`) });
	return {
		writes: 0,
		commands: [] as string[][],
		temps: 0,
		async exists(path: string) {
			return ok(workspace.has(path));
		},
		async writeFile(path: string, content: Uint8Array) {
			this.writes += 1;
			workspace.set(path, content);
			return ok(undefined);
		},
		async createTempFile(options: { prefix: string; suffix: string }) {
			this.temps += 1;
			const path = `/tmp/${options.prefix}${this.temps}${options.suffix}`;
			workspace.set(path, new Uint8Array());
			return ok(path);
		},
		async remove(path: string) {
			workspace.delete(path);
			return ok(undefined);
		},
		async exec(command: string[], options: { onOutput: (text: string, context: unknown, info: object) => void }) {
			this.commands.push(command);
			if (image.failure !== undefined) {
				options.onOutput(`Traceback (most recent call last):\n${image.failure}\n`, context, { stream: "stderr" });
				return ok({ exitCode: 1 });
			}
			workspace.set(command[5] ?? "", JPEG);
			options.onOutput(`${image.printed ?? ""}\n`, context, { stream: "stdout" });
			return ok({ exitCode: 0 });
		},
		async openBinaryReader(path: string) {
			const content = workspace.get(path);
			if (content === undefined) {
				return missing(path);
			}
			return ok({
				info: async () => ok({ size: content.byteLength }),
				read: async (offset: number, length: number) => ok(content.subarray(offset, offset + length)),
				close: async () => undefined,
			});
		},
	};
}

/** A tool call's API around one conversation's `app.files` document. */
function toolApi(
	env: ReturnType<typeof memoryEnv>,
	doc: { files: import("../src/agent/files.ts").StoredFile[]; removed?: import("../src/agent/files.ts").RemovedFile[] },
) {
	return {
		conversationId: 3,
		env,
		now: () => 1_000,
		snapshot: async () => doc,
		// The conversation is there, and its thread, which is `doc` too, is not deleted.
		commit: async (change: (tx: unknown) => unknown) =>
			change({ doc: async () => doc, conversation: async (id: number) => ({ id }) }),
	} as unknown as ToolExecutionApi;
}

test("attachments are copied into the workspace before a coding tool runs, never over a file the assistant changed", async () => {
	const store = tempStore();
	const stored = await store.put([bytes("Total: 42 €")]);
	const doc = {
		files: [{ sha: stored.sha, name: "facture.txt", size: stored.size, type: "text/plain", origin: "upload" as const }],
	};
	const workspace = new Map<string, Uint8Array>();
	const env = memoryEnv(workspace);
	const seen: string[] = [];
	const read = {
		name: "read",
		execute: async () => {
			seen.push(new TextDecoder().decode(workspace.get("attachments/facture.txt")));
			return {};
		},
	} as unknown as ToolRegistration;

	const wrap = workspaceExtension(store).wraps?.find((candidate) => "tool" in candidate && candidate.tool === "read");
	assert.ok(wrap !== undefined && "tool" in wrap);
	const wrapped = wrap.wrap(read);
	await wrapped.execute({}, toolApi(env, doc), context);
	assert.deepEqual(seen, ["Total: 42 €"]);

	// The assistant edits it; neither this process nor the next one copies it again.
	workspace.set("attachments/facture.txt", bytes("edited"));
	await wrapped.execute({}, toolApi(env, doc), context);
	const restarted = workspaceExtension(store).wraps?.find(
		(candidate) => "tool" in candidate && candidate.tool === "read",
	);
	assert.ok(restarted !== undefined && "tool" in restarted);
	await restarted.wrap(read).execute({}, toolApi(env, doc), context);
	assert.deepEqual(seen, ["Total: 42 €", "edited", "edited"]);
	assert.equal(env.writes, 1);
});

test("a file the person deleted leaves the workspace once, before the next command, and one listed there later is copied", async () => {
	const store = tempStore();
	const later = await store.put([bytes("Total: 43 €")]);
	const doc = {
		files: [] as import("../src/agent/files.ts").StoredFile[],
		removed: [
			{ sha: "a".repeat(64), name: "facture.txt", origin: "upload" as const, path: "attachments/facture.txt" },
			{ sha: "b".repeat(64), name: "Budget.csv", origin: "artifact" as const, path: "out/budget.csv" },
		],
	};
	const workspace = new Map([
		["attachments/facture.txt", bytes("Total: 42 €")],
		["out/budget.csv", bytes("month,total")],
	]);
	const env = memoryEnv(workspace);
	const read = { name: "read", execute: async () => ({}) } as unknown as ToolRegistration;
	const wrap = workspaceExtension(store).wraps?.find((candidate) => "tool" in candidate && candidate.tool === "read");
	assert.ok(wrap !== undefined && "tool" in wrap);
	await wrap.wrap(read).execute({}, toolApi(env, doc), context);
	assert.deepEqual([...workspace.keys()], [], "the attachment and the file Mamilou handed over are gone");
	assert.deepEqual(
		doc.removed.map((removed) => removed.path),
		[undefined, undefined],
		"the list stops naming them: each is removed once",
	);
	// A new upload of that name lands there again, and stays, after a restart too.
	doc.files.push({ sha: later.sha, name: "facture.txt", size: later.size, type: "text/plain", origin: "upload" });
	const restarted = workspaceExtension(store).wraps?.find(
		(candidate) => "tool" in candidate && candidate.tool === "read",
	);
	assert.ok(restarted !== undefined && "tool" in restarted);
	await restarted.wrap(read).execute({}, toolApi(env, doc), context);
	assert.equal(new TextDecoder().decode(workspace.get("attachments/facture.txt")), "Total: 43 €");
});

test("a file in a folder the conversation made read-only still leaves its workspace: its user gives itself write back", async () => {
	const store = tempStore();
	const doc = {
		files: [] as import("../src/agent/files.ts").StoredFile[],
		removed: [{ sha: "a".repeat(64), name: "plan.pdf", origin: "library" as const, path: "project/plan.pdf" }],
	};
	const workspace = new Map([["project/plan.pdf", bytes("private")]]);
	const env = memoryEnv(workspace);
	// `project/` lost its write permission: removing fails until the conversation's user restores it.
	let writable = false;
	const remove = env.remove.bind(env);
	const failing = env as unknown as { remove: (path: string) => Promise<unknown>; exec: unknown };
	failing.remove = async (path: string) =>
		writable ? remove(path) : { ok: false as const, error: new Error(`permission denied: ${path}`) };
	failing.exec = async (command: string[]) => {
		env.commands.push(command);
		writable = command.join(" ").includes("chmod -R u+rwX");
		return { ok: true as const, value: { exitCode: 0 } };
	};
	const read = { name: "read", execute: async () => ({}) } as unknown as ToolRegistration;
	const wrap = workspaceExtension(store).wraps?.find((candidate) => "tool" in candidate && candidate.tool === "read");
	assert.ok(wrap !== undefined && "tool" in wrap);
	await wrap.wrap(read).execute({}, toolApi(env, doc), context);
	assert.deepEqual([...workspace.keys()], [], "the project's file is gone");
	assert.equal(env.commands.at(-1)?.at(-1), "project", "only the path's first folder is made writable again");
});

test("an artifact's path in the workspace is the one its last create_artifact call named", () => {
	const artifact = { sha: "c".repeat(64), name: "Budget.csv", size: 3, type: "text/csv", origin: "artifact" as const };
	const call = (id: string, path: string) =>
		({
			model: [{ role: "assistant", content: [{ type: "toolCall", id, name: ARTIFACT_TOOL, arguments: { path } }] }],
		}) as unknown as EntryRecord;
	const result = (id: string, made: typeof artifact) =>
		({
			model: [{ role: "toolResult", toolCallId: id, toolName: ARTIFACT_TOOL, details: { artifact: made } }],
		}) as unknown as EntryRecord;
	const entries = [
		call("c1", "draft.csv"),
		result("c1", { ...artifact, sha: "d".repeat(64) }),
		call("c2", "out/budget.csv"),
		result("c2", artifact),
	];
	assert.equal(artifactPath(entries, artifact), "out/budget.csv");
	assert.equal(artifactPath(entries, { ...artifact, name: "other.csv" }), undefined);
});

test("an asset gets a name of its own in assets/, apart from the uploads, and is copied there before a coding tool runs", async () => {
	const store = tempStore();
	const upload = await store.put([bytes("not a picture")]);
	const doc = {
		files: [
			{ sha: upload.sha, name: "chien.png", size: upload.size, type: "text/plain", origin: "upload" as const },
		] as import("../src/agent/files.ts").StoredFile[],
	};
	const workspace = new Map<string, Uint8Array>();
	const env = memoryEnv(workspace);
	const api = toolApi(env, doc);

	// An upload's name is no matter: an asset's names are among the assets.
	const first = await keepAsset(store, api, context, PNG, "chien.png");
	assert.equal(first.name, "chien.png");
	assert.equal(first.type, "image/png");
	assert.equal(first.origin, "asset");
	// Other bytes under the same name are numbered; the same ones again are the asset already listed.
	const other = new Uint8Array([...PNG, 1]);
	assert.equal((await keepAsset(store, api, context, other, "chien.png")).name, "chien (2).png");
	assert.deepEqual(await keepAsset(store, api, context, PNG, "chien.png"), first);
	assert.equal(doc.files.length, 3);

	const read = { name: "read", execute: async () => ({}) } as unknown as ToolRegistration;
	const wrap = workspaceExtension(store).wraps?.find((candidate) => "tool" in candidate && candidate.tool === "read");
	assert.ok(wrap !== undefined && "tool" in wrap);
	await wrap.wrap(read).execute({}, api, context);
	assert.deepEqual([...workspace.keys()].sort(), ["assets/chien (2).png", "assets/chien.png", "attachments/chien.png"]);
	assert.deepEqual(workspace.get("assets/chien.png"), Buffer.from(PNG));
});

test("read gets an image as the copy Pillow makes in the workspace, and any other file as it is", async () => {
	const doc = { files: [] as import("../src/agent/files.ts").StoredFile[] };
	const workspace = new Map([
		["attachments/IMG_4821.jpg", JPEG],
		["chart.png", PNG],
		["notes.txt", bytes("Milk")],
	]);
	const reads: { path: string; content: Uint8Array | undefined }[] = [];
	const read = {
		name: "read",
		execute: async (args: { path: string }) => {
			reads.push({ path: args.path, content: workspace.get(args.path) });
			return {
				output: [],
				diagnostics: [{ severity: "info", code: "image", message: "Read image file [image/jpeg]." }],
			};
		},
	} as unknown as ToolRegistration;
	const readWith = (env: ReturnType<typeof memoryEnv>, path: string) => {
		const wrap = workspaceExtension(tempStore()).wraps?.find(
			(candidate) => "tool" in candidate && candidate.tool === "read",
		);
		assert.ok(wrap !== undefined && "tool" in wrap);
		return wrap.wrap(read).execute({ path }, toolApi(env, doc), context);
	};

	// A phone photo held upright comes back upright and within the size models take, with a note for coordinates.
	const photo = memoryEnv(workspace, { printed: "3024x4032 1500x2000" });
	const result = await readWith(photo, "attachments/IMG_4821.jpg");
	const [program, isolated, flag, , source, target, width, height] = photo.commands[0] ?? [];
	assert.deepEqual(
		[program, isolated, flag, source, width, height],
		["python3", "-I", "-c", "attachments/IMG_4821.jpg", "2000", "2000"],
	);
	assert.deepEqual(reads, [{ path: target, content: JPEG }]);
	assert.deepEqual(
		result.diagnostics?.map((diagnostic) => diagnostic.message),
		[
			"Read image file [image/jpeg].",
			"Resized from 3024x4032 to 1500x2000. Multiply coordinates by 2.02 to map them to the original.",
		],
	);
	assert.ok(target !== undefined && !workspace.has(target), "the copy is removed");

	// A small image goes through Pillow too, and needs no note; a file that is no image is read as it is.
	const small = memoryEnv(workspace, { printed: "800x600 800x600" });
	assert.equal((await readWith(small, "chart.png")).diagnostics?.length, 1);
	await readWith(small, "notes.txt");
	assert.equal(small.commands.length, 1);
	assert.deepEqual(
		reads.slice(1).map((call) => call.path),
		["/tmp/image-1.jpg", "notes.txt"],
	);

	// A file Pillow cannot read says why, and leaves no copy behind.
	const broken = memoryEnv(workspace, { failure: "PIL.UnidentifiedImageError: cannot identify image file" });
	await assert.rejects(
		readWith(broken, "attachments/IMG_4821.jpg"),
		/Cannot read attachments\/IMG_4821.jpg as an image: PIL.UnidentifiedImageError: cannot identify image file/,
	);
	assert.ok(![...workspace.keys()].some((path) => path.startsWith("/tmp/")));
});

test("create_artifact keeps a snapshot of a workspace file and lists it once, as an artifact", async () => {
	const store = tempStore();
	const workspace = new Map([["out/budget.csv", bytes("month,total\njan,42\n")]]);
	const env = memoryEnv(workspace);
	const doc = { files: [] as import("../src/agent/files.ts").StoredFile[] };
	const tool = workspaceExtension(store).tools?.find((candidate) => candidate.name === ARTIFACT_TOOL);
	assert.ok(tool !== undefined);

	const result = await tool.execute({ path: "out/budget.csv", name: "Budget 2026.csv" }, toolApi(env, doc), context);
	const artifact = (result.details as { artifact: import("../src/agent/files.ts").StoredFile }).artifact;
	assert.equal(artifact.name, "Budget 2026.csv");
	assert.equal(artifact.type, "text/csv");
	assert.equal(artifact.origin, "artifact");
	assert.equal((await store.read(artifact.sha)).toString(), "month,total\njan,42\n");

	// Run again, as after a crash: still one card's worth in the list.
	await tool.execute({ path: "out/budget.csv", name: "Budget 2026.csv" }, toolApi(env, doc), context);
	assert.deepEqual(doc.files, [artifact]);

	await assert.rejects(tool.execute({ path: "missing.txt" }, toolApi(env, doc), context), /Cannot open missing.txt/);
});

test("create_artifact as a conversation's first call finds an attachment, put in the workspace before it reads", async () => {
	const store = tempStore();
	const stored = await store.put([bytes("Total: 42 €")]);
	const upload = {
		sha: stored.sha,
		name: "facture.txt",
		size: stored.size,
		type: "text/plain",
		origin: "upload" as const,
	};
	const doc = { files: [upload] as import("../src/agent/files.ts").StoredFile[] };
	const workspace = new Map<string, Uint8Array>();
	const tool = workspaceExtension(store).tools?.find((candidate) => candidate.name === ARTIFACT_TOOL);
	assert.ok(tool !== undefined);

	// No coding tool ran before it: the attachment is in the workspace only if this call puts it there.
	const result = await tool.execute({ path: "attachments/facture.txt" }, toolApi(memoryEnv(workspace), doc), context);
	const artifact = (result.details as { artifact: import("../src/agent/files.ts").StoredFile }).artifact;
	assert.deepEqual([artifact.sha, artifact.name, artifact.origin], [stored.sha, "facture.txt", "artifact"]);
	assert.deepEqual(doc.files, [upload, artifact], "the attachment stays listed, beside what was handed over");
});

test("without a sandbox, a text file goes in the message, and a file the model cannot read is refused", async () => {
	const { context: agentContext, openAgent } = await import("../src/agent/agent.ts");
	const { BadFile } = await import("../src/agent/files.ts");
	const agent = await openAgent();
	try {
		const text = await agent.upload(
			(async function* () {
				yield bytes("Milk\nEggs\n");
			})(),
			"courses.txt",
		);
		assert.ok(text.ok);
		const pdf = await agent.upload(
			(async function* () {
				yield bytes("%PDF-1.7\n");
			})(),
			"facture.pdf",
		);
		assert.deepEqual(pdf, { ok: false, reason: "needs_computer" });
		// The model sees an image only by reading it in the workspace: the app decodes none.
		const photo = await agent.upload(
			(async function* () {
				yield JPEG;
			})(),
			"IMG_4821.jpg",
		);
		assert.deepEqual(photo, { ok: false, reason: "needs_computer" });

		const id = await agent
			.as(OWNER)
			.start({ text: "", files: [{ sha: text.file.sha, name: "courses.txt" }] }, "files-text-message", "en");
		const conversation = await agent.as(OWNER).get(id);
		assert.ok(conversation !== undefined);
		const entries = (await conversation.entries({ order: "ascending" }, 10, undefined, agentContext)).items;
		const message = entries.find((entry) => entry.kind === files.MESSAGE);
		assert.ok(message !== undefined);
		assert.deepEqual(
			(message.data as import("../src/agent/files.ts").MessageData).files.map((file) => file.name),
			["courses.txt"],
		);
		const sent = message.model?.find((candidate) => candidate.role === "user");
		assert.match(JSON.stringify(sent?.content), /<file name=\\"courses.txt\\">\\nMilk\\nEggs/);
		assert.equal((await agent.as(OWNER).file(id, text.file.sha))?.name, "courses.txt");
		assert.equal(await agent.as(OWNER).file(id, "f".repeat(64)), undefined);
		assert.deepEqual((await agent.as(OWNER).library.context(id)).removed, []);

		// The thread is titled after its files when the message has no text. The answer is awaited too, so closing the
		// agent does not cut it off.
		const deadline = Date.now() + 10_000;
		const answered = async () =>
			(await conversation.entries({}, 20, undefined, agentContext)).items.some(
				(entry) => entry.kind === "pi.assistant",
			);
		while (Date.now() < deadline && !(await answered())) {
			await sleep(20);
		}
		assert.ok((await agent.as(OWNER).list("en")).find((chat) => chat.id === id)?.title.includes("courses.txt"));

		await assert.rejects(
			agent.as(OWNER).start({ text: "hi", files: [{ sha: "e".repeat(64), name: "gone.txt" }] }, "files-missing", "en"),
			BadFile,
		);
		// A file its upload refused is refused again if a forged form names it.
		const refused = createHash("sha256").update("%PDF-1.7\n").digest("hex");
		await assert.rejects(
			agent.as(OWNER).start({ text: "hi", files: [{ sha: refused, name: "facture.pdf" }] }, "files-refused", "en"),
			BadFile,
		);

		// Deleted by the person: no longer the conversation's, so not served, and named among the deleted ones, by its
		// bytes and name, for the transcript and the panel. Once only.
		assert.equal(await agent.as(OWNER).removeFile(id, text.file.sha, "courses.txt"), true);
		assert.equal(await agent.as(OWNER).file(id, text.file.sha), undefined);
		assert.deepEqual((await agent.as(OWNER).library.context(id)).removed, [`${text.file.sha}/courses.txt`]);
		assert.equal(await agent.as(OWNER).removeFile(id, text.file.sha, "courses.txt"), false);
	} finally {
		await agent.close();
	}
});
