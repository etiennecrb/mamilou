// The assistant's computer: a Unix user and a directory per conversation, where `bash`, `read`, `write` and `edit` run.
//
// Model-driven commands never run in this process, which holds the API keys and the database. Each conversation's
// operations reach pi-env, Pi's remote-environment daemon, started for that conversation as its own user, over its
// stdin and stdout (`DaemonConnection` from `@flydotio/pi-durable-sprites`). Where that daemon runs is the backend's:
// one Fly Sprite for the whole app (`sandbox-sprite.ts`), or a container per conversation on this machine's Docker
// (`sandbox-docker.ts`). This module holds what they share: the state in the database, the setup run once per process,
// the folder a new conversation finds empty, the daemons' lifetime, and the skills' archive.

import { createHash, randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import { type ConversationId, defineDoc, type EnvTarget, type Harness, type Tx } from "@earendil-works/pi-durable";
import { type ExecutionEnv, err, FileError, ok, type Result } from "@earendil-works/pi-durable/env";
import { RemoteError } from "@earendil-works/pi-env";
import { DaemonConnection, type DaemonProcess } from "@flydotio/pi-durable-sprites";
import { runPython } from "../../shared/python.ts";
import { tarPath } from "../../shared/tar-path.ts";

/** Where the setup puts the skills (`skills.ts`): root-owned, readable by every conversation. */
export const SANDBOX_SKILLS_DIR = "/opt/mamilou/skills";

/**
 * The Python environment the image or `scripts/sprite.sh bootstrap` makes for the libraries Ubuntu does not package. It
 * sees the Ubuntu ones too, and comes first in every conversation's PATH, so `python3` is its own.
 */
export const PYTHON_DIR = "/opt/mamilou/python";

/** How long a conversation's daemon stays up with nothing to do, so the Sprite can pause, or its container go. */
const IDLE_MS = 60_000;

/** The setup, or a script after it, exits with this when the sandbox belongs to another database. */
export const OTHER_OWNER = 3;
/** A script after the setup exits with this when the sandbox names no owner any more: what the setup made is gone. */
export const NO_OWNER = 66;

/**
 * What each root script after the setup checks first: that `marker`, a file in `what`, still names this database, `$1`,
 * as its owner.
 */
export const ownerCheck = (what: string, marker: string) => `set -euo pipefail
if [ ! -e ${marker} ]; then
	echo "this ${what} no longer has what the setup made" >&2
	exit ${NO_OWNER}
fi
if [ "$(cat ${marker})" != "$1" ]; then
	echo "this ${what} belongs to another Mamilou database" >&2
	exit ${OTHER_OWNER}
fi`;

/**
 * Opens the directory at argv[1] read-only, as a directory, and fsyncs it, as Pi Durable's Node environment does; on
 * failure, prints the error's name (ENOTDIR, ENOENT, ...) to stderr and exits 1.
 */
const FLUSH_DIR_SCRIPT = `
import errno, os, sys
try:
    fd = os.open(sys.argv[1], os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
except OSError as error:
    print(errno.errorcode.get(error.errno, "EIO"), file=sys.stderr)
    sys.exit(1)
`;

/** What `flushDir` fails with for the error `FLUSH_DIR_SCRIPT` names. */
const FLUSH_DIR_ERRORS: Record<string, FileError["code"]> = {
	ENOTDIR: "not_directory",
	ENOENT: "not_found",
	EACCES: "permission_denied",
	EPERM: "permission_denied",
};

/**
 * `flushDir` for a conversation's environment. Pi Durable asks every environment to flush a directory's list of names,
 * which the daemon `@flydotio/pi-durable-sprites` 0.1.0 runs cannot do: its `fsync` opens for writing, which a
 * directory refuses. So it runs as a command, as the conversation's own user. Nothing in the app calls it today: Pi
 * Durable flushes directories only for JSONL storage, and the app's storage is SQLite, on the app's own disk.
 */
export async function flushDir(
	env: Pick<ExecutionEnv, "absolutePath" | "exec">,
	path: string,
	context: Context,
): Promise<Result<void, FileError>> {
	const absolute = await env.absolutePath(path, context);
	if (!absolute.ok) {
		return absolute;
	}
	const ran = await runPython(env, { script: FLUSH_DIR_SCRIPT, args: [absolute.value], timeout: 60 }, context);
	if (!ran.ok) {
		const code = ran.error.code === "aborted" ? "aborted" : "unknown";
		return err(new FileError(code, `Cannot flush ${absolute.value}: ${ran.error.message}`, absolute.value, ran.error));
	}
	if (ran.value.exitCode === 0) {
		return ok(undefined);
	}
	const { reason } = ran.value;
	const code = FLUSH_DIR_ERRORS[reason] ?? "unknown";
	return err(new FileError(code, `Cannot flush ${absolute.value}: ${reason || "failed"}`, absolute.value));
}

/**
 * The sandbox's state in the database. `owner` is this database's ID in its sandbox: conversation IDs start at 1 in
 * every database, so a second database pointed at the same sandbox (a development copy) would open the first one's
 * `/work/1`, and the marker makes it fail instead. `forget` lists the conversations deleted whose user and
 * directory may still be in the sandbox; a document written before it existed has none.
 */
const SandboxState = defineDoc<{ owner: string; forget?: number[] }>({
	kind: "sandbox.ownership",
	// The same in both: the app raises it when it converts a database that an older version of it must not open.
	version: 2,
	scope: "session",
	initial: () => ({ owner: "", forget: [] }),
	migrate: (value) => value as { owner: string; forget?: number[] },
	checkpointWhen: () => true,
});

/**
 * The user and directory of conversations `ids` have to go at the next start, inside the commit that deletes them: once
 * that start's purge has erased them, one that fails before it writes them down leaves nothing to name them by.
 * Recorded even without a sandbox, so one configured later still removes them.
 */
export async function forgetInSandbox(tx: Tx, ids: readonly ConversationId[]): Promise<void> {
	const doc = await tx.doc(SandboxState);
	doc.forget = [...new Set([...(doc.forget ?? []), ...ids])].sort((a, b) => a - b);
}

/**
 * This database's owner ID, made on the first call, and the conversations whose sandbox directories still have to go,
 * `erased`, what the purge has just erased, among them. Recorded before the root is opened, because the root's ID comes
 * back when every conversation was erased, and the new root must not find the old one's files. A short commit, with no
 * network call inside.
 */
export async function sandboxState(
	harness: Pick<Harness, "commit">,
	erased: readonly ConversationId[],
	context: Context,
): Promise<{ owner: string; forget: ConversationId[] }> {
	return harness.commit(async (tx) => {
		const doc = await tx.doc(SandboxState);
		if (doc.owner === "") {
			doc.owner = randomUUID();
		}
		if (erased.length > 0) {
			await forgetInSandbox(tx, erased);
		}
		return { owner: doc.owner, forget: [...(doc.forget ?? [])] as ConversationId[] };
	}, context);
}

/** Drop conversations from the list once their user and directory are gone from the sandbox. */
export async function sandboxForgotten(
	harness: Pick<Harness, "commit">,
	removed: readonly ConversationId[],
	context: Context,
): Promise<void> {
	await harness.commit(async (tx) => {
		const doc = await tx.doc(SandboxState);
		doc.forget = (doc.forget ?? []).filter((id) => !removed.includes(id as ConversationId));
	}, context);
}

/**
 * The mark on each conversation that never used its folder. A database restored from a copy gives again the IDs it had
 * given since, and the folder with a new conversation's ID may then hold someone else's files: it is emptied before the
 * conversation's first command, and the mark goes. A conversation from before there were marks has none, and keeps its
 * files.
 */
const UnusedFolder = defineDoc<Record<string, never>>({
	kind: "sandbox.unused",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({}),
	checkpointWhen: () => true,
});

/**
 * In the commit that creates or forks conversation `id` (`HarnessOptions.conversationCreated`): its folder is to be
 * emptied before its first command. Marked even without a sandbox, so one configured later still empties it.
 */
export async function markUnused(tx: Tx, id: ConversationId): Promise<void> {
	await tx.doc(UnusedFolder, id);
}

/** The marks, as the sandbox reads and removes them. */
export function unusedFolders(
	harness: Pick<Harness, "commit" | "snapshot">,
	context: Context,
): Pick<SandboxOptions, "isUnused" | "onEmptied"> {
	return {
		isUnused: async (id) => (await harness.snapshot(UnusedFolder, id, context)) !== undefined,
		onEmptied: (id) => harness.commit((tx) => tx.retireDoc(UnusedFolder, id), context),
	};
}

/**
 * What a pi-env daemon, or the connection to it, said of a failure: the fields of pi-env's `RemoteError`, such as the
 * system's `code`, and `lost` when the connection was. The app's pi-env and the one `@flydotio/pi-durable-sprites`
 * brings are two copies, each with a class of its own, so the error is told by its name and its fields, never by its
 * class. `undefined` for any other error.
 */
export function remoteFields(error: unknown): Record<string, unknown> | undefined {
	if (!(error instanceof Error) || error.name !== "RemoteError") {
		return undefined;
	}
	const fields = (error as { fields?: unknown }).fields;
	return typeof fields === "object" && fields !== null ? (fields as Record<string, unknown>) : undefined;
}

/** A conversation's working directory and home in the sandbox. */
export function conversationDir(id: ConversationId): string {
	if (!Number.isSafeInteger(id) || id < 0) {
		throw new Error(`not a conversation id: ${id}`);
	}
	return `/work/${id}`;
}

export type Sandbox = {
	/**
	 * The conversation's environment, for `HarnessOptions.env`. Pi Durable asks for it at every model turn and before
	 * every tool call, whatever the tool, so it calls nothing: the sandbox is set up, and the conversation's daemon
	 * started, by the environment's first operation, which only `bash`, `read`, `write` and `edit` perform.
	 */
	env(target: EnvTarget): ExecutionEnv;
	/**
	 * The environment of conversation 0, which no conversation is (their IDs start at 1): its own user and directory,
	 * like any conversation's, where the app reads a library's file to describe it (`describing.ts`). `scripts/sprite.sh
	 * check` runs as it too, so each job works in a temporary directory of its own.
	 */
	worker(): ExecutionEnv;
	/**
	 * Set the sandbox up now, removing the erased conversations' users and directories, rather than at the first command.
	 * For the start, in the background: it rejects when the sandbox cannot be reached, and the next command tries again.
	 */
	prepare(): Promise<void>;
	/** Stop every daemon, which kills the commands they still run. */
	close(): void;
};

/** What every backend is opened with, besides where it runs. */
export type SandboxOptions = {
	/** From `sandboxState()`: written into the sandbox the first time, checked every time after. */
	owner: string;
	/** From `sandboxState()`: erased conversations whose user and directory the setup removes. */
	forget?: readonly ConversationId[];
	/** Called once the setup removed them, to drop them from the list. */
	onForgotten?: (removed: readonly ConversationId[]) => void;
	/** From `unusedFolders()`: whether conversation `id` never used its folder, which is then emptied. */
	isUnused: (id: ConversationId) => Promise<boolean>;
	/** Called once it is empty, to remove the mark before anything runs there. */
	onEmptied: (id: ConversationId) => Promise<void>;
	/** The skills' files (`skills.ts`), which the setup installs in the sandbox's skills folder. */
	skills?: readonly SandboxFile[];
};

/**
 * What a backend throws when what its setup made is gone, such as a volume, for the reason `why`: the next operation
 * sets up again.
 */
export class SandboxLost extends Error {
	constructor(why: string, options?: ErrorOptions) {
		super(`${why}: the next operation sets the sandbox up again`, options);
	}
}

/** `work`, or a failure as soon as `signal` says the call is stopped; `work` itself goes on. */
export function untilStopped<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
	if (signal === undefined) {
		return work;
	}
	return new Promise((resolve, reject) => {
		const stop = () => reject(new RemoteError({ code: "aborted", message: "aborted" }));
		signal.addEventListener("abort", stop, { once: true });
		work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
		if (signal.aborted) {
			stop();
		}
	});
}

