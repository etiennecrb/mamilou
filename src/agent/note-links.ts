// The links a note's text has to conversations' pages: which conversations they reach, and the text without them once
// one is deleted.

/**
 * Where a link reaches a conversation's page: `/c/12`, written plain or in angle brackets, as `../c/12` from a note's
 * page, with a query or a fragment after it, and a title after that.
 */
const CONVERSATION_TARGET =
	/\s*<?(?:\/|(?:\.\.\/)+)c\/(\d{1,15})(?:[?#][^\s>)]*)?>?(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*/.source;

/** An inline Markdown link to a conversation's page, `[label](/c/12)`: the path the app opens in place. */
const CONVERSATION_LINK = new RegExp(`\\[([^\\]\\n]*)\\]\\(${CONVERSATION_TARGET}\\)`, "g");

/** A link reference's definition, `[name]: /c/12`, which every `[label][name]` in the text opens. */
const CONVERSATION_REFERENCE = new RegExp(`^ {0,3}\\[[^\\]\\n]+\\]:${CONVERSATION_TARGET}$`, "gm");

/** The conversations `text` links to. */
export function linkedConversations(text: string): Set<number> {
	return new Set([
		...[...text.matchAll(CONVERSATION_LINK)].map((match) => Number(match[2])),
		...[...text.matchAll(CONVERSATION_REFERENCE)].map((match) => Number(match[1])),
	]);
}

/**
 * `text` with its links to conversations `ids` turned into their plain label, and the definitions of references to
 * them dropped, which leaves the links that used them as their plain text.
 */
export function unlinked(text: string, ids: ReadonlySet<number>): string {
	return text
		.replace(CONVERSATION_LINK, (link, label: string, id: string) => (ids.has(Number(id)) ? label : link))
		.replace(CONVERSATION_REFERENCE, (definition, id: string) => (ids.has(Number(id)) ? "" : definition));
}
