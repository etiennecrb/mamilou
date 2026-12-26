// Puts a conversation's files in its workspace in the sandbox: its attachments, the assets the app's tools fetched and
// its libraries' files, the files the person deleted taken out, and the ones a fork's history handed over put back.
//
// They are copied in by the conversation's own daemon, so they belong to its user and no other conversation can read
// them, and only before a `read`, `write`, `edit`, `bash` or `create_artifact` call: never when a message is sent or an
// asset fetched, so a sleeping or unreachable sandbox fails neither. Nor, on a Sprite, through `sprite.filesystem()`,
// which acts as the Sprite's `sprite` user, outside the launcher.

import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, ToolExecutionApi } from "@earendil-works/pi-durable";
import type { ExecutionEnv, FileError } from "@earendil-works/pi-durable/env";
import type { FileStore } from "../../shared/file-store.ts";
import { Files, type RemovedFile, stillListed, workspacePath } from "../conversations/files.ts";
import { remoteFields, untilStopped } from "./sandbox.ts";

/** A stored file, and its path in a workspace, relative to it. */
type StoredAt = { sha: string; path: string };

/**
 * Why a file could not be put in the workspace, or taken out of it:
 *
 * - `unanswered`: the sandbox did not answer (a connection lost, a daemon that did not start, a call aborted), so
 *   nothing is known of the file, and the next one would get no answer either;
 * - `passing`: the next try may work, since the sandbox was busy or short of something (`PASSING`), or the stored copy
 *   could not be read;
 * - `full`: the sandbox has no room for it, which a command may make;
 * - `refused`: the file's own, its path that cannot be written or its bytes gone from the store. Tried again before
 *   every command, it would stop the conversation's tools for good.
 */
type Failure = { kind: "unanswered" | "passing" | "full" | "refused"; error: unknown };

/** How many commands try to put a file in whose failure may pass, before it is let go. */
const PUT_TRIES = 3;

/** The system errors a sandbox may answer once and not the next time. */
const PASSING: ReadonlySet<string> = new Set([
	"EIO",
	"EBUSY",
	"EAGAIN",
	"EMFILE",
	"ENFILE",
	"ENOMEM",
	"EINTR",
	"ETIMEDOUT",
]);

/** The system errors of a sandbox with no room left. */
const FULL: ReadonlySet<string> = new Set(["ENOSPC", "EDQUOT"]);

/** What a `FileError` says when the sandbox answered that the file itself cannot be read or written. */
const FILE_REFUSALS: ReadonlySet<string> = new Set([
	"not_found",
	"permission_denied",
	"not_directory",
	"is_directory",
	"invalid",
]);

/**
 * What a failed file operation says of the sandbox. A system error the environment has no code for (a full or read-only
 * disk, a name too long, one neither `PASSING` nor `FULL` knows) is its answer about the file too: it keeps that as the
 * error's cause (`remoteFields`).
 */
function failureOf(error: FileError): Failure {
	const fields = remoteFields(error.cause);
	const code = fields?.lost === true ? undefined : fields?.code;
	const system = typeof code === "string" && /^E[A-Z]/.test(code) ? code : undefined;
	if (system !== undefined && PASSING.has(system)) {
		return { kind: "passing", error };
	}
	if (system !== undefined && FULL.has(system)) {
		return { kind: "full", error };
	}
	return { kind: system !== undefined || FILE_REFUSALS.has(error.code) ? "refused" : "unanswered", error };
}

/**
 * Runs `operation` on `path`, and once more when its permission is denied, with the user's write permission given back:
 * a command of the conversation can have taken it away from the folder (`chmod a-w project`), which would keep a
 * project's file in a conversation shared or moved since, or an attachment out. As the folders' owner the user can
 * always give it back: to the workspace itself, and in the path's first folder.
 */
async function asOwner(
	env: ExecutionEnv,
	path: string,
	context: Context,
	operation: () => Promise<Failure | undefined>,
): Promise<Failure | undefined> {
	const failure = await operation();
	const denied = (failure?.error as Partial<FileError> | undefined)?.code === "permission_denied";
	const top = path.split("/")[0] ?? "";
	if (!denied || top === "" || top === "." || top === "..") {
		return failure;
	}
	await env.exec(["sh", "-c", 'chmod u+rwx . && chmod -R u+rwX -- "$1"', "sh", top], { timeout: 30 }, context);
	return operation();
}

