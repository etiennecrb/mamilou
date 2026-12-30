// The page's modules in real browsers: starts a faux-model instance of the built app (dist/) on a fresh data dir and a
// free port, seeds it through its pages (a conversation with a file, a list, an approved routine, a project, an app of
// the person's own shared with the family from the Apps page once its dialog asked, and a list and a long conversation
// for each context below), then in each engine named (chromium, webkit; both by default), at desktop and phone width
// and on an emulated phone, each in a context of its own and the three at once, loads every page and fails on any page
// error, console error or failed request, and tries what the modules do: the shortcut hint, what Escape closes and
// where the focus goes, what a press opens and closes, links in new tabs, a draft kept, the settings dialog, the
// search, a file in the viewer, a question answered, by a tap and by number keys, three renames at once, a list ticked
// while someone else changes it, forms kept as the page is drawn around them, the archive a page's search opened, a
// document refused, what is said of a change that is refused, a card's answers kept as the transcript is drawn again, a
// note's change undone from its chip, what rises into place on a send, a message shown as it leaves on a slow network
// and put back when it fails, a page shown again after a while, which catches up and stays as its reader left it, the
// draft page the browser kept, which starts again, what goes on and what waits as the reader goes from page to page, a
// long conversation that opens on its last words, a menu as a popover or, on a touch screen, a sheet, the composer's
// model picker, an answer's actions with its timing, as buttons on a wide screen and as a menu on a phone, and a
// message's editor, opened from its menu by a long press on a touch screen, and kept while an answer runs; the home
// composer's text at the left; and, on a phone, the composer's pill on one line beside an answer's Stop, an answer's
// button tapped while the composer is open, the sidebar its own button closes, the focus's ring after a key and not
// after a touch, what Back closes, the sidebar a deleted thread leaves open, a conversation with long content that
// slides nothing sideways, and no toast as a page comes back to the foreground while its stream reconnects; and a
// person removed from the family once their address was typed, in a dialog whose list shows when more is below, and the
// notice that says so, which a finger pushes up and away. What a context changes is its own, but for the faux apps
// service's one app, which the contexts take turns with (`withApp`). Before them, it counts what a letter typed in a
// long conversation costs (`checkCost`).
// `safari`, on a Mac only and never by default, checks Safari itself through its own driver (`safari()` below).
//
//   npm run build && node scripts/browser-check.mjs [chromium] [webkit] [safari]
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium, devices, webkit } from "playwright";

const ENGINES = { chromium, webkit };
const engines = process.argv.slice(2).length > 0 ? process.argv.slice(2) : Object.keys(ENGINES);
const results = [];
/** Checks that write their results to `lines`: the seed's and Safari's to `results`, each context's to its own. */
const checking =
	(lines) =>
	(name, ok, detail = "") => {
		lines.push(`${ok ? "PASS" : "FAIL"} ${name}${ok || detail === "" ? "" : `: ${detail}`}`);
	};
const check = checking(results);

/** The built app on a data dir of its own and a free port; resolves with its address once it listens. */
function startInstance() {
	const dir = mkdtempSync(join(tmpdir(), "mamilou-browser-check-"));
	// Only what a process needs to run, never the shell's keys: the faux model answers, under two entries so the
	// composer has a model picker, and without a Sprite token, an Exa or a Maps key, nothing reaches a billed service.
	// Dictation points at a closed port on this machine, so the composer has its mic and nothing is ever transcribed.
	// biome-ignore lint/style/noProcessEnv: the instance it starts gets this environment, on its own data dir and port.
	const { PATH, HOME, LANG, TZ } = process.env;
	const kept = Object.entries({ PATH, HOME, LANG, TZ }).filter(([, value]) => value !== undefined);
	const models = { models: { Quick: { model: "faux/faux-1" }, Deep: { model: "faux/faux-2" } }, default: "Quick" };
	const env = {
		...Object.fromEntries(kept),
		DATA_DIR: dir,
		PORT: "0",
		HOST: "127.0.0.1",
		MODELS: JSON.stringify(models),
		TRANSCRIPTION: JSON.stringify({ baseUrl: "http://127.0.0.1:9/v1", model: "none", pricePerMinute: 0 }),
		// A key of its own to seal the keys typed in it with, so a person can type theirs (`seed`).
		CONNECTOR_KEY: randomBytes(32).toString("base64"),
	};
	const child = spawn(process.execPath, ["dist/server/index.js"], { env, stdio: ["ignore", "pipe", "inherit"] });
	const url = new Promise((resolve, reject) => {
		let out = "";
		child.stdout.on("data", (chunk) => {
			out += chunk;
			const match = /listening on (http:\/\/[^\s]+)/.exec(out);
			if (match) {
				resolve(match[1]);
			}
		});
		child.on("exit", (code) => reject(new Error(`the instance exited ${code} before it listened`)));
	});
	return {
		url,
		/** Stops it, and removes its data dir once it has exited and written its last. */
		async stop() {
			if (child.exitCode === null) {
				const exited = new Promise((resolve) => child.once("exit", resolve));
				child.kill();
				await exited;
			}
			rmSync(dir, { recursive: true, force: true });
		},
	};
}

/**
 * A new tab at `url`, watched by `watch`, once it has loaded and its modules have run: never "networkidle", which a
 * page holding its stream open does not reach in every engine. Each page gets a tab of its own, as a reader opening a
 * link in one would, since WebKit's driver can lose the frame of a later navigation in a tab its service worker
 * controls.
 */
async function open(context, url, watch) {
	steps.set(context, `opening ${new URL(url).pathname}`);
	const page = await context.newPage();
	await watch?.(page);
	await page.goto(url);
	await page.waitForLoadState("load");
	await page.waitForTimeout(300);
	await whole(page);
	steps.set(context, `on ${new URL(url).pathname}`);
	return page;
}

/** Once `page` has its whole transcript: the first turns of a long conversation come after its page. */
const whole = (page, timeout = 5000) =>
	page
		.waitForFunction(() => document.querySelector("#entries .transcript > :empty") === null, null, { timeout })
		.catch(() => {});

/** What each context was last doing, so a sweep that never settles says where it stopped. */
const steps = new WeakMap();

/** How long each context waited for another's turn with the app (`withApp`): done, and since when it waits now. */
const waits = new WeakMap();
const waited = (context) => {
	const wait = waits.get(context);
	return wait === undefined ? 0 : wait.done + (wait.since === undefined ? 0 : Date.now() - wait.since);
};

/**
 * How long a context's sweep may take before it fails: well over the five minutes WebKit's longest takes on the slowest
 * of CI's machines, and well under the job's clock.
 */
const SWEEP_MS = 480_000;

/** How long a turn with the app may take before it fails its own context and the next turn starts. */
const APP_TURN_MS = 120_000;

/**
 * The faux apps service has one app a screen can change, the shopping list, and a screen is laid out again when it
 * changes: the contexts checked at once take turns with it, `work` once the turn before it ends. The wait is not
 * counted in the context's own time (`within`), and a turn that never settles fails its own context, not the next.
 */
let appTurn = Promise.resolve();
const withApp = (context, work) => {
	const wait = waits.get(context) ?? { done: 0 };
	waits.set(context, wait);
	wait.since = Date.now();
	steps.set(context, "waiting for another context's turn with the app");
	const turn = appTurn.then(() => {
		wait.done += Date.now() - wait.since;
		wait.since = undefined;
		let timer;
		return Promise.race([
			work(),
			new Promise((_, reject) => {
				timer = setTimeout(
					() => reject(new Error(`its turn with the app took over ${APP_TURN_MS / 1000} s, ${steps.get(context)}`)),
					APP_TURN_MS,
				);
			}),
		]).finally(() => clearTimeout(timer));
	});
	appTurn = turn.catch(() => {});
	return turn;
};

/** Once the page shows what is at its address, a moment after that changes, and no answer is being written there. */
const idle = (page) =>
	page
		.waitForFunction(
			() => {
				const { path, busy } = document.getElementById("view").dataset;
				return path === location.pathname && busy !== "true";
			},
			null,
			{ timeout: 20_000 },
		)
		.catch(() => {});

/** Once an answer is being written on `page`, which a quick one may have been already. */
const started = (page, timeout = 5000) =>
	page
		.waitForFunction(() => document.getElementById("view").dataset.busy === "true", null, { timeout })
		.catch(() => {});

/** Sends `text` from the composer of the conversation `page` shows, by Enter, and waits for the answer. */
async function say(page, text) {
	await page.fill("#composer textarea[name=text]", text);
	await page.keyboard.press("Enter");
	await started(page);
	await idle(page);
}

/** Clicks what `locator` finds, wherever it is, and whatever is over it. */
const press = (locator) => locator.evaluate((element) => element.click());

/** Follows a link to `path` in what `page` shows. */
const follow = (page, path) =>
	page.evaluate((href) => {
		const link = document.createElement("a");
		link.href = href;
		document.getElementById("view").append(link);
		link.click();
		link.remove();
	}, path);

/** Posts `fields` to `path` of the instance at `base`, as a page of another device would. */
const post = (base, path, fields = {}) =>
	fetch(`${base}${path}`, { method: "POST", headers: { "hx-request": "true" }, body: new URLSearchParams(fields) });

/** Adds the connector `fields` describe, and confirms what it offers. */
async function addConnector(base, fields) {
	const review = (await post(base, "/connectors", fields)).headers.get("hx-redirect");
	await post(base, review, { sentence: "yours" });
}

/** For a page before it loads: notes its own streams as they open, by path. */
function noteStreams() {
	window.openStreams = new Set();
	document.addEventListener("live:open", ({ target }) => {
		if (target.id === "view") {
			window.openStreams.add(target.dataset.stream);
		}
	});
}

/** An address and a word with nowhere to break, longer than any phone is wide. */
const LONG_URL = `https://www.example.com/a/path/that/never/breaks/${"x".repeat(120)}?query=${"y".repeat(60)}`;
const LONG_WORD = "Anticonstitutionnellement".repeat(6);

/**
 * What the faux model cannot write, drawn by the transcript's own code (dist/ui/chat.js) into the seeded conversation's
 * page: an answer with a wide table and a long line of code, a step group with long arguments, source chips with long
 * titles, a held call's card and calendar cards with a long place, before and after a change.
 */
async function overflowingEntries() {
	const { Entries } = await import("../dist/ui/chat.js");
	let id = 1000;
	const model = (role, content, extra = {}) => ({ role, content, timestamp: 0, ...extra });
	const assistant = (content, stopReason) => ({
		id: id++,
		kind: "pi.assistant",
		model: [model("assistant", content, { stopReason, usage: {}, api: "x", provider: "x", model: "x" })],
	});
	const call = (callId, name, args) => ({ type: "toolCall", id: callId, name, arguments: args });
	const result = (callId, toolName, details, text = "ok") => ({
		id: id++,
		kind: "pi.tool-result",
		model: [model("toolResult", [{ type: "text", text }], { toolCallId: callId, toolName, details, isError: false })],
	});
	const message = (text) => ({
		id: id++,
		kind: "conversations.message",
		data: { text, files: [] },
		model: [model("user", text)],
	});
	const event = (title, location) => ({ title, start: "2026-12-02T18:00", end: "2026-12-02T19:00", location });
	const cells = (text) => `| ${Array.from({ length: 8 }, () => text).join(" | ")} |`;
	const table = [cells("A column's header"), `|${"---|".repeat(8)}`, cells("some cell")].join("\n");
	const sources = [1, 2].map((n) => `Title: ${LONG_WORD}\nURL: https://news${n}.example.org/${"a".repeat(150)}`);
	const entries = [
		message(`Look at ${LONG_URL}`),
		assistant([call("find", "mcp__exa__web_search_exa", { query: `${LONG_WORD} ${LONG_URL}` })], "toolUse"),
		result("find", "mcp__exa__web_search_exa", undefined, sources.join("\n\n")),
		assistant([{ type: "text", text: `${LONG_URL}\n\n${table}\n\n\`\`\`\n${"q".repeat(200)}\n\`\`\`` }], "stop"),
		message("Change the swimming"),
		assistant([call("change", "calendar_update", {})], "toolUse"),
		result("change", "calendar_update", {
			proposal: {
				action: "update",
				eventId: "e",
				etag: "1",
				before: event("Swimming", `Piscine ${LONG_WORD}`),
				after: event(`Swimming ${LONG_WORD}`, LONG_URL),
			},
		}),
		message(`Read ${LONG_URL}`),
		assistant(
			[
				call("held", "mcp__exa__web_fetch_exa", { urls: [LONG_URL], note: LONG_WORD }),
				call("add", "calendar_create", {}),
			],
			"toolUse",
		),
	];
	// The last two wait for the person's answer, so their cards are open.
	const cards = {
		held: { approval: true },
		add: { proposal: { action: "create", events: [event("Swimming", LONG_URL)] } },
	};
	const waiting = Object.entries(cards).map(([callId, details], task) => ({ callId, task, details }));
	const docs = {
		"pi.live": { run: {}, tools: waiting.map(({ callId, task }) => ({ callId, taskId: task, status: "sleeping" })) },
		"approvals.waiting": {
			calls: Object.fromEntries(waiting.map(({ callId, task, details }) => [callId, { task, details }])),
		},
	};
	const view = { conversation: { id: 1 }, entries, docs };
	return String(await Entries({ view, language: "en" }).toString());
}

/** Sends `text` from a new chat in a new tab, with `file` when given, and waits for the answer: returns the tab. */
async function send(context, base, text, file, watch) {
	const page = await open(context, `${base}/`, watch);
	if (file) {
		await page.setInputFiles("#composer input[type=file]", file);
		await page.waitForSelector("#composer-files li[data-upload]", { timeout: 10_000 });
	}
	await page.fill("#composer textarea[name=text]", text);
	// Enter sends from a keyboard; a touch screen sends with the button, as on a phone.
	if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) {
		await page.locator("#composer button[type=submit]").click();
	} else {
		await page.keyboard.press("Enter");
	}
	await page.waitForURL(/\/c\/\d+$/, { timeout: 20_000 });
	await idle(page);
	return page;
}

/**
 * A connector each person connects with their own key, the faux server's (`dev-mcp.ts`), added as each person's with
 * the owner's own key, which is theirs then. In Settings, the owner disconnects it; a key the server refuses is said
 * under its field, which comes back empty; one it takes connects it, Settings still open on it.
 */
async function ownKey(context, base) {
	await addConnector(base, {
		label: "Glossary",
		sentence: "Looks words up.",
		address: "https://faux.invalid/key",
		whose: "person",
		personalKey: "on",
		keyHeader: "Authorization",
		prefix: "Bearer",
		ownKey: "owner-key",
	});
	const page = await open(context, `${base}/`);
	const settings = async () => {
		await page.locator("#person .person-name").click();
		await page.locator("#settings-connectors-tab").click();
	};
	const row = page.locator("#settings-connector-glossary-row");
	await settings();
	await Promise.all([page.waitForEvent("load"), row.getByRole("button", { name: "Disconnect" }).click()]);
	await settings();
	await row.locator("input[name=key]").fill("refused-key");
	await row.getByRole("button", { name: "Save" }).click();
	const refused = await row
		.getByRole("alert")
		.textContent({ timeout: 10_000 })
		.catch(() => "");
	const emptied = await row.locator("input[name=key]").inputValue();
	await row.locator("input[name=key]").fill("glossary-key");
	await row.getByRole("button", { name: "Save" }).click();
	const connected = await row
		.getByText("Connected with your own key.")
		.waitFor({ timeout: 10_000 })
		.then(() => true)
		.catch(() => false);
	const stillOpen = await page.evaluate(() => document.getElementById("settings-dialog")?.open === true);
	check(
		"chromium: a key typed in Settings that the server refuses is said in place, and one it takes connects, Settings still open",
		refused === "The server refused that key: check it, and type it again." && emptied === "" && connected && stillOpen,
		JSON.stringify({ refused, emptied, connected, open: stillOpen }),
	);
	await page.close();
}

async function seed(browser, base) {
	const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
	const withFile = new URL(
		(
			await send(context, base, "remember that we like tea", {
				name: "notes.txt",
				mimeType: "text/plain",
				buffer: Buffer.from("hello from the file"),
			})
		).url(),
	).pathname;
	// The chip under the answer undoes its change, and offers to do it again: the list it started goes to the trash
	// and comes back.
	const listed = await send(context, base, "add milk to my shopping list");
	const receipt = listed.locator("#entries .receipt");
	// Undo, not Give to the family, which the chip of a note of one's own the answer started has too.
	const action = receipt.locator(".receipt-action[hx-post$='/undo']");
	await action.click();
	const undone = await listed
		.waitForFunction(() => document.querySelector("#entries .receipt")?.dataset.state === "undone", null, {
			timeout: 10_000,
		})
		.then(() => true)
		.catch(() => false);
	check(
		"chromium: Undo on a note's chip puts it back, and the chip offers Redo",
		undone && (await action.textContent()) === "Redo",
	);
	await action.click();
	await listed
		.waitForFunction(() => document.querySelector("#entries .receipt")?.dataset.state === "saved", null, {
			timeout: 10_000,
		})
		.catch(() => {});
	await listed.close();
	for (const text of ["schedule: say hello", "schedule: check the post"]) {
		const proposing = await send(context, base, text);
		await proposing.locator("button[value=approve]").first().click();
		await idle(proposing);
	}
	// A row's menu still opens once a morph has moved it: pausing the first routine moves it below the other, and
	// a menu whose set-up marks the morph dropped would open and close again on one click.
	const routines = await open(context, `${base}/scheduled`);
	const rows = routines.locator("#notes-main article");
	const first = await rows.first().getAttribute("id");
	await rows.first().locator(".dropdown-menu > button").click();
	await rows.first().getByRole("menuitem", { name: /pause/i }).click();
	await routines.waitForFunction((id) => document.querySelector("#notes-main article")?.id !== id, first, {
		timeout: 10_000,
	});
	// The stream's snapshot of the change follows the answer's: let it land, as a reader's next click would.
	await routines.waitForTimeout(1500);
	const moved = rows.first().locator(".dropdown-menu > button");
	await moved.click();
	await routines.waitForTimeout(300);
	check(
		"chromium: a row's menu still opens once a morph has moved it",
		(await moved.getAttribute("aria-expanded")) === "true",
	);
	// The faux Cliquet is the family's apps' built-in connector here, as the development server opens it. Two added
	// connectors beside it, the faux one twice, so the composer's + holds three switches.
	for (const label of ["Words", "Dictionary"]) {
		await addConnector(base, { label, sentence: "Looks words up.", address: "https://faux.invalid/mcp" });
	}
	await ownKey(context, base);
	// An added connector's tools are in no request until a search finds them: the faux model searches, then looks the
	// word up, and the transcript names the search as a step.
	const looking = await send(context, base, "look up apple");
	const looked = await looking.evaluate(() => document.querySelector("main")?.textContent ?? "");
	check(
		"chromium: a word is looked up with an added connector's tool once a search found it",
		/The dictionary says/.test(looked) &&
			/Looking for a connector’s tools|Recherche des outils d’un connecteur/.test(looked),
		looked.slice(-400),
	);
	await looking.close();
	// A conversation's switches post at once: three flipped within one round trip all hold once the page is read again.
	const switching = await send(context, base, "what time is it");
	await switching.locator("#composer-menu-trigger").click();
	const flippedTo = await switching.evaluate(() =>
		[...document.querySelectorAll("#composer [data-composer-switch]")].slice(0, 3).map((item) => {
			item.click();
			return item.getAttribute("aria-checked");
		}),
	);
	await switching.waitForTimeout(1000);
	await switching.reload();
	const held = await switching.evaluate(() =>
		[...document.querySelectorAll("#composer [data-composer-switch]")]
			.slice(0, 3)
			.map((item) => item.getAttribute("aria-checked")),
	);
	check(
		"chromium: three switches flipped at once in a conversation all hold",
		flippedTo.length === 3 && held.join() === flippedTo.join(),
		JSON.stringify({ flippedTo, held }),
	);
	await switching.close();
	// What the faux model can write long: a message with a long address and word, and a file with a long name, which
	// its answer quotes; a list with a long title, which its chip names; a task with a long prompt, on its card.
	const long = await send(context, base, `Look at ${LONG_URL} and ${LONG_WORD}`, {
		name: `Compte-rendu-de-la-reunion-${"tres-".repeat(12)}longue.txt`,
		mimeType: "text/plain",
		buffer: Buffer.from("minutes"),
	});
	for (const text of [`add ${LONG_WORD} to my ${"verylong".repeat(8)} list`, `schedule: ${LONG_WORD} ${LONG_URL}`]) {
		await say(long, text);
	}
	const withLong = new URL(long.url()).pathname;
	await long.close();
	// Its tab closes: each tab holds a stream, and a browser opens only six connections to one host.
	const showing = await send(context, base, "show the shopping app");
	const withScreen = new URL(showing.url()).pathname;
	await showing.close();
	// The Apps page: an app made in the person's own conversation is theirs alone, in Mine above the family's, until
	// they share it from its menu, once the app's own dialog said what the family will see.
	await (await send(context, base, "build the diary app")).close();
	const appsPage = await open(context, `${base}/apps`);
	const sections = await appsPage.locator("#notes-main h2[id^='apps-']").allTextContents();
	check(
		"chromium: the Apps page shows the person's own apps, then the family's, and nothing shared with one person",
		sections.join() === "Mine,The family’s",
		JSON.stringify(sections),
	);
	const diaryTile = () =>
		appsPage.locator(".app-tile", { has: appsPage.locator(".app-tile-link", { hasText: "Diary" }) });
	check(
		"chromium: an app made in a private conversation is the person's alone",
		((await diaryTile().textContent()) ?? "").includes("Only you"),
	);
	const confirming = appsPage.locator("#confirm-dialog");
	const native = [];
	appsPage.on("dialog", async (shown) => {
		native.push(shown.message());
		await shown.dismiss();
	});
	await diaryTile().locator(".app-tile-menu > button").click();
	await appsPage.locator('[role=menuitem][hx-post="/apps/share"]').click();
	// The dialog element is open, its box drawn by what it holds: whether it is open says it is shown.
	const asked = await appsPage
		.waitForFunction(() => document.getElementById("confirm-dialog")?.open === true, null, { timeout: 5000 })
		.then(() => true)
		.catch(() => false);
	const question = asked ? await confirming.locator("[data-confirm-question]").textContent() : "";
	const detail = asked ? await confirming.locator("[data-confirm-detail]").textContent() : "";
	check(
		"chromium: sharing one's own app asks first, saying what the family will see",
		question === "Share Diary with the family?" && (detail ?? "").startsWith("Everyone in the family will see it"),
		JSON.stringify({ question, detail, native }),
	);
	if (asked) {
		await confirming.locator("[data-confirm-yes]").click();
	}
	const sharedNow = await appsPage
		.waitForFunction(
			() =>
				[...document.querySelectorAll(".app-tile")].some(
					(tile) => tile.textContent.includes("Diary") && tile.textContent.includes("Shared with the family"),
				),
			null,
			{ timeout: 10_000 },
		)
		.then(() => true)
		.catch(() => false);
	check("chromium: once confirmed, the person's app is shared with the family", sharedNow);
	await appsPage.close();
	const projects = await open(context, `${base}/projects`);
	await projects.locator("[data-new-project]").first().click();
	await projects.fill("#project-form input[name=title]", "Trip to Lisbon");
	await projects.locator("button[form=project-form]").click();
	await projects.waitForURL(/\/projects\/\d+$/, { timeout: 10_000 });
	await context.close();
	return { withFile, withScreen, withLong, overflowing: await overflowingEntries() };
}

/** How many messages the long conversation of each context has: more than its page opens with (src/ui/chat.tsx). */
const LONG = 12;

/**
 * What a context checked at once with others changes, of its own so that it never meets theirs: a list whose box it
 * ticks, and a long conversation it renames and edits in, whose messages in the middle get corrected. The last asks
 * the time, whose answer is short: opened at its end, the page shows that message. In a browser context of its own,
 * since each tab holds a stream and a browser opens only six connections to one host.
 */
async function ownFixtures(browser, base, slot) {
	const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
	const list = `${slot} errands list`;
	await (await send(context, base, `add eggs to my ${list}`)).close();
	const lengthy = await send(context, base, "message 1 of a long conversation");
	for (let index = 2; index <= LONG; index++) {
		const text = index === LONG ? "and what time is it?" : `message ${index} of a long conversation`;
		await lengthy.fill("#composer textarea[name=text]", text);
		await lengthy.keyboard.press("Enter");
		await lengthy.waitForFunction(
			(count) => document.querySelectorAll("#entries .own-message").length >= count,
			index,
			{
				timeout: 10_000,
			},
		);
		await idle(lengthy);
	}
	const withLength = new URL(lengthy.url()).pathname;
	await context.close();
	return { list, withLength };
}

/**
 * The first conversations of the list, whose pages come ahead (app/navigate.js), open with no network at all: at their
 * last words, and once Mamilou can be reached again the reader goes on in them. What another device changes meanwhile
 * shows in them too, but nothing changes that the reader is using. While nothing else goes on in the app, which would
 * change the list.
 */
