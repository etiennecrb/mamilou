import { serveStatic } from "@hono/node-server/serve-static";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { setCookie } from "hono/cookie";
import { type Agent, NotYours } from "../agent/agent.ts";
import { CatalogError } from "../agent/catalog.ts";
import { ForkError } from "../agent/forks.ts";
import { LibraryError } from "../agent/library.ts";
import { NoteError } from "../agent/notes.ts";
import { ScheduleError } from "../agent/schedules.ts";
import { config } from "../config.ts";
import { isLanguage } from "../i18n.ts";
import { problemText } from "../ui/connectors.tsx";
import { ErrorPage } from "../ui/error-page.tsx";
import { PDFJS_FILES } from "../ui/files.tsx";
import { APP_PAGE } from "../ui/markdown.ts";
import { OfflinePage } from "../ui/offline.tsx";
import { APP_MODULES } from "../ui/page.tsx";
import { ASSET_ROUTES, assetVersion, isAssetPath, PUBLIC_DIR } from "./assets.ts";
import { type Env, languageOf, MAX_BODY, SCREEN_CALL_BODY, SCREEN_CALL_PATH, themeOf, UPLOAD_PATH } from "./http.ts";
import { accessIdentity, type Identify, localIdentity } from "./identity.ts";
import { manifestBody } from "./manifest.ts";
import { appRoutes } from "./routes/apps.tsx";
import { connectorRoutes } from "./routes/connectors.tsx";
import { conversationRoutes } from "./routes/conversations.tsx";
import { libraryRoutes } from "./routes/library.tsx";
import { noteRoutes } from "./routes/notes.tsx";
import { projectRoutes } from "./routes/projects.tsx";
import { scheduledRoutes } from "./routes/scheduled.tsx";
import { searchRoutes } from "./routes/search.tsx";
import { settingsRoutes } from "./routes/settings.tsx";
import { createViews } from "./views.tsx";

/** Where a language change goes back to: one of the app's own pages, the home page otherwise. */
function nextPath(value: string | undefined): string {
	return value !== undefined && APP_PAGE.test(value) ? value : "/";
}

/** The folders whose path carries the asset version: `<folder><version>/<file>`. */
const VERSIONED_FOLDERS = [APP_MODULES, PDFJS_FILES];

/**
 * The app, for `agent`. `identify` says who each request is from: by default Cloudflare Access's token when
 * `ACCESS_TEAM` is set, the owner otherwise (`identity.ts`).
 */
