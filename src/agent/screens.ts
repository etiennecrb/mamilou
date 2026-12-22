// Screens, as MCP Apps draws them: a tool's result carries a screen's data, and a `ui://` page the server serves draws
// it, in a frame of the page. Here is what the app checks of such a page before serving it from its own address: that
// it loads no code from anywhere, since the frame it runs in reaches no network and the app serves it under a policy
// that lets only its inline scripts and styles run. A page that names another host's scripts would draw nothing there,
// so it is refused, and its screens become a line of text instead. Nothing here knows any one server.

/** Elements whose content is text up to their closing tag, where a `<script src=…>` is only words. */
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "xmp", "noscript", "noembed", "noframes", "iframe"]);

/** The `rel` values of a `<link>` that load code or a stylesheet. */
const LOADING_LINK = /(^|\s)(stylesheet|modulepreload|preload|prefetch|import)(\s|$)/i;

/**
 * What a browser skips whole at a `<`: a comment, which `<!-->`, `<!--->` and `--!>` end too, or a doctype and anything
 * else that is no tag, up to its `>`; each to the end of the page when nothing ends it.
 */
const SKIPPED = /<!--(?:-?>|.*?(?:--!?>|$))|<(?:[!?]|\/(?![a-z]))[^>]*(?:>|$)/isy;
/** A tag's name, after a `/` for a closing one, up to HTML's own white space, a `/` or a `>`. */
const TAG_NAME = /<(\/?)([a-z][^\t\n\f\r />]*)/iy;
/** One of its attributes: a name, then a value, which only a quote right after the `=` puts in quotes. */
const ATTRIBUTE =
	/[\t\n\f\r /]*([^\t\n\f\r />][^\t\n\f\r />=]*)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"?|'([^']*)'?|([^\t\n\f\r >]*)))?/y;
/** Its end. */
const TAG_END = /[\t\n\f\r /]*>/y;

/** A start tag: its name, and its attributes by theirs, all in lower case; an attribute without a value is "". */
type StartTag = { name: string; attributes: Map<string, string> };

/**
 * The start tags of page `html`, in order, as a browser reads them: none of those in a comment, or in the text of its
 * scripts and styles, where a bundled page keeps such tags as strings. Such a text ends at its first closing tag here,
 * though a script that holds a `<!--` then a `<script` goes on past it in a browser.
 */
function* startTags(html: string): Generator<StartTag> {
	let at = html.indexOf("<");
	/** What `pattern` matches at `at`, which moves past it. */
	const read = (pattern: RegExp): RegExpExecArray | undefined => {
		pattern.lastIndex = at;
		const match = pattern.exec(html) ?? undefined;
		at += match?.[0].length ?? 0;
		return match;
	};
	for (; at !== -1; at = html.indexOf("<", at)) {
		if (read(SKIPPED) !== undefined) {
			continue;
		}
		const tag = read(TAG_NAME);
		if (tag === undefined) {
			// A `<` that opens nothing is text.
			at += 1;
			continue;
		}
		const attributes = new Map<string, string>();
		for (let given = read(ATTRIBUTE); given !== undefined; given = read(ATTRIBUTE)) {
			const name = (given[1] ?? "").toLowerCase();
			if (!attributes.has(name)) {
				attributes.set(name, given[2] ?? given[3] ?? given[4] ?? "");
			}
		}
		if (read(TAG_END) === undefined) {
			// The page ends inside the tag, which a browser drops.
			return;
		}
		const name = (tag[2] ?? "").toLowerCase();
		if (tag[1] === "/") {
			continue;
		}
		yield { name, attributes };
		if (RAW_TEXT.has(name)) {
			const text = html.slice(at).search(new RegExp(`</${name}[\\t\\n\\f\\r />]`, "i"));
			if (text === -1) {
				return;
			}
			at += text;
		}
	}
}

/** Whether a start tag loads code or styles from an address, or could send the frame elsewhere. */
function loads({ name, attributes }: StartTag): boolean {
	return (
		(name === "script" && attributes.has("src")) ||
		(name === "link" && attributes.has("href") && LOADING_LINK.test(attributes.get("rel") ?? "")) ||
		name === "base" ||
		(name === "meta" && /refresh/i.test(attributes.get("http-equiv") ?? ""))
	);
}

/**
 * Whether page `html` loads code or styles from an address, or could send the frame elsewhere: a `<script src>`, a
 * `<link>` that loads a stylesheet or a module, a `<base>`, or a `<meta>` refresh, in its markup itself (`startTags`).
 */
export function loadsFromElsewhere(html: string): boolean {
	for (const tag of startTags(html)) {
		if (loads(tag)) {
			return true;
		}
	}
	return false;
}

/**
 * The policy a screens' page is served under: its own inline scripts and styles, pictures and fonts it carries, and
 * nothing it could fetch or send. It also sandboxes the page as its frame does, so opened on its own it still has no
 * origin, and only the app's own pages may frame it.
 */
export const SCREEN_PAGE_POLICY = [
	"default-src 'none'",
	"script-src 'unsafe-inline'",
	"style-src 'unsafe-inline'",
	"img-src data: blob:",
	"font-src data:",
	"connect-src 'none'",
	"base-uri 'none'",
	"form-action 'none'",
	"frame-ancestors 'self'",
	"sandbox allow-scripts allow-forms",
].join("; ");
