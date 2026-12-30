// The interface's copy, in both languages: each says the same thing with the same values, names the assistant as the
// family does, and French is written with its own marks.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isMessageKey, type MessageKey, messages, SOFTWARE_NAME } from "../src/i18n.ts";

const KEYS = Object.keys(messages.en) as MessageKey[];

/** The values a copy is filled with, by name, each once. */
const placeholders = (text: string) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name))].sort();

test("every copy takes the same values in both languages", () => {
	for (const key of KEYS) {
		assert.deepEqual(placeholders(messages.fr[key]), placeholders(messages.en[key]), key);
	}
});

test("no copy writes the assistant's name in, which the family may change", () => {
	for (const text of Object.values(messages).flatMap((copy) => Object.values(copy))) {
		assert.ok(!text.includes(SOFTWARE_NAME), text);
	}
});

test("wherever a private conversation opens to the family, the copy says that what the assistant read goes with it", () => {
	const opens = ["shareQuestion", "shareQuestionProject", "shareProjectQuestion", "familyProjectHint"] as const;
	for (const key of opens) {
		assert.match(
			messages.en[key],
			/That includes what \{assistant\} read to answer, such as .*note.* conversation/,
			key,
		);
		assert.match(
			messages.fr[key],
			/Cela comprend ce que \{assistant\} a lu pour répondre, comme .*notes? .*conversation/,
			key,
		);
	}
});

test("the French copy is written with typographic apostrophes", () => {
	for (const text of Object.values(messages.fr)) {
		assert.doesNotMatch(text, /'/);
	}
});

test("each refusal of a change gives the values that its sentence on the page quotes", () => {
	const src = join(import.meta.dirname, "../src");
	const said = new Set<string>();
	for (const name of readdirSync(src, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".ts"))) {
		const source = readFileSync(join(src, name), "utf8");
		for (const [, given = ""] of source.matchAll(/new (?:Note|Library|Routine|Fork)Error\(([\s\S]*?)\);\n/g)) {
			for (const [, key = ""] of given.matchAll(/"(\w+)"/g)) {
				if (isMessageKey(key)) {
					said.add(key);
					for (const value of placeholders(messages.en[key]).filter((value) => value !== "assistant")) {
						assert.match(given.slice(given.indexOf(`"${key}"`)), new RegExp(`[{,]\\s*${value}\\b`), `${name}: ${key}`);
					}
				}
			}
		}
	}
	for (const key of [
		"nameLong",
		"noteLong",
		"otherNamesManyRenamed",
		"noteLinkGone",
		"routinePromptLong",
		"forkBusy",
	]) {
		assert.ok(said.has(key), `${key} is among them`);
	}
});
