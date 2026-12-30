// The page's one image viewer (app/viewer.js).

import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon, FileIcon, ShareIcon, XIcon } from "./icons.tsx";

/**
 * The image viewer: an image of the transcript or the panel over the whole screen, on black, as large as the screen
 * lets it be, with a bar across its top that the picture shows through: its caption or name, the download, and the ✕
 * that closes it, as do Escape and a tap beside the picture. A picture with a credit has it along the foot. A picture
 * of a gallery has its place in it beside its caption, and the buttons on either side, the arrow keys and a swipe go to
 * the gallery's others. In the app pinned to an iPhone's home screen it also shows any other file by its name
 * (app/viewer.js): pinned there, the page has no back button and iOS keeps its own links inside it, so a file opened in
 * its place, or a download, strands the reader. The file goes to the share sheet instead (save to Files, AirDrop, open
 * in another app), which closes back onto the conversation, and that button takes the download's place. Text files and
 * PDFs open in the panel's viewer instead (`panel.tsx`).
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
			<p class="image-viewer-failed" role="status" data-viewer-failed hidden>
				{t(language, "previewFailed")}
			</p>
		</dialog>
	);
}
