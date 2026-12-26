// A file a person sends ahead of its message: stored by its bytes, described for the composer's chip, and refused when
// the model its message would go out on could not read it.

import type { Api, Model } from "@earendil-works/pi-ai";
import { cleanName } from "../../shared/file-names.ts";
import { type FileStore, FileTooLarge, isSha } from "../../shared/file-store.ts";
import { fileType, isText } from "../../shared/file-type.ts";
import { BadFile, type Upload } from "./files.ts";

/**
 * Why an upload is refused: it is past FILE_MAX, or, without a computer, the model could only read it with one, or it
 * is text too long to go in the message.
 */
export type UploadRefusal = "too_large" | "needs_computer" | "too_long";

type UploadsDeps = {
	store: FileStore;
	/** Whether there is a sandbox, whose workspace takes any file. */
	computer: boolean;
	/** The model of entry `entry` of MODELS, `default`'s without one. */
	modelOf(entry: string | undefined): Model<Api>;
};

export function uploads({ store, computer, modelOf }: UploadsDeps) {
	/** A file the composer names, as stored: its size and type from its bytes, its name cleaned again. */
	async function describeUpload(named: { sha: string; name: string }): Promise<Upload> {
		const size = isSha(named.sha) ? await store.size(named.sha) : undefined;
		if (size === undefined) {
			throw new BadFile(`no stored file ${named.sha}`);
		}
		const name = cleanName(named.name);
		return { sha: named.sha, name, size, type: fileType(await store.head(named.sha), name) };
	}

	/**
	 * Without a computer, `model` reads a file only in the message itself: UTF-8 text short enough. With one, any file
	 * goes in the workspace, images included, which the model sees by reading them there.
	 */
	async function refusalOf(file: Upload, model: Model<Api>): Promise<UploadRefusal | undefined> {
		if (computer) {
			return undefined;
		}
		if (!isText(file.type)) {
			return "needs_computer";
		}
		// The text is sent again with every later turn: at most about a quarter of the context window, at four bytes or
		// so a token.
		if (file.size > model.contextWindow) {
			return "too_long";
		}
		try {
			new TextDecoder("utf-8", { fatal: true }).decode(await store.read(file.sha));
			return undefined;
		} catch {
			return "needs_computer";
		}
	}

	/**
	 * Store a file for a message not sent yet. Refused past FILE_MAX, and when the model of entry `entry` of MODELS, the
	 * one the composer has picked (`default` without one), could not read it (`refusalOf`); its message checks it again
	 * on the entry it goes out on. A refused file stays stored until the next start's sweep, since another conversation
	 * may list the same bytes.
	 */
	async function upload(
		source: AsyncIterable<Uint8Array>,
		name: string,
		entry?: string,
	): Promise<{ ok: true; file: Upload } | { ok: false; reason: UploadRefusal }> {
		let stored: { sha: string };
		try {
			stored = await store.put(source);
		} catch (error) {
			if (error instanceof FileTooLarge) {
				return { ok: false, reason: "too_large" };
			}
			throw error;
		}
		const file = await describeUpload({ sha: stored.sha, name });
		const reason = await refusalOf(file, modelOf(entry));
		return reason === undefined ? { ok: true, file } : { ok: false, reason };
	}

	return { describeUpload, refusalOf, upload };
}