async function checkAhead(browser, options, base, name) {
	const context = await browser.newContext({ ...options, serviceWorkers: "block" });
	try {
		// Its own, since it writes in it: the latest, so among the first of the list.
		const page = await send(context, base, "what time is it");
		await idle(page);
		const first = new URL(page.url()).pathname;
		steps.set(context, "opening a conversation with no network");
		const errors = [];
		page.on("pageerror", (error) => errors.push(error.message));
		const came = [];
		page.on("response", (response) => came.push(new URL(response.url()).pathname));
		await page.goto(`${base}/`);
		// Another, whatever is pinned above.
		const second = await page.locator(`#threads a[href^="/c/"]:not([href="${first}"])`).first().getAttribute("href");
		const times = (path) => came.filter((each) => each === path).length;
		/** Waits for the page at `path` to have come more than `before` times. */
		const comes = async (path, before) => {
			for (let tries = 0; tries < 50 && times(path) <= before; tries++) {
				await sleep(200);
			}
			return times(path);
		};
		const goTo = (path) => press(page.locator(`#threads a[href="${path}"]`));
		const ahead = await comes(second, 0);
		await context.setOffline(true);
		await goTo(first);
		await page.waitForTimeout(500);
		const opened = await page.evaluate(() => {
			const scroller = document.getElementById("scroller");
			return {
				path: document.getElementById("view").dataset.path,
				heading: document.getElementById("thread-title")?.textContent.trim() ?? "",
				row: document.querySelector('#threads [aria-current="page"]')?.title,
				words: document.querySelector("#entries .turn:last-child .md")?.checkVisibility() === true,
				below: Math.round(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight),
			};
		});
		await context.setOffline(false);
		await page.fill("#composer textarea[name=text]", "back from the tunnel");
		await page.locator("#composer [data-send]").click();
		const answered = await page
			.waitForFunction(
				() => {
					const last = document.querySelector("#entries .transcript > :nth-last-child(2) .bubble-own")?.textContent;
					return last?.trim() === "back from the tunnel" && document.getElementById("view").dataset.busy !== "true";
				},
				null,
				{ timeout: 20_000 },
			)
			.then(() => true)
			.catch(() => false);
		check(
			`${name}: the conversations first in the list open with no network, at their last words, and go on after`,
			ahead === 1 &&
				opened.path === first &&
				opened.heading !== "" &&
				opened.heading === opened.row &&
				opened.words &&
				opened.below <= 2 &&
				answered &&
				errors.length === 0,
			JSON.stringify({ ahead, opened, first, answered, errors }),
		);
		steps.set(context, "asking ahead while an answer is written");
		const sixth = await page.locator('#threads li:not([hidden]) > a[href^="/c/"]').nth(5).getAttribute("href");
		const asked = times(sixth);
		const since = Date.now();
		// Which takes the faux model longer than the page waits before it looks ahead.
		await post(base, `${first}/messages`, { text: "make a plan", requestId: randomUUID() });
		await started(page);
		await idle(page);
		const wrote = Date.now() - since;
		check(
			`${name}: an answer being written in one of the first conversations has the page ask for no other`,
			wrote > 1800 && times(sixth) === asked,
			JSON.stringify({ wrote, sixth, before: asked, after: times(sixth) }),
		);
		steps.set(context, "picking a theme as a page comes ahead");
		const before = times(first);
		const read = Promise.withResolvers();
		const answer = Promise.withResolvers();
		await page.route(`${base}${first}`, async (route) => {
			const response = await route.fetch();
			read.resolve();
			await answer.promise;
			await route.fulfill({ response });
		});
		await page.goto(`${base}/`);
		await read.promise;
		await page.evaluate(() => {
			const { dataset } = document.documentElement;
			window.themes = [];
			new MutationObserver(() => dataset.theme !== window.themes.at(-1) && window.themes.push(dataset.theme)).observe(
				document.documentElement,
				{ attributes: true, attributeFilter: ["data-theme"] },
			);
		});
		await press(page.locator('[data-theme-set="dark"]'));
		answer.resolve();
		await comes(first, before);
		await page.waitForTimeout(300);
		await page.unroute(`${base}${first}`);
		// As another tab does.
		await page.evaluate(() => {
			// biome-ignore lint/suspicious/noDocumentCookie: as the page does (app/settings.js).
			document.cookie = "theme=light; Path=/; SameSite=Lax";
		});
		await follow(page, "/scheduled");
		await idle(page);
		const themes = await page.evaluate(() => window.themes.join());
		await press(page.locator('[data-theme-set="system"]'));
		await goTo(first);
		await idle(page);
		check(
			`${name}: a theme picked stays, whatever a page asked for before says, and one picked in another tab comes`,
			themes === "dark,light",
			themes,
		);
		/** What another device does: answers with where that one would go. */
		const elsewhere = async (path, fields) => (await post(base, path, fields)).headers.get("hx-redirect");
		/** Has a page come ahead, a new conversation's of another device, with the parts of the shell that changed. */
		const come = async () => {
			await comes(await elsewhere("/new/messages", { text: "what time is it", requestId: randomUUID() }), 0);
			await page.waitForTimeout(500);
		};
		steps.set(context, "setting up a connector on another device");
		const almanac = '#composer [data-composer-switch="connector-almanac"]';
		/** Waits for the composer's menu to have the connector's switch `state`: on, off, or none. */
		const shows = (state) =>
			page
				.waitForFunction(
					([item, wanted]) => {
						const checked = document.querySelector(item)?.getAttribute("aria-checked");
						return (
							wanted === { true: "on", false: "off" }[checked ?? ""] || (wanted === "none" && checked === undefined)
						);
					},
					[almanac, state],
					{ timeout: 5000 },
				)
				.then(() => true)
				.catch(() => false);
		const none = await shows("none");
		await addConnector(base, { label: "Almanac", sentence: "Looks dates up.", address: "https://faux.invalid/mcp" });
		const here = await shows("on");
		await elsewhere(`${first}/connectors/almanac`, { "connector-almanac": "off" });
		const off = await shows("off");
		await goTo(second);
		await page.waitForFunction((path) => document.getElementById("view").dataset.path === path, second);
		const there = await shows("on");
		check(
			`${name}: a connector set up or turned off on another device is so in the chat open, and in one gone to`,
			none && here && off && there,
			JSON.stringify({ none, here, off, there }),
		);
		steps.set(context, "changing with no network what saves at once");
		await page.goto(`${base}${second}`);
		const setting = "#settings-dialog [role=switch][hx-post]:enabled";
		const controls = () =>
			page.evaluate(
				([item, box]) => ({
					connector: document.querySelector(item).getAttribute("aria-checked"),
					setting: document.querySelector(box).checked,
					model: document.querySelector("#composer [data-model-name]").textContent,
				}),
				[almanac, setting],
			);
		const saved = await controls();
		await context.setOffline(true);
		await page.evaluate(
			([item, box]) => {
				document.querySelector(item).click();
				document.querySelector(box).click();
			},
			[almanac, setting],
		);
		await page.locator("#composer-model-trigger").click();
		const chosen = await page.locator('#composer [data-model-option]:not([aria-checked="true"])').evaluate((option) => {
			option.click();
			return document.querySelector("#composer [data-model-name]").textContent;
		});
		await page.waitForTimeout(500);
		const lost = await controls();
		await context.setOffline(false);
		await page.waitForTimeout(500);
		const backOnline = await controls();
		check(
			`${name}: a switch turned or a model picked with no network goes back`,
			chosen !== saved.model && [lost, backOnline].every((shown) => JSON.stringify(shown) === JSON.stringify(saved)),
			JSON.stringify({ saved, chosen, lost, backOnline }),
		);
		steps.set(context, "saving a setting on another device");
		/** Whether Settings has the connector's switch on, and what it says of notifications on this device. */
		const settings = () =>
			page.evaluate(() => ({
				on: document.querySelector('#settings-dialog [hx-post="/settings/connectors/almanac"]').checked,
				device: document.querySelector("#settings-dialog p[data-push-when]:not([hidden])")?.textContent,
			}));
		const was = await settings();
		await elsewhere("/settings/connectors/almanac");
		await come();
		const now = await settings();
		await elsewhere("/settings/connectors/almanac", { on: "on" });
		check(
			`${name}: a setting saved on another device comes with the next page, and Settings still speak of this device`,
			was.on && !now.on && now.device !== undefined,
			JSON.stringify({ was, now }),
		);
		steps.set(context, "picking for a new chat as a connector goes");
		await page.goto(`${base}/`);
		await press(page.locator(almanac));
		const picked = await shows("off");
		await elsewhere("/connectors/almanac/remove");
		await page.waitForTimeout(1000);
		check(`${name}: a new chat keeps what its reader picked for it`, picked && (await shows("off")));
		steps.set(context, "choosing a project as pages come");
		const offered = () => page.locator('#project-pick-listbox [role="option"]').allTextContents();
		const dialog = page.locator("#project-dialog");
		await dialog.evaluate((node) => node.showModal());
		const made = await elsewhere("/projects", { title: "Allotment" });
		await come();
		const choosing = await offered();
		await dialog.evaluate((node) => node.close());
		await come();
		const next = await offered();
		await elsewhere(`${made}/delete`);
		check(
			`${name}: pages that come ahead leave the projects a reader chooses from as they are, then bring the new one`,
			!choosing.includes("Allotment") && next.includes("Allotment"),
			JSON.stringify({ made, choosing, next }),
		);
	} catch (error) {
		check(
			`${name}: a conversation opens with no network`,
			false,
			`${error.message.split("\n")[0]} ${steps.get(context)}`,
		);
	}
	await context.close();
}

/** The most elements a letter typed, or a word more of an answer, may have Chrome style again (`checkCost`). */
const RESTYLED_MAX = 100;

/**
 * What a letter typed and a word more of an answer cost in a long conversation on an emulated phone: how many elements
 * Chrome styles again for each. Conversation `path` is made long on the page, by copies of its own turns. Counted
 * rather than timed, so a busy machine changes nothing. A rule of the stylesheet that ties the whole page to any change
 * in it, as a `:has()` above a `::placeholder` does, or one on what holds the page, fails here: it once froze a phone for
 * seconds as an answer came. So does a turn far from the screen that is drawn all the same.
 * Chrome traces one page at a time, so this runs before the contexts.
 */
