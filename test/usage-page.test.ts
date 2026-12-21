// What people see of the family's usage: the owner's usage page, which nobody else reaches, its figures by person, by
// day and by month, its budget alerts and the forms that set the limits; the owner's way to it in Settings; and the
// line above a costly conversation's composer; and removing a person who left, from the page's end. On the agent at set prices (`costly-model.ts`), through the routes.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { Removal, RemovalRefusal, Removed } from "../src/agent/agent.ts";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-usage-page-"));
delete process.env.MODELS;
process.env.TZ = "Europe/Paris";
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
delete process.env.ACCESS_TEAM;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context, openAgent, RemovalRefused } = await import("../src/agent/agent.ts");
const { costlyModels } = await import("./costly-model.ts");
const { WARN_AT, CEILING } = await import("../src/agent/usage.ts");
const { createApp } = await import("../src/server/app.tsx");
const { moneyOf } = await import("../src/ui/money.ts");

type Agent = Awaited<ReturnType<typeof openAgent>>;

const OWNER = "me@localhost";
const OTHER = "you@localhost";

/** A clock that starts at `start` and moves on with real time, its timers too; `advance` jumps it. */
function fakeClock(start: number) {
	let offset = start - Date.now();
	return {
		now: () => Date.now() + offset,
		setTimer: (callback: () => void, delayMs: number) => {
			const timer = setTimeout(callback, Math.min(Math.max(0, delayMs), 2 ** 31 - 1));
			timer.unref();
			return () => clearTimeout(timer);
		},
		advance: (to: number) => {
			offset = to - Date.now();
		},
	};
}

/** The agent on the priced model, on a clock that starts at `start`, with no limit set. */
async function open(start: string) {
	const clock = fakeClock(Date.parse(start));
	const agent = await openAgent(clock, costlyModels());
	await agent
		.as(OWNER)
		.usage?.setLimits({ warnAt: null, ceiling: null, budget: null, familyCap: null, personCaps: { [OTHER]: null } });
	return { agent, clock };
}

/** Starts a chat of `person`'s that says `text`, and waits until what it cost is recorded. */
async function chat(agent: Agent, text: string, person = OWNER): Promise<ConversationId> {
	const id = await agent.as(person).start({ text, files: [] }, `usage-page-${text}-${Math.random()}`, "en");
	await (await agent.as(person).get(id))?.waitForIdle(context);
	await agent.usageRecorded();
	return id;
}

/** The app as `person` sees it, the agent standing for theirs whoever signs in. */
function appAs(agent: Agent, person: string) {
	return createApp({ ...agent, as: () => agent.as(person) } as Agent);
}

/** GET `path` from `app`, in `language`. */
const get = (app: ReturnType<typeof createApp>, path: string, language = "en") =>
	app.fetch(new Request(`http://localhost${path}`, { headers: { cookie: `lang=${language}` } }));

/** POST `fields` to the limits' form, or to `path`, as htmx does, in `language`. */
const post = (
	app: ReturnType<typeof createApp>,
	fields: Record<string, string>,
	language = "en",
	path = "/usage/limits",
) =>
	app.fetch(
		new Request(`http://localhost${path}`, {
			method: "POST",
			headers: { "hx-request": "true", cookie: `lang=${language}` },
			body: new URLSearchParams(fields),
		}),
	);

