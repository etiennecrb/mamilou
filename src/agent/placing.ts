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
import { type FileStore, Files, type HandedOver, stillListed, workspacePath } from "./files.ts";
import { remoteFields } from "./sandbox.ts";

/**
 * Removes `path`, relative to the workspace, as the conversation's own user. A command of the conversation can have
 * taken that user's write permission away from the folder (`chmod a-w project`), which would keep a project's file in
 * a conversation shared or moved since. As the folders' owner the user can always give it back, so a removal that
 * failed does that, for the workspace itself and the path's first folder, and tries once more.
 */
async function removeOwned(env: ExecutionEnv, path: string, context: Context) {
	const removed = await env.remove(path, { force: true }, context);
	const top = path.split("/")[0] ?? "";
	if (removed.ok || path.startsWith("/") || top === "" || top === "." || top === "..") {
		return removed;
	}
	await env.exec(["sh", "-c", 'chmod u+rwx . && chmod -R u+rwX -- "$1"', "sh", top], { timeout: 30 }, context);
	return env.remove(path, { force: true }, context);
}

/** What a `FileError` says when the sandbox answered that the file itself cannot be read or written. */
const FILE_REFUSALS: ReadonlySet<string> = new Set([
	"not_found",
	"permission_denied",
	"not_directory",
	"is_directory",
	"invalid",
]);

/** The system errors a sandbox may answer once and not the next time: it was busy or short of something. */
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

/** How many commands try a put-back whose failure may pass, before it is let go. */
const PUT_BACK_TRIES = 3;

/**
 * What a failed file operation says of the sandbox:
 *
 * - `unanswered`: it did not answer (a connection lost, a daemon that did not start, a call aborted), so nothing is
 *   known of the file;
 * - `passing`: it answered with a system error that may be gone at the next try (`PASSING`);
 * - `refused`: it answered anything else about the file, by one of the codes only its answer gives, or by a system
 *   error the environment has no code for (a full or read-only disk, a file where a folder should be, one this list
 *   does not know), which it keeps as the error's cause (`remoteFields`).
 */
function failureOf(error: FileError): "unanswered" | "passing" | "refused" {
	const fields = remoteFields(error.cause);
	const code = fields?.lost === true ? undefined : fields?.code;
	const system = typeof code === "string" && /^E[A-Z]/.test(code) ? code : undefined;
	if (system !== undefined && PASSING.has(system)) {
		return "passing";
	}
	return system !== undefined || FILE_REFUSALS.has(error.code) ? "refused" : "unanswered";
}

/**
 * Puts a file the assistant handed over back at its path in the workspace, from its stored bytes, unless a file is
 * there already: what the conversation has since is never overwritten. The environment writes a file in pieces, so the
 * bytes go under a short name of their own in the same folder first, and are moved once whole: a file at the path is
 * never a cut one, which would then be left as it is.
 *
 * Returns nothing once the put-back is settled, done or let go:
 *
 * - a sandbox that did not answer throws, every time: the command would fail anyway, and so would the next put-back;
 * - a failure that may pass, the sandbox's (`failureOf`) or a stored copy that cannot be read, is returned for the
 *   put-back to be tried again before the next command, while `again()` says so, then is let go;
 * - any other, the file's own (its bytes gone from the store, its path not writable), is let go at once: tried again
 *   before every command, it would stop the conversation's tools for good, and a missing file can be made again.
 *
 * What is let go is said in the log.
 */
async function putBack(
	env: ExecutionEnv,
	store: FileStore,
	made: HandedOver,
	id: ConversationId,
	again: () => boolean,
	context: Context,
): Promise<{ failure: unknown } | undefined> {
	const failed = (error: unknown, failure: ReturnType<typeof failureOf>) => {
		if (failure === "unanswered") {
			throw error;
		}
		if (failure === "passing" && again()) {
			return { failure: error };
		}
		console.error(`putting ${made.path} back in conversation ${id}'s workspace failed`, error);
		return undefined;
	};
	const exists = await env.exists(made.path, context);
	if (!exists.ok) {
		return failed(exists.error, failureOf(exists.error));
	}
	if (exists.value) {
		return undefined;
	}
	let bytes: Uint8Array;
	try {
		bytes = await store.read(made.sha);
	} catch (error) {
		return failed(error, (error as NodeJS.ErrnoException).code === "ENOENT" ? "refused" : "passing");
	}
	// Not the path with a suffix: a name near the system's longest would pass it.
	const whole = `${made.path.slice(0, made.path.lastIndexOf("/") + 1)}.${made.sha.slice(0, 8)}.part`;
	const written = await env.writeFile(whole, bytes, context);
	const moved = written.ok ? await env.renameFile(whole, made.path, context) : written;
	if (moved.ok) {
		return undefined;
	}
	const retry = failed(moved.error, failureOf(moved.error));
	if (retry === undefined) {
		await env.remove(whole, { force: true }, context);
	}
	return retry;
}

