// An extension is ready to be a package of its own when it depends on no other and on nothing of the app, and when the
// app that uses it knows nothing of the shape of what it stores (`ARCHITECTURE.md`, under The code and this
// repository). `ties.json` has the ties still to cut: it only gets shorter.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { type Ties, tiesIn } from "./ties.ts";

const KNOWN: Ties = JSON.parse(readFileSync(join(import.meta.dirname, "ties.json"), "utf8"));

/** What `ties` has and `others` has not, a line each. */
const without = (ties: Ties, others: Ties) =>
	Object.entries(ties).flatMap(([module, all]) =>
		all.filter((to) => !others[module]?.includes(to)).map((to) => `${module} -> ${to}`),
	);

test("extensions and the app know no more of one another than they may, but for the ties still to cut", () => {
	const ties = tiesIn(resolve(import.meta.dirname, ".."));
	assert.deepEqual(
		without(ties, KNOWN),
		[],
		"new ties: pass an extension what it needs, and ask it for what it stores",
	);
	assert.deepEqual(without(KNOWN, ties), [], "ties that are gone: take them out of ties.json");
});

/** What a made-up module declares before it calls Pi Durable. */
const DEFINED = "declare const defineTool: any, defineDoc: any, defineDocFamily: any, defineEntry: any;";

/** The ties of a project with these modules, by their path in `src/`. */
function tiesOf(modules: Record<string, string>): Ties {
	const root = mkdtempSync(join(tmpdir(), "ties-"));
	try {
		writeFileSync(
			join(root, "tsconfig.json"),
			JSON.stringify({ compilerOptions: { allowImportingTsExtensions: true, noEmit: true }, include: ["src"] }),
		);
		for (const [path, text] of Object.entries(modules)) {
			mkdirSync(dirname(join(root, "src", path)), { recursive: true });
			writeFileSync(join(root, "src", path), text);
		}
		return tiesIn(root);
	} finally {
		rmSync(root, { recursive: true });
	}
}

test("every way to import another extension or the app is a tie, and the shared library and packages are none", () => {
	const ties = tiesOf({
		"config.ts": "export const config = 1;",
		"agent/tools.ts": "export type Tool = 1;",
		"shared/text.ts": 'export const text = 1; export * from "../extensions/notes/model.ts";',
		"extensions/notes/model.ts": 'export type Note = 1; export const note = 1; import "node:fs";',
		"extensions/notes/more.ts": 'import { note } from "./model.ts"; import { text } from "../../shared/text.ts";',
		"extensions/maps/value.ts": 'import { note } from "../notes/model.ts";',
		"extensions/maps/type.ts": 'import type { Note } from "../notes/model.ts";',
		"extensions/maps/inline.ts": 'export type Mine = import("../notes/model.ts").Note;',
		"extensions/maps/again.ts": 'export { note } from "../notes/model.ts";',
		"extensions/maps/effect.ts": 'import "../notes/model.ts";',
		"extensions/maps/later.ts": 'export const later = () => import("../notes/model.ts");',
		"extensions/maps/app.ts":
			'import { config } from "../../config.ts"; import type { Tool } from "../../agent/tools.ts";',
	});
	assert.deepEqual(ties, {
		"maps/again": ["notes/model"],
		"maps/app": ["agent/tools", "config"],
		"maps/effect": ["notes/model"],
		"maps/inline": ["notes/model"],
		"maps/later": ["notes/model"],
		"maps/type": ["notes/model"],
		"maps/value": ["notes/model"],
		"shared/text": ["notes/model"],
	});
});