async function checkCost(browser, base, path) {
	const context = await browser.newContext(devices["Pixel 7"]);
	const page = await open(context, `${base}${path}`);
	const elements = await page.evaluate(() => {
		const list = document.querySelector("#entries > *");
		const turns = [...list.children];
		while (document.querySelectorAll("*").length < 8000) {
			list.prepend(...turns.map((turn) => turn.cloneNode(true)));
		}
		document.getElementById("scroller").scrollTop = document.getElementById("scroller").scrollHeight;
		return document.querySelectorAll("*").length;
	});
	await page.locator("#composer textarea[name=text]").tap();
	await page.keyboard.insertText("a");
	await page.waitForTimeout(500);
	const restyled = async (change) => {
		await browser.startTracing(page, { categories: ["devtools.timeline"] });
		await change();
		await page.waitForTimeout(300);
		const { traceEvents } = JSON.parse((await browser.stopTracing()).toString());
		return traceEvents
			.filter((event) => event.name === "UpdateLayoutTree")
			.reduce((sum, event) => sum + (event.args.elementCount ?? 0), 0);
	};
	const letter = await restyled(() => page.keyboard.insertText("b"));
	// As the page draws what its stream brings (app/live.js).
	const word = await restyled(() =>
		page.evaluate(() => {
			const live = document.getElementById("live");
			window.Idiomorph.morph(live, `${live.innerHTML}<p>word</p>`, { morphStyle: "innerHTML" });
		}),
	);
	const farDrawn = await page.evaluate(() =>
		document.querySelector("#entries .turn .md").checkVisibility({ contentVisibilityAuto: true }),
	);
	// Nor is what the browser searches to answer such a rule, which tracing does not count.
	const searching = await page.evaluate(() => {
		const selectors = ({ selectorText = "", cssRules = [] }) => [selectorText, ...[...cssRules].flatMap(selectors)];
		const whole = /(^|[\s,(])(html|body|:root|\.stage|\.view|\.page-column)(?![\w-])[^\s,>+~]*:has\(/;
		return [...document.styleSheets].flatMap(selectors).filter((selector) => whole.test(selector));
	});
	await context.close();
	check("chromium Pixel: no rule has the browser search the whole page", searching.length === 0, searching.join(" | "));
	check(
		"chromium Pixel: a letter typed and a word of an answer restyle little of a long conversation, whose far turns wait",
		letter > 0 && letter <= RESTYLED_MAX && word > 0 && word <= RESTYLED_MAX && !farDrawn,
		`${letter} and ${word} of ${elements} elements, a far turn ${farDrawn ? "drawn" : "not drawn"}`,
	);
}

/**
 * Every page the seeded instance has: the new chat, each conversation, the notes, the routines, the projects, each
 * project, and the owner's connectors and usage pages, which everyone is without Access.
 */
async function pagesOf(base) {
	const listing = await (await fetch(`${base}/notes`)).text();
	const apps = await (await fetch(`${base}/apps`)).text();
	const ids = (pattern, text = listing) => [...new Set([...text.matchAll(pattern)].map((match) => match[1]))];
	return [
		"/",
		...ids(/href="\/c\/(\d+)"/g).map((id) => `/c/${id}`),
		"/notes",
		"/scheduled",
		"/projects",
		"/connectors",
		"/usage",
		"/apps",
		...ids(/href="(\/apps\/[^"/]+\/[^"/]+)"/g, apps),
		...ids(/href="\/notes\/(\d+)"/g).map((id) => `/notes/${id}`),
		...ids(/href="\/projects\/(\d+)"/g).map((id) => `/projects/${id}`),
	];
}

/** Someone else of the instance at `base`, `<who>@localhost`, who gave their name: a local host names who asks. */
function named(base, who, name) {
	return new Promise((resolve, reject) => {
		const { hostname, port } = new URL(base);
		const headers = {
			host: `${who}.localhost:${port}`,
			"hx-request": "true",
			"content-type": "application/x-www-form-urlencoded",
		};
		request({ hostname, port, path: "/settings/name", method: "POST", headers }, (answer) => {
			answer.resume();
			answer.on("end", resolve);
		})
			.on("error", reject)
			.end(new URLSearchParams({ name }).toString());
	});
}

/**
 * The pages whose screenshots are being taken. In WebKit, Playwright adds an empty style to a page for each, to line its
 * animations up, and the app's CSP refuses it with an error in the console.
 */
const shot = new WeakSet();

/**
 * Whether the removal dialog's list is shaded at its bottom edge: on a phone too short for it, at its `top` and at its
 * `end`, and on one that shows it `whole`. Read from the pixels, with its text hidden, against those of its top edge.
 */
async function listHint(page) {
	const size = page.viewportSize();
	const list = page.locator("#usage-removal section");
	const hide = (visibility) =>
		list.evaluate((section, value) => {
			for (const part of section.children) {
				part.style.visibility = value;
			}
		}, visibility);
	const shaded = async () => {
		await page.waitForTimeout(300);
		const box = await list.boundingBox();
		// The caret left alone: hiding it leaves the field an empty style attribute, which htmx copies when it swaps the
		// dialog, and the CSP refuses that.
		const strip = (y) =>
			page.screenshot({
				caret: "initial",
				clip: { x: Math.round(box.x + box.width / 2), y: Math.round(y), width: 8, height: 4 },
			});
		return !(await strip(box.y + box.height - 6)).equals(await strip(box.y + 2));
	};
	shot.add(page);
	await hide("hidden");
	await page.setViewportSize({ width: 390, height: 520 });
	const top = await shaded();
	const cut = await list.evaluate((section) => {
		const more = section.scrollHeight > section.clientHeight;
		section.scrollTop = section.scrollHeight;
		return more;
	});
	const end = await shaded();
	await page.setViewportSize({ width: 390, height: 1200 });
	const whole = await shaded();
	await page.setViewportSize(size);
	await hide("");
	shot.delete(page);
	return { cut, top, end, whole };
}

/**
 * Removes `who`, who left, from the end of the usage page `page`: the dialog opens on what it does to them, whole on
 * the screen, with the focus in its field, its list shaded at the bottom while more is below; another address changes
 * nothing; theirs removes them, closes it and says so in a toast seen whole; and what was typed in the limits form and
 * not saved stays.
 */
async function removesPerson(page, who) {
	const leaver = `Leaver ${who}`;
	const theirs = page.getByRole("button", { name: `Remove ${leaver}…`, exact: true });
	await page.fill("#usage-budget", "123");
	await theirs.click();
	const field = page.locator("#usage-removal-typed");
	await field.waitFor({ timeout: 10_000 });
	await page.waitForTimeout(300);
	const opened = await page.evaluate(() => {
		const dialog = document.getElementById("usage-removal");
		const box = dialog.firstElementChild.getBoundingClientRect();
		const confirm = document.getElementById("usage-removal-confirm").getBoundingClientRect();
		return {
			modal: dialog.matches(":modal"),
			focus: document.activeElement?.id,
			inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
			confirm: confirm.height > 0 && confirm.bottom <= box.bottom,
		};
	});
	const hint = await listHint(page);
	await field.fill("someone@else");
	await field.press("Enter");
	const mistyped = await page
		.locator("#usage-removal-error")
		.textContent({ timeout: 10_000 })
		.catch(() => "");
	const stillThere = await theirs.count();
	await field.fill(`${who}@localhost`);
	await page.locator("#usage-removal-confirm").click();
	await page
		.locator("#usage-removal")
		.waitFor({ state: "hidden", timeout: 10_000 })
		.catch(() => {});
	const told = await page
		.locator("#toaster .toast")
		.textContent({ timeout: 10_000 })
		.catch(() => "");
	await page.waitForTimeout(1000);
	const whole = await page.evaluate(() => {
		const box = document.querySelector("#toaster .toast")?.getBoundingClientRect();
		return box !== undefined && box.top >= 0 && box.bottom <= innerHeight;
	});
	const kept = await page.inputValue("#usage-budget");
	const left = await theirs.count();
	const ok =
		opened.modal &&
		opened.focus === "usage-removal-typed" &&
		opened.inside &&
		opened.confirm &&
		hint.cut &&
		hint.top &&
		!hint.end &&
		!hint.whole &&
		mistyped.includes("nothing was changed") &&
		stillThere === 1 &&
		told.includes(`${leaver} was removed`) &&
		whole &&
		left === 0 &&
		kept === "123";
	return { ok, opened, hint, mistyped, stillThere, told, whole, left, kept };
}

/**
 * Installs fake media and transcription in `page`, without a request leaving the tab. The microphone is given, and what
 * was said transcribed, at once, or as the promises of `window.__granted` and `window.__transcribed` settle (`held`).
 */
async function stubRecording(page) {
	await page.evaluate(() => {
		window.__tracksStopped = 0;
		Object.defineProperty(navigator, "mediaDevices", {
			configurable: true,
			value: {
				getUserMedia: async () => {
					await window.__granted;
					return {
						getTracks: () => [
							{
								stop: () => {
									window.__tracksStopped++;
								},
							},
						],
					};
				},
			},
		});
		Object.defineProperty(window, "MediaRecorder", {
			configurable: true,
			value: class extends EventTarget {
				static isTypeSupported() {
					return true;
				}
				state = "inactive";
				mimeType = "audio/webm";
				start() {
					this.state = "recording";
				}
				stop() {
					this.state = "inactive";
					queueMicrotask(() => {
						const data = new Event("dataavailable");
						Object.defineProperty(data, "data", {
							value: new Blob(["audio"], { type: this.mimeType }),
						});
						this.dispatchEvent(data);
						this.dispatchEvent(new Event("stop"));
					});
				}
			},
		});
		const originalFetch = window.fetch.bind(window);
		window.__transcriptions = [];
		Object.defineProperty(window, "fetch", {
			configurable: true,
			value: async (input, init) => {
				const url = new URL(input instanceof Request ? input.url : input, location.href);
				if (url.pathname === "/transcribe") {
					window.__transcriptions.push({
						seconds: new Headers(init?.headers).get("X-Recording-Seconds"),
						size: init?.body?.size ?? 0,
					});
					await window.__transcribed;
					return new Response(" transcribed words ", {
						status: 200,
						headers: { "Content-Type": "text/plain" },
					});
				}
				return originalFetch(input, init);
			},
		});
	});
}

/** Holds back what waits for `window[name]` in `page` (`stubRecording`), until the function it gives is called. */
async function held(page, name) {
	await page.evaluate((key) => {
		window[key] = new Promise((resolve) => {
			window.__release = resolve;
		});
	}, name);
	return () => page.evaluate(() => window.__release());
}

async function startRecording(page) {
	await page.locator("[data-dictate]").click();
	await page.waitForFunction(() => document.getElementById("composer")?.dataset.dictating === "recording", null, {
		polling: 100,
	});
}

/** Reads the recording controls after finite transitions settle, with one visibility read per element. */
async function recordingLayout(page) {
	return page.evaluate(async () => {
		document.getElementById("view").dataset.busy = "true";
		for (const animation of document.getAnimations()) {
			if (animation.playState === "running" && animation.effect?.getTiming().iterations !== Infinity) {
				animation.finish();
			}
		}
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
		document.getElementById("view").dataset.busy = "true";
		const form = document.getElementById("composer");
		const box = form.getBoundingClientRect();
		const visibility = new Map();
		const visible = (element) => {
			if (!visibility.has(element)) {
				visibility.set(
					element,
					element?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
						element.offsetWidth > 0 &&
						element.offsetHeight > 0,
				);
			}
			return visibility.get(element);
		};
		const controls = [...form.querySelectorAll(".composer-lead > .dropdown-menu > .btn, .composer-actions > .btn")]
			.filter(visible)
			.map((button) => ({ button, control: button.getBoundingClientRect() }));
		const wave = form.querySelector(".dictate-wave");
		return {
			stopVisible: visible(form.querySelector(".stop-button")),
			cancelVisible: visible(form.querySelector("[data-dictate-cancel]")),
			doneVisible: visible(form.querySelector("[data-dictate-done]")),
			micVisible: visible(form.querySelector("[data-dictate]")),
			inside: controls.every(
				({ control }) =>
					control.left >= box.left - 1 &&
					control.right <= box.right + 1 &&
					control.top >= box.top - 1 &&
					control.bottom <= box.bottom + 1,
			),
			overlap: controls.some(({ control: a }, index) =>
				controls
					.slice(index + 1)
					.some(
						({ control: b }) =>
							Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
							Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5,
					),
			),
			controls: controls.map(({ button }) => button.className),
			wave: visible(wave) && getComputedStyle(wave).display === "flex",
			animated: [...wave.children].every((bar) => getComputedStyle(bar).animationName !== "none"),
			timer: form.querySelector("[data-dictate-time]") !== null,
		};
	});
}

function recordingContained(state) {
	return (
		state.stopVisible &&
		state.cancelVisible &&
		state.doneVisible &&
		state.micVisible &&
		state.inside &&
		!state.overlap &&
		state.wave &&
		state.animated &&
		!state.timer
	);
}

async function cancelRecording(page) {
	await page.locator("[data-dictate-cancel]").click();
	await page.waitForFunction(() => document.getElementById("composer")?.dataset.dictating === undefined, null, {
		polling: 100,
	});
	await page.waitForTimeout(100);
	return page.evaluate(() => ({
		stopped: window.__tracksStopped,
		transcriptions: window.__transcriptions.length,
	}));
}

async function finishRecording(page) {
	await page.waitForTimeout(1100);
	await page.locator("[data-dictate-done]").click();
	await page.waitForFunction(
		() => {
			const form = document.getElementById("composer");
			return form?.dataset.dictating === undefined && form.elements.text.value.includes("transcribed words");
		},
		null,
		{ polling: 100 },
	);
	return page.evaluate(() => ({
		stopped: window.__tracksStopped,
		text: document.getElementById("composer").elements.text.value,
		transcriptions: window.__transcriptions,
	}));
}

/** Checks layout at this viewport, and behavior once per engine, in a page the caller closes. */
async function checkRecording({ page, engine, narrow, name, at, check }) {
	await stubRecording(page);
	const checkLayout = async (label, prepare) => {
		if (prepare) {
			await prepare();
		}
		const state = await recordingLayout(page);
		check(`${name}: ${label}`, recordingContained(state), JSON.stringify(state));
	};
	await startRecording(page);
	await checkLayout(
		`a busy recording's controls stay inside the composer without visual overlap${narrow ? " at 320 px" : ""}`,
	);
	if (narrow) {
		await checkLayout("recording controls wrap at 320 px with 26 px text and a long model name", async () => {
			await page.evaluate(() => {
				document.documentElement.style.fontSize = "26px";
				document.querySelector("[data-model-name]").textContent = "A very long model name";
			});
		});
	}
	// Forced colors is viewport-independent and Playwright's WebKit does not emulate it: check it once in Chromium.
	if (engine === "chromium" && !narrow) {
		const forced = [];
		for (const colorScheme of ["light", "dark"]) {
			await page.emulateMedia({ colorScheme, forcedColors: "active" });
			forced.push(
				await page.evaluate(() => ({
					bar: getComputedStyle(document.querySelector(".dictate-wave > span")).backgroundColor,
					canvas: getComputedStyle(document.body).backgroundColor,
					ink: getComputedStyle(document.querySelector("[data-dictate]")).color,
				})),
			);
		}
		await page.emulateMedia({ colorScheme: null, forcedColors: null });
		check(
			`${name}: sound bars contrast with the page in light and dark forced-colors themes`,
			forced.every((state) => state.bar !== state.canvas && state.bar === state.ink),
			JSON.stringify(forced),
		);
	}
	if (narrow) {
		await cancelRecording(page);
	} else {
		at("cancelling a recording");
		const cancelled = await cancelRecording(page);
		check(
			`${name}: cancelling releases the microphone without transcribing`,
			cancelled.stopped === 1 && cancelled.transcriptions === 0,
			JSON.stringify(cancelled),
		);
		at("finishing a recording");
		await startRecording(page);
		const completed = await finishRecording(page);
		check(
			`${name}: finishing sends the measured duration and inserts the transcription`,
			completed.stopped === 2 &&
				completed.text.includes("transcribed words") &&
				completed.transcriptions.length === 1 &&
				Number(completed.transcriptions[0]?.seconds) > 0 &&
				completed.transcriptions[0]?.size > 0,
			JSON.stringify(completed),
		);
	}
}

/**
 * Hides `page`, then shows it a minute later by its clock, as a phone that slept does: the parts of it that its stream
 * drew once it was answered again, whatever the answer.
 */
function sleepAndWake(page) {
	return page.evaluate(async () => {
		const now = Date.now;
		let visibility = "hidden";
		Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
		document.dispatchEvent(new Event("visibilitychange"));
		Date.now = () => now() + 60_000;
		visibility = "visible";
		const answered = new Promise((resolve) => {
			for (const type of ["live:open", "live:down"]) {
				document.addEventListener(type, ({ target }) => target.id === "view" && resolve());
			}
		});
		const drawn = [];
		const note = ({ target }) => drawn.push(target.dataset.live);
		document.addEventListener("live:drawn", note);
		document.dispatchEvent(new Event("visibilitychange"));
		await answered;
		await new Promise((resolve) => setTimeout(resolve, 300));
		document.removeEventListener("live:drawn", note);
		Date.now = now;
		delete document.visibilityState;
		return drawn;
	});
}

/**
 * When the sign-in ended while the phone slept, the page says so to a reader who is writing, with a link to sign in
 * again, and what they wrote in the composer is there once they did. `context` is one whose requests can be answered.
 */
async function checkSignedOut({ context, url, name, at, check }) {
	at("coming back once the sign-in ended");
	const page = await open(context, url);
	const words = page.locator("#composer textarea");
	await words.fill("written before the sign-in ended");
	await page.route("**/stream", (route) => route.fulfill({ status: 401 }));
	await sleepAndWake(page);
	const toast = page.locator("#toaster .toast:not([aria-hidden=true])");
	const said = await toast
		.locator("h2")
		.textContent({ timeout: 5000 })
		.catch(() => undefined);
	const title = await page.locator("#toaster").getAttribute("data-signed-out-title");
	await page.evaluate(() => {
		let online = false;
		Object.defineProperty(navigator, "onLine", { configurable: true, get: () => online });
		window.dispatchEvent(new Event("offline"));
		online = true;
		window.dispatchEvent(new Event("online"));
	});
	const again = await toast
		.getByText(title)
		.waitFor({ timeout: 5000 })
		.then(() => true)
		.catch(() => false);
	await page.unroute("**/stream");
	await Promise.all([page.waitForEvent("load"), press(toast.locator("a"))]);
	const kept = await words.inputValue();
	check(
		`${name}: a page whose sign-in ended says so, after a tunnel too, and keeps the draft through the next one`,
		said?.trim() === title && again && kept === "written before the sign-in ended",
		JSON.stringify({ said, again, kept }),
	);
	await words.fill("");
	await page.close();
}

/**
 * A message sent once the sign-in ended goes back to the composer: a toast says to sign in again, nothing blames the
 * connection, and the text is still there once the toast's link did. The stream opened before goes on, as Cloudflare
 * Access leaves it, and a request is answered as Access does: 401 when it says that a script makes it, and otherwise
 * its sign-in page's address, on another site. `context` is one whose requests can be answered.
 */
async function checkSignedOutSend({ context, url, name, at, check }) {
	at("sending once the sign-in ended");
	const page = await open(context, url);
	const words = page.locator("#composer textarea");
	const posts = `**${new URL(url).pathname}/messages`;
	await page.route(posts, (route) =>
		route.fulfill(
			route.request().headers()["x-requested-with"] === "XMLHttpRequest"
				? { status: 401 }
				: { status: 302, headers: { location: "https://signin.invalid/" } },
		),
	);
	await words.fill("sent once the sign-in ended");
	await press(page.locator("#composer [data-send]"));
	const toasts = page.locator("#toaster .toast:not([aria-hidden=true]) h2");
	await toasts.waitFor({ timeout: 5000 }).catch(() => {});
	const said = {
		toasts: await toasts.allTextContents(),
		error: await page.locator(".send-error").isVisible(),
		text: await words.inputValue(),
	};
	const title = await page.locator("#toaster").getAttribute("data-signed-out-title");
	await page.unroute(posts);
	// Another toast has no link: then the check says which one it was.
	const again = page.locator("#toaster .toast a");
	await Promise.all([page.waitForEvent("load"), (await again.count()) > 0 ? press(again) : page.reload()]);
	const kept = await words.inputValue();
	check(
		`${name}: a message sent once the sign-in ended says so, not that the connection failed, and is kept`,
		said.toasts.join() === title &&
			!said.error &&
			[said.text, kept].every((text) => text === "sent once the sign-in ended"),
		JSON.stringify({ said, kept }),
	);
	await words.fill("");
	await page.close();
}

/** A PDF of two pages, the second of which is not one. */
function damagedPdf() {
	const parts = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << >> >>",
		"(damaged)",
	];
	let pdf = "%PDF-1.4\n";
	let table = "0000000000 65535 f \n";
	for (const [index, part] of parts.entries()) {
		table += `${String(pdf.length).padStart(10, "0")} 00000 n \n`;
		pdf += `${index + 1} 0 obj\n${part}\nendobj\n`;
	}
	const trailer = "trailer << /Size 5 /Root 1 0 R >>";
	return Buffer.from(`${pdf}xref\n0 5\n${table}${trailer}\nstartxref\n${pdf.length}\n%%EOF`, "latin1");
}

/**
 * What is refused, or fails, is said: in Mamilou's words when the answer has them, never with what a proxy answers in
 * her place; where it was asked when that place has a line for it, else in a toast, over an open dialog too, and even
 * once what asked left the page. What did not change shows what holds, and what was typed stays. `path` is a
 * conversation's page, and `context` one whose requests can be answered. A refusal is an error in the console: the
 * pages are not watched for them.
 */
async function checkFailures({ context, base, path, name, at, check }) {
	const words = "Someone else changed it meanwhile.";
	const hers = {
		status: 409,
		headers: { "app-reason": "1", "content-type": "text/plain; charset=utf-8" },
		body: words,
	};
	const proxys = { status: 413, contentType: "text/html", body: "<h1>413 Request Entity Too Large</h1>" };
	/** Answers the next request of `page` for `url` with `answer`, a moment after it is sent. */
	const answering = (page, url, answer) =>
		page.route(
			url,
			async (route) => {
				await sleep(200);
				await route.fulfill(answer);
			},
			{ times: 1 },
		);
	/** Presses `item`, its menu opened first: a closed one takes no press. */
	const choose = (item) =>
		item.evaluate((element) => {
			element.closest(".dropdown-menu")?.open?.();
			element.click();
		});
	/** What the toasts of `page` say, once the answer came, and whether the last one can be reached. */
	const toasts = async (page) => {
		await page.waitForTimeout(800);
		return page.evaluate(() => {
			const shown = [...document.querySelectorAll("#toaster .toast:not([aria-hidden=true])")];
			const box = shown.at(-1)?.getBoundingClientRect();
			const front = box && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
			return {
				said: shown.map((toast) =>
					[...toast.querySelectorAll("h2, p")].map((part) => part.textContent.trim()).join(" "),
				),
				reached: shown.at(-1)?.contains(front) === true,
			};
		});
	};

	at("being refused a model");
	const page = await open(context, `${base}${path}`);
	const own = await page.evaluate(() => ({ ...document.getElementById("toaster").dataset }));
	const model = () => page.locator("#composer [data-model-name]").textContent();
	const held = await model();
	await answering(page, "**/model", hers);
	// Read at once: the refusal is on its way.
	const picked = await page.locator('#composer [data-model-option]:not([aria-checked="true"])').evaluate((option) => {
		option.closest(".dropdown-menu").open();
		option.click();
		return document.querySelector("#composer [data-model-name]").textContent;
	});
	const why = await toasts(page);
	const back = await model();
	check(
		`${name}: a model refused says why, and the composer shows the one the conversation is on`,
		picked !== held && back === held && why.said.join() === words,
		JSON.stringify({ held, picked, back, why }),
	);

	at("being refused what the page asks");
	// A phone's sidebar, closed, takes no press.
	const closed = () => page.evaluate(() => document.getElementById("sidebar").getAttribute("aria-hidden") === "true");
	if (await closed()) {
		await press(page.locator("#view .main-sidebar-toggle"));
	}
	const star = page.locator("#threads [hx-post$='/pin']").first();
	await answering(page, "**/pin", proxys);
	await choose(star);
	const foreign = await toasts(page);
	await answering(page, "**/pin", hers);
	await star.evaluate((button) => {
		button.closest(".dropdown-menu").open();
		button.click();
		// The conversation goes from the list before the answer comes.
		button.closest("li").remove();
	});
	const gone = await toasts(page);
	check(
		`${name}: what is refused is said, by a proxy too, though what asked it has left the page`,
		foreign.said.join() === `${own.refusedTitle} ${own.refusedDetail}` && gone.said.join() === words,
		JSON.stringify({ foreign, gone }),
	);

	at("being refused a setting, in its dialog");
	await press(page.locator("[data-dialog-open=settings-dialog]").first());
	const setting = page.locator("#settings-dialog [role=switch][hx-post='/settings/connectors/family-apps']");
	const on = await setting.isChecked();
	await answering(page, "**/settings/connectors/*", hers);
	await press(setting);
	const over = await toasts(page);
	const same = (await setting.isChecked()) === on;
	await page.keyboard.press("Escape");
	await page.waitForTimeout(300);
	const left = await page.evaluate(() => document.getElementById("toaster").closest("dialog")?.id);
	check(
		`${name}: what an open dialog is refused is said over it, and its switch goes back`,
		over.said.join() === words && over.reached && same && left === undefined,
		JSON.stringify({ over, same, left }),
	);

	at("copying where the browser refuses it");
	await page.evaluate(() => {
		const writeText = () => Promise.reject(new Error("refused"));
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
	});
	await choose(page.locator("#entries [data-copy]").first());
	const copied = await toasts(page);
	check(`${name}: a copy that fails is said`, copied.said.join().startsWith(own.copyTitle), JSON.stringify(copied));

	at("opening a PDF whose second page is damaged");
	await page.route("**/damaged.pdf", (route) => route.fulfill({ contentType: "application/pdf", body: damagedPdf() }));
	await page.evaluate(() => {
		const link = document.createElement("a");
		Object.assign(link, { href: "/damaged.pdf", textContent: "damaged.pdf" });
		Object.assign(link.dataset, { viewFile: "damaged.pdf", pdf: "" });
		document.getElementById("entries").append(link);
		link.click();
		link.remove();
	});
	const line = page.locator(".file-preview-pdf > p");
	await line.waitFor({ timeout: 10_000 }).catch(() => {});
	const drawn = [await page.locator(".file-preview-pdf > canvas").count(), ...(await line.allTextContents())];
	check(
		`${name}: a PDF's page that cannot be drawn says so in its place, among the others`,
		drawn.join() === "1,Couldn't show page 2.",
		JSON.stringify(drawn),
	);
	await page.close();

	at("typing another name than the app's to delete it");
	const apps = await open(context, `${base}/apps`);
	await choose(apps.locator("[data-app-delete]").first());
	const typed = apps.locator("#app-delete-form input[name=confirm]");
	await typed.fill("another");
	await press(apps.locator("button[form=app-delete-form]"));
	await apps.waitForTimeout(800);
	const refused = await apps.evaluate(() => {
		const line = document.getElementById("app-delete-refusal");
		const box = line.getBoundingClientRect();
		return {
			said: line.textContent,
			seen: document.elementFromPoint(box.left + 10, box.top + box.height / 2) === line,
			typed: line.closest("form").elements.confirm.value,
		};
	});
	check(
		`${name}: an app whose name is mistyped stays, its dialog saying why`,
		/nothing was deleted\.$/.test(refused.said) && refused.seen && refused.typed === "another",
		JSON.stringify(refused),
	);
	await apps.close();

	at("saving a schedule with no day of the week");
	const schedules = await open(context, `${base}/scheduled`);
	await choose(schedules.locator("#notes-main [hx-get^='/scheduled/'][hx-get$='/edit']").first());
	const form = schedules.locator("#notes-main form[data-note-form]");
	await form.locator("[name=title]").fill("Another title");
	await form.evaluate((node) => {
		node.querySelector("[name=repeat][value=weekly]").click();
		for (const day of node.querySelectorAll("[name=days]:checked")) {
			day.click();
		}
	});
	const save = form.locator("button[type=submit]");
	await save.scrollIntoViewIfNeeded();
	await press(save);
	await schedules.waitForTimeout(800);
	const again = await form.evaluate((node) => {
		const alert = node.querySelector("[role=alert]");
		const box = alert?.getBoundingClientRect();
		const front = box && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
		return {
			said: alert?.textContent.trim(),
			seen: alert?.contains(front) === true,
			title: node.elements.title.value,
			repeat: node.elements.repeat.value,
		};
	});
	check(
		`${name}: a form refused comes back as it was typed, and shows why to whoever pressed its Save`,
		again.said?.endsWith("Pick at least one day of the week.") &&
			again.seen &&
			again.title === "Another title" &&
			again.repeat === "weekly",
		JSON.stringify(again),
	);
	await schedules.close();
}

/**
 * A page shown again after a while, on a phone that slept say, connects again for what it missed and stays as the
 * reader left it: what they were writing in the open question's card `page` shows, in a message's editor or in a
 * dialog, and an open dialog itself. The transcript it shows is not sent again.
 */
async function checkWaking({ page, name, at, check }) {
	at("coming back after a while, writing");
	await page.evaluate(() => {
		window.stayed = true;
	});
	const lost = [];
	const drawn = [];
	for (const { where, open, field, leave } of [
		{ where: "a question's card", field: "#entries form.ask-own input[type=text]" },
		{
			where: "a message's editor",
			open: "#entries [data-edit-open]",
			field: "#entries [data-editing] textarea",
			leave: "#entries [data-editing] [data-edit-cancel]",
		},
		{
			where: "a dialog",
			open: "[data-dialog-open=settings-dialog]",
			field: "#settings-name",
			leave: "#settings-dialog [data-dialog-close]",
		},
	]) {
		if (open) {
			await press(page.locator(open).first());
		}
		const words = page.locator(field).first();
		await words.fill("typed for a while");
		drawn.push(...(await sleepAndWake(page)));
		if ((await words.inputValue()) !== "typed for a while") {
			lost.push(where);
		}
		if (leave) {
			await press(page.locator(leave).first());
		} else {
			await words.fill("");
		}
	}
	const closed = [];
	for (const opener of ["[data-rename]", "[data-project-pick]"]) {
		await page.locator("header [aria-haspopup=menu]").first().click();
		await page.locator(`[data-popover][aria-hidden=false] ${opener}`).first().click();
		await page.locator("dialog[open]").waitFor({ state: "attached", timeout: 10_000 });
		drawn.push(...(await sleepAndWake(page)));
		if ((await page.locator("dialog[open]").count()) === 0) {
			closed.push(opener);
		}
		await page.evaluate(() => document.querySelector("dialog[open]")?.close());
	}
	const stayed = await page.evaluate(() => window.stayed === true);
	check(
		`${name}: a page shown again after a while catches up and stays as the reader left it`,
		stayed && lost.length === 0 && closed.length === 0 && !drawn.includes("entries"),
		JSON.stringify({ stayed, lost, closed, drawn }),
	);
}

/**
 * Draws the transcript `page` shows again from what the server has now, as the stream's next snapshot would if every
 * block of it had changed.
 */
async function redrawTranscript(page) {
	await page.evaluate(async () => {
		const drawn = new DOMParser().parseFromString(await (await fetch(location.href)).text(), "text/html");
		const entries = document.getElementById("entries");
		for (const block of entries.querySelectorAll("[data-etag]")) {
			block.dataset.etag = "changed";
		}
		const swap = { swapStyle: "morph:innerHTML", swapDelay: 0, settleDelay: 0 };
		htmx.swap(entries, drawn.getElementById("entries").innerHTML, swap, { contextElement: entries });
	});
	await page.waitForTimeout(300);
}

/**
 * A card that waits keeps what the reader picked on it when the transcript is drawn again: on a proposed routine's,
 * which `page` shows, the model it answers with and that it is the family's.
 */
async function checkCard({ page, name, at, check }) {
	at("picking on a proposed routine's card");
	const card = page.locator("#entries form[data-ask]");
	await card.locator("select[name=entry]").selectOption({ label: "Deep" });
	await press(card.locator("input[name=family][value='1']"));
	await redrawTranscript(page);
	const posted = await card.evaluate((form) => {
		const data = new FormData(form);
		return { entry: data.get("entry"), family: data.get("family") };
	});
	check(
		`${name}: a routine's card keeps the model and the family picked on it as the transcript is drawn again`,
		posted.entry === "Deep" && posted.family === "1",
		JSON.stringify(posted),
	);
	// Its call waits in a turn still under way, which shows as one that ended: nothing runs, and it is the reader's turn.
	const waits = await page
		.waitForFunction(() => document.querySelector(`#threads li[data-waiting] a[href="${location.pathname}"]`), null, {
			timeout: 10_000,
		})
		.then(() => page.evaluate(() => document.querySelector('#live [data-busy="true"]') === null))
		.catch(() => false);
	check(`${name}: a conversation whose card is open waits for its reader, with nothing running`, waits);
}

/**
 * The keyboard stays with what shows, on a conversation with a file: Escape in a message's editor closes the editor
 * alone, beside the open panel; a file opened over a phone's page has the focus on a button that shows, and gives it
 * back to its chip, in the app pinned to the home screen too, whose first button waits for the file; back from the
 * viewer, the overview has it; and a closed sidebar is out of reach.
 */
async function checkKeyboard({ page, unworked, narrow, name, at, check }) {
	at("closing what is in front with Escape");
	const state = (tab = page) =>
		tab.evaluate(() => {
			const sidebar = document.getElementById("sidebar");
			const focused = document.activeElement;
			return {
				panel: document.getElementById("view").dataset.panel,
				editing: document.querySelector("#entries [data-editing]") !== null,
				sidebar: sidebar.inert === (sidebar.getAttribute("aria-hidden") === "true"),
				open: sidebar.getAttribute("aria-hidden") === "false",
				pane: focused
					.closest(".panel-pane")
					?.getAttributeNames()
					.find((attribute) => attribute.startsWith("data-panel-")),
				chip: focused.matches("#entries a[data-view-file]"),
			};
		});
	const pressEscape = async (tab = page) => {
		await tab.keyboard.press("Escape");
		await tab.waitForTimeout(300);
		return state(tab);
	};
	const openFile = async (tab) => {
		await tab.locator("#entries a[data-view-file]").first().press("Enter");
		await tab.waitForTimeout(300);
		return state(tab);
	};
	const loaded = await state();
	const toggle = page.locator("[data-panel-toggle]").first();
	if (narrow) {
		const pinned = await unworked.newPage();
		await pinned.addInitScript(() => {
			Object.defineProperty(Navigator.prototype, "standalone", { get: () => true });
			Navigator.prototype.canShare = () => true;
		});
		await pinned.route("**/files/**", async (route) => {
			await sleep(1000);
			await route.continue().catch(() => undefined);
		});
		await pinned.goto(page.url());
		const seen = [];
		for (const tab of [page, pinned]) {
			seen.push({ opened: await openFile(tab), closed: await pressEscape(tab) });
		}
		await pinned.close();
		check(
			`${name}: a file over a phone's page takes the focus, and closed gives it back`,
			seen.every(
				({ opened, closed }) => opened.pane === "data-panel-viewer" && closed.panel === undefined && closed.chip,
			),
			JSON.stringify(seen),
		);
	} else {
		await toggle.click();
		await press(page.locator("#entries [data-edit-open]").first());
		const edited = await pressEscape();
		check(
			`${name}: Escape in a message's editor closes the editor alone`,
			!edited.editing && edited.panel === "overview" && edited.open === loaded.open,
			JSON.stringify({ loaded, edited }),
		);
		await toggle.click();
	}
	await toggle.click();
	await page.locator("[data-panel-overview] a[data-view-file]").first().press("Enter");
	await page.waitForTimeout(300);
	const viewing = await state();
	const back = await pressEscape();
	await press(toggle);
	const left = await state();
	check(
		`${name}: Escape in the viewer goes back to the overview, which has the focus`,
		viewing.pane === "data-panel-viewer" && back.pane === "data-panel-overview",
		JSON.stringify({ viewing, back }),
	);
	check(
		`${name}: the sidebar is out of reach while it is closed, and only then`,
		loaded.sidebar && left.sidebar,
		JSON.stringify({ loaded, left }),
	);
}

/**
 * A box just ticked, or unticked, in the list note `note` holds keeps the focus, and what someone changes in the note
 * meanwhile comes in all the same, leaving the box as it is while its own change is on its way.
 */
async function checkTicks({ context, base, note, watch, name, at, check }) {
	at("ticking a box while the note changes elsewhere");
	const page = await open(context, `${base}/notes/${note}`, watch);
	await page.route("**/lines", async (route) => {
		await sleep(2000);
		await route.fallback();
	});
	const box = page.locator("#note-panel li.task input").first();
	const before = await box.isChecked();
	const saved = page.waitForResponse("**/lines", { timeout: 10_000 });
	await box.click();
	const summary = `changed for the ${name} check`;
	await page.evaluate(async (words) => {
		const note = `/notes/${document.getElementById("note-panel").dataset.noteId}`;
		const form = await (await fetch(`${note}/edit/details`)).text();
		const typed = new FormData(new DOMParser().parseFromString(form, "text/html").querySelector("form"));
		typed.set("summary", words);
		const headers = { "hx-request": "true" };
		await fetch(`${note}/details`, { method: "POST", headers, body: new URLSearchParams(typed) });
	}, summary);
	const came = await page
		.locator("#note-details", { hasText: summary })
		.waitFor({ timeout: 1500 })
		.then(() => true)
		.catch(() => false);
	const state = async () => ({
		changed: (await box.isChecked()) !== before,
		focused: await box.evaluate((input) => input === document.activeElement),
	});
	const meanwhile = await state();
	await saved;
	await page.waitForTimeout(500);
	const after = await state();
	check(
		`${name}: a box just ticked lets the note's changes in, and stays as it is while its own is on its way`,
		came && meanwhile.changed && meanwhile.focused && after.changed,
		JSON.stringify({ came, meanwhile, after }),
	);
	await page.close();
}

/**
 * A box ticked, or unticked, on a line someone else changes the same way first, note `note`'s first one: the reader's
 * change is refused, since the line no longer reads as they saw it, and the box shows what the note holds, not what it
 * showed before. A refusal is an error in the console: the page is not watched for them.
 */
async function checkRefusedTick({ context, base, note, name, at, check }) {
	at("ticking a box someone else ticks first");
	const page = await open(context, `${base}/notes/${note}`);
	const box = page.locator("#note-panel li.task input").first();
	const before = await box.isChecked();
	await page.route("**/lines", async (route) => {
		// Someone else's change of the line, sent first and drawn while the reader's is on its way.
		await route.fetch();
		await page.waitForTimeout(700);
		await route.fallback();
	});
	const answer = page.waitForResponse("**/lines", { timeout: 10_000 });
	await box.click();
	const status = (await answer).status();
	await page.waitForTimeout(300);
	const after = await box.isChecked();
	check(
		`${name}: a box whose change is refused shows what the note holds`,
		status === 409 && after !== before,
		JSON.stringify({ status, before, after }),
	);
	await page.close();
}

/**
 * A form being filled in keeps its words, whatever is drawn around it, until it is closed: a note's text, on the note's
 * page `page` shows, as its title is changed from the form beside it, and a routine's prompt as its page is read
 * again. That text is then saved, under the new title. A form nothing was typed in stays open as the note is read
 * again, and gives way to an earlier version put back.
 */
async function checkForms({ page, look, name, at, check }) {
	at("filling in two of a note's forms at once");
	// The width's own: the other widths fill in the same note's, and words it holds already are nothing to keep.
	const words = `typed for a while on ${name}`;
	const kept = async (field) => {
		await field.page().waitForTimeout(500);
		return (await field.count()) === 1 && (await field.inputValue()) === words;
	};
	/** Presses a button once htmx has bound it, 20 ms after an answer drew it: a press before that does nothing. */
	const pressBound = (within, selector) =>
		within
			.locator(selector)
			.first()
			.evaluate(async (button) => {
				await new Promise((resolve) => setTimeout(resolve, 100));
				button.click();
			});
	/** Reads a part of a page again, as the page does once nothing holds back what changed (public/app/notes.js). */
	const readAgain = (region) =>
		region.evaluate(({ id, dataset }) =>
			htmx.ajax("GET", dataset.refresh ?? `/notes/${dataset.noteId}/main`, {
				target: `#${id}`,
				swap: "morph:innerHTML",
			}),
		);
	const panel = page.locator("#note-panel");
	const title = panel.locator("#note-title-field");
	const text = panel.locator("#note-body textarea");
	/** Whether the note shows its text again, no form in its place, and whether that text is the words typed. */
	const shown = async () => {
		const closed = await text
			.waitFor({ state: "detached", timeout: 5_000 })
			.then(() => true)
			.catch(() => false);
		return { closed, typed: closed && (await panel.locator("#note-body").textContent()).includes(words) };
	};
	await pressBound(panel, "#note-details [hx-get*='/edit/details']");
	await pressBound(panel, "#note-body [hx-get$='/edit/body']");
	await title.waitFor({ timeout: 10_000 });
	await text.waitFor({ timeout: 10_000 });
	// htmx gives a form the focus 20 ms after an answer drew it: words typed in the other one meanwhile would go there.
	await page.waitForTimeout(100);
	await text.fill(words);
	await title.fill(`${await title.inputValue()}, renamed`);
	await pressBound(panel, "#note-details button[type=submit]");
	await title.waitFor({ state: "detached", timeout: 10_000 });
	const besideTitle = await kept(text);
	if (besideTitle) {
		await pressBound(panel, "#note-body button[type=submit]");
	}
	const saved = await shown();
	if (!saved.closed) {
		await pressBound(panel, "#note-body [hx-get$='/main']");
	}
	await pressBound(panel, "#note-body [hx-get$='/edit/body']");
	await text.waitFor({ timeout: 10_000 });
	await readAgain(panel);
	const justOpened = (await text.count()) === 1;
	await pressBound(panel, "[hx-post*='/versions/'][hx-post$='/restore']");
	const restored = await shown();

	at("filling in a routine's form");
	const routines = await look("/scheduled");
	const routine = routines.locator("#notes-main .routine").first();
	await pressBound(routine, ".dropdown-menu > button");
	await pressBound(routine, "[hx-get$='/edit']");
	const prompt = routines.locator("#notes-main .routine-form textarea[name=prompt]");
	await prompt.fill(words);
	await readAgain(routines.locator("#notes-main"));
	const besideRead = await kept(prompt);
	// A date half typed, then hidden by another choice: the browser holds the form back, and says nothing of it.
	const repeats = (value) =>
		routines.locator(`.routine-form [name=repeat][value=${value}]`).evaluate((box) => box.click());
	await repeats("once");
	const date = routines.locator(".routine-form [name=date]");
	await date.fill("");
	await date.focus();
	await routines.keyboard.type("1");
	const half = await date.evaluate(({ validity }) => validity.badInput);
	await repeats("daily");
	const held = await routines
		.locator(".routine-form form")
		.evaluate((form) => [...form.elements].filter((one) => !one.checkValidity()).map((one) => one.name));
	await routines.close();
	check(
		`${name}: a date half typed, then hidden, holds no form back`,
		half && held.length === 0,
		JSON.stringify({ half, held }),
	);
	check(
		`${name}: a form being filled in keeps its words, whatever is drawn around it`,
		besideTitle && besideRead,
		JSON.stringify({ besideTitle, besideRead }),
	);
	check(`${name}: a form just opened stays open when the page is read again`, justOpened, "it closed by itself");
	check(`${name}: a note's text typed before its title changed is saved`, saved.typed, JSON.stringify(saved));
	check(
		`${name}: an earlier version put back takes the place of a form nothing was typed in`,
		restored.closed && !restored.typed,
		JSON.stringify(restored),
	);
}

/**
 * A fold a page's search opened closes with it, though the page was drawn again meanwhile: the Notes page's archive,
 * once the note open on `page` is archived.
 */
async function checkPageSearch({ page, base, name, at, check }) {
	at("searching the archive on the Notes page");
	const title = await page.evaluate(async () => {
		const { noteId } = document.getElementById("note-panel").dataset;
		await fetch(`/notes/${noteId}/archive`, { method: "POST", headers: { "hx-request": "true" } });
		return document.querySelector("#note-details .note-title").textContent;
	});
	await page.goto(`${base}/notes`);
	const archive = page.locator("#notes-archived");
	const isOpen = () => archive.evaluate((fold) => fold.open);
	const before = await isOpen();
	await page.fill("#page-search", title);
	const searching = await isOpen();
	await page.evaluate(() => {
		const { refresh } = document.getElementById("notes-main").dataset;
		htmx.ajax("GET", refresh, { target: "#notes-main", swap: "morph:innerHTML" });
	});
	await page.waitForTimeout(500);
	const drawnAgain = await isOpen();
	await page.fill("#page-search", "");
	const cleared = await isOpen();
	check(
		`${name}: a fold the page's search opened closes with it`,
		!before && searching && drawnAgain && !cleared,
		JSON.stringify({ before, searching, drawnAgain, cleared }),
	);
}

/**
 * Two documents added to a library at once, or the second while the first is on its way, the first refused: why is said
 * once the second is in, and stays though the page was drawn again. Without a sandbox the instance has no library: a
 * section of its markup stands in for one, on the page whose stream has the least to say, and the answers are made up.
 * A refusal is an error in the console: the page is not watched for them.
 */
async function checkLibrary({ context, base, name, at, check }) {
	at("adding two documents, the first refused");
	const page = await open(context, `${base}/scheduled`);
	const section = (documents) =>
		`<section class="library"><p role="status" data-library-status hidden></p>
		<input type="file" multiple data-library-upload="/notes/1/files" data-uploading="{name}…" data-failed="{name}?" data-refused="{name}: {reason}" data-unread="unread">
		<ul>${documents}</ul></section>`;
	const answer = (status, body) => (route) => route.fulfill({ status, contentType: "text/html; charset=utf-8", body });
	const refused = '<li class="file-chip" data-refused><span class="file-chip-meta">too large</span></li>';
	const uploaded = '<li class="file-chip" data-upload><input type="hidden" name="file" value="b"></li>';
	const late = async (route) => {
		await sleep(300);
		await answer(413, refused)(route);
	};
	const upload = { "a.txt": late, "b.txt": answer(200, uploaded) };
	await page.route("**/files", (route) => upload[route.request().headers()["x-file-name"]](route));
	await page.route("**/notes/1/files", answer(200, section("<li>b.txt</li>")));
	await page.evaluate((markup) => {
		document.getElementById("notes-main").innerHTML = markup;
	}, section(""));
	const buffer = Buffer.from("words");
	const files = Object.keys(upload).map((file) => ({ name: file, mimeType: "text/plain", buffer }));
	const line = page.locator("#notes-main [data-library-status]");
	const said = async () => ((await line.isVisible()) ? await line.textContent() : undefined);
	const added = () => page.waitForResponse("**/notes/1/files", { timeout: 10_000 });
	const once = added();
	await page.setInputFiles("#notes-main input[data-library-upload]", files);
	await once;
	await page.waitForTimeout(300);
	await page.evaluate((markup) => {
		const main = document.getElementById("notes-main");
		const swap = { swapStyle: "morph:innerHTML", swapDelay: 0, settleDelay: 0 };
		htmx.swap(main, markup, swap, { contextElement: main });
	}, section("<li>b.txt, described</li>"));
	await page.waitForTimeout(300);
	const together = await said();
	const again = added();
	for (const file of files) {
		await page.setInputFiles("#notes-main input[data-library-upload]", file);
	}
	await again;
	await page.waitForTimeout(300);
	const meanwhile = await said();
	check(
		`${name}: a document refused says why, once those added with it, or picked meanwhile, are in`,
		together === "a.txt: too large" && meanwhile === together,
		JSON.stringify({ together, meanwhile }),
	);

	at("adding a document the browser cannot read");
	// As a folder dropped: its upload gets no answer, and none of it can be read.
	upload["a.txt"] = (route) => route.abort();
	await page.evaluate(() => {
		File.prototype.stream = () => new ReadableStream({ start: (reading) => reading.error(new Error("a folder")) });
	});
	await page.setInputFiles("#notes-main input[data-library-upload]", files[0]);
	await line
		.filter({ hasText: "unread" })
		.waitFor({ timeout: 10_000 })
		.catch(() => {});
	const unread = { said: await said(), toasts: await page.locator("#toaster .toast:not([aria-hidden=true])").count() };
	await page.evaluate(() => delete File.prototype.stream);
	check(
		`${name}: a document the browser cannot read says so, not that Mamilou is away`,
		unread.said === "a.txt: unread" && unread.toasts === 0,
		JSON.stringify(unread),
	);

	at("leaving a page as documents are added to it");
	const from = [];
	await page.route("**/notes/1/files", async (route) => {
		const { pathname } = new URL(route.request().headers()["hx-current-url"]);
		from.push(pathname);
		// As the server does: with the page the change came from.
		await answer(200, pathname === "/scheduled" ? section(`<li>${from.length}</li>`) : "Another page")(route);
	});
	upload["a.txt"] = async (route) => {
		await sleep(300);
		await answer(200, uploaded)(route);
	};
	await page.setInputFiles("#notes-main input[data-library-upload]", files);
	await press(page.locator('#sidebar a[href="/notes"]'));
	await page.waitForURL(`${base}/notes`);
	await idle(page);
	for (let tries = 0; tries < 20 && from.length < files.length; tries++) {
		await sleep(100);
	}
	check(
		`${name}: documents on their way as the reader leaves are all added, to the page they were picked on`,
		from.join() === "/scheduled,/scheduled",
		from.join() || "none came",
	);

	at("coming back to a page Mamilou was updated since");
	const outdated = { contentType: "text/event-stream", body: "event: outdated\ndata: \n\n" };
	await page.route("**/stream", (route) => route.fulfill(outdated));
	await page.goBack();
	await idle(page);
	let arrive;
	upload["a.txt"] = (route) =>
		new Promise((resolve) => {
			arrive = () => resolve(answer(200, uploaded)(route));
		});
	await page.setInputFiles("#notes-main input[data-library-upload]", files[0]);
	const loaded = page
		.waitForEvent("load", { timeout: 15_000 })
		.then(() => true)
		.catch(() => false);
	const stays = await sleepAndWake(page)
		.then(() => true)
		.catch(() => false);
	const last = added().catch(() => {});
	arrive();
	await last;
	await page.waitForTimeout(300);
	// The page goes as it wakes.
	await sleepAndWake(page).catch(() => {});
	check(
		`${name}: a page Mamilou was updated since loads again as its reader comes back, once their document is added`,
		stays && (await loaded),
		JSON.stringify({ stays, loaded: await loaded }),
	);
	await page.close();
}

/**
 * A message being corrected keeps its editor and what is typed in it while an answer runs, to someone else's message
 * say: sending it, by Enter too, waits for the end. Taken by the server though its answer was lost, then sent with
 * other words, it says those.
 */
async function checkEditor({ page, name, at, check }) {
	at("correcting a message while an answer runs");
	const message = page.locator("#entries .own-message").first();
	await press(message.locator("[data-edit-open]"));
	const box = message.locator("form[data-edit] textarea");
	const words = "typed for a while";
	await box.fill(words);
	let sent = 0;
	page.on("request", (request) => {
		sent += request.url().endsWith("/edit") ? 1 : 0;
	});
	const editor = () =>
		message.evaluate((node) => {
			const form = node.querySelector("form[data-edit]");
			return {
				typed: form?.elements.text.value,
				shows: form?.checkVisibility() === true,
				waits: form?.querySelector("button[type=submit]").disabled,
			};
		});
	const busy = (state) =>
		page.waitForFunction((wanted) => document.getElementById("view").dataset.busy === wanted, state, {
			timeout: 20_000,
		});
	// One that takes the faux model a few seconds to answer.
	const theirs = "Someone else wrote this while the first message was being corrected. ".repeat(3);
	await page.evaluate(async (text) => {
		const body = new URLSearchParams({ text, requestId: crypto.randomUUID() });
		await fetch(`${location.pathname}/messages`, { method: "POST", headers: { "hx-request": "true" }, body });
	}, theirs);
	await busy("true");
	await page.waitForTimeout(300);
	const running = await editor();
	if (running.shows && (await page.evaluate(() => matchMedia("(pointer: fine)").matches))) {
		await box.press("Enter");
	}
	await busy("false");
	await page.waitForTimeout(500);
	const over = await editor();
	check(
		`${name}: a message being corrected keeps its editor while an answer runs`,
		[running, over].every(({ typed, shows }) => typed === words && shows) && running.waits && !over.waits && sent === 0,
		JSON.stringify({ running, over, sent }),
	);
	at("sending an edit again with other words");
	const original = new URL(page.url()).pathname;
	await message.locator("form[data-edit]").evaluate(async (form) => {
		const body = new URLSearchParams(new FormData(form));
		await fetch(form.getAttribute("hx-post"), { method: "POST", headers: { "hx-request": "true" }, body });
	});
	await box.fill("other words");
	await press(message.locator("form[data-edit] button[type=submit]"));
	await page.waitForURL((url) => /^\/c\/\d+$/.test(url.pathname) && url.pathname !== original, { timeout: 20_000 });
	await idle(page);
	const said = await page.locator("#entries .bubble-own").first().textContent();
	check(`${name}: an edit sent again with other words says them`, said.trim() === "other words", said);
}

/**
 * The draft page as the browser keeps it for Back, once its first message has opened its thread: it starts again,
 * rather than wait for an answer it had. That is where the browser loads each page, having no Navigation API
 * (app/navigate.js). The thread opens nowhere here, so the page stays as it was left, and is not watched for that
 * failed navigation.
 */
async function checkKept({ context, base, name, at, check }) {
	at("going back to the draft page the browser kept");
	const page = await open(context, `${base}/`, (tab) =>
		tab.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined })),
	);
	await page.route(/\/c\/\d+$/, (route) => route.fulfill({ status: 204 }));
	await page.fill("#composer textarea[name=text]", "a first message");
	const opened = page.waitForRequest(/\/c\/\d+$/, { timeout: 10_000 });
	await page.locator("#composer [data-send]").click();
	await opened;
	await page.waitForTimeout(300);
	await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
	await page.waitForTimeout(1500);
	await page.fill("#composer textarea[name=text]", "another");
	const left = await page.evaluate(() => ({
		waiting: document.querySelectorAll(".htmx-request").length,
		pending: document.querySelectorAll("#pending-messages > *").length,
		ready: !document.querySelector("#composer [data-send]").disabled,
	}));
	check(
		`${name}: the draft page the browser kept can send again`,
		left.waiting === 0 && left.pending === 0 && left.ready,
		JSON.stringify(left),
	);
	await page.close();

	at("going back to the draft page with its message on its way");
	const going = await open(context, `${base}/`);
	let sent = 0;
	await going.route("**/messages", async (route) => {
		sent += 1;
		await sleep(1500);
		await route.fallback().catch(() => undefined);
	});
	await going.fill("#composer textarea[name=text]", "a message on its way");
	await going.locator("#composer [data-send]").click();
	await going.waitForTimeout(500);
	await going.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
	const arrived = await going
		.waitForURL(/\/c\/\d+$/, { timeout: 10_000 })
		.then(() => true)
		.catch(() => false);
	check(
		`${name}: a page the browser kept with its message on its way lets it arrive`,
		arrived && sent === 1,
		JSON.stringify({ arrived, sent }),
	);
	await going.close();
}

