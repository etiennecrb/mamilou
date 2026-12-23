// The guides of the public site, in website/docs: they name the settings that .env.example has, and no other.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const DOCS = "website/docs";
const docs = readdirSync(join(ROOT, DOCS), { recursive: true, encoding: "utf8" }).filter((path) =>
	path.endsWith(".md"),
);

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