export function createApp(agent: Agent, options: { identify?: Identify } = {}): Hono<Env> {
	const app = new Hono<Env>();
	const identify =
		options.identify ??
		(config.access === undefined ? localIdentity(config.ownerEmail) : accessIdentity(config.access));

	// The page references its assets and icons with `?v=<content hash>`: those URLs are cached for a year, while
	// an unversioned request (an old page, or someone opening the file directly) revalidates instead.
	// Two folders carry the version in their path, where `?v=` cannot go: the page's modules, which import each other
	// by relative paths, and PDF.js's decoders, fonts and colour profile, which it fetches by name.
	app.use("*", async (c, next) => {
		await next();
		// A refusal or an error is never cached: it would outlive its cause for a year.
		if (!isAssetPath(c.req.path) || !c.res.ok) {
			return;
		}
		const versioned =
			c.req.query("v") === assetVersion() ||
			VERSIONED_FOLDERS.some((folder) => c.req.path.startsWith(`${folder}${assetVersion()}/`));
		c.header("Cache-Control", versioned ? "public, max-age=31536000, immutable" : "no-cache");
	});

	// Only this app's own scripts run, and images load only from here: even if a model answer contained a hostile
	// Markdown image, the browser would not fetch it from another host. The one other origin is Google's map frame, when
	// there is a key to show maps with; its scripts run in that frame, never in the page (`ui/map.tsx`). Those scripts
	// may compile WebAssembly, as PDF.js's worker does to decode a PDF's images: unlike `eval`, it reaches only what the
	// script compiling it hands over.
	// And the screens of the family's apps, drawn by a page the app serves itself, in a frame with no origin
	// (`routes/apps.tsx`): the only frame of the app's own.
	const frames =
		config.googleMapsEmbedKey === undefined ? "frame-src 'self'; " : "frame-src 'self' https://www.google.com; ";
	app.use("*", async (c, next) => {
		await next();
		// A download sets a stricter one of its own.
		if (c.res.headers.has("Content-Security-Policy")) {
			c.header("X-Content-Type-Options", "nosniff");
			c.header("Referrer-Policy", "no-referrer");
			return;
		}
		c.header(
			"Content-Security-Policy",
			"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; " +
				"connect-src 'self'; " +
				`${frames}base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'`,
		);
		c.header("X-Content-Type-Options", "nosniff");
		c.header("Referrer-Policy", "no-referrer");
	});

	// Writes only accept htmx requests: browsers cannot send a custom header cross-site without CORS,
	// so another page cannot make this one post messages. Every method but a read is a write.
	app.use("*", async (c, next) => {
		const read = c.req.method === "GET" || c.req.method === "HEAD";
		if (!read && c.req.header("hx-request") !== "true") {
			return c.text("Bad request", 400);
		}
		await next();
	});
	// Every request names its person, but the health check, which Fly's proxy sends with no token. One that names
	// nobody is refused before any route, the assets' too: Access lets nobody through without a token, so such a request
	// came another way in.
	app.use("*", async (c, next) => {
		if (c.req.path === "/healthz") {
			return next();
		}
		const person = await identify(c.req.raw);
		if (person === undefined) {
			return c.text("Forbidden", 403);
		}
		c.set("person", person);
		await next();
	});
	const limit = bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.text("Message too large", 413) });
	const screenLimit = bodyLimit({ maxSize: SCREEN_CALL_BODY, onError: (c) => c.text("Message too large", 413) });
	app.use("*", (c, next) => {
		if (c.req.path === UPLOAD_PATH) {
			return next();
		}
		return SCREEN_CALL_PATH.test(c.req.path) ? screenLimit(c, next) : limit(c, next);
	});

	// The versioned folders first: their path carries the version, which the files' own paths do not.
	for (const folder of VERSIONED_FOLDERS) {
		app.use(
			`${folder}:version/*`,
			serveStatic({
				root: PUBLIC_DIR,
				rewriteRequestPath: (path) => folder + path.slice(folder.length).replace(/^[^/]+\//, ""),
			}),
		);
	}
	for (const route of ASSET_ROUTES) {
		app.use(route, serveStatic({ root: PUBLIC_DIR }));
	}
	// The page asks for it with credentials (`crossorigin="use-credentials"`): behind Cloudflare Access, a request
	// without its cookie would get the sign-in page instead. The cookies also give it the interface language.
	app.get("/manifest.webmanifest", (c) =>
		c.body(JSON.stringify(manifestBody(assetVersion(), languageOf(c))), 200, {
			"Content-Type": "application/manifest+json",
			// Small and cheap to revalidate; the icons inside carry the version, so a new icon is fetched there.
			"Cache-Control": "no-cache",
			Vary: "Cookie, Accept-Language",
		}),
	);
	// What public/sw.js shows when a page cannot be loaded. It caches this page when it installs, and again when a
	// page reports another language or theme than the one this header names.
	app.get("/offline", async (c) => {
		const language = languageOf(c);
		const theme = themeOf(c);
		const html = await (<OfflinePage language={language} theme={theme} assetVersion={assetVersion()} />).toString();
		return c.html(`<!doctype html>${html}`, 200, {
			"Cache-Control": "no-store",
			"App-Preferences": `${language} ${theme}`,
		});
	});
	app.get("/healthz", (c) => c.text("ok"));

	app.get("/lang/:code", (c) => {
		const code = c.req.param("code");
		if (!isLanguage(code)) {
			return c.notFound();
		}
		setCookie(c, "lang", code, {
			path: "/",
			maxAge: 60 * 60 * 24 * 365,
			sameSite: "Lax",
			httpOnly: true,
		});
		c.header("Cache-Control", "no-store");
		return c.redirect(nextPath(c.req.query("next")));
	});

	const views = createViews(agent);
	conversationRoutes(app, views, agent);
	noteRoutes(app, views);
	libraryRoutes(app, views, agent);
	scheduledRoutes(app, views);
	searchRoutes(app, views);
	projectRoutes(app, views);
	settingsRoutes(app, views, agent);
	connectorRoutes(app, views, agent);
	appRoutes(app, views, agent);

	// Sharing, moving or deleting someone else's conversation: the page offers it only to its owner, so this is a forged or
	// stale request. Anything else is a failure, logged as Hono logs it.
	app.onError((error, c) => {
		if (error instanceof NotYours) {
			return c.text("Not yours", 403);
		}
		// A change the notes, a library, the schedules or a fork refuse, with the reason to show, where a route does not
		// say it its own way.
		if (
			error instanceof NoteError ||
			error instanceof LibraryError ||
			error instanceof ScheduleError ||
			error instanceof ForkError
		) {
			return c.text(error.message, 409);
		}
		// The catalog's, said in the page's language.
		if (error instanceof CatalogError) {
			return c.text(problemText(languageOf(c), error.problem), 409);
		}
		console.error(error);
		return errorPage(c, 500) ?? c.text("Internal Server Error", 500);
	});
	app.notFound((c) => errorPage(c, 404) ?? c.text("404 Not Found", 404));

	return app;
}

/**
 * The app's error page for a person's own navigation to a page that is missing or failed; undefined for htmx's
 * requests, a file or anything else, which keep the plain status text and show it where they were made.
 */
function errorPage(c: Context<Env>, status: 404 | 500): Promise<Response> | undefined {
	const navigation =
		c.req.method === "GET" &&
		c.req.header("HX-Request") === undefined &&
		(c.req.header("Accept") ?? "").includes("text/html");
	if (!navigation) {
		return undefined;
	}
	const page = <ErrorPage status={status} language={languageOf(c)} theme={themeOf(c)} assetVersion={assetVersion()} />;
	return Promise.resolve(page.toString()).then((html) =>
		c.html(`<!doctype html>${html}`, status, { "Cache-Control": "no-store" }),
	);
}