/**
 * For a page before it loads: a voice of the device that reads in silence and never ends, whatever the browser has.
 * What it reads last is kept, for a check to have it fail.
 */
function silentVoice() {
	window.silenced = 0;
	const voices = ["en-GB", "fr-FR"].map((lang) => ({
		lang,
		name: lang,
		localService: true,
		default: lang === "en-GB",
	}));
	const synth = Object.assign(new EventTarget(), {
		getVoices: () => voices,
		speak: (utterance) => {
			window.spoken = utterance;
		},
		cancel: () => {
			window.silenced += 1;
		},
	});
	Object.defineProperty(window, "speechSynthesis", { configurable: true, value: synth });
	window.SpeechSynthesisUtterance = class extends EventTarget {};
}

/** Makes a page keep nothing in view in place by itself as what is above changes height, as Safari does before 27. */
const withoutAnchoring = () => {
	const { supports } = CSS;
	CSS.supports = (...asked) => !asked[0].includes("overflow-anchor") && supports.apply(CSS, asked);
	const sheet = new CSSStyleSheet();
	sheet.replaceSync("* { overflow-anchor: none !important; content-visibility: visible !important; }");
	document.adoptedStyleSheets = [sheet];
};

/**
 * Goes up `page`'s transcript a little at a time, from its end to its start: how far what the reader sees moved at each
 * step but by their own scroll, for the turns above that take their own heights as they come near.
 */
const jumpsGoingUp = (page) =>
	page.evaluate(async () => {
		const el = document.getElementById("scroller");
		const drawn = () =>
			new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done))));
		el.scrollTop = el.scrollHeight;
		await drawn();
		const jumps = [];
		while (el.scrollTop > 0) {
			const middle = innerHeight / 2;
			const seen = [...document.querySelectorAll("#entries .transcript > *")].find(
				(block) => block.getBoundingClientRect().bottom > middle,
			);
			const before = seen.getBoundingClientRect().top;
			const by = Math.min(150, el.scrollTop);
			el.scrollTop -= by;
			await drawn();
			jumps.push(Math.round(seen.getBoundingClientRect().top - before - by));
		}
		return jumps;
	});

/**
 * The context's own long conversation, `path`, opens on its last words, the others' places above them. Its stream, held
 * back here, then brings those before in their places, and what the reader sees stays where it is, at the end or
 * further up, whether the browser sees to that or the page does. So it does as they go up to the start.
 */
async function checkOpening({ context, base, path, name, at, check }) {
	at("opening a long conversation");
	const rounds = [];
	let jumps;
	for (const { up, anchoring } of [
		{ up: 0, anchoring: true },
		{ up: 150, anchoring: true },
		{ up: 150, anchoring: false },
	]) {
		const page = await context.newPage();
		if (!anchoring) {
			await page.addInitScript(withoutAnchoring);
		}
		let bring;
		const held = new Promise((resolve) => {
			bring = resolve;
		});
		await page.route(`${base}${path}/stream`, async (route) => {
			await held;
			await route.continue();
		});
		await page.goto(`${base}${path}`);
		await page.waitForTimeout(300);
		// The page holds the end as it opens, until the reader touches anything.
		await page.keyboard.press("Shift");
		await page.evaluate((by) => {
			document.getElementById("scroller").scrollTop -= by;
		}, up);
		await page.waitForTimeout(100);
		const seen = () =>
			page.evaluate(() => {
				const messages = document.querySelectorAll("#entries .own-message");
				return {
					messages: messages.length,
					first: messages[0].textContent.includes("message 1 of a long conversation"),
					places: document.querySelectorAll("#entries .transcript > :empty").length,
					last: messages[messages.length - 1].textContent.includes("and what time is it?"),
					at: Math.round(messages[messages.length - 1].getBoundingClientRect().top),
				};
			});
		const opened = await seen();
		bring();
		await whole(page, 10_000);
		await page.waitForTimeout(200);
		rounds.push({ opened, whole: await seen() });
		jumps ??= await jumpsGoingUp(page);
		await page.close();
	}
	check(
		`${name}: a long conversation opens on its last words, and those before come above without moving them`,
		rounds.every(
			({ opened, whole }) =>
				opened.last &&
				opened.places > 0 &&
				!opened.first &&
				whole.first &&
				whole.places === 0 &&
				whole.messages === opened.messages &&
				Math.abs(whole.at - opened.at) <= 1,
		),
		JSON.stringify(rounds),
	);
	check(
		`${name}: a reader who goes up a long conversation sees it move by their own scroll alone`,
		jumps.length > 3 && jumps.every((jump) => Math.abs(jump) <= 1),
		JSON.stringify(jumps),
	);
}

/**
 * Going from page to page while the page stays (app/navigate.js), between `from`, the context's own long conversation,
 * `to` and others. A recording ended by leaving puts its words in the composer they were said in, an answer read aloud
 * is read on, and coming back, the page is as the reader left it, caught up with what was said there meanwhile. A
 * notification they tap goes through the page too. What
 * they type as a new chat's message leaves follows it into its conversation. A page Mamilou does not answer says it is
 * coming, and comes. One she does not have is the browser's to load. A page left long ago goes from memory, which only
 * Chromium can be asked to clear.
 */
async function checkGoing({ context, engine, base, from, to, late, name, at, check }) {
	at("going from page to page");
	const errors = [];
	const page = await open(context, `${base}${from}`, async (tab) => {
		tab.on("pageerror", (error) => errors.push(error.message));
		await tab.addInitScript(silentVoice);
		// Never answered, or it would have come ahead.
		await tab.route(`${base}${late}`, (route) => route.abort());
	});
	await stubRecording(page);
	await page.evaluate(() => {
		window.stayed = true;
	});
	const goTo = async (path) => {
		await press(page.locator(`#sidebar a[href="${path}"]`).last());
		await page.waitForURL(`${base}${path}`);
		await idle(page);
	};
	const goBack = async () => {
		await page.goBack();
		await idle(page);
	};
	/** Sends a new chat's first message, and waits for the conversation it makes, and its answer. */
	const begin = async (text) => {
		await page.fill("#composer textarea[name=text]", text);
		await press(page.locator("#composer [data-send]"));
		await page.waitForURL(/\/c\/\d+$/, { timeout: 10_000 });
		await started(page);
		await idle(page);
	};
	/** What the page shows: of the transcript, where its third question is from the top of the screen. */
	const shown = () =>
		page.evaluate(() => ({
			stayed: window.stayed === true,
			views: document.querySelectorAll("#view").length,
			title: document.title,
			heading: document.querySelector("#thread-title").textContent.trim(),
			open: document.querySelector('#threads [aria-current="page"]')?.getAttribute("href"),
			focus: document.activeElement.name || document.activeElement.id,
			text: document.getElementById("composer").elements.text.value,
			files: document.querySelectorAll("#composer-files [data-upload]").length,
			question: Math.round(document.querySelectorAll("#entries .own-message")[2]?.getBoundingClientRect().top),
			reading: document.getElementById("stop-reading").checkVisibility(),
			marked: document.querySelectorAll("#entries [data-speak][data-reading]").length,
			silenced: window.silenced,
		}));
	const mouse = await page.evaluate(() => matchMedia("(hover: hover)").matches);

	// Where the browser can record.
	if (await page.evaluate(() => document.documentElement.dataset.dictation !== undefined)) {
		at("leaving a conversation while dictating");
		await startRecording(page);
		await page.waitForTimeout(300);
		await goTo(to);
		await page.waitForFunction(() => window.__transcriptions.length === 1, null, { timeout: 5000 }).catch(() => {});
		await page.waitForTimeout(200);
		const beside = await shown();
		await goBack();
		const dictated = await shown();
		check(
			`${name}: words dictated as the reader goes to another conversation wait in the composer they were said in`,
			beside.text === "" && dictated.text === "transcribed words",
			JSON.stringify({ beside: beside.text, dictated: dictated.text }),
		);

		at("starting a conversation while what was said in another is transcribed");
		await page.fill("#composer textarea[name=text]", "");
		const transcribe = await held(page, "__transcribed");
		await startRecording(page);
		await goTo("/");
		await begin("hello there");
		await transcribe();
		await page.waitForTimeout(200);
		const begun = await shown();
		await goTo(from);
		const spoken = await shown();
		check(
			`${name}: words transcribed as a new chat's first message leaves go to the conversation they were said in`,
			begun.text === "" && spoken.text === "transcribed words",
			JSON.stringify({ begun: begun.text, spoken: spoken.text }),
		);

		at("starting a conversation as the browser asks for the microphone");
		await page.fill("#composer textarea[name=text]", "");
		const grant = await held(page, "__granted");
		await goTo("/");
		await press(page.locator("[data-dictate]"));
		await begin("hello again");
		await grant();
		await page.waitForTimeout(200);
		const listening = await page.evaluate(() => document.getElementById("composer").dataset.dictating);
		check(
			`${name}: a microphone granted after a new chat's first message left listens for its conversation`,
			listening === "recording",
			listening,
		);
		await goTo(from);
		await page.fill("#composer textarea[name=text]", "");
	}

	at("leaving a conversation while it is read aloud");
	await press(page.locator("#entries [data-speak]").last());
	const read = await shown();
	await goTo(to);
	const heard = await shown();
	await goBack();
	const found = await shown();
	await press(page.locator("#stop-reading"));
	const silent = await shown();
	check(
		`${name}: an answer is read on from page to page, with the button that stops it on each`,
		[read, heard, found].every(({ reading, silenced }) => reading && silenced === read.silenced) &&
			read.marked > 0 &&
			found.marked === read.marked &&
			!silent.reading &&
			silent.marked === 0 &&
			silent.silenced > read.silenced,
		JSON.stringify({ read, heard, found, silent }),
	);
	await press(page.locator("#entries [data-speak]").last());
	await goTo(to);
	await press(page.locator("#stop-reading"));
	await goBack();
	const stopped = await shown();
	check(
		`${name}: an answer stopped on another page can be read again on its own`,
		!stopped.reading && stopped.marked === 0,
		JSON.stringify(stopped),
	);
	await press(page.locator("#entries [data-speak]").last());
	await page.evaluate(() =>
		window.spoken.dispatchEvent(Object.assign(new Event("error"), { error: "synthesis-failed" })),
	);
	const said = await page.locator("#toaster .toast:not([aria-hidden=true]) h2").allTextContents();
	const failed = { ...(await shown()), said };
	check(
		`${name}: a voice that fails as it reads says so`,
		!failed.reading && failed.marked === 0 && failed.said.join() === "Couldn't read this aloud",
		JSON.stringify(failed),
	);

	at("leaving a conversation with a message half written");
	await page.fill("#composer textarea[name=text]", "half a message");
	await page.setInputFiles("#composer input[type=file]", {
		name: "list.txt",
		mimeType: "text/plain",
		buffer: Buffer.from("milk"),
	});
	await page.evaluate(() => {
		const scroller = document.getElementById("scroller");
		scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
		document.querySelectorAll("#entries .own-message")[2].scrollIntoView();
	});
	await page.waitForTimeout(500);
	const left = await shown();
	await goTo(to);
	const other = await shown();
	const words = `said from another device, ${name}`;
	await post(base, `${from}/messages`, { text: words, requestId: randomUUID() });
	await goBack();
	const caughtUp = await page
		.waitForFunction((said) => document.getElementById("scroller").textContent.includes(said), words, {
			timeout: 10_000,
		})
		.then(() => true)
		.catch(() => false);
	const back = await shown();
	check(
		`${name}: another conversation takes the page's place, its row lit, the focus in its composer or on its title`,
		other.stayed &&
			other.views === 1 &&
			other.title !== left.title &&
			other.heading !== left.heading &&
			other.open === to &&
			other.text === "" &&
			other.files === 0 &&
			other.focus === (mouse ? "text" : "thread-title"),
		JSON.stringify(other),
	);
	check(
		`${name}: a conversation come back to is as the reader left it, and catches up`,
		caughtUp &&
			back.stayed &&
			back.title === left.title &&
			back.open === from &&
			back.text === "half a message" &&
			back.files === 1 &&
			Math.abs(back.question - left.question) <= 2,
		JSON.stringify({ caughtUp, left, back }),
	);
	await idle(page);
	await press(page.locator("#composer-files [data-remove-file]"));
	await page.fill("#composer textarea[name=text]", "");

	// As the service worker asks (public/sw.js), of a page that has gone elsewhere than where it was loaded.
	at("tapping a notification");
	await goTo(to);
	const answered = await page.evaluate(
		(url) =>
			new Promise((resolve) => {
				const { port1, port2 } = new MessageChannel();
				port1.onmessage = ({ data }) => resolve(data);
				setTimeout(resolve, 2000, "nothing");
				navigator.serviceWorker.dispatchEvent(
					new MessageEvent("message", { data: { type: "go", url }, ports: [port2] }),
				);
			}),
		`${base}${from}`,
	);
	await page.waitForURL(`${base}${from}`, { timeout: 5000 }).catch(() => {});
	await idle(page);
	const tapped = await shown();
	check(
		`${name}: a notification tapped opens its conversation in the page that is open, which stays`,
		answered === true && tapped.stayed && tapped.open === from && tapped.title === left.title,
		JSON.stringify({ answered, tapped }),
	);

	at("typing on as a new chat's first message leaves");
	await press(page.locator("[data-new-chat]").last());
	await page.waitForURL(`${base}/`);
	await idle(page);
	await page.route("**/messages", async (route) => {
		await sleep(400);
		await route.continue();
	});
	await page.locator("#composer textarea[name=text]").focus();
	await page.keyboard.insertText("a first message");
	await page.locator("#composer [data-send]").click();
	await page.locator("#composer textarea[name=text]").focus();
	await page.keyboard.insertText("and one more thing");
	await page.waitForURL(/\/c\/\d+$/, { timeout: 10_000 });
	await page.waitForFunction(() => document.getElementById("view").dataset.path === location.pathname);
	const followed = await shown();
	await page.unroute("**/messages");
	await idle(page);
	await goBack();
	const fresh = await shown();
	check(
		`${name}: what is typed as a new chat's message leaves follows it into its conversation, and Back is a new chat`,
		followed.stayed &&
			followed.text === "and one more thing" &&
			followed.focus === "text" &&
			fresh.stayed &&
			fresh.text === "" &&
			fresh.title !== followed.title,
		JSON.stringify({ followed, fresh }),
	);

	at("going back at once from a page that Mamilou does not answer");
	const undone = await page.evaluate(async (path) => {
		const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
		document.querySelector(`#threads a[href="${path}"]`).click();
		// The address changes a moment after the click, later on a busy machine: going back before that would go back from
		// the page the reader is still on.
		for (let tries = 0; tries < 200 && location.pathname !== path; tries++) {
			await wait(5);
		}
		await wait(50);
		history.back();
		await wait(300);
		return { path: location.pathname, coming: document.querySelector("#view[data-coming]") !== null };
	}, late);
	check(
		`${name}: a page the reader went back from before it said it was coming does not show`,
		undone.path === "/" && !undone.coming,
		JSON.stringify(undone),
	);

	at("going to a page that Mamilou does not answer");
	await press(page.locator(`#threads a[href="${late}"]`));
	const waiting = await page
		.waitForFunction(
			() =>
				document.querySelector("#view[data-coming] [data-coming-title]")?.textContent &&
				document.querySelector('#toaster .toast:not([aria-hidden="true"])'),
			null,
			{ timeout: 10_000 },
		)
		.then(() => true)
		.catch(() => false);
	await goBack();
	const away = await shown();
	await page.goForward();
	await page.waitForTimeout(500);
	await page.keyboard.press("Control+k");
	await page.unroute(`${base}${late}`);
	await page.locator("#entries .own-message").first().waitFor({ state: "attached", timeout: 10_000 });
	const came = {
		...(await shown()),
		left: await page.locator('#view[data-coming], #toaster .toast:not([aria-hidden="true"])').count(),
		searching: await page.locator("#search-dialog[open]").count(),
	};
	await page.keyboard.press("Escape");
	check(
		`${name}: a page Mamilou does not answer says it is coming, lets the reader go back, and comes`,
		waiting && away.title === fresh.title && came.left === 0 && came.stayed && came.open === late,
		JSON.stringify({ waiting, away, came }),
	);
	check(`${name}: a search opened while a page is on its way stays open as it comes`, came.searching === 1);

	if (engine === "chromium") {
		at("going through more pages than are kept");
		await page.evaluate(() => {
			window.first = new WeakRef(document.getElementById("view"));
		});
		for (const path of ["/notes", "/scheduled", "/apps", "/projects", "/"]) {
			await goTo(path);
		}
		const session = await context.newCDPSession(page);
		await session.send("HeapProfiler.collectGarbage");
		await session.detach();
		const freed = await page.evaluate(() => window.first.deref() === undefined);
		check(`${name}: a page left before several others is let go of`, freed);
	}

	at("following a link to a conversation that is gone");
	await Promise.all([page.waitForEvent("load"), follow(page, "/c/999999")]);
	const gone = await page.evaluate(() => ({ stayed: window.stayed === true, path: location.pathname }));
	check(
		`${name}: a page that is not there is the browser's to load, and none of this raises an error`,
		!gone.stayed && gone.path === "/c/999999" && errors.length === 0,
		JSON.stringify({ gone, errors }),
	);
	await page.close();
}

/**
 * What is on its way or in front of a page as the reader goes to another: a note that opens slowly and `app`'s screen are
 * there as they come back, and nowhere else; the panel they keep open is open beside the next conversation, though a
 * file took its place; and at a tablet's width, where the panel covers a sidebar that stays, that one is within reach
 * again while the next page is awaited. Once Mamilou was updated, a page loads whole, unless something would be lost.
 * `from` is a conversation with a file, `to` another, the reader's own.
 */
async function checkLeaving({ context, base, from, to, app, narrow, name, at, check }) {
	at("leaving a page as a note opens on it");
	const errors = [];
	const page = await open(context, `${base}/notes`, (tab) => {
		tab.on("pageerror", (error) => errors.push(error.message));
	});
	const slowly = async (route) => {
		await sleep(600);
		await route.continue();
	};
	const goTo = async (path) => {
		await follow(page, path);
		await page.waitForFunction((there) => document.getElementById("view").dataset.path === there, path);
	};
	const goBack = async () => {
		await page.goBack();
		await idle(page);
	};
	const note = () => page.evaluate(() => document.getElementById("note-panel")?.dataset.noteId);
	await page.route("**/notes/*/panel", slowly);
	await press(page.locator("#notes-main [data-note-row] a").first());
	await goTo(from);
	await page.waitForTimeout(900);
	const beside = await note();
	await goBack();
	const opened = await note();
	check(
		`${name}: a note that still opens as the reader goes elsewhere is there when they come back, and only there`,
		beside === undefined && opened !== undefined && page.url() === `${base}/notes/${opened}` && errors.length === 0,
		JSON.stringify({ beside, opened, url: page.url(), errors }),
	);

	at("leaving the Notes page as a note is deleted for good");
	await page.unroute("**/notes/*/panel");
	await post(base, "/new/messages", { text: `add string to my ${name} scraps list`, requestId: randomUUID() });
	const scraps = page.locator("#notes-main [data-note-row]", { hasText: `${name} scraps` });
	const gone = await scraps.getAttribute("data-note-row", { timeout: 10_000 });
	await post(base, `/notes/${gone}/trash`);
	await follow(page, `/notes/${gone}`);
	await page.route("**/notes/*/delete", slowly);
	await press(page.locator('#note-panel [hx-post$="/delete"]'));
	await press(page.locator("#confirm-dialog [data-confirm-yes]"));
	await goTo(from);
	await follow(page, `/notes/${opened}`);
	await page.waitForTimeout(900);
	const read = await note();
	check(`${name}: a note deleted for good as the reader goes elsewhere closes no other`, read === opened, read);
	await press(page.locator("#panel [data-panel-close]").last());

	if (!narrow) {
		at("leaving a conversation with a file in the panel kept open");
		await goTo(from);
		const pane = () => page.evaluate(() => document.getElementById("view").dataset.panel);
		await press(page.locator("[data-panel-toggle]"));
		const panes = [await pane()];
		await press(page.locator("#entries a[data-view-file]").first());
		panes.push(await pane());
		await goTo(to);
		panes.push(await pane());
		check(
			`${name}: the panel kept open is open beside the next conversation, though a file took its place`,
			panes.join() === "overview,viewer,overview",
			panes.join(),
		);

		at("waiting for a page at a tablet's width");
		const size = page.viewportSize();
		await page.setViewportSize({ width: 900, height: 860 });
		if ((await pane()) === undefined) {
			await press(page.locator("[data-panel-toggle]"));
		}
		await page.waitForTimeout(300);
		const reach = () => page.evaluate(() => !document.getElementById("sidebar").inert);
		const covered = !(await reach());
		await page.route(`${base}/scheduled`, slowly);
		await follow(page, "/scheduled");
		await page.locator("#view[data-coming]").waitFor({ timeout: 5000 });
		const within = await reach();
		await idle(page);
		await page.unroute(`${base}/scheduled`);
		check(
			`${name}: the sidebar a panel covered is within reach while the next page is awaited`,
			covered && within,
			JSON.stringify({ covered, within }),
		);
		await page.setViewportSize(size);
	}

	if (app) {
		at("leaving an app's page as its screen comes");
		const projects = () => page.locator('[data-shell-part="projects"] [role=option]').count();
		const some = await projects();
		await page.route(`${base}${app}/screens`, slowly);
		await goTo(app);
		const same = await projects();
		check(
			`${name}: the projects to choose from are there on an app's page too`,
			some > 0 && same >= some,
			`${some}, ${same}`,
		);
		await goTo("/scheduled");
		await page.waitForTimeout(900);
		const unseen = page.frames().length - 1;
		await goBack();
		const drawn = await page
			.locator("#view .screen-frame")
			.waitFor({ timeout: 10_000 })
			.then(() => true)
			.catch(() => false);
		check(
			`${name}: an app's screen on its way as the reader goes elsewhere is drawn when they come back, and not before`,
			unseen === 0 && drawn && errors.length === 0,
			JSON.stringify({ unseen, drawn, errors }),
		);
	}

	at("going to the pages of a newer Mamilou with an edit half written");
	for (const path of ["/projects", "/apps"]) {
		await page.route(`${base}${path}`, async (route) => {
			const response = await route.fetch();
			const body = (await response.text()).replace(/ data-build="[^"]*"/, ' data-build="newer"');
			await route.fulfill({ response, body });
		});
	}
	await goTo(to);
	await idle(page);
	await page.evaluate(() => {
		window.stayed = true;
	});
	await press(page.locator("#entries [data-edit-open]").last());
	await page.locator("#entries form[data-edit] textarea").fill("half an edit");
	const edit = () =>
		page.evaluate(() => ({
			stayed: window.stayed === true,
			text: document.querySelector("#entries form[data-edit] textarea")?.value,
		}));
	await goTo("/projects");
	const newer = await edit();
	await goBack();
	const half = await edit();
	await page.evaluate(() => document.querySelector("#entries [data-edit-cancel]")?.click());
	const loaded = page.waitForEvent("load", { timeout: 5000 }).catch(() => {});
	await follow(page, "/apps");
	await loaded;
	const fresh = await edit();
	check(
		`${name}: a page of a newer Mamilou loads whole, but not over something unfinished`,
		newer.stayed && half.stayed && half.text === "half an edit" && !fresh.stayed,
		JSON.stringify({ newer, half, fresh }),
	);
	await page.close();
}

/**
 * Android's Back on a phone closes what is in front, and only then leaves the page: a menu, the sidebar under it, the
 * panel. No browser here has that button: a stand-in for `CloseWatcher`, which hands it over, says what would get it.
 * The sidebar's own button closes it too, for good, and leaves Back nothing to close.
 */
async function checkBack({ context, base, path, name, at, check }) {
	at("pressing Back on a phone");
	const page = await open(context, `${base}${path}`, (tab) =>
		tab.addInitScript(() => {
			const watchers = [];
			window.CloseWatcher = class {
				constructor() {
					watchers.push(this);
				}
				destroy() {
					watchers.splice(watchers.indexOf(this), 1);
				}
			};
			/** Presses Back: whether the page has something for it to close. */
			window.pressBack = () => {
				const last = watchers.pop();
				last?.onclose();
				return last !== undefined;
			};
		}),
	);
	const opens = async (selector) => {
		await press(page.locator(selector).first());
		await page.waitForTimeout(400);
	};
	const shown = () =>
		page.evaluate(() =>
			[
				document.querySelector('.dropdown-menu > [data-popover][aria-hidden="false"]') && "menu",
				document.querySelector('#sidebar[aria-hidden="false"]') && "sidebar",
				document.getElementById("view").dataset.panel,
			]
				.filter(Boolean)
				.join(" and "),
		);
	/** What shows, then what each press of Back leaves, until one is the browser's own. */
	const pressed = async () => {
		const steps = [await shown()];
		while (steps.length < 6 && (await page.evaluate(() => window.pressBack()))) {
			await page.waitForTimeout(400);
			steps.push(await shown());
		}
		return steps.join(" > ");
	};
	await opens("#view .main-sidebar-toggle");
	await opens("#threads .dropdown-menu > button");
	const menu = await pressed();
	await opens("#view .main-sidebar-toggle");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(400);
	const escaped = await pressed();
	await opens("#view .main-sidebar-toggle");
	await opens("#sidebar [data-sidebar-toggle]");
	const hidden = await pressed();
	check(`${name}: the sidebar's own button closes it`, hidden === "", hidden);
	await opens("#view [data-panel-toggle]");
	const pane = await pressed();
	check(
		`${name}: Back closes what is in front before it leaves the page: a menu, the sidebar, the panel`,
		menu === "menu and sidebar > sidebar > " && escaped === "" && pane === "overview > ",
		JSON.stringify({ menu, escaped, pane }),
	);
	await opens("#view [data-panel-toggle]");
	// A page with no menu of its own.
	await follow(page, "/notes");
	await idle(page);
	const next = await pressed();
	await page.goBack();
	await idle(page);
	const back = await pressed();
	await page.close();
	check(
		`${name}: Back closes the panel of the page it is on, and none left open on another`,
		next === "" && back === "overview > ",
		JSON.stringify({ next, back }),
	);
}

