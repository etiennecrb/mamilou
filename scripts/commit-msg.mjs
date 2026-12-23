// Checks commit messages against AGENTS.md's "Commits" section. The commit-msg hook gives it the message's file; CI
// gives it the commits a push adds, as --range BASE..HEAD and any other revisions for git log, such as ^OLD. Git's own
// merge, revert, fixup and squash messages pass.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const TYPES = ["feat", "fix", "docs", "test", "refactor", "chore"];
// AGENTS.md lists each with what it covers; each is also an `area:<scope>` label on issues.
const SCOPES = [
	"chat",
	"agent",
	"notes",
	"library",
	"schedules",
	"connectors",
	"apps",
	"sandbox",
	"skills",
	"auth",
	"ui",
	"website",
	"server",
];
const MAX = 72;

/** What is wrong with one message, as git stores it: empty when it keeps the rules. */
function problems(message) {
	const lines = message.split("\n").filter((line) => !line.startsWith("#"));
	const first = lines[0] ?? "";
	if (/^(Merge|Revert|fixup!|squash!|amend!) /.test(first)) {
		return [];
	}
	const found = [];
	const match = /^([a-z]+)(?:\(([^)]*)\))?: (.*)$/.exec(first);
	if (match === null) {
		found.push("the first line reads <type>(<scope>): <summary>, the scope optional");
	} else {
		const [, type = "", scope, summary = ""] = match;
		if (!TYPES.includes(type)) {
			found.push(`the type is one of ${TYPES.join(", ")}`);
		}
		if (scope !== undefined && !SCOPES.includes(scope)) {
			found.push(`the scope is one of ${SCOPES.join(", ")}, or none`);
		}
		if (!/^[a-z0-9`]/.test(summary)) {
			found.push("the summary starts in lower case");
		}
		if (summary.endsWith(".")) {
			found.push("the summary has no final period");
		}
	}
	if (first.length > MAX) {
		found.push(`the first line is at most ${MAX} characters, not ${first.length}`);
	}
	if ((lines[1] ?? "") !== "") {
		found.push("a blank line comes between the first line and the body");
	}
	return found;
}

function report(label, found) {
	console.error(`${label}\n${found.map((problem) => `- ${problem}`).join("\n")}`);
}

const [flag, value, ...more] = process.argv.slice(2);
let failed = false;
if (flag === "--range" && value !== undefined) {
	// Each commit as its hash, a NUL, its message and a NUL: a message can hold any other character.
	const log = execFileSync("git", ["log", "--format=%H%x00%B%x00", value, ...more], { encoding: "utf8" });
	const fields = log.split("\0");
	for (let index = 0; index + 1 < fields.length; index += 2) {
		const hash = (fields[index] ?? "").trim();
		const message = (fields[index + 1] ?? "").trimEnd();
		const found = problems(message);
		if (found.length > 0) {
			report(`${hash.slice(0, 12)} ${message.split("\n")[0]}`, found);
			failed = true;
		}
	}
} else if (flag !== undefined && flag !== "--range" && value === undefined) {
	const message = readFileSync(flag, "utf8");
	const found = problems(message);
	if (found.length > 0) {
		report(`commit message: ${message.split("\n")[0]}`, found);
		failed = true;
	}
} else {
	console.error("usage: commit-msg.mjs <message file> | --range <base>..<head> [<revision>...]");
	process.exit(2);
}
if (failed) {
	console.error('See AGENTS.md, "Commits".');
	process.exit(1);
}
