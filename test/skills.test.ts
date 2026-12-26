// Skills: the loader holds each folder to the Agent Skills spec, the section lists what a conversation is offered, and
// the `skill` tool returns only what the loader kept.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { SKILLS_DIR } from "../src/agent/skills-dir.ts";
import { CREATE_MAX } from "../src/extensions/calendar/calendar-model.ts";
import { APPS_EXTENSION } from "../src/extensions/cliquet-apps/apps-service.ts";
import { SPECIAL_LIMITS, TRASH_DAYS } from "../src/extensions/notes/note-model.ts";
import { LATE_MS } from "../src/extensions/routines/routines.ts";
import { SANDBOX_SKILLS_DIR } from "../src/extensions/sandbox/sandbox.ts";
import {
	loadSkills,
	offeredSkills,
	SKILL_TOOL,
	type Skill,
	type SkillsNeeds,
	sandboxFiles,
	skillsExtension,
} from "../src/extensions/skills/skills.ts";
import { assistantName, messages, setAssistantName, withAssistant } from "../src/i18n.ts";
import { FILE_MAX } from "../src/shared/file-size.ts";

/** A skills folder holding `files`, by path from the folder. */
async function skillsDir(files: Record<string, string | Uint8Array>): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "mamilou-skills-"));
	for (const [path, content] of Object.entries(files)) {
		await mkdir(dirname(join(dir, path)), { recursive: true });
		await writeFile(join(dir, path), content);
	}
	return dir;
}

function skillMd(name: string, description: string, body = "Do it well."): string {
	return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
}

/** The skills in `files`, and the lines the loader logged. */
async function load(files: Record<string, string | Uint8Array>): Promise<{ skills: Skill[]; log: string[] }> {
	const dir = await skillsDir(files);
	const log: string[] = [];
	try {
		return { skills: await loadSkills(dir, (line) => log.push(line)), log };
	} finally {
		await rm(dir, { recursive: true });
	}
}

/** What the app gives the extension, with a skill that brings nothing. */
const needs = (computer: boolean): SkillsNeeds => ({
	computer,
	directory: SANDBOX_SKILLS_DIR,
	hasApps: (agent) => agent.extensions.some((extension) => extension.name === APPS_EXTENSION),
	withAssistant,
	brings: async () => undefined,
});

/**
 * What the extension's section and tool give, in a conversation without the family's apps: the section's text, and the
 * tool's text for some arguments.
 */
function extensionOf(skills: Skill[], computer: boolean) {
	const extension = skillsExtension(skills, needs(computer));
	const tool = extension.tools?.find((candidate) => candidate.name === SKILL_TOOL) as ToolRegistration;
	const agent = { extensions: [], tools: [] };
	return {
		section: async () => String(await extension.sections?.[0]?.render({ agent } as never, {} as never)),
		run: async (args: { name: string; path?: string }) => {
			const result = await tool.execute(args, { agent: async () => agent } as never, {} as never);
			return result.output?.map((part) => (part.type === "text" ? part.text : "")).join("") ?? "";
		},
	};
}

test("a skill loads with its name, description, instructions and files, sorted by path", async () => {
	const { skills, log } = await load({
		"pdf/SKILL.md": skillMd("pdf", "Read and fill PDF forms. Use for any .pdf file.", "# PDF\n\nRun scripts/fill.py."),
		"pdf/scripts/fill.py": "print('fill')\n",
		"pdf/references/forms.md": "# Forms\n",
		"pdf/.DS_Store": "junk",
		"pdf/scripts/__pycache__/fill.cpython-313.pyc": new Uint8Array([0, 1, 2]),
	});
	assert.deepEqual(log, []);
	assert.equal(skills.length, 1);
	const pdf = skills[0] as Skill;
	assert.equal(pdf.name, "pdf");
	assert.equal(pdf.description, "Read and fill PDF forms. Use for any .pdf file.");
	assert.equal(pdf.instructions, "# PDF\n\nRun scripts/fill.py.", "the frontmatter is not part of the instructions");
	assert.deepEqual(
		pdf.files.map((file) => file.path),
		["SKILL.md", "references/forms.md", "scripts/fill.py"],
		"dotfiles and Python caches stay out",
	);
	assert.equal(pdf.needsComputer, true);
});

