// The links a note's text has to conversations' pages: which conversations they reach, and the text without them once
// one is deleted.

/**
 * Where a link reaches a conversation's page: `/c/12`, written plain or in angle brackets, as `../c/12` from a note's
 * page, with a query or a fragment after it, and a title after that.
 */
const CONVERSATION_TARGET =
	/\s*<?(?:\/|(?:\.\.\/)+)c\/(\d{1,15})(?:[?#][^\s>)]*)?>?(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*/.source;

/** The end of an inline Markdown link to a conversation's page, `](/c/12)`: the path the app opens in place. */
const CONVERSATION_LINK_END = new RegExp(`\\]\\(${CONVERSATION_TARGET}\\)`, "g");

/** A link reference's definition, `[name]: /c/12`, which every `[label][name]` in the text opens. */
const CONVERSATION_REFERENCE = new RegExp(`^ {0,3}\\[[^\\]\\n]+\\]:${CONVERSATION_TARGET}$`, "gm");

/** An inline link to a conversation's page: from `start` up to `end`, not included, in its text. */
type ConversationLink = { start: number; end: number; label: string; conversation: number };

/** Whether the character at `at` stands for itself, after a `\` that does not. */
function isEscaped(text: string, at: number): boolean {
	let backslashes = 0;
	while (text[at - 1 - backslashes] === "\\") {
		backslashes += 1;
	}
	return backslashes % 2 === 1;
}

/**
 * Where the label of a link starts, whose `]` is at `close`: at the `[` it pairs with, in the same paragraph and from
 * `after` on. A label may hold pairs of brackets, brackets written as such (`\]`) and a line break.
 */
function labelStart(text: string, close: number, after: number): number | undefined {
	const first = Math.max(after, text.lastIndexOf("\n\n", close) + 1);
	let inner = 0;
	for (let at = close - 1; at >= first; at -= 1) {
		const char = text[at];
		if ((char !== "[" && char !== "]") || isEscaped(text, at)) {
			continue;
		}
		if (char === "]") {
			inner += 1;
		} else if (inner > 0) {
			inner -= 1;
		} else {
			return at;
		}
	}
	return undefined;
}

/** The inline links of `text` to conversations' pages, in order. None holds another: Markdown has no link in a link. */
function conversationLinks(text: string): ConversationLink[] {
	const links: ConversationLink[] = [];
	for (const match of text.matchAll(CONVERSATION_LINK_END)) {
		const start = isEscaped(text, match.index) ? undefined : labelStart(text, match.index, links.at(-1)?.end ?? 0);
		if (start !== undefined) {
			const label = text.slice(start + 1, match.index);
			links.push({ start, end: match.index + match[0].length, label, conversation: Number(match[1]) });
		}
	}
	return links;
}

/** The conversations `text` links to. */
export function linkedConversations(text: string): Set<number> {
	return new Set([
		...conversationLinks(text).map((link) => link.conversation),
		...[...text.matchAll(CONVERSATION_REFERENCE)].map((match) => Number(match[1])),
	]);
}

/**
 * `text` with its links to conversations `ids` turned into their plain label, and the definitions of references to
 * them dropped, which leaves the links that used them as their plain text.
 */
export function unlinked(text: string, ids: ReadonlySet<number>): string {
	const next = (kept: string) => conversationLinks(kept).find((link) => ids.has(link.conversation));
	let kept = text;
	// One at a time: brackets around a link are a link's in turn once it is gone.
	for (let link = next(kept); link !== undefined; link = next(kept)) {
		kept = kept.slice(0, link.start) + link.label + kept.slice(link.end);
	}
	return kept.replace(CONVERSATION_REFERENCE, (definition, id: string) => (ids.has(Number(id)) ? "" : definition));
}
