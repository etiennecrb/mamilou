// Markdown as the app shows it, an answer's with the pages it cites, a note's with its boxes; and the web addresses in
// what a person writes.

import MarkdownIt, { type Token } from "markdown-it";
import { isChecklistLine } from "../extensions/notes/note-model.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { addressKey } from "../shared/web.ts";
import { CheckIcon, CopyIcon } from "./icons.tsx";

// Model output is untrusted: `html: false` escapes any raw HTML the model writes, and markdown-it's
// default link validation refuses javascript:, vbscript: and data: (except images) URLs.
const md = new MarkdownIt({ html: false, linkify: true, breaks: true, typographer: false });
// linkify-it 6 finds only addresses with their scheme unless asked: `www.example.com` and `example.com` stay links, as
// before markdown-it 15.
md.linkify.set({ fuzzyLink: true });

/**
 * A page of the app itself, such as a note the assistant links after saving it: it opens in place, which in the app
 * installed on a phone keeps it inside the app, and the language switch returns to it. Only these exact paths, every
 * page the sidebar and Settings open: a conversation, the notes and a note, the documents, the scheduled tasks, the
 * projects, a project and a new chat in it, the apps and an app, by its owner's login and its name as Cliquet writes
 * them, the usage page and a month of it, the connectors and a review of one. Any other link opens in a new tab.
 */
export const APP_PAGE =
	/^\/(?:c\/\d{1,15}|notes(?:\/\d{1,15})?|library|scheduled|projects(?:\/\d{1,15}(?:\/new)?)?|apps(?:\/[a-z0-9][a-z0-9-]{0,38}\/[a-z][a-z0-9_-]{0,63})?|usage(?:\/\d{4}-\d{2})?|connectors(?:\/reviews\/[\da-f-]{36})?)$/;

const defaultLinkOpen =
	md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
	const token = tokens[idx];
	const link = linkAt(tokens, idx);
	if (token !== undefined && !APP_PAGE.test(link.href)) {
		token.attrSet("target", "_blank");
		token.attrSet("rel", "noopener noreferrer");
		markSource(token, link, env as Env);
	}
	return defaultLinkOpen(tokens, idx, options, env, self);
};

/** A link of a text: its address, and the token of its text when that is all a number, as a mark's is (`tools.ts`). */
type Link = { href: string; number?: Token };

/** The link that opens at `tokens[idx]`. */
function linkAt(tokens: readonly Token[], idx: number): Link {
	const [open, text, close] = [tokens[idx], tokens[idx + 1], tokens[idx + 2]];
	const href = String(open?.attrGet("href") ?? "");
	const alone = text?.type === "text" && close?.type === "link_close";
	return alone && /^\s*\d{1,3}\s*$/.test(text.content) ? { href, number: text } : { href };
}

/**
 * A web page's address, to tell whether a link opens it: written as markdown-it writes a link's, but for parentheses,
 * which a model escapes or not in a link's address.
 */
export function pageKey(address: string): string {
	return (addressKey(md.normalizeLink(address)) ?? "").replaceAll("%28", "(").replaceAll("%29", ")");
}

/** The links `text` is drawn with, in order, bare addresses among them. */
export function linksOf(text: string): Link[] {
	return md.parse(text, {}).flatMap(({ children }) => {
		const tokens = children ?? [];
		return tokens.flatMap((token, idx) => (token.type === "link_open" ? [linkAt(tokens, idx)] : []));
	});
}

/**
 * A link that marks a page the turn's web tools returned (`sources.tsx`): its text, a number, becomes the app's number
 * for that page, drawn as a small mark that names its site in its tooltip and to a screen reader. Any other link, a
 * number to a page they did not return among them, stays as it is.
 */
function markSource(open: Token, { href, number: text }: Link, env: Env) {
	const number = text === undefined ? undefined : env.marks?.get(pageKey(href));
	if (text === undefined || number === undefined) {
		return;
	}
	const site = new URL(href).hostname.replace(/^www\./, "");
	text.content = String(number);
	open.attrSet("class", "source-mark");
	open.attrSet("aria-label", t(env.language, "sourceMark", { number, site }));
	open.attrSet("data-tooltip", site);
	open.attrSet("data-side", "top");
	open.attrSet("data-align", "center");
}

