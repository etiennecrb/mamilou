// Files: what the store keeps and sweeps, what a file's bytes say it is, how uploads and assets are named in the
// workspace, how they reach it and artifacts leave it, and a message with files sent through the agent without a sandbox.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/chord/context";
import type { ConversationId, EntryRecord, ToolExecutionApi, ToolRegistration } from "@earendil-works/pi-durable";
import { FileError } from "@earendil-works/pi-durable/env";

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
const { MESSAGE } = await import("../src/agent/message-model.ts");
const { addUploads, cleanName, FileTooLarge, fileType, isInlineImage, keepAsset, numbered, openFileStore } = files;
const { artifactPath, handOvers, inWorkspace } = await import("../src/agent/artifacts.ts");
const { workspaceExtension } = await import("../src/agent/workspace.ts");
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

test("a file name is cut to what a file system takes, in bytes too, splitting no character", () => {
	for (const word of ["日本語の長い題名", "Ελληνικά", "👩‍👧‍👦🎂"]) {
		const name = cleanName(`${word.repeat(20)}.pdf`);
		assert.ok(Buffer.byteLength(numbered(name, 100)) <= 255, "a number after it included");
		assert.ok(name.endsWith(".pdf") && name.length > 60 && name.isWellFormed(), name);
	}
});

