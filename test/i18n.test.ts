// The interface's copy, in both languages: each says the same thing with the same values, names the assistant as the
// family does, and French is written with its own marks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type MessageKey, messages, SOFTWARE_NAME } from "../src/i18n.ts";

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

test("the French copy is written with typographic apostrophes", () => {
	for (const text of Object.values(messages.fr)) {
		assert.doesNotMatch(text, /'/);
	}
});
