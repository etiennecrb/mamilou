import { readFile } from "node:fs/promises";
import type { Conversation } from "@earendil-works/pi-durable";
import type { Hono } from "hono";
import { raw } from "hono/html";
import type { Agent } from "../../agent/agent.ts";
import { AppsError, type ScreenAnswer } from "../../agent/apps.ts";
import { appName, namePart, objectOf, SCREEN_MESSAGE_MAX, type ScreenCall } from "../../agent/apps-model.ts";
import { isSha } from "../../agent/files.ts";
import { nameOf } from "../../agent/people.ts";
import { SCREEN_PAGE_POLICY } from "../../agent/screens.ts";
import { type Language, type MessageKey, t } from "../../i18n.ts";
import { type AppsPageData, AppsView, AppView } from "../../ui/apps.tsx";
import { AppPage, AppsPage } from "../../ui/page.tsx";
import { type Context, type Env, field, languageOf, type Me, pageResponse, SCREEN_CALL_BODY } from "../http.ts";
import { streamSnapshots } from "../stream.ts";
import type { Views } from "../views.tsx";

/** The longest screen call a frame may post: a button's arguments are a line's worth of data. */
const CALL_MAX = 64 * 1024;

/**
 * What a refusal of the family's apps service says on the Apps page; `notOwn`, what the change refused for an app that
 * is not the viewer's says.
 */
function refusalText(language: Language, error: AppsError, notOwn: MessageKey = "appsNotOwn"): string {
	if (error.reason === "refused") {
		return t(language, "appsRefused", { reason: error.text ?? "" });
	}
	if (error.reason === "barred") {
		return t(language, "appsBarred");
	}
	return t(language, error.reason === "notOwn" ? notOwn : "appsCannotReach");
}

/**
 * A screen as the page's frame module takes it: the address of the page that draws it, the arguments it was shown with,
 * the result to hand it and how it lays itself out again; or a line of text, with the app's own page in the service to
 * open instead.
 */
function screenJson(answer: ScreenAnswer, language: Language) {
	if ("renderer" in answer) {
		return {
			renderer: `/screens/renderer/${answer.renderer}`,
			input: answer.input,
			result: answer.result,
			layout: answer.layout,
		};
	}
	const keys = { outside: "screenOutside", unreachable: "screenUnreachable", gone: "screenGone" } as const;
	const text =
		answer.fallback === "refused"
			? t(language, "screenRefused", { reason: answer.text ?? "" })
			: t(language, keys[answer.fallback]);
	return {
		fallback: {
			text,
			...(answer.link === undefined ? {} : { link: answer.link, linkText: t(language, "screenOpenInService") }),
		},
	};
}

/**
 * The family's apps (`ui/apps.tsx`), for everyone in the family: the Apps page and an app's page, the screens of both
 * and of a conversation's chips, a tap on a screen, and the screens' page itself. Every route here is not found while
 * no catalog entry is the family's apps service.
 *
 * A screen's frame posts its buttons' calls here as JSON: a tap is the person's own act, made at once as them, with no
 * mode and no card.
 */
