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
const forms = (await import(new URL("../public/app/forms.js", import.meta.url).href)) as {
	unsaved(form: unknown): boolean;
};
const uploads = (await import(new URL("../public/app/uploads.js", import.meta.url).href)) as {
	sendFile(file: File, ended: (request: { status: number }, unread: boolean) => void): void;
};

/** The page's modules whose source has `pattern`. */
function modulesWith(pattern: RegExp): string[] {
	const dir = join(PUBLIC_DIR, "app");
	return readdirSync(dir).filter((name) => pattern.test(readFileSync(join(dir, name), "utf8")));
}

/** A toast the page shows: `isConnected` until it closes. */
type Toast = { title: string; category: string; duration: number; isConnected: boolean; close(): void };

/** A line of the page that says why something was refused, as connection.js uses one. */
type Line = { textContent: string; hidden: boolean; matches(): boolean; scrollIntoView(): void };

/**
 * connection.js, alone on a page of nothing but its toasts and `lines`, by id, with the toasts it shows, what it has a
 * screen reader say and `wait`, which has all it waits for pass. What it imports of the page's requests and forms is
 * theirs; `forgetOthers` is called when it has the other pages forgotten.
 */
function connectionPage({
	lines = {},
	forgetOthers = () => {},
}: {
	lines?: Record<string, Line>;
	forgetOthers?: () => void;
} = {}) {
	const shown: Toast[] = [];
	const announced: string[] = [];
	const toast = ({ title, category, duration }: { title: string; category: string; duration: number }) => {
		const one = {
			title,
			category,
			duration,
			isConnected: true,
			getAttribute: () => null,
			close: () => {
				one.isConnected = false;
			},
		};
		shown.push(one);
		return one;
	};
	const kinds = ["offline", "unreachable", "stale", "gone", "signedOut", "failed", "lost", "refused"];
	const dataset = Object.fromEntries(
		kinds.flatMap((kind) => [
			[`${kind}Title`, kind],
			[`${kind}Reason`, `${kind}: why`],
		]),
	);
	const document = Object.assign(new EventTarget(), {
		visibilityState: "visible",
		body: { dataset: {} },
		dataset: {} as Record<string, string>,
		getElementById: (id: string) => (id === "toaster" ? { dataset, toast } : (lines[id] ?? null)),
		contains: (element: { gone?: boolean }) => element.gone !== true,
	});
	const nothing = () => {};
	const timers = new Map<number, () => void>();
	let timer = 0;
	const page = createContext({
		document,
		navigator: { onLine: true },
		location: { assign: nothing },
		addEventListener: nothing,
		setTimeout: (run: () => void) => {
			timers.set(++timer, run);
			return timer;
		},
		clearTimeout: (id: number) => timers.delete(id),
		...requests,
		...forms,
		announce: (words: string) => announced.push(words),
		view: () => document,
		forgetOthers,
		reconnect: nothing,
		syncTitle: nothing,
		syncThreads: nothing,
		followNew: nothing,
	});
	const source = readFileSync(join(PUBLIC_DIR, "app/connection.js"), "utf8");
	runInContext(`"use strict";${source.replace(/^import [^;]+;$|^export /gm, "")}`, page);
	const wait = () => {
		for (const [id, run] of [...timers]) {
			timers.delete(id);
			run();
		}
	};
	return { page, document, shown, announced, wait };
}

/**
 * A request of the page that fails, by its status, or is answered; its stream that goes down, by the status it got in a
 * list, or opens; time that passes; the last toast put away; an answer that sends the reader to another page; or one
 * that sends them home, for its page is gone.
 */
type Happens = number | "answered" | [number?] | "opens" | "later" | "put away" | "sent on" | "sent home";

/**
 * Has `elt` make a request of htmx's on the page of `document`, which ends with `status`, 0 when nothing came back,
 * `body` and `headers`. What it came to is heard from the request alone: `elt` may be off the page by then, and what
 * htmx says of it there, nobody hears.
 */