test("a folder that breaks the spec is logged and left out, and the others still load", async () => {
	const long = "x".repeat(1025);
	const { skills, log } = await load({
		"good/SKILL.md": skillMd("good", "A fine skill."),
		"no-instructions/README.md": "nothing here",
		"no-frontmatter/SKILL.md": "# Just Markdown\n",
		"bad-yaml/SKILL.md": "---\nname: [bad-yaml\n---\n",
		"other-name/SKILL.md": skillMd("another-name", "Named after another folder."),
		"Upper/SKILL.md": skillMd("Upper", "Uppercase is not allowed."),
		"two--hyphens/SKILL.md": skillMd("two--hyphens", "Consecutive hyphens are not allowed."),
		"-leading/SKILL.md": skillMd("-leading", "A leading hyphen is not allowed."),
		"empty-description/SKILL.md": skillMd("empty-description", '""'),
		"long-description/SKILL.md": skillMd("long-description", long),
		"binary-instructions/SKILL.md": new Uint8Array([0xff, 0xfe, 0x00]),
	});
	assert.deepEqual(
		skills.map((skill) => skill.name),
		["good"],
	);
	const refused = (folder: string) => log.find((line) => line.startsWith(`skill ${folder} left out: `));
	assert.match(refused("no-instructions") ?? "", /no SKILL\.md/);
	assert.match(refused("no-frontmatter") ?? "", /frontmatter/);
	assert.match(refused("bad-yaml") ?? "", /not YAML/);
	assert.match(refused("other-name") ?? "", /is not its folder's name/);
	for (const folder of ["Upper", "two--hyphens", "-leading"]) {
		assert.match(refused(folder) ?? "", /lowercase letters, digits and single hyphens/, folder);
	}
	assert.match(refused("empty-description") ?? "", /description must be 1 to 1024 characters/);
	assert.match(refused("long-description") ?? "", /description must be 1 to 1024 characters/);
	assert.match(refused("binary-instructions") ?? "", /not UTF-8 text/);
	assert.equal(log.length, 10);
});

test("a skill with a path too long to copy to the sandbox is left out, and the start goes on", async () => {
	const { skills, log } = await load({
		"good/SKILL.md": skillMd("good", "Fine."),
		"long/SKILL.md": skillMd("long", "Has a long asset name."),
		[`long/assets/${"x".repeat(101)}.png`]: new Uint8Array([1]),
	});
	assert.deepEqual(
		skills.map((skill) => skill.name),
		["good"],
	);
	assert.match(log[0] ?? "", /^skill long left out: assets\/x+\.png: a path or a name too long/);
});

test("past the size budget, the skills that come later by name are left out", async () => {
	const dir = await skillsDir({
		"alpha/SKILL.md": skillMd("alpha", "First."),
		"alpha/assets/data.bin": new Uint8Array(600),
		"beta/SKILL.md": skillMd("beta", "Second."),
		"beta/assets/data.bin": new Uint8Array(600),
		"gamma/SKILL.md": skillMd("gamma", "Small."),
	});
	try {
		const log: string[] = [];
		const skills = await loadSkills(dir, (line) => log.push(line), 1000);
		assert.deepEqual(
			skills.map((skill) => skill.name),
			["alpha", "gamma"],
			"a smaller skill after the one left out still fits",
		);
		assert.match(log[0] ?? "", /^skill beta left out: the skills before it already take \d+ of the 1000 bytes/);
	} finally {
		await rm(dir, { recursive: true });
	}
});

test("a skill with a link in it is left out, so nothing outside its folder is ever read", async () => {
	const dir = await skillsDir({ "linked/SKILL.md": skillMd("linked", "Has a link.") });
	try {
		await symlink("/etc/passwd", join(dir, "linked", "passwd"));
		const log: string[] = [];
		assert.deepEqual(await loadSkills(dir, (line) => log.push(line)), []);
		assert.match(log[0] ?? "", /passwd is a link/);
	} finally {
		await rm(dir, { recursive: true });
	}
});

test("a missing skills folder is no skills at all", async () => {
	assert.deepEqual(await loadSkills(join(tmpdir(), "mamilou-no-such-skills-folder")), []);
});

test("a skill with scripts, or that says it needs the computer, is offered only with one", async () => {
	const { skills, log } = await load({
		"notes/SKILL.md": skillMd("notes", "Instructions only."),
		"xlsx/SKILL.md": skillMd("xlsx", "Spreadsheets."),
		"xlsx/scripts/recalc.py": "",
		"shell/SKILL.md": skillMd("shell", "Runs commands.\nmetadata:\n  mamilou-needs: computer"),
		"tagged/SKILL.md": skillMd("tagged", "Other metadata only.\nmetadata:\n  author: someone"),
	});
	assert.deepEqual(log, []);
	assert.deepEqual(
		offeredSkills(skills, false).map((skill) => skill.name),
		["notes", "tagged"],
	);
	assert.deepEqual(
		offeredSkills(skills, true).map((skill) => skill.name),
		["notes", "shell", "tagged", "xlsx"],
	);
});

test("a need Mamilou does not know, or one that is not text, refuses the skill, so a typo shows", async () => {
	const { skills, log } = await load({
		"typo/SKILL.md": skillMd("typo", "Misspelt.\nmetadata:\n  mamilou-needs: computr"),
		"listed/SKILL.md": skillMd("listed", "A YAML list.\nmetadata:\n  mamilou-needs: [computer]"),
		"flat/SKILL.md": skillMd("flat", "Not a mapping.\nmetadata: computer"),
	});
	assert.deepEqual(skills, []);
	assert.match(log.find((line) => line.startsWith("skill typo ")) ?? "", /lists computr; Mamilou knows computer/);
	assert.match(log.find((line) => line.startsWith("skill listed ")) ?? "", /mamilou-needs must be a string/);
	assert.match(log.find((line) => line.startsWith("skill flat ")) ?? "", /metadata must be a mapping/);
});

test("the sandbox gets every skill's files under its name, executable where they were", async () => {
	const dir = await skillsDir({ "xlsx/SKILL.md": skillMd("xlsx", "Spreadsheets."), "xlsx/scripts/recalc.py": "" });
	try {
		await chmod(join(dir, "xlsx", "scripts", "recalc.py"), 0o755);
		const files = sandboxFiles(await loadSkills(dir));
		assert.deepEqual(
			files.map((file) => [file.path, file.executable]),
			[
				["xlsx/SKILL.md", false],
				["xlsx/scripts/recalc.py", true],
			],
		);
	} finally {
		await rm(dir, { recursive: true });
	}
});

test("the section lists each skill's name and description, and where their files are only with a computer", async () => {
	const { skills } = await load({
		"docx/SKILL.md": skillMd("docx", "Word documents."),
		"pdf/SKILL.md": skillMd("pdf", "PDF files."),
	});
	const offline = await extensionOf(skills, false).section();
	assert.match(offline, /^- docx: Word documents\.$/m);
	assert.match(offline, /^- pdf: PDF files\.$/m);
	assert.match(offline, /call skill with its name before you start/);
	assert.doesNotMatch(offline, /\/opt\/mamilou\/skills/);

	const online = await extensionOf(skills, true).section();
	assert.match(online, /in \/opt\/mamilou\/skills\/<name>\/: run its scripts from there/);
	assert.equal(online, await extensionOf(skills, true).section(), "the same text at every request");
});

test("the skill tool returns a skill's instructions, with where its files are", async () => {
	const { skills } = await load({
		"pdf/SKILL.md": skillMd("pdf", "PDF files.", "# PDF\n\nSee references/forms.md."),
		"pdf/references/forms.md": "# Forms\n",
		"pdf/scripts/fill.py": "",
	});
	const text = await extensionOf(skills, true).run({ name: "pdf" });
	assert.equal(
		text,
		"The pdf skill, in /opt/mamilou/skills/pdf/ on your computer. Its other files: references/forms.md, scripts/fill.py.\n\n# PDF\n\nSee references/forms.md.",
	);
	assert.equal(await extensionOf(skills, true).run({ name: "pdf", path: "SKILL.md" }), text);
	assert.doesNotMatch(await extensionOf(skills, false).run({ name: "pdf" }), /on your computer/);
});

test("the skill tool says the assistant's name where a skill's Markdown says {assistant}, and leaves its scripts alone", async () => {
	const { skills } = await load({
		"guide/SKILL.md": skillMd("guide", "How {assistant} works.", "You are {assistant}."),
		"guide/references/more.md": "Ask {assistant}.\n",
		"guide/scripts/run.py": "print(f'{assistant}')\n",
	});
	const before = assistantName();
	setAssistantName("Claudine");
	try {
		const extension = extensionOf(skills, true);
		assert.match(await extension.run({ name: "guide" }), /\n\nYou are Claudine\.$/);
		assert.equal(await extension.run({ name: "guide", path: "references/more.md" }), "Ask Claudine.\n");
		assert.equal(await extension.run({ name: "guide", path: "scripts/run.py" }), "print(f'{assistant}')\n");
		const listed = await skillsExtension(skills, needs(true)).sections?.[0]?.render(
			{ agent: { extensions: [], tools: [] } } as never,
			{} as never,
		);
		assert.match(String(listed), /^- guide: How Claudine works\.$/m);
	} finally {
		setAssistantName(before);
	}
});

test("given a path, the skill tool returns that file, written as SKILL.md writes it, in any case, or in full", async () => {
	const { skills } = await load({
		"pdf/SKILL.md": skillMd("pdf", "PDF files."),
		"pdf/references/forms.md": "# Forms\n",
	});
	const { run } = extensionOf(skills, true);
	for (const path of [
		"references/forms.md",
		"./references/forms.md",
		"references/FORMS.md",
		"/opt/mamilou/skills/pdf/references/forms.md",
	]) {
		assert.equal(await run({ name: "pdf", path }), "# Forms\n", path);
	}
});

test("the skill tool refuses an unknown skill, a file the skill does not have, and a binary file", async () => {
	const { skills } = await load({
		"pdf/SKILL.md": skillMd("pdf", "PDF files."),
		"pdf/assets/blank.pdf": new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]),
		"docx/SKILL.md": skillMd("docx", "Word documents."),
	});
	const { run } = extensionOf(skills, true);
	await assert.rejects(run({ name: "excel" }), /There is no skill named "excel"\. The skills are: docx, pdf\./);
	await assert.rejects(
		run({ name: "pdf", path: "../docx/SKILL.md" }),
		/The pdf skill has no file \.\.\/docx\/SKILL\.md/,
	);
	await assert.rejects(
		run({ name: "pdf", path: "/etc/passwd" }),
		/has no file \/etc\/passwd\. Its files: assets\/blank\.pdf/,
	);
	await assert.rejects(
		run({ name: "pdf", path: "assets/blank.pdf" }),
		/not a text file; it is at \/opt\/mamilou\/skills\/pdf\/assets\/blank\.pdf on your computer/,
	);
});

