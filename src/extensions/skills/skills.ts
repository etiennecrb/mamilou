// Skills: instructions the assistant loads only when a task calls for them, in the Agent Skills format
// (https://agentskills.io/specification). Pi Durable has none of its own, so they come as this extension.
//
// Each folder of `skills/` is one skill: a `SKILL.md` whose frontmatter names and describes it, and any other files
// beside it (`scripts/`, `references/`, `assets/`). They are read once at startup and kept in memory. The prompt lists
// every skill's name and description, the same text at every request so the prompt cache holds; the `skill` tool
// returns a skill's instructions, or one of its files, from what the loader kept, never from the disk, so it cannot
// be steered into reading anything else. With a sandbox the setup also copies every skill there, read-only, so the
// model runs their scripts with `bash`. Without one, a skill that needs the computer is left out: one
// with `scripts/`, or one whose frontmatter says so, as `metadata: { mamilou-needs: computer }` (the spec's place for
// a client's own keys), for instructions that only run commands. A skill that says `mamilou-needs: apps` is listed only
// in a conversation that has the family's apps (`hasApps`), and loading it may bring tools into the conversation, as
// making an app brings the builder's (`brings`).

import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
	defineExtension,
	defineTool,
	type Extension,
	type PromptInput,
	section,
	type ToolExecutionApi,
} from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { parse } from "yaml";
import { fitsArchive } from "../../shared/tar-path.ts";

/** What the skills need of the app. */
export type SkillsNeeds = {
	/** Whether the assistant has a computer, with the skills' files on it: what the model reads says where they are. */
	computer: boolean;
	/** The folder of that computer the skills' files are in (`sandboxFiles`), each skill's in one of its name. */
	directory: string;
	/** Whether an agent has the family's apps, which a skill about them needs. The answer changes with the agent alone. */
	hasApps: (agent: Pick<PromptInput["agent"], "extensions">) => boolean;
	/** A text of a skill with the assistant's name in the place it leaves for it. */
	withAssistant: (text: string) => string;
	/**
	 * What loading a skill brings into conversation `api.conversationId`, as a line the model reads after its
	 * instructions, or `undefined` when it brings nothing. Loading it again brings nothing twice.
	 */
	brings: (skill: Pick<Skill, "name">, api: ToolExecutionApi) => Promise<string | undefined>;
};

/** A file as the setup copies it to the sandbox, by its path in the skills' folder there (`pdf/scripts/fill.py`). */
type CopiedFile = { path: string; bytes: Uint8Array; executable: boolean };

/** The tool that loads a skill. */
export const SKILL_TOOL = "skill";

const INSTRUCTIONS = "SKILL.md";

/** The spec's limits. */
const NAME_MAX = 64;
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DESCRIPTION_MAX = 1024;
const COMPATIBILITY_MAX = 500;

/** The `metadata` key where a skill lists what it needs from Mamilou, space-separated, and the needs it may list. */
const NEEDS_KEY = "mamilou-needs";
const NEEDS = new Set(["computer", "apps"]);

/** Kept in memory and sent to the sandbox when they change: a skill past these is left out. */
const FILE_BYTES_MAX = 1_000_000;
const SKILL_BYTES_MAX = 5_000_000;
/** All the skills together; past it, the skills that come later by name are left out. */
const SKILLS_BYTES_MAX = 20_000_000;

/** One file of a skill, by its path in the skill's folder (`scripts/fill.py`). `text` is unset for a binary file. */
type SkillFile = { path: string; bytes: Uint8Array; text?: string; executable: boolean };

export type Skill = {
	name: string;
	description: string;
	/** `SKILL.md` without its frontmatter. */
	instructions: string;
	/** Every file, `SKILL.md` included, sorted by path. */
	files: readonly SkillFile[];
	/** It has scripts, or says it runs commands: it is offered only with a sandbox. */
	needsComputer: boolean;
	/** It is about the family's apps: listed only in a conversation that has them. */
	needsApps: boolean;
};

