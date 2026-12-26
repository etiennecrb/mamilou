// The bytes of the files that conversations (`files.ts`) and libraries (`library.ts`) list, under DATA_DIR/files: one
// file per content, named by its SHA-256, outside SQLite, which Pi Durable owns, and stored once however often they are
// attached. At startup, `sweep()` removes the stored files that no conversation and no library lists any more.

import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm, stat, utimes } from "node:fs/promises";
import { join } from "node:path";
import { FILE_MAX } from "../extensions/conversations/files.ts";
import { HEAD_BYTES } from "./file-type.ts";

/** How long a stored file nobody lists is kept: a page may still hold an upload whose message is not sent yet. */
const UNLISTED_GRACE_MS = 24 * 60 * 60 * 1000;

/** A file larger than the limit, refused while it was being stored. */
export class FileTooLarge extends Error {
	constructor(readonly max: number) {
		super(`file larger than ${max} bytes`);
	}
}

const SHA = /^[0-9a-f]{64}$/;

/** Whether `value` is the hash a stored file is named by. */
export function isSha(value: string): boolean {
	return SHA.test(value);
}

export type FileStore = ReturnType<typeof openFileStore>;

/** The stored files, in `dir`, which is created with the first one. */
export function openFileStore(dir: string) {
	function pathOf(sha: string): string {
		if (!isSha(sha)) {
			throw new Error(`not a file hash: ${sha}`);
		}
		return join(dir, sha);
	}

	/** Moves a written temporary file to its hash; the same bytes already stored are kept, and dated as new. */
	async function settle(temp: string, sha: string): Promise<void> {
		const target = pathOf(sha);
		if ((await sizeOf(target)) !== undefined) {
			await rm(temp, { force: true });
			const now = new Date();
			await utimes(target, now, now);
			return;
		}
		await rename(temp, target);
	}

	async function sizeOf(path: string): Promise<number | undefined> {
		try {
			return (await stat(path)).size;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				return undefined;
			}
			throw error;
		}
	}

	return {
		/** The stored file's path, to stream it. */
		path: pathOf,
		/**
		 * Store `source`, hashing it while it is written, so a large upload is never held in memory. Throws `FileTooLarge`
		 * past `max` bytes, leaving nothing behind.
		 */
		async put(
			source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
			max = FILE_MAX,
		): Promise<{ sha: string; size: number }> {
			await mkdir(dir, { recursive: true });
			const temp = join(dir, `.upload-${randomUUID()}`);
			const hash = createHash("sha256");
			const handle = await open(temp, "wx");
			let size = 0;
			try {
				for await (const chunk of source) {
					size += chunk.byteLength;
					if (size > max) {
						throw new FileTooLarge(max);
					}
					hash.update(chunk);
					// All of it: `write` may take only part of a chunk.
					await handle.writeFile(chunk);
				}
				// The message that lists it is committed next: the bytes must be on disk first.
				await handle.sync();
			} catch (error) {
				await handle.close();
				await rm(temp, { force: true });
				throw error;
			}
			await handle.close();
			const sha = hash.digest("hex");
			await settle(temp, sha);
			return { sha, size };
		},
		/** The size of a stored file, or `undefined` when there is none with this hash. */
		async size(sha: string): Promise<number | undefined> {
			return sizeOf(pathOf(sha));
		},
		async read(sha: string): Promise<Buffer> {
			return readFile(pathOf(sha));
		},
		/** The first bytes of a stored file, which `fileType()` reads. */
		async head(sha: string): Promise<Uint8Array> {
			const handle = await open(pathOf(sha), "r");
			try {
				const buffer = new Uint8Array(HEAD_BYTES);
				const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
				return buffer.subarray(0, bytesRead);
			} finally {
				await handle.close();
			}
		},
		/**
		 * Remove the stored files no conversation lists (`listed`), and temporary files a crash left, unless they are
		 * younger than a day: a page may still hold an upload whose message is not sent yet. Returns how many went.
		 */
		async sweep(listed: ReadonlySet<string>, now = Date.now()): Promise<number> {
			let names: string[];
			try {
				names = await readdir(dir);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") {
					return 0;
				}
				throw error;
			}
			let removed = 0;
			for (const name of names) {
				if (listed.has(name)) {
					continue;
				}
				const info = await stat(join(dir, name)).catch(() => undefined);
				if (info === undefined || !info.isFile() || now - info.mtimeMs < UNLISTED_GRACE_MS) {
					continue;
				}
				await rm(join(dir, name), { force: true });
				removed += 1;
			}
			return removed;
		},
	};
}
