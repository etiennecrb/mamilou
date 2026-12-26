// Pictures from Wikimedia Commons, the free media library behind Wikipedia: `find_images` searches it, `show_images`
// fetches one picture or several and `save_image` one, and each is kept among the conversation's files (`keep`), which
// the workspace gets. Pictures shown are drawn in the answer where the call is, together, each with the caption the
// assistant gave it; one saved for a document only as a small card in its step. All have their author and license.
//
// Commons has no MCP server and needs no key, so these tools hold no credential. They reach only Commons' API and the
// hosts it serves pictures from, and the model names a file, never a URL. The picture is fetched here and the page
// loads it from the app, so the page's CSP keeps `img-src 'self'`; what comes must be an image the page shows.

import type { Context } from "@earendil-works/chord/context";
import {
	defineExtension,
	defineTool,
	type Extension,
	section,
	type ToolExecutionApi,
} from "@earendil-works/pi-durable";
import { arr, int, obj, opt, str } from "@earendil-works/pi-schema";
import { formatSize } from "../../shared/file-size.ts";
import { fileType, isInlineImage } from "../../shared/file-type.ts";
import { cut, oneLine, visibleLine } from "../../shared/text.ts";

export const FIND_IMAGES_TOOL = "find_images";
export const SHOW_IMAGES_TOOL = "show_images";
/**
 * The tool that showed one picture, before `show_images`: older conversations call it, and the page still draws them.
 */
export const SHOW_IMAGE_TOOL = "show_image";
export const SAVE_IMAGE_TOOL = "save_image";

/** A picture the app kept: its name in the workspace's folder and its size, beside whatever else the app says of it. */
type KeptPicture = { name: string; size: number };

/** Where a picture comes from, which its credit says: built here from what Commons answers, never by the model. */
type PictureSource = { site: string; url: string; title: string; author?: string; license?: string };

/**
 * What a call that saved a picture returns in its details, for the page: the picture as the app kept it, where it comes
 * from and its size in pixels, and whether it is shown under the answer, with its caption, or only saved.
 */
type PictureDetails = {
	asset: KeptPicture;
	source: PictureSource;
	shown: boolean;
	width?: number;
	height?: number;
	caption?: string;
};

/** What the images need of the app. */
export type ImagesNeeds = {
	/**
	 * The folder of the assistant's workspace that kept pictures go in, relative to its directory, as the model reads
	 * it; `undefined` with no computer to use a picture on, and then none is saved for a document.
	 */
	folder: string | undefined;
	/** How to reach whoever runs the app, for the User-Agent; `undefined` when they gave nothing. */
	contact: string | undefined;
	/** The network's. */
	fetch: typeof globalThis.fetch;
	/**
	 * Keep the picture `bytes`, which call `api` fetched, among its conversation's files, under `name` or a number of it
	 * that is free in `folder`. The same picture kept again, as after a crash, is the one there already.
	 */
	keep: (api: ToolExecutionApi, bytes: Uint8Array, name: string, context: Context) => Promise<KeptPicture>;
};

const API_URL = "https://commons.wikimedia.org/w/api.php";
/** Where the API's picture addresses point: thumbnails, and an original narrower than WIDTH as it is. */
const IMAGE_HOSTS = new Set(["thumb.wikimedia.org", "upload.wikimedia.org"]);
/** A file's page, which its credit links to. */
const FILE_PAGE = "https://commons.wikimedia.org/wiki/";
/** The width pictures come at: one of the thumbnail sizes Wikimedia keeps ready, enough for the page and a slide. */
const WIDTH = 1280;
/** Largest picture taken. A thumbnail is far smaller, and so is nearly every original narrower than WIDTH. */
const IMAGE_MAX = 10_000_000;
const TIMEOUT_MS = 20_000;
const RESULTS_DEFAULT = 8;
const RESULTS_MAX = 20;
/** Photos and drawings, which Commons renders as PNG; not videos, sounds or documents. */
const PICTURES = "filetype:bitmap|drawing";
/** Longest description a search result quotes. */
const DESCRIPTION_MAX = 240;
/** Most pictures one call shows: a gallery, not an album. */
const SHOWN_MAX = 10;
/** Longest caption kept, which a tile has room for on a line or two. */
const CAPTION_MAX = 120;