/** A skill the loader refused, and why: the startup log says so, and the others still load. */
class InvalidSkill extends Error {}

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** The file's text, or `undefined` when it is not UTF-8 text. */
function textOf(bytes: Uint8Array): string | undefined {
	if (bytes.includes(0)) {
		return undefined;
	}
	try {
		return utf8.decode(bytes);
	} catch {
		return undefined;
	}
}

/**
 * Every file below `dir`, by its path from `root`. Dotfiles and Python caches are skipped; a link refuses the skill.
 */
async function walk(root: string, dir = ""): Promise<SkillFile[]> {
	const files: SkillFile[] = [];
	for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
		if (entry.name.startsWith(".") || entry.name === "__pycache__") {
			continue;
		}
		const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
		if (entry.isSymbolicLink()) {
			throw new InvalidSkill(`${path} is a link`);
		}
		if (entry.isDirectory()) {
			files.push(...(await walk(root, path)));
		} else if (entry.isFile()) {
			const stats = await lstat(join(root, path));
			if (stats.size > FILE_BYTES_MAX) {
				throw new InvalidSkill(`${path} is larger than ${FILE_BYTES_MAX} bytes`);
			}
			const bytes = new Uint8Array(await readFile(join(root, path)));
			files.push({ path, bytes, text: textOf(bytes), executable: (stats.mode & 0o111) !== 0 });
		}
	}
	return files;
}

/** `SKILL.md` split into its frontmatter, parsed, and the instructions after it. */
function splitFrontmatter(text: string): { frontmatter: unknown; instructions: string } {
	const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
	if (match === null) {
		throw new InvalidSkill(`${INSTRUCTIONS} does not start with a --- frontmatter block`);
	}
	try {
		return { frontmatter: parse(match[1] ?? ""), instructions: text.slice(match[0].length).trim() };
	} catch (error) {
		throw new InvalidSkill(`${INSTRUCTIONS} frontmatter is not YAML: ${(error as Error).message}`);
	}
}

/** What the skill says it needs, from `metadata`; a need Mamilou does not know refuses the skill, so a typo shows. */
function needsOf(metadata: unknown): Set<string> {
	if (metadata === undefined || metadata === null) {
		return new Set();
	}
	if (typeof metadata !== "object" || Array.isArray(metadata)) {
		throw new InvalidSkill("metadata must be a mapping");
	}
	const listed = (metadata as Record<string, unknown>)[NEEDS_KEY];
	if (listed === undefined) {
		return new Set();
	}
	if (typeof listed !== "string") {
		throw new InvalidSkill(`metadata ${NEEDS_KEY} must be a string, such as "computer"`);
	}
	const needs = new Set(listed.split(/\s+/).filter((need) => need !== ""));
	const unknown = [...needs].filter((need) => !NEEDS.has(need));
	if (unknown.length > 0) {
		throw new InvalidSkill(`metadata ${NEEDS_KEY} lists ${unknown.join(", ")}; Mamilou knows ${[...NEEDS].join(", ")}`);
	}
	return needs;
}