test("a size reads in the unit that it rounds to, for the model and on the page", async () => {
	const { formatBytes } = await import("../src/ui/files.tsx");
	/** French writes the space before its unit as one that does not break. */
	const spaced = (size: string) => size.replace(/\s/g, " ");
	const sizes = (bytes: number) =>
		[files.formatSize(bytes), formatBytes(bytes, "en"), formatBytes(bytes, "fr")].map(spaced);
	assert.deepEqual(sizes(999), ["999 bytes", "999 bytes", "999 octets"]);
	assert.deepEqual(sizes(1_240), ["1.2 kB", "1.2 kB", "1,2 ko"]);
	assert.deepEqual(sizes(999_949), ["999.9 kB", "999.9 kB", "999,9 ko"]);
	assert.deepEqual(sizes(999_950), ["1.0 MB", "1 MB", "1 Mo"], "never 1000 kB");
	assert.deepEqual(sizes(3_400_000), ["3.4 MB", "3.4 MB", "3,4 Mo"]);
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

test("a file is stored whole when the system writes a chunk of it in parts", async (context) => {
	const store = tempStore();
	const whole = "0123456789".repeat(100);
	const handle = await open(store.path((await store.put([bytes("any")])).sha));
	type Write = (chunk: Uint8Array, offset?: number, length?: number) => Promise<unknown>;
	const prototype: { write: Write } = Object.getPrototypeOf(handle);
	await handle.close();
	const { write } = prototype;
	// A nearly full disk takes what it has room for, and says how much that was.
	context.mock.method(prototype, "write", function (this: unknown, chunk: Uint8Array) {
		return write.call(this, chunk, 0, Math.ceil(chunk.byteLength / 2));
	});
	const { sha, size } = await store.put([bytes(whole)]);
	assert.equal(size, whole.length);
	assert.equal((await store.read(sha)).toString("utf8"), whole);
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
	// Nor does the file sent again under its first name, once the other file that had it is deleted.
	list.shift();
	assert.deepEqual(
		addUploads(list, [upload("b", "facture.pdf"), upload("c", "facture.pdf")]).map((file) => file.name),
		["facture (2).pdf", "facture.pdf"],
	);
	assert.equal(list.length, 2);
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
		async absolutePath(path: string) {
			return ok(path);
		},
		async createTempDir(prefix: string) {
			this.temps += 1;
			const path = `/tmp/${prefix}${this.temps}`;
			workspace.set(path, new Uint8Array());
			return ok(path);
		},
		async remove(path: string, options: { recursive?: boolean } = {}, context?: Context) {
			if (context?.abortSignal?.aborted === true) {
				return { ok: false as const, error: new FileError("aborted", "aborted", path) };
			}
			for (const there of workspace.keys()) {
				if (there === path || (options.recursive === true && there.startsWith(`${path}/`))) {
					workspace.delete(there);
				}
			}
			return ok(undefined);
		},
		async renameFile(from: string, to: string) {
			const content = workspace.get(from);
			if (content === undefined) {
				return missing(from);
			}
			workspace.delete(from);
			workspace.set(to, content);
			return ok(undefined);
		},
		async exec(command: string[], options: { onOutput: (text: string, context: unknown, info: object) => void }) {
			this.commands.push(command);
			// Only the shrinking of an image does something here.
			if (command[0] !== "python3") {
				return ok({ exitCode: 0 });
			}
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
	doc: {
		files: import("../src/agent/files.ts").StoredFile[];
		removed?: import("../src/agent/files.ts").RemovedFile[];
		restore?: import("../src/agent/files.ts").HandedOver[];
	},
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
		writable
			? remove(path)
			: { ok: false as const, error: new FileError("permission_denied", `EACCES: ${path}`, path) };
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

	// Handed over by a path from the root, in a conversation a fork reads: the fork has it in its own directory, at the
	// same place, so that is where a deletion there removes it. A path outside the directory stays as it was given.
	const from = (id: number, entry: EntryRecord) => ({ ...entry, conversationId: id as ConversationId });
	const parents = [from(7, call("c3", "/work/7/out/budget.csv")), from(7, result("c3", artifact))];
	assert.equal(artifactPath(parents, artifact), "out/budget.csv");
	const outside = [from(7, call("c4", "/tmp/budget.csv")), from(7, result("c4", artifact))];
	assert.equal(artifactPath(outside, artifact), "/tmp/budget.csv");
});

test("a history's hand-overs are its create_artifact results that made a file, each with its call's path and conversation", () => {
	const artifact = (sha: string, name: string) =>
		({ sha: sha.repeat(64), name, size: 3, type: "text/plain", origin: "artifact" }) as const;
	const entry = (id: number, message: object) =>
		({ conversationId: id as ConversationId, model: [message] }) as unknown as EntryRecord;
	const call = (id: string, name: string, path: unknown) => ({
		role: "assistant",
		content: [{ type: "toolCall", id, name, arguments: { path } }],
	});
	const result = (id: string, toolName: string, details?: object) => ({
		role: "toolResult",
		toolCallId: id,
		toolName,
		details,
	});
	const entries = [
		entry(7, call("c1", ARTIFACT_TOOL, "slides.md")),
		entry(7, result("c1", ARTIFACT_TOOL, { artifact: artifact("a", "slides.md") })),
		// A call that failed made nothing, a call without a path names none, and another tool's file is no hand-over.
		entry(7, call("c2", ARTIFACT_TOOL, "missing.md")),
		entry(7, result("c2", ARTIFACT_TOOL)),
		entry(7, call("c3", ARTIFACT_TOOL, 3)),
		entry(7, result("c3", ARTIFACT_TOOL, { artifact: artifact("b", "three") })),
		entry(7, call("c4", "write", "notes.md")),
		entry(7, result("c4", "write", { artifact: artifact("c", "notes.md") })),
		// In the fork that reads them, its own come after its parent's.
		entry(9, call("c5", ARTIFACT_TOOL, "./slides.md")),
		entry(9, result("c5", ARTIFACT_TOOL, { artifact: artifact("d", "Slides, shorter.md") })),
	];
	assert.deepEqual(
		handOvers(entries).map((made) => [made.file.name, made.path, made.conversationId]),
		[
			["slides.md", "slides.md", 7],
			["Slides, shorter.md", "./slides.md", 9],
		],
	);
});

test("a path is in a conversation's workspace when it is under its directory, however it is spelled", () => {
	const inside = (path: string) => inWorkspace(path, 7 as ConversationId);
	assert.equal(inside("out/chart.png"), "out/chart.png");
	assert.equal(inside("./a.txt"), "a.txt", "two spellings of one path are one");
	assert.equal(inside("out/../a.txt"), "a.txt");
	assert.equal(inside("/work/7/out/chart.png"), "out/chart.png", "from the root, it is made relative");
	assert.equal(inside("~/out/chart.png"), "out/chart.png", "the directory is the conversation's home too");
	assert.equal(inside("./~/chart.png"), "./~/chart.png", "a folder named ~ there is never read as the home");
	for (const outside of [
		"",
		".",
		"~",
		"..",
		"../8/a.txt",
		"out/../../a.txt",
		"/work/7",
		"/work/70/a.txt",
		"/etc/passwd",
	]) {
		assert.equal(inside(outside), undefined, outside);
	}
	assert.equal(inside("/work/7/../8/a.txt"), undefined, "another conversation's directory, through its own");
	assert.equal(inside("file:///work/7/a.txt"), undefined);
});

/** The workspace extension's `read`, wrapped around a tool that does nothing, as a conversation's coding tool runs. */
function wrappedRead(store: ReturnType<typeof tempStore>) {
	const read = { name: "read", execute: async () => ({}) } as unknown as ToolRegistration;
	const wrap = workspaceExtension(store).wraps?.find((candidate) => "tool" in candidate && candidate.tool === "read");
	assert.ok(wrap !== undefined && "tool" in wrap);
	return wrap.wrap(read);
}

const text = (content: Uint8Array | undefined) =>
	content === undefined ? undefined : new TextDecoder().decode(content);

/** `content` stored, and as a conversation lists it once the assistant handed it over as `name`. */
async function handedOver(store: ReturnType<typeof tempStore>, content: string, name: string) {
	const stored = await store.put([bytes(content)]);
	return {
		sha: stored.sha,
		name,
		size: stored.size,
		type: fileType(bytes(content), name),
		origin: "artifact" as const,
	};
}

test("before a fork's first command, the files its history handed over are put back at their paths from the store, once", async () => {
	const store = tempStore();
	const slides = await handedOver(store, "# Slides", "slides.md");
	const chart = await handedOver(store, "a chart", "chart.png");
	const deleted = await handedOver(store, "a draft", "draft.md");
	const doc: Parameters<typeof toolApi>[1] = {
		// The draft's card was deleted since the fork: it is listed no more, and stays out of the workspace.
		files: [slides, chart],
		restore: [
			{ sha: slides.sha, name: "slides.md", path: "slides.md" },
			{ sha: deleted.sha, name: "draft.md", path: "draft.md" },
			{ sha: chart.sha, name: "chart.png", path: "out/chart.png" },
		],
	};
	const workspace = new Map<string, Uint8Array>();
	const env = memoryEnv(workspace);
	await wrappedRead(store).execute({}, toolApi(env, doc), context);
	assert.deepEqual([...workspace.keys()].sort(), ["out/chart.png", "slides.md"]);
	assert.equal(text(workspace.get("slides.md")), "# Slides");
	assert.equal(text(workspace.get("out/chart.png")), "a chart");
	assert.ok(!("restore" in doc), "the list is gone: each is put back once");

	// The assistant changes one and removes the other: neither this process nor the next one puts them back.
	workspace.set("slides.md", bytes("# Slides, shorter"));
	workspace.delete("out/chart.png");
	await wrappedRead(store).execute({}, toolApi(env, doc), context);
	assert.deepEqual(
		[...workspace.entries()].map(([path, content]) => [path, text(content)]),
		[["slides.md", "# Slides, shorter"]],
	);
	assert.equal(env.writes, 2);
});

test("a file already at a handed-over file's path is left as it is, and one whose bytes are gone is let go while the others land", async (t) => {
	const store = tempStore();
	const slides = await handedOver(store, "# Slides", "slides.md");
	const chart = await handedOver(store, "a chart", "chart.png");
	// Listed, but its bytes are not in the store, as after a database restored without its files.
	const lost = { ...slides, sha: "e".repeat(64), name: "lost.md" };
	const doc: Parameters<typeof toolApi>[1] = {
		files: [slides, lost, chart],
		restore: [
			{ sha: slides.sha, name: "slides.md", path: "slides.md" },
			{ sha: lost.sha, name: "lost.md", path: "lost.md" },
			{ sha: chart.sha, name: "chart.png", path: "out/chart.png" },
		],
	};
	const workspace = new Map([["slides.md", bytes("# Slides, as the conversation has them")]]);
	const logged = t.mock.method(console, "error", () => undefined);
	await wrappedRead(store).execute({}, toolApi(memoryEnv(workspace), doc), context);
	assert.deepEqual([...workspace.entries()].map(([path, content]) => [path, text(content)]).sort(), [
		["out/chart.png", "a chart"],
		["slides.md", "# Slides, as the conversation has them"],
	]);
	assert.equal(logged.mock.callCount(), 1);
	assert.match(
		String(logged.mock.calls[0]?.arguments[0]),
		/putting lost\.md back in conversation 3's workspace failed/,
	);
	assert.ok(!("restore" in doc), "nothing is tried again");
});

/**
 * What pi-env's daemon, or its connection, said of a failure, as the environment keeps it for the cause of its
 * `FileError`: a `RemoteError` of a copy of pi-env that is not the app's, as a Sprite's environment makes them, so
 * nothing can tell it by its class.
 */
class RemoteError extends Error {
	readonly code: string;
	constructor(readonly fields: Record<string, unknown>) {
		super(String(fields.message));
		this.name = "RemoteError";
		this.code = String(fields.code);
	}
}

/** The daemon's answer `code` about `path`, under the `FileError` code the environment has for it, if any. */
const answered = (code: string, path: string, as: FileError["code"] = "unknown") =>
	new FileError(as, `${code}: ${path}`, path, new RemoteError({ code, message: `${code}: ${path}`, path }));

/** No answer: the connection to the daemon was lost under the call. */
const noAnswer = (path: string) =>
	new FileError(
		"unknown",
		"pi-env connection lost",
		path,
		new RemoteError({ code: "unknown", message: "pi-env connection lost", lost: true }),
	);

/** Makes `env`'s writes fail with what `failure` gives for their path, leaving a cut file behind as a lost one does. */
function failWrites(
	env: ReturnType<typeof memoryEnv>,
	workspace: Map<string, Uint8Array>,
	failure: (path: string) => FileError | undefined,
) {
	const write = env.writeFile.bind(env);
	const failing = env as unknown as { writeFile: (path: string, content: Uint8Array) => Promise<unknown> };
	failing.writeFile = async (path, content) => {
		const error = failure(path);
		if (error === undefined) {
			return write(path, content);
		}
		workspace.set(path, content.subarray(0, 2));
		return { ok: false as const, error };
	};
}

const shown = (workspace: Map<string, Uint8Array>) =>
	[...workspace.entries()].map(([path, content]) => [path, text(content)]).sort();

test("a put-back the sandbox answers it cannot do is let go at once, whatever the reason, and the others land", async (t) => {
	const store = tempStore();
	const slides = await handedOver(store, "# Slides", "slides.md");
	const chart = await handedOver(store, "a chart", "chart.png");
	const doc: Parameters<typeof toolApi>[1] = {
		files: [slides, chart],
		restore: [
			{ sha: chart.sha, name: "chart.png", path: "locked/chart.png" },
			{ sha: chart.sha, name: "chart.png", path: "local/chart.png" },
			{ sha: chart.sha, name: "chart.png", path: "full/chart.png" },
			{ sha: chart.sha, name: "chart.png", path: "readonly/chart.png" },
			{ sha: chart.sha, name: "chart.png", path: "odd/chart.png" },
			{ sha: slides.sha, name: "slides.md", path: "slides.md" },
		],
	};
	const workspace = new Map<string, Uint8Array>();
	const env = memoryEnv(workspace);
	// A path its user cannot write, by the environment's own code, from a daemon or from an environment with none; a
	// full disk and a read-only one, which the environment has no code for; and an error nobody knows.
	const answers: Record<string, (path: string) => FileError> = {
		locked: (path) => answered("EACCES", path, "permission_denied"),
		local: (path) => new FileError("permission_denied", `EACCES: ${path}`, path),
		full: (path) => answered("ENOSPC", path),
		readonly: (path) => answered("EROFS", path),
		odd: (path) => answered("EODD", path),
	};
	failWrites(env, workspace, (path) => answers[path.split("/")[0] ?? ""]?.(path));
	const logged = t.mock.method(console, "error", () => undefined);

	await wrappedRead(store).execute({}, toolApi(env, doc), context);
	assert.deepEqual(shown(workspace), [["slides.md", "# Slides"]], "nothing cut is left behind either");
	assert.equal(logged.mock.callCount(), 5, "each is said in the log");
	assert.ok(!("restore" in doc), "none is tried again: tried before every command, they would stop its tools");
});

test("a put-back the sandbox does not answer fails the command every time, and the list keeps what is still to try", async (t) => {
	const store = tempStore();
	const chart = await handedOver(store, "a chart", "chart.png");
	const slides = await handedOver(store, "# Slides", "slides.md");
	const notes = await handedOver(store, "notes", "notes.md");
	const [first, second, third] = [
		{ sha: chart.sha, name: "chart.png", path: "out/chart.png" },
		{ sha: slides.sha, name: "slides.md", path: "deck/slides.md" },
		{ sha: notes.sha, name: "notes.md", path: "notes.md" },
	];
	const doc: Parameters<typeof toolApi>[1] = { files: [chart, slides, notes], restore: [first, second, third] };
	const workspace = new Map<string, Uint8Array>();
	const env = memoryEnv(workspace);
	// Each way of not answering: a connection lost, a daemon that did not start, a connection closed, a call aborted.
	const silences = [
		noAnswer,
		(path: string) => new FileError("unknown", "no daemon", path, new RemoteError({ code: "spawn_error", lost: true })),
		(path: string) => new FileError("unknown", "Connection closed", path, new RemoteError({ code: "unknown" })),
		(path: string) => new FileError("aborted", "aborted", path, new RemoteError({ code: "aborted" })),
		(path: string) => new FileError("unknown", "socket hang up", path, new Error("socket hang up")),
		// Lost with the system's word for it: still no answer about the file.
		(path: string) =>
			new FileError("unknown", "reset", path, new RemoteError({ code: "ECONNRESET", message: "reset", lost: true })),
	];
	let command = 0;
	failWrites(env, workspace, (path) => (path.startsWith("deck/") ? silences[command]?.(path) : undefined));
	const logged = t.mock.method(console, "error", () => undefined);

	// More commands than a failure that may pass is given, in one process: this one is never counted.
	const read = wrappedRead(store);
	for (; command < silences.length; command += 1) {
		await assert.rejects(read.execute({}, toolApi(env, doc), context), FileError);
		assert.deepEqual(doc.restore, [second, third], "the one put back is off the list, the others wait");
		assert.deepEqual(shown(workspace), [
			// The cut file is under a short name of its own in the folder, never at the path, to be taken for the whole one.
			[`deck/.${slides.sha.slice(0, 8)}.part`, "# "],
			["out/chart.png", "a chart"],
		]);
	}
	assert.equal(logged.mock.callCount(), 0);

	await read.execute({}, toolApi(env, doc), context);
	assert.deepEqual(shown(workspace), [
		["deck/slides.md", "# Slides"],
		["notes.md", "notes"],
		["out/chart.png", "a chart"],
	]);
	assert.ok(!("restore" in doc));
});

test("a put-back whose failure may pass is tried again by the next command, and let go at the third", async (t) => {
	const store = tempStore();
	const chart = await handedOver(store, "a chart", "chart.png");
	const slides = await handedOver(store, "# Slides", "slides.md");
	const notes = await handedOver(store, "notes", "notes.md");
	const [busy, broken, unread, last] = [
		{ sha: chart.sha, name: "chart.png", path: "busy/chart.png" },
		{ sha: chart.sha, name: "chart.png", path: "broken/chart.png" },
		{ sha: notes.sha, name: "notes.md", path: "notes.md" },
		{ sha: slides.sha, name: "slides.md", path: "slides.md" },
	];
	const doc: Parameters<typeof toolApi>[1] = { files: [chart, slides, notes], restore: [busy, broken, unread, last] };
	const workspace = new Map<string, Uint8Array>();
	const env = memoryEnv(workspace);
	// A folder busy once, and a disk that fails every time.
	let busyFor = 1;
	failWrites(env, workspace, (path) => {
		if (path.startsWith("busy/") && busyFor > 0) {
			busyFor -= 1;
			return answered("EBUSY", path);
		}
		return path.startsWith("broken/") ? answered("EIO", path) : undefined;
	});
	// And a stored copy that cannot be read, though it is there.
	const unreadable = {
		...store,
		read: async (sha: string) => {
			if (sha === notes.sha) {
				throw Object.assign(new Error("EMFILE: too many open files"), { code: "EMFILE" });
			}
			return store.read(sha);
		},
	};
	const logged = t.mock.method(console, "error", () => undefined);
	// One extension, as one process: the tries are counted there.
	const read = wrappedRead(unreadable);
	const command = () => read.execute({}, toolApi(env, doc), context);

	// Each is tried, and the command fails once the others are settled: the last one lands at the first command.
	await assert.rejects(command(), /EBUSY/);
	assert.deepEqual(doc.restore, [busy, broken, unread], "the list keeps those to try again, and only those");
	assert.equal(text(workspace.get("slides.md")), "# Slides");
	// The busy folder passed: its file lands, and the two others fail their second command.
	await assert.rejects(command(), /EIO/);
	assert.deepEqual(doc.restore, [broken, unread]);
	assert.equal(logged.mock.callCount(), 0);
	// The third lets both go: two failed commands, however many files failed.
	await command();
	assert.equal(logged.mock.callCount(), 2);
	assert.match(String(logged.mock.calls[0]?.arguments[0]), /putting broken\/chart\.png back in conversation 3's/);
	assert.match(String(logged.mock.calls[1]?.arguments[0]), /putting notes\.md back in conversation 3's/);
	assert.deepEqual(shown(workspace), [
		["busy/chart.png", "a chart"],
		["slides.md", "# Slides"],
	]);
	assert.ok(!("restore" in doc));
});

/** `content` stored, and as a conversation lists it once the person attached it as `name`. */
async function attached(store: ReturnType<typeof tempStore>, content: string, name: string) {
	return { ...(await handedOver(store, content, name)), origin: "upload" as const };
}

test("an attachment whose copy was cut short is copied whole by the next command, never taken for the whole one", async () => {
	const store = tempStore();
	const doc = { files: [await attached(store, "Total: 42 €", "facture.txt")] };
	const workspace = new Map<string, Uint8Array>();
	const env = memoryEnv(workspace);
	// Stop, pressed while it is written.
	let stopped = true;
	failWrites(env, workspace, (path) => (stopped ? noAnswer(path) : undefined));
	const read = wrappedRead(store);
	await assert.rejects(read.execute({}, toolApi(env, doc), context), FileError);
	assert.equal(text(workspace.get("attachments/facture.txt")), undefined, "nothing cut is at its path");
	stopped = false;
	await read.execute({}, toolApi(env, doc), context);
	assert.deepEqual(shown(workspace), [["attachments/facture.txt", "Total: 42 €"]]);
});

test("a Stop ends the wait for a sandbox that is still starting, and the next command finds the attachment there", async () => {
	const store = tempStore();
	const doc = { files: [await attached(store, "Total: 42 €", "facture.txt")] };
	const workspace = new Map<string, Uint8Array>();
	const env = memoryEnv(workspace);
	const start = Promise.withResolvers<void>();
	const exists = env.exists.bind(env);
	env.exists = async (path) => {
		await start.promise;
		return exists(path);
	};
	const read = wrappedRead(store);
	const stop = new AbortController();
	const stopped = read.execute({}, toolApi(env, doc), withAbortSignal(stop.signal, context));
	stop.abort();
	await assert.rejects(Promise.race([stopped, sleep(5000, undefined, { ref: false })]), /aborted/);
	const next = read.execute({}, toolApi(env, doc), context);
	start.resolve();
	await next;
	assert.deepEqual(shown(workspace), [["attachments/facture.txt", "Total: 42 €"]]);
	assert.equal(env.writes, 1);
});

test("a deleted file leaves the workspace once the sandbox answers, and the list names it until then", async (t) => {
	const store = tempStore();
	const doc: Parameters<typeof toolApi>[1] = {
		files: [],
		removed: ["a", "b"].map((name) => ({
			sha: name.repeat(64),
			name: `${name}.pdf`,
			origin: "upload" as const,
			path: `attachments/${name}.pdf`,
		})),
	};
	const workspace = new Map([
		["attachments/a.pdf", bytes("private")],
		["attachments/b.pdf", bytes("private too")],
	]);
	const env = memoryEnv(workspace);
	const remove = env.remove.bind(env);
	let down = true;
	const failing = env as unknown as { remove: (path: string) => Promise<unknown> };
	failing.remove = async (path) =>
		down && path === "attachments/b.pdf" ? { ok: false as const, error: noAnswer(path) } : remove(path);
	const logged = t.mock.method(console, "error", () => undefined);
	const read = wrappedRead(store);
	await assert.rejects(read.execute({}, toolApi(env, doc), context), FileError);
	assert.deepEqual(
		doc.removed?.map(({ path }) => path),
		[undefined, "attachments/b.pdf"],
		"the one that left is off the list, the other is still to remove",
	);
	down = false;
	await read.execute({}, toolApi(env, doc), context);
	assert.deepEqual([...workspace.keys()], []);
	assert.equal(logged.mock.callCount(), 0);
});

test("a library's file goes in again whenever its version changes, back to an earlier one included", async () => {
	const store = tempStore();
	const version = async (content: string) => ({
		...(await handedOver(store, content, "budget.csv")),
		origin: "library" as const,
		library: { note: 1, file: 1, dir: "project" as const },
	});
	const [first, second] = [await version("version 1"), await version("version 2")];
	const doc: Parameters<typeof toolApi>[1] = { files: [] };
	const workspace = new Map<string, Uint8Array>();
	const env = memoryEnv(workspace);
	const read = wrappedRead(store);
	for (const [listed, content] of [
		[first, "version 1"],
		[second, "version 2"],
		[first, "version 1"],
	] as const) {
		doc.files = [listed];
		await read.execute({}, toolApi(env, doc), context);
		assert.equal(text(workspace.get("project/budget.csv")), content);
	}
	assert.equal(env.writes, 3);
	await read.execute({}, toolApi(env, doc), context);
	assert.equal(env.writes, 3, "once for each change, not before every command");

	// Removed from the library, then added there again under the same name: the conversation lists both.
	doc.files = [first, { ...second, library: { ...second.library, file: 2 } }];
	for (let command = 0; command < 2; command += 1) {
		await read.execute({}, toolApi(env, doc), context);
		assert.equal(text(workspace.get("project/budget.csv")), "version 2");
	}
	assert.equal(env.writes, 4);
});

test("an attachment that cannot go in never stops the conversation's tools: it is let go, and the others land", async (t) => {
	const store = tempStore();
	const gone = { ...(await attached(store, "gone", "gone.txt")), sha: "e".repeat(64) };
	const [odd, busy, fine] = [
		await attached(store, "odd", "odd.txt"),
		await attached(store, "busy", "busy.txt"),
		await attached(store, "fine", "fine.txt"),
	];
	const doc = { files: [gone, odd, busy, fine] };
	const workspace = new Map<string, Uint8Array>();
	const env = memoryEnv(workspace);
	// By the content, since a file is written under a name of its own first: one no file system takes, one busy for good.
	failWrites(env, workspace, (path) => {
		if (path.includes(odd.sha.slice(0, 8)) || path.endsWith("odd.txt")) {
			return answered("ENAMETOOLONG", path);
		}
		return path.includes(busy.sha.slice(0, 8)) || path.endsWith("busy.txt") ? answered("EBUSY", path) : undefined;
	});
	const logged = t.mock.method(console, "error", () => undefined);
	const read = wrappedRead(store);
	const command = () => read.execute({}, toolApi(env, doc), context);
	// The busy one may pass: two commands fail for it, once the others are settled, and the third lets it go.
	await assert.rejects(command(), /EBUSY/);
	assert.equal(text(workspace.get("attachments/fine.txt")), "fine");
	await assert.rejects(command(), /EBUSY/);
	await command();
	await command();
	assert.deepEqual(shown(workspace), [["attachments/fine.txt", "fine"]]);
	assert.deepEqual(
		logged.mock.calls.map((call) => String(call.arguments[0])),
		["gone", "odd", "busy"].map((name) => `copying attachments/${name}.txt into conversation 3's workspace failed`),
	);
});

test("an attachment a full disk kept out goes in at the first command that finds room, and none fails for it", async (t) => {
	const store = tempStore();
	const doc = { files: [await attached(store, "Total: 42 €", "facture.txt")] };
	const workspace = new Map<string, Uint8Array>();
	const env = memoryEnv(workspace);
	let full: string | undefined = "ENOSPC";
	failWrites(env, workspace, (path) => (full === undefined ? undefined : answered(full, path)));
	const logged = t.mock.method(console, "error", () => undefined);
	const read = wrappedRead(store);
	const command = () => read.execute({}, toolApi(env, doc), context);
	// More commands than a failure that may pass is given: each may be the one that makes room.
	for (full of ["ENOSPC", "EDQUOT", "ENOSPC", "ENOSPC"]) {
		await command();
		assert.deepEqual(shown(workspace), [], "nothing cut is left behind");
	}
	assert.equal(logged.mock.callCount(), 4, "each time is said in the log");
	full = undefined;
	await command();
	assert.deepEqual(shown(workspace), [["attachments/facture.txt", "Total: 42 €"]]);
});

test("an attachment goes into a folder the conversation made read-only: its user gives itself write back", async () => {
	const store = tempStore();
	const doc = { files: [await attached(store, "Total: 42 €", "facture.txt")] };
	const workspace = new Map<string, Uint8Array>();
	const env = memoryEnv(workspace);
	let writable = false;
	failWrites(env, workspace, (path) => (writable ? undefined : answered("EACCES", path, "permission_denied")));
	(env as unknown as { exec: unknown }).exec = async (command: string[]) => {
		env.commands.push(command);
		writable = command.join(" ").includes("chmod -R u+rwX");
		return { ok: true as const, value: { exitCode: 0 } };
	};
	await wrappedRead(store).execute({}, toolApi(env, doc), context);
	assert.deepEqual(shown(workspace), [["attachments/facture.txt", "Total: 42 €"]]);
	assert.equal(env.commands.at(-1)?.at(-1), "attachments");
});

test("the deleted files leave first, then the handed-over ones are put back, then the conversation's files are placed", async () => {
	const store = tempStore();
	const report = await handedOver(store, "the report, second version", "report.md");
	const plan = await handedOver(store, "the plan, as the assistant changed it", "plan.md");
	const invoice = await handedOver(store, "the invoice, filled in", "facture.txt");
	const library = await store.put([bytes("the plan, as the library has it")]);
	const upload = await store.put([bytes("the invoice")]);
	const doc: Parameters<typeof toolApi>[1] = {
		files: [
			report,
			plan,
			invoice,
			{ ...plan, sha: library.sha, origin: "library", library: { note: 1, file: 1, dir: "project" } },
			{ ...invoice, sha: upload.sha, origin: "upload" },
		],
		// The report's first version, whose card the person deleted: its path is still to clear.
		removed: [{ sha: "a".repeat(64), name: "report.md", origin: "artifact", path: "report.md" }],
		restore: [
			{ sha: report.sha, name: "report.md", path: "report.md" },
			{ sha: plan.sha, name: "plan.md", path: "project/plan.md" },
			{ sha: invoice.sha, name: "facture.txt", path: "attachments/facture.txt" },
		],
	};
	const workspace = new Map<string, Uint8Array>();
	await wrappedRead(store).execute({}, toolApi(memoryEnv(workspace), doc), context);
	assert.equal(
		text(workspace.get("report.md")),
		"the report, second version",
		"put back after the deletion cleared its path",
	);
	assert.equal(
		text(workspace.get("project/plan.md")),
		"the plan, as the library has it",
		"a library's file is the library's copy",
	);
	assert.equal(
		text(workspace.get("attachments/facture.txt")),
		"the invoice, filled in",
		"as an attachment the assistant changed stays changed",
	);
	assert.deepEqual([doc.removed?.[0]?.path, doc.restore], [undefined, undefined]);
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
	const readWith = (env: ReturnType<typeof memoryEnv>, path: string, call = context) => {
		const wrap = workspaceExtension(tempStore()).wraps?.find(
			(candidate) => "tool" in candidate && candidate.tool === "read",
		);
		assert.ok(wrap !== undefined && "tool" in wrap);
		return wrap.wrap(read).execute({ path }, toolApi(env, doc), call);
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
		["/tmp/image-1/image.jpg", "notes.txt"],
	);

	// A file Pillow cannot read says why, and leaves no copy behind.
	const broken = memoryEnv(workspace, { failure: "PIL.UnidentifiedImageError: cannot identify image file" });
	await assert.rejects(
		readWith(broken, "attachments/IMG_4821.jpg"),
		/Cannot read attachments\/IMG_4821.jpg as an image: PIL.UnidentifiedImageError: cannot identify image file/,
	);
	assert.ok(![...workspace.keys()].some((path) => path.startsWith("/tmp/")));

	// Nor does a Stop, pressed while Pillow works.
	const stop = new AbortController();
	const stopped = memoryEnv(workspace, { printed: "800x600 800x600" });
	const exec = stopped.exec.bind(stopped);
	stopped.exec = async (command, options) => {
		stop.abort();
		return exec(command, options);
	};
	await readWith(stopped, "chart.png", withAbortSignal(stop.signal, context));
	assert.ok(![...workspace.keys()].some((path) => path.startsWith("/tmp/")));
});

test("read finds an image by its very name, and under the spellings Pi Durable's read finds one by", async () => {
	const store = tempStore();
	const read = {
		name: "read",
		execute: async (args: { path: string }) => ({ output: [{ type: "text", text: args.path }] }),
	} as unknown as ToolRegistration;
	const wrap = workspaceExtension(store).wraps?.find((candidate) => "tool" in candidate && candidate.tool === "read");
	assert.ok(wrap !== undefined && "tool" in wrap);
	const wrapped = wrap.wrap(read);
	// A screenshot from a Mac, whose apostrophe is a curly one, or which has a narrow space before PM.
	for (const [there, asked] of [
		["photos/Photo 15\u00a0h\u00a004.png", "photos/Photo 15\u00a0h\u00a004.png"],
		["@home.png", "@home.png"],
		["attachments/Capture d’écran 15.04.05.png", "attachments/Capture d'écran 15.04.05.png"],
		["shots/Screenshot at 3.04.05\u202fPM.png", "shots/Screenshot at 3.04.05 PM.png"],
		["chart.png", "@chart.png"],
	] as const) {
		const env = memoryEnv(new Map([[there, PNG]]), { printed: "2880x1800 2000x1250" });
		const result = await wrapped.execute({ path: asked }, toolApi(env, { files: [] }), context);
		assert.equal(env.commands[0]?.[4], there);
		assert.deepEqual(result.output, [{ type: "text", text: "/tmp/image-1/image.jpg" }]);
	}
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

test("create_artifact as a fork's first call finds a file put back, to hand it over again", async () => {
	const store = tempStore();
	const slides = await handedOver(store, "# Slides", "slides.md");
	const doc: Parameters<typeof toolApi>[1] = {
		files: [slides],
		restore: [{ sha: slides.sha, name: "slides.md", path: "out/slides.md" }],
	};
	const tool = workspaceExtension(store).tools?.find((candidate) => candidate.name === ARTIFACT_TOOL);
	assert.ok(tool !== undefined);
	const result = await tool.execute({ path: "out/slides.md" }, toolApi(memoryEnv(new Map()), doc), context);
	assert.deepEqual((result.details as { artifact: unknown }).artifact, slides);
	assert.deepEqual(doc.files, [slides], "the same file again is listed once");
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
		const message = entries.find((entry) => entry.kind === MESSAGE);
		assert.ok(message !== undefined);
		assert.deepEqual(
			(message.data as import("../src/agent/message-model.ts").MessageData).files.map((file) => file.name),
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

test("the same bytes attached under two names download under each its own, and are previewed as it says", async () => {
	const { openAgent } = await import("../src/agent/agent.ts");
	const { createApp } = await import("../src/server/app.tsx");
	const agent = await openAgent();
	try {
		const app = createApp(agent, { identify: async () => OWNER });
		const files: { sha: string; name: string }[] = [];
		for (const name of ["prices.csv", "prices.txt"]) {
			const stored = await agent.upload(
				(async function* () {
					yield bytes("a;b\n1;2\n");
				})(),
				name,
			);
			assert.ok(stored.ok);
			files.push({ sha: stored.file.sha, name });
		}
		assert.equal(files[0]?.sha, files[1]?.sha);
		const id = await agent.as(OWNER).start({ text: "Two files", files }, "files-two-names", "en");
		const page = await (await app.request(`/c/${id}`)).text();
		for (const { sha, name } of files) {
			const response = await app.request(`/c/${id}/files/${sha}/${name}`);
			await response.body?.cancel();
			assert.match(response.headers.get("content-disposition") ?? "", new RegExp(`"${name}"`));
			const [, address] = new RegExp(`data-view-file="${name}" data-preview="([^"]+)"`).exec(page) ?? [];
			assert.ok(address, `${name} opens in the viewer`);
			const preview = await (await app.request(address)).text();
			assert.equal(preview.includes("<table"), name.endsWith(".csv"), `${name} is drawn as what it is`);
		}
		// Any other name is still only what the browser saves it as.
		const renamed = await app.request(`/c/${id}/files/${files[0]?.sha}/else.csv`);
		await renamed.body?.cancel();
		assert.equal(renamed.status, 200);
	} finally {
		await agent.close();
	}
});