type Metadata = Partial<Record<"ObjectName" | "ImageDescription" | "Artist" | "LicenseShortName", { value?: unknown }>>;
type ImageInfo = {
	width?: number;
	height?: number;
	mime?: string;
	thumburl?: string;
	thumbwidth?: number;
	thumbheight?: number;
	extmetadata?: Metadata;
};
type Page = { title?: string; index?: number; missing?: boolean; invalid?: boolean; imageinfo?: ImageInfo[] };
type Answer = { query?: { pages?: Page[] }; error?: { info?: string } };

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/**
 * A metadata value as text, on one line and cut to `max` characters: Commons gives HTML, whose tags go and whose
 * entities are decoded, and what a reader cannot see goes too, as from a note. The result is only ever shown as text.
 */
function metadataText(value: unknown, max: number): string | undefined {
	if (typeof value !== "string") {
		return undefined;
	}
	const text = value
		.replace(/<br\s*\/?>|<\/(?:p|div|li|tr|td|th|dd|dt)>/gi, " ")
		.replace(/<[^>]*>/g, "")
		.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (entity, name: string) => {
			if (name.startsWith("#")) {
				const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
				return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
			}
			return ENTITIES[name.toLowerCase()] ?? entity;
		});
	const line = cut(visibleLine(text), max);
	return line === "" ? undefined : line;
}

/**
 * The caption the assistant gave a picture, as it is kept: one line, without what could hide text from the reader
 * (`visibleLine`), at most CAPTION_MAX characters; `undefined` when nothing is left.
 */
export function cleanCaption(value: string): string | undefined {
	const line = cut(visibleLine(value), CAPTION_MAX);
	return line === "" ? undefined : line;
}

/**
 * A file's author, which a credit names: Commons sometimes points to the file's history instead, which names no one.
 */
function authorOf(meta: Metadata | undefined, max: number): string | undefined {
	const author = metadataText(meta?.Artist?.value, max);
	return author === undefined || /^see (?:the )?file history\b/i.test(author) ? undefined : author;
}

/** Longest file title Commons takes, `File:` included. */
const TITLE_MAX = 255;

