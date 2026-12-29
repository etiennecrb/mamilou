// The page's modules (public/app/), which no other test loads: Node's own module linker reads them as a browser does,
// so a misspelt import, an export another module no longer has, or a syntax error fails here rather than stopping every
// script on the page. What one decides without the page, as whether a form is unsaved, runs here on fakes, and so does
// connection.js, on a page that has nothing but its toasts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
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

const requests = (await import(new URL("../public/app/requests.js", import.meta.url).href)) as {
	FROM_SCRIPT: Record<string, string>;
	request(address: string, init?: RequestInit): Promise<Response>;
};

/** A request of the page that fails, by its status, its stream refused, by that in a list, or the last toast put away. */
type Happens = number | [number] | "put away";

/**
 * The toasts that connection.js shows, by the name of their words, as each thing of `round` happens in turn, then how
 * many are still there. It runs alone, on a page of nothing but toasts, and only the statuses it imports are the page's:
 * `forgetOthers` is called when it has the other pages forgotten.
 */
function toastsOf(round: readonly Happens[], forgetOthers = () => {}): (string | number)[] {
	const shown: { title: string; isConnected: boolean; close(): void }[] = [];
	const toast = ({ title }: { title: string }) => {
		const one = {
			title,
			isConnected: true,
			getAttribute: () => null,
			close: () => {
				one.isConnected = false;
			},
		};
		shown.push(one);
		return one;
	};
	const kinds = ["offline", "unreachable", "signedOut", "failed"];
	const dataset = Object.fromEntries(kinds.map((kind) => [`${kind}Title`, kind]));
	const document = Object.assign(new EventTarget(), {
		visibilityState: "visible",
		body: { dataset: {} },
		getElementById: () => ({ dataset, toast }),
	});
	const nothing = () => {};
	const page = createContext({
		document,
		navigator: { onLine: true },
		addEventListener: nothing,
		setTimeout: nothing,
		clearTimeout: nothing,
		...requests,
		view: () => document,
		forgetOthers,
		reconnect: nothing,
		syncTitle: nothing,
		syncThreads: nothing,
		followNew: nothing,
	});
	const source = readFileSync(join(PUBLIC_DIR, "app/connection.js"), "utf8");
	runInContext(`"use strict";${source.replace(/^import [^;]+;$|^export /gm, "")}`, page);
	for (const what of round) {
		if (what === "put away") {
			shown.at(-1)?.close();
		} else if (Array.isArray(what)) {
			document.dispatchEvent(new CustomEvent("live:down", { detail: { status: what[0] } }));
		} else {
			page.requestFailed(what);
		}
	}
	return [...shown.map(({ title }) => title), shown.filter(({ isConnected }) => isConnected).length];
}

test("a request answered 401 has the page say that the sign-in ended, once, and nothing else says why", () => {
	const rounds: [Happens[], (string | number)[], string][] = [
		[[401], ["signedOut", 1], "a 401 is a sign-in that ended"],
		[[401, 401, [401], 401], ["signedOut", 1], "one toast is enough, whatever fails next"],
		[[401, 0, 502], ["signedOut", 1], "what gets no answer then changes nothing of it"],
		[[0, 401], ["unreachable", "signedOut", 1], "it takes the place of the one that blamed the connection"],
		[[[401], "put away", [401]], ["signedOut", 0], "put away, it stays so while the stream tries again"],
		[[401, "put away", 401], ["signedOut", "signedOut", 1], "but not when the reader asks for something again"],
		[[401, "put away", 0], ["signedOut", "signedOut", 1], "nor when a proxy sends that elsewhere"],
		[
			[401, "put away", 502, 401],
			["signedOut", "unreachable", "signedOut", 1],
			"a gateway's error is news, and so is a 401 after it",
		],
		[[0], ["unreachable", 1], "no answer is Mamilou's to come back"],
		[[502, 503, 504], ["unreachable", 1], "and so is a gateway's"],
		[[500], ["failed", 1], "her own error is one"],
		[[403, 404, 409, 424], [0], "her refusals are said where they belong, as is the failure of a service behind her"],
		[[[403]], ["signedOut", 1], "a stream refused has the page sign in again"],
	];
	for (const [round, shown, why] of rounds) {
		assert.deepEqual(toastsOf(round), shown, why);
	}
});

test("the pages kept at hand are forgotten once the sign-in ended, whatever says so, and only then", (t) => {
	const forgets = (happens: Happens): boolean => {
		const forgetOthers = t.mock.fn();
		toastsOf([happens], forgetOthers);
		return forgetOthers.mock.callCount() > 0;
	};
	const ended: Happens[] = [401, [401], [403]];
	const others: Happens[] = [0, 403, 404, 500, 502, [0], [502]];
	assert.deepEqual([...ended, ...others].filter(forgets), ended);
});

test("every request of the page says that a script makes it, so that Cloudflare Access answers it 401", async (t) => {
	const { FROM_SCRIPT, request } = requests;
	assert.deepEqual(FROM_SCRIPT, { "X-Requested-With": "XMLHttpRequest" });
	const asked = t.mock.method(globalThis, "fetch", async () => new Response());
	await request("/files");
	await request("/push/test", { method: "POST", headers: { "HX-Request": "true" } });
	assert.deepEqual(
		asked.mock.calls.map(({ arguments: args }) => args),
		[
			["/files", { headers: FROM_SCRIPT }],
			["/push/test", { method: "POST", headers: { ...FROM_SCRIPT, "HX-Request": "true" } }],
		],
	);
	// Whatever else sends one names the header itself: htmx (navigate.js), an upload and PDF.js.
	const dir = join(PUBLIC_DIR, "app");
	const having = (pattern: RegExp) =>
		readdirSync(dir).filter((name) => pattern.test(readFileSync(join(dir, name), "utf8")));
	const senders = having(
		/\b(?:fetch|sendBeacon|getDocument)\(|new (?:XMLHttpRequest|EventSource|WebSocket)\b|"htmx:configRequest"/,
	);
	assert.deepEqual(senders, ["navigate.js", "pdf.js", "requests.js", "uploads.js"]);
	assert.deepEqual(having(/^(?!import).*\bFROM_SCRIPT\b/m), senders);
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
