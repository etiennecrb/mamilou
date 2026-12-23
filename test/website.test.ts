// The public site, in website/: its colours are the app's, its pages keep to the policy _headers sets, and its docs list
// every page they have. What only the generator can tell, such as a broken link between two docs, CI's `website` job
// checks by building them.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const PAGES = ["website/public/index.html", "website/public/404.html"];
/** The site's address, as the docs' settings give it. */
const SITE = new URL(/^site_url = "([^"]+)"/m.exec(read("website/zensical.toml"))?.[1] ?? "").origin;

/** The file behind a path of the site. The docs are built, not committed: theirs is their Markdown. */
const fileOf = (path: string) =>
	path.startsWith("/docs/")
		? `website/docs/${path.slice("/docs/".length).replace(/\/$/, "") || "index"}.md`
		: `website/public${path === "/" ? "/index.html" : path}`;

/** The custom properties a stylesheet's block sets, from its selector to its closing brace. */
function tokens(css: string, selector: string): Map<string, string> {
	const start = css.indexOf(selector);
	assert.notEqual(start, -1, selector);
	const block = css.slice(start, css.indexOf("}", start));
	return new Map([...block.matchAll(/^\s*--([\w-]+):\s*([^;]+);/gm)].map(([, name = "", value = ""]) => [name, value]));
}

test("the site's colours are the app's, in light and in dark", () => {
	const site = read("website/public/brand.css");
	const app = read("styles/theme.css");
	const schemes = [
		[tokens(site, ":root {"), tokens(app, ":root {")],
		[tokens(site.slice(site.indexOf("@media (prefers-color-scheme: dark)")), ":root {"), tokens(app, ".dark {")],
	] as const;
	const colours = (all: Map<string, string>) => [...all].filter(([, value]) => value.startsWith("#"));
	for (const [ours, theirs] of schemes) {
		assert.ok(colours(ours).length > 10);
		for (const [name, value] of colours(ours)) {
			assert.equal(value, theirs.get(name), `--${name}`);
		}
	}
	const names = schemes.map(([ours]) => colours(ours).map(([name]) => name));
	assert.deepEqual(names[0], names[1], "each colour has its light and its dark value");
	const [, tile] = /<rect fill="(#\w+)"/.exec(read("website/public/favicon.svg")) ?? [];
	assert.equal(
		tokens(read("website/public/styles.css"), ":root {").get("leaf"),
		tile,
		"the bands are the logo's green",
	);
});

test("the site has one address, wherever it is written", () => {
	for (const path of [
		"README.md",
		"website/docs/family.md",
		"website/public/index.html",
		"website/public/robots.txt",
		"website/public/sitemap.xml",
	]) {
		const text = read(path);
		assert.ok(text.includes(`${SITE}/`), `${path} doesn't name ${SITE}`);
		assert.doesNotMatch(text.replaceAll(SITE, ""), /\.workers\.dev/, path);
	}
});

