// The page's modules (public/app/), which no other test loads: Node's own module linker reads them as a browser does, so
// a misspelt import, an export another module no longer has, or a syntax error fails here rather than stopping every
// script on the page.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { PUBLIC_DIR } from "../src/server/assets.ts";

/** Links every module of `dir` from main.js, without running any: what is linked, or why it cannot be. */
const LINK = `
import { readdirSync, readFileSync } from "node:fs";
import { SourceTextModule } from "node:vm";
const dir = process.argv[1];
const modules = new Map();
for (const name of readdirSync(dir).filter((name) => name.endsWith(".js"))) {
	modules.set(name, new SourceTextModule(readFileSync(dir + "/" + name, "utf8"), { identifier: name }));
}
await modules.get("main.js").link((specifier, referencing) => {
	const target = specifier.startsWith("./") ? modules.get(specifier.slice(2)) : undefined;
	if (target === undefined) {
		throw new Error(referencing.identifier + " imports " + specifier + ", which is not a module of the folder");
	}
	return target;
});
console.log(JSON.stringify([...modules].map(([name, module]) => [name, module.status])));
`;

test("the page's modules link from main.js: each import names an export of a module in the folder", () => {
	const linked = spawnSync(
		process.execPath,
		["--experimental-vm-modules", "--no-warnings", "--input-type=module", "-e", LINK, join(PUBLIC_DIR, "app")],
		{ encoding: "utf8" },
	);
	assert.equal(linked.status, 0, linked.stderr);
	const statuses = new Map<string, string>(JSON.parse(linked.stdout));
	assert.ok(statuses.size >= 2, "the folder holds the page's modules");
	// main.js imports every module, so none is left out of the page.
	for (const [name, status] of statuses) {
		assert.equal(status, "linked", `${name} is not reached from main.js`);
	}
});