/** A file's title as the API takes it, `File:Name.jpg`, from that title, the bare name, or the file's page. */
export function fileTitle(value: string): string {
	let text = value.trim();
	const page = /^https?:\/\/commons\.(?:m\.)?wikimedia\.org\/wiki\/([^?#]+)/i.exec(text)?.[1];
	if (page !== undefined) {
		try {
			text = decodeURIComponent(page);
		} catch {
			throw new Error(`Not a Commons file: ${value}`);
		}
	}
	const name = text
		.replace(/_/g, " ")
		.replace(/^(?:File|Image)\s*:\s*/i, "")
		.trim();
	if (name === "" || name.length > TITLE_MAX - 5 || /[#<>[\]{}|\p{Cc}]/u.test(name)) {
		throw new Error(`Not a Commons file: ${value}`);
	}
	return `File:${name}`;
}

const EXTENSIONS: Readonly<Record<string, string>> = {
	"image/png": ".png",
	"image/jpeg": ".jpg",
	"image/gif": ".gif",
	"image/webp": ".webp",
};

/** The file's name without `File:` and its extension. */
function baseName(title: string): string {
	return title.replace(/^File:/, "").replace(/\.[a-z0-9]+$/i, "");
}

/** The asset's name: the file's, with the extension of what came, which for a drawing is a PNG. */
function assetName(title: string, type: string): string {
	const name = title.replace(/^File:/, "");
	const own = name.slice(baseName(title).length).toLowerCase();
	const wanted = EXTENSIONS[type] ?? "";
	return own === wanted || (wanted === ".jpg" && own === ".jpeg") ? name : `${baseName(title)}${wanted}`;
}

/** The credit a picture is used with, as the model reads it: title, author, license and source. */
function creditLine(source: PictureSource): string {
	const by = source.author === undefined ? "" : ` by ${source.author}`;
	return `"${source.title}"${by}, ${source.license ?? "license not stated"}, via ${source.site} (${source.url})`;
}

/** One search result as the model reads it: the file, its size and kind, its credit and its description. */
function describe(page: Page & { title: string }, info: ImageInfo): string {
	const kind = info.mime === "image/svg+xml" ? "SVG drawing" : (info.mime?.replace(/^image\//, "").toUpperCase() ?? "");
	const meta = info.extmetadata;
	const author = authorOf(meta, 120);
	const license = metadataText(meta?.LicenseShortName?.value, 60) ?? "license not stated";
	const description = metadataText(meta?.ImageDescription?.value, DESCRIPTION_MAX);
	const facts = [
		`${info.width ?? "?"}×${info.height ?? "?"} ${kind}`,
		author === undefined ? "" : `by ${author}`,
		license,
	];
	return `- ${page.title}: ${facts.filter((fact) => fact !== "").join(", ")}.${description === undefined ? "" : ` ${description}`}`;
}

/** Reads a response's body, refusing one past `max` bytes. */
async function readAtMost(response: Response, max: number): Promise<Uint8Array> {
	if (Number(response.headers.get("content-length") ?? 0) > max) {
		throw new Error(`The picture is larger than ${formatSize(max)}.`);
	}
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of response.body ?? []) {
		size += chunk.byteLength;
		if (size > max) {
			throw new Error(`The picture is larger than ${formatSize(max)}.`);
		}
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

/** A failed answer from Wikimedia as the model reads it. */
function refusal(status: number): Error {
	return new Error(
		status === 429
			? "Wikimedia Commons is limiting requests: try again in a minute."
			: `Wikimedia Commons answered with HTTP ${status}.`,
	);
}

/** When pictures help, and what Commons has. */
const SHOW_GUIDE = `${FIND_IMAGES_TOOL} searches Wikimedia Commons, the free media library behind Wikipedia, and ${SHOW_IMAGES_TOOL} shows its pictures in your answer where you call it, each with the caption you give it and credited to its author: write what introduces them, call ${SHOW_IMAGES_TOOL}, then go on with what follows. Pictures shown in one call are drawn together, as a gallery the reader browses, so show the pictures of one thing in one call rather than one call each. Show pictures when seeing something helps: what a place, an animal, a plant, a dish, an artwork or an object looks like, or a flag or a map. Commons has pictures of things with a name, rarely of a mood or an idea. Choose from the results by their description, and show only the pictures that answer the question.`;

/** With a workspace: a picture for a document rather than for the answer. */
const saveGuide = (folder: string) =>
	`To use a picture in a document or slides you make rather than to answer with it, save it with ${SAVE_IMAGE_TOOL}: it goes in ${folder}/, and the person sees it only as a small card with its credit. A picture you show is in ${folder}/ too.`;

/** A kept picture's size, as the model reads it. */
function sizeOf(kept: Omit<PictureDetails, "shown">): string {
	return `${kept.width ?? "?"}×${kept.height ?? "?"} pixels, ${formatSize(kept.asset.size)}`;
}

/**
 * The User-Agent Wikimedia asks every client for: the app's name and how to reach whoever runs it. Without a contact
 * it counts the app as unidentified, at 10 requests a minute instead of 200.
 */
function userAgent(contact: string | undefined): string {
	return `Mamilou/1.0 (self-hosted family assistant${contact === undefined ? "" : `; ${contact}`}) bot`;
}

/**
 * The Commons tools and their guidance; `save_image` only with a `folder` to use the picture from. Requests go one at a
 * time, as Wikimedia asks of a client without an account.
 */
export function commonsExtension({ folder, contact, fetch, keep }: ImagesNeeds): Extension {
	const agent = userAgent(contact);
	let last: Promise<unknown> = Promise.resolve();

	function inTurn<T>(task: () => Promise<T>): Promise<T> {
		const next = last.catch(() => undefined).then(task);
		last = next;
		return next;
	}

	/**
	 * What `read` makes of the answer to one request, in its turn, which its time limit or a Stop ends. Redirects are
	 * refused, so nothing but `url` is reached.
	 */
	function get<T>(url: URL, context: Context, read: (response: Response) => Promise<T>): Promise<T> {
		const stopped = context.abortSignal;
		return inTurn(async () => {
			stopped?.throwIfAborted();
			const late = AbortSignal.timeout(TIMEOUT_MS);
			const response = await fetch(url, {
				headers: { "User-Agent": agent },
				redirect: "error",
				signal: stopped === undefined ? late : AbortSignal.any([late, stopped]),
			});
			if (!response.ok) {
				throw refusal(response.status);
			}
			return read(response);
		});
	}

	/** The pages the API answers a query with. */
	async function query(params: Record<string, string>, context: Context): Promise<Page[]> {
		const url = new URL(API_URL);
		url.search = new URLSearchParams({ action: "query", format: "json", formatversion: "2", ...params }).toString();
		const answer = await get(url, context, (response) => response.json() as Promise<Answer>);
		if (answer.error !== undefined) {
			throw new Error(`Wikimedia Commons: ${answer.error.info ?? "error"}`);
		}
		return answer.query?.pages ?? [];
	}

	/** A picture's bytes, from Wikimedia's picture hosts only. */
	async function picture(address: string, context: Context): Promise<Uint8Array> {
		const url = URL.canParse(address) ? new URL(address) : undefined;
		if (url?.protocol !== "https:" || !IMAGE_HOSTS.has(url.hostname)) {
			throw new Error(`Wikimedia Commons gave a picture address off its own hosts: ${address}`);
		}
		return get(url, context, (response) => readAtMost(response, IMAGE_MAX));
	}

	const findImages = defineTool({
		name: FIND_IMAGES_TOOL,
		description: `Searches Wikimedia Commons for pictures: photos, drawings, maps and flags. Lists each file with its size, author, license and description, best match first; show them with ${SHOW_IMAGES_TOOL}${folder === undefined ? "" : `, or save one for a document with ${SAVE_IMAGE_TOOL}`}.`,
		parameters: obj(
			{
				query: str({
					description:
						"What the picture shows, in a few words, such as Pont du Gard or Kerry Blue Terrier. English finds the most.",
				}),
				limit: opt(
					int({
						minimum: 1,
						maximum: RESULTS_MAX,
						description: `How many files to list, ${RESULTS_DEFAULT} by default.`,
					}),
				),
			},
			{ open: true },
		),
		// A search changes nothing, so a crashed call can run again.
		replay: "safe",
		execute: async (args, _api, context) => {
			const words = oneLine(args.query, 200);
			if (words === "") {
				throw new Error("Say what the picture shows.");
			}
			const search = {
				generator: "search",
				gsrnamespace: "6",
				gsrsearch: `${words} ${PICTURES}`,
				gsrlimit: String(args.limit ?? RESULTS_DEFAULT),
				prop: "imageinfo",
				iiprop: "size|mime|extmetadata",
				iiextmetadatafilter: "ImageDescription|Artist|LicenseShortName",
			};
			const pages = await query(search, context);
			// The pages come in no particular order; `index` is their rank in the search.
			const found = pages
				.toSorted((a, b) => (a.index ?? 0) - (b.index ?? 0))
				.flatMap((page) => {
					const info = page.imageinfo?.[0];
					return page.title === undefined || info === undefined ? [] : [describe({ ...page, title: page.title }, info)];
				});
			const text = found.length === 0 ? `Wikimedia Commons has no picture for ${words}.` : found.join("\n");
			return { output: [{ type: "text", text }] };
		},
	});

	/** The picture a file names, fetched, checked and kept among the conversation's files, with its credit and size. */
	async function keepPicture(
		file: string,
		api: ToolExecutionApi,
		context: Context,
	): Promise<Omit<PictureDetails, "shown">> {
		const title = fileTitle(file);
		const named = {
			titles: title,
			prop: "imageinfo",
			iiprop: "url|size|mime|extmetadata",
			iiurlwidth: String(WIDTH),
			iiextmetadatafilter: "ObjectName|Artist|LicenseShortName",
		};
		const [page] = await query(named, context);
		const info = page?.imageinfo?.[0];
		if (page?.title === undefined || page.missing === true || page.invalid === true || info === undefined) {
			throw new Error(`Wikimedia Commons has no file named ${title}: find one with ${FIND_IMAGES_TOOL}.`);
		}
		if (info.mime?.startsWith("image/") !== true || info.thumburl === undefined) {
			throw new Error(`${page.title} is not a picture.`);
		}
		const bytes = await picture(info.thumburl, context);
		const type = fileType(bytes, "");
		if (!isInlineImage(type)) {
			throw new Error(`${page.title} did not come as a picture the conversation can show.`);
		}
		const asset = await keep(api, bytes, assetName(page.title, type), context);
		// A thumbnail has the width asked for; an original narrower than that comes as it is.
		const scaled = info.thumburl.includes("/thumb/");
		const width = scaled ? info.thumbwidth : info.width;
		const height = scaled ? info.thumbheight : info.height;
		const size = width === undefined || height === undefined ? {} : { width, height };
		const author = authorOf(info.extmetadata, 200);
		const license = metadataText(info.extmetadata?.LicenseShortName?.value, 80);
		// Details are stored as JSON: a field with no value is left out rather than set to `undefined`.
		const source: PictureSource = {
			site: "Wikimedia Commons",
			url: `${FILE_PAGE}${encodeURIComponent(page.title.replaceAll(" ", "_")).replace(/%3A/gi, ":")}`,
			title: metadataText(info.extmetadata?.ObjectName?.value, 200) ?? baseName(page.title),
			...(author === undefined ? {} : { author }),
			...(license === undefined ? {} : { license }),
		};
		return { asset, source, ...size };
	}

	const FILE_NAME = str({
		description: `The file as ${FIND_IMAGES_TOOL} lists it, such as File:Pont du Gard BLS.jpg, or its page on commons.wikimedia.org.`,
	});
	const FILE = obj({ file: FILE_NAME }, { open: true });

	const showImages = defineTool({
		name: SHOW_IMAGES_TOOL,
		description: `Shows pictures from Wikimedia Commons in the conversation where you call it, under what you wrote before the call, together as a gallery, each with your caption, its author and its license. Up to ${SHOWN_MAX} in one call.`,
		parameters: obj(
			{
				images: arr(
					obj(
						{
							file: FILE_NAME,
							caption: str({
								description: `What the picture shows, in a few words and in the conversation's language, such as "The Alhambra from the Mirador de San Nicolás". At most ${CAPTION_MAX} characters, with no Markdown.`,
							}),
						},
						{ open: true },
					),
					{ minItems: 1, maxItems: SHOWN_MAX, description: "The pictures, in the order to show them." },
				),
			},
			{ open: true },
		),
		// The pictures are stored by their content and listed once: running again after a crash changes nothing.
		replay: "safe",
		execute: async (args, api, context) => {
			const pictures: PictureDetails[] = [];
			const lines: string[] = [];
			const failed: string[] = [];
			for (const [index, image] of args.images.entries()) {
				try {
					const kept = await keepPicture(image.file, api, context);
					const caption = cleanCaption(image.caption);
					pictures.push({ ...kept, shown: true, ...(caption === undefined ? {} : { caption }) });
					// The workspace gets it before the next coding tool runs.
					const where =
						api.env === undefined || folder === undefined
							? ""
							: `, in your workspace as ${folder}/${kept.asset.name} (${sizeOf(kept)})`;
					lines.push(`${index + 1}. Shown${where}, credited ${creditLine(kept.source)}.`);
				} catch (error) {
					// A Stop ends them all.
					context.abortSignal?.throwIfAborted();
					failed.push(`${index + 1}. ${image.file}: ${error instanceof Error ? error.message : String(error)}`);
				}
			}
			if (pictures.length === 0) {
				throw new Error(`No picture could be shown:\n${failed.join("\n")}`);
			}
			const intro = `${pictures.length === 1 ? "The picture is" : `The ${pictures.length} pictures are`} in the conversation, under what you wrote before this call${api.env === undefined ? "" : "; wherever you use one, credit it the same way"}.`;
			const missing =
				failed.length === 0 ? [] : ["These could not be shown, and the others are shown without them:", ...failed];
			const details: { pictures: PictureDetails[] } = { pictures };
			return { output: [{ type: "text", text: [intro, ...lines, ...missing].join("\n") }], details };
		},
	});

	const saveImage = (into: string) =>
		defineTool({
			name: SAVE_IMAGE_TOOL,
			description: `Saves a picture from Wikimedia Commons in your workspace, in ${into}/, to use in a document or slides you make. The person sees it only as a small card with its author and license, not under your answer.`,
			parameters: FILE,
			// As show_images: running again after a crash changes nothing.
			replay: "safe",
			execute: async (args, api, context) => {
				const kept = await keepPicture(args.file, api, context);
				const text = `Saved as ${into}/${kept.asset.name} in your workspace (${sizeOf(kept)}); the workspace gets it before your next command. Wherever you use it, credit it ${creditLine(kept.source)}.`;
				const details: PictureDetails = { ...kept, shown: false };
				return { output: [{ type: "text", text }], details };
			},
		});

	return defineExtension({
		name: "images",
		sections: [section("commons", () => (folder === undefined ? SHOW_GUIDE : `${SHOW_GUIDE}\n\n${saveGuide(folder)}`))],
		tools: folder === undefined ? [findImages, showImages] : [findImages, showImages, saveImage(folder)],
	});
}