/**
 * The files each conversation has in its workspace, in `store`: the function returned puts there, before a tool reads
 * it, what the conversation lists.
 */
export function workspaceFiles(store: FileStore) {
	// The attachments, assets and library files each conversation has in its workspace, as far as this process knows, by
	// hash and path. After a restart a file is looked for once more, and copied only if it is missing: one the assistant
	// edited stays edited. A library file is copied again then, and whenever its version changes. The files the person
	// deleted are removed first, once: the list stops naming their path, so a later file there stays. In a fork, the
	// files its history handed over are put back next, once too (`Files`' `restore`).
	const placed = new Map<ConversationId, Set<string>>();
	// One copy at a time per conversation, so a `read` running beside a `bash` never sees a file half written.
	const placing = new Map<ConversationId, Promise<void>>();
	// How many commands tried a put-back whose failure may pass, by conversation, hash and path, until it is settled.
	// In this process only: after a restart it is tried afresh.
	const tries = new Map<string, number>();

	async function place(api: ToolExecutionApi, context: Context): Promise<void> {
		const env = api.env;
		if (env === undefined) {
			return;
		}
		const doc = await api.snapshot(Files, api.conversationId, context);
		const listed = doc?.files ?? [];
		const gone = new Set<string>();
		for (const { path } of doc?.removed ?? []) {
			if (path !== undefined && !gone.has(path)) {
				const removed = await removeOwned(env, path, context);
				// A copy that cannot be removed, at a path the conversation's user cannot write as an artifact's can be, is
				// let go: tried again before every command, it would stop the conversation's tools for good.
				if (!removed.ok) {
					console.error(`removing ${path} from conversation ${api.conversationId}'s workspace failed`, removed.error);
				}
				gone.add(path);
			}
		}
		// Then the files a fork's history handed over, but those the person deleted since: before what the conversation
		// lists is placed, so a library's file there is the library's copy. The list keeps those to try again, and the
		// command fails once the others are settled: a failure that may pass costs the conversation two commands at most,
		// however many files it has.
		const restore = doc?.restore ?? [];
		const left: HandedOver[] = [];
		let failed: { failure: unknown } | undefined;
		for (const [index, made] of restore.entries()) {
			if (!stillListed(listed, made)) {
				continue;
			}
			const key = `${api.conversationId}/${made.sha}/${made.path}`;
			const again = () => {
				const tried = (tries.get(key) ?? 0) + 1;
				tries.set(key, tried);
				return tried < PUT_BACK_TRIES;
			};
			try {
				const retry = await putBack(env, store, made, api.conversationId, again, context);
				if (retry === undefined) {
					tries.delete(key);
				} else {
					left.push(made);
					failed ??= retry;
				}
			} catch (failure) {
				// No answer: this one and those after it wait for a sandbox that does.
				left.push(...restore.slice(index));
				failed ??= { failure };
				break;
			}
		}
		if (gone.size > 0 || left.length < restore.length) {
			await api.commit(async (tx) => {
				const files = await tx.doc(Files, api.conversationId);
				if (gone.size > 0) {
					files.removed = (files.removed ?? []).map(({ path, ...removed }) =>
						path === undefined || gone.has(path) ? removed : { ...removed, path },
					);
				}
				if (left.length === 0) {
					delete files.restore;
				} else {
					files.restore = left;
				}
			}, context);
		}
		if (failed !== undefined) {
			throw failed.failure;
		}
		const done = placed.get(api.conversationId) ?? new Set<string>();
		placed.set(api.conversationId, done);
		// A file listed again at a path just cleared is copied again.
		for (const key of done) {
			if ([...gone].some((path) => key.endsWith(`/${path}`))) {
				done.delete(key);
			}
		}
		for (const file of listed) {
			const path = workspacePath(file);
			const key = `${file.sha}/${path}`;
			if (path === undefined || done.has(key)) {
				continue;
			}
			const exists = await env.exists(path, context);
			if (!exists.ok) {
				throw exists.error;
			}
			// A library's file is the library's copy, which the assistant leaves as it is: a newer version replaces it.
			if (!exists.value || file.origin === "library") {
				const written = await env.writeFile(path, await store.read(file.sha), context);
				if (!written.ok) {
					throw written.error;
				}
			}
			done.add(key);
		}
	}

	return function placeFiles(api: ToolExecutionApi, context: Context): Promise<void> {
		const previous = placing.get(api.conversationId) ?? Promise.resolve();
		const next = previous.catch(() => undefined).then(() => place(api, context));
		placing.set(api.conversationId, next);
		return next;
	};
}
