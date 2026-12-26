// The stored files, served by their hash: a conversation's, a library's and the pictures.

import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import { isInlineImage } from "../shared/file-type.ts";
import { FilePreview, isPreviewable, PREVIEW_BYTES } from "../ui/preview.tsx";
import { type Context, languageOf } from "./http.ts";

/**
 * `Content-Disposition` for a download under `name`: `filename*` carries it whole, and `filename` an ASCII stand-in for
 * the clients that only read that one.
 */
function disposition(kind: "inline" | "attachment", stored: string): string {
	// A name stored before `cleanName` made it well formed could hold a lone surrogate, which encodeURIComponent throws
	// on.
	const name = stored.toWellFormed();
	const encoded = encodeURIComponent(name).replace(
		/['()*]/g,
		(char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
	);
	const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
	return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** A stored text file as the viewer shows it, from at most PREVIEW_BYTES of it; any other file has no preview. */
export async function previewResponse(c: Context, file: { sha: string; size: number; type: string }) {
	if (!isPreviewable(file.type)) {
		return c.notFound();
	}
	const handle = await open(c.get("agent").filePath(file.sha));
	let bytes: Buffer;
	try {
		const buffer = Buffer.alloc(Math.min(file.size, PREVIEW_BYTES));
		const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
		bytes = buffer.subarray(0, bytesRead);
	} finally {
		await handle.close();
	}
	const cut = file.size > bytes.length;
	// A cut can split the last character: it is dropped rather than shown as a replacement mark.
	const decoded = new TextDecoder("utf-8").decode(bytes);
	const text = cut ? decoded.replace(/\uFFFD$/, "") : decoded;
	return c.html(await (<FilePreview type={file.type} text={text} cut={cut} language={languageOf(c)} />).toString());
}

/**
 * A stored file's bytes, as a conversation's files and a library's are served: its type comes from its bytes, and
 * only the images every browser shows open in the page; the rest, SVG and HTML among them, downloads. A sandbox CSP
 * keeps even those images from running anything as this origin.
 */
export function fileResponse(c: Context, file: { sha: string; size: number; type: string; name: string }) {
	const inline = isInlineImage(file.type);
	const headers = {
		"Content-Type": inline ? file.type : "application/octet-stream",
		"Content-Length": String(file.size),
		"Content-Disposition": disposition(inline ? "inline" : "attachment", file.name),
		"Content-Security-Policy":
			"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox",
		// Named by its content: the bytes at this URL never change.
		"Cache-Control": "private, max-age=31536000, immutable",
	};
	// Hono answers HEAD by running the GET route and dropping its body unread, which would leave the file open.
	if (c.req.method === "HEAD") {
		return c.body(null, 200, headers);
	}
	const stream = Readable.toWeb(createReadStream(c.get("agent").filePath(file.sha))) as ReadableStream<Uint8Array>;
	return c.body(stream, 200, headers);
}
