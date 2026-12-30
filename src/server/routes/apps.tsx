import { readFile } from "node:fs/promises";
import type { Conversation } from "@earendil-works/pi-durable";
import type { Hono } from "hono";
import { raw } from "hono/html";
import {
	appName,
	namePart,
	objectOf,
	SCREEN_MESSAGE_MAX,
	type ScreenCall,
} from "../../extensions/cliquet-apps/apps-model.ts";
import { AppsError } from "../../extensions/cliquet-apps/apps-reach.ts";
import type { ScreenAnswer } from "../../extensions/cliquet-apps/apps-screens.ts";
import { nameOf } from "../../extensions/people/people.ts";
import { type MessageKey, t } from "../../i18n.ts";
import { isSha } from "../../shared/file-store.ts";
import type { Language } from "../../shared/language.ts";
import { SCREEN_PAGE_POLICY } from "../../shared/screens.ts";
import { type AppsPageData, AppsView, AppView } from "../../ui/apps.tsx";
import { AppPage, AppsPage } from "../../ui/page.tsx";
import { frameOf, renderThreads } from "../frame.tsx";
import {
	type Context,
	type Env,
	field,
	gate,
	languageOf,
	type Me,
	me,
	onConversation,
	pageId,
	pageResponse,
	SCREEN_CALL_BODY,
	sayWhy,
} from "../http.ts";
import { keptUntil, onAny, streamSnapshots } from "../stream.ts";

/** The longest screen call a frame may post: a button's arguments are a line's worth of data. */
const CALL_MAX = 64 * 1024;

/** The object JSON `text` holds; `undefined` when it holds none. */
function jsonObject(text: string): Record<string, unknown> | undefined {
	try {
		return objectOf(JSON.parse(text));
	} catch {
		return undefined;
	}
}

/**
 * What a refusal of the family's apps service says: `notOwn` for a change to an app that is not the viewer's, and
 * `barred` for one only a person who may build makes.
 */
function refusalText(
	language: Language,
	error: AppsError,
	notOwn: MessageKey = "appsNotOwn",
	barred: MessageKey = "appsBarred",
): string {
	if (error.reason === "refused") {
		return t(language, "appsRefused", { reason: error.text ?? "" });
	}
	if (error.reason === "barred") {
		return t(language, barred);
	}
	return t(language, error.reason === "notOwn" ? notOwn : "appsCannotReach");
}

/**
 * A screen as the page's frame module takes it: the address of the page that draws it, the arguments it was shown with,
 * the result to hand it and how it lays itself out again; or a line of text that says why it is not drawn.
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
	return { fallback: { text } };
}

/**
 * The family's apps (`ui/apps.tsx`), for everyone in the family: the Apps page and an app's page, the screens of both
 * and of a conversation's chips, a tap on a screen, and the screens' page itself. Every route here is not found while
 * the deployment has no Cliquet of its own.
 *
 * A screen's frame posts its buttons' calls here as JSON: a tap is the person's own act, made at once as them, with no
 * mode and no card.
 */