test("every folder of skills/ loads as a skill, held to the spec", async () => {
	const log: string[] = [];
	const skills = await loadSkills(SKILLS_DIR, (line) => log.push(line));
	assert.deepEqual(log, []);
	const folders = (await readdir(SKILLS_DIR, { withFileTypes: true }))
		.filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
		.map((entry) => entry.name)
		.sort();
	assert.ok(folders.length > 0);
	assert.deepEqual(
		skills.map((skill) => skill.name),
		folders,
	);
	for (const skill of skills) {
		// The spec's advice: under 500 lines, with the detail in files the instructions point to.
		assert.ok(skill.instructions.split("\n").length < 500, `${skill.name}'s SKILL.md is under 500 lines`);
		for (const file of skill.files) {
			if (file.path !== "SKILL.md" && !file.path.startsWith("scripts/")) {
				continue;
			}
			// Every script the instructions name is in the skill, so the model never runs a missing one.
			for (const named of file.text?.match(/scripts\/[\w./-]+\.(?:py|sh)/g) ?? []) {
				assert.ok(
					skill.files.some((candidate) => candidate.path === named),
					`${skill.name}/${file.path} names ${named}`,
				);
			}
		}
	}
});

test("every skill that renders pages ships the same render script, so a fix reaches them all", async () => {
	const skills = await loadSkills(SKILLS_DIR);
	const copies = skills.flatMap((skill) => skill.files.filter((file) => file.path === "scripts/render.py"));
	assert.ok(copies.length >= 2, `${copies.length} copies: a test of nothing`);
	for (const copy of copies) {
		assert.equal(copy.text, copies[0]?.text);
	}
});