function ends({
	document,
	elt,
	status,
	body = "",
	headers = {},
}: {
	document: EventTarget;
	elt: object;
	status: number;
	body?: string;
	headers?: Record<string, string>;
}) {
	const getResponseHeader = (name: string) => headers[name] ?? null;
	const xhr = Object.assign(new EventTarget(), { status, responseText: body, getResponseHeader });
	for (const type of ["htmx:beforeRequest", "htmx:beforeSend"]) {
		document.dispatchEvent(new CustomEvent(type, { detail: { elt, xhr } }));
	}
	xhr.dispatchEvent(new Event(status === 0 ? "error" : "load"));
}

/**
 * The toasts that connection.js shows, by the name of their words, as each thing of `round` happens in turn, then how
 * many are still there. `forgetOthers` is called when it has the other pages forgotten.
 */
function toastsOf(round: readonly Happens[], forgetOthers?: () => void): (string | number)[] {
	const { page, document, shown, wait } = connectionPage(forgetOthers && { forgetOthers });
	const fire = (type: string, detail = {}) => document.dispatchEvent(new CustomEvent(type, { detail }));
	const happens = {
		answered: () => ends({ document, elt: { dataset: {} }, status: 200 }),
		opens: () => fire("live:open"),
		later: wait,
		"put away": () => shown.at(-1)?.close(),
		"sent on": () => {
			document.dataset.over = "/";
		},
		"sent home": () => {
			fire("page-gone");
			happens["sent on"]();
		},
	};
	for (const what of round) {
		if (typeof what === "string") {
			happens[what]();
		} else if (Array.isArray(what)) {
			fire("live:down", { status: what[0] });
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
		[[403, 404, 409, 424], [0], "a refusal is said by who asked, or where they did, as is a service behind her down"],
		[[[403]], ["signedOut", 1], "a stream refused has the page sign in again"],
	];
	for (const [round, shown, why] of rounds) {
		assert.deepEqual(toastsOf(round), shown, why);
	}
});

test("a stream that goes down says so after a while, and what is wrong: nothing answers, or the page is no longer current", () => {
	const rounds: [Happens[], (string | number)[], string][] = [
		[[[]], [0], "at once, as a server restarts, nothing is said"],
		[[[], "opens", "later"], [0], "nor of a stream that opened again meanwhile"],
		[[[], "later"], ["unreachable", 1], "one that nothing answers has Mamilou out of reach"],
		[[[502], "later", "answered"], ["unreachable", 0], "until something of hers answers"],
		[[[500], "later"], ["stale", 1], "one answered with an error does not: she answers"],
		[[[429], "later", "answered"], ["stale", 1], "what else she answers says nothing of it"],
		[[[500], "later", "opens"], ["stale", 0], "only the stream does, as it opens"],
		[[[500], "later", [500], "later"], ["stale", 1], "one toast is enough, however often it tries again"],
		[[[500], "later", 502, [500], "later"], ["stale", "unreachable", 1], "a request that nothing answers is worse"],
		[[[500], "later", 401], ["stale", "signedOut", 1], "and so is a sign-in that ended"],
		[[[404]], ["gone", 1], "what the page shows was deleted: it says so as it goes"],
		[["sent on", [404]], [0], "but not to who deleted it, whose answer sends them on"],
		[["sent home", [404]], ["gone", 1], "and once to who changed something of it meanwhile"],
	];
	for (const [round, shown, why] of rounds) {
		assert.deepEqual(toastsOf(round), shown, why);
	}
});

test("a failure said while nobody looks at the page stays until its reader puts it away", () => {
	const { page, document, shown } = connectionPage();
	page.requestFailed(500);
	document.visibilityState = "hidden";
	page.requestFailed(500);
	assert.deepEqual(
		shown.map(({ duration }) => duration),
		[8000, -1],
	);
});

