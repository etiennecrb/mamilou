// The one-way layers of ARCHITECTURE.md, followed through every module each imports: an import that brings only types
// costs nothing at run time and is left out, as TypeScript erases it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";

const SRC = resolve(import.meta.dirname, "../src");
const CONFIG = join(SRC, "config.ts");

/** The modules `file` imports for their values, by path. */
function valueImports(file: string): string[] {
	const source = readFileSync(file, "utf8");
	const found: string[] = [];
	for (const match of source.matchAll(/^import\s+(type\s+)?([^;]*?)\s+from\s+"(\.[^"]+)";/gms)) {
		const [, onlyTypes, names = "", path = ""] = match;
		const braces = /^\{([^}]*)\}$/s.exec(names.trim());
		const values = braces
			? (braces[1] ?? "").split(",").filter((name) => name.trim() !== "" && !name.trim().startsWith("type "))
			: [names];
		if (onlyTypes === undefined && values.length > 0) {
			found.push(resolve(dirname(file), path));
		}
	}
	return found;
}

/** The chain of modules from `file` to the first one `forbidden` matches, or `undefined` when it reaches none. */
function chainTo(file: string, forbidden: (path: string) => boolean, seen = new Set<string>()): string[] | undefined {
	if (seen.has(file)) {
		return undefined;
	}
	seen.add(file);
	for (const next of valueImports(file)) {
		if (forbidden(next)) {
			return [file, next];
		}
		const chain = chainTo(next, forbidden, seen);
		if (chain !== undefined) {
			return [file, ...chain];
		}
	}
	return undefined;
}

const modulesOf = (dir: string) =>
	readdirSync(join(SRC, dir), { recursive: true, encoding: "utf8" })
		.filter((name) => /\.tsx?$/.test(name))
		.map((name) => join(SRC, dir, name));
const shown = (chain: string[]) => chain.map((path) => relative(SRC, path)).join(" -> ");

test("no module imports itself through the ones it imports", () => {
	const names = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((name) => /\.tsx?$/.test(name));
	for (const file of names.map((name) => join(SRC, name))) {
		const chain = chainTo(file, (path) => path === file);
		assert.equal(chain, undefined, chain && shown(chain));
	}
});

test("no interface module reaches config.ts, not even through the agent modules it imports", () => {
	for (const file of modulesOf("ui")) {
		const chain = chainTo(file, (path) => path === CONFIG || path.startsWith(join(SRC, "server")));
		assert.equal(chain, undefined, chain && shown(chain));
	}
});

test("no agent module reaches the server or the interface", () => {
	for (const file of ["agent", "extensions", "shared"].flatMap(modulesOf)) {
		const chain = chainTo(file, (path) => path.startsWith(join(SRC, "server")) || path.startsWith(join(SRC, "ui")));
		assert.equal(chain, undefined, chain && shown(chain));
	}
});

test("a test that loads the app's settings imports ./instance.ts first, which clears those of whoever runs it", () => {
	const isConfig = (path: string) => path === CONFIG;
	for (const name of readdirSync(import.meta.dirname).filter((name) => name.endsWith(".test.ts"))) {
		const file = join(import.meta.dirname, name);
		const source = readFileSync(file, "utf8");
		const awaited = Array.from(source.matchAll(/await import\("(\.[^"]+)"\)/g), ([, path = ""]) =>
			resolve(import.meta.dirname, path),
		);
		if ([...valueImports(file), ...awaited].some((path) => isConfig(path) || chainTo(path, isConfig) !== undefined)) {
			assert.equal(/^import .*$/m.exec(source)?.[0], 'import "./instance.ts";', name);
		}
	}
});
