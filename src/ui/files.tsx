import type { ConversationId } from "@earendil-works/pi-durable";
import {
	type AssetDetails,
	FILE_MAX,
	isInlineImage,
	isText,
	MEGABYTE_FROM,
	removedKey,
	type StoredFile,
	type Upload,
} from "../agent/files.ts";
import type { UploadRefusal } from "../agent/uploads.ts";
import { type Language, type MessageKey, t } from "../i18n.ts";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	DownloadIcon,
	EyeIcon,
	FileArchiveIcon,
	FileAudioIcon,
	FileCodeIcon,
	FileIcon,
	FileImageIcon,
	FileSpreadsheetIcon,
	FileTextIcon,
	FileVideoIcon,
	LoaderIcon,
	PresentationIcon,
	ShareIcon,
	TrashIcon,
	XIcon,
} from "./icons.tsx";
import { isPdf, isPreviewable, previewUrl } from "./preview.tsx";

/**
 * The folder PDF.js fetches its image decoders, fonts and colour profiles from, by name: the asset version goes in
 * its path, after this, since a `?v=` cannot follow the names it adds.
 */
export const PDFJS_FILES = "/vendor/pdfjs/";

/** A size in the interface's language and units: "512 bytes", "1.2 kB", "1,2 ko". */
export function formatBytes(bytes: number, language: Language): string {
	if (bytes < 1000) {
		return new Intl.NumberFormat(language, { style: "unit", unit: "byte", unitDisplay: "long" }).format(bytes);
	}
	const [unit, value] = bytes < MEGABYTE_FROM ? ["kilobyte", bytes / 1000] : ["megabyte", bytes / 1_000_000];
	return new Intl.NumberFormat(language, { style: "unit", unit, maximumFractionDigits: 1 }).format(value);
}

/** Where a conversation's file downloads, under the name it is listed with. */
export function fileUrl(conversation: ConversationId, file: Pick<StoredFile, "sha" | "name">): string {
	return `/c/${conversation}/files/${file.sha}/${encodeURIComponent(file.name)}`;
}

const REFUSALS: Record<UploadRefusal, MessageKey> = {
	too_large: "uploadTooLarge",
	needs_computer: "uploadUnreadable",
	too_long: "uploadTooLong",
};

/** Takes a file off the message being written (app/composer.js). `{name}` is filled in by app/composer.js for a chip it makes itself. */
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
			<span class="file-chip-meta text-destructive">
				{t(language, REFUSALS[reason], { max: formatBytes(FILE_MAX, language) })}
			</span>
			<RemoveButton name={name} language={language} />
		</li>
	);
}

/**
 * The chip app/composer.js shows while a file uploads, a spinner in place of its icon and how much has gone up
 * (`data-progress-label`), then swaps for the server's (`UploadChip` or `RefusedChip`). If the upload never gets an
 * answer, app/composer.js marks it failed with `data-failed-label`.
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
				>
					{t(language, "uploading")}
				</span>
				<RemoveButton name="{name}" language={language} />
			</li>
		</template>
	);
}

/**
 * What has app/panel.js open a file's contents in the panel's viewer rather than download it: a text file's preview,
 * rendered by the server, or a PDF, whose pages it draws from the file itself. Nothing for any other file.
 */
export function viewAttributes(conversation: ConversationId, file: StoredFile) {
	if (isPdf(file.type)) {
		return { "data-pdf": "" };
	}
	return isPreviewable(file.type) ? { "data-preview": previewUrl(conversation, file) } : undefined;
}

/**
 * One file as a link: an image opens in the viewer (`data-view-image`, app/panel.js) with its thumbnail, a text file or a
 * PDF opens there with its contents (`data-preview`, `data-pdf`), any other file downloads with its icon
 * (`data-view-file`: in the viewer too, pinned to an iPhone's home screen); then its name and size.
 */