/**
 * Where a file is written before it is moved to its path: under a short name of its own in the same folder, not the
 * path with a suffix, since a name near the system's longest would pass it.
 */
function partOf({ sha, path }: StoredAt): string {
	return `${path.slice(0, path.lastIndexOf("/") + 1)}.${sha.slice(0, 8)}.part`;
}

/**
 * Puts a stored file at its path, over a file already there only with `replace`: what the conversation has since is
 * never overwritten. The environment writes a file in pieces, so it is moved to its path once whole: a file there is
 * never a cut one, which would then be left as it is.
 */
async function putIn(
	env: ExecutionEnv,
	store: FileStore,
	file: StoredAt,
	replace: boolean,
	context: Context,
): Promise<Failure | undefined> {
	if (!replace) {
		const exists = await env.exists(file.path, context);
		if (!exists.ok) {
			return failureOf(exists.error);
		}
		if (exists.value) {
			return undefined;
		}
	}
	let bytes: Uint8Array;
	try {
		bytes = await store.read(file.sha);
	} catch (error) {
		return { kind: (error as NodeJS.ErrnoException).code === "ENOENT" ? "refused" : "passing", error };
	}
	const part = partOf(file);
	const written = await env.writeFile(part, bytes, context);
	const moved = written.ok ? await env.renameFile(part, file.path, context) : written;
	if (moved.ok) {
		return undefined;
	}
	const failure = failureOf(moved.error);
	if (failure.kind !== "unanswered") {
		await env.remove(part, { force: true }, context);
	}
	return failure;
}

/** Takes a file out of the workspace, and what a copy of it cut short may have left beside it. */
async function takeOut(env: ExecutionEnv, file: StoredAt, context: Context): Promise<Failure | undefined> {
	for (const path of [file.path, partOf(file)]) {
		const removed = await env.remove(path, { force: true }, context);
		if (!removed.ok) {
			return failureOf(removed.error);
		}
	}
	return undefined;
}

/**
 * The files each conversation has in its workspace, in `store`: the function returned puts there, before a tool reads
 * it, what the conversation lists.
 */
