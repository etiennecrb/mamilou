import type { Hono } from "hono";
import { raw } from "hono/html";
import type { Agent } from "../../agent/agent.ts";
import { CatalogError, MODES_LISTED, type Mode, type Review, waitsForSignIn } from "../../agent/catalog.ts";
import { t } from "../../i18n.ts";
import { type AddValues, ConnectorsView, problemText, ReviewView } from "../../ui/connectors.tsx";
import { ConnectorsPage } from "../../ui/page.tsx";
import { type Context, type Env, field, languageOf, type Me, pageResponse } from "../http.ts";
import { streamSnapshots } from "../stream.ts";
import type { Views } from "../views.tsx";

/** The owner's catalog: every route here reaches it only through the gate, which answers anyone else as not found. */
type Owned = NonNullable<Me["catalog"]>;

/** Whether `value` is a mode. */
function isMode(value: string): value is Mode {
	return (MODES_LISTED as readonly string[]).includes(value);
}

/**
 * The owner's connectors page (`ui/connectors.tsx`) and a server's review. Only the owner reaches them: for anyone
 * else they are not found. A change answers with the page's content, which htmx morphs into `#notes-main`, and the
 * page's stream sends it again as the catalog changes; a refusal answers with the content and why. A switch or a
 * select answers nothing, and a refusal of theirs is `onError`'s 409.
 */
