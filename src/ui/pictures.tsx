// The pictures a tool brought into a conversation: shown in the answer, one whole or several as a gallery, or saved in
// their step, each with its credit.

import type { ConversationId } from "@earendil-works/pi-durable";
import type { AssetDetails } from "../extensions/conversations/files.ts";
import { t } from "../i18n.ts";
import { isInlineImage } from "../shared/file-type.ts";
import type { Language } from "../shared/language.ts";
import { fileUrl } from "./file-link.tsx";
import { ArtifactCard, DeletedFile, isRemoved } from "./files.tsx";
import { FileIcon } from "./icons.tsx";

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
 * picture at a time with its caption and credit under it, and dots that app/viewer.js moves. Each picture opens in the
 * image viewer, which goes through all of them. The caption is the assistant's, and only ever shown as text.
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