function FileLink({
	conversation,
	file,
	language,
}: {
	conversation: ConversationId;
	file: StoredFile;
	language: Language;
}) {
	const image = isInlineImage(file.type);
	const view = viewAttributes(conversation, file);
	return (
		<a
			class="file-chip"
			href={fileUrl(conversation, file)}
			{...(image ? { "data-view-image": file.name } : { download: file.name, "data-view-file": file.name })}
			{...view}
			aria-label={t(language, image || view ? "viewFile" : "downloadFile", { name: file.name })}
		>
			{image ? (
				<img class="file-thumb" src={fileUrl(conversation, file)} alt="" loading="lazy" />
			) : (
				<FileTypeIcon file={file} />
			)}
			<span class="file-chip-name">{file.name}</span>
			<span class="file-chip-meta">{formatBytes(file.size, language)}</span>
		</a>
	);
}

/** The extensions each kind of file goes by, for its icon: office files read as zips, so their names say more. */
const KINDS: [RegExp, typeof FileIcon][] = [
	[/\.(?:csv|tsv|xlsx?|ods|numbers)$/i, FileSpreadsheetIcon],
	[/\.(?:pptx?|odp|key)$/i, PresentationIcon],
	[/\.(?:zip|tar|gz|tgz|7z|rar)$/i, FileArchiveIcon],
	[/\.(?:json|html?|xml|ya?ml|js|ts|py|css|sh)$/i, FileCodeIcon],
	[/\.(?:pdf|txt|md|docx?|odt|rtf|pages)$/i, FileTextIcon],
];

/** A file name's extension, as a document's line shows it (`PDF`), when it has a short one. */
export function extensionOf(name: string): string | undefined {
	const dot = name.lastIndexOf(".");
	const extension = dot > 0 ? name.slice(dot + 1) : "";
	return /^[a-z0-9]{1,5}$/i.test(extension) ? extension.toUpperCase() : undefined;
}

/** A file's icon by what it is: a picture, a sound, a film, a table, slides, an archive, code, a text, or any file. */
export function FileTypeIcon({ file }: { file: Pick<StoredFile, "name" | "type"> }) {
	if (file.type.startsWith("image/")) {
		return <FileImageIcon />;
	}
	if (file.type.startsWith("audio/")) {
		return <FileAudioIcon />;
	}
	if (file.type.startsWith("video/")) {
		return <FileVideoIcon />;
	}
	const Icon =
		KINDS.find(([extension]) => extension.test(file.name))?.[1] ?? (isText(file.type) ? FileTextIcon : FileIcon);
	return <Icon />;
}

/** A file the person deleted, where the transcript had it: its name, muted, and that it is gone. */
function DeletedFile({ name, language }: { name: string; language: Language }) {
	return (
		<span class="file-chip file-deleted">
			<TrashIcon />
			<span class="file-chip-name">{name}</span>
			<span class="file-chip-meta">{t(language, "fileDeleted")}</span>
		</span>
	);
}

