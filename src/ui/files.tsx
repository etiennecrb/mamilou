// Files in a conversation: those a message carries, and those the assistant hands over.

import type { ConversationId } from "@earendil-works/pi-durable";
import { removedKey, type StoredFile } from "../extensions/conversations/files.ts";
import { t } from "../i18n.ts";
import { isInlineImage } from "../shared/file-type.ts";
import type { Language } from "../shared/language.ts";
import { FileTypeIcon, fileLink, fileUrl, formatBytes, viewAttributes } from "./file-link.tsx";
import { DownloadIcon, EyeIcon, TrashIcon } from "./icons.tsx";

/** One file as a link (`fileLink`): an image's thumbnail or another file's icon, then its name and size. */
function FileLink({
	conversation,
	file,
	language,
}: {
	conversation: ConversationId;
	file: StoredFile;
	language: Language;
}) {
	return (
		<a class="file-chip" {...fileLink(conversation, file, language)}>
			{isInlineImage(file.type) ? (
				<img class="file-thumb" src={fileUrl(conversation, file)} alt="" loading="lazy" />
			) : (
				<FileTypeIcon file={file} />
			)}
			<span class="file-chip-name">{file.name}</span>
			<span class="file-chip-meta">{formatBytes(file.size, language)}</span>
		</a>
	);
}

/** A file the person deleted, where the transcript had it: its name, muted, and that it is gone. */
export function DeletedFile({ name, language }: { name: string; language: Language }) {
	return (
		<span class="file-chip file-deleted">
			<TrashIcon />
			<span class="file-chip-name">{name}</span>
			<span class="file-chip-meta">{t(language, "fileDeleted")}</span>
		</span>
	);
}

/** Whether `file` is one the person deleted, by `removedKey`. */
export const isRemoved = (file: StoredFile, removed: ReadonlySet<string> | undefined) =>
	removed?.has(removedKey(file)) === true;

/** The files of a message from the person, above its text, on the right like the message; a deleted one says so. */
export function MessageFiles({
	conversation,
	files,
	removed,
	language,
}: {
	conversation: ConversationId;
	files: readonly StoredFile[];
	removed?: ReadonlySet<string>;
	language: Language;
}) {
	return (
		<ul class="message-files">
			{files.map((file) => (
				<li>
					{isRemoved(file, removed) ? (
						<DeletedFile name={file.name} language={language} />
					) : (
						<FileLink conversation={conversation} file={file} language={language} />
					)}
				</li>
			))}
		</ul>
	);
}

/**
 * A file the assistant handed over (`create_artifact`): its name, size and a download button, and an image shown
 * whole, opening at full size in the viewer. A text file or a PDF also has a view button, which, like its name,
 * opens its contents there.
 */
export function ArtifactCard({
	conversation,
	file,
	removed,
	language,
}: {
	conversation: ConversationId;
	file: StoredFile;
	removed?: ReadonlySet<string>;
	language: Language;
}) {
	if (isRemoved(file, removed)) {
		return <DeletedFile name={file.name} language={language} />;
	}
	const url = fileUrl(conversation, file);
	const opens = viewAttributes(conversation, file) !== undefined;
	const link = fileLink(conversation, file, language);
	return (
		<div class="artifact-card">
			{isInlineImage(file.type) && (
				<a href={url} data-view-image={file.name} target="_blank" rel="noopener noreferrer">
					<img class="artifact-preview" src={url} alt={file.name} loading="lazy" />
				</a>
			)}
			<div class="artifact-row">
				<FileTypeIcon file={file} />
				<div class="min-w-0 flex-1">
					{opens ? (
						<a class="artifact-name" {...link}>
							{file.name}
						</a>
					) : (
						<div class="truncate text-sm font-medium">{file.name}</div>
					)}
					<div class="text-xs text-muted-foreground">{formatBytes(file.size, language)}</div>
				</div>
				<div class="artifact-actions">
					{opens && (
						<a class="btn" data-variant="outline" data-size="sm" {...link}>
							<EyeIcon />
							<span>{t(language, "view")}</span>
						</a>
					)}
					<a
						class="btn"
						data-variant="outline"
						data-size="sm"
						href={url}
						download={file.name}
						data-view-file={file.name}
						aria-label={t(language, "downloadFile", { name: file.name })}
					>
						<DownloadIcon />
						<span>{t(language, "download")}</span>
					</a>
				</div>
			</div>
		</div>
	);
}
