// Screens, as MCP Apps draws them: a tool's result carries a screen's data, and a `ui://` page the server serves draws
// it, in a frame of the page. Here is what the app checks of such a page before serving it from its own address: that
// it loads no code from anywhere, since the frame it runs in reaches no network and the app serves it under a policy
// that lets only its inline scripts and styles run. A page that names another host's scripts would draw nothing there,
// so it is refused, and its screens become a line of text instead. Nothing here knows any one server.

/** Elements whose content is text up to their closing tag, where a `<script src=…>` is only words. */
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "xmp", "noscript", "noembed", "noframes", "iframe"]);

/** The `rel` values of a `<link>` that load code or a stylesheet. */
const LOADING_LINK = /(^|\s)(stylesheet|modulepreload|preload|prefetch|import)(\s|$)/i;

/** A start tag's attributes, by lower-case name; one without a value is "". */
function attributesOf(tag: string): Map<string, string> {
	const attributes = new Map<string, string>();
	const body = tag.replace(/^<[^\s/>]+/, "").replace(/\/?>$/, "");
	for (const match of body.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
		const name = (match[1] ?? "").toLowerCase();
		if (!attributes.has(name)) {
			attributes.set(name, match[2] ?? match[3] ?? match[4] ?? "");
		}
	}
	return attributes;
}

/**
 * Whether page `html` loads code or styles from an address, or could send the frame elsewhere: a `<script src>`, a
 * `<link>` that loads a stylesheet or a module, a `<base>`, or a `<meta>` refresh, in its markup itself, never in the
 * text of its scripts and styles, where a bundled page keeps such tags as strings.
 */
export function loadsFromElsewhere(html: string): boolean {
	// Only ASCII is lowered, so every position in it is the same in `html`: a "İ" lowers to two characters.
	const lower = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
	let at = 0;
	for (;;) {
		const open = html.indexOf("<", at);
		if (open === -1) {
			return false;
		}
		if (html.startsWith("<!--", open)) {
			const end = html.indexOf("-->", open + 4);
			if (end === -1) {
				return false;
			}
			at = end + 3;
			continue;
		}
		const name = /^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(html.slice(open, open + 64))?.[1]?.toLowerCase();
		if (name === undefined) {
			at = open + 1;
			continue;
		}
		// The tag ends at the first `>` outside a quoted value.
		let end = open + name.length + 1;
		let quote: string | undefined;
		for (; end < html.length; end++) {
			const character = html[end];
			if (quote !== undefined) {
				quote = character === quote ? undefined : quote;
			} else if (character === '"' || character === "'") {
				quote = character;
			} else if (character === ">") {
				break;
			}
		}
		const attributes = attributesOf(html.slice(open, end + 1));
		if (
			(name === "script" && attributes.has("src")) ||
			(name === "link" && attributes.has("href") && LOADING_LINK.test(attributes.get("rel") ?? "")) ||
			name === "base" ||
			(name === "meta" && /refresh/i.test(attributes.get("http-equiv") ?? ""))
		) {
			return true;
		}
		if (RAW_TEXT.has(name)) {
			const close = lower.indexOf(`</${name}`, end + 1);
			if (close === -1) {
				return false;
			}
			at = close + 2;
			continue;
		}
		at = end + 1;
	}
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
