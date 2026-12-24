// The parts of a page its stream keeps current (`src/server/stream.ts`, `public/app/live.js`), each with the ETag of
// what it holds: the page says which it has, and the stream sends it only what differs.

import { hash } from "node:crypto";
import { raw } from "hono/html";
import { type Child, Fragment } from "hono/jsx";

/**
 * What `html` goes by, on the page and on the server: the same content always has the same one. Eight letters are
 * plenty to tell a part from its other versions, and a transcript from its blocks.
 */
export const etagOf = (html: string): string => hash("sha256", html, "base64url").slice(0, 8);

/** What `node` draws. No component of the interface waits for anything, so it is there at once. */
export function htmlOf(node: Child): string {
	const html: unknown = Fragment({ children: node }).toString();
	if (typeof html !== "string") {
		throw new TypeError("a component of the interface is asynchronous");
	}
	return html;
}

/**
 * A part of the shell, which every page has around its view, that may change while the page stays: each page the reader
 * goes to brings `part` anew, and it takes the place of the one there is when their ETags differ (app/navigate.js).
 */
export function ShellPart({
	part,
	children,
	...attributes
}: {
	part: string;
	children?: Child;
	[attribute: string]: unknown;
}) {
	const html = htmlOf(children);
	return (
		<div {...attributes} data-shell-part={part} data-etag={etagOf(html)}>
			{raw(html)}
		</div>
	);
}

/**
 * A part of the page, which its stream draws again as `part` whenever what it holds changes. `etag` is given for one
 * the page draws otherwise than its stream does: the sidebar's list, whose open row the page marks itself.
 */
export function LivePart({
	part,
	tag = "div",
	etag,
	children,
	...attributes
}: {
	part: string;
	tag?: "div" | "span";
	etag?: string;
	children?: Child;
	[attribute: string]: unknown;
}) {
	const html = htmlOf(children);
	const Tag = tag;
	return (
		<Tag {...attributes} data-live={part} data-etag={etag ?? etagOf(html)}>
			{raw(html)}
		</Tag>
	);
}
