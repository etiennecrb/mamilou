// The image's and the developer's shell scripts, which `npm test` cannot run against Fly or a Sprite: each at least
// parses, so a typo fails here rather than in the middle of a start or a Sprite's set-up.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const scriptsIn = (dir: string) =>
	readdirSync(join(ROOT, dir))
		.filter((name) => name.endsWith(".sh"))
		.map((name) => join(dir, name));

test("every shell script of docker/ and scripts/ parses", () => {
	const scripts = [...scriptsIn("docker"), ...scriptsIn("scripts")];
	assert.ok(scripts.length >= 2, scripts.join(", "));
	for (const script of scripts) {
		const parsed = spawnSync("bash", ["-n", join(ROOT, script)], { encoding: "utf8" });
		assert.equal(parsed.status, 0, `${script}: ${parsed.stderr}`);
	}
});
