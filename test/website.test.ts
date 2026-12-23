// The public site, in website/: its colours are the app's, and its docs list every page they have. What only the
// generator can tell, such as a broken link between two docs, CI's `website` job checks by building them.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
/** The site's address, as the docs' settings give it. */
const SITE = new URL(/^site_url = "([^"]+)"/m.exec(read("website/zensical.toml"))?.[1] ?? "").origin;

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
});

test("the site has one address, wherever it is written", () => {
	for (const path of ["website/docs/family.md", "website/public/robots.txt", "website/public/sitemap.xml"]) {
		const text = read(path);
		assert.ok(text.includes(`${SITE}/`), `${path} doesn't name ${SITE}`);
		assert.doesNotMatch(text.replaceAll(SITE, ""), /\.workers\.dev/, path);
	}
});

test("the site's styles ask nothing of another host", () => {
	for (const path of ["website/public/brand.css", "website/docs/stylesheets/docs.css"]) {
		assert.doesNotMatch(read(path), /url\(["']?(?:https?:)?\/\/|@import/, path);
	}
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

test("the docs' page of settings has every setting of .env.example, and no page says to write another one", () => {
	const settings = [...read(".env.example").matchAll(/^([A-Z_]+)=/gm)].map(([, name = ""]) => name);
	const explained = [...read(join(DOCS, "settings.md")).matchAll(/^\| `([A-Z_]+)` \|/gm)].map(([, name = ""]) => name);
	assert.deepEqual(explained.sort(), settings.sort());
	for (const path of docs) {
		for (const [, block = ""] of read(join(DOCS, path)).matchAll(/```ini title="\.env"\n([\s\S]*?)```/g)) {
			for (const [, name = ""] of block.matchAll(/^\s*([^\s=]+)=/gm)) {
				assert.ok(settings.includes(name), `${path}: ${name} is no setting of .env.example`);
			}
		}
	}
});
