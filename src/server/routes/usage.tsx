import type { Hono } from "hono";
import { raw } from "hono/html";
import { type Agent, type Removal, RemovalRefused } from "../../agent/agent.ts";
import { CEILING, type LimitName, type LimitsChange, LimitsError, WARN_AT } from "../../agent/usage.ts";
import { config } from "../../config.ts";
import { t } from "../../i18n.ts";
import { UsagePage } from "../../ui/page.tsx";
import {
	BUILD_FIELD,
	CAP_FIELD,
	LIMIT_FIELDS,
	RemovalView,
	RemovedNotice,
	UsageView,
	yearOf,
} from "../../ui/usage.tsx";
import { type Context, type Env, field, languageOf, type Me, pageResponse } from "../http.ts";
import { streamSnapshots } from "../stream.ts";
import type { Views } from "../views.tsx";

/** The owner's usage: every route here reaches it only through the gate, which answers anyone else as not found. */
type Owned = NonNullable<Me["usage"]>;

/** An earlier month's page, `/usage/YYYY-MM`. */
const MONTH = ":month{[0-9]{4}-[0-9]{2}}";

/**
 * `body`, digits grouped by thousands, as a plain decimal number: English's "1,000.50" and "1,000,000", French's
 * "1.000,50" and "1.000.000". Undefined unless the groups are well formed and the decimal separator is told apart, by
 * the other one or by several groups: one group alone, "1,000", could be either.
 */
function ungrouped(body: string): string | undefined {
	for (const [group, decimal] of [
		[",", "."],
		[".", ","],
	] as const) {
		const parts = body.split(decimal);
		const groups = parts[0]?.split(group) ?? [];
		const formed =
			parts.length <= 2 &&
			groups.length > 1 &&
			/^\d{1,3}$/.test(groups[0] ?? "") &&
			groups.slice(1).every((each) => /^\d{3}$/.test(each)) &&
			/^\d*$/.test(parts[1] ?? "");
		if (formed && (parts.length === 2 || groups.length > 2)) {
			return `${groups.join("")}.${parts[1] || "0"}`;
		}
	}
	return undefined;
}

/**
 * An amount as the page's fields take it, in dollars, with spaces anywhere: "4.20", "4,20", "$4", ".5", and thousands
 * grouped the English or the French way when both separators, or several groups, say which is which: "1,000.50",
 * "1.000,50", "1,000,000". Empty is `null`, which clears the limit. Anything else is NaN, which `setLimits` refuses
 * with the page's error; so is one separator alone before exactly three digits, "1,000" or "1.000", a thousand in one
 * language and one in the other: the page never guesses.
 */
function amountIn(text: string): number | null {
	const plain = text.replace(/[\s$]/g, "");
	if (plain === "") {
		return null;
	}
	const sign = plain.startsWith("-") ? "-" : "";
	const body = plain.slice(sign.length);
	const grouped = ungrouped(body);
	if (grouped !== undefined) {
		return Number(sign + grouped);
	}
	const single = /^(\d*)[.,](\d*)$/.exec(body);
	if (single !== null) {
		const [, whole = "", part = ""] = single;
		const ambiguous = part.length === 3 && /[1-9]/.test(whole);
		return whole + part === "" || ambiguous ? Number.NaN : Number(`${sign}${whole || "0"}.${part || "0"}`);
	}
	return /^\d+$/.test(body) ? Number(sign + body) : Number.NaN;
}

/**
 * What a change of the limits form says on the content it answers with: the limit refused, whose cap for a person's, and
 * what was typed; or that Cliquet was not told.
 */
type Said = {
	refused?: { limit: LimitName; person?: string; typed: Record<string, string> };
	/** A change of who may make apps was kept, but Cliquet could not be told. */
	untold?: boolean;
};

/**
 * The owner's usage page (`ui/usage.tsx`): this month's at `/usage`, with the form that sets the limits, and each earlier
 * month's at `/usage/YYYY-MM`. Only the owner reaches them: for anyone else they are not found. A change answers with
 * the page's content, which htmx morphs into `#notes-main`; a refusal answers with the content, what was typed and why.
 * The stream sends the content again as conversations run, once their requests are recorded. With the deployment's own
 * Cliquet, the form also says who may have the assistant make apps. This month's page also removes a person from the
 * family: a dialog says what that would do, and asks for their address again.
 */