/** Text with its markup's entities read, as the page shows it. */
const shown = (html: string) => html.replace(/&#39;|&#x27;/g, "'").replace(/&amp;/g, "&");

/** The page's "By person" section, from its heading to the year's. */
const peopleOf = (page: string) => page.slice(page.indexOf('id="usage-people"'), page.indexOf('id="usage-year"'));

/** The page's limits form, from its section's heading to the page's end. */
const limitsOf = (page: string) => page.slice(page.indexOf('id="usage-limits"'));

test("only the owner reaches the usage page, its months and its changes, and only the owner has its row in Settings", async () => {
	const { agent } = await open("2027-04-07T09:00:00Z");
	try {
		await chat(agent, "hello");
		const other = appAs(agent, OTHER);
		for (const path of ["/usage", "/usage/main", "/usage/2027-04", "/usage/2027-04/main"]) {
			assert.equal((await get(other, path)).status, 404, path);
		}
		assert.equal((await post(other, { budget: "5" })).status, 404, "a change too");
		assert.equal((await agent.as(OWNER).usage?.limits())?.budget, undefined, "and it changed nothing");

		const owner = appAs(agent, OWNER);
		for (const path of ["/usage", "/usage/main"]) {
			assert.equal((await get(owner, path)).status, 200, path);
		}
		assert.equal((await post(owner, { budget: "5" })).status, 200);
		assert.equal((await agent.as(OWNER).usage?.limits())?.budget, 5);

		// Settings' You section: the owner's way to the page, beside their own spend; anyone else has their spend alone.
		const row = /<a class="settings-row settings-row-link" href="\/usage">.*?Family usage and limits/s;
		const ownerPage = await (await get(owner, "/")).text();
		assert.match(ownerPage, row);
		const otherPage = await (await get(other, "/")).text();
		assert.doesNotMatch(otherPage, /href="\/usage"/);
		assert.match(
			otherPage,
			/<span class="settings-row-label">Your usage<\/span><div class="settings-row-hint">Nothing yet/,
		);
		assert.match(
			ownerPage,
			new RegExp(
				`<span class="settings-row-label">Your usage</span><div class="settings-row-hint">About \\${moneyOf(await agent.as(OWNER).spend(), "en")} this month`,
			),
		);
	} finally {
		await agent.close();
	}
});

test("the usage page lists this month by person and by day, its budget alerts, and the earlier months, read-only", async () => {
	const { agent, clock } = await open("2027-05-12T09:00:00Z");
	try {
		const owner = appAs(agent, OWNER);
		const usage = agent.as(OWNER).usage;
		assert.ok(usage);
		const empty = shown(await (await get(owner, "/usage/main")).text());
		assert.match(empty, /No budget or family cap is set\./);
		// Nobody has spent yet: the table says so, and the limits form already has a field for the owner's cap.
		assert.match(peopleOf(empty), /<p class="text-sm text-muted-foreground">Nothing yet this month<\/p>/);
		assert.doesNotMatch(peopleOf(empty), /<table/);
		assert.match(limitsOf(empty), new RegExp(`name="cap:${OWNER}"`));

		await chat(agent, "hello");
		clock.advance(Date.parse("2027-06-03T09:00:00Z"));
		await usage.setLimits({ budget: 0.5, familyCap: 100 });
		await chat(agent, "hello");
		await chat(agent, "hello", OTHER);
		const report = await usage.report();
		assert.equal(report.month, "2027-06");
		assert.deepEqual(
			report.alerts.map((alert) => alert.level),
			[80, 100],
			"the budget is passed",
		);

		const page = shown(await (await get(owner, "/usage/main")).text());
		// This month's own address, which a budget alert opens, is its live page, forms and all.
		assert.equal(shown(await (await get(owner, "/usage/2027-06/main")).text()), page);
		assert.match(await (await get(owner, "/usage/2027-06")).text(), /sse-connect="\/usage\/2027-06\/stream"/);
		assert.match(page, /This month passed 80% of the budget on 3 June\./);
		assert.match(page, /This month passed 100% of the budget on 3 June\./);
		assert.match(page, /<span id="usage-month">June 2027<\/span>/);
		assert.match(page, new RegExp(`<span class="usage-amount">\\${moneyOf(report.total, "en")}</span>`));
		assert.match(page, new RegExp(`Budget: \\$0\\.50, ${Math.floor((report.total / 0.5) * 100)}% used`));
		assert.match(page, /Family cap: \$100\.00/);
		// Each person who spent, with what, in a table that only reads; their caps' fields are in the limits form.
		for (const person of report.people) {
			assert.match(
				peopleOf(page),
				new RegExp(
					`<span class="truncate">${person.name}</span>.*?<td class="text-end align-top tabular-nums"><span class="flex flex-col items-end">\\${moneyOf(person.spent, "en")}</span></td>`,
					"s",
				),
			);
			assert.match(limitsOf(page), new RegExp(`name="cap:${person.email}"`));
		}
		assert.equal(report.people.length, 2);
		assert.doesNotMatch(peopleOf(page), /<form|<input|<th>Monthly cap/, "the table has no field");
		assert.doesNotMatch(peopleOf(page), /<meter|data-level/, "nor any bar or colour");
		assert.equal((page.match(/<form /g) ?? []).length, 1, "one form, the limits'");
		// Always there, it lets the page update live while it is as sent (notes.js), unlike an edit form.
		assert.match(limitsOf(page), /<form class="notes-form" data-live-form="true" hx-post="\/usage\/limits">/);
		assert.doesNotMatch(page, /data-note-form/);
		// The year's grid ends today, the dearest day of it, ringed; May's day is there too, and each month's name links.
		const day = `Thu 3 June 2027, today: \\${moneyOf(report.days[0]?.spent ?? 0, "en")}`;
		assert.match(
			page,
			new RegExp(
				`<span class="usage-day" role="img" aria-label="${day}" data-level="4" data-today=""></span></li></ol></li></ol>`,
			),
			"today is the last cell",
		);
		assert.match(page, /aria-label="Wed 12 May 2027: \$[\d.]+" data-level="[1-4]"/);
		assert.match(page, /<a href="\/usage\/2027-05" aria-label="May 2027">May<\/a>/);
		assert.match(page, /<a href="\/usage" aria-label="June 2027">Jun<\/a>/);
		assert.doesNotMatch(
			page,
			/data-size="icon-sm"/,
			"no arrows beside the month: its menu and the grid link the months",
		);
		assert.match(
			page,
			/<meter class="usage-bar" min="0" max="0.5" value="0.5" data-level="over" aria-label="Monthly budget">/,
		);
		assert.doesNotMatch(page.slice(page.indexOf('id="usage-year"')), /<meter/, "the days have no bars");
		assert.doesNotMatch(page, /Other months/);
		assert.match(page, /estimates: each request at its model’s catalog price/);

		// An earlier month: its figures alone, no form, today's limits left out, and ways back to this month, no arrow.
		const may = await usage.report("2027-05");
		const earlier = shown(await (await get(owner, "/usage/2027-05/main")).text());
		assert.match(earlier, /<span id="usage-month">May 2027<\/span>/);
		assert.match(earlier, new RegExp(`<span class="usage-amount">\\${moneyOf(may.total, "en")}</span>`));
		assert.match(earlier, /Over the month/);
		assert.match(earlier, /aria-label="Thu 3 June 2027, today: /, "an earlier month has the same year, to today");
		assert.match(earlier, /<a href="\/usage\/2027-05" aria-label="May 2027" aria-current="page">May<\/a>/);
		assert.doesNotMatch(earlier, /hx-post|Budget:|budget on/);
		assert.match(earlier, /<a role="menuitem" href="\/usage">June 2027<\/a>/, "the menu's way back to this month");
		assert.match(earlier, /<a href="\/usage" aria-label="June 2027">Jun<\/a>/, "and the grid's");
		assert.doesNotMatch(earlier, /data-size="icon-sm"/);
		assert.match(await (await get(owner, "/usage/2027-05")).text(), /<title>[^<]*Usage/);
		assert.equal((await get(owner, "/usage/2026-01")).status, 404, "a month without records is not found");
		assert.equal((await get(owner, "/usage/2026-01/main")).status, 404);

		// In French, the amounts are written the French way.
		const french = shown(await (await get(owner, "/usage/main", "fr")).text());
		assert.match(french, /Ce mois-ci, les dépenses ont dépassé 80\u00a0% du budget le 3 juin\./);
		assert.ok(french.includes(`<span class="usage-amount">${moneyOf(report.total, "fr")}</span>`), "the French total");
		assert.match(french, /Juin 2027/);
	} finally {
		await agent.close();
	}
});

test("each limit is set from its form in dollars, an empty field clears it, and a bad number changes nothing and says why at its field", async () => {
	const { agent } = await open("2027-07-08T09:00:00Z");
	try {
		const owner = appAs(agent, OWNER);
		/**
		 * The one refused field of `page`'s limits form, field `name`: marked invalid, focused, and what it says right
		 * under it, with no alert at the form's top.
		 */
		const refusedAt = (page: string, name: string) => {
			assert.doesNotMatch(page, /role="alert"|class="alert"/, "no alert");
			assert.equal((page.match(/aria-invalid="true"/g) ?? []).length, 1, "one field refused");
			const field = new RegExp(
				`id="([^"]+)" name="${name}" [^>]*aria-invalid="true" aria-describedby="\\1-error" autofocus=""/>` +
					`<p id="\\1-error" class="text-sm text-destructive">([^<]*)</p>`,
			).exec(limitsOf(page));
			const said = field?.[2];
			assert.ok(said !== undefined, `${name} is refused`);
			return said;
		};
		const usage = agent.as(OWNER).usage;
		assert.ok(usage);
		const limits = () => usage.limits();

		let page = shown(await (await post(owner, { warnAt: "1.5", ceiling: "20", budget: "$ 50", familyCap: "" })).text());
		assert.deepEqual(await limits(), { warnAt: 1.5, ceiling: 20, budget: 50, personCaps: {} });
		assert.match(page, /name="warnAt" type="text" inputmode="decimal" autocomplete="off" value="1.50"/);
		assert.match(page, /name="budget" type="text" inputmode="decimal" autocomplete="off" value="50.00"/);
		assert.match(page, /Budget: \$50\.00/);

		// A French comma, from a French page, whose fields show it back the same way.
		page = shown(await (await post(owner, { familyCap: "80,25" }, "fr")).text());
		assert.equal((await limits()).familyCap, 80.25);
		assert.match(page, /name="familyCap" type="text" inputmode="decimal" autocomplete="off" value="80,25"/);

		// Empty clears: the warning and the ceiling go back to their defaults, the budget to none.
		await post(owner, { warnAt: "", ceiling: "", budget: "" });
		assert.deepEqual(await limits(), { warnAt: WARN_AT, ceiling: CEILING, familyCap: 80.25, personCaps: {} });

		// A bad number refuses the whole form, says why under its field in the page's words, and shows what was
		// typed again.
		const before = await limits();
		for (const [fields, refused, said] of [
			[{ ceiling: "5", budget: "lots" }, "budget", "The budget must be an amount in dollars, zero or more."],
			[{ warnAt: "0" }, "warnAt", "The warning must be an amount in dollars, more than zero."],
			[{ ceiling: "-3" }, "ceiling", "The ceiling must be an amount in dollars, more than zero."],
			[{ familyCap: "1e3" }, "familyCap", "The family cap must be an amount in dollars, zero or more."],
		] as const) {
			const answer = await post(owner, fields);
			assert.equal(answer.status, 200);
			page = shown(await answer.text());
			assert.equal(refusedAt(page, refused), said);
			for (const [name, value] of Object.entries(fields)) {
				assert.match(
					page,
					new RegExp(`name="${name}" type="text" inputmode="decimal" autocomplete="off" value="${value}"`),
				);
			}
			assert.deepEqual(await limits(), before, `${JSON.stringify(fields)} changes nothing`);
		}
		// A comma is the decimal point alone before one or two digits; thousands are read when well grouped, and an
		// amount that is a thousand in one language and one in the other is refused, never guessed.
		for (const [typed, amount] of [
			["4.20", 4.2],
			["4,20", 4.2],
			["0,5", 0.5],
			["$4", 4],
			["0,125", 0.125],
			["1,000.50", 1000.5],
			["1.000,50", 1000.5],
			["1,000,000", 1_000_000],
			["1.000.000", 1_000_000],
			["$ 1,000.00", 1000],
		] as const) {
			await post(owner, { familyCap: typed });
			assert.equal((await limits()).familyCap, amount, `${typed} is ${amount}`);
		}
		const kept = await limits();
		for (const typed of ["1,000", "1.000", "12,345", "1,000,50", "1.000.50", "1,00.000", "12,34.5", ",", "1,0,0"]) {
			page = shown(await (await post(owner, { familyCap: typed })).text());
			assert.equal(
				refusedAt(page, "familyCap"),
				"The family cap must be an amount in dollars, zero or more.",
				`${typed} is refused`,
			);
			assert.deepEqual(await limits(), kept, `${typed} changes nothing`);
		}
		page = shown(await (await post(owner, { [`cap:${OWNER}`]: "1,000" }, "fr")).text());
		assert.match(
			refusedAt(page, `cap:${OWNER}`),
			/^Le plafond de .* doit être un montant en dollars/,
			"a cap too, in French",
		);
		// A cap no field on the page claims, someone no longer listed, is ignored, whatever it says.
		page = shown(await (await post(owner, { [`cap:${OTHER}`]: "lots" })).text());
		assert.doesNotMatch(limitsOf(page), new RegExp(`name="cap:${OTHER}"`), "not listed");
		assert.doesNotMatch(page, /aria-invalid|role="alert"/);
		await post(owner, { familyCap: "80,25" });

		page = shown(await (await post(owner, { warnAt: "abc" }, "fr")).text());
		assert.match(page, /L’avertissement doit être un montant en dollars, supérieur à zéro\./);

		// Each person's cap, from the limits form, which lists who gave a name: set, refused with their name, then cleared.
		await agent.as(OTHER).setName("You");
		await post(owner, { [`cap:${OTHER}`]: "3", [`cap:${OWNER}`]: "" });
		assert.deepEqual((await limits()).personCaps, { [OTHER]: 3 });
		page = shown(await (await get(owner, "/usage/main")).text());
		const name = (await usage.people()).find((person) => person.email === OTHER)?.name ?? OTHER;
		assert.match(
			limitsOf(page),
			new RegExp(`name="cap:${OTHER}" type="text"[^>]*value="3.00" aria-label="${name}’s monthly cap"`),
		);
		assert.doesNotMatch(peopleOf(page), new RegExp(name), "a cap alone does not list who never spent");
		// A refused cap, sent with the family's limits by the one Save: that person's field says why, with their name,
		// and every field shows what was typed.
		const typed = { warnAt: "1,5", budget: "12", familyCap: "", [`cap:${OWNER}`]: "2", [`cap:${OTHER}`]: "-1" };
		const held = await limits();
		page = shown(await (await post(owner, typed)).text());
		assert.equal(refusedAt(page, `cap:${OTHER}`), `${name}’s cap must be an amount in dollars, zero or more.`);
		for (const [field, value] of Object.entries(typed)) {
			assert.match(limitsOf(page), new RegExp(`name="${field}" type="text"[^>]*value="${value}"`), field);
		}
		assert.deepEqual(await limits(), held, "a refused cap changes nothing");
		await post(owner, { [`cap:${OTHER}`]: " " });
		assert.deepEqual((await limits()).personCaps, {});
	} finally {
		await agent.close();
	}
});

test("a person's cap field is named by their address, so its id stays theirs when someone is listed ahead of them", async () => {
	const { agent } = await open("2027-07-08T09:00:00Z");
	try {
		const owner = appAs(agent, OWNER);
		/** The ids of the cap fields on the limits form, by the address each is for, in the form's order. */
		const capIds = async () =>
			[
				...limitsOf(shown(await (await get(owner, "/usage/main")).text())).matchAll(/id="([^"]+)" name="cap:([^"]+)"/g),
			].map(([, id, email]) => [email, id]);
		const before = await capIds();
		assert.deepEqual(
			before.find(([email]) => email === OWNER),
			[OWNER, `usage-cap-${Buffer.from(OWNER).toString("hex")}`],
		);
		// Someone sorted ahead is listed first, with a cap of theirs: the owner's field keeps its id, and theirs has its own.
		const ahead = "aaron@example.org";
		await agent.as(ahead).setName("Aaron");
		await post(owner, { [`cap:${ahead}`]: "1" });
		const after = await capIds();
		assert.deepEqual(after, [[ahead, `usage-cap-${Buffer.from(ahead).toString("hex")}`], ...before]);
	} finally {
		await agent.close();
	}
});

test("a conversation that has cost its warning's amount says so above its composer, to everyone who reads it, and not below", async () => {
	const { agent } = await open("2027-08-10T09:00:00Z");
	try {
		const me = agent.as(OWNER);
		const usage = me.usage;
		assert.ok(usage);
		const id = await chat(agent, "hello");
		await me.share(id, true);
		const { spent } = await me.conversationSpend(id);
		assert.ok(spent > 0);
		const warning = (html: string) => /<div id="spend-warning" sse-swap="spend">(.*?)<\/div>/s.exec(html)?.[1];

		await usage.setLimits({ warnAt: spent });
		for (const person of [OWNER, OTHER]) {
			const page = shown(await (await get(appAs(agent, person), `/c/${id}`)).text());
			assert.match(
				warning(page) ?? "",
				new RegExp(
					`<p class="spend-warning"><svg.*?</svg><span>This conversation has become expensive: about \\${moneyOf(spent, "en")} so far\\. A new conversation costs less\\.</span></p>`,
				),
				`${person} is warned at the amount itself`,
			);
		}
		const french = shown(await (await get(appAs(agent, OTHER), `/c/${id}`, "fr")).text());
		assert.ok(
			warning(french)?.includes(`Cette conversation coûte cher : environ ${moneyOf(spent, "fr")} jusqu’ici.`),
			"in French too",
		);

		await usage.setLimits({ warnAt: spent + 0.01 });
		assert.equal(warning(await (await get(appAs(agent, OWNER), `/c/${id}`)).text()), "", "below it, nothing");
	} finally {
		await agent.close();
	}
});

test("the budget's bar turns amber from 80% of it and red from 100%, and the table has no bar or colour, a cap its share in words", async () => {
	const { spendLevel, UsageView } = await import("../src/ui/usage.tsx");
	// Against the budget: amber from its 80%, as its alert, red from its 100%.
	assert.deepEqual(
		[7.99, 8, 9.99, 10, 12].map((spent) => spendLevel(spent, 10)),
		["ok", "near", "near", "over", "over"],
	);
	assert.equal(spendLevel(0, 0), "over", "a budget of nothing is reached already");

	const limits = { warnAt: 2, ceiling: 10, budget: 50, familyCap: 40, personCaps: { "ann@family": 10 } };
	const people = [
		{ email: "ann@family", name: "Ann", spent: 9, cap: 10 },
		{ email: "bob@family", name: "Bob", spent: 25 },
		{ email: "cy@family", name: "Cy", spent: 3 },
	];
	const report = { month: "2027-09", today: "2027-09-30", total: 39, family: 2, people, days: [], alerts: [], limits };
	const render = async (props: { people?: typeof people; familyCap?: number }) =>
		String(
			await UsageView({
				report: { ...report, limits: { ...limits, familyCap: props.familyCap } },
				people: props.people,
				current: props.people === undefined ? "2027-10" : "2027-09",
				months: ["2027-09"],
				year: [],
				defaults: { warnAt: 2, ceiling: 10 },
				language: "en",
				timeZone: "Europe/Paris",
			})?.toString(),
		);
	const page = await render({ people, familyCap: 2.5 });
	assert.match(
		page,
		/<meter class="usage-bar" min="0" max="50" value="39" data-level="ok" aria-label="Monthly budget">/,
		"78% of the budget: green",
	);
	const table = peopleOf(page);
	for (const name of ["Ann", "Bob", "Cy", "The family’s own"]) {
		assert.match(table, new RegExp(`<span class="truncate">${name}</span>`), `${name}'s row`);
	}
	assert.doesNotMatch(table, /<meter|data-level|success|attention|destructive/, "no bar, no colour");
	// A capped row says its share in words under the amount, muted; a row without a cap says nothing more.
	assert.match(
		table,
		/\$9\.00<span class="text-xs whitespace-normal text-muted-foreground sm:whitespace-nowrap">90% of their cap<\/span>/,
	);
	assert.match(
		table,
		/\$2\.00<span class="text-xs whitespace-normal text-muted-foreground sm:whitespace-nowrap">80% of the family cap<\/span>/,
	);
	assert.doesNotMatch(table, /\$25\.00<span/, "nor a share without a cap");
	assert.doesNotMatch(peopleOf(await render({ people })), /of the family cap/, "nor without the family cap");
	// An earlier month's rows say no share, since the caps are today's.
	assert.doesNotMatch(await render({ familyCap: 2.5 }), /of their cap|of the family cap/);
});

test("what the people who left spent is one line after the people, this month and an earlier one, with no cap, and none at zero", async () => {
	const { UsageView } = await import("../src/ui/usage.tsx");
	const limits = { warnAt: 2, ceiling: 10, familyCap: 40, personCaps: { "ann@family": 10 } };
	const people = [{ email: "ann@family", name: "Ann", spent: 5, cap: 10 }];
	const report = { month: "2027-09", today: "2027-09-30", total: 11, family: 2, people, days: [], alerts: [], limits };
	const table = async (left: number | undefined, current = "2027-09", language: "en" | "fr" = "en") =>
		peopleOf(
			String(
				await UsageView({
					report: { ...report, left },
					people: current === "2027-09" ? people : undefined,
					current,
					months: ["2027-09"],
					year: [],
					defaults: { warnAt: 2, ceiling: 10 },
					language,
					timeZone: "Europe/Paris",
				})?.toString(),
			),
		);
	const names = (html: string) =>
		[...html.matchAll(/<span class="truncate">([^<]*)<\/span>/g)].map((match) => match[1]);
	const row = /<span class="truncate">People who left<\/span><\/span><\/td><td[^>]*><span[^>]*>\$4\.00<\/span><\/td>/;
	for (const current of ["2027-09", "2027-10"]) {
		const shownIn = await table(4, current);
		assert.deepEqual(names(shownIn), ["Ann", "People who left", "The family’s own"], `seen in ${current}`);
		assert.match(shownIn, row, "its amount alone, with no share of a cap");
	}
	assert.deepEqual(names(await table(4, "2027-09", "fr")), ["Ann", "Personnes parties", "La famille elle-même"]);
	for (const none of [undefined, 0]) {
		assert.deepEqual(names(await table(none)), ["Ann", "The family’s own"], `${none} left`);
	}
});

test("the year's days are a grid from Monday to today, shaded in quarters of its dearest day, its months linked", async () => {
	const { activityLevel, UsageView, yearOf } = await import("../src/ui/usage.tsx");
	// Nothing spent is level 0; then each quarter of the dearest day a level, the dearest itself 4.
	assert.deepEqual(
		[0, 0.001, 1, 1.01, 2, 2.01, 3, 3.01, 4].map((spent) => activityLevel(spent, 4)),
		[0, 1, 1, 2, 2, 3, 3, 4, 4],
	);
	assert.equal(activityLevel(0, 0), 0, "a year with nothing spent is all level 0");
	// 365 days to today, over 13 months.
	const span = yearOf("2027-09-14");
	assert.equal(span.start, "2026-09-15");
	assert.deepEqual([span.months[0], span.months.at(-1), span.months.length], ["2026-09", "2027-09", 13]);
	assert.equal(yearOf("2028-02-29").start, "2027-03-02", "a leap year's 365 days");

	const limits = { warnAt: 2, ceiling: 10, personCaps: {} };
	const year = [
		{ day: "2026-10-05", spent: 4 },
		{ day: "2027-03-10", spent: 1 },
		{ day: "2027-09-01", spent: 2.5 },
	];
	const months = ["2027-09", "2027-03", "2026-10", "2025-01"];
	const render = async (month: string, language: "en" | "fr" = "en") =>
		String(
			await UsageView({
				report: { month, today: "2027-09-14", total: 0, family: 0, people: [], days: [], alerts: [], limits },
				people: month === "2027-09" ? [] : undefined,
				current: "2027-09",
				months,
				year,
				defaults: { warnAt: 2, ceiling: 10 },
				language,
				timeZone: "Europe/Paris",
			})?.toString(),
		);
	const cell = (html: string, label: string) =>
		new RegExp(`<li(?: class="([\\w-]+)")?><span class="usage-day" role="img" aria-label="${label}"([^>]*)>`)
			.exec(html)
			?.slice(1);

	const page = await render("2027-09");
	// The first day, a Tuesday, takes the second row of its week; then a cell a day, today the last, ringed.
	assert.deepEqual(cell(page, "Tue 15 September 2026: \\$0\\.00"), ["row-start-2", ' data-level="0"']);
	assert.equal((page.match(/<span class="usage-day" role="img"/g) ?? []).length, 365, "a cell a day, none after today");
	// A day's words are its label alone: no title, whose tooltip the grid's own would double, and no focus stop.
	assert.doesNotMatch(page, /<span class="usage-day"[^>]* (title|tabindex)=/);
	assert.deepEqual(cell(page, "Tue 14 September 2027, today: \\$0\\.00"), [undefined, ' data-level="0" data-today=""']);
	assert.doesNotMatch(page, /15 September 2027/);
	assert.equal((page.match(/<li class="usage-week">/g) ?? []).length, 53, "a column per week from Monday");
	assert.match(
		page,
		/<ul class="usage-weekdays" aria-hidden="true"><li>Mon<\/li><li><\/li><li>Wed<\/li><li><\/li><li>Fri<\/li>/,
	);
	// Levels against the year's dearest day, in October 2026.
	assert.deepEqual(cell(page, "Mon 5 October 2026: \\$4\\.00"), ["row-start-1", ' data-level="4"']);
	assert.deepEqual(cell(page, "Wed 10 March 2027: \\$1\\.00"), [undefined, ' data-level="1"']);
	assert.deepEqual(cell(page, "Wed 1 September 2027: \\$2\\.50"), [undefined, ' data-level="3"']);
	// A month's name tops the week of its first day, linked when it has records.
	assert.match(page, /<span class="usage-month"><a href="\/usage\/2026-10" aria-label="October 2026">Oct<\/a><\/span>/);
	assert.match(page, /<span class="usage-month">Nov<\/span>/, "a month without records is not linked");
	assert.match(page, /<span class="usage-month"><a href="\/usage" aria-label="September 2027">Sept<\/a><\/span>/);
	assert.doesNotMatch(page, /aria-current="page">Sept</, "this month is not marked in its own grid");
	assert.match(
		page,
		/<p class="usage-key" aria-hidden="true">Less(<span class="usage-day" data-level="\d"><\/span>){5}More<\/p>/,
	);
	// The menu has every month, newest first, this one marked; no arrow goes to the one before or after.
	assert.doesNotMatch(page, /data-size="icon-sm"|Previous month|Next month/);
	const menu = /<span role="menu"[^>]*>(.*?)<\/span>/s.exec(page)?.[1] ?? "";
	assert.deepEqual(
		[...menu.matchAll(/href="([^"]*)"( aria-current="page")?>([^<]*)/g)].map(
			(item) => `${item[1]}${item[2] ?? ""} ${item[3]}`,
		),
		[
			'/usage aria-current="page" September 2027',
			"/usage/2027-03 March 2027",
			"/usage/2026-10 October 2026",
			"/usage/2025-01 January 2025",
		],
	);

	// An earlier month: the same year to today, its own name marked above the grid and in the menu.
	const march = await render("2027-03");
	assert.ok(cell(march, "Tue 14 September 2027, today: \\$0\\.00"), "the same year");
	assert.match(march, /<a href="\/usage\/2027-03" aria-label="March 2027" aria-current="page">Mar<\/a>/);
	assert.match(march, /href="\/usage\/2027-03" aria-current="page">March 2027/, "marked in the menu");
	assert.doesNotMatch(march, /data-size="icon-sm"|Previous month|Next month/);

	// In French: the weekdays, the months, the days and the amounts the French way.
	const french = await render("2027-03", "fr");
	assert.match(french, /<li>lun\.<\/li><li><\/li><li>mer\.<\/li><li><\/li><li>ven\.<\/li>/);
	assert.match(french, /aria-label="Mars 2027" aria-current="page">mars<\/a>/);
	assert.match(french, /aria-label="Octobre 2026">oct\.<\/a>/);
	assert.ok(cell(french, "mer\\. 1 septembre 2027 : 2,50 \\$"), "a French day and amount");
	assert.ok(cell(french, "mar\\. 14 septembre 2027, aujourd’hui : 0,00 \\$"), "today in French");
	assert.match(french, />Moins<span.*Plus<\/p>/);
	assert.match(french, /Les 12 derniers mois/);
});

const LEA = "lea@example.org";

/** What removing Léa would do, in the tests that stand for the agent's own removal. */
const REMOVAL: Removal = {
	name: "Léa",
	conversations: { private: 12, shared: 1 },
	notes: 1,
	projects: 0,
	schedules: { own: 2, family: 3 },
	apps: { own: 2, shared: ["lea/shopping-list"] },
};

/**
 * The app as the owner sees it, `agent`'s removals replaced: Léa is listed until removed, `removal` is what removing
 * her would do, and `removed` answers it or refuses. `asked` is who was removed.
 */
function removing(agent: Agent, { removal = REMOVAL, removed }: { removal?: Removal; removed?: () => Removed } = {}) {
	const asked: string[] = [];
	const owner = {
		...agent.as(OWNER),
		removal: {
			people: async () => (asked.length > 0 ? [] : [{ email: LEA, name: "Léa" }]),
			of: async () => removal,
			remove: async (email: string) => {
				const done = removed?.() ?? { stopping: false, appsPending: false };
				asked.push(email);
				return done;
			},
		},
	};
	return { app: createApp({ ...agent, as: () => owner } as Agent), asked };
}

/** POST a removal of Léa confirmed with `confirm`. */
const remove = (app: ReturnType<typeof createApp>, confirm: string, language = "en") =>
	post(app, { email: LEA, confirm }, language, "/usage/removal");

/** Each line of a list in `html`. */
const linesOf = (html: string) => [...html.matchAll(/<li class="break-words">([^<]*)<\/li>/g)].map((match) => match[1]);

test("the usage page ends with who can be removed, this month only, and only the owner reaches a removal", async () => {
	const { agent, clock } = await open("2027-10-05T09:00:00Z");
	try {
		const owner = appAs(agent, OWNER);
		await chat(agent, "hello", OTHER);
		clock.advance(Date.parse("2027-11-05T09:00:00Z"));
		const page = shown(await (await get(owner, "/usage/main")).text());
		const section = page.slice(page.indexOf('id="usage-remove"'));
		assert.ok(page.indexOf("</form>") < page.indexOf('id="usage-remove"'), "after the limits, outside their form");
		assert.match(section, new RegExp(`<span class="truncate text-xs text-muted-foreground">${OTHER}</span>`));
		assert.match(section, /hx-get="\/usage\/removal\?email=you%40localhost" hx-target="#usage-removal"[^>]*>Remove…</);
		assert.doesNotMatch(section, /destructive|hx-post/, "a button that only opens the dialog");
		assert.doesNotMatch(section, new RegExp(`>${OWNER}<`), "never the owner");
		assert.match(
			await (await get(owner, "/usage")).text(),
			/<dialog id="usage-removal" class="dialog" role="alertdialog"/,
		);
		const earlier = await (await get(owner, "/usage/2027-10/main")).text();
		assert.doesNotMatch(earlier, /usage-remove/, "not on an earlier month's page");

		const other = appAs(agent, OTHER);
		assert.equal((await get(other, `/usage/removal?email=${OTHER}`)).status, 404);
		const fields = { email: OTHER, confirm: OTHER };
		assert.equal((await post(other, fields, "en", "/usage/removal")).status, 404);
		assert.ok(
			(await agent.as(OWNER).removal?.people())?.some(({ email }) => email === OTHER),
			"and it removed nobody",
		);
	} finally {
		await agent.close();
	}
});

test("the dialog says what removing a person does with that person's figures, without a line for none, in both languages", async () => {
	const { agent } = await open("2027-10-05T09:00:00Z");
	try {
		const { app, asked } = removing(agent);
		const dialog = shown(await (await get(app, `/usage/removal?email=${LEA}`)).text());
		assert.match(dialog, /<h2 id="usage-removal-title"[^>]*>Remove Léa\?<\/h2>/);
		assert.match(dialog, /What belongs to lea@example\.org alone goes for good\. This can’t be undone\./);
		assert.deepEqual(linesOf(dialog), [
			"12 private conversations",
			"1 private note",
			"2 scheduled tasks of their own",
			"2 apps of their own, with their data",
			"Their sign-ins to connectors, their devices for notifications, their picture and their monthly cap",
			"Shopping list",
			"1 conversation they shared with the family",
			"3 family tasks, which run as you from now on",
			"Their name on what they shared with the family",
			"What they spent, in the family’s totals",
		]);
		assert.match(dialog, /This doesn’t stop Léa from signing in/);
		assert.match(dialog, /<label [^>]*for="usage-removal-typed">Type lea@example\.org to confirm<\/label>/);
		assert.match(dialog, /<input [^>]*id="usage-removal-typed"[^>]*required=""[^>]*autofocus=""/);

		const french = shown(await (await get(app, `/usage/removal?email=${LEA}`, "fr")).text());
		assert.match(french, /Retirer Léa\u00a0\?/);
		assert.equal(linesOf(french)[0], "12 conversations privées");
		assert.ok(linesOf(french).includes("3 tâches de la famille, qui s’exécutent désormais en ton nom"));

		// Someone with nothing but their name: only what goes whatever they had, and what stays.
		const nothing = {
			...REMOVAL,
			conversations: { private: 0, shared: 0 },
			notes: 0,
			schedules: { own: 0, family: 0 },
			apps: { own: 0, shared: [] },
		};
		const bare = await (await get(removing(agent, { removal: nothing }).app, `/usage/removal?email=${LEA}`)).text();
		assert.equal(linesOf(bare).length, 3);
		assert.doesNotMatch(bare, /Apps the family loses|Becomes yours/);
		assert.deepEqual(asked, [], "opening it removes nobody");
	} finally {
		await agent.close();
	}
});

test("a removal takes the person's address typed again, in any case, and another one changes nothing and says so in the dialog", async () => {
	const { agent } = await open("2027-10-05T09:00:00Z");
	try {
		const { app, asked } = removing(agent);
		for (const wrong of ["", "lea", "leo@example.org", "Léa"]) {
			const answer = await remove(app, wrong);
			assert.equal(answer.headers.get("hx-retarget"), null, "it stays in the dialog");
			const dialog = shown(await answer.text());
			assert.match(dialog, /<p id="usage-removal-error"[^>]*>That isn’t lea@example\.org: nothing was changed\.<\/p>/);
			assert.match(dialog, new RegExp(`id="usage-removal-typed"[^>]*value="${wrong}" aria-invalid="true"`));
		}
		assert.deepEqual(asked, []);

		const answer = await remove(app, " Lea@Example.org ");
		assert.deepEqual(asked, [LEA]);
		assert.deepEqual(
			["hx-retarget", "hx-reswap", "hx-trigger"].map((name) => answer.headers.get(name)),
			["#notes-main", "morph:innerHTML", "usage-removed"],
			"the page's content, on which the dialog closes",
		);
		const page = shown(await answer.text());
		assert.match(page, /id="usage-limits"/);
		assert.doesNotMatch(page, /id="usage-remove"|lea@example\.org/, "without the person");
		assert.match(
			page,
			/<div hx-swap-oob="beforeend:#toaster">.*<h2>Léa was removed<\/h2><p>What was theirs alone is deleted\.<\/p>/s,
		);
	} finally {
		await agent.close();
	}
});

test("a removal says what still stops by itself, and that the apps have not deleted the person's account yet", async () => {
	const { agent } = await open("2027-10-05T09:00:00Z");
	try {
		const pending = removing(agent, { removed: () => ({ stopping: true, appsPending: true }) });
		assert.match(
			shown(await (await remove(pending.app, LEA)).text()),
			/<p>What was theirs alone is deleted\. Something still running for them stops by itself\. Their account for the apps will be deleted as soon as the apps answer\.<\/p>/,
		);
	} finally {
		await agent.close();
	}
});

test("a person who cannot be removed: the dialog says why, in the owner's terms, with nothing to confirm", async () => {
	const { agent } = await open("2027-10-05T09:00:00Z");
	try {
		const reasons: Record<RemovalRefusal, RegExp> = {
			owner: /This is your own address\. .*OWNER_EMAIL/,
			appsAccount: /the family’s own account for the apps/,
			family: /Take their address out of FAMILY and restart the app, then remove them here\./,
			unknown: /The app keeps nothing at this address/,
		};
		for (const [refused, said] of Object.entries(reasons) as [RemovalRefusal, RegExp][]) {
			const known = removing(agent, { removal: { refused } });
			// Refused between the dialog and its answer: `of` still said yes.
			const late = removing(agent, {
				removed: () => {
					throw new RemovalRefused(refused);
				},
			});
			for (const answer of [
				await get(known.app, `/usage/removal?email=${LEA}`),
				await remove(known.app, LEA),
				await remove(late.app, LEA),
			]) {
				assert.equal(answer.status, 200);
				assert.equal(answer.headers.get("hx-retarget"), null);
				const dialog = shown(await answer.text());
				assert.match(dialog, /<h2 [^>]*>lea@example\.org can’t be removed<\/h2>/, refused);
				assert.match(dialog, said);
				assert.doesNotMatch(dialog, /<form|<input|destructive|Cliquet/, "nothing to confirm");
			}
			assert.deepEqual([...known.asked, ...late.asked], []);
		}
	} finally {
		await agent.close();
	}
});

test("once removed from the page, a person leaves it for the line of the people who left, and a second removal finds nobody", async () => {
	const ZOE = "zoe@localhost";
	const { agent } = await open("2027-12-05T09:00:00Z");
	try {
		await chat(agent, "hello");
		await chat(agent, "hello", ZOE);
		const owner = appAs(agent, OWNER);
		const spent = (await agent.as(OWNER).usage?.report())?.people.find(({ email }) => email === ZOE)?.spent ?? 0;
		assert.ok(spent > 0);
		const dialog = await (await get(owner, `/usage/removal?email=${ZOE}`)).text();
		assert.equal(linesOf(dialog)[0], "1 private conversation");
		const fields = { email: ZOE, confirm: ZOE };
		const page = shown(await (await post(owner, fields, "en", "/usage/removal")).text());
		assert.doesNotMatch(page, new RegExp(ZOE));
		assert.match(
			peopleOf(page),
			new RegExp(`<span class="truncate">People who left</span>.*?\\${moneyOf(spent, "en")}</span>`, "s"),
		);
		assert.match(
			shown(await (await post(owner, fields, "en", "/usage/removal")).text()),
			/zoe@localhost can’t be removed/,
		);
	} finally {
		await agent.close();
	}
});
