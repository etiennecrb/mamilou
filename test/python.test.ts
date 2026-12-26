// The app's own Python scripts in the sandbox: how each is run, and what of its output the app gets.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type ExecutionEnv, ExecutionError, err, ok, type ShellExecResult } from "@earendil-works/pi-durable/env";
import { runPython } from "../src/extensions/sandbox/python.ts";

const context = BACKGROUND_CONTEXT;

/** An environment whose commands write `output`, piece by piece, then exit with `exitCode`. */
function writing(output: ["stdout" | "stderr", string][], exitCode: number) {
	const ran: { command: string | readonly string[]; timeout?: number }[] = [];
	const exec: ExecutionEnv["exec"] = async (command, options) => {
		ran.push({ command, timeout: options?.timeout });
		for (const [stream, text] of output) {
			options?.onOutput?.(text, context, { stream });
		}
		return ok({ exitCode });
	};
	return { ran, env: { exec } };
}

test("a script gets its arguments and a time limit, isolated, and all it prints comes back", async () => {
	const { env, ran } = writing(
		[
			["stdout", '{"text":'],
			["stderr", "a warning\n"],
			["stdout", '"Lease"}\n'],
		],
		0,
	);
	const run = await runPython(env, { script: "print()", args: ["/tmp/a.pdf", "ocr"], timeout: 30 }, context);
	assert.deepEqual(ran, [{ command: ["python3", "-I", "-c", "print()", "/tmp/a.pdf", "ocr"], timeout: 30 }]);
	assert.deepEqual(run, ok({ exitCode: 0, printed: '{"text":"Lease"}\n', reason: "a warning" }));
});

test("a script that fails says why in the last line of its errors, whatever came before it", async () => {
	const trace = "  File x, line 1\n".repeat(500);
	const { env } = writing(
		[
			["stderr", `Traceback (most recent call last):\n${trace}`],
			["stderr", "ValueError: not "],
			["stderr", "a picture\n"],
		],
		1,
	);
	const run = await runPython(env, { script: "", args: [], timeout: 30 }, context);
	assert.deepEqual(run, ok({ exitCode: 1, printed: "", reason: "ValueError: not a picture" }));
	const silent = await runPython(writing([], 1).env, { script: "", args: [], timeout: 30 }, context);
	assert.deepEqual(silent, ok({ exitCode: 1, printed: "", reason: "" }));
});

test("a script the sandbox could not run to its end is the sandbox's error", async () => {
	const late = err<ShellExecResult, ExecutionError>(new ExecutionError("timeout", "timed out after 30 s"));
	const run = await runPython({ exec: async () => late }, { script: "", args: [], timeout: 30 }, context);
	assert.equal(run, late);
});