/**
 * A conversation's connection to its daemon. A Stop ends the wait for a daemon that is still starting, as it does in
 * pi-env's own newer `Connection`; the start goes on, for the next operation.
 */
export class StoppableConnection extends DaemonConnection {
	override info(signal?: AbortSignal) {
		return untilStopped(super.info(), signal);
	}

	override async request(...[op, json, options]: Parameters<DaemonConnection["request"]>) {
		// What a session under way asks for next (a write's next piece, a handle) waits for no start.
		if (options?.session === undefined) {
			await this.info(options?.signal);
		}
		return super.request(op, json, options);
	}
}

/**
 * A sandbox from its backend's four parts: `prepare` sets it up (and removes the `forget` conversations, named in
 * `where` in the log), `empty` removes what a conversation's folder holds, `open` starts a conversation's daemon, and
 * `env` makes a conversation's environment on its connection. The setup runs once per process, or again when a backend
 * finds what it made gone, and is shared by every daemon that starts meanwhile; a failure is retried by the next
 * operation rather than remembered. Every daemon waits for it, so an erased conversation's directory is gone before a
 * conversation with its ID (a new root) can run anything.
 */
export function conversationSandbox(
	options: SandboxOptions,
	backend: {
		where: string;
		prepare: (forget: readonly ConversationId[]) => Promise<void>;
		empty: (id: ConversationId) => Promise<void>;
		open: (id: ConversationId, token: string) => Promise<DaemonProcess>;
		env: (id: ConversationId, connection: StoppableConnection) => ExecutionEnv;
		idleMs?: number;
	},
): Sandbox {
	// Until they are removed: a setup that runs again must not take the directory of a conversation with one's ID.
	let forget = options.forget ?? [];
	const conversations = new Map<ConversationId, { connection: StoppableConnection; env: ExecutionEnv }>();
	let ready: Promise<void> | undefined;
	function setUp(): Promise<void> {
		ready ??= backend.prepare(forget).then(
			() => {
				if (forget.length > 0) {
					console.log(`sandbox: removed ${forget.length} erased conversation(s) from ${backend.where}`);
					options.onForgotten?.(forget);
					forget = [];
				}
			},
			(error: unknown) => {
				ready = undefined;
				throw error;
			},
		);
		return ready;
	}

	function envOf(id: ConversationId): ExecutionEnv {
		let conversation = conversations.get(id);
		if (conversation === undefined) {
			const connection = new StoppableConnection({
				// The conversation's first operation, and the first after an idle stop: the sandbox is set up if this
				// process has not done it yet, then the daemon starts. A failure fails that operation only.
				open: async (token) => {
					const setup = setUp();
					await setup;
					try {
						// In this order: whatever stops halfway, a folder still marked is one nothing ran in. Conversation 0
						// is the app's own (`worker`), and has no mark.
						if (id !== 0 && (await options.isUnused(id))) {
							await backend.empty(id);
							await options.onEmptied(id);
						}
						return await backend.open(id, token);
					} catch (error) {
						// Unless another daemon found it lost too, and the setup is already running again.
						if (error instanceof SandboxLost && ready === setup) {
							ready = undefined;
						}
						throw error;
					}
				},
				idleTimeoutMs: backend.idleMs ?? IDLE_MS,
				onLog: (text) => console.error(`[sandbox ${id}] ${text.trimEnd()}`),
			});
			conversation = { connection, env: backend.env(id, connection) };
			conversations.set(id, conversation);
		}
		return conversation.env;
	}

	return {
		env: (target) => envOf(target.conversationId),
		worker: () => envOf(0 as ConversationId),
		prepare: setUp,
		close() {
			for (const { connection } of conversations.values()) {
				connection.close();
			}
			conversations.clear();
		},
	};
}