test("what a reader asked for as their network wakes is said to be lost, though nothing says yet that Mamilou is away", () => {
	const { document, shown, wait } = connectionPage();
	const show = (state: string) => {
		document.visibilityState = state;
		document.dispatchEvent(new Event("visibilitychange"));
	};
	const asked = { document, elt: { dataset: {} } };
	const quiet = { document, elt: { dataset: { refusal: "" } } };
	show("hidden");
	ends({ ...asked, status: 0 });
	show("visible");
	ends({ ...asked, status: 0 });
	ends({ ...quiet, status: 0 });
	assert.deepEqual(
		shown.map(({ title, duration }) => [title, duration]),
		[
			["lost", -1],
			["lost", 8000],
		],
		"but for one whose module says it, or nobody asked for",
	);
	wait();
	ends({ ...asked, status: 0 });
	assert.equal(shown.at(-1)?.title, "unreachable", "and once the wait is over, she is out of reach");
});

test("an answer of Mamilou's says why it refused, even to a browser that takes the device for offline", () => {
	const { page, document, shown } = connectionPage();
	page.navigator.onLine = false;
	const asked = { document, elt: { dataset: {} } };
	ends({ ...asked, status: 409, body: "It is archived.", headers: { "App-Reason": "1" } });
	ends({ ...asked, status: 0 });
	assert.deepEqual(
		shown.map(({ title }) => title),
		["It is archived.", "offline"],
	);
});

/**
 * What sent a request of htmx's: the line it names (`data-refusal`), whether it is `gone` from the page since, and
 * whether the dialog that line is in was `closed`.
 */
type Sender = { refusal?: string; gone?: boolean; closed?: boolean };

/**
 * What a reader sees, and hears, of a request that `sender` made and that was answered `status` with `body`, a page
 * whose line named "line" is there: its toasts, that line unless it is hidden, and what is said aloud.
 */
function saidOf(
	status: number,
	body: string,
	{ refusal, gone = false, closed = false }: Sender,
	headers: Record<string, string> = {},
) {
	const line = {
		textContent: "",
		hidden: true,
		matches: () => false,
		closest: () => (closed ? {} : null),
		scrollIntoView: () => {},
	};
	const { document, shown, announced } = connectionPage({ lines: { line } });
	const elt = { dataset: refusal === undefined ? {} : { refusal }, gone, matches: () => false };
	ends({ document, elt, status, body, headers });
	const said = {
		toasts: shown.map(({ title, category }) => `${category}: ${title}`),
		line: line.hidden ? "" : line.textContent,
		announced,
	};
	document.dispatchEvent(new CustomEvent("htmx:beforeRequest", { detail: { elt } }));
	assert.equal(line.hidden, true, "asked again, the line goes until the answer");
	return said;
}

test("a request refused says why, once: on the line that what sent it names, or in a toast", () => {
	const marked = { "App-Reason": "1" };
	const words = "This is no longer there.";
	const rounds: [Parameters<typeof saidOf>, Partial<ReturnType<typeof saidOf>>, string][] = [
		[[404, words, {}, marked], { toasts: [`error: ${words}`] }, "a control with no line of its own has a toast say it"],
		[
			[409, words, {}, { ...marked, "Limit-Reached": "person" }],
			{ toasts: [`warning: ${words}`] },
			"a limit is no error, and shows in its amber",
		],
		[
			[409, words, { refusal: "line" }, marked],
			{ line: words, announced: [words] },
			"one that names a line shows it there",
		],
		[[409, words, { refusal: "" }, marked], {}, "the composer and a library say theirs themselves"],
		[
			[409, words, { refusal: "", gone: true }, marked],
			{ toasts: [`error: ${words}`] },
			"unless the reader went from their page meanwhile, or an update took it away",
		],
		[
			[409, words, { refusal: "elsewhere" }, marked],
			{ toasts: [`error: ${words}`] },
			"or the line is gone from the page",
		],
		[
			[409, words, { refusal: "line", closed: true }, marked],
			{ toasts: [`error: ${words}`] },
			"or in a dialog closed before the answer",
		],
	];
	for (const [asked, expected, why] of rounds) {
		assert.deepEqual(saidOf(...asked), { toasts: [], line: "", announced: [], ...expected }, why);
	}
});