/**
 * A phone turned on its side and back has its page as it was, and a menu ends where the screen does, whatever the browser
 * says of the visible part: its size or its place late, after the last event, or for good a height a keyboard would
 * leave, as WebKit does in the app on an iPhone's home screen. What a keyboard does cover still shortens the page, turned
 * with it too, in whatever order its sizes come. No browser here does any of it: a stand-in says what is visible, and
 * that the page is that app.
 */
async function checkTurning({ context, base, path, name, at, check }) {
	at("turning the phone on its side and back");
	const page = await open(context, `${base}${path}`, (tab) =>
		tab.addInitScript(() => {
			Object.defineProperty(navigator, "standalone", { value: true });
			for (const key of ["height", "offsetTop"]) {
				const { get } = Object.getOwnPropertyDescriptor(VisualViewport.prototype, key);
				const said = () => window.visibleSays?.[key] ?? get.call(visualViewport);
				Object.defineProperty(visualViewport, key, { get: said });
			}
		}),
	);
	const text = page.locator("#composer textarea[name=text]");
	const says = (visible) =>
		page.evaluate((said) => {
			window.visibleSays = said;
			visualViewport.dispatchEvent(new Event("resize"));
		}, visible);
	/** Where things are, once the page has looked for the last time (`SETTLED_MS`, app/viewport.js). */
	const settled = async () => {
		await page.waitForTimeout(2300);
		return page.evaluate(() => {
			const { top, bottom } = document.body.getBoundingClientRect();
			const composer = Math.round(document.getElementById("composer").getBoundingClientRect().bottom);
			return { top, bottom, composer, keyboard: document.documentElement.hasAttribute("data-keyboard") };
		});
	};
	const upright = page.viewportSize();
	/** Turns the phone on its side, has the browser say each of `visibles` there, and turns it back. */
	const turn = async (...visibles) => {
		await page.setViewportSize({ width: upright.height, height: upright.width });
		await page.waitForTimeout(200);
		for (const visible of visibles) {
			await says(visible);
		}
		await page.setViewportSize(upright);
	};
	await text.blur();
	const before = await settled();
	const turned = {};
	for (const [late, visible] of Object.entries({ size: { height: upright.width }, place: { offsetTop: 60 } })) {
		await turn(visible);
		await page.waitForTimeout(200);
		// The truth, with no event to tell it.
		await page.evaluate(() => {
			window.visibleSays = undefined;
		});
		turned[late] = await settled();
	}
	await turn({ height: 343 });
	turned.wrong = await settled();
	// A keyboard that comes up to the very height already told, so with no event. Nothing was in use before, or leaving it
	// would have the page look again.
	await text.focus();
	const tapped = await settled();
	await text.blur();
	turned.tapped = await settled();
	await press(page.locator("#thread-actions button[aria-haspopup]"));
	await page.waitForTimeout(400);
	// Where it comes to rest: on a busy machine, it may still be rising.
	const menu = await page.evaluate(async () => {
		const popover = document.querySelector("#thread-actions [data-popover]");
		await Promise.allSettled(popover.getAnimations().map((animation) => animation.finished));
		return { sheet: popover.matches(":popover-open"), bottom: Math.round(popover.getBoundingClientRect().bottom) };
	});
	await page.keyboard.press("Escape");
	await text.focus();
	await says({ height: 400 });
	const typing = await settled();
	// The height it leaves upright comes before the page is.
	await turn({ height: 160 }, { height: 400 });
	const stillTyping = await settled();
	// The field lets go of the focus after the last event, which still had the keyboard.
	await text.blur();
	turned.typed = await settled();
	await page.close();
	check(
		`${name}: a phone turned on its side and back has its page as it was, and a keyboard still shortens it`,
		before.bottom === upright.height &&
			Object.values(turned).every((now) => JSON.stringify(now) === JSON.stringify(before)) &&
			(!menu.sheet || menu.bottom === upright.height) &&
			[tapped, typing, stillTyping].every((now) => now.keyboard && now.composer <= now.bottom) &&
			[tapped, typing, stillTyping].map((now) => now.bottom).join() === "343,400,400",
		JSON.stringify({ before, turned, menu, tapped, typing, stillTyping }),
	);
}

/**
 * Turned on its side and back, the app on an iPhone's home screen can have its whole page left lower than its place, by
 * the height of the status bar, until WebKit lays it out anew: the page has it do so by writing its viewport again, a few
 * times at most, and never moves itself after the place WebKit tells, which would take its header off the screen. Until
 * then it ends where the screen does, above a keyboard too. It can have the document scrolled by that height as well, with
 * taps that land beside what they aim at: the page scrolls it back, the caret in the composer or not, but never with a
 * keyboard up. No browser here does either: a stand-in tells the place, and the right one again once the viewport was
 * written, or the document scrolled back.
 */
async function checkMisplaced({ context, base, path, name, at, check }) {
	at("a page left lower than its place");
	const page = await open(context, `${base}${path}`, (tab) =>
		tab.addInitScript(() => {
			Object.defineProperty(navigator, "standalone", { value: true });
			for (const [key, said] of [
				["offsetTop", "placeSays"],
				["height", "heightSays"],
			]) {
				const { get } = Object.getOwnPropertyDescriptor(VisualViewport.prototype, key);
				Object.defineProperty(visualViewport, key, { get: () => window[said] ?? get.call(visualViewport) });
			}
			addEventListener("DOMContentLoaded", () => {
				const tag = document.querySelector('meta[name="viewport"]');
				const { content } = tag;
				const done = (what) => {
					window[what] += 1;
					if (window.curedBy === what) {
						window.placeSays = undefined;
						visualViewport.dispatchEvent(new Event("scroll"));
					}
				};
				// Back only counts once the document was somewhere else.
				const { scrollTo } = window;
				let away = false;
				window.scrollTo = (...to) => {
					scrollTo(...to);
					if (away && scrollY === 0) {
						done("scrolls");
					}
					away = scrollY > 0;
				};
				new MutationObserver(() => {
					if (tag.content === content) {
						done("rewrites");
					}
				}).observe(tag, { attributeFilter: ["content"] });
			});
		}),
	);
	const upright = page.viewportSize();
	const viewport = await page.getAttribute('meta[name="viewport"]', "content");
	await page.evaluate(() => document.activeElement?.blur());
	const text = page.locator("#composer textarea[name=text]");
	const seen = {};
	for (const [state, place, curedBy] of [
		["fine", undefined, undefined],
		["above", -62, "rewrites"],
		["stuck", -62, undefined],
		["scrolled", 62, "scrolls"],
		["caret", 62, "scrolls"],
	]) {
		if (state === "caret") {
			await text.focus();
		}
		await page.setViewportSize({ width: upright.height, height: upright.width });
		await page.waitForTimeout(100);
		await page.evaluate(
			(told) => {
				Object.assign(window, { rewrites: 0, scrolls: 0, curedBy: told.curedBy, placeSays: told.place });
				dispatchEvent(new Event("orientationchange"));
			},
			{ place, curedBy },
		);
		await page.setViewportSize(upright);
		// Past the last look (`SETTLED_MS`, app/viewport.js).
		await page.waitForTimeout(2300);
		seen[state] = await page.evaluate(() => {
			const { top, bottom } = document.body.getBoundingClientRect();
			const { content } = document.querySelector('meta[name="viewport"]');
			const { rewrites, scrolls } = window;
			return { top, bottom, content, rewrites, scrolls, cured: window.placeSays === undefined };
		});
	}
	// A keyboard that is up is left alone, one the phone says nothing of too: it scrolls the document to the field. The
	// caret is there with none until the field is tapped.
	const typing = await page.evaluate(async () => {
		Object.assign(window, { rewrites: 0, scrolls: 0, placeSays: -62, heightSays: 400 });
		dispatchEvent(new Event("orientationchange"));
		await new Promise((resolve) => setTimeout(resolve, 2300));
		const { top, bottom } = document.body.getBoundingClientRect();
		return { top, bottom, rewrites: window.rewrites, scrolls: window.scrolls };
	});
	await press(text);
	const untold = await page.evaluate(async () => {
		Object.assign(window, { scrolls: 0, placeSays: 62, heightSays: undefined });
		dispatchEvent(new Event("orientationchange"));
		await new Promise((resolve) => setTimeout(resolve, 2300));
		return { scrolls: window.scrolls };
	});
	await page.close();
	const { fine, above, stuck, scrolled, caret } = seen;
	check(
		`${name}: a page the phone left lower than its place is laid out again, by its viewport`,
		Object.values(seen).every((now) => now.top === 0 && now.content === viewport) &&
			[fine, above, scrolled, caret].every((now) => now.bottom === upright.height) &&
			fine.rewrites === 0 &&
			above.cured &&
			above.rewrites === 1 &&
			stuck.rewrites === 3 &&
			stuck.bottom === upright.height - 62 &&
			typing.top === 0 &&
			typing.bottom === 400 - 62 &&
			typing.rewrites === 0,
		JSON.stringify({ ...seen, typing }),
	);
	check(
		`${name}: a document the phone left scrolled goes back, so that taps land on what they aim at`,
		[scrolled, caret].every((now) => now.cured && now.rewrites === 0) &&
			[fine, above].every((now) => now.scrolls > 0) &&
			[typing, untold].every((now) => now.scrolls === 0),
		JSON.stringify({ scrolled, caret, typing, untold }),
	);
}

/**
 * On a touch screen, what opens takes the focus without its ring or its tooltip after a touch, a dialog that the phone's
 * own Return sends included, and with them after a key, on the same screen, one pressed in a frame included. Safari
 * gives a pressed button no focus, which is what brings the ring up (app/focus.js): the page is made to do the same in
 * every engine.
 */
async function checkFocusRing({ context, base, path, name, at, check }) {
	at("opening things by touch, then by keys");
	const asSafari = (tab) =>
		tab.addInitScript(() => {
			const pressed = (event) => event.target.closest?.("a, button, summary") && event.preventDefault();
			addEventListener("mousedown", pressed, true);
		});
	const focused = async (page) => {
		await page.waitForTimeout(400);
		return page.evaluate(() => {
			const element = document.activeElement;
			const said = element.getAttribute("aria-label") ?? element.textContent.trim().slice(0, 20);
			const tooltip = "tooltip" in element.dataset && getComputedStyle(element, "::before").visibility === "visible";
			return { on: element === document.body ? "" : said, ring: element.matches(":focus-visible"), tooltip };
		});
	};
	const page = await open(context, `${base}/usage`, asSafari);
	const tap = async (selector) => {
		await page.locator(selector).first().tap({ timeout: 5000 });
		return focused(page);
	};
	const key = async (pressed) => {
		await page.keyboard.press(pressed);
		return focused(page);
	};
	const quiet = ({ on, ring, tooltip }) => on !== "" && !ring && !tooltip;

	const sidebar = await tap("#view .main-sidebar-toggle");
	const settings = await tap("#person");
	const closed = await tap("#settings-dialog [data-dialog-close]");
	const kept = await key("Shift");
	const tabbed = await key("Tab");
	await key("Escape");
	await page.locator("#view .main-sidebar-toggle").focus();
	const opened = await key("Enter");
	await key("Escape");
	await tap("#view .page-title");
	// A frame before the button, as an app's screen is: the page hears of no key pressed in it.
	await page.evaluate(() => {
		const frame = document.createElement("iframe");
		document.querySelector("#view .main-sidebar-toggle").before(frame);
		const inside = frame.contentDocument.createElement("button");
		frame.contentDocument.body.append(inside);
		inside.focus();
	});
	const entered = await key("Tab");
	await page.goto(`${base}${path}`);
	await whole(page);
	const panel = await tap("#view [data-panel-toggle]");
	await tap("#view [data-panel-close]");
	await tap("#header-thread-trigger");
	await tap("#header-thread-menu [data-rename]");
	const renamed = await key("Enter");
	await page.close();
	check(
		`${name}: after a touch, what opens or closes gives the focus without a ring or a tooltip`,
		[sidebar, settings, closed, panel, renamed].every(quiet),
		JSON.stringify({ sidebar, settings, closed, panel, renamed }),
	);

	check(
		`${name}: after a key, the focus has its ring, and a button its tooltip, on a touch screen too`,
		[kept, opened].every(({ on, ring, tooltip }) => on === "Hide sidebar" && ring && tooltip) &&
			tabbed.ring &&
			tabbed.on !== closed.on &&
			entered.on === "Show sidebar" &&
			entered.ring,
		JSON.stringify({ kept, tabbed, opened, entered }),
	);
}

/**
 * On a phone, a thread deleted from the sidebar leaves it open: another than the page's, the one under it next, whose
 * menu still opens, or the page's own, over whatever takes its place, and with no caret under it, which would bring the
 * keyboard up. A link in it still closes it.
 */
async function checkDeleting({ context, base, name, at, check }) {
	at("deleting threads from a phone's sidebar");
	const others = [];
	for (const text of ["The last thread to delete", "Another thread to delete"]) {
		const { headers } = await post(base, "/new/messages", { text, requestId: randomUUID() });
		others.unshift(headers.get("hx-redirect"));
	}
	const page = await send(context, base, "A thread to delete");
	const own = new URL(page.url()).pathname;
	const rowOf = (path) => page.locator(`#threads li:has(> a[href="${path}"])`);
	/** Deletes the thread at `path` by its row's menu: what shows once its row has gone. */
	const remove = async (path) => {
		await press(rowOf(path).first().locator(".thread-menu > button"));
		// Once it shows, as Basecoat takes no press on an item before, but not aimed at: the sheet may still be rising.
		// Found and pressed in one go: a list drawn in between may make another item of the one found.
		const item = '.dropdown-menu > [data-popover][aria-hidden="false"] [data-delete]';
		await page.locator(item).waitFor({ timeout: 10_000 });
		await page.evaluate((selector) => document.querySelector(selector).click(), item);
		await page.locator("[data-delete-confirm]").click({ timeout: 10_000 });
		await rowOf(path).first().waitFor({ state: "detached", timeout: 10_000 });
		await page.waitForURL((url) => url.pathname !== path, { timeout: 10_000 });
		await idle(page);
		await page.waitForTimeout(300);
		return state();
	};
	const state = () =>
		page.evaluate(() => ({
			path: location.pathname,
			sidebar: document.getElementById("sidebar").getAttribute("aria-hidden") === "false",
			under: document.getElementById("view").contains(document.activeElement),
			dialog: document.querySelector("dialog[open]") !== null,
		}));
	await press(page.locator("#view .main-sidebar-toggle"));
	const deleted = [await remove(others[0]), await remove(others[1]), await remove(own)];
	await press(page.locator('#sidebar a[href="/notes"]'));
	await page.waitForURL(`${base}/notes`, { timeout: 10_000 });
	await idle(page);
	const followed = await state();
	await page.close();
	check(
		`${name}: threads deleted one after the other from the sidebar, the open one too, leave it open, and a link closes it`,
		deleted[1].path === own &&
			deleted.every(({ sidebar, under, dialog }) => sidebar && !under && !dialog) &&
			!followed.sidebar,
		JSON.stringify({ deleted, followed }),
	);
}

/**
 * What a dialog posts all leaves, in order, however quickly: `page`'s conversation renamed three times at once. Only
 * spaces are no name: nothing leaves, and the field asks for one.
 */
async function checkQueue({ page, name, at, check }) {
	at("renaming a conversation three times at once");
	const sent = [];
	page.on("request", (request) => {
		if (request.method() === "POST" && request.url().endsWith("/rename")) {
			sent.push(new URLSearchParams(request.postData() ?? "").get("title"));
		}
	});
	const titles = ["Un", "Deux", "Trois"];
	const asked = await page.evaluate((each) => {
		const form = document.getElementById("rename-form");
		const dialog = document.getElementById("rename-dialog");
		form.dataset.action = `${location.pathname}/rename`;
		dialog.showModal();
		form.elements.title.value = "   ";
		form.requestSubmit();
		const asks = dialog.open && form.elements.title.validity.valueMissing;
		for (const title of each) {
			form.elements.title.value = title;
			form.requestSubmit();
		}
		return asks;
	}, titles);
	const renamed = await page
		.waitForFunction((title) => document.title.includes(title), titles.at(-1), { timeout: 10_000 })
		.then(() => true)
		.catch(() => false);
	check(
		`${name}: what a dialog posts all leaves, in order`,
		renamed && sent.join() === titles.join(),
		JSON.stringify({ renamed, sent }),
	);
	check(`${name}: a conversation renamed to only spaces is asked its name`, asked, "its dialog closed");
}

/**
 * Presses that mean one thing only, on a conversation's page. With a mouse, a row's menu opened by a right click takes
 * its keys at once, and a dialog closes on a press of the page behind it, not on one that selects a field's words and
 * ends there. On a touch screen, two fingers on a message zoom, and open no menu.
 */
async function checkPresses({ page, narrow, name, at, check }) {
	if (await page.evaluate(() => matchMedia("(hover: none)").matches)) {
		at("two fingers on a message");
		const bubble = page.locator("#entries .bubble-own").first();
		const box = await bubble.boundingBox();
		const finger = (id) => ({
			pointerType: "touch",
			pointerId: id,
			isPrimary: id === 1,
			clientX: box.x + 8 * id,
			clientY: box.y + 8,
		});
		await bubble.dispatchEvent("pointerdown", finger(1));
		await bubble.dispatchEvent("pointerdown", finger(2));
		await page.waitForTimeout(700);
		const menu = await page.locator(".message-menu > [data-popover]").getAttribute("aria-hidden");
		await bubble.dispatchEvent("pointerup", finger(2));
		await bubble.dispatchEvent("pointerup", finger(1));
		check(`${name}: two fingers on a message open no menu`, menu === "true", `aria-hidden ${menu}`);
	}
	if (narrow) {
		return;
	}
	at("using a row's menu from the keyboard after a right click");
	const dialogs = () =>
		page.evaluate(() => [...document.querySelectorAll("dialog[open]")].map((dialog) => dialog.id).join());
	await page.locator("#threads li[data-thread] > a").first().click({ button: "right" });
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	await page.waitForTimeout(300);
	const opened = await dialogs();
	check(
		`${name}: a row's menu opened by a right click takes its keys at once`,
		opened === "rename-dialog",
		`opened ${opened || "none"}`,
	);
	if (opened === "rename-dialog") {
		at("selecting a dialog's words past its edge");
		// Typed, so that none of it is selected yet: a press on selected words would drag them instead.
		const field = page.locator("#rename-form input[name=title]");
		await field.fill("Kitchen works");
		const box = await field.boundingBox();
		// Its first box: the page's notices are in it too, while it is open.
		const frame = await page.locator("#rename-dialog > :first-child").boundingBox();
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.down();
		await page.mouse.move(frame.x - 60, box.y + box.height / 2, { steps: 6 });
		await page.mouse.up();
		await page.waitForTimeout(200);
		const selected = await dialogs();
		await page.mouse.click(frame.x - 60, box.y);
		await page.waitForTimeout(200);
		const pressed = await dialogs();
		check(
			`${name}: selecting a dialog's words past its edge keeps it open, and a press beside it closes it`,
			selected === "rename-dialog" && pressed === "",
			JSON.stringify({ selected, pressed }),
		);
	}
}

/** A click that asks the browser for a new tab leaves the page where it is: on New chat, and on a search's result. */
async function checkNewTabs({ page, name, at, check }) {
	at("opening links in new tabs");
	const path = new URL(page.url()).pathname;
	const opened = [];
	const follow = async (link) => {
		const tab = page
			.context()
			.waitForEvent("page", { timeout: 5000 })
			.catch(() => undefined);
		await link.click({ modifiers: ["ControlOrMeta"] });
		await (await tab)?.close();
		await page.waitForTimeout(300);
		opened.push({ tab: (await tab) !== undefined, stayed: new URL(page.url()).pathname === path });
	};
	await follow(page.locator("[data-new-chat]").first());
	await page.keyboard.press("ControlOrMeta+k");
	await follow(page.locator("#search-results a[role=option]").first());
	await page.keyboard.press("Escape");
	check(
		`${name}: New chat and a search's result open in a new tab when asked to, the page staying where it is`,
		opened.every(({ tab, stayed }) => tab && stayed),
		JSON.stringify(opened),
	);
}

/**
 * A finger on the notice `page` shows: pulled down, it stays where it is; pushed up, even once pulled down first, it
 * follows, then leaves upwards, off the whole screen. The finger is slow enough that how far it goes decides, not how
 * fast.
 */
function pushesNotice(page) {
	return page.evaluate(async () => {
		const toast = document.querySelector("#toaster .toast");
		// Only a finger the browser saw can be captured.
		toast.setPointerCapture = () => {};
		const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
		const top = () => toast.getBoundingClientRect().top;
		const { x, y, height } = toast.getBoundingClientRect();
		const finger = (type, dy) =>
			toast.dispatchEvent(
				new PointerEvent(type, {
					bubbles: true,
					pointerType: "touch",
					isPrimary: true,
					clientX: x + 60,
					clientY: y + 20 + dy,
				}),
			);
		const drag = async (...places) => {
			finger("pointerdown", 0);
			for (const dy of places) {
				finger("pointermove", dy);
				await sleep(50);
			}
			const moved = Math.round(top() - y);
			finger("pointerup", places.at(-1));
			return moved;
		};
		const pulled = await drag(15, 30, 45, 60);
		await sleep(700);
		const stays = toast.isConnected && Math.abs(top() - y) < 1;
		const pushed = await drag(15, -15, -40, -60);
		// Each frame's place until it is gone.
		const tops = [y + pushed];
		for (const started = Date.now(); toast.isConnected && Date.now() - started < 5000; ) {
			tops.push(top());
			await new Promise(requestAnimationFrame);
		}
		const upwards = tops.every((at, index) => index === 0 || at <= tops[index - 1] + 1);
		return { pulled, stays, pushed, gone: !toast.isConnected, upwards, bottom: Math.round(tops.at(-1) + height) };
	});
}