export function workspaceFiles(store: FileStore) {
	// The attachments, assets and library files each conversation has in its workspace, as far as this process knows: the
	// hash of the file last put at each path. After a restart a file is looked for once more, and copied only if it is
	// missing: one the assistant edited stays edited. A library file is copied again then, and whenever its version
	// changes.
	const placed = new Map<ConversationId, Map<string, string>>();
	// One copy at a time per conversation, so a `read` running beside a `bash` never sees a file half written.
	const placing = new Map<ConversationId, Promise<void>>();
	// How many commands tried a file whose failure may pass, by conversation, hash and path, until it is settled. In this
	// process only: after a restart it is tried afresh.
	const tries = new Map<string, number>();

	/**
	 * Takes the files the person deleted out: the paths settled, and the failure of a sandbox that did not answer, which
	 * leaves the rest for the next command. A file that cannot be removed, at a path the conversation's user cannot write
	 * as an artifact's can be, is let go and said in the log.
	 */
	async function clear(
		env: ExecutionEnv,
		id: ConversationId,
		removed: readonly RemovedFile[],
		context: Context,
	): Promise<{ gone: Set<string>; failure: Failure | undefined }> {
		const gone = new Set<string>();
		for (const { sha, path } of removed) {
			if (path === undefined || gone.has(path)) {
				continue;
			}
			const failure = await asOwner(env, path, context, () => takeOut(env, { sha, path }, context));
			if (failure?.kind === "unanswered") {
				return { gone, failure };
			}
			if (failure !== undefined) {
				console.error(`removing ${path} from conversation ${id}'s workspace failed`, failure.error);
			}
			gone.add(path);
		}
		return { gone, failure: undefined };
	}

	/**
	 * Puts `files` in by `put`, and returns those still to put in, with the failure the command is to end with. It ends
	 * once the others are settled, in or let go, so a failure that may pass costs the conversation two commands at most,
	 * however many files it has. A file let go is said in the log, as `doing` that failed; `keptOut` holds those let go
	 * because the sandbox had no room for them.
	 */
	async function putAll<F extends StoredAt>(
		id: ConversationId,
		files: readonly F[],
		put: (file: F) => Promise<Failure | undefined>,
		doing: (path: string) => string,
	): Promise<{ left: F[]; keptOut: F[]; failure: Failure | undefined }> {
		const left: F[] = [];
		const keptOut: F[] = [];
		let first: Failure | undefined;
		for (const [index, file] of files.entries()) {
			const failure = await put(file);
			if (failure?.kind === "unanswered") {
				return { left: [...left, ...files.slice(index)], keptOut, failure: first ?? failure };
			}
			const key = `${id}/${file.sha}/${file.path}`;
			const tried = (tries.get(key) ?? 0) + 1;
			if (failure?.kind === "passing" && tried < PUT_TRIES) {
				tries.set(key, tried);
				left.push(file);
				first ??= failure;
				continue;
			}
			tries.delete(key);
			if (failure !== undefined) {
				console.error(`${doing(file.path)} conversation ${id}'s workspace failed`, failure.error);
			}
			if (failure?.kind === "full") {
				keptOut.push(file);
			}
		}
		return { left, keptOut, failure: first };
	}

	async function place(api: ToolExecutionApi, context: Context): Promise<void> {
		const { env, conversationId: id } = api;
		if (env === undefined) {
			return;
		}
		// The wait for a sandbox still starting is here, where a Stop ends it, even with no file to put in: a Sprite's
		// environment waits for one whatever becomes of the command.
		const up = await env.absolutePath(".", context);
		if (!up.ok) {
			throw up.error;
		}
		const { files: listed = [], removed = [], restore = [] } = (await api.snapshot(Files, id, context)) ?? {};
		const here = placed.get(id) ?? new Map<string, string>();
		placed.set(id, here);

		// The files the person deleted leave first, once: the list stops naming their path, so a later file there stays.
		const cleared = await clear(env, id, removed, context);
		for (const path of cleared.gone) {
			here.delete(path);
		}

		// Then, in a fork, the files its history handed over are put back, once too, but those the person deleted since:
		// before what the conversation lists is copied, so a library's file there is the library's copy.
		const back =
			cleared.failure === undefined
				? await putAll(
						id,
						restore.filter((made) => stillListed(listed, made)),
						(made) => putIn(env, store, made, false, context),
						(path) => `putting ${path} back in`,
					)
				: { left: restore, failure: cleared.failure };
		if (cleared.gone.size > 0 || back.left.length < restore.length) {
			await api.commit(async (tx) => {
				const doc = await tx.doc(Files, id);
				if (cleared.gone.size > 0) {
					doc.removed = (doc.removed ?? []).map(({ path, ...file }) =>
						path === undefined || cleared.gone.has(path) ? file : { ...file, path },
					);
				}
				if (back.left.length === 0) {
					delete doc.restore;
				} else {
					doc.restore = [...back.left];
				}
			}, context);
		}
		if (back.failure !== undefined) {
			throw back.failure.error;
		}

		// Last, what the conversation lists: the last of two at one path, as a library's file and the one added there under
		// its name once it was removed. A library's file is the library's copy, which the assistant leaves as it is:
		// another version replaces it.
		const wanted = new Map(listed.map((file) => [workspacePath(file), file]));
		const missing: (StoredAt & { replace: boolean })[] = [];
		for (const [path, { sha, origin }] of wanted) {
			if (path !== undefined && here.get(path) !== sha) {
				missing.push({ sha, path, replace: origin === "library" });
			}
		}
		const copied = await putAll(
			id,
			missing,
			(file) => asOwner(env, file.path, context, () => putIn(env, store, file, file.replace, context)),
			(path) => `copying ${path} into`,
		);
		for (const file of missing) {
			// One kept out for want of room is tried again before the next command, since this one may make some.
			if (!copied.left.includes(file) && !copied.keptOut.includes(file)) {
				here.set(file.path, file.sha);
			}
		}
		if (copied.failure !== undefined) {
			throw copied.failure.error;
		}
	}

	return function placeFiles(api: ToolExecutionApi, context: Context): Promise<void> {
		const previous = placing.get(api.conversationId) ?? Promise.resolve();
		const next = previous.catch(() => undefined).then(() => place(api, context));
		placing.set(api.conversationId, next);
		// A sandbox still starting may take long: a Stop ends this call, and the next one waits for what is under way.
		return untilStopped(next, context.abortSignal);
	};
}