export function appRoutes(app: Hono<Env>, views: Views, agent: Agent): void {
	const { frameOf, me, onConversation, renderThreads } = views;

	for (const path of ["/apps", "/apps/*", "/screens/*", "/c/:id/screens/*"]) {
		app.use(path, async (c, next) => {
			if (!agent.appsOn()) {
				return c.notFound();
			}
			await next();
		});
	}

	/**
	 * The Apps page's data: what the viewer sees of the apps, read again from the service when the page opens (`read`),
	 * or as kept, after a change that read them already and when the page's content is fetched again; who made each
	 * app another person in the family made, by their name; and the role the family would get of each of the viewer's
	 * own apps not shared yet, when it has several and Cliquet answers.
	 */
	async function appsPage(my: Me, read: boolean): Promise<AppsPageData> {
		const listed = read ? await my.apps.list() : { view: await my.apps.kept(), read: my.apps.reachable() };
		const view = listed?.view ?? { own: [], family: [], others: [], waiting: [], hidden: [] };
		const [deletable, logins, people] = await Promise.all([
			my.apps.deletable().catch(() => new Set<string>()),
			my.apps.logins(),
			my.people(),
		]);
		const makers = Object.fromEntries(Object.entries(logins).map(([login, email]) => [login, nameOf(people, email)]));
		// The role an app of several would go to the family as is asked of Cliquet: not while it cannot be reached.
		const reached = listed?.read === true;
		const several = reached ? view.own.filter((row) => row.shared !== true && row.roles.length > 1) : [];
		const roles = Object.fromEntries(
			(
				await Promise.all(
					several.map(async (row) => [row.app, await my.apps.familyRole(row.app).catch(() => undefined)] as const),
				)
			).filter((entry): entry is readonly [string, string] => entry[1] !== undefined),
		);
		return { view, read: reached, deletable, makers, roles };
	}

	/** The Apps page's content, saying why a change was refused; read again from the service only when the page opens. */
	async function appsMain(c: Context, error?: string, read = false) {
		const page = await appsPage(me(c), read);
		return (await (<AppsView page={page} language={languageOf(c)} error={error} />).toString()) ?? "";
	}

	/**
	 * Make a change on the Apps page, and answer with its content, saying why when the service refused, with `notOwn`
	 * for an app that is not the viewer's.
	 */
	async function appsChange(c: Context, change: (my: Me) => Promise<unknown>, notOwn?: MessageKey) {
		try {
			await change(me(c));
		} catch (error) {
			if (error instanceof AppsError) {
				return c.html(await appsMain(c, refusalText(languageOf(c), error, notOwn)));
			}
			throw error;
		}
		return c.html(await appsMain(c));
	}

	app.get("/apps", async (c) => {
		const language = languageOf(c);
		const my = me(c);
		const [frame, main, notes] = await Promise.all([frameOf(c, my), appsMain(c, undefined, true), my.notes.read()]);
		const html = await (<AppsPage {...frame} notes={notes} title={t(language, "apps")} main={raw(main)} />).toString();
		return pageResponse(c, html);
	});
	app.get("/apps/main", async (c) => c.html(await appsMain(c)));
	app.get("/apps/stream", (c) => {
		const language = languageOf(c);
		const my = me(c);
		let rendered: string | undefined;
		return streamSnapshots(c, "the apps", {
			render: async () => {
				// The list as kept: reading the service again is for opening the page, not for every change.
				rendered ??= (await (<AppsView page={await appsPage(my, false)} language={language} />).toString()) as string;
				return { sidebar: await renderThreads(my, await my.list(language), undefined, language), notes: rendered };
			},
			subscribe: (listener) => {
				const apps = agent.subscribeApps(() => {
					rendered = undefined;
					listener();
				});
				const threads = agent.subscribeThreads(listener);
				return () => {
					apps();
					threads();
				};
			},
		});
	});

	// Accepting a share, sharing one's own app with the family or taking it back, hiding an app from Mamilou, deleting
	// one: a person's acts, never the model's.
	app.post("/apps/shares", async (c) => {
		const shared = field(await c.req.parseBody(), "app");
		return appsChange(c, (my) => my.apps.accept(shared));
	});
	app.post("/apps/share", async (c) => {
		const shared = field(await c.req.parseBody(), "app");
		return appsChange(c, (my) => my.apps.share(shared), "appsShareNotOwn");
	});
	app.post("/apps/unshare", async (c) => {
		const unshared = field(await c.req.parseBody(), "app");
		return appsChange(c, (my) => my.apps.unshare(unshared), "appsShareNotOwn");
	});
	app.post("/apps/hide", async (c) => {
		const form = await c.req.parseBody();
		return appsChange(c, (my) => my.apps.hide(field(form, "app"), field(form, "hidden") === "on"));
	});
	app.post("/apps/delete", async (c) => {
		const form = await c.req.parseBody();
		const deleted = field(form, "app");
		const confirm = field(form, "confirm").trim();
		// Its name typed again, as the dialog asks: the service checks it too.
		if (confirm !== namePart(deleted) && confirm !== deleted) {
			return c.html(await appsMain(c, t(languageOf(c), "appsDeleteMismatch", { name: namePart(deleted) })));
		}
		return appsChange(c, (my) => my.apps.remove(deleted, confirm));
	});

	/** The app a route names, `owner/name`. */
	const appOf = (c: Context) => `${c.req.param("owner")}/${c.req.param("name")}`;

	// An app's page, over the whole page: its screen as the app opens it, which shows its views and roles itself.
	app.get("/apps/:owner/:name", async (c) => {
		const my = me(c);
		const shown = appOf(c);
		const main = (await (<AppView app={shown} language={languageOf(c)} />).toString()) ?? "";
		const html = await (
			<AppPage {...(await frameOf(c, my))} path={`/apps/${shown}`} title={appName(shown)} main={raw(main)} />
		).toString();
		return pageResponse(c, html);
	});
	app.get("/apps/:owner/:name/stream", (c) => {
		const language = languageOf(c);
		const my = me(c);
		return streamSnapshots(c, "an app", {
			render: async () => ({ sidebar: await renderThreads(my, await my.list(language), undefined, language) }),
			subscribe: (listener) => agent.subscribeThreads(listener),
		});
	});
	// An app's screen: the view named, else the one the app opens on, as its page shows it.
	app.get("/apps/:owner/:name/screens/:view?", async (c) => {
		const view = c.req.param("view");
		return screenResponse(c, { app: appOf(c), ...(view === undefined ? {} : { view }) });
	});
	app.post("/apps/:owner/:name/call", (c) => clickResponse(c, { app: appOf(c) }));

	// A conversation's chip: the screen its call showed, laid out afresh from the call's arguments.
	app.get(
		"/c/:id/screens/:call",
		onConversation(async (c, conversation) => {
			const call = await shownCall(c, conversation);
			return call === undefined ? c.notFound() : screenResponse(c, call);
		}),
	);
	app.post(
		"/c/:id/screens/:call/call",
		onConversation(async (c, conversation) => {
			const call = await shownCall(c, conversation);
			return call === undefined ? c.notFound() : clickResponse(c, call);
		}),
	);

	// A message a chip's screen sends for the person, a panel's "the file is in" say: their next input, as the app's,
	// named by the page (`sent`), so a retry goes once.
	app.post(
		"/c/:id/screens/:call/message",
		onConversation(async (c, conversation) => {
			// Only a panel sends one for now: the upload panel's "the file is in".
			const call = await shownCall(c, conversation);
			if (call?.panel === undefined) {
				return c.notFound();
			}
			let body: Record<string, unknown> | undefined;
			try {
				body = objectOf(await c.req.json());
			} catch {
				body = undefined;
			}
			const { text, sent } = body ?? {};
			if (typeof text !== "string" || text.trim() === "" || text.length > SCREEN_MESSAGE_MAX) {
				return c.text("Bad request", 400);
			}
			if (typeof sent !== "string" || !/^[\w-]{8,64}$/.test(sent)) {
				return c.text("Bad request", 400);
			}
			await me(c).apps.message(conversation, c.req.param("call") ?? "", call.app, text.trim(), sent, languageOf(c));
			return c.body(null, 204);
		}),
	);

	/** The screen call a conversation's chip names, in a conversation the person reads. */
	function shownCall(c: Context, conversation: Conversation): Promise<ScreenCall | undefined> {
		return me(c).apps.shown(conversation.id, c.req.param("call") ?? "");
	}

	/**
	 * Screen `call`, laid out now, as the frame module takes it. Never cached: a screen is the data as it is. Its
	 * `layout` query is where the screen laid itself out last, a view of the same app, its arguments and the role chosen
	 * in it, which a tap on it may show anyway: it is laid out there instead.
	 */
	async function screenResponse(c: Context, shown: ScreenCall) {
		let call = shown;
		const asked = c.req.query("layout");
		let layout: Record<string, unknown> | undefined;
		if (asked !== undefined) {
			try {
				layout = asked.length > CALL_MAX ? undefined : objectOf(JSON.parse(asked));
			} catch {
				layout = undefined;
			}
			const args = layout?.arguments ?? {};
			if (typeof layout?.view !== "string" || objectOf(args) === undefined) {
				return c.text("Bad request", 400);
			}
			call = { ...call, view: layout.view, arguments: objectOf(args) };
			// The role the person chose inside the screen, only one they hold there.
			if (typeof layout.role === "string" && (await me(c).apps.holds(call, layout.role))) {
				call = { ...call, role: layout.role };
			}
		}
		const answer = await me(c).apps.screen(call);
		c.header("Cache-Control", "no-store");
		return c.json(screenJson(answer, languageOf(c)));
	}

	/**
	 * A tap on screen `screen`: the call its button makes, as the person, the result handed back; or the one call a panel
	 * makes, a part of the file the person chose say.
	 */
	async function clickResponse(c: Context, screen: ScreenCall) {
		const text = await c.req.text();
		if (text.length > (screen.panel === undefined ? CALL_MAX : SCREEN_CALL_BODY)) {
			return c.text("Too large", 413);
		}
		let body: Record<string, unknown> | undefined;
		try {
			body = objectOf(JSON.parse(text));
		} catch {
			body = undefined;
		}
		if (body === undefined) {
			return c.text("Bad request", 400);
		}
		try {
			const result = await me(c).apps.click(screen, String(body.name ?? ""), body.arguments);
			c.header("Cache-Control", "no-store");
			return c.json(result);
		} catch (error) {
			if (error instanceof AppsError) {
				return c.text(error.text ?? refusalText(languageOf(c), error), error.reason === "unreachable" ? 502 : 409);
			}
			throw error;
		}
	}

	// The screens' page, read once from the family's apps service and kept by its hash: only its own inline scripts and
	// styles run, it reaches no network, and it has no origin, framed or opened on its own.
	app.get("/screens/renderer/:sha", async (c) => {
		const sha = c.req.param("sha");
		if (!isSha(sha) || !(await agent.isRenderer(sha))) {
			return c.notFound();
		}
		const bytes = await readFile(agent.filePath(sha));
		return c.body(bytes, 200, {
			"Content-Type": "text/html; charset=utf-8",
			"Content-Security-Policy": SCREEN_PAGE_POLICY,
			"Cache-Control": "private, max-age=31536000, immutable",
			"Cross-Origin-Resource-Policy": "same-origin",
		});
	});
}