test("every skill's Python script parses, as the sandbox's python3 will read it", async () => {
	const skills = await loadSkills(SKILLS_DIR);
	const scripts = skills.flatMap((skill) =>
		skill.files
			.filter((file) => file.path.endsWith(".py"))
			.map((file) => ({ name: `${skill.name}/${file.path}`, file })),
	);
	assert.ok(scripts.length > 0);
	for (const { name, file } of scripts) {
		// Parsed from stdin, so nothing is compiled to a file beside it.
		const parsed = spawnSync("python3", ["-I", "-c", "import ast, sys; ast.parse(sys.stdin.read())"], {
			input: file.text,
			encoding: "utf8",
		});
		assert.equal(parsed.status, 0, `${name}: ${parsed.stderr}`);
	}
});

test("the app-guide skill quotes the interface's labels as the app writes them, and the numbers its code holds", async () => {
	const skill = (await loadSkills(SKILLS_DIR)).find((candidate) => candidate.name === "app-guide");
	assert.ok(skill, "the app-guide skill is there");
	assert.equal(skill.needsComputer, false, "offered in every conversation");
	// A label is quoted «French» (“English”), as the interface writes it; a count in it stands as …, and the assistant's
	// name as {assistant}, which the skill tool fills in as `t()` does.
	const labels = (language: "en" | "fr") =>
		new Set(
			Object.values(messages[language]).map((text) =>
				text
					.replace(/\{(\w+)\}/g, (placeholder, name) => (name === "assistant" ? placeholder : "…"))
					.replace(/\s+/g, " "),
			),
		);
	const text = skill.files.map((file) => file.text ?? "").join("\n");
	for (const [quoted, language] of [
		[/«([^»]+)»/g, "fr"],
		[/“([^”]+)”/g, "en"],
	] as const) {
		for (const match of text.matchAll(quoted)) {
			// A label may wrap across the Markdown's lines, and the interface may keep two of its words together.
			const label = (match[1] ?? "").replace(/\s+/g, " ");
			assert.ok(labels(language).has(label), `${language} has the label ${label}`);
		}
	}
	assert.match(text, new RegExp(`after ${TRASH_DAYS} days`));
	assert.match(text, new RegExp(`up to ${SPECIAL_LIMITS.family.toLocaleString("en")} characters`));
	assert.match(text, new RegExp(`up to ${FILE_MAX / 1_000_000} MB`));
	assert.match(
		text,
		new RegExp(`more than ${["", "one", "two", "three", "four", "five", "six"][LATE_MS / 3_600_000]} hours`),
	);
	assert.match(text, /up to ten events/);
	assert.equal(CREATE_MAX, 10);
});

