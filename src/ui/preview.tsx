// What the viewer shows of a file: Markdown, a table, JSON or plain text.

import type { ConversationId } from "@earendil-works/pi-durable";
import type { StoredFile } from "../extensions/conversations/files.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { markdown } from "./markdown.ts";

/** How much of a file a preview reads: about a hundred pages of text, so a phone never chokes on a huge one. */
export const PREVIEW_BYTES = 200_000;
/** How many rows of a table a preview shows, past its header. */
export const PREVIEW_ROWS = 1000;

const MARKDOWN = "text/markdown";
const DELIMITED = new Set(["text/csv", "text/tab-separated-values"]);
const JSON_TYPE = "application/json";
const PLAIN = "text/plain";

/** Whether the viewer shows a file's contents: Markdown, a table, JSON or plain text. */
export function isPreviewable(type: string): boolean {
	return type === MARKDOWN || type === JSON_TYPE || type === PLAIN || DELIMITED.has(type);
}

/** Whether the viewer draws a file's pages: a PDF, which app/pdf.js renders with PDF.js from the file itself. */
export function isPdf(type: string): boolean {
	return type === "application/pdf";
}

/** Where a conversation's file is rendered for the viewer, as the name it is listed with says. */
export function previewUrl(conversation: ConversationId, file: Pick<StoredFile, "sha" | "name">): string {
	return `/c/${conversation}/previews/${file.sha}/${encodeURIComponent(file.name)}`;
}

/**
 * The fields of a delimited file (CSV, TSV), quotes understood: a field in double quotes may hold the delimiter, line
 * breaks, and doubled quotes for one. The delimiter is a tab for TSV; for CSV, whichever of comma, semicolon and tab
 * comes most often in the first line, outside quotes, since a French spreadsheet writes semicolons.
 */
export function parseDelimited(text: string, tsv = false): string[][] {
	const source = text.startsWith("﻿") ? text.slice(1) : text;
	const delimiter = tsv ? "\t" : detectDelimiter(source);
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let quoted = false;
	for (let i = 0; i < source.length; i++) {
		const char = source[i];
		if (quoted) {
			if (char === '"' && source[i + 1] === '"') {
				field += '"';
				i++;
			} else if (char === '"') {
				quoted = false;
			} else {
				field += char;
			}
		} else if (char === '"' && field === "") {
			quoted = true;
		} else if (char === delimiter) {
			row.push(field);
			field = "";
		} else if (char === "\n" || char === "\r") {
			if (char === "\r" && source[i + 1] === "\n") {
				i++;
			}
			row.push(field);
			rows.push(row);
			row = [];
			field = "";
		} else {
			field += char;
		}
	}
	if (field !== "" || row.length > 0) {
		row.push(field);
		rows.push(row);
	}
	return rows;
}

function detectDelimiter(text: string): string {
	const counts = new Map([
		[",", 0],
		[";", 0],
		["\t", 0],
	]);
	let quoted = false;
	for (const char of text) {
		if (char === '"') {
			quoted = !quoted;
		} else if (!quoted && (char === "\n" || char === "\r")) {
			break;
		} else if (!quoted && counts.has(char)) {
			counts.set(char, (counts.get(char) ?? 0) + 1);
		}
	}
	let best = ",";
	for (const [char, count] of counts) {
		if (count > (counts.get(best) ?? 0)) {
			best = char;
		}
	}
	return best;
}

/** Rows that read as a table: a header of two columns or more, and most rows as wide as it. */
function asTable(rows: string[][]): boolean {
	const [header] = rows;
	if (header === undefined || header.length < 2 || rows.length < 2) {
		return false;
	}
	const even = rows.filter((row) => row.length === header.length).length;
	return even / rows.length >= 0.8;
}

function Table({ rows }: { rows: string[][] }) {
	const [header = [], ...body] = rows;
	return (
		<div class="file-preview-table">
			<table class="table">
				<thead>
					<tr>
						{header.map((cell) => (
							<th>{cell}</th>
						))}
					</tr>
				</thead>
				<tbody>
					{body.map((row) => (
						<tr>
							{row.map((cell) => (
								<td>{cell}</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

/** What the engine's JSON offers that TypeScript does not know yet: a number's own text, read and written. */
const json = JSON as unknown as {
	parse(text: string, reviver: (key: string, value: unknown, context: { source: string }) => unknown): unknown;
	rawJSON(text: string): unknown;
};

/** JSON indented, each number as the file writes it: read as a number, a long one would lose its last digits. */
function indented(text: string): string {
	const asWritten = (_key: string, value: unknown, { source }: { source: string }) =>
		typeof value === "number" ? json.rawJSON(source) : value;
	return JSON.stringify(json.parse(text, asWritten), null, 2);
}

/**
 * A file's contents in the viewer: Markdown rendered as the answers are (no raw HTML, links in a new tab), a CSV or
 * TSV as a table when it reads as one, JSON indented, anything else as plain text with its line breaks. `text` is at
 * most PREVIEW_BYTES of the file, `cut` when there was more; a table also stops at PREVIEW_ROWS. Either way a line
 * at the end says only the start is shown, and the viewer's button still gives the whole file.
 */
export function FilePreview({
	type,
	text,
	cut,
	language,
}: {
	type: string;
	text: string;
	cut: boolean;
	language: Language;
}) {
	let body: ReturnType<typeof Table> | null = null;
	let shortened = cut;
	if (type === MARKDOWN) {
		body = <div class="md" dangerouslySetInnerHTML={{ __html: markdown(text, language) }} />;
	} else if (DELIMITED.has(type)) {
		let rows = parseDelimited(text, type === "text/tab-separated-values");
		// The last line of a cut file may stop mid-row.
		if (cut && rows.length > 1) {
			rows = rows.slice(0, -1);
		}
		if (rows.length > PREVIEW_ROWS + 1) {
			rows = rows.slice(0, PREVIEW_ROWS + 1);
			shortened = true;
		}
		if (asTable(rows)) {
			body = <Table rows={rows} />;
		}
	} else if (type === JSON_TYPE && !cut) {
		try {
			body = <pre class="file-preview-text">{indented(text)}</pre>;
		} catch {
			// Not valid JSON after all: shown as it is, below.
		}
	}
	return (
		<div class="file-preview">
			{body ?? <pre class="file-preview-text">{text}</pre>}
			{shortened && <p class="file-preview-cut">{t(language, "previewCut")}</p>}
		</div>
	);
}
