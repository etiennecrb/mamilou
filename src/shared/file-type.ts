// What a file is, from its own bytes, and what its type allows.

/** How much of a file `fileType()` reads. */
export const HEAD_BYTES = 4096;

/** The images every model provider takes inline, and the only files a download shows in the page. */
const INLINE_IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export function isInlineImage(type: string): boolean {
	return INLINE_IMAGES.has(type);
}

/** Whether a type is text a model can read as it is. */
export function isText(type: string): boolean {
	return type.startsWith("text/") || ["application/json", "application/xml", "image/svg+xml"].includes(type);
}

/** Types told by the name, once the bytes say a ZIP, an old Office file or text. */
const BY_EXTENSION: Readonly<Record<string, string>> = {
	docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	odt: "application/vnd.oasis.opendocument.text",
	ods: "application/vnd.oasis.opendocument.spreadsheet",
	odp: "application/vnd.oasis.opendocument.presentation",
	epub: "application/epub+zip",
	zip: "application/zip",
	doc: "application/msword",
	xls: "application/vnd.ms-excel",
	ppt: "application/vnd.ms-powerpoint",
	csv: "text/csv",
	tsv: "text/tab-separated-values",
	md: "text/markdown",
	html: "text/html",
	htm: "text/html",
	css: "text/css",
	ics: "text/calendar",
	vcf: "text/vcard",
	json: "application/json",
	xml: "application/xml",
	svg: "image/svg+xml",
};

const ZIP_TYPES = new Set(["docx", "xlsx", "pptx", "odt", "ods", "odp", "epub", "zip"]);
const OLE_TYPES = new Set(["doc", "xls", "ppt"]);
const TEXT_TYPES = new Set(["csv", "tsv", "md", "html", "htm", "css", "ics", "vcf", "json", "xml", "svg"]);

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
	return signature.every((byte, index) => bytes[offset + index] === byte);
}

const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

/** Whether the bytes read as UTF-8 text: no NUL, and nothing invalid but an unfinished character at the end. */
function looksLikeText(head: Uint8Array): boolean {
	if (head.includes(0)) {
		return false;
	}
	try {
		new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
		return true;
	} catch {
		return false;
	}
}

/**
 * A file's type from its first bytes, and from its name only among the formats those bytes allow: a ZIP may
 * be a Word document, but a file named `.png` whose bytes are HTML is `text/plain`, never a picture or a page. What
 * nothing recognizes is `application/octet-stream`.
 */
export function fileType(bytes: Uint8Array, name: string): string {
	const head = bytes.subarray(0, HEAD_BYTES);
	if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
		return "image/png";
	}
	if (startsWith(head, [0xff, 0xd8, 0xff])) {
		return "image/jpeg";
	}
	if (startsWith(head, ascii("GIF87a")) || startsWith(head, ascii("GIF89a"))) {
		return "image/gif";
	}
	if (startsWith(head, ascii("RIFF")) && startsWith(head, ascii("WEBP"), 8)) {
		return "image/webp";
	}
	if (startsWith(head, ascii("%PDF-"))) {
		return "application/pdf";
	}
	if (startsWith(head, ascii("ftyp"), 4)) {
		const brand = String.fromCharCode(...head.subarray(8, 12));
		if (["heic", "heix", "heim", "heis", "mif1", "msf1"].includes(brand)) {
			return "image/heic";
		}
	}
	const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
	const named = BY_EXTENSION[extension];
	if (startsWith(head, [0x50, 0x4b, 0x03, 0x04])) {
		return ZIP_TYPES.has(extension) && named !== undefined ? named : "application/zip";
	}
	if (startsWith(head, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
		return OLE_TYPES.has(extension) && named !== undefined ? named : "application/octet-stream";
	}
	if (looksLikeText(head)) {
		return TEXT_TYPES.has(extension) && named !== undefined ? named : "text/plain";
	}
	return "application/octet-stream";
}