test("a skill about the family's apps is listed and loaded only in a conversation that has them", async () => {
	const { skills } = await load({
		"pdf/SKILL.md": skillMd("pdf", "PDF files."),
		"making/SKILL.md":
			"---\nname: making\ndescription: Make an app.\nmetadata:\n  mamilou-needs: apps\n---\n\n# Make\n",
	});
	assert.equal(skills.find((skill) => skill.name === "making")?.needsApps, true);
	const extension = skillsExtension(skills, needs(false));
	const input = (...names: string[]) =>
		({ agent: { extensions: names.map((name) => ({ name })), tools: [] } }) as never;
	const section = (...names: string[]) => extension.sections?.[0]?.render(input(...names), {} as never);
	assert.doesNotMatch(String(await section()), /making/);
	assert.match(String(await section("cliquet-apps")), /^- making: Make an app\.$/m);
	const tool = extension.tools?.find((candidate) => candidate.name === SKILL_TOOL) as ToolRegistration;
	const api = (...names: string[]) =>
		({ agent: async () => ({ extensions: names.map((name) => ({ name })), tools: [] }) }) as never;
	await assert.rejects(tool.execute({ name: "making" }, api(), {} as never), /There is no skill named "making"/);
	const loaded = await tool.execute({ name: "making" }, api("cliquet-apps"), {} as never);
	assert.match(JSON.stringify(loaded.output), /# Make/);
});
