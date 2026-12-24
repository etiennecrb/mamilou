// Everything stored is named after the extension that owns it, read from the source (`names.ts`).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { type Names, namesIn } from "./names.ts";

/** What `names` stores under a name that does not start with one of its extensions', with where it is written. */
function strays({ extensions, documents, messages, tasks }: Names): string[] {
	return [documents, messages, tasks].flatMap((sort) =>
		[...sort]
			.filter(([name]) => {
				const [owner = "", ...rest] = name.split(".");
				return !(extensions.has(owner) && rest.length === 1 && rest[0] !== "");
			})
			.map(([name, places]) => `${name} at ${places.join(", ")}`),
	);
}

test("every document, message and task the app stores is named after an extension defined in the code", () => {
	const names = namesIn(resolve(import.meta.dirname, ".."));
	assert.deepEqual(strays(names), []);
	for (const sort of [names.extensions, names.documents, names.tasks]) {
		assert.ok(sort.size > 0);
		for (const [name, places] of sort) {
			assert.equal(places.length, 1, `${name} is defined at ${places.join(" and ")}`);
		}
	}
	assert.ok(names.messages.has("conversations.message"));
});

/** The names in a project of one module, `source`. */
function namesOf(source: string): Names {
	const root = mkdtempSync(join(tmpdir(), "names-"));
	try {
		mkdirSync(join(root, "src"));
		writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ include: ["src"] }));
		writeFileSync(join(root, "src", "module.ts"), source);
		return namesIn(root);
	} finally {
		rmSync(root, { recursive: true });
	}
}

test("a name no extension owns is found, a message's however it is written", () => {
	const names = namesOf(`
		declare const defineExtension: any, defineDoc: any, defineDocFamily: any, defineTask: any;
		declare const defineEntry: any, tx: any, rest: any;
		defineExtension({ name: "notes" });
		defineDoc({ kind: "notes.notebook" });
		defineDocFamily({ kind: "app.versions" });
		defineTask({ name: "note.clock" });
		const KEPT = "notes.kept";
		const SENT = "app.sent";
		const HELD = "app.held";
		tx.appendEntry(1, { kind: KEPT, data: {} });
		tx.submit({ type: "input", entry: { kind: SENT, data: {} } });
		const draft = { kind: HELD, data: {} };
		tx.submit({ type: "input", entry: draft });
		tx.appendEntry(1, { kind: "app.spread", ...rest });
		tx.appendEntry(1, { kind: "app.bare" });
		defineEntry("app.declared");
		const copied = { kind: tx.entry.kind, data: {} };
		const shape = { kind: "circle", radius: 1 };
	`);
	assert.deepEqual(
		strays(names).map((stray) => stray.split(" ")[0]),
		["app.versions", "app.sent", "app.held", "app.spread", "app.bare", "app.declared", "note.clock"],
	);
	assert.ok(names.messages.has("notes.kept"));
	assert.ok(!names.messages.has("circle"));
});

test("a name that cannot be read is refused, never passed over", () => {
	const message = "declare const kindOf: () => string; const draft = { kind: kindOf(), data: {} };";
	assert.throws(() => namesOf(message), /a name of messages cannot be read at src\/module\.ts:1/);
	const document = "declare const defineDoc: any, options: any; defineDoc(options);";
	assert.throws(() => namesOf(document), /a name of documents cannot be read/);
});