async function sweep(
	engine,
	label,
	context,
	base,
	pages,
	{ withFile, withScreen, withLong, overflowing },
	{ list, withLength },
	workers,
	options,
	check,
) {
	const name = `${engine} ${label}`;
	const errors = [];
	const modules = new Set();
	// An error's place, and what the check was doing when it came.
	const fault = (what) => errors.push(`${what}, ${steps.get(context)}`);
	const watch = (page) => {
		page.on("pageerror", (error) => {
			// With service workers blocked, Playwright's own script reads navigator.serviceWorker in every frame, which
			// WebKit refuses in a screen's frame: sandboxed with no origin, as it must be. The app reads nothing there.
			if (!workers && /^Service Worker is disabled because the context is sandboxed/.test(error.message)) {
				return;
			}
			fault(`${page.url()}: ${error.message}`);
		});
		page.on("console", (message) => {
			const said = message.text();
			// WebKit, as Safari does, says it ignores the viewport's key for Chrome on Android. There too, a page left while
			// a stream of its opens gets an error for it, which htmx writes in the console as it is: an event.
			const harmless =
				/"interactive-widget" not recognized/.test(said) ||
				(engine === "webkit" && said === "[object Event]") ||
				(shot.has(page) && /style-src/.test(said));
			if (message.type() === "error" && !harmless) {
				fault(`${page.url()} console: ${said}`);
			}
		});
		// Closing a tab ends its stream and aborts a conversation's reading beacon. A request the server had answered, such
		// as a first message whose answer sends htmx to the new conversation, is aborted when the page leaves: since
		// Playwright 1.65 that is a failed request too, but nothing was lost. A page asked for ahead (app/navigate.js)
		// gives way to the one the reader goes to.
		page.on("requestfailed", async (request) => {
			if (/\/(reading|stream)$/.test(new URL(request.url()).pathname) || request.headers()["app-shell"]) {
				return;
			}
			if ((await request.response().catch(() => null)) === null) {
				fault(`${request.url()} failed: ${request.failure()?.errorText}`);
			}
		});
		page.on("response", (response) => {
			const module = /\/app\/[0-9a-f]+\/([\w-]+\.js)$/.exec(response.url());
			if (module) {
				modules.add(module[1]);
				if (response.status() >= 400) {
					fault(`${response.url()} answered ${response.status()}`);
				}
			}
		});
	};
	// A tab at `path`, which must be that page: the service worker answers a navigation it cannot fetch with the offline
	// page, which loads cleanly too.
	const look = async (path) => {
		const tab = await open(context, `${base}${path}`, watch);
		steps.set(context, `checking ${path} is not the offline page`);
		if ((await tab.locator("[data-retry]").count()) > 0) {
			fault(`${path}: the offline page shows in its place`);
		}
		return tab;
	};
	for (const path of pages) {
		const tab = await look(path);
		steps.set(context, `closing ${path}`);
		await tab.close();
	}
	check(`${name}: ${pages.length} pages load with no error`, errors.length === 0, errors.slice(0, 3).join(" || "));
	const missing = readdirSync("public/app").filter((file) => !modules.has(file));
	check(`${name}: every module of the page loads`, missing.length === 0, missing.join(", "));

	// A phone's page coming back to the foreground: its stream errors as the network wakes and opens again past its own
	// grace, and no toast says Mamilou cannot be reached; a device still offline once the resume's grace ends gets
	// one, and so does a gateway's error meanwhile, though what it answered is said to be lost at once. The page's visibility, the network and the stream's events are
	// stubbed, as app/connection.js reads them. It waits out the page's own graces, some 20 s: in a tab of its own,
	// beside the checks that follow, and read in its place below.
	const narrow = options.viewport.width < 768;
	const comingBack = async () => {
		const resuming = await look(withFile);
		const resumed = await resuming.evaluate(async () => {
			const toaster = document.getElementById("toaster");
			const said = [];
			new MutationObserver(() => {
				for (const toast of toaster.querySelectorAll('.toast:not([aria-hidden="true"])')) {
					said.push(toast.querySelector("h2")?.textContent?.trim() ?? toast.textContent.trim());
				}
			}).observe(toaster, { childList: true, subtree: true, attributes: true });
			let visibility = "visible";
			let online = true;
			Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
			Object.defineProperty(navigator, "onLine", { configurable: true, get: () => online });
			const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
			const show = (state) => {
				visibility = state;
				document.dispatchEvent(new Event("visibilitychange"));
			};
			const stream = (type) => document.getElementById("view").dispatchEvent(new CustomEvent(type, { bubbles: true }));
			show("hidden");
			await sleep(100);
			show("visible");
			stream("live:down");
			await sleep(4000);
			stream("live:open");
			await sleep(200);
			const back = said.length;
			show("hidden");
			online = false;
			dispatchEvent(new Event("offline"));
			await sleep(100);
			show("visible");
			await sleep(4000);
			const waiting = said.length;
			await sleep(4500);
			const offline = [...new Set(said)];
			// Back online, a gateway answers a request in Mamilou's place, and nothing the page's stream, which connects
			// again: that request was lost, which is said at once, and that she cannot be reached once the wait ends.
			window.fetch = () => new Promise(() => {});
			online = true;
			dispatchEvent(new Event("online"));
			said.length = 0;
			const xhr = Object.assign(new EventTarget(), { status: 502, getResponseHeader: () => null });
			const detail = { xhr, elt: document.body, requestConfig: { verb: "get" } };
			document.body.dispatchEvent(new CustomEvent("htmx:beforeSend", { bubbles: true, detail }));
			xhr.dispatchEvent(new Event("load"));
			await sleep(4000);
			const held = [...new Set(said)];
			await sleep(4500);
			const gateway = [...new Set(said)].filter((title) => !held.includes(title));
			return {
				back,
				waiting,
				offline,
				held,
				gateway,
				expected: [toaster.dataset.offlineTitle, toaster.dataset.unreachableTitle, toaster.dataset.lostTitle],
			};
		});
		await resuming.close();
		return resumed;
	};
	const resume = narrow ? comingBack() : undefined;
	// Read only below: its failure, until then, must not end the run.
	resume?.catch(() => {});

	const at = (what) => steps.set(context, what);

	// Playwright's routes miss what a page under a service worker sends in WebKit (the emulated iPhone: a message held
	// back left at once), so the steps that hold back or make up an answer have their tabs in a context like this one
	// without the worker.
	const unworked = workers ? await context.browser().newContext({ ...options, serviceWorkers: "block" }) : context;

	// The usage page's year grid cuts its oldest weeks on a narrow screen, and the names of their months hide rather
	// than show their end at the edge (app/usage.js). Which name the edge cuts depends on the day and the width, so the
	// grid narrows a pixel at a time over more than a month of weeks; at a phone's width it cuts some, wide it cuts none.
	// First as an update leaves it, which draws the names without their marks.
	at("narrowing the usage page's year grid");
	const usage = await look("/usage");
	await usage.evaluate(() => document.getElementById("notes-main").removeAttribute("data-etag"));
	const drawn = await sleepAndWake(usage);
	const grid = await usage.evaluate(async () => {
		const year = document.querySelector(".usage-year");
		const wrong = [];
		// How many names the clip cuts at `width`, noting any that shows though cut, or hides though whole.
		const record = (width) => {
			const edge = year.querySelector(".usage-weeks-clip").getBoundingClientRect().left - 0.5;
			const names = [...year.querySelectorAll(".usage-month:not(:empty)")];
			const cut = (name) => name.getBoundingClientRect().left < edge;
			const shown = (name) => getComputedStyle(name).visibility !== "hidden";
			const odd = names.filter((name) => cut(name) === shown(name));
			if (odd.length > 0) {
				wrong.push(`${width}: ${odd.map((name) => name.textContent).join(", ")}`);
			}
			return names.filter(cut).length;
		};
		const cut = record("as laid out");
		const width = year.getBoundingClientRect().width;
		for (let narrower = 1; narrower <= 70; narrower++) {
			year.style.width = `${width - narrower}px`;
			// The clip's new width reaches its observer before the frame after next.
			await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			record(`${width - narrower}px`);
		}
		return { cut, wrong };
	});
	await usage.close();
	check(
		`${name}: the usage grid hides the month names it cuts, ${narrow ? "some" : "none"} at this width`,
		drawn.includes("notes") && grid.wrong.length === 0 && (narrow ? grid.cut > 0 : grid.cut === 0),
		JSON.stringify({ drawn, cut: grid.cut, wrong: grid.wrong.slice(0, 3) }),
	);

	const typed = await look("/");
	if (workers) {
		// Every page registers the worker, so by now it is active and controls a page loaded after it: the pages above
		// were checked under it.
		at("asking whether the worker controls the page");
		const controlled = await typed.evaluate(() =>
			Promise.race([
				navigator.serviceWorker.ready.then(() => navigator.serviceWorker.controller !== null),
				new Promise((resolve) => setTimeout(() => resolve(false), 5000)),
			]),
		);
		check(`${name}: the service worker controls the page`, controlled);
	}
	at("reading the shortcut hint");
	const hint = await typed
		.locator("[data-shortcut]")
		.first()
		.textContent({ timeout: 5000 })
		.catch(async () => `none, on a page titled ${JSON.stringify(await typed.title())} at ${typed.url()}`);
	check(`${name}: the shortcut hint is written at load`, hint === "Ctrl+N" || hint === "⌘N", JSON.stringify(hint));
	// The home page's composer sits in the centred hero, but what is typed in it, and its placeholder, start at the
	// left as in a conversation's.
	at("reading the home composer's alignment");
	const aligned = await typed.evaluate(() => {
		const box = document.querySelector("#composer textarea[name=text]");
		return [getComputedStyle(box), getComputedStyle(box.form), getComputedStyle(box, "::placeholder")].map(
			(style) => style.textAlign,
		);
	});
	check(
		`${name}: the home page's composer text starts at the left`,
		aligned.every((value) => value === "start" || value === "left"),
		JSON.stringify(aligned),
	);
	at("typing a draft");
	await typed.fill("#composer textarea[name=text]", `a draft in ${name}`);
	await typed.waitForTimeout(700);
	at("closing the draft's tab");
	await typed.close();
	const page = await look("/");
	at("reading the draft back");
	check(
		`${name}: a draft comes back in another tab`,
		(await page.inputValue("#composer textarea[name=text]")) === `a draft in ${name}`,
	);
	at("clearing the draft");
	await page.fill("#composer textarea[name=text]", "");
	await page.waitForTimeout(700);
	// The +'s switches flip in place: two in one opening, the menu still open, each ticked, and the new chat's fields set
	// for its first message. Escape then closes the menu.
	at("flipping two of the composer's switches");
	const plus = page.locator("#composer-menu-trigger");
	await plus.click();
	await page.waitForTimeout(400);
	const flippable = page.locator("#composer [data-composer-switch]");
	const before = await flippable.evaluateAll((items) =>
		items.slice(0, 2).map((item) => item.getAttribute("aria-checked")),
	);
	await flippable.nth(0).click();
	await flippable.nth(1).click();
	await page.waitForTimeout(300);
	const flipped = await page.evaluate(() => {
		const items = [...document.querySelectorAll("#composer [data-composer-switch]")];
		const form = document.getElementById("composer");
		return {
			open: document.getElementById("composer-menu-trigger").getAttribute("aria-expanded") === "true",
			shown: document.getElementById("composer-menu-popover").getAttribute("aria-hidden") === "false",
			checked: items.slice(0, 2).map((item) => item.getAttribute("aria-checked")),
			fields: items.slice(0, 2).map((item) => {
				const field = form.elements[item.dataset.composerSwitch];
				return field.disabled ? "unsent" : field.value;
			}),
		};
	});
	const opposite = before.map((value) => (value === "true" ? "false" : "true"));
	check(
		`${name}: two of the composer's switches flip in one opening of its menu`,
		before.length === 2 &&
			flipped.open &&
			flipped.shown &&
			flipped.checked.join() === opposite.join() &&
			flipped.fields.join() === opposite.map((value) => (value === "true" ? "on" : "off")).join(),
		JSON.stringify({ before, ...flipped }),
	);
	await plus.focus();
	await page.keyboard.press("Escape");
	await page.waitForTimeout(400);
	// The model picker sits right of the + once the composer is open (a phone's pill at rest has no room for it). A new
	// chat's pick names the button and closes the menu, and the field its first message carries, unsent until then,
	// takes it.
	at("picking the new chat's model");
	await page.focus("#composer textarea[name=text]");
	const untouched = await page.evaluate(() => document.getElementById("composer").elements.model.disabled);
	await page.locator("#composer-model-trigger").click();
	await page.waitForTimeout(400);
	await page.locator('#composer [data-model-option="Deep"]').click();
	await page.waitForTimeout(400);
	const model = await page.evaluate(() => {
		const button = document.getElementById("composer-model-trigger");
		const field = document.getElementById("composer").elements.model;
		const plus = document.getElementById("composer-menu-trigger").getBoundingClientRect();
		const box = button.getBoundingClientRect();
		return {
			name: button.querySelector("[data-model-name]").textContent,
			label: button.getAttribute("aria-label"),
			field: field.disabled ? "unsent" : field.value,
			closed: button.getAttribute("aria-expanded") === "false",
			right: box.left >= plus.right && box.top < plus.bottom && box.bottom > plus.top,
		};
	});
	check(
		`${name}: the model picker, right of the +, names the entry picked for the new chat's first message`,
		untouched &&
			model.name === "Deep" &&
			model.label === "Model: Deep" &&
			model.field === "Deep" &&
			model.closed &&
			model.right,
		JSON.stringify({ untouched, ...model }),
	);
	// The text takes the card's width, with the +, the mic and Send on a row below it, once focused; on a phone at rest,
	// empty and unfocused, all four share one row. Where the browser can't record (no data-dictation on <html>), the
	// mic is hidden and the row holds the + and Send.
	at("reading the composer's rows");
	const rows = async () =>
		page.evaluate(() => {
			const box = (selector) => document.querySelector(selector).getBoundingClientRect();
			const text = box("#composer textarea[name=text]");
			const plus = box("#composer-menu-trigger");
			const send = box("#composer [data-send]");
			const mic = box("#composer [data-dictate]");
			const recordable = document.documentElement.dataset.dictation !== undefined;
			const first = recordable ? mic : send;
			return {
				below: plus.top >= text.bottom - 1 && send.top >= text.bottom - 1 && first.top >= text.bottom - 1,
				beside: plus.right <= text.left + 1 && first.left >= text.right - 1 && first.right <= send.right,
				mic: recordable ? mic.width > 0 && mic.right <= send.left : mic.width === 0,
				recordable,
				phone: matchMedia("(pointer: coarse) and (max-width: 47.99rem)").matches,
			};
		});
	await page.focus("#composer textarea[name=text]");
	const focusedRows = await rows();
	await page.evaluate(() => document.activeElement?.blur());
	// It folds just after the blur, so that a tap which caused it clicks first.
	await page
		.waitForFunction(() => document.getElementById("composer").dataset.open === undefined, null, { timeout: 5000 })
		.catch(() => {});
	const restingRows = await rows();
	check(
		`${name}: the composer's buttons sit below its text once focused${restingRows.phone ? ", beside it at rest" : ""}`,
		focusedRows.below &&
			focusedRows.mic &&
			restingRows.mic &&
			(restingRows.phone ? restingRows.beside : restingRows.below),
		JSON.stringify({ focusedRows, restingRows }),
	);
	// In a seeded conversation, Stop is visible beside the recording controls. Even at 320 px and with large text, the
	// groups and their buttons may wrap but no control may leave the composer or visually overlap another. Audio and
	// transcription are stubbed in the tab, so no request leaves it.
	if (restingRows.recordable) {
		at("recording in a narrow busy composer");
		const dictating = await look(withFile);
		try {
			if (narrow) {
				await dictating.setViewportSize({ width: 320, height: dictating.viewportSize()?.height ?? 700 });
			}
			await checkRecording({ page: dictating, engine, narrow, name, at, check });
		} finally {
			await dictating.close();
		}
	}
	// A phone's pill while an answer runs: Stop holds Send's corner, and the placeholder keeps to one line however narrow
	// the screen (an iPhone's Display Zoom gives 320 px) and however long her name.
	if (restingRows.phone) {
		at("reading a phone's resting composer while an answer runs");
		const chat = await look(withFile);
		await chat.setViewportSize({ width: 320, height: chat.viewportSize()?.height ?? 700 });
		// It folds just after the blur. Stop shown before that would still be on its way to its place in the pill when read:
		// a button's changes, its order included, take a moment.
		await chat.evaluate(() => document.activeElement?.blur());
		await chat
			.waitForFunction(() => document.getElementById("composer").dataset.open === undefined, null, { timeout: 5000 })
			.catch(() => {});
		// Set and read in one go, two frames apart: a stream update in between could take data-busy away.
		const pill = await chat.evaluate(async () => {
			const form = document.getElementById("composer");
			const text = form.elements.text;
			// Empty, as the pill is: a draft kept from another check would open the card.
			text.value = "";
			document.getElementById("view").dataset.busy = "true";
			text.placeholder = "Écrire à Grand-mère Louise-Marie";
			await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			const style = getComputedStyle(text);
			// Between one line and two, so a sub-pixel never decides it.
			const oneLine =
				1.5 * Number.parseFloat(style.lineHeight) +
				Number.parseFloat(style.paddingTop) +
				Number.parseFloat(style.paddingBottom);
			const shown = [...form.querySelectorAll(".composer-actions > .btn")]
				.filter((button) => button.offsetWidth > 0)
				.sort((a, b) => a.getBoundingClientRect().right - b.getBoundingClientRect().right);
			return {
				height: text.getBoundingClientRect().height,
				oneLine,
				wrap: getComputedStyle(text, "::placeholder").whiteSpace,
				last: shown.at(-1)?.className,
				send: form.querySelector("[data-send]").offsetWidth,
			};
		});
		check(
			`${name}: a phone's pill keeps its placeholder on one line beside Stop, which holds Send's corner`,
			pill.height < pill.oneLine &&
				pill.wrap === "nowrap" &&
				pill.send === 0 &&
				/\bstop-button\b/.test(pill.last ?? ""),
			JSON.stringify(pill),
		);
		await chat.close();
	}

	if ((page.viewportSize()?.width ?? 1280) < 768) {
		await page.getByRole("button", { name: "Show sidebar" }).first().click();
		await page.waitForTimeout(500);
	}
	// The whole account foot opens Settings: a tap on the name, not only on the gear.
	at("opening the settings by the name at the sidebar's foot");
	await page.locator("#person .person-name").click();
	await page.waitForTimeout(300);
	const opened = await page.evaluate(() => document.getElementById("settings-dialog")?.open === true);
	// Wide, its tabs show one section at a time, and the next tab another; on a phone, every section shows.
	const shownPanels = () =>
		page.evaluate(() =>
			[...document.querySelectorAll("#settings-dialog .settings-panel")]
				.filter((panel) => panel.offsetParent !== null)
				.map((panel) => panel.id),
		);
	const panels = await page.locator("#settings-dialog .settings-panel").count();
	const shown = await shownPanels();
	if ((page.viewportSize()?.width ?? 1280) >= 640) {
		at("choosing a settings tab");
		await page.locator("#settings-dialog [role=tab]").nth(1).click();
		const next = await shownPanels();
		check(
			`${name}: the settings show one section, and a tab another`,
			shown.length === 1 && next.length === 1 && next[0] !== shown[0],
			`${shown} then ${next}`,
		);
	} else {
		check(
			`${name}: the settings show every section on a phone`,
			shown.length === panels,
			`${shown.length} of ${panels}`,
		);
		// On a phone they are the whole screen, the title fixed atop while the sections scroll under it to the last
		// section's last control, and never sideways.
		at("scrolling the settings to their end");
		const sheet = await page.evaluate(async () => {
			const box = document.querySelector("#settings-dialog > div")?.getBoundingClientRect();
			const title = () => document.getElementById("settings-title")?.getBoundingClientRect().top;
			const before = title();
			const scroller = document.querySelector("#settings-dialog .settings-panels");
			scroller.scrollTop = scroller.scrollHeight;
			await new Promise((resolve) => setTimeout(resolve, 300));
			const controls = [
				...document.querySelectorAll("#settings-dialog .settings-panel:last-child :is(a, button, input)"),
			];
			const last = controls
				.filter((control) => control.offsetParent !== null)
				.at(-1)
				?.getBoundingClientRect();
			const view = scroller.getBoundingClientRect();
			return {
				full: box?.left === 0 && box?.top === 0 && box?.width === innerWidth && Math.abs(box.height - innerHeight) <= 1,
				scrolls: scroller.scrollHeight > scroller.clientHeight && scroller.scrollTop > 0,
				lastSeen: last !== undefined && last.top >= view.top && last.bottom <= view.bottom,
				titleStays: before !== undefined && title() === before,
				sideways: scroller.scrollWidth > scroller.clientWidth,
			};
		});
		check(
			`${name}: the settings fill a phone and scroll to their last section's last control`,
			sheet.full && sheet.scrolls && sheet.lastSeen && sheet.titleStays && !sheet.sideways,
			JSON.stringify(sheet),
		);
	}
	at("closing the settings");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(300);
	const closed = await page.evaluate(() => document.getElementById("settings-dialog")?.open === false);
	check(
		`${name}: the name at the sidebar's foot opens the settings dialog, and Escape closes it`,
		opened && closed,
		`opened ${opened}, closed ${closed}`,
	);

	// A phone has no keys: its sidebar's Search opens it there, and a tap opens a result.
	const phone = (page.viewportSize()?.width ?? 1280) < 768;
	at("opening the search");
	if (phone) {
		await page.locator("[data-search-open]").click();
	} else {
		await page.keyboard.press("Control+k");
	}
	const searching = await page
		.waitForFunction(() => document.getElementById("search-dialog")?.open === true, null, { timeout: 3000 })
		.then(() => true)
		.catch(() => false);
	const recents = await page
		.waitForSelector("#search-results [role=option]", { timeout: 5000 })
		.then(() => true)
		.catch(() => false);
	check(`${name}: ${phone ? "Search" : "Ctrl K"} opens the search, on the latest conversations`, searching && recents);
	at("searching for a conversation");
	await page.keyboard.type("milk");
	if (phone) {
		await page.locator("#search-results [data-query='milk'] [role=option]").first().click();
	} else {
		await page.keyboard.press("Enter");
	}
	const found = await page
		.waitForURL(/\/c\/\d+$/, { timeout: 10_000 })
		.then(() => true)
		.catch(() => false);
	check(`${name}: typing in the search and ${phone ? "a tap" : "Enter"} open what it found`, found, page.url());
	if (found) {
		at("opening the search again");
		await page.keyboard.press("Control+k");
		await page.waitForSelector("#search-results [role=option]", { timeout: 5000 }).catch(() => {});
		const fit = await page.evaluate(() => {
			const box = document.querySelector("#search-dialog > div")?.getBoundingClientRect();
			const results = document.getElementById("search-results");
			return {
				full: innerWidth >= 640 || (box?.width === innerWidth && box?.top === 0),
				sideways: results === null || results.scrollWidth > results.clientWidth,
			};
		});
		check(
			`${name}: the search fills a phone and never scrolls sideways`,
			fit.full && !fit.sideways,
			JSON.stringify(fit),
		);
		at("closing the search");
		await page.keyboard.press("Escape");
	}
	at("closing the search's page");
	await page.close();

	const viewing = await look(withFile);
	await checkKeyboard({ page: viewing, unworked, narrow, name, at, check });
	await checkPresses({ page: viewing, narrow, name, at, check });
	// In one engine: what a modifier opens is the browser's own.
	if (engine === "chromium" && !narrow) {
		await checkNewTabs({ page: viewing, name, at, check });
	}
	await viewing.locator("#entries a[data-view-file]").first().click();
	await viewing.waitForTimeout(1000);
	const viewer = await viewing.evaluate(() => ({
		panel: document.getElementById("view").dataset.panel,
		text: document.querySelector(".panel-viewer")?.textContent?.trim().slice(0, 40) ?? "",
	}));
	check(
		`${name}: a file opens in the viewer`,
		viewer.panel === "viewer" && viewer.text.includes("hello"),
		JSON.stringify(viewer),
	);
	await viewing.close();

	// Nothing in a conversation slides sideways on a phone: the page, the scroll area and the transcript's column are no
	// wider than the screen with what the faux model writes long, then with the entries it cannot write added, every step
	// open and the editor open on a long message. Added and measured at once, before the stream's next snapshot.
	if (phone) {
		const wide = await look(withLong);
		at("measuring a conversation with long content");
		const widths = await wide.evaluate((html) => {
			const measure = () =>
				[document.documentElement, ...document.querySelectorAll("#scroller, #scroller > div")]
					.filter((element) => element.scrollWidth > element.clientWidth)
					.map((element) => `${element.id || element.tagName} ${element.scrollWidth}/${element.clientWidth}`);
			const seeded = measure();
			const entries = document.getElementById("entries");
			entries.insertAdjacentHTML("beforeend", html);
			for (const details of entries.querySelectorAll("details")) {
				details.open = true;
			}
			entries.querySelector("[data-edit-open]")?.click();
			return {
				seeded,
				added: measure(),
				cards: entries.querySelectorAll(".calendar-item, .approval, .source-chip, .receipt").length,
				editors: entries.querySelectorAll("form[data-edit]").length,
			};
		}, overflowing);
		check(
			`${name}: nothing in a conversation with long content scrolls sideways`,
			widths.seeded.length === 0 && widths.added.length === 0 && widths.cards >= 5 && widths.editors === 1,
			JSON.stringify(widths),
		);
		await wide.close();
	}

	// A note's menu stays open as its pane is drawn again, a ticked box's change landing: the morph must leave the menu's
	// state alone.
	const noting = await look("/notes");
	const note = await noting.locator("[data-note-row]", { hasText: list }).first().getAttribute("data-note-row");
	at("ticking a note's box");
	await noting.goto(`${base}/notes/${note}`);
	await noting.locator("#note-panel input[type=checkbox]").first().click();
	await noting.waitForTimeout(1500);
	at("opening the note's menu");
	await noting.locator(`#note-${note}-menu-trigger`).click();
	await noting.evaluate((id) => {
		htmx.ajax("GET", `/notes/${id}/main`, { target: "#note-panel", swap: "morph:innerHTML" });
	}, note);
	await noting.waitForTimeout(500);
	check(
		`${name}: a note's menu stays open as the note is drawn again`,
		(await noting.locator(`#note-${note}-menu-popover`).getAttribute("aria-hidden")) === "false",
	);

	// The language switch comes back to the note open in the panel, one opened by a click too. The row is pressed in the
	// page: the note changed last comes first, so the other widths' changes move the rows under a pointer.
	at("switching the language with a note open");
	await noting.goto(`${base}/notes`);
	await noting.evaluate((id) => document.querySelector(`#notes-main [data-note-row="${id}"] a`).click(), note);
	await noting.waitForURL(`${base}/notes/${note}`);
	await noting.locator(`#note-panel[data-note-id="${note}"]`).waitFor({ timeout: 10_000 });
	const returned = [];
	for (const code of ["fr", "en"]) {
		await Promise.all([
			noting.waitForEvent("load"),
			noting.evaluate((to) => document.querySelector(`a[href^="/lang/${to}"]`).click(), code),
		]);
		returned.push([await noting.locator("html").getAttribute("lang"), new URL(noting.url()).pathname].join(" "));
	}
	check(
		`${name}: the language switch comes back to the note open in the panel`,
		returned.join() === `fr /notes/${note},en /notes/${note}`,
		returned.join(),
	);
	await checkTicks({ context: unworked, base, note, watch, name, at, check });
	await checkRefusedTick({ context: unworked, base, note, name, at, check });
	await checkForms({ page: noting, look, name, at, check });
	await checkPageSearch({ page: noting, base, name, at, check });
	await checkLibrary({ context: unworked, base, name, at, check });
	await checkKept({ context: unworked, base, name, at, check });
	await checkOpening({ context: unworked, base, path: withLength, name, at, check });
	await checkGoing({
		context: unworked,
		engine,
		base,
		from: withLength,
		to: withFile,
		late: withLong,
		name,
		at,
		check,
	});
	await checkLeaving({
		context: unworked,
		base,
		from: withFile,
		to: withLength,
		app: pages.find((path) => /^\/apps\/[^/]+\/[^/]+$/.test(path)),
		narrow,
		name,
		at,
		check,
	});
	if (narrow) {
		if (options.hasTouch) {
			await checkFocusRing({ context: unworked, base, path: withLength, name, at, check });
		}
		await checkBack({ context: unworked, base, path: withLength, name, at, check });
		await checkTurning({ context: unworked, base, path: withLength, name, at, check });
		await checkMisplaced({ context: unworked, base, path: withLength, name, at, check });
		// In turns: the page goes from the thread it deletes to the next one, which another context may be deleting.
		await withApp(context, () => checkDeleting({ context: unworked, base, name, at, check }));
	}
	await noting.close();

	if (resume) {
		at("waiting for the page brought back to the foreground");
		const resumed = await resume;
		check(
			`${name}: coming back to the foreground shows no toast while the stream reconnects, and the offline one after a while`,
			resumed.back === 0 && resumed.waiting === 0 && resumed.offline.join() === resumed.expected[0],
			JSON.stringify(resumed),
		);
		check(
			`${name}: a gateway's error while the page comes back is said once the wait ends`,
			resumed.held.join() === resumed.expected[2] && resumed.gateway.join() === resumed.expected[1],
			JSON.stringify(resumed),
		);
	}

	// A screen of the family's apps: its chip opens it in the panel, drawn in its frame, and its button taps through. Its
	// tap and the turns below change the app, and its frame is laid out again when the app changes: in the app's turn.
	await withApp(context, async () => {
		const screening = await look(withScreen);
		at("opening a screen from its chip");
		await screening.locator("#entries a[data-screen-open]").first().click();
		const frame = screening.frameLocator("[data-screen-pane] iframe.screen-frame");
		const drawn = await frame
			.locator("li")
			.first()
			.textContent({ timeout: 15_000 })
			.catch(() => "");
		// Playwright waits for a button to be still in its own frame, and sees nothing of the panel around it that slides
		// in: a button that moves between the press and the release gets no click.
		at("waiting for the panel to have slid in");
		await screening.locator("#panel:not([data-enter])").waitFor();
		at("tapping the screen's button");
		await frame.locator("button.tap").first().click();
		const said = await frame
			.locator(".said")
			.first()
			.textContent({ timeout: 15_000 })
			.catch(() => "");
		check(
			`${name}: a screen opens in the panel, and its button taps through`,
			drawn.includes("bread") && said.startsWith("Done."),
			JSON.stringify({ drawn, said }),
		);
		if ((screening.viewportSize()?.width ?? 1280) >= 768) {
			// The screen keeps what the person did on it, the tap's answer here, through a turn that leaves its app alone,
			// and is laid out again by one that writes to it.
			const reply = async (text) => {
				await say(screening, text);
				await screening.waitForTimeout(1500);
			};
			at("answering a turn that leaves the app alone");
			await reply("what time is it");
			const kept = await frame.locator(".said").count();
			at("answering a turn that writes to the app");
			// An item of this engine's own: the engines before it wrote to the same faux list.
			const item = `${engine}-figs`;
			await reply(`add ${item} to the shopping app`);
			const redrawn = await frame
				.locator("li", { hasText: item })
				.first()
				.textContent({ timeout: 15_000 })
				.catch(() => "");
			check(
				`${name}: a screen is laid out again only when its app changed`,
				kept === 1 && redrawn.includes(item) && (await frame.locator(".said").count()) === 0,
				JSON.stringify({ kept, redrawn }),
			);

			// The screen lays itself out again through the endpoint, with a filter: the next turn that writes to its app
			// lays it out again where the person went, not with the chip's arguments.
			at("filtering the screen");
			await frame.locator("button.filter").click();
			const filtered = await frame
				.locator("button.filter", { hasText: "Show all" })
				.textContent({ timeout: 15_000 })
				.catch(() => "");
			const ticked = await frame.locator("li .done").count();
			at("answering a turn that writes to the filtered app");
			const plums = `${engine}-plums`;
			await reply(`add ${plums} to the shopping app`);
			const stayed = await frame
				.locator("li", { hasText: plums })
				.first()
				.textContent({ timeout: 15_000 })
				.catch(() => "");
			const still = await frame.locator("button.filter").textContent();
			check(
				`${name}: a screen that laid itself out again stays where the person went`,
				filtered === "Show all" && ticked === 0 && stayed.includes(plums) && still === "Show all",
				JSON.stringify({ filtered, ticked, stayed, still }),
			);

			// And once its service, away as the screen was laid out again, is back.
			at("answering a turn that writes to the app while its service is away");
			const screens = (url) => /^\/c\/\d+\/screens\/[^/]+$/.test(url.pathname);
			await screening.route(screens, (route) => route.fulfill({ json: { fallback: { text: "Away." } } }));
			await reply(`add ${engine}-limes to the shopping app`);
			const away = await screening.locator("[data-screen-pane] .screen-line").textContent({ timeout: 5000 });
			await screening.unroute(screens);
			at("answering a turn that writes to the app once its service is back");
			await reply(`add ${engine}-pears to the shopping app`);
			const back = await frame
				.locator("button.filter")
				.textContent({ timeout: 15_000 })
				.catch(() => "");
			check(
				`${name}: a screen its service could not draw for a moment comes back where the person went`,
				away === "Away." && back === "Show all",
				JSON.stringify({ away, back }),
			);

			// Its link opens in a new tab, from the page around the frame.
			at("following the screen's link");
			await screening.context().route("https://faux.invalid/**", (route) => route.fulfill({ body: "Help" }));
			const opened = screening
				.context()
				.waitForEvent("page", { timeout: 10_000 })
				.catch(() => undefined);
			await frame.locator("a.help").click();
			const tab = await opened;
			const said = await frame
				.locator(".said", { hasText: "Opened" })
				.count()
				.catch(() => 0);
			check(`${name}: a screen's link opens in a new tab`, tab !== undefined && said === 1, JSON.stringify({ said }));
			await tab?.close();
		}
		await screening.close();
	});

	const proposing = await send(context, base, "schedule: water the plants", undefined, watch);
	await checkCard({ page: proposing, name, at, check });
	await checkQueue({ page: proposing, name, at, check });
	// The run that answers the refusal starts a moment after the press, and takes the message's pencil away till its end:
	// it is over once that answer, the second one here, is drawn and nothing runs.
	await proposing.locator("#entries button[value=refuse]").click();
	await proposing.locator("#entries .answer-toolbar").nth(1).waitFor({ state: "attached", timeout: 20_000 });
	await idle(proposing);
	await checkEditor({ page: proposing, name, at, check });
	await proposing.close();

	const asking = await send(context, base, "ask me", undefined, watch);
	const option = asking.locator("#entries form[data-ask] button.ask-option").first();
	await option.waitFor({ timeout: 15_000 });
	await checkWaking({ page: asking, name, at, check });
	await checkSignedOut({ context: unworked, url: asking.url(), name, at, check });
	await checkSignedOutSend({ context: unworked, url: asking.url(), name, at, check });
	await checkFailures({ context: unworked, base, path: withFile, name, at, check });
	await option.waitFor({ timeout: 15_000 });
	await option.click();
	await idle(asking);
	await asking.waitForTimeout(1000);
	const own = await asking.locator("#entries .own-message").count();
	check(`${name}: a question card is answered`, own >= 2, `${own} messages of the reader's`);

	// What is new rises into place once: nothing as the page opens, and on a send the reader's message as it leaves, and
	// the answer starting, never the blocks already there, nor the message again as the transcript brings it, nor the
	// answer as it moves from the live part to the transcript.
	at("watching what rises into place");
	await asking.addInitScript(noteStreams);
	await asking.addInitScript(() => {
		window.entrances = [];
		// The pending messages marked to enter (`marked`); of those that went before their entrance started, the ones
		// it was still to start for (`unstarted`), and the ones drawn without one (`missed`).
		window.pending = { marked: 0, unstarted: 0, missed: 0 };
		const started = new WeakSet();
		const still = new WeakSet();
		document.addEventListener(
			"animationstart",
			(event) => {
				if (event.animationName === "enter") {
					started.add(event.target);
					const where = ["entries", "pending-messages", "live"].find((id) => event.target.closest(`#${id}`));
					window.entrances.push(`${where} ${event.target.matches(".own-message") ? "message" : "block"}`);
				}
			},
			true,
		);
		new MutationObserver((records) => {
			for (const record of records) {
				if (record.target.id !== "pending-messages") {
					continue;
				}
				for (const node of record.addedNodes) {
					if (node.nodeType === Node.ELEMENT_NODE && node.dataset.enter !== undefined) {
						window.pending.marked += 1;
						// The first frame lays it out with its animation, which a busy browser holds for some frames more before it
						// starts it. So by the second, the message has its entrance, started or not, or it is drawn without one.
						requestAnimationFrame(() =>
							requestAnimationFrame(() => {
								if (!node.getAnimations().some((animation) => animation.animationName === "enter")) {
									still.add(node);
								}
							}),
						);
					}
				}
				for (const node of record.removedNodes) {
					if (node.nodeType !== Node.ELEMENT_NODE || started.has(node) || node.dataset.enter === undefined) {
						continue;
					}
					if (still.has(node)) {
						window.pending.missed += 1;
					} else {
						// The transcript brought the message before the pending copy's entrance started, and the transcript's copy,
						// which took its place, rightly does not rise again: the message left the composer marked to rise, which is
						// all the reader could have seen of it.
						window.pending.unstarted += 1;
						window.entrances.push("pending-messages message");
					}
				}
			}
		}).observe(document, { childList: true, subtree: true });
	});
	await asking.reload();
	// Ready to send: the conversation's stream open, so its first snapshot is in before anything is counted, and then
	// the composer wired, which the request ID composer.js gives the typed message says.
	const stream = `${new URL(asking.url()).pathname}/stream`;
	const streamOpen = await asking
		.waitForFunction((path) => window.openStreams?.has(path), stream, { timeout: 10_000 })
		.then(() => true)
		.catch(() => false);
	await asking.waitForTimeout(300);
	const onLoad = await asking.evaluate(() => window.entrances.length);
	await asking.fill("#composer textarea[name=text]", "what time is it");
	const wired = await asking
		.waitForFunction(
			() =>
				document.querySelector("#composer input[name=requestId]")?.value !== "" &&
				document.querySelector("#composer [data-send]")?.disabled === false,
			null,
			{ timeout: 5000 },
		)
		.then(() => true)
		.catch(() => false);
	// Whatever loads the page again between the send and the check, which would start the count over.
	const navigations = [];
	const navigated = (frame) => {
		if (frame === asking.mainFrame()) {
			navigations.push(new URL(frame.url()).pathname);
		}
	};
	asking.on("framenavigated", navigated);
	if (await asking.evaluate(() => matchMedia("(pointer: coarse)").matches)) {
		await asking.locator("#composer button[type=submit]").click();
	} else {
		await asking.keyboard.press("Enter");
	}
	await started(asking);
	await idle(asking);
	await asking.waitForTimeout(1500);
	asking.off("framenavigated", navigated);
	const entrances = await asking.evaluate(() => [...window.entrances].sort().join(", "));
	const pending = await asking.evaluate(() => window.pending);
	const marked = await asking.locator("[data-enter]").count();
	check(
		`${name}: only a new message and answer rise into place, once`,
		onLoad === 0 && entrances === "live block, pending-messages message" && marked === 0,
		JSON.stringify({ onLoad, entrances, marked, pending, streamOpen, wired, navigations }),
	);
	// A busy phone draws at once all that came meanwhile, the transcript's last change after the live part's: an answer
	// that ended would count as new, and rise again, were it drawn in that order. The page is told so by a stream of the
	// check's own, which ends, and the page then connects to its own again.
	const drawnFirst = await asking.evaluate(async () => {
		const order = [];
		document.addEventListener("live:drawn", ({ target }) => order.push(target.id));
		const event = (id) => {
			const lines = document.getElementById(id).innerHTML.split("\n");
			return [`event: ${id}`, "id: again", ...lines.map((line) => `data: ${line}`), "", ""].join("\n");
		};
		const own = window.fetch;
		window.fetch = async () => {
			window.fetch = own;
			return new Response(event("live") + event("entries"));
		};
		const opened = () => new Promise((resolve) => document.addEventListener("live:open", resolve, { once: true }));
		dispatchEvent(new Event("online"));
		await opened();
		await Promise.race([opened(), new Promise((resolve) => setTimeout(resolve, 5000))]);
		return order.slice(0, 2).join();
	});
	check(
		`${name}: the transcript is drawn before the live part, whichever came last`,
		drawnFirst === "entries,live",
		drawnFirst,
	);

	// On a slow network, a message shows faded as it leaves and the composer clears at once; it stays put through the
	// snapshots of the answer streaming meanwhile, then gives way to the transcript's, once. One that fails goes back to
	// the composer. In a tab of its own, unwatched: the failure is a 500 on purpose.
	at("sending on a slow network");
	const slow = await open(unworked, asking.url());
	const sending = async (text) => {
		await slow.fill("#composer textarea[name=text]", text);
		if (await slow.evaluate(() => matchMedia("(pointer: coarse)").matches)) {
			await slow.locator("#composer button[type=submit]").click();
		} else {
			await slow.keyboard.press("Enter");
		}
		await slow.waitForTimeout(300);
		return slow.evaluate(() => ({
			pending: [...document.querySelectorAll("#pending-messages > .own-message")].map((node) => node.textContent),
			left: document.querySelector("#composer textarea[name=text]").value,
		}));
	};
	const posts = `**${new URL(asking.url()).pathname}/messages`;
	await slow.route(posts, async (route) => {
		await sleep(1500);
		await route.continue();
	});
	await slow.evaluate(() => {
		window.pendingChanges = 0;
		new MutationObserver((records) => {
			window.pendingChanges += records.length;
		}).observe(document.getElementById("pending-messages"), { childList: true });
	});
	const leaving = await sending("check the time twice");
	// Send waits for the first message's answer: a second Enter before it would send nothing.
	await slow.waitForFunction(() => !document.getElementById("composer").classList.contains("htmx-request"), null, {
		timeout: 10_000,
	});
	await started(slow, 10_000);
	const meanwhile = await sending("and then hi");
	await slow.waitForFunction(() => document.getElementById("pending-messages").childElementCount === 0, null, {
		timeout: 20_000,
	});
	await idle(slow);
	const bubbles = await slow.evaluate(() =>
		[...document.querySelectorAll("#entries .bubble-own, #live .bubble-own")].map((node) => node.textContent.trim()),
	);
	const changes = await slow.evaluate(() => window.pendingChanges);
	check(
		`${name}: a message shows as it leaves, through an answer streaming, then once in the transcript`,
		leaving.pending.join() === "check the time twice" &&
			meanwhile.pending.includes("and then hi") &&
			leaving.left === "" &&
			meanwhile.left === "" &&
			changes === 4 &&
			bubbles.filter((text) => text === "check the time twice" || text === "and then hi").length === 2,
		JSON.stringify({ leaving, meanwhile, changes, bubbles }),
	);
	await slow.unroute(posts);
	await slow.route(posts, async (route) => {
		await sleep(800);
		await route.fulfill({ status: 500, body: "" });
	});
	const failing = await sending("this one fails");
	await slow
		.waitForFunction(() => document.getElementById("view").dataset.sendError === "true", null, { timeout: 5000 })
		.catch(() => {});
	const failed = await slow.evaluate(() => ({
		pending: document.getElementById("pending-messages").childElementCount,
		text: document.querySelector("#composer textarea[name=text]").value,
	}));
	check(
		`${name}: a message that fails to leave goes back to the composer`,
		failing.pending.join() === "this one fails" && failed.pending === 0 && failed.text === "this one fails",
		JSON.stringify({ failing, failed }),
	);
	await slow.close();
	if (unworked !== context) {
		await unworked.close();
	}

	// The answer to what the other tab sent last may still be on its way to this one, and would be the last instead.
	at("waiting for the last answer");
	await idle(asking);
	await asking.locator("#entries .turn:last-child > .answer-toolbar").waitFor({ state: "attached", timeout: 20_000 });
	// What Copy copies, in the place of the clipboard, which a browser under test may refuse.
	await asking.evaluate(() => {
		const writeText = async (text) => {
			window.copied = text;
		};
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
	});
	// A phone gathers an answer's actions in a menu. A wide screen shows them as buttons of their own, then when and how
	// long, while the pointer is on the answer, and no menu: Copy answer copies the text it holds, and Read aloud shows
	// only where the browser has a voice for the answer's language.
	if (narrow) {
		// An answer's menu says when and how long atop its items, and opens above its button, over the answer, sliding
		// nothing sideways: a sheet on a touch screen.
		at("opening an answer's menu");
		const more = asking.locator("#entries .answer-toolbar button[aria-haspopup]").last();
		/**
		 * Where `button`'s answer menu shows: in a sheet, or above or below it, wholly in the transcript under its
		 * header.
		 */
		const answerMenuOf = (button) =>
			button.evaluate((node) => {
				const popover = document.querySelector(".answer-menu > [data-popover]");
				const scroller = document.getElementById("scroller");
				const box = popover.getBoundingClientRect();
				const view = scroller.getBoundingClientRect();
				const header = Number.parseFloat(getComputedStyle(scroller).paddingTop) || 0;
				return {
					shown: popover.getAttribute("aria-hidden") === "false",
					sheet: popover.matches(":popover-open"),
					above: box.bottom <= node.getBoundingClientRect().top,
					below: box.top >= node.getBoundingClientRect().bottom,
					inside: box.top >= view.top + header - 1 && box.bottom <= view.bottom + 1,
					note: popover.querySelector(".menu-note")?.textContent ?? "",
					items: [...popover.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent),
					expanded: node.getAttribute("aria-expanded"),
					wide: scroller.scrollWidth - scroller.clientWidth,
				};
			});
		await more.click();
		await asking.waitForTimeout(400);
		const answerMenu = await answerMenuOf(more);
		check(
			`${name}: an answer's menu says how long it worked and when, ${answerMenu.sheet ? "in a sheet" : "above its button"}`,
			answerMenu.shown &&
				(answerMenu.sheet || (answerMenu.above && answerMenu.inside)) &&
				answerMenu.note.includes("Worked for") &&
				answerMenu.items[0] === "Copy answer" &&
				answerMenu.expanded === "true" &&
				answerMenu.wide <= 0,
			JSON.stringify(answerMenu),
		);
		// An item presses the answer's own button, and closes the menu, the focus back on the button it opened from.
		const copiedFromMenu = await asking.evaluate(async () => {
			document.querySelector('.answer-menu [role="menuitem"]').click();
			await new Promise((resolve) => setTimeout(resolve, 100));
			const button = [...document.querySelectorAll("#entries [data-answer-actions]")].at(-1);
			return {
				copied:
					Boolean(window.copied) && window.copied === button.parentElement.querySelector("[data-copy]").dataset.copy,
				shut: document.querySelector(".answer-menu > [data-popover]").getAttribute("aria-hidden") === "true",
				expanded: button.getAttribute("aria-expanded"),
				focused: document.activeElement === button,
				said: document.querySelector('#toaster .toast:not([aria-hidden="true"])')?.textContent.trim(),
			};
		});
		check(
			`${name}: Copy answer in an answer's menu copies its text, closes the menu and says so`,
			copiedFromMenu.copied &&
				copiedFromMenu.shut &&
				copiedFromMenu.expanded === "false" &&
				copiedFromMenu.focused &&
				copiedFromMenu.said === "Copied",
			JSON.stringify(copiedFromMenu),
		);
		await asking.waitForTimeout(400);
		if (!answerMenu.sheet) {
			// An answer just under the header has too little of the transcript above it: its menu opens below instead.
			const first = asking.locator("#entries .answer-toolbar button[aria-haspopup]").first();
			await first.evaluate((button) => {
				const scroller = document.getElementById("scroller");
				const header = Number.parseFloat(getComputedStyle(scroller).paddingTop) || 0;
				scroller.scrollTop += button.getBoundingClientRect().top - scroller.getBoundingClientRect().top - header - 16;
			});
			await asking.waitForTimeout(300);
			await first.click();
			await asking.waitForTimeout(400);
			const nearTop = await answerMenuOf(first);
			check(
				`${name}: an answer's menu just under the header opens where it shows whole`,
				nearTop.shown && (nearTop.above || nearTop.below) && nearTop.inside,
				JSON.stringify(nearTop),
			);
			await asking.keyboard.press("Escape");
			await asking.waitForTimeout(400);
		}
	} else {
		at("an answer's own buttons");
		const turn = asking.locator("#entries .turn:has(> .answer-toolbar)").last();
		await turn.hover();
		await asking.waitForTimeout(200);
		const buttons = await turn.evaluate(async (node) => {
			const toolbar = node.querySelector(":scope > .answer-toolbar");
			const shown = (element) => element?.checkVisibility({ opacityProperty: true, visibilityProperty: true });
			const read = toolbar.querySelector(".answer-actions > [data-speak]");
			const html = document.documentElement.dataset;
			const voices = (html.voices ?? "").split(" ");
			const note = toolbar.querySelector(".answer-note");
			const copy = toolbar.querySelector("[data-copy]");
			copy.click();
			await new Promise((resolve) => setTimeout(resolve, 100));
			const scroller = document.getElementById("scroller");
			const box = toolbar.getBoundingClientRect();
			return {
				menu: shown(toolbar.querySelector(":scope > [data-answer-actions]")),
				shown: [...toolbar.querySelectorAll(".answer-actions > .btn")]
					.filter(shown)
					.map((button) => button.getAttribute("aria-label") ?? button.querySelector(".sr-only")?.textContent),
				read:
					shown(read) ===
					(voices.includes(read.dataset.lang) ||
						(document.getElementById("view").dataset.cloudVoice !== undefined && html.webAudio !== undefined)),
				note: shown(note) ? note.textContent : "",
				copied: Boolean(window.copied) && window.copied === copy.dataset.copy,
				marked: copy.dataset.copied === "true",
				inside: box.right <= scroller.getBoundingClientRect().right,
				wide: scroller.scrollWidth - scroller.clientWidth,
			};
		});
		check(
			`${name}: an answer shows its actions as buttons, and how long it worked and when, without a menu`,
			!buttons.menu &&
				buttons.shown.includes("Copy answer") &&
				buttons.read &&
				buttons.note.includes("Worked for") &&
				buttons.copied &&
				buttons.marked &&
				buttons.inside &&
				buttons.wide <= 0,
			JSON.stringify(buttons),
		);
	}

	// A conversation's menu: a popover by its button under a pointer, a sheet along the bottom edge on a touch screen,
	// over the page; Escape closes either.
	at("opening the conversation's menu");
	const trigger = asking.locator("#thread-actions button[aria-haspopup]");
	await trigger.click();
	await asking.waitForTimeout(400);
	const menu = await asking.evaluate(async () => {
		const popover = document.querySelector("#thread-actions [data-popover]");
		// Measured once it has risen: on a busy machine the sheet may still be on its way after the wait above.
		await Promise.all(popover.getAnimations().map((animation) => animation.finished.catch(() => {})));
		const box = popover.getBoundingClientRect();
		return {
			coarse: matchMedia("(pointer: coarse)").matches,
			shown: popover.getAttribute("aria-hidden") === "false",
			sheet: popover.matches(":popover-open"),
			bottom: Math.round(box.bottom),
			width: Math.round(box.width),
			height: innerHeight,
			full: innerWidth,
			// Why a sheet that does not end at the bottom is where it is.
			visual: { height: visualViewport?.height, top: visualViewport?.offsetTop },
			root: {
				height: getComputedStyle(document.documentElement).getPropertyValue("--viewport-height"),
				top: getComputedStyle(document.documentElement).getPropertyValue("--viewport-top"),
				lift: getComputedStyle(document.documentElement).getPropertyValue("--sheet-lift"),
				client: document.documentElement.clientHeight,
			},
			computed: (({ bottom, top, maxHeight }) => ({ bottom, top, maxHeight }))(getComputedStyle(popover)),
		};
	});
	const placed = menu.coarse
		? menu.sheet && menu.bottom === menu.height && menu.width === menu.full
		: !menu.sheet && menu.bottom < menu.height && menu.width < menu.full;
	check(
		`${name}: a menu opens as ${menu.coarse ? "a sheet along the bottom" : "a popover by its button"}`,
		menu.shown && placed,
		JSON.stringify(menu),
	);
	at("closing the menu with Escape");
	// WebKit does not focus a tapped button, and Escape goes to the menu from the focus.
	await trigger.focus();
	await asking.keyboard.press("Escape");
	await asking.waitForTimeout(400);
	const shut = await asking.evaluate(() => {
		const popover = document.querySelector("#thread-actions [data-popover]");
		return popover.getAttribute("aria-hidden") === "true" && !popover.matches(":popover-open");
	});
	check(`${name}: Escape closes the menu`, shut);
	await asking.close();

	// The keyboard answers a card of several questions: with focus nowhere, 1 picks the first option of the first
	// question without an answer, then of the next, and Enter sends it once each has one.
	const several = await send(context, base, "ask me several questions", undefined, watch);
	await several.locator("#entries form.ask-form[data-ask]").waitFor({ timeout: 15_000 });
	const nowhere = () => several.evaluate(() => document.activeElement?.blur());
	const questions = await several.locator("#entries form.ask-form .ask-question").count();
	for (let index = 0; index < questions; index++) {
		await nowhere();
		await several.keyboard.press("1");
	}
	const picked = await several.locator("#entries form.ask-form input:checked").count();
	await nowhere();
	await several.keyboard.press("Enter");
	await idle(several);
	await several.waitForTimeout(1000);
	const keyed = await several.locator("#entries .own-message").count();
	check(
		`${name}: number keys answer a question card, and Enter sends it`,
		questions > 0 && picked === questions && keyed >= 2,
		JSON.stringify({ questions, picked, keyed }),
	);
	await several.close();

	// A message's editor opens in its bubble's place and keeps what is typed through the transcript's updates (the
	// steps' recap lands after the answer); Escape closes it as it was; sending opens the new version, whose arrows go
	// back to the first.
	const editing = await send(context, base, "check the time twice", undefined, watch);
	const original = new URL(editing.url()).pathname;
	const message = editing.locator("#entries .own-message").first();
	const coarse = await editing.evaluate(() => matchMedia("(pointer: coarse)").matches);
	const touch = await editing.evaluate(() => matchMedia("(hover: none)").matches);
	const tap = (locator) => (coarse ? locator.tap() : locator.click());
	/**
	 * Presses and holds `mine`'s bubble, as a finger does, for longer than a long press takes by the page's own clock: on
	 * a busy page, a release timed from here could come before the page's timer ran, and cancel the press.
	 */
	const hold = async (mine) => {
		const bubble = mine.locator(".bubble-own");
		const box = await bubble.boundingBox();
		const point = { pointerType: "touch", isPrimary: true, clientX: box.x + 8, clientY: box.y + 8 };
		await bubble.dispatchEvent("pointerdown", point);
		await mine.page().evaluate(() => new Promise((held) => setTimeout(held, 700)));
		await bubble.dispatchEvent("pointerup", point);
		await mine.page().waitForTimeout(400);
	};
	/** Edit in `page`'s message menu. */
	const editItem = (page) => page.locator('.message-menu [role="menuitem"][data-message-edit]');
	/**
	 * Opens `mine`'s editor: from its pencil under a pointer, from Edit in the menu its long press opens on a touch
	 * screen.
	 */
	const openEditor = async (mine) => {
		if (touch) {
			await hold(mine);
			await tap(editItem(mine.page()));
		} else {
			await mine.hover().catch(() => {});
			await tap(mine.locator(".message-toolbar > [data-edit-open]"));
		}
	};
	/** The page's message menu: whether it shows, as a sheet, which items it offers, and which is active. */
	const messageMenu = (page) =>
		page.evaluate(() => {
			const popover = document.querySelector(".message-menu > [data-popover]");
			const items = [...popover.querySelectorAll('[role="menuitem"]')].filter((item) => item.checkVisibility());
			return {
				shown: popover.getAttribute("aria-hidden") === "false",
				sheet: popover.matches(":popover-open"),
				items: items.map((item) => item.textContent).join(),
				active: popover.querySelector('[role="menuitem"].active')?.textContent ?? "",
			};
		});
	at("opening a message's editor");
	if (touch) {
		// A touch screen shows no pencil: holding the message opens the page's message menu as a sheet, to copy it or
		// edit it; Edit moves the focus into the editor.
		const pencil = await message.locator(".message-toolbar > [data-edit-open]").isVisible();
		await hold(message);
		const held = await messageMenu(editing);
		check(
			`${name}: holding a message opens its menu as a sheet, to copy or edit it, and shows no pencil`,
			!pencil && held.shown && held.sheet && held.items === "Copy message,Edit message",
			JSON.stringify({ pencil, ...held }),
		);
		await tap(editItem(editing));
		await editing.waitForTimeout(300);
		const focused = await message.evaluate((node) => document.activeElement === node.querySelector("form textarea"));
		check(`${name}: Edit in a message's menu puts the focus in its editor`, focused, String(focused));
	} else {
		await openEditor(message);
	}
	const box = message.locator("form[data-edit] textarea");
	await box.fill("check the time once");
	// The server draws the message knowing nothing of its editor.
	await redrawTranscript(editing);
	const kept = await message.evaluate((node) => ({
		open: node.hasAttribute("data-editing"),
		text: node.querySelector("form[data-edit] textarea")?.value,
		request: node.querySelector("form[data-edit] input[name=requestId]")?.value ?? "",
		wide: Math.max(
			...["scroller", "entries"].map((id) => {
				const element = document.getElementById(id);
				return element ? element.scrollWidth - element.clientWidth : 0;
			}),
		),
	}));
	check(
		`${name}: an open editor keeps its text through the transcript's updates`,
		kept.open && kept.text === "check the time once" && kept.request.length >= 8,
		JSON.stringify(kept),
	);
	check(`${name}: an open editor slides nothing sideways`, kept.wide <= 0, `${kept.wide}px too wide`);
	at("closing the editor");
	await box.press("Escape");
	const reverted = await message.evaluate((node) => {
		const shut = {
			open: node.hasAttribute("data-editing") || node.querySelector("form") !== null,
			bubble: getComputedStyle(node.querySelector(".bubble-own")).display !== "none",
		};
		const focused = document.activeElement;
		node.querySelector("[data-edit-open]").click();
		const { value, required } = node.querySelector("form textarea");
		node.querySelector("[data-edit-cancel]").click();
		focused.focus();
		return { ...shut, value, required };
	});
	check(
		`${name}: Escape closes the editor, which opens again on the message as it was`,
		!reverted.open && reverted.bubble && reverted.value === "check the time twice" && reverted.required,
		JSON.stringify(reverted),
	);
	if (touch) {
		// A screen reader opens the menu from the button under the message, which gets the focus back once it closes.
		at("opening a message's menu from its button");
		const opener = message.locator("[data-message-actions]");
		await opener.focus();
		await editing.keyboard.press("Enter");
		await editing.waitForTimeout(400);
		const fromButton = await messageMenu(editing);
		const expanded = await opener.getAttribute("aria-expanded");
		await editing.keyboard.press("Escape");
		await editing.waitForTimeout(400);
		const back = await opener.evaluate((button) => document.activeElement === button);
		const collapsed = await opener.getAttribute("aria-expanded");
		check(
			`${name}: a message's button opens its menu, says it is open, and has the focus back once it closes`,
			fromButton.shown &&
				fromButton.items === "Copy message,Edit message" &&
				expanded === "true" &&
				collapsed === "false" &&
				back,
			JSON.stringify({ ...fromButton, expanded, collapsed, back }),
		);
		// A message without a pencil, as while an answer runs, or someone else's, is only copied, the first item active.
		await message.evaluate((node) => {
			const pencil = node.querySelector(":scope > .message-toolbar > [data-edit-open]");
			window.pencilAt = [pencil, pencil.parentElement, pencil.nextSibling];
			pencil.remove();
		});
		await hold(message);
		const copyOnly = await messageMenu(editing);
		check(
			`${name}: holding a message with no pencil offers to copy it alone`,
			copyOnly.shown && copyOnly.items === "Copy message" && copyOnly.active === "Copy message",
			JSON.stringify(copyOnly),
		);
		await editing.keyboard.press("Escape");
		await editing.evaluate(() => {
			const [pencil, toolbar, next] = window.pencilAt;
			toolbar.insertBefore(pencil, next);
		});
		await editing.waitForTimeout(400);
		// A touch screen wide enough for a popover opens it at the message, inside the screen.
		at("holding a message on a tablet");
		const tablet = await context.browser().newContext({
			viewport: { width: 1024, height: 768 },
			hasTouch: true,
			isMobile: true,
		});
		try {
			const wide = await open(tablet, editing.url());
			const first = wide.locator("#entries .own-message").first();
			const placement = () =>
				wide.evaluate(() => {
					const popover = document.querySelector(".message-menu > [data-popover]").getBoundingClientRect();
					const bubble = document.querySelector("#entries .bubble-own").getBoundingClientRect();
					return {
						beside: Math.min(Math.abs(popover.top - bubble.bottom), Math.abs(bubble.top - popover.bottom)) <= 8,
						aligned: Math.abs(popover.right - bubble.right) <= 1,
						inside:
							popover.left >= 0 && popover.top >= 0 && popover.right <= innerWidth && popover.bottom <= innerHeight,
					};
				});
			await hold(first);
			const placed = await placement();
			const tabletMenu = await messageMenu(wide);
			check(
				`${name}: on a tablet, holding a message opens its menu beside it, inside the screen`,
				tabletMenu.shown && !tabletMenu.sheet && placed.beside && placed.aligned && placed.inside,
				JSON.stringify({ ...tabletMenu, ...placed }),
			);
			// A message taller than the screen has room for, its start scrolled out of sight, has it inside the screen too.
			await wide.keyboard.press("Escape");
			await wide.waitForTimeout(300);
			await wide.evaluate(() => {
				const bubble = document.querySelector("#entries .bubble-own");
				bubble.style.minHeight = `${innerHeight * 1.5}px`;
				const scroller = document.getElementById("scroller");
				scroller.scrollTop += bubble.getBoundingClientRect().bottom - innerHeight * 0.8;
			});
			await wide.waitForTimeout(300);
			await hold(first);
			const tall = await placement();
			const tallMenu = await messageMenu(wide);
			check(
				`${name}: on a tablet, a message taller than the screen opens its menu inside the screen`,
				tallMenu.shown && tall.aligned && tall.inside,
				JSON.stringify({ ...tallMenu, ...tall }),
			);
		} finally {
			await tablet.close();
		}
	}
	at("sending an edit");
	await openEditor(message);
	await box.fill("check the time once");
	if (coarse) {
		await message.locator("form[data-edit] button[type=submit]").tap();
	} else {
		await box.press("Enter");
	}
	await editing.waitForURL((url) => /^\/c\/\d+$/.test(url.pathname) && url.pathname !== original, { timeout: 20_000 });
	await idle(editing);
	const arrows = async () =>
		editing.evaluate(() => {
			const count = document.querySelector("#entries .version-count [aria-hidden]")?.textContent ?? "";
			const back = document.querySelector('#entries .version-arrows a[href^="/c/"]')?.getAttribute("href");
			return { count, back, said: document.querySelector("#entries .bubble-own")?.textContent?.trim() };
		});
	const edited = await arrows();
	check(
		`${name}: an edit opens its version, with arrows back to the first`,
		edited.count === "2/2" && edited.back === original && edited.said === "check the time once",
		JSON.stringify(edited),
	);
	at("following the arrow back");
	await tap(editing.locator("#entries .version-arrows a").first());
	await editing.waitForURL((url) => url.pathname === original, { timeout: 10_000 });
	await idle(editing);
	const back = await arrows();
	check(
		`${name}: the arrow goes back to the first version`,
		back.count === "1/2" && back.said === "check the time twice",
		JSON.stringify(back),
	);
	await editing.close();

	// In a long conversation, opening a message's editor keeps the page where it is: opened at its end, where the page
	// follows what comes, through the stream's next update (a title here); scrolled up to an early message, and after
	// Cancel too. The transcript scrolls, never the page.
	at("editing in a long conversation");
	const lengthy = await open(context, `${base}${withLength}`, watch);
	const messages = lengthy.locator("#entries .own-message");
	const topIn = (locator) => locator.evaluate((node) => Math.round(node.getBoundingClientRect().top));
	const scrolled = () => lengthy.evaluate(() => Math.round(document.getElementById("scroller")?.scrollTop ?? -1));
	const lastAsked = messages.last();
	const atEnd = await topIn(lastAsked);
	await openEditor(lastAsked);
	await post(base, `${withLength}/rename`, { title: `Long, read in ${name}` });
	await lengthy.waitForFunction((title) => document.title.startsWith(title), `Long, read in ${name}`, {
		timeout: 10_000,
	});
	await lengthy.waitForTimeout(300);
	const updated = await topIn(lastAsked);
	await lastAsked.locator("form[data-edit] textarea").press("Escape");
	const early = messages.nth(1);
	// Again once there: the turns near it then have their own heights, not the ones guessed.
	for (let times = 0; times < 2; times++) {
		await lengthy.evaluate(() => {
			const scroller = document.getElementById("scroller");
			const message = document.querySelectorAll("#entries .own-message")[1];
			if (scroller && message) {
				scroller.scrollTop += message.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 120;
			}
		});
		await lengthy.waitForTimeout(300);
	}
	const up = await scrolled();
	await openEditor(early);
	await lengthy.waitForTimeout(300);
	const whileEditing = await scrolled();
	await tap(early.locator("[data-edit-cancel]"));
	await lengthy.waitForTimeout(300);
	const cancelled = await scrolled();
	check(
		`${name}: opening a message's editor in a long conversation keeps the page where it is`,
		Math.abs(updated - atEnd) <= 1 && up > 0 && whileEditing === up && cancelled === up,
		JSON.stringify({ atEnd, updated, up, whileEditing, cancelled }),
	);

	// Going back with the keyboard or the scrollbar right after the transcript got shorter, by a block of steps the reader
	// closed say, is the reader's doing, not the browser's, and the next update leaves them there. The block is the
	// check's own, above the messages.
	at("going back to the start of a long conversation");
	const shorter = await open(context, `${base}${withLength}`, watch);
	// The page holds the end as it opens, until the reader touches anything.
	await shorter.keyboard.press("Shift");
	const wentBack = await shorter.evaluate(async () => {
		const scroller = document.getElementById("scroller");
		const settle = async () => {
			for (let frame = 0; frame < 5; frame++) {
				await new Promise((resolve) => requestAnimationFrame(resolve));
			}
			// Out of the frame, as a reader's scroll is: the stream may draw later in it, before the scroll's own event.
			await new Promise((resolve) => setTimeout(resolve));
		};
		const updated = async () => {
			document.dispatchEvent(new CustomEvent("live:frame"));
			await settle();
			return Math.round(scroller.scrollTop);
		};
		const steps = document.createElement("div");
		steps.style.height = "2000px";
		document.querySelector("#entries > .transcript").prepend(steps);
		const atEnd = await updated();
		steps.style.height = "1900px";
		scroller.scrollTop = 0;
		await settle();
		return { atEnd, back: await updated() };
	});
	check(
		`${name}: a reader who goes back to the start of a long conversation stays there`,
		wentBack.atEnd > 1000 && wentBack.back === 0,
		JSON.stringify(wentBack),
	);
	await shorter.close();

	// An answer's "Back to the start" and "Jump to latest" glide where they go, from a screen short of a far place, and
	// land as a cut would: the question the answer follows at the top, following stopped, or the end with what came
	// during the glide, following again; scrolled back on the way, they stay where the reader took them. Each is clicked
	// from the page, so it need not be in view, after a scroll to the transcript's other end, and its places are read
	// each frame until they hold still: with motion they pass through places between, without it they take one step.
	// The transcript grows as the stream's updates make it: content in the live part, then their event. On the way back,
	// what is above the question grows, as turns drawn for the first time do.
	// A glide goes by the clock, for about 200 ms: a machine whose next frame comes later than that draws none of it.
	at("gliding back to an answer's start and to the latest");
	const jump = (what, { twice = false, grow = false, back = false, above = false } = {}) =>
		lengthy.evaluate(
			async ({ what, twice, grow, back, above }) => {
				const scroller = document.getElementById("scroller");
				const starts = document.querySelectorAll("[data-to-start]");
				const start = starts[Math.min(2, starts.length - 1)];
				if (!start) {
					return { error: "no answer to go back to the start of" };
				}
				let question = start.closest(".turn").previousElementSibling;
				while (question && !question.matches(".own-message")) {
					question = question.previousElementSibling;
				}
				window.growTranscript = () => {
					const room = document.createElement("div");
					room.style.height = "400px";
					document.getElementById("live").append(room);
					document.dispatchEvent(new CustomEvent("live:frame"));
				};
				const button = what === "latest" ? document.getElementById("jump-latest") : start;
				// The reader goes there as something takes another height, as turns do once drawn: they stay there all the same.
				const taller = document.createElement("div");
				taller.style.height = "10px";
				document.getElementById("live").append(taller);
				scroller.scrollTop = what === "start" ? scroller.scrollHeight : 0;
				await new Promise((resolve) => setTimeout(resolve, 300));
				button.click();
				// Where the click put it, a screen short of where it goes: the glide is on its way once it left.
				const from = scroller.scrollTop;
				let wentBack = !back;
				const places = new Set();
				let last = -1;
				let still = 0;
				let drawn = performance.now();
				let slowest = 0;
				for (let frame = 0; frame < 300 && still < 20; frame++) {
					await new Promise((resolve) => requestAnimationFrame(resolve));
					slowest = Math.max(slowest, Math.round(performance.now() - drawn));
					drawn = performance.now();
					if (frame === 2 && twice) {
						button.click();
					}
					if (frame === 4 && grow) {
						window.growTranscript();
					}
					if (frame === 4 && above) {
						const grown = document.createElement("div");
						grown.style.height = "100px";
						question.parentElement.prepend(grown);
					}
					// Back on the glide's first step, not after a count of frames: a busy machine draws fewer of them, and the
					// glide, which goes by the clock, would be near its end. It may be near it on its first step too, so by more
					// than the half screen from the end under which the page offers no "Jump to latest".
					if (!wentBack && scroller.scrollTop !== from) {
						scroller.scrollTop -= Math.ceil(scroller.clientHeight * 0.6);
						wentBack = true;
					}
					// Where the reader sees the question, not how far the transcript is scrolled: that changes too, with
					// nothing moving on the screen, as the turns above it take their own heights.
					const top = Math.round(question?.getBoundingClientRect().top ?? scroller.scrollTop);
					still = top === last ? still + 1 : 0;
					last = top;
					places.add(top);
				}
				const header = Number.parseFloat(getComputedStyle(scroller).paddingTop) || 0;
				const at = question?.getBoundingClientRect().top;
				return {
					places: places.size,
					slowest,
					fromEnd: Math.round(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop),
					questionAt: at === undefined ? null : Math.round(at - scroller.getBoundingClientRect().top - header),
					jumpShown: !document.getElementById("jump-latest").hidden,
				};
			},
			{ what, twice, grow, back, above },
		);
	// How far an update that grows the transcript moves it: to its end while following, nowhere otherwise.
	const afterGrowth = () =>
		lengthy.evaluate(async () => {
			const scroller = document.getElementById("scroller");
			const before = scroller.scrollTop;
			window.growTranscript();
			for (let frame = 0; frame < 10; frame++) {
				await new Promise((resolve) => requestAnimationFrame(resolve));
			}
			return {
				moved: Math.round(scroller.scrollTop - before),
				fromEnd: Math.round(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop),
			};
		});
	const glided = (went) => went.places > 2;
	/** Where a jump went, asked for again when no frame of its glide was drawn, but not when the page cut there. */
	const glide = async (what, options) => {
		let went = await jump(what, options);
		for (let again = 0; again < 5 && !glided(went) && went.slowest > 100; again++) {
			went = await jump(what, options);
		}
		return went;
	};
	const backTwice = await glide("start", { twice: true, above: true });
	const heldBack = await afterGrowth();
	check(
		`${name}: "Back to the start", clicked twice, glides to the question its answer follows and stops following`,
		glided(backTwice) && Math.abs(backTwice.questionAt - 16) <= 2 && backTwice.jumpShown && heldBack.moved === 0,
		JSON.stringify({ backTwice, heldBack }),
	);
	const latest = await glide("latest", { grow: true });
	const followed = await afterGrowth();
	check(
		`${name}: "Jump to latest" glides to the end, with what came on the way, and follows again`,
		glided(latest) && latest.fromEnd <= 1 && !latest.jumpShown && followed.fromEnd <= 1,
		JSON.stringify({ latest, followed }),
	);
	const leftOnTheWay = await jump("latest", { back: true });
	const heldThere = await afterGrowth();
	check(
		`${name}: scrolled back during "Jump to latest", the transcript stays where the reader took it`,
		leftOnTheWay.fromEnd > 1 && leftOnTheWay.jumpShown && heldThere.moved === 0,
		JSON.stringify({ leftOnTheWay, heldThere }),
	);
	await lengthy.emulateMedia({ reducedMotion: "reduce" });
	const still = await jump("start");
	await lengthy.emulateMedia({ reducedMotion: null });
	check(
		`${name}: with less motion, "Back to the start" goes in one step`,
		still.places === 1 && Math.abs(still.questionAt - 16) <= 2,
		JSON.stringify(still),
	);
	await lengthy.close();

	// A phone's composer, open and empty, folds into its pill once the focus goes nowhere, and the transcript's end moves
	// down with it: a tap on the last answer's "Back to the start" must have clicked by then. Safari on iOS focuses no
	// button on a tap, and looks again for what is under the finger as it lifts: the events here are what it sends, since
	// a tap of the driver's focuses the button. Tapped with the text focused, then with the composer open and the focus
	// nowhere already, as the + leaves it.
	if (coarse && narrow) {
		at("tapping an answer's button while the composer is focused");
		const tapping = await open(context, `${base}${withLength}`, watch);
		const tapStart = (focused) =>
			tapping.evaluate(async (focused) => {
				const scroller = document.getElementById("scroller");
				const form = document.getElementById("composer");
				const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
				const press = (node, type) =>
					node.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "touch" }));
				form.elements.text.value = "";
				form.elements.text.focus();
				if (!focused) {
					press(document.getElementById("composer-menu-trigger"), "pointerdown");
					document.activeElement.blur();
				}
				await settle();
				scroller.scrollTop = scroller.scrollHeight;
				await settle();
				const button = [...document.querySelectorAll("#entries [data-to-start]")].at(-1);
				const box = button.getBoundingClientRect();
				const under = () =>
					document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest("[data-to-start]");
				const open = form.dataset.open !== undefined;
				let clicked = false;
				button.addEventListener("click", () => {
					clicked = true;
				});
				press(button, "pointerdown");
				press(button, "pointerup");
				await new Promise((resolve) => setTimeout(resolve, 30));
				const pressed = under();
				pressed?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
				document.activeElement?.blur();
				if (pressed && under() === pressed) {
					pressed.click();
				}
				await settle();
				return { open, clicked, folded: form.dataset.open === undefined };
			}, focused);
		const whileFocused = await tapStart(true);
		const whileOpen = await tapStart(false);
		check(
			`${name}: a tap on an answer's button clicks it, and only then folds the open composer`,
			[whileFocused, whileOpen].every(({ open, clicked, folded }) => open && clicked && folded),
			JSON.stringify({ whileFocused, whileOpen }),
		);
		await tapping.close();
	}

	// On a touch screen, a swipe to the right on an app's page goes back to the Apps page, as iOS's own back gesture
	// would, and there, with nowhere to go back to, it opens the sidebar. The touches are plain events with their
	// points, all the page reads, which every engine dispatches.
	const appPage = pages.find((path) => /^\/apps\/[^/]+\/[^/]+$/.test(path));
	if (coarse && appPage) {
		at("opening an app's page on a phone");
		const swiping = await open(context, `${base}${appPage}`, watch);
		// Going back lands on the Apps page, whose stream must be open before the check leaves it, since WebKit reports a
		// stream left while it connects as a failed access control check and an SSE error.
		await swiping.addInitScript(noteStreams);
		// On a phone it opens as the panel does: a thin bar that says App and closes it, then the screen over the rest.
		const opened = await swiping
			.waitForSelector(".screen-frame", { timeout: 10_000 })
			.then(() =>
				swiping.evaluate(() => {
					const visible = (el) => el !== null && el.getClientRects().length > 0;
					const bar = document.querySelector(".app-bar");
					const close = bar?.querySelector('a[href="/apps"][aria-label]') ?? null;
					const frame = document.querySelector(".screen-frame")?.getBoundingClientRect();
					const html = document.documentElement;
					return {
						bar: visible(bar) ? bar.querySelector(".panel-title")?.textContent : undefined,
						close: visible(close),
						header: visible(document.querySelector(".app-header")),
						filled: frame === undefined ? 0 : (frame.bottom - (bar?.getBoundingClientRect().bottom ?? 0)) / innerHeight,
						wide: html.scrollWidth - html.clientWidth,
					};
				}),
			)
			.catch((error) => ({ error: String(error) }));
		check(
			`${name}: an app's page on a phone is a bar that says App with its ×, then the screen over the rest`,
			opened.bar === "App" && opened.close && !opened.header && opened.filled > 0.85 && opened.wide <= 0,
			JSON.stringify(opened),
		);

		at("swiping back from an app's page");
		// A swipe from the point `y` down the screen, `x` from its left edge, on whatever is there, as a finger's would be.
		const swipe = (x, y) =>
			swiping.evaluate(
				async ([x, y]) => {
					window.openStreams?.clear();
					const top = document.elementFromPoint(x, y);
					for (const [type, at] of [
						["touchstart", x],
						["touchmove", x + 30],
						["touchmove", x + 120],
						["touchend", x + 120],
					]) {
						const event = new Event(type, { bubbles: true });
						Object.defineProperty(event, "touches", {
							value: type === "touchend" ? [] : [{ clientX: at, clientY: y }],
						});
						top?.dispatchEvent(event);
					}
					// As it leaves, it slides nothing sideways.
					await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
					const html = document.documentElement;
					return { on: top?.className ?? top?.tagName, wide: html.scrollWidth - html.clientWidth };
				},
				[x, y],
			);
		const back = async () => {
			const landed = await swiping
				.waitForURL((url) => url.pathname === "/apps", { timeout: 10_000 })
				.then(() => true)
				.catch(() => false);
			if (landed) {
				await swiping
					.waitForFunction(() => window.openStreams?.has("/apps/stream"), null, { timeout: 10_000 })
					.catch(() => {});
			}
			return landed;
		};
		// From the bar, then from the strip along the left edge over the frame, which keeps its own touches.
		const fromBar = await swipe(20, 30);
		const barLanded = await back();
		await swiping.goto(`${base}${appPage}`);
		await swiping.waitForSelector(".screen-frame", { timeout: 10_000 }).catch(() => {});
		const middle = await swiping.evaluate(() => Math.round(innerHeight / 2));
		// A point beside the strip is the screen's own.
		const beside = await swiping.evaluate((y) => document.elementFromPoint(12, y)?.tagName, middle);
		const fromEdge = await swipe(3, middle);
		const edgeLanded = await back();
		await swiping.waitForTimeout(300);
		await swipe(20, 30);
		await swiping.waitForTimeout(300);
		const sidebar = await swiping.evaluate(() => document.getElementById("sidebar")?.getAttribute("aria-hidden"));
		check(
			`${name}: a swipe to the right from an app's page's bar, or from its left edge over the screen, goes back to the Apps page, and there opens the sidebar`,
			barLanded &&
				edgeLanded &&
				fromEdge.on === "app-edge" &&
				beside === "IFRAME" &&
				fromBar.wide <= 0 &&
				fromEdge.wide <= 0 &&
				sidebar === "false",
			JSON.stringify({
				barLanded,
				edgeLanded,
				fromBar,
				beside,
				fromEdge,
				sidebar,
				at: new URL(swiping.url()).pathname,
			}),
		);
		// A screen taller than the phone keeps the phone's height and scrolls inside its frame: the page never moves.
		// Chromium alone takes a finger's touches through its protocol.
		if (engine === "chromium") {
			// Its rows are added to the app, in the app's turn.
			await withApp(context, async () => {
				at("scrolling an app's page inside its screen");
				const app = decodeURIComponent(appPage.split("/").slice(2).join("/"));
				const rows = async () =>
					(await (await fetch(`${base}${appPage}/screens`)).json()).result?.structuredContent?.rows?.length ?? 0;
				// Rows enough, through the screen's own route, as its button would add them.
				for (let added = await rows(); added < 40; added += 1) {
					await fetch(`${base}${appPage}/call`, {
						method: "POST",
						headers: { "hx-request": "true", "content-type": "application/json" },
						body: JSON.stringify({
							name: "screen_call",
							arguments: { app, kind: "action", name: "add_item", arguments: { item: `row ${added}` } },
						}),
					});
				}
				await swiping.goto(`${base}${appPage}`);
				await swiping.waitForSelector(".screen-frame", { timeout: 10_000 });
				const inner = async () => {
					for (const frame of swiping.frames()) {
						if (frame !== swiping.mainFrame()) {
							const tall = await frame
								.evaluate(() => document.scrollingElement.scrollHeight > innerHeight + 100)
								.catch(() => false);
							if (tall) {
								return frame;
							}
						}
					}
					return undefined;
				};
				let screen;
				for (let tries = 0; tries < 50 && screen === undefined; tries += 1) {
					screen = await inner();
					if (screen === undefined) {
						await swiping.waitForTimeout(200);
					}
				}
				const touch = await swiping.context().newCDPSession(swiping);
				// A finger's drag over the screen, from below the middle up by a third of the phone.
				const drag = (type, y) =>
					touch.send("Input.dispatchTouchEvent", { type, touchPoints: y ? [{ x: 120, y }] : [] });
				await drag("touchStart", middle + 150);
				for (let y = middle + 140; y >= middle - 150; y -= 10) {
					await drag("touchMove", y);
				}
				await drag("touchEnd");
				await touch.detach();
				const fitted = await swiping.evaluate(() => ({
					bottom: Math.round(document.querySelector(".screen-frame")?.getBoundingClientRect().bottom ?? 0),
					height: innerHeight,
					page: document.getElementById("app-scroller")?.scrollTop ?? -1,
				}));
				const scrolled = (await screen?.evaluate(() => document.scrollingElement.scrollTop).catch(() => 0)) ?? 0;
				check(
					`${name}: a screen taller than the phone keeps the phone's height and scrolls inside its frame`,
					screen !== undefined && fitted.bottom <= fitted.height + 1 && fitted.page === 0 && scrolled > 50,
					JSON.stringify({ tall: screen !== undefined, ...fitted, scrolled }),
				);
			});
		}
		await swiping.close();
	}
	// Last, since every usage page open is drawn again with it, as another context may be measuring its grid.
	at("removing a person");
	const leaver = `${engine}-${label}`.toLowerCase();
	await named(base, leaver, `Leaver ${leaver}`);
	const usagePage = await look("/usage");
	const removed = await removesPerson(usagePage, leaver);
	at("pushing the notice of it away");
	const notice = removed.ok ? await pushesNotice(usagePage) : {};
	await usagePage.close();
	check(
		`${name}: a person is removed once their address is typed in the dialog, and the page says so`,
		removed.ok,
		JSON.stringify(removed),
	);
	check(
		`${name}: a notice pulled down stays, and one pushed up follows the finger and leaves by the top of the screen`,
		notice.pulled === 0 && notice.stays && notice.pushed === -60 && notice.gone && notice.upwards && notice.bottom <= 0,
		JSON.stringify(notice),
	);

	check(`${name}: no error after the interactions`, errors.length === 0, errors.slice(0, 3).join(" || "));
}