/** Whether `file` is one the person deleted, by `removedKey`. */
const isRemoved = (file: StoredFile, removed: ReadonlySet<string> | undefined) =>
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
	const view = viewAttributes(conversation, file);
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
					{view ? (
						<a
							class="artifact-name"
							href={url}
							download={file.name}
							data-view-file={file.name}
							{...view}
							aria-label={t(language, "viewFile", { name: file.name })}
						>
							{file.name}
						</a>
					) : (
						<div class="truncate text-sm font-medium">{file.name}</div>
					)}
					<div class="text-xs text-muted-foreground">{formatBytes(file.size, language)}</div>
				</div>
				<div class="artifact-actions">
					{view && (
						<a
							class="btn"
							data-variant="outline"
							data-size="sm"
							href={url}
							download={file.name}
							data-view-file={file.name}
							{...view}
							aria-label={t(language, "viewFile", { name: file.name })}
						>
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

/** A picture a gallery shows, and the id its figure keeps, so a transcript morph keeps it rather than load it again. */
export type GalleryPicture = { id: string; details: AssetDetails };

/** Most tiles the grid shows: the last of them says how many more there are, which the viewer and the carousel show. */
const GALLERY_TILES = 4;

/** An asset's credit as one line of text, for the image viewer: its author, its license and its source. */
function creditText(source: AssetDetails["source"]): string {
	return [source.author, source.license, source.site].filter((part) => part !== undefined).join(" · ");
}

/**
 * Pictures one of the app's tools showed in the answer, together. One is drawn whole, its caption and credit under it,
 * as are the files a tool brings in that are not pictures, as an artifact's card. Several are a gallery whose layout
 * the CSS picks from the width the conversation has: a grid of tiles, a fifth and later ones summed up as "+N" on the
 * fourth, each tile's caption and credit over its foot, or, where the conversation is narrow, a carousel to swipe, one
 * picture at a time with its caption and credit under it, and dots that app/panel.js moves. Each picture opens in the image
 * viewer, which goes through all of them. The caption is the assistant's, and only ever shown as text.
 */
export function Gallery({
	pictures,
	conversation,
	removed,
	language,
}: {
	pictures: readonly GalleryPicture[];
	conversation: ConversationId;
	removed?: ReadonlySet<string>;
	language: Language;
}) {
	const [first] = pictures;
	if (first === undefined) {
		return null;
	}
	if (pictures.length === 1) {
		return <GalleryItem picture={first} conversation={conversation} removed={removed} language={language} single />;
	}
	const more = pictures.length - GALLERY_TILES;
	return (
		<div id={`gallery-${first.id}`} class="gallery-frame">
			<div class="gallery" data-count={Math.min(pictures.length, GALLERY_TILES + 1)}>
				{pictures.map((picture, index) => (
					<GalleryItem
						picture={picture}
						conversation={conversation}
						removed={removed}
						more={index === GALLERY_TILES - 1 && more > 0 ? more : undefined}
						language={language}
					/>
				))}
			</div>
			<div class="gallery-dots" aria-hidden="true">
				{pictures.map((_, index) => (
					<span data-active={index === 0 ? "" : undefined} />
				))}
			</div>
		</div>
	);
}

/**
 * One picture of a gallery, or the only one (`single`): the picture, linked to the image viewer with its caption and
 * credit, then its caption and its credit, linked to its page at the source. `more` is how many pictures the grid
 * leaves out after this one.
 */
function GalleryItem({
	picture,
	conversation,
	removed,
	more,
	single = false,
	language,
}: {
	picture: GalleryPicture;
	conversation: ConversationId;
	removed?: ReadonlySet<string>;
	more?: number;
	single?: boolean;
	language: Language;
}) {
	const { asset, source, caption } = picture.details;
	const kind = single ? "asset" : "gallery-item";
	if (isRemoved(asset, removed)) {
		return (
			<figure id={picture.id} class={kind}>
				<DeletedFile name={asset.name} language={language} />
			</figure>
		);
	}
	if (!isInlineImage(asset.type)) {
		return (
			<figure id={picture.id} class={kind}>
				<ArtifactCard conversation={conversation} file={asset} language={language} />
				<figcaption class="asset-credit">
					<Credit source={source} />
				</figcaption>
			</figure>
		);
	}
	const url = fileUrl(conversation, asset);
	return (
		<figure id={picture.id} class={kind}>
			<a
				href={url}
				data-view-image={asset.name}
				data-caption={caption}
				data-credit={creditText(source)}
				target="_blank"
				rel="noopener noreferrer"
			>
				<img
					src={url}
					alt={caption ?? source.title}
					width={picture.details.width}
					height={picture.details.height}
					loading="lazy"
				/>
			</a>
			{more !== undefined && (
				<span class="gallery-more">
					<span aria-hidden="true">+{more}</span>
					<span class="sr-only">{t(language, "morePictures", { count: more })}</span>
				</span>
			)}
			<figcaption>
				{caption !== undefined && <span class="asset-caption">{caption}</span>}
				<span class="asset-credit">
					<Credit source={source} />
				</span>
			</figcaption>
		</figure>
	);
}

/** An asset's credit: its author and license, then its source, linked to its page there. */
function Credit({ source }: { source: AssetDetails["source"] }) {
	const parts = [source.author, source.license].filter((part) => part !== undefined);
	return (
		<>
			{parts.map((part) => `${part} · `)}
			<a href={source.url} target="_blank" rel="noopener noreferrer">
				{source.site}
			</a>
		</>
	);
}

/**
 * An asset a tool only saved for the workspace (`save_image`), as its step shows it: a small card with its thumbnail,
 * which opens it in the viewer, or a download for another file, then its name and its credit.
 */
export function AssetChip({
	id,
	conversation,
	details,
	removed,
	language,
}: {
	id: string;
	conversation: ConversationId;
	details: AssetDetails;
	removed?: ReadonlySet<string>;
	language: Language;
}) {
	const { asset, source } = details;
	if (isRemoved(asset, removed)) {
		return (
			<div id={id}>
				<DeletedFile name={asset.name} language={language} />
			</div>
		);
	}
	const url = fileUrl(conversation, asset);
	const image = isInlineImage(asset.type);
	return (
		<div id={id} class="asset-chip">
			<a
				class="asset-chip-file"
				href={url}
				{...(image
					? { "data-view-image": asset.name, target: "_blank", rel: "noopener noreferrer" }
					: { download: asset.name, "data-view-file": asset.name })}
				aria-label={t(language, image ? "viewFile" : "downloadFile", { name: asset.name })}
			>
				{image ? <img src={url} alt="" loading="lazy" /> : <FileIcon />}
			</a>
			<div class="min-w-0">
				<div class="truncate text-sm">{asset.name}</div>
				<div class="asset-credit">
					<Credit source={source} />
				</div>
			</div>
		</div>
	);
}

/**
 * The image viewer: an image of the transcript or the panel over the whole screen, on black, as large as the screen
 * lets it be, with a bar across its top that the picture shows through: its caption or name, the download, and the ✕
 * that closes it, as do Escape and a tap beside the picture. A picture with a credit has it along the foot. A picture of
 * a gallery has its place in it beside its caption, and the buttons on either side, the arrow keys and a swipe go to
 * the gallery's others. In the app pinned to an iPhone's home screen it also shows any other
 * file by its name (app/panel.js picks): pinned there, the page has no back button and iOS keeps its own links inside it, so
 * a file opened in its place, or a download, strands the reader. The file goes to the share sheet instead (save to
 * Files, AirDrop, open in another app), which closes back onto the conversation, and that button takes the download's
 * place. Text files and PDFs open in the panel's viewer instead (`panel.tsx`).
 */
export function ImageViewer({ language }: { language: Language }) {
	const button = {
		class: "btn",
		"data-variant": "ghost",
		"data-size": "icon",
		"data-side": "bottom",
		"data-align": "end",
	};
	return (
		<dialog id="image-viewer" class="image-viewer" aria-labelledby="image-viewer-name">
			<div class="image-viewer-bar">
				<p id="image-viewer-name" class="image-viewer-name" data-viewer-name />
				<span class="image-viewer-count" data-viewer-count data-label={t(language, "pictureOf")} hidden />
				<a
					{...button}
					download=""
					data-tooltip={t(language, "download")}
					data-viewer-download
					data-label={t(language, "downloadFile", { name: "{name}" })}
				>
					<DownloadIcon />
				</a>
				<button
					{...button}
					type="button"
					aria-label={t(language, "shareFile")}
					data-tooltip={t(language, "shareFile")}
					data-viewer-share
					hidden
				>
					<ShareIcon />
				</button>
				<button
					{...button}
					type="button"
					aria-label={t(language, "close")}
					data-tooltip={t(language, "close")}
					data-dialog-close
				>
					<XIcon />
				</button>
			</div>
			<img alt="" data-viewer-image hidden />
			<button
				class="btn image-viewer-step"
				data-variant="ghost"
				data-size="icon"
				type="button"
				aria-label={t(language, "previousPicture")}
				data-viewer-step="-1"
				hidden
			>
				<ChevronLeftIcon />
			</button>
			<button
				class="btn image-viewer-step"
				data-variant="ghost"
				data-size="icon"
				type="button"
				aria-label={t(language, "nextPicture")}
				data-viewer-step="1"
				hidden
			>
				<ChevronRightIcon />
			</button>
			<p class="image-viewer-credit" data-viewer-credit hidden />
			<div class="image-viewer-file" data-viewer-file hidden>
				<span class="text-white/70 [&>svg]:size-12">
					<FileIcon />
				</span>
				<span data-viewer-file-name />
			</div>
		</dialog>
	);
}