test("the site's own pages need nothing their policy refuses, and nothing of another host", () => {
	for (const path of PAGES) {
		const html = read(path);
		assert.doesNotMatch(html, /<style|\sstyle=|\son[a-z]+=/, `${path}: an inline style or handler`);
		for (const [tag] of html.matchAll(/<script[^>]*>/g)) {
			assert.match(tag, /\ssrc="\//, `${path}: ${tag}`);
		}
		for (const [, tag = "", url = ""] of html.matchAll(
			/<(link|script|img|source|use)\b[^>]*\s(?:href|src|srcset)="([^"]+)"/g,
		)) {
			// The canonical address is the one link that names a host, the site's own.
			assert.ok(/^[/#]/.test(url) || url.startsWith(`${SITE}/`), `${path}: ${tag} ${url}`);
		}
	}
	for (const path of ["website/public/brand.css", "website/public/styles.css", "website/docs/stylesheets/docs.css"]) {
		assert.doesNotMatch(read(path), /url\(["']?(?:https?:)?\/\/|@import/, path);
	}
});

test("every file the site's own pages and styles name is there", () => {
	for (const path of [...PAGES, "website/public/brand.css", "website/public/styles.css"]) {
		const text = read(path);
		const named = [
			...text.matchAll(/(?:href|src|srcset)="(\/[^"#?]*)|url\("(\/[^"]+)"\)|"https:\/\/mamilou\.[^"/]+(\/[^"]*)"/g),
		]
			.map(([, attribute, url, absolute]) => attribute ?? url ?? absolute ?? "")
			// A srcset may name one picture in several widths: "/house.webp 1600w, /house-2400.webp 2400w".
			.flatMap((value) => value.split(/,\s*/).map((candidate) => candidate.replace(/\s.*$/, "")));
		for (const url of named) {
			assert.ok(existsSync(join(ROOT, fileOf(url))), `${path}: ${url}`);
		}
	}
});

test("every file, and every page of the site, that the repository's own pages link to or show is there", () => {
	const pages = readdirSync(ROOT).filter((path) => path.endsWith(".md"));
	assert.ok(pages.includes("README.md"));
	for (const path of pages) {
		const named = [...read(path).matchAll(/\]\(([^)#\s]+)|\s(?:src|srcset)="([^"]+)"/g)].map(
			([, link, picture]) => link ?? picture ?? "",
		);
		for (const name of named) {
			const file = name.startsWith(`${SITE}/`) ? fileOf(name.slice(SITE.length)) : name;
			assert.ok(/^[a-z]+:/.test(file) || existsSync(join(ROOT, file)), `${path}: ${name}`);
		}
	}
});

test("a link to a part of the same page finds it, and the styles mark each part that the bar names", () => {
	for (const path of PAGES) {
		const html = read(path);
		const parts = new Set([...html.matchAll(/\sid="([\w-]+)"/g)].map(([, id]) => id));
		for (const [, id] of html.matchAll(/\shref="#([\w-]+)"/g)) {
			assert.ok(parts.has(id), `${path}: #${id}`);
		}
	}
	const bar = /<nav class="[^"]*\bparts\b[\s\S]*?<\/nav>/.exec(read("website/public/index.html"))?.[0] ?? "";
	const named = [...bar.matchAll(/href="(#[\w-]+)"/g)].map(([, link]) => link);
	const marked = [...read("website/public/styles.css").matchAll(/\.parts \[href="(#[\w-]+)"\]/g)].map(
		([, link]) => link,
	);
	assert.ok(named.length > 0);
	assert.deepEqual(marked, named);
});

const DOCS = "website/docs";
const docs = readdirSync(join(ROOT, DOCS), { recursive: true, encoding: "utf8" }).filter((path) =>
	path.endsWith(".md"),
);

test("the docs' menu lists every page once, and each has the description and the icon it needs", () => {
	const nav = /^nav = \[\n([\s\S]*?)^\]/m.exec(read("website/zensical.toml"))?.[1] ?? "";
	const listed = [...nav.matchAll(/"([\w/-]+\.md)"/g)].map(([, path = ""]) => path);
	assert.deepEqual([...listed].sort(), [...docs].sort());
	for (const path of docs) {
		const [, meta = "", body = ""] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(read(join(DOCS, path))) ?? [];
		assert.match(meta, /^description: \S.{20,155}$/m, `${path}: a description of 21 to 156 characters`);
		assert.match(meta, /^icon: lucide\/[\w-]+$/m, `${path}: an icon`);
		assert.match(body, /^\n# [^\n]+\n\n[^\n#]/, `${path}: a title, then a sentence that says what the page is for`);
	}
});

/** The settings that a page of the docs explains, each in a row of a table. */
const explained = (page: string) =>
	[...read(join(DOCS, page)).matchAll(/^\| `([A-Z_]+)` \|/gm)].map(([, name = ""]) => name).sort();

test("the docs' page of settings has every setting of .env.example, and no page says to write another one", () => {
	const settings = [...read(".env.example").matchAll(/^([A-Z_]+)=/gm)].map(([, name = ""]) => name);
	assert.deepEqual(explained("settings.md"), settings.sort());
	for (const path of docs) {
		for (const [, block = ""] of read(join(DOCS, path)).matchAll(/```ini title="\.env"\n([\s\S]*?)```/g)) {
			for (const [, name = ""] of block.matchAll(/^\s*([^\s=]+)=/gm)) {
				assert.ok(settings.includes(name), `${path}: ${name} is no setting of .env.example`);
			}
		}
	}
	const shown = [...read("website/public/index.html").matchAll(/<b>([A-Z_]+)=<\/b>/g)].map(([, name = ""]) => name);
	assert.ok(shown.length > 0);
	assert.deepEqual(
		shown.filter((name) => !settings.includes(name)),
		[],
		"the landing page's extract of .env",
	);
});

test("the docs' page of other setups has every setting that the app reads and .env doesn't have", () => {
	const reads = [...read("src/config.ts").matchAll(/\b(?:setting\("|env\.)([A-Z_]+)/g)].map(([, name = ""]) => name);
	const inEnv = explained("settings.md");
	assert.ok(reads.length > inEnv.length / 2, "the pattern finds what src/config.ts reads");
	const others = [...new Set(reads)].filter((name) => !inEnv.includes(name));
	assert.deepEqual(explained("advanced.md"), others.sort());
});
