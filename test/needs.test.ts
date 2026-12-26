// What an extension needs is one type of its own, and the compiler checks all of what the app gives it (`ARCHITECTURE.md`,
// under The code and this repository): nothing optional, which would hide what was left out, and no cast.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { looseNeeds } from "./needs.ts";

test("the compiler checks all of what the app gives each extension", () => {
	assert.deepEqual(looseNeeds(resolve(import.meta.dirname, "..")), []);
});

test("what is optional, a method, any or a cast is found, and what may be undefined is not", () => {
	const root = mkdtempSync(join(tmpdir(), "needs-"));
	const modules = {
		"extensions/maps/maps.ts": `export type MapsNeeds = {
			key: string | undefined;
			find: (place: string, near?: string) => Promise<void>;
		};`,
		"extensions/notes/notes.ts": `type Rest = { mayBeLeftOut?: string };
			export type NotesNeeds = { name?: string; read(id: number): void; deep: { at?: number }; some: Partial<Rest> };`,
		"extensions/notes/more.ts": "export type MoreNeeds = { all: any };",
		"agent/app.ts": `import type { MapsNeeds } from "../extensions/maps/maps.ts";
			export const needs = {} as MapsNeeds;
			export const list = ["maps"] as const;
			export const loose = "maps" as never;`,
	};
	try {
		writeFileSync(
			join(root, "tsconfig.json"),
			JSON.stringify({ compilerOptions: { allowImportingTsExtensions: true, noEmit: true }, include: ["src"] }),
		);
		for (const [path, text] of Object.entries(modules)) {
			mkdirSync(dirname(join(root, "src", path)), { recursive: true });
			writeFileSync(join(root, "src", path), text);
		}
		const faults = looseNeeds(root);
		assert.deepEqual(
			faults.filter((fault) => !fault.includes("a second one")),
			[
				"agent/app.ts: a cast to MapsNeeds",
				"agent/app.ts: a cast to never",
				"extensions/notes/more.ts: MoreNeeds: all: any is any",
				"extensions/notes/notes.ts: NotesNeeds: Partial<Rest> is loose",
				"extensions/notes/notes.ts: NotesNeeds: at is optional: say `| undefined`",
				"extensions/notes/notes.ts: NotesNeeds: name is optional: say `| undefined`",
				"extensions/notes/notes.ts: NotesNeeds: read is a method: make it a property that holds a function",
			],
		);
		// Which of the two is the second depends on the order the files are read in.
		assert.equal(faults.filter((fault) => fault.includes("is a second one beside")).length, 1);
	} finally {
		rmSync(root, { recursive: true });
	}
});
