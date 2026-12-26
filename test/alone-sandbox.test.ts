// The sandbox's files on Pi Durable alone, without the app, a folder of this machine for a workspace: an attachment is
// there before a command runs, and the file the assistant makes of it is handed over.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { ARTIFACT_TOOL, type Artifact, workspaceExtension } from "../src/extensions/sandbox/workspace.ts";
import { openFileStore } from "../src/shared/file-store.ts";
import { alone, textOf } from "./alone-fixture.ts";

test("on its own, the sandbox puts a conversation's files in its workspace and hands over what is made there", async () => {
	const dir = await mkdtemp(join(tmpdir(), "mamilou-alone-sandbox-"));
	const store = openFileStore(join(dir, "store"));
	const { sha } = await store.put([Buffer.from("Milk\n")]);
	const handed: Artifact[] = [];
	const files = workspaceExtension({
		store,
		attachments: "from-them",
		assets: "from-tools",
		filesOf: async () => ({ files: [{ sha, path: "from-them/list.txt", replace: false }], removed: [], restore: [] }),
		settled: async () => assert.fail("nothing was removed or put back"),
		handOver: async (_tx, _id, artifact) => {
			handed.push(artifact);
		},
	});
	const cwd = join(dir, "workspace");
	const { call, close } = await alone([createCodingTools(), files], { env: () => new NodeExecutionEnv({ cwd }) });
	try {
		const made = await call("bash", { command: "(cat from-them/list.txt; echo Eggs) > list.txt" });
		assert.match(made.read, /Files the person attaches are in from-them\/ in your directory/);
		assert.equal(made.result.isError, false, textOf(made.result));
		const { result } = await call(ARTIFACT_TOOL, { path: "list.txt", name: "Shopping.txt" });
		assert.match(textOf(result), /^Shopping\.txt \(10 bytes\) is in the conversation/);
		assert.deepEqual(result.details, { artifact: handed[0] });
		assert.equal((await store.read(handed[0]?.sha ?? "")).toString(), "Milk\nEggs\n");
	} finally {
		await close();
		await rm(dir, { recursive: true });
	}
});