/** The W3C WebDriver key of an element in a driver's answers. */
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";

/**
 * Safari itself, the build people use, at desktop width and with its service worker, through `safaridriver` over
 * WebDriver's HTTP API: turned on once with `sudo safaridriver --enable`. The driver reports no page error or console
 * message, so a page is checked by its modules: `import()` of its own main.js settles as the page's did, and rejects
 * with the first error any module of the graph threw. Errors thrown after the load are kept by a listener the check
 * puts on the page, and read before it leaves. Then the settings dialog, the thread search, a file in the viewer and a
 * question answered, as in the other engines.
 */
async function safari(base, pages, withFile) {
	const name = "safari 1280";
	const port = 4400 + (process.pid % 500);
	const driver = spawn("safaridriver", ["--port", String(port)], { stdio: "inherit" });
	// Without a driver (not a Mac, or one that never turned it on), spawn fails here, not with an uncaught error.
	let unstarted;
	driver.once("error", (error) => {
		unstarted = error;
	});
	// Every call fails past it, so a Safari that stops answering ends the check rather than the job's clock.
	const deadline = AbortSignal.timeout(300_000);
	const call = async (method, path, body) => {
		const response = await fetch(`http://127.0.0.1:${port}${path}`, {
			method,
			signal: deadline,
			headers: { "content-type": "application/json" },
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		const { value } = await response.json();
		if (!response.ok) {
			throw new Error(`${method} ${path}: ${value?.message ?? response.status}`);
		}
		return value;
	};
	let session;
	try {
		for (let tries = 0; ; tries++) {
			try {
				await call("GET", "/status");
				break;
			} catch (error) {
				if (unstarted !== undefined) {
					throw new Error(`safaridriver did not start: ${unstarted.message}`);
				}
				if (tries > 50) {
					throw new Error(`safaridriver did not answer on port ${port}: ${error.message}`);
				}
				await sleep(200);
			}
		}
		({ sessionId: session } = await call("POST", "/session", {
			capabilities: { alwaysMatch: { browserName: "safari" } },
		}));
		const s = (method, path, body) => call(method, `/session/${session}${path}`, body);
		const run = (script, ...args) => s("POST", "/execute/sync", { script, args });
		const find = async (css) => (await s("POST", "/element", { using: "css selector", value: css }))[ELEMENT];
		const click = async (css) => s("POST", `/element/${await find(css)}/click`, {});
		const type = async (css, text) => s("POST", `/element/${await find(css)}/value`, { text });
		/** Whether `script` returns something true within `ms`. */
		const until = async (script, ms) => {
			for (const end = Date.now() + ms; ; await sleep(200)) {
				if (await run(script)) {
					return true;
				}
				if (Date.now() > end) {
					return false;
				}
			}
		};
		await s("POST", "/window/rect", { width: 1280, height: 860 });

		const errors = [];
		/**
		 * Keeps what the page throws from now on, until `leave` reads it: once per page, whether loaded or navigated to.
		 */
		const watch = () =>
			run(`if (window.checkErrors === undefined) {
				window.checkErrors = [];
				addEventListener("error", (event) => checkErrors.push(event.message));
				addEventListener("unhandledrejection", (event) => checkErrors.push(String(event.reason)));
			}`);
		const visit = async (path) => {
			await s("POST", "/url", { url: `${base}${path}` });
			const ran = await s("POST", "/execute/async", {
				script: `const done = arguments[arguments.length - 1];
					const main = document.querySelector('script[type=module][src$="/main.js"]');
					if (main === null) {
						done("no main.js on the page");
					} else {
						import(main.src).then(() => done(""), (error) => done(String(error)));
					}`,
				args: [],
			});
			if (ran !== "") {
				errors.push(`${path}: ${ran}`);
			}
			if (await run(`return document.querySelector("[data-retry]") !== null`)) {
				errors.push(`${path}: the offline page shows in its place`);
			}
			await watch();
		};
		const leave = async (path) => {
			for (const error of await run("return window.checkErrors ?? []")) {
				errors.push(`${path}: ${error}`);
			}
		};

		for (const path of pages) {
			await visit(path);
			await leave(path);
		}
		check(
			`${name}: ${pages.length} pages load and their modules run`,
			errors.length === 0,
			errors.slice(0, 3).join(" || "),
		);
		const loading = errors.length;

		await visit("/");
		const hint = await run(`return document.querySelector("[data-shortcut]")?.textContent ?? null`);
		check(`${name}: the shortcut hint is written at load`, hint === "⌘N" || hint === "Ctrl+N", JSON.stringify(hint));
		await click('[data-dialog-open="settings-dialog"]');
		const opened = await until(`return document.getElementById("settings-dialog")?.open === true`, 3000);
		await s("POST", "/actions", {
			actions: [
				{
					type: "key",
					id: "keyboard",
					actions: [
						{ type: "keyDown", value: "\uE00C" },
						{ type: "keyUp", value: "\uE00C" },
					],
				},
			],
		});
		const closed = await until(`return document.getElementById("settings-dialog")?.open === false`, 3000);
		check(`${name}: the settings dialog opens and closes`, opened && closed, `opened ${opened}, closed ${closed}`);
		const opener = /mac/i.test(await run("return navigator.platform")) ? "" : "";
		await s("POST", "/actions", {
			actions: [
				{
					type: "key",
					id: "keyboard",
					actions: [
						{ type: "keyDown", value: opener },
						{ type: "keyDown", value: "k" },
						{ type: "keyUp", value: "k" },
						{ type: "keyUp", value: opener },
					],
				},
			],
		});
		const searching = await until(
			`return document.getElementById("search-dialog")?.open === true && document.querySelector("#search-results [role=option]") !== null`,
			5000,
		);
		check(`${name}: ⌘K opens the search, on the latest conversations`, searching);
		await type("#search-input", "milk");
		const found = await until(`return /^\\/c\\/\\d+$/.test(location.pathname)`, 10_000);
		check(`${name}: typing in the search and Enter open what it found`, found);
		await watch();
		await leave("/");

		await visit(withFile);
		await click("#entries a[data-view-file]");
		const viewing = await until(
			`return document.getElementById("view").dataset.panel === "viewer" &&
				(document.querySelector(".panel-viewer")?.textContent ?? "").includes("hello")`,
			5000,
		);
		check(`${name}: a file opens in the viewer`, viewing);
		await leave(withFile);

		await visit("/");
		await type("#composer textarea[name=text]", "ask me");
		await click("#composer button[type=submit]");
		// The message opens its conversation's page, which the listener has to be on too.
		const landed = await until(`return /^\\/c\\/\\d+$/.test(location.pathname)`, 20_000);
		await watch();
		const asked = await until(
			`return document.querySelector("#entries form[data-ask] button.ask-option") !== null`,
			20_000,
		);
		if (asked) {
			await click("#entries form[data-ask] button.ask-option");
		}
		const answered = await until(`return document.querySelectorAll("#entries .own-message").length >= 2`, 20_000);
		check(
			`${name}: a question card is answered`,
			landed && asked && answered,
			`landed ${landed}, asked ${asked}, answered ${answered}`,
		);
		await leave(await run("return location.pathname"));
		check(
			`${name}: no error after the interactions`,
			errors.length === loading,
			errors.slice(loading, loading + 3).join(" || "),
		);
	} catch (error) {
		check(`${name}: the checks run`, false, error.message.split("\n")[0]);
	} finally {
		if (session !== undefined) {
			await call("DELETE", `/session/${session}`).catch(() => {});
		}
		driver.kill();
	}
}

/**
 * Fails with `what` once `ms` of its context's own time have gone by, its waits for the app's turn left out, so a step
 * that never settles ends the check instead of the job's clock.
 */
const within = (ms, what, context, promise) => {
	const started = Date.now();
	let timer;
	return Promise.race([
		promise,
		new Promise((_, reject) => {
			const tick = () => {
				const left = ms - (Date.now() - started - waited(context));
				if (left > 0) {
					timer = setTimeout(tick, left).unref();
				} else {
					reject(new Error(`${what} took over ${ms / 1000} s, ${steps.get(context) ?? "before its first page"}`));
				}
			};
			tick();
		}),
	]).finally(() => clearTimeout(timer));
};

const instance = startInstance();
let failed = false;
try {
	const base = await instance.url;
	const seeding = await chromium.launch();
	// What every context reads, and what each changes of its own: the three contexts' in their order below.
	const [seeded, ...owned] = await Promise.all([
		seed(seeding, base),
		...["1280", "390", "phone"].map((slot) => ownFixtures(seeding, base, slot)),
	]);
	await checkCost(seeding, base, owned[2].withLength);
	await seeding.close();
	const pages = await pagesOf(base);
	for (const engine of engines) {
		if (engine === "safari") {
			await safari(base, pages, seeded.withFile);
			continue;
		}
		const browser = await ENGINES[engine].launch();
		const phone = engine === "webkit" ? devices["iPhone 13"] : devices["Pixel 7"];
		const desktop = engine === "webkit" ? { serviceWorkers: "block" } : {};
		await checkAhead(browser, phone, base, engine);
		// The three at once, each in a context of its own of one browser, which is as fast as a browser each. Each
		// writes its results apart, printed in this order.
		const sweeps = [
			// In desktop WebKit contexts with the worker, on Linux as on macOS, the first call into a page loaded under it
			// never returned, with no page error (CI runs 43586553115 and before): those contexts run without one. The
			// emulated iPhone, WebKit too, checks every page with the worker, and that the worker controls them.
			["1280", { viewport: { width: 1280, height: 860 }, ...desktop }],
			["390", { viewport: { width: 390, height: 860 }, ...desktop }],
			[phone === devices["iPhone 13"] ? "iPhone" : "Pixel", phone],
		].map(async ([label, options], index) => {
			const lines = [];
			const check = checking(lines);
			const started = Date.now();
			let context;
			try {
				context = await browser.newContext(options);
				await within(
					SWEEP_MS,
					`${engine} ${label}`,
					context,
					sweep(
						engine,
						label,
						context,
						base,
						pages,
						seeded,
						owned[index],
						options.serviceWorkers !== "block",
						options,
						check,
					),
				);
			} catch (error) {
				check(`${engine} ${label}: the checks run`, false, `${error.message.split("\n")[0]} ${steps.get(context)}`);
			}
			await context
				?.close()
				.catch((error) => check(`${engine} ${label}: its context closes`, false, error.message.split("\n")[0]));
			return { lines, took: `${label} in ${Math.round((Date.now() - started) / 1000)} s` };
		});
		// Each settles with its own results, whatever failed in it.
		try {
			const swept = await Promise.all(sweeps);
			results.push(...swept.flatMap(({ lines }) => lines), `${engine}: ${swept.map(({ took }) => took).join(", ")}`);
		} finally {
			await browser.close();
		}
	}
} catch (error) {
	check("the instance starts and is seeded", false, error.message.split("\n")[0]);
} finally {
	await instance.stop();
	console.log(results.join("\n"));
	failed = results.some((line) => line.startsWith("FAIL"));
}
process.exitCode = failed ? 1 : 0;
