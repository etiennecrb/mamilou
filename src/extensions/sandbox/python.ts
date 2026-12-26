// The app's own Python scripts, run in the sandbox: what the app does not do in its own process, such as opening a
// person's file or decoding a picture.

import type { Context } from "@earendil-works/chord/context";
import { type ExecutionEnv, type ExecutionError, ok, type Result } from "@earendil-works/pi-durable/env";

/** How much of the end of a script's error output is kept, in characters. */
const ERRORS_KEPT = 2000;

type PythonRun = {
	exitCode: number;
	printed: string;
	/** The last line of its error output, which says why it failed when it did; empty when it wrote none. */
	reason: string;
};

/**
 * Runs `script` in `env` with `args`, for `timeout` seconds at most, isolated (`-I`): no module in the directory it
 * runs in, nor any setting of the conversation's, takes the place of Python's own.
 */
export async function runPython(
	env: Pick<ExecutionEnv, "exec">,
	{ script, args, timeout }: { script: string; args: readonly string[]; timeout: number },
	context: Context,
): Promise<Result<PythonRun, ExecutionError>> {
	let printed = "";
	let errors = "";
	const ran = await env.exec(
		["python3", "-I", "-c", script, ...args],
		{
			timeout,
			onOutput: (text, _context, info) => {
				if (info.stream === "stdout") {
					printed += text;
				} else {
					errors = (errors + text).slice(-ERRORS_KEPT);
				}
			},
		},
		context,
	);
	return ran.ok ? ok({ exitCode: ran.value.exitCode, printed, reason: errors.trim().split("\n").at(-1) ?? "" }) : ran;
}