export function connectorRoutes(app: Hono<Env>, views: Views, agent: Agent): void {
	const { frameOf, me, renderThreads } = views;

	// The gate: the catalog is the owner's alone.
	for (const path of ["/connectors", "/connectors/*"]) {
		app.use(path, async (c, next) => {
			if (me(c).catalog === undefined) {
				return c.notFound();
			}
			await next();
		});
	}

	/** The owner's catalog, past the gate. */
	function owned(c: Context): Owned {
		const catalog = me(c).catalog;
		if (catalog === undefined) {
			throw new Error("the connectors' gate let someone other than the owner in");
		}
		return catalog;
	}

	/** The page's content, saying why a change was refused, or the add form again with what was typed. */
	async function connectorsMain(c: Context, error?: string, add?: { values: AddValues; error: string }) {
		const page = await owned(c).page();
		return (
			(await (
				<ConnectorsView page={page} labels={agent.toolLabels} language={languageOf(c)} error={error} add={add} />
			).toString()) ?? ""
		);
	}

	/** Review `review`'s content. */
	async function reviewMain(c: Context, review: Review, error?: string) {
		return (await (<ReviewView review={review} language={languageOf(c)} error={error} />).toString()) ?? "";
	}

	/** What the page says of a refusal. */
	const reason = (c: Context, error: CatalogError) => problemText(languageOf(c), error.problem);

	/**
	 * Run `run` as the owner: a refusal answers with the page's content and why, a review it opens (`run`'s answer) is
	 * where the browser goes, and anything else answers with the page's content.
	 */
	async function change(c: Context, run: (catalog: Owned) => Promise<unknown>) {
		let opened: unknown;
		try {
			opened = await run(owned(c));
		} catch (error) {
			if (error instanceof CatalogError) {
				return c.html(await connectorsMain(c, reason(c, error)));
			}
			throw error;
		}
		if (typeof opened === "string") {
			c.header("HX-Redirect", `/connectors/reviews/${opened}`);
			return c.body(null, 204);
		}
		return c.html(await connectorsMain(c));
	}

	/** Run `run` as the owner and answer nothing: a switch or a select already shows what it says. */
	async function quietly(c: Context, run: (catalog: Owned) => Promise<unknown>) {
		await run(owned(c));
		return c.body(null, 204);
	}

	/** A page of the catalog's, at `path`, with `main` as its content. */
	async function page(c: Context, path: string, title: string, main: string) {
		const my = me(c);
		const [frame, notes] = await Promise.all([frameOf(c, my), my.notes.read()]);
		const html = await (
			<ConnectorsPage {...frame} path={path} notes={notes} title={title} main={raw(main)} />
		).toString();
		return pageResponse(c, html);
	}

	/**
	 * A stream that sends the sidebar again as the conversations change, and `main` as the catalog does: only then is it
	 * rendered again.
	 */
	function stream(c: Context, main: () => Promise<string | undefined>) {
		const my = me(c);
		const language = languageOf(c);
		let rendered: string | undefined;
		return streamSnapshots(c, "the connectors", {
			render: async () => {
				rendered ??= (await main()) ?? "";
				return { sidebar: await renderThreads(my, await my.list(language), undefined, language), notes: rendered };
			},
			subscribe: (listener) => {
				const catalog = agent.subscribeCatalog(() => {
					rendered = undefined;
					listener();
				});
				const threads = agent.subscribeThreads(listener);
				return () => {
					catalog();
					threads();
				};
			},
		});
	}

	app.get("/connectors", async (c) => page(c, "/connectors", t(languageOf(c), "connectors"), await connectorsMain(c)));
	app.get("/connectors/main", async (c) => c.html(await connectorsMain(c)));
	app.get("/connectors/stream", (c) => stream(c, () => connectorsMain(c)));

	// A new connector: its server is read, and its review opens, or, for one each person signs in to that the owner did
	// not type a key of their own for, their sign-in to read it first. Only the fields of whose it is count: the
	// family's (`header`, `key`), the default, or each person's, by their own sign-in (`signIn`, `clientId`,
	// `clientSecret`), their own key (`personalKey`, `keyHeader`, `prefix`, the owner's own `ownKey`), or both. Refused,
	// the form comes back with what was typed, but its keys and secret.
	app.post("/connectors", async (c) => {
		const form = await c.req.parseBody();
		const person = field(form, "whose") === "person";
		const signIn = person && field(form, "signIn") === "on";
		const personalKey = person && field(form, "personalKey") === "on";
		const words = { label: field(form, "label"), sentence: field(form, "sentence"), address: field(form, "address") };
		const shown: AddValues = {
			...words,
			header: field(form, "header"),
			person,
			signIn,
			personalKey,
			keyHeader: field(form, "keyHeader"),
			prefix: field(form, "prefix"),
			clientId: field(form, "clientId"),
		};
		const refused = async (error: string) => c.html(await connectorsMain(c, undefined, { values: shown, error }));
		// Each person's with no way to connect it would be the family's, in every conversation: never by default.
		if (person && !signIn && !personalKey) {
			return refused(t(languageOf(c), "catalogNoWay"));
		}
		try {
			const catalog = owned(c);
			const id = await catalog.propose(me(c).person, {
				...words,
				...(person
					? {
							signIn,
							personalKey,
							...(signIn ? { clientId: shown.clientId, clientSecret: field(form, "clientSecret") } : {}),
							...(personalKey ? { header: shown.keyHeader, prefix: shown.prefix, key: field(form, "ownKey") } : {}),
						}
					: { header: shown.header, key: field(form, "key") }),
			});
			const review = await catalog.review(id);
			const next =
				review !== undefined && waitsForSignIn(review)
					? (await catalog.signInFor(id)).href
					: `/connectors/reviews/${id}`;
			c.header("HX-Redirect", next);
			return c.body(null, 204);
		} catch (error) {
			if (error instanceof CatalogError) {
				return refused(reason(c, error));
			}
			throw error;
		}
	});

	// --- A review -------------------------------------------------------------------------------------------
	app.get("/connectors/reviews/:id", async (c) => {
		const id = c.req.param("id");
		const review = await owned(c).review(id);
		if (review === undefined) {
			return c.notFound();
		}
		const title = t(languageOf(c), "reviewTitle", { label: review.label });
		return page(c, `/connectors/reviews/${id}`, title, await reviewMain(c, review));
	});
	app.get("/connectors/reviews/:id/main", async (c) => {
		const review = await owned(c).review(c.req.param("id"));
		return review === undefined ? c.notFound() : c.html(await reviewMain(c, review));
	});
	app.get("/connectors/reviews/:id/stream", (c) =>
		stream(c, async () => {
			const review = await owned(c).review(c.req.param("id"));
			return review === undefined ? undefined : reviewMain(c, review);
		}),
	);
	// Confirmed with a mode for each tool and the sentence kept: the connector is stored and installed, and the page
	// lists it.
	app.post("/connectors/reviews/:id", async (c) => {
		const form = await c.req.parseBody();
		const modes: Record<string, Mode> = {};
		for (const [name, value] of Object.entries(form)) {
			if (name.startsWith("mode:") && typeof value === "string" && isMode(value)) {
				modes[name.slice("mode:".length)] = value;
			}
		}
		const sentence = field(form, "sentence") === "yours" ? "yours" : "tidied";
		const catalog = owned(c);
		try {
			await catalog.confirm(me(c).person, c.req.param("id"), { modes, sentence });
		} catch (error) {
			if (error instanceof CatalogError) {
				const review = await catalog.review(c.req.param("id"));
				return c.html(
					review === undefined
						? await connectorsMain(c, reason(c, error))
						: await reviewMain(c, review, reason(c, error)),
				);
			}
			throw error;
		}
		c.header("HX-Redirect", "/connectors");
		return c.body(null, 204);
	});
	// The owner signs in to read the server of a review that waits for it.
	app.post("/connectors/reviews/:id/sign-in", async (c) => {
		c.header("HX-Redirect", (await owned(c).signInFor(c.req.param("id"))).href);
		return c.body(null, 204);
	});
	app.post("/connectors/reviews/:id/cancel", async (c) => {
		await owned(c).cancel(c.req.param("id"));
		c.header("HX-Redirect", "/connectors");
		return c.body(null, 204);
	});

	// --- The built-in connectors ----------------------------------------------------------------------------
	app.post("/connectors/built-in/:id/on", async (c) => {
		const on = field(await c.req.parseBody(), "on") === "on";
		return quietly(c, (catalog) => catalog.builtIn(c.req.param("id"), { on }));
	});
	app.post("/connectors/built-in/:id/key", async (c) => {
		const form = await c.req.parseBody();
		const calendarId = field(form, "calendarId");
		const key = { value: field(form, "key"), ...(calendarId === "" ? {} : { calendarId }) };
		return change(c, (catalog) => catalog.builtIn(c.req.param("id"), { key }));
	});
	app.post("/connectors/built-in/:id/key/remove", (c) =>
		change(c, (catalog) => catalog.builtIn(c.req.param("id"), { key: null })),
	);

	// --- A tool's mode, whichever connector's -----------------------------------------------------------------
	app.post("/connectors/modes", async (c) => {
		const form = await c.req.parseBody();
		const mode = field(form, "mode");
		if (!isMode(mode)) {
			return c.text("Bad mode", 400);
		}
		return quietly(c, (catalog) => catalog.setMode(field(form, "tool"), mode));
	});

	// --- A connector the owner added --------------------------------------------------------------------------
	app.post("/connectors/:id/on", async (c) => {
		const on = field(await c.req.parseBody(), "on") === "on";
		return quietly(c, (catalog) => catalog.update(c.req.param("id"), { on }));
	});
	app.post("/connectors/:id", async (c) => {
		const form = await c.req.parseBody();
		const words = { label: field(form, "label"), sentence: field(form, "sentence") };
		return change(c, (catalog) => catalog.update(c.req.param("id"), words));
	});
	app.post("/connectors/:id/key", async (c) => {
		const form = await c.req.parseBody();
		const key = { header: field(form, "header"), value: field(form, "key") };
		return change(c, (catalog) => catalog.update(c.req.param("id"), { key }));
	});
	app.post("/connectors/:id/key/remove", (c) =>
		change(c, (catalog) => catalog.update(c.req.param("id"), { key: null })),
	);
	app.post("/connectors/:id/remove", (c) => change(c, (catalog) => catalog.remove(c.req.param("id"))));
	// Read again: its review opens with what changed.
	app.post("/connectors/:id/read", (c) => change(c, (catalog) => catalog.reread(me(c).person, c.req.param("id"))));
}