/** A file the setup installs in the sandbox's skills folder, by its path there (`pdf/scripts/fill.py`). */
export type SandboxFile = { path: string; bytes: Uint8Array; executable: boolean };

/** The skills as the setup sends them, and their version, which the sandbox keeps beside them. */
export function skillsArchive(files: readonly SandboxFile[]): { archive: Buffer; version: string } {
	const archive = tarArchive(files);
	return { archive, version: createHash("sha256").update(archive).digest("hex").slice(0, 16) };
}

const BLOCK = 512;
/** Every entry's time, so the same files always make the same archive, and the same version. */
const ARCHIVE_TIME = 1_767_225_600;

/** A ustar header. */
function tarHeader(path: string, size: number, mode: number, type: "0" | "5"): Buffer {
	const split = tarPath(path);
	if (split === undefined) {
		throw new Error(`path too long for the skills archive: ${path}`);
	}
	const { prefix, name } = split;
	const block = Buffer.alloc(BLOCK);
	const octal = (value: number, offset: number, length: number) =>
		block.write(`${value.toString(8).padStart(length - 1, "0")}\0`, offset, length, "ascii");
	block.write(name, 0, 100, "utf8");
	octal(mode, 100, 8);
	octal(0, 108, 8);
	octal(0, 116, 8);
	octal(size, 124, 12);
	octal(ARCHIVE_TIME, 136, 12);
	block.write(type, 156, 1, "ascii");
	block.write("ustar\0", 257, 6, "ascii");
	block.write("00", 263, 2, "ascii");
	block.write("root", 265, 32, "ascii");
	block.write("root", 297, 32, "ascii");
	block.write(prefix, 345, 155, "utf8");
	// The checksum counts its own field as spaces.
	block.write("        ", 148, 8, "ascii");
	const sum = block.reduce((total, byte) => total + byte, 0);
	block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
	return block;
}

/** The files as a tar archive, their folders first, root-owned, readable by all and executable where they were. */
export function tarArchive(files: readonly SandboxFile[]): Buffer {
	const parts: Buffer[] = [];
	const folders = new Set<string>();
	for (const file of files) {
		const segments = file.path.split("/");
		if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
			throw new Error(`not a relative path: ${file.path}`);
		}
		for (let depth = 1; depth < segments.length; depth++) {
			const folder = segments.slice(0, depth).join("/");
			if (!folders.has(folder)) {
				folders.add(folder);
				parts.push(tarHeader(`${folder}/`, 0, 0o755, "5"));
			}
		}
		parts.push(tarHeader(file.path, file.bytes.length, file.executable ? 0o755 : 0o644, "0"));
		parts.push(Buffer.from(file.bytes), Buffer.alloc((BLOCK - (file.bytes.length % BLOCK)) % BLOCK));
	}
	parts.push(Buffer.alloc(2 * BLOCK));
	return Buffer.concat(parts);
}