export function usageRoutes(app: Hono<Env>, views: Views, agent: Agent): void {
	const { frameOf, me, renderThreads } = views;

	// The gate: the family's usage is the owner's alone.
	for (const path of ["/usage", "/usage/*"]) {
		app.use(path, async (c, next) => {
			if (me(c).usage === undefined) {
				return c.notFound();
			}
			await next();
		});
	}

	/** The owner's usage, past the gate. */
	function owned(c: Context): Owned {
		const usage = me(c).usage;
		if (usage === undefined) {
			throw new Error("the usage page's gate let someone other than the owner in");
		}
		return usage;
	}

	/** What removes a person from the family, past the gate: the owner's, as the usage is. */
	function removalOf(c: Context): NonNullable<Me["removal"]> {
		const { removal } = me(c);
		if (removal === undefined) {
			throw new Error("the usage page's gate let someone other than the owner in");
		}
		return removal;
	}

	/**
	 * Whether each of `people` may have the assistant make apps, by address, with the deployment's own Cliquet alone:
	 * kept by Mamilou, so read without asking Cliquet.
	 */
	async function buildsOf(usage: Owned, people: readonly { email: string }[]) {
		if (!agent.appsOn()) {
			return undefined;
		}
		const each = await Promise.all(people.map(async ({ email }) => [email, await usage.mayBuild(email)] as const));
		return Object.fromEntries(each);
	}

	/**
	 * Who may have the assistant make apps, as the form's switches say: changed only for a person the page lists whose
	 * switch changed, so a Save that changes none asks nothing of Cliquet. True when a change was kept but Cliquet could
	 * not be told; anything else that fails is thrown.
	 */
	async function setBuilds(usage: Owned, builds: Record<string, boolean>): Promise<boolean> {
		const listed = new Set((await usage.people()).map((person) => person.email));
		let untold = false;
		for (const [email, allowed] of Object.entries(builds)) {
			if (!listed.has(email) || (await usage.mayBuild(email)) === allowed) {
				continue;
			}
			try {
				await usage.setMayBuild(email, allowed);
			} catch (error) {
				// Kept, the assistant follows it already: only Cliquet's own account is behind, which the page says.
				if ((await usage.mayBuild(email)) !== allowed) {
					throw error;
				}
				console.error("Cliquet could not be told who may build apps; the choice is kept", error);
				untold = true;
			}
		}
		return untold;
	}

	/**
	 * Month `month`'s content, this month's without one, or `undefined` for a month without records; with what a change
	 * says (`Said`): a refusal's limit, whose cap for a person's, and what was typed, or that Cliquet was not told.
	 */
	async function usageMain(c: Context, month?: string, said: Said = {}): Promise<string | undefined> {
		const { refused } = said;
		const usage = owned(c);
		const [current, months] = await Promise.all([usage.report(), usage.months()]);
		if (month !== undefined && month !== current.month && !months.includes(month)) {
			return undefined;
		}
		const now = month === undefined || month === current.month;
		// The year of days the grid shows: each month of it that has records, this one already read.
		const span = yearOf(current.today);
		const reports = await Promise.all(
			span.months.map((each) => (each === current.month || !months.includes(each) ? undefined : usage.report(each))),
		);
		const year = [current, ...reports].flatMap((each) => each?.days ?? []).filter((day) => day.day >= span.start);
		const [people, removable] = now ? await Promise.all([usage.people(), removalOf(c).people()]) : [];
		const html = await (
			<UsageView
				report={now ? current : await usage.report(month)}
				people={people}
				builds={people === undefined ? undefined : await buildsOf(usage, people)}
				buildsUntold={said.untold}
				removable={removable}
				current={current.month}
				months={months}
				defaults={{ warnAt: WARN_AT, ceiling: CEILING }}
				language={languageOf(c)}
				timeZone={config.timeZone}
				year={year}
				refused={refused && { limit: refused.limit, person: refused.person }}
				typed={refused?.typed}
			/>
		).toString();
		return html ?? "";
	}

	/** The page at `path`, with `main` as its content. */
	async function page(c: Context, path: string, main: string) {
		const my = me(c);
		const [frame, notes] = await Promise.all([frameOf(c, my), my.notes.read()]);
		const html = await (
			<UsagePage {...frame} path={path} notes={notes} title={t(languageOf(c), "usage")} main={raw(main)} />
		).toString();
		return pageResponse(c, html);
	}

	/** A stream that sends the sidebar and the content again as the conversations change, once their cost is recorded. */
	function stream(c: Context, month?: string) {
		const my = me(c);
		const language = languageOf(c);
		return streamSnapshots(c, "the usage page", {
			render: async () => {
				await agent.usageRecorded();
				return {
					sidebar: await renderThreads(my, await my.list(language), undefined, language),
					notes: (await usageMain(c, month)) ?? "",
				};
			},
			subscribe: (listener) => agent.subscribeThreads(listener),
		});
	}

	app.get("/usage", async (c) => page(c, "/usage", (await usageMain(c)) ?? ""));
	app.get("/usage/main", async (c) => c.html((await usageMain(c)) ?? ""));
	app.get("/usage/stream", (c) => stream(c));
	app.get(`/usage/${MONTH}`, async (c) => {
		const month = c.req.param("month");
		const main = await usageMain(c, month);
		return main === undefined ? c.notFound() : page(c, `/usage/${month}`, main);
	});
	app.get(`/usage/${MONTH}/main`, async (c) => {
		const main = await usageMain(c, c.req.param("month"));
		return main === undefined ? c.notFound() : c.html(main);
	});
	app.get(`/usage/${MONTH}/stream`, (c) => stream(c, c.req.param("month")));

	// The limits form: the family's limits, then each person's cap, and with the deployment's own Cliquet whether each
	// person may have the assistant make apps. Every number is read and checked before anything changes; a refusal says
	// why under the field refused, in the page's words, and shows what was typed again, the switches included, none of
	// which changed. Who may make apps changes only once the limits are saved.
	app.post("/usage/limits", async (c) => {
		const form = await c.req.parseBody();
		const typed: Record<string, string> = {};
		const change: LimitsChange = {};
		const personCaps: Record<string, number | null> = {};
		for (const name of LIMIT_FIELDS) {
			if (name in form) {
				typed[name] = field(form, name);
				change[name] = amountIn(typed[name]);
			}
		}
		for (const name of Object.keys(form).filter((key) => key.startsWith(CAP_FIELD))) {
			typed[name] = field(form, name);
			personCaps[name.slice(CAP_FIELD.length)] = amountIn(typed[name]);
		}
		if (Object.keys(personCaps).length > 0) {
			change.personCaps = personCaps;
		}
		// A switch's hidden `off` comes before it under the same name, and the last value is the one read.
		const builds: Record<string, boolean> = {};
		for (const name of Object.keys(form).filter((key) => key.startsWith(BUILD_FIELD))) {
			typed[name] = field(form, name);
			if (typed[name] !== "on" && typed[name] !== "off") {
				return c.text("Bad switch", 400);
			}
			builds[name.slice(BUILD_FIELD.length)] = typed[name] === "on";
		}
		const usage = owned(c);
		try {
			await usage.setLimits(change);
		} catch (error) {
			if (error instanceof LimitsError) {
				const refused = { limit: error.limit, person: error.person, typed };
				return c.html((await usageMain(c, undefined, { refused })) ?? "");
			}
			throw error;
		}
		const untold = agent.appsOn() && (await setBuilds(usage, builds));
		return c.html((await usageMain(c, undefined, { untold })) ?? "");
	});

	// Removing a person: what it would do, which the dialog says as it opens, then the removal, once their address was
	// typed again. What was typed that is not it, or a removal refused, answers with the dialog's content, which says
	// so; a removal with the page's content, without the person, beside what it did, and `usage-removed`, on which
	// app/usage.js closes the dialog.
	app.get("/usage/removal", async (c) => {
		const email = c.req.query("email") ?? "";
		return c.html(<RemovalView email={email} removal={await removalOf(c).of(email)} language={languageOf(c)} />);
	});
	app.post("/usage/removal", async (c) => {
		const form = await c.req.parseBody();
		const email = field(form, "email");
		const typed = field(form, "confirm");
		const language = languageOf(c);
		const removals = removalOf(c);
		const dialog = (removal: Removal, mistyped?: string) =>
			c.html(<RemovalView email={email} removal={removal} mistyped={mistyped} language={language} />);
		const removal = await removals.of(email);
		if (removal.refused !== undefined) {
			return dialog(removal);
		}
		// In any case, as the sign-in takes an address.
		if (typed.trim().toLowerCase() !== email.toLowerCase()) {
			return dialog(removal, typed);
		}
		try {
			const removed = await removals.remove(email);
			const notice = await (<RemovedNotice name={removal.name} removed={removed} language={language} />).toString();
			c.header("HX-Retarget", "#notes-main");
			c.header("HX-Reswap", "morph:innerHTML");
			c.header("HX-Trigger", "usage-removed");
			return c.html(`${await usageMain(c)}${notice}`);
		} catch (error) {
			if (error instanceof RemovalRefused) {
				return dialog({ refused: error.reason });
			}
			throw error;
		}
	});
}