/**
 * Where a checklist's boxes can be ticked: in note `note`, whose text the Markdown is, or a part of it that starts at
 * its line `offset` (an excerpt the assistant showed). Without it, the boxes look the same and cannot be ticked: in an
 * answer, a preview, a note in the trash.
 */
type Checklist = { note: number; offset?: number };

/** The numbers of the pages an answer's turn returned and its marks cite, by `pageKey` (`sources.tsx`). */
export type Marks = ReadonlyMap<string, number>;

type Env = { language: Language; checklist?: Checklist; marks?: Marks };

/**
 * A checklist line's box, the app's own markup around markdown-it's escaped text: a real checkbox in a label with the
 * line's text, so the whole line ticks it and a screen reader says what it is. One that can be ticked posts the line it
 * was drawn from, its number and its text, which the server finds again even when lines moved (`notes.ts`).
 */
function checkbox(done: boolean, checklist: Checklist | undefined, line: number | undefined, text: string): string {
	const checked = done ? " checked" : "";
	if (checklist === undefined || line === undefined) {
		return `<label><input class="input" type="checkbox"${checked} disabled><span>`;
	}
	const values = md.utils.escapeHtml(JSON.stringify({ op: "check", line: (checklist.offset ?? 0) + line, text }));
	return (
		`<label><input class="input" type="checkbox"${checked} name="done" value="true" ` +
		`hx-post="/notes/${checklist.note}/lines" hx-trigger="change" hx-swap="none" hx-vals="${values}"><span>`
	);
}

/**
 * A checklist line, `- [ ] Dune` or `- [x] Dune`, as the notes keep what is to do: a box in place of the bullet, which
 * a note's view ticks (`Checklist`), and the line struck through once ticked (app.css). The list that holds one is
 * marked too.
 */
md.core.ruler.after("inline", "checklist", (state) => {
	const tokens = state.tokens;
	const env = state.env as Env;
	const source = state.src.split("\n");
	/** The lists the line is in, each at its level. */
	const lists: Token[] = [];
	for (let index = 2; index < tokens.length; index += 1) {
		const item = tokens[index - 2];
		if (item?.type === "bullet_list_open") {
			lists[item.level] = item;
		}
		const inline = tokens[index];
		const first = inline?.children?.[0];
		if (item?.type !== "list_item_open" || tokens[index - 1]?.type !== "paragraph_open" || !inline || !first) {
			continue;
		}
		const box = /^\[([ xX])\](?: |$)/.exec(first.content);
		if (first.type !== "text" || box === null) {
			continue;
		}
		first.content = first.content.slice(box[0].length);
		item.attrJoin("class", "task");
		lists[item.level - 1]?.attrSet("class", "tasks");
		const line = item.map?.[0];
		const text = line === undefined ? "" : (source[line] ?? "");
		// A box in a quote or after another list's marker is drawn, but only the lines the server ticks take a tick.
		const checklist = isChecklistLine(text) ? env.checklist : undefined;
		const open = new state.Token("html_inline", "", 0);
		open.content = checkbox(box[1] !== " ", checklist, line, text);
		const close = new state.Token("html_inline", "", 0);
		close.content = "</span></label>";
		inline.children = [open, ...(inline.children ?? []), close];
	}
});

/** A fenced code block's button, which app/messages.js has copy its code: the app's own markup around markdown-it's. */
function copyCodeButton(language: Language): string {
	const label = md.utils.escapeHtml(t(language, "copyCode"));
	const copied = md.utils.escapeHtml(t(language, "copied"));
	return (
		`<button class="btn copy-button" data-variant="ghost" data-size="icon-sm" type="button" data-copy-code ` +
		`aria-label="${label}" data-tooltip="${label}" data-copied-label="${copied}" data-side="left">` +
		`${CopyIcon()}${CheckIcon()}</button>`
	);
}

