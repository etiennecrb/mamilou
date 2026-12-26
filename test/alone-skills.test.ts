// The skills on Pi Durable alone, without the app: the prompt lists them, and the tool returns the instructions of one,
// with the assistant's name in them and what loading it brings.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadSkills, SKILL_TOOL, skillsExtension } from "../src/extensions/skills/skills.ts";
import { alone, textOf } from "./alone-fixture.ts";

test("on their own, the skills are listed by what they are for, and loaded by name", async () => {
	const dir = await mkdtemp(join(tmpdir(), "mamilou-alone-skills-"));
	const skill = (name: string, more = "") =>
		`---\nname: ${name}\ndescription: How {assistant} does ${name}.${more}\n---\nYou are {assistant}.\n`;
	await mkdir(join(dir, "cooking"));
	await writeFile(join(dir, "cooking", "SKILL.md"), skill("cooking"));
	await mkdir(join(dir, "making"));
	await writeFile(join(dir, "making", "SKILL.md"), skill("making", "\nmetadata:\n  mamilou-needs: apps"));
	const extension = skillsExtension(await loadSkills(dir), {
		computer: true,
		directory: "/skills",
		hasApps: () => false,
		withAssistant: (text) => text.replaceAll("{assistant}", "Claudine"),
		brings: async ({ name }) => `Loading ${name} brings a pan.`,
	});
	const { call, close } = await alone([extension]);
	try {
		const { read, result } = await call(SKILL_TOOL, { name: "cooking" });
		assert.match(read, /- cooking: How Claudine does cooking\./);
		assert.match(read, /read-only, in \/skills\/<name>\//);
		assert.doesNotMatch(read, /- making:/, "one about the apps is not offered without them");
		assert.equal(
			textOf(result),
			"The cooking skill, in /skills/cooking/ on your computer.\n\nYou are Claudine.\n\nLoading cooking brings a pan.",
		);
	} finally {
		await close();
		await rm(dir, { recursive: true });
	}
});
