// The files of the message being written, as chips in the composer (app/composer.js).

import type { Upload } from "../extensions/conversations/files.ts";
import type { UploadRefusal } from "../extensions/conversations/uploads.ts";
import { type MessageKey, t } from "../i18n.ts";
import { FILE_MAX } from "../shared/file-size.ts";
import type { Language } from "../shared/language.ts";
import { formatBytes } from "./file-link.tsx";
import { FileIcon, LoaderIcon, XIcon } from "./icons.tsx";

const REFUSALS: Record<UploadRefusal, MessageKey> = {
	too_large: "uploadTooLarge",
	needs_computer: "uploadUnreadable",
	too_long: "uploadTooLong",
};

/**
 * Takes a file off the message being written (app/composer.js). `{name}` is filled in by app/composer.js for a chip it
 * makes itself.
 */
function RemoveButton({ name, language }: { name: string; language: Language }) {
	const label = t(language, "removeFile", { name });
	return (
		<button
			class="btn size-6 shrink-0"
			data-variant="ghost"
			type="button"
			aria-label={label}
			data-tooltip={label}
			data-side="top"
			data-align="center"
			data-remove-file
		>
			<XIcon />
		</button>
	);
}

/** A file uploaded for the message being written. The hidden input sends it with the message, by hash and name. */
export function UploadChip({ file, language }: { file: Upload; language: Language }) {
	return (
		<li class="file-chip" data-upload>
			<input type="hidden" name="file" value={`${file.sha}/${file.name}`} />
			<FileIcon />
			<span class="file-chip-name">{file.name}</span>
			<span class="file-chip-meta">{formatBytes(file.size, language)}</span>
			<RemoveButton name={file.name} language={language} />
		</li>
	);
}

/** An upload the server refused, and why, until it is taken off; it sends nothing with the message. */
export function RefusedChip({ name, reason, language }: { name: string; reason: UploadRefusal; language: Language }) {
	return (
		<li class="file-chip" data-refused>
			<FileIcon />
			<span class="file-chip-name">{name}</span>
			<span class="file-chip-meta">{t(language, REFUSALS[reason], { max: formatBytes(FILE_MAX, language) })}</span>
			<RemoveButton name={name} language={language} />
		</li>
	);
}

/**
 * The chip app/composer.js shows while a file uploads, a spinner in place of its icon and how much has gone up
 * (`data-progress-label`), then swaps for the server's (`UploadChip` or `RefusedChip`). If the upload gets no such
 * answer, app/composer.js marks it as a refused one, with `data-failed-label`, or `data-unread-label` when the browser
 * could not read the file.
 */
export function UploadTemplate({ language }: { language: Language }) {
	return (
		<template id="upload-chip">
			<li class="file-chip" data-uploading>
				<FileIcon />
				<span class="upload-spinner">
					<LoaderIcon />
				</span>
				<span class="file-chip-name" data-name />
				<span
					class="file-chip-meta"
					data-status
					data-progress-label={t(language, "uploadProgress", { percent: "{percent}" })}
					data-failed-label={t(language, "uploadFailed")}
					data-unread-label={t(language, "uploadUnread")}
				>
					{t(language, "uploading")}
				</span>
				<RemoveButton name="{name}" language={language} />
			</li>
		</template>
	);
}
