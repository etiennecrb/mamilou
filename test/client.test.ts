// The page's modules (public/app/), which no other test loads: Node's own module linker reads them as a browser does, so
// a misspelt import, an export another module no longer has, or a syntax error fails here rather than stopping every
// script on the page. What one decides without the page, as whether a form is unsaved, runs here on fakes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { PUBLIC_DIR } from "../src/server/assets.ts";

/** Links every module of `dir` from main.js, without running any: what is linked, or why it cannot be. */
const LINK = `
import { readdirSync, readFileSync } from "node:fs";
import { SourceTextModule } from "node:vm";
const dir = process.argv[1];
const modules = new Map();
for (const name of readdirSync(dir).filter((name) => name.endsWith(".js"))) {
	modules.set(name, new SourceTextModule(readFileSync(dir + "/" + name, "utf8"), { identifier: name }));
}
await modules.get("main.js").link((specifier, referencing) => {
	const target = specifier.startsWith("./") ? modules.get(specifier.slice(2)) : undefined;
	if (target === undefined) {
		throw new Error(referencing.identifier + " imports " + specifier + ", which is not a module of the folder");
	}
	return target;
});
console.log(JSON.stringify([...modules].map(([name, module]) => [name, module.status])));
`;

test("the page's modules link from main.js: each import names an export of a module in the folder", () => {
	const linked = spawnSync(
		process.execPath,
		["--experimental-vm-modules", "--no-warnings", "--input-type=module", "-e", LINK, join(PUBLIC_DIR, "app")],
		{ encoding: "utf8" },
	);
	assert.equal(linked.status, 0, linked.stderr);
	const statuses = new Map<string, string>(JSON.parse(linked.stdout));
	assert.ok(statuses.size >= 2, "the folder holds the page's modules");
	// main.js imports every module, so none is left out of the page.
	for (const [name, status] of statuses) {
		assert.equal(status, "linked", `${name} is not reached from main.js`);
	}
});

test("a live update waits on a form always there only while a field differs from what the server sent or it shows a refusal", async () => {
	type Field = { type: string; value?: string; defaultValue?: string; checked?: boolean; defaultChecked?: boolean };
	type Option = { selected: boolean; defaultSelected: boolean };
	const { unsaved } = (await import(new URL("../public/app/forms.js", import.meta.url).href)) as {
		unsaved(form: unknown): boolean;
	};
	/**
	 * A form of `fields` and of the `options` of its lists, showing a refusal when `refused`, at a field marked invalid
	 * or in an alert that is not hidden, as the page has it.
	 */
	const form = (
		fields: Field[],
		{ options = [], refused = false }: { options?: Option[]; refused?: boolean } = {},
	) => ({
		querySelector: (selector: string) =>
			selector === '[aria-invalid="true"], [role="alert"]:not([hidden])' && refused ? {} : null,
		querySelectorAll: (selector: string) => ({ "input, textarea": fields, option: options })[selector] ?? [],
	});
	const sent = { type: "text", value: "5.00", defaultValue: "5.00" };
	const box = { type: "checkbox", checked: true, defaultChecked: true };
	const picked = { selected: true, defaultSelected: true };
	const left = { selected: false, defaultSelected: false };
	const options = [picked, left];
	assert.equal(unsaved(form([sent, box], { options })), false, "as the server sent it, the update comes in");
	assert.equal(unsaved(form([sent, { ...sent, value: "7" }])), true, "a field typed in holds it back");
	assert.equal(unsaved(form([sent, { ...box, checked: false }])), true, "a box ticked off holds it back");
	assert.equal(
		unsaved(form([sent, box], { options: options.map((option) => ({ ...option, selected: !option.selected })) })),
		true,
		"another choice in a list holds it back",
	);
	assert.equal(
		unsaved(form([sent, box], { refused: true })),
		true,
		"a refusal shown holds it back, its typed values with it",
	);
});