/** One skill, from its folder, held to the spec: its name is the folder's. Throws `InvalidSkill`. */
async function loadSkill(dir: string, folder: string): Promise<Skill> {
	const files = (await walk(join(dir, folder))).sort((a, b) => (a.path < b.path ? -1 : 1));
	const size = files.reduce((total, file) => total + file.bytes.length, 0);
	if (size > SKILL_BYTES_MAX) {
		throw new InvalidSkill(`its files are larger than ${SKILL_BYTES_MAX} bytes together`);
	}
	const unfit = files.find((file) => !fitsArchive(`${folder}/${file.path}`));
	if (unfit !== undefined) {
		throw new InvalidSkill(`${unfit.path}: a path or a name too long to copy to the sandbox`);
	}
	const text = files.find((file) => file.path === INSTRUCTIONS)?.text;
	if (text === undefined) {
		throw new InvalidSkill(`no ${INSTRUCTIONS}, or not UTF-8 text`);
	}
	const { frontmatter, instructions } = splitFrontmatter(text);
	if (typeof frontmatter !== "object" || frontmatter === null) {
		throw new InvalidSkill("the frontmatter is not a mapping");
	}
	const fields = frontmatter as Record<string, unknown>;
	const { name, description, compatibility, metadata } = fields;
	if (typeof name !== "string" || name.length > NAME_MAX || !NAME.test(name)) {
		throw new InvalidSkill(
			`name must be 1 to ${NAME_MAX} lowercase letters, digits and single hyphens, got ${JSON.stringify(name)}`,
		);
	}
	if (name !== folder) {
		throw new InvalidSkill(`name "${name}" is not its folder's name`);
	}
	if (typeof description !== "string" || description.trim() === "" || description.length > DESCRIPTION_MAX) {
		throw new InvalidSkill(`description must be 1 to ${DESCRIPTION_MAX} characters`);
	}
	if (compatibility !== undefined && (typeof compatibility !== "string" || compatibility.length > COMPATIBILITY_MAX)) {
		throw new InvalidSkill(`compatibility must be at most ${COMPATIBILITY_MAX} characters`);
	}
	const needs = needsOf(metadata);
	return {
		name,
		description: description.trim(),
		instructions,
		files,
		needsComputer: needs.has("computer") || files.some((file) => file.path.startsWith("scripts/")),
		needsApps: needs.has("apps"),
	};
}

/**
 * Every skill in `dir`, sorted by name. A folder that is not a valid skill is logged and left out, and so are the
 * skills past `budget` bytes in all; a missing `dir` is no skills at all. Names are unique, since each is its folder's.
 */
export async function loadSkills(
	dir: string,
	log: (line: string) => void = console.error,
	budget = SKILLS_BYTES_MAX,
): Promise<Skill[]> {
	let folders: string[];
	try {
		folders = (await readdir(dir, { withFileTypes: true }))
			.filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
			.map((entry) => entry.name)
			.sort();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return [];
		}
		throw error;
	}
	const skills: Skill[] = [];
	let total = 0;
	for (const folder of folders) {
		try {
			const skill = await loadSkill(dir, folder);
			const size = skill.files.reduce((sum, file) => sum + file.bytes.length, 0);
			if (total + size > budget) {
				throw new InvalidSkill(`the skills before it already take ${total} of the ${budget} bytes they may use`);
			}
			total += size;
			skills.push(skill);
		} catch (error) {
			if (!(error instanceof InvalidSkill)) {
				throw error;
			}
			log(`skill ${folder} left out: ${error.message}`);
		}
	}
	return skills;
}

/**
 * The skills a conversation is offered: the ones that need the computer (scripts, or `mamilou-needs: computer`) only
 * when there is a sandbox to run them.
 */
export function offeredSkills(skills: readonly Skill[], computer: boolean): Skill[] {
	return skills.filter((skill) => computer || !skill.needsComputer);
}

/** What the setup copies to the sandbox: every skill's files, under its name. */
export function sandboxFiles(skills: readonly Skill[]): CopiedFile[] {
	return skills.flatMap((skill) =>
		skill.files.map((file) => ({ path: `${skill.name}/${file.path}`, bytes: file.bytes, executable: file.executable })),
	);
}

/**
 * The file a `path` argument names: as written, without a leading `./` or the skill's own folder in `directory`, in any
 * case.
 */
function findFile(skill: Skill, path: string, directory: string): SkillFile | undefined {
	const place = `${directory}/${skill.name}/`;
	let wanted = path.trim().replace(/^(?:\.\/)+/, "");
	if (wanted.startsWith(place)) {
		wanted = wanted.slice(place.length);
	}
	const exact = skill.files.find((file) => file.path === wanted);
	if (exact !== undefined) {
		return exact;
	}
	const folded = skill.files.filter((file) => file.path.toLowerCase() === wanted.toLowerCase());
	return folded.length === 1 ? folded[0] : undefined;
}