const defaultFence = md.renderer.rules.fence;
md.renderer.rules.fence = (tokens, idx, options, env, self) => {
	const code = defaultFence?.(tokens, idx, options, env, self) ?? self.renderToken(tokens, idx, options);
	return `<div class="code-block">${code}${copyCodeButton((env as Env).language)}</div>`;
};

/** How many characters of a line its card shows on one line, about: a longer one wraps and counts for more. */
const LINE_WIDTH = 100;

/**
 * How many lines of `text` to keep to show about `lines` of it: whole blocks, as markdown-it reads them, up to the
 * first that reaches that many; a list's own items, nested ones with them, so a long list stops after whole items, but
 * a table or a fenced block is never cut, however long. Headings that would end it go, with nothing under them. A long
 * line counts for the lines it wraps on; blank lines count for none. All of it when it is no longer.
 */
export function blockCut(text: string, lines: number): number {
	const source = text.split("\n");
	// The blocks at the top, each list by its items: a list's own are one level down.
	const blocks = md.parse(text, {}).flatMap((token) => {
		const top =
			token.type === "list_item_open"
				? token.level === 1
				: token.level === 0 && token.nesting !== -1 && !token.type.endsWith("_list_open");
		return top && token.map !== null ? [{ heading: token.type === "heading_open", map: token.map }] : [];
	});
	let shown = 0;
	for (const [index, { map }] of blocks.entries()) {
		const [start, end] = map;
		for (const line of source.slice(start, end)) {
			shown += line.trim() === "" ? 0 : Math.ceil(line.length / LINE_WIDTH);
		}
		if (shown >= lines) {
			let last = index;
			while (last > 0 && blocks[last]?.heading === true) {
				last -= 1;
			}
			return blocks[last]?.map[1] ?? end;
		}
	}
	return source.length;
}

/**
 * Markdown as the app shows it; a note's text with where its boxes are ticked (`Checklist`), an answer with the pages
 * its marks may cite (`Marks`).
 */
export function markdown(text: string, language: Language, checklist?: Checklist, marks?: Marks): string {
	return md.render(text, { language, checklist, marks } satisfies Env);
}

/** A piece of the person's own text: as they wrote it, or a web address in it with the shorter label it shows. */
type TextPart = { text: string } | { href: string; label: string };

/** Longest label a link in the person's text shows, its site and the start of its path. */
const LINK_LABEL_MAX = 40;

/**
 * A web address as the person's bubble shows it: no scheme or `www.`, no query or fragment, which are mostly tracking,
 * and at most `LINK_LABEL_MAX` characters. It ends in an ellipsis when anything was left out.
 */
export function linkLabel(address: string): string {
	const written = address
		.replace(/^https?:\/\//i, "")
		.replace(/^www\./i, "")
		.replace(/\/$/, "");
	const page = (written.split(/[?#]/, 1)[0] ?? written).replace(/\/$/, "");
	if (page.length === written.length && page.length <= LINK_LABEL_MAX) {
		return page;
	}
	// The ellipsis follows a letter or a digit, not the `.` or `/` the cut fell after.
	return `${page.slice(0, LINK_LABEL_MAX).replace(/[^\p{L}\p{N}]+$/u, "")}…`;
}

/**
 * The person's text in pieces, its web addresses apart: the ones written with `http://`, `https://` or `www.`, found
 * as markdown-it finds them in answers, so punctuation after an address stays out of it. A name that only looks like
 * a site, such as a file's `notes.md`, stays text.
 */
export function linkParts(text: string): TextPart[] {
	const parts: TextPart[] = [];
	let from = 0;
	for (const match of md.linkify.match(text) ?? []) {
		const web = match.schema === "http:" || match.schema === "https:" || /^www\./i.test(match.text);
		if (!web || !md.validateLink(match.url)) {
			continue;
		}
		if (match.index > from) {
			parts.push({ text: text.slice(from, match.index) });
		}
		parts.push({ href: match.url, label: linkLabel(match.text) });
		from = match.lastIndex;
	}
	if (from < text.length) {
		parts.push({ text: text.slice(from) });
	}
	return parts;
}