test("naming another's tool, message or document is a tie without an import, in a text for the model too", () => {
	const ties = tiesOf({
		"extensions/notes/notes.ts": `${DEFINED}
			const EDIT = "note_edit";
			export const NOTE_OPEN_TOOL = "note_open";
			defineTool({ name: EDIT });
			defineTool({ name: "jot" });
			defineDoc({ kind: "notes.book" });
			export const mine = "note_edit, note_open and notes.book";`,
		"extensions/maps/code.ts": 'export const modes = { note_edit: 1, tools: ["note_open", "jot"] };',
		"extensions/maps/prompt.ts": "export const prompt = (x: string) => `Use $" + "{x} then note_edit, never jot.`;",
		"extensions/maps/reads.ts": 'export const kind = "notes.book";',
		"extensions/maps/other.ts": 'export const other = ["note_edited", "my_note_edit", "notes.bookmark", "jot down"];',
		"agent/removal.ts": `${DEFINED} defineDoc({ kind: "notes.removed" }); export const tool = "note_edit";`,
	});
	assert.deepEqual(ties, {
		"agent/removal": ["notes.removed"],
		"maps/code": ["jot", "note_edit", "note_open"],
		"maps/prompt": ["note_edit"],
		"maps/reads": ["notes.book"],
	});
});

test("the app reaches an extension's document by no way, nor names it", () => {
	const ties = tiesOf({
		"shared/stored.ts": "export const kept = 1;",
		"extensions/notes/notes.ts": `${DEFINED}
			export const KIND = "notes.book";
			export const Notes = defineDoc<{ all: string[] }>({ kind: KIND });
			export const Versions = defineDocFamily({ kind: "notes.versions" });
			export const Book = Notes;
			export const NOTES_KEPT_IN = [Notes.definition.kind];
			export const readNotes = (tx: any) => tx.doc(Notes);`,
		"extensions/notes/again.ts": 'export { Notes as Pages } from "./notes.ts"; export * from "./notes.ts";',
		"extensions/notes/more.ts": 'import { Notes } from "./notes.ts"; export const more = Notes;',
		"agent/import.ts": 'import { Notes } from "../extensions/notes/notes.ts";',
		"agent/renamed.ts": 'import { Notes as N, Versions } from "../extensions/notes/notes.ts";',
		"agent/whole.ts": 'import * as notes from "../extensions/notes/notes.ts"; export const doc = notes.Versions;',
		"agent/through.ts": 'import { Pages } from "../extensions/notes/again.ts";',
		"agent/star.ts": 'import { Versions } from "../extensions/notes/again.ts";',
		"agent/constant.ts": 'import { Book } from "../extensions/notes/notes.ts";',
		"agent/type.ts": 'export type Doc = typeof import("../extensions/notes/notes.ts").Notes;',
		"agent/later.ts": 'export const doc = import("../extensions/notes/notes.ts").then((all) => all.Notes);',
		"agent/again.ts": 'export { Notes as Kept } from "../extensions/notes/notes.ts";',
		"agent/stars.ts": 'export * from "../extensions/notes/notes.ts";',
		"ui/page.tsx": 'import { Kept } from "../agent/again.ts";',
		"server/route.ts": 'import { Versions } from "../agent/stars.ts";',
		"agent/kind.ts": 'export const kind = "notes.book";',
		"server/text.ts": "export const text = (x: string) => `$" + "{x} in notes.versions`;",
		"agent/fine.ts": `import { LiveDoc } from "@earendil-works/pi-durable";
			import { NOTES_KEPT_IN, readNotes } from "../extensions/notes/notes.ts";
			import { kept } from "../shared/stored.ts";
			const Notes = [LiveDoc.definition.kind, "pi.live", "notes.bookmark", kept, ...NOTES_KEPT_IN];
			export const fine = [Notes, readNotes];`,
		"agent/stored-names.ts": 'export const older = ["notes.book"];',
		"agent/stored-owners.ts": 'export const older = ["notes.versions"];',
	});
	assert.deepEqual(ties, {
		"agent/again": ["notes.book"],
		"agent/constant": ["notes.book"],
		"agent/import": ["notes.book"],
		"agent/kind": ["notes.book"],
		"agent/later": ["notes.book"],
		"agent/renamed": ["notes.book", "notes.versions"],
		"agent/star": ["notes.versions"],
		"agent/through": ["notes.book"],
		"agent/type": ["notes.book"],
		"agent/whole": ["notes.versions"],
		"server/route": ["notes.versions"],
		"server/text": ["notes.versions"],
		"ui/page": ["notes.book"],
	});
});