/** How the section introduces the skills; the list follows. */
function guide({ computer, directory }: Pick<SkillsNeeds, "computer" | "directory">): string {
	return [
		`Skills hold instructions for particular kinds of tasks. When a task matches one of the descriptions below, call ${SKILL_TOOL} with its name before you start, and follow what it returns; a skill you loaded earlier in this conversation is still in it. Skip skills that do not fit the task.`,
		...(computer
			? [
					`Each skill's files are also on your computer, read-only, in ${directory}/<name>/: run its scripts from there by their full path, and write your own files in your directory.`,
				]
			: []),
	].join(" ");
}

/**
 * The `skills` section and the `skill` tool, for the skills a conversation is offered (`offeredSkills()`). The
 * section's text depends only on the skills and whether the conversation has the family's apps, so it stays the same
 * from one request to the next.
 */
export function skillsExtension(skills: readonly Skill[], needs: SkillsNeeds): Extension {
	const { computer, directory, hasApps, withAssistant, brings } = needs;
	/** The skills a conversation is offered: those about the family's apps only when it has them. */
	const offered = (apps: boolean) => (apps ? skills : skills.filter((skill) => !skill.needsApps));
	const listingOf = (listed: readonly Skill[]) =>
		[guide(needs), "", ...listed.map((skill) => `- ${skill.name}: ${withAssistant(skill.description)}`)].join("\n");
	// Written once each: whether the conversation has the family's apps is all that changes the list.
	const listings = { apps: listingOf(offered(true)), noApps: listingOf(offered(false)) };

	const load = defineTool({
		name: SKILL_TOOL,
		description: [
			"Load a skill's instructions, by its name from the skills section.",
			"Given a path too, return that file of the skill instead, such as a reference its instructions point to.",
		].join(" "),
		parameters: obj(
			{
				name: str({ description: "The skill's name, as the skills section lists it." }),
				path: opt(str({ description: "A file of the skill, relative to its folder, such as references/forms.md." })),
			},
			{ open: true },
		),
		// It only reads what the loader kept: running it again returns the same text, and brings nothing twice.
		replay: "safe",
		execute: async (args, api, context) => {
			const available = offered(hasApps(await api.agent(context)));
			const names = available.map((skill) => skill.name).join(", ");
			const skill = available.find((candidate) => candidate.name === args.name.trim());
			if (skill === undefined) {
				throw new Error(`There is no skill named "${args.name}". The skills are: ${names}.`);
			}
			const place = computer ? `${directory}/${skill.name}` : undefined;
			const others = skill.files.filter((file) => file.path !== INSTRUCTIONS).map((file) => file.path);
			const file = args.path === undefined ? undefined : findFile(skill, args.path, directory);
			if (args.path !== undefined && file === undefined) {
				throw new Error(`The ${skill.name} skill has no file ${args.path}. Its files: ${others.join(", ")}.`);
			}
			if (file !== undefined && file.path !== INSTRUCTIONS) {
				if (file.text === undefined) {
					throw new Error(
						place === undefined
							? `${file.path} is not a text file.`
							: `${file.path} is not a text file; it is at ${place}/${file.path} on your computer.`,
					);
				}
				return { output: [{ type: "text", text: file.path.endsWith(".md") ? withAssistant(file.text) : file.text }] };
			}
			const where = place === undefined ? "" : `, in ${place}/ on your computer`;
			const listed = others.length === 0 ? "" : ` Its other files: ${others.join(", ")}.`;
			const header = `The ${skill.name} skill${where}.${listed}`;
			const brought = await brings(skill, api);
			return {
				output: [
					{
						type: "text",
						text: [header, withAssistant(skill.instructions), ...(brought === undefined ? [] : [brought])].join("\n\n"),
					},
				],
			};
		},
	});

	return defineExtension({
		name: "skills",
		sections: [section("skills", (input) => (hasApps(input.agent) ? listings.apps : listings.noApps))],
		tools: [load],
	});
}
