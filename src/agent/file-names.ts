// A file's name: made fit to keep, and numbered beside others of the same name.

import { visible } from "./text.ts";

/** Longest file name kept, its extension included. */
const NAME_MAX = 120;

/** The same in bytes, which is what file systems count: 255 at most, a number after the name included (`numbered`). */
const NAME_BYTES_MAX = 240;

/**
 * A file name fit for the workspace and a download: its last path segment, without control characters, at most
 * NAME_MAX characters and NAME_BYTES_MAX bytes with its extension kept. A name with nothing left is `file`.
 */
export function cleanName(raw: string): string {
	// A lone surrogate, which a model's or a JSON string can carry, cannot be encoded for a download's header. A name
	// reaches the prompt's index and the page, so it keeps nothing a reader cannot see, such as an override that would
	// show `exe.pdf` for `fdp.exe`.
	const base = raw.toWellFormed().split(/[/\\]/).at(-1) ?? "";
	const name = visible(base)
		.replace(/\p{Cc}/gu, "")
		.replace(/\s+/g, " ")
		.trim();
	if (name === "" || name === "." || name === "..") {
		return "file";
	}
	const fits = (candidate: string) => candidate.length <= NAME_MAX && Buffer.byteLength(candidate) <= NAME_BYTES_MAX;
	if (fits(name)) {
		return name;
	}
	const dot = name.lastIndexOf(".");
	const extension = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
	// Character by character, so that one outside the BMP, such as an emoji, is never split in two.
	let kept = "";
	for (const char of name.slice(0, name.length - extension.length)) {
		if (!fits(`${kept}${char}${extension}`)) {
			break;
		}
		kept += char;
	}
	return `${kept.trimEnd()}${extension}`;
}

/** `name` numbered for its `n`th copy: `facture.pdf`, `facture (2).pdf`. */
export function numbered(name: string, n: number): string {
	if (n === 1) {
		return name;
	}
	const dot = name.lastIndexOf(".");
	return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}

/** `name`, or the first number of it, that is not taken. */
export function freeName(name: string, isTaken: (candidate: string) => boolean): string {
	let n = 1;
	while (isTaken(numbered(name, n))) {
		n += 1;
	}
	return numbered(name, n);
}

/** Whether `listed` is `name`, or a number of it. */
export function isNumberOf(listed: string, name: string): boolean {
	const n = / \((\d+)\)(?:\.[^.]*)?$/.exec(listed)?.[1];
	return listed === name || (n !== undefined && listed === numbered(name, Number(n)));
}
