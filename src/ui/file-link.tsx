// A conversation's file as every part of the interface names and opens it: its address, its size, its kind's icon, and
// what a click on it does.

import type { ConversationId } from "@earendil-works/pi-durable";
import type { StoredFile } from "../extensions/conversations/files.ts";
import { t } from "../i18n.ts";
import { MEGABYTE_FROM } from "../shared/file-size.ts";
import { isInlineImage, isText } from "../shared/file-type.ts";
import type { Language } from "../shared/language.ts";
import {
	FileArchiveIcon,
	FileAudioIcon,
	FileCodeIcon,
	FileIcon,
	FileImageIcon,
	FileSpreadsheetIcon,
	FileTextIcon,
	FileVideoIcon,
	PresentationIcon,
} from "./icons.tsx";
import { isPdf, isPreviewable, previewUrl } from "./preview.tsx";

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
 * A link to one of `conversation`'s files: an image opens in the viewer (`data-view-image`, app/viewer.js), a text file
 * or a PDF opens there with its contents (`data-preview`, `data-pdf`), any other file downloads (`data-view-file`: in
 * the viewer too, pinned to an iPhone's home screen). Its label says which.
 */
export function fileLink(conversation: ConversationId, file: StoredFile, language: Language) {
	const image = isInlineImage(file.type);
	const view = viewAttributes(conversation, file);
	return {
		href: fileUrl(conversation, file),
		...(image ? { "data-view-image": file.name } : { download: file.name, "data-view-file": file.name }),
		...view,
		"aria-label": t(language, image || view ? "viewFile" : "downloadFile", { name: file.name }),
	};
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