export function appRoutes(app: Hono<Env>): void {
	for (const path of ["/apps/*", "/screens/*", "/c/:id/screens/*"]) {
		gate(app, path, (c) => c.get("agent").appsOn());
	}

	/**
	 * The Apps page's data: what the viewer sees of the apps, read again from the service when the page opens (`read`),
	 * or as kept, after a change that read them already and when the page's content is fetched again; who made each
	 * app another person in the family made, by their name; the role the family would get of each of the viewer's own
	 * apps not shared yet, when it has several and Cliquet answers; and whether the owner lets them have apps made.
	 */
	async function appsPage(my: Me, read: boolean): Promise<AppsPageData> {
		const listed = read ? await my.apps.list() : { view: await my.apps.kept(), read: my.apps.reachable() };
		const view = listed?.view ?? { own: [], family: [], hidden: [] };
		const [deletable, logins, people, builds] = await Promise.all([
			my.apps.deletable().catch(() => new Set<string>()),
			my.apps.logins(),
			my.people(),
			my.apps.mayBuild(),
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
		return { view, read: reached, deletable, makers, roles, builds };
	}

	/** The Apps page's content; read again from the service only when the page opens (`read`). */
	async function appsMain(c: Context, read = false) {
		return (<AppsView page={await appsPage(me(c), read)} language={languageOf(c)} />).toString();
	}

	/**
	 * Why the family's apps service did not do what a person asked, in `words`. The service down is a 424, as a voice's is
	 * (`voice.tsx`): the page takes a 502 for Mamilou out of reach.
	 */
	const refused = (c: Context, error: AppsError, words: string) =>
		sayWhy(c, words, error.reason === "unreachable" ? 424 : 409);

	/**
	 * Make a change on the Apps page, and answer with its content, or with why the service refused, with `notOwn` for an
	 * app that is not the viewer's.
	 */
	async function appsChange(c: Context, change: (my: Me) => Promise<unknown>, notOwn?: MessageKey) {
		try {
			await change(me(c));
		} catch (error) {
			if (error instanceof AppsError) {
				return refused(c, error, refusalText(languageOf(c), error, notOwn));
			}
			throw error;
		}
		return c.html(await appsMain(c));
	}

	app.get("/apps", async (c) => {
		const [frame, main, notes] = await Promise.all([frameOf(c), appsMain(c, true), me(c).notes.read()]);
		return pageResponse(c, <AppsPage {...frame} notes={notes} title={t(languageOf(c), "apps")} main={raw(main)} />);
	});
	app.get("/apps/main", async (c) => c.html(await appsMain(c)));
	app.post("/apps/stream", (c) => {
		const { subscribeApps, subscribeThreads } = c.get("agent");
		// The list as kept: reading the service again is for opening the page, not for every change.
		const content = keptUntil(subscribeApps, () => appsMain(c));
		return streamSnapshots(c, "the apps", {
			render: async () => ({ sidebar: await renderThreads(c), notes: await content.read() }),
			subscribe: onAny(content.subscribe, subscribeThreads),
		});
	});

	// Sharing one's own app with the family or taking it back, hiding an app from Mamilou, deleting one: a person's
	// acts, never the model's.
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
			return sayWhy(c, t(languageOf(c), "appsDeleteMismatch", { name: namePart(deleted) }), 409);
		}
		return appsChange(c, (my) => my.apps.remove(deleted, confirm));
	});

	/** The app a route names, `owner/name`. */
	const appOf = (c: Context) => `${c.req.param("owner")}/${c.req.param("name")}`;

	// An app's page, over the whole page: its screen as the app opens it, which shows its views and roles itself.
	app.get("/apps/:owner/:name", async (c) => {
		const shown = appOf(c);
		const main = await (<AppView app={shown} language={languageOf(c)} />).toString();
		const [frame, notes] = await Promise.all([frameOf(c), me(c).notes.read()]);
		return pageResponse(
			c,
			<AppPage {...frame} path={`/apps/${shown}`} notes={notes} title={appName(shown)} main={raw(main)} />,
		);
	});
	app.post("/apps/:owner/:name/stream", (c) =>
		streamSnapshots(c, "an app", {
			render: async () => ({ sidebar: await renderThreads(c) }),
			subscribe: c.get("agent").subscribeThreads,
		}),
	);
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
			const body = jsonObject(await c.req.text());
			const text = body?.text;
			const sent = pageId(body?.sent);
			if (typeof text !== "string" || text.trim() === "" || text.length > SCREEN_MESSAGE_MAX || sent === undefined) {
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
		if (asked !== undefined) {
			const layout = asked.length > CALL_MAX ? undefined : jsonObject(asked);
			const args = objectOf(layout?.arguments ?? {});
			if (typeof layout?.view !== "string" || args === undefined) {
				return c.text("Bad request", 400);
			}
			call = { ...call, view: layout.view, arguments: args };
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
			return sayWhy(c, t(languageOf(c), "tooLarge"), 413);
		}
		const body = jsonObject(text);
		if (body === undefined) {
			return c.text("Bad request", 400);
		}
		try {
			const result = await me(c).apps.click(screen, String(body.name ?? ""), body.arguments);
			c.header("Cache-Control", "no-store");
			return c.json(result);
		} catch (error) {
			if (error instanceof AppsError) {
				// A builder's panel, for someone the owner turned building off for, says only that.
				return refused(c, error, error.text ?? refusalText(languageOf(c), error, "appsNotOwn", "screenBarred"));
			}
			throw error;
		}
	}

	// The screens' page, read once from the family's apps service and kept by its hash: only its own inline scripts and
	// styles run, it reaches no network, and it has no origin, framed or opened on its own.
	app.get("/screens/renderer/:sha", async (c) => {
		const sha = c.req.param("sha");
		if (!isSha(sha) || !(await c.get("agent").isRenderer(sha))) {
			return c.notFound();
		}
		const bytes = await readFile(c.get("agent").filePath(sha));
		return c.body(bytes, 200, {
			"Content-Type": "text/html; charset=utf-8",
			"Content-Security-Policy": SCREEN_PAGE_POLICY,
			"Cache-Control": "private, max-age=31536000, immutable",
			"Cross-Origin-Resource-Policy": "same-origin",
		});
	});
}