test("an answer that is not marked as the app's words is never shown: the page says what its status means", () => {
	const page = "<!DOCTYPE html><html><head><title>Bad gateway</title></head></html>";
	const named = { refusal: "line" };
	for (const [status, title, category] of [
		[403, "refused", "error"],
		[413, "refused", "error"],
		[429, "refused", "error"],
		[500, "failed", "error"],
		[0, "unreachable", "warning"],
		[502, "unreachable", "warning"],
		[525, "unreachable", "warning"],
		[526, "unreachable", "warning"],
		[401, "signedOut", "warning"],
	] as const) {
		assert.deepEqual(
			saidOf(status, page, {}),
			{ toasts: [`${category}: ${title}`], line: "", announced: [] },
			`${status}: a toast, once`,
		);
		const onLine = saidOf(status, page, named);
		const refused = title === "refused";
		assert.deepEqual(onLine.toasts, refused ? [] : [`${category}: ${title}`], `${status}: the line is for a refusal`);
		assert.equal(onLine.line, refused ? "refused: why" : "", `${status}: in the page's words`);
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
	const senders = modulesWith(
		/\b(?:fetch|sendBeacon|getDocument)\(|new (?:XMLHttpRequest|EventSource|WebSocket)\b|"htmx:configRequest"/,
	);
	assert.deepEqual(senders, ["navigate.js", "pdf.js", "requests.js", "uploads.js"]);
	assert.deepEqual(modulesWith(/^(?!import).*\bFROM_SCRIPT\b/m), senders);
});

test("a failed answer is read only for the words it marks as the reader's, in one module", () => {
	// The others read an answer that came as asked: a dictation, a page, a preview, and a file's chip, known by its markup.
	assert.deepEqual(modulesWith(/\.responseText\b|\.text\(\)/), [
		"dictation.js",
		"navigate.js",
		"panel.js",
		"requests.js",
		"uploads.js",
	]);
});

test("an upload that gets no answer says whether the browser could not read its file, as it cannot a folder", async (t) => {
	/** Whether an upload of `file` that ends with `status` is said to have found it unreadable. */
	const unreadOf = (file: File, status: number) => {
		class Upload extends EventTarget {
			status = status;
			open() {}
			setRequestHeader() {}
			send() {
				this.dispatchEvent(new Event("loadend"));
			}
		}
		Object.assign(globalThis, { XMLHttpRequest: Upload });
		t.after(() => Reflect.deleteProperty(globalThis, "XMLHttpRequest"));
		return new Promise<boolean>((resolve) => uploads.sendFile(file, (_, unread) => resolve(unread)));
	};
	const file = new File(["words"], "note.txt");
	const empty = new File([], "empty.txt");
	const folder = Object.assign(new File([], "Photos"), {
		stream: () => new ReadableStream({ start: (reading) => reading.error(new DOMException("", "NotFoundError")) }),
	});
	assert.deepEqual(
		await Promise.all([unreadOf(file, 0), unreadOf(empty, 0)]),
		[false, false],
		"the connection was lost",
	);
	assert.equal(await unreadOf(folder, 0), true);
	assert.equal(await unreadOf(folder, 502), false, "an answer says what went wrong itself");
});

test("a live update waits on a form always there only while a field differs from what the server sent or it shows a refusal", async () => {
	type Field = { type: string; value?: string; defaultValue?: string; checked?: boolean; defaultChecked?: boolean };
	type Option = { selected: boolean; defaultSelected: boolean };
	const { unsaved } = forms;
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
