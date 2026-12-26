// The HTTP app: who each request is from and what it may send, the security headers, the static files, the routes of
// every page (`routes/`), and what a request that fails gets.

import type { HttpBindings } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { setCookie } from "hono/cookie";
import type { Agent } from "../agent/agent.ts";
import { config } from "../config.ts";
import { CatalogError } from "../extensions/connectors/catalog-model.ts";
import { NotYours } from "../extensions/conversations/conversations.ts";
import { ForkError } from "../extensions/conversations/fork-model.ts";
import { UnknownEntry } from "../extensions/conversations/model-choice.ts";
import { refusalKey } from "../extensions/conversations/steps.ts";
import { LimitReached } from "../extensions/conversations/withholding.ts";
import { LibraryError } from "../extensions/library/library.ts";
import { NoteError } from "../extensions/notes/note-names.ts";
import { RoutineError } from "../extensions/routines/routine-rules.ts";
import { t } from "../i18n.ts";
import { isLanguage } from "../shared/language.ts";
import { problemText } from "../ui/connector-words.ts";
import { ErrorPage } from "../ui/error-page.tsx";
import { APP_PAGE } from "../ui/markdown.ts";
import { OfflinePage } from "../ui/offline.tsx";
import { PDFJS_FILES } from "../ui/panel.tsx";
import { APP_MODULES } from "../ui/shell.tsx";
import { ASSET_ROUTES, assetVersion, isAssetPath, PUBLIC_DIR } from "./assets.ts";
import {
	type Env,
	languageOf,
	MAX_BODY,
	SCREEN_CALL_BODY,
	SCREEN_CALL_PATH,
	TRANSCRIBE_BODY,
	TRANSCRIBE_PATH,
	themeOf,
	UPLOAD_PATH,
} from "./http.ts";
import { accessIdentity, headerIdentity, type Identify, localIdentity } from "./identity.ts";
import { manifestBody } from "./manifest.ts";
import { appRoutes } from "./routes/apps.tsx";
import { cardRoutes } from "./routes/cards.tsx";
import { connectorRoutes } from "./routes/connectors.tsx";
import { conversationRoutes } from "./routes/conversations.tsx";
import { fileRoutes } from "./routes/files.tsx";
import { libraryRoutes } from "./routes/library.tsx";
import { messageRoutes } from "./routes/messages.tsx";
import { noteRoutes } from "./routes/notes.tsx";
import { projectRoutes } from "./routes/projects.tsx";
import { routineRoutes } from "./routes/routines.tsx";
import { searchRoutes } from "./routes/search.tsx";
import { settingsRoutes } from "./routes/settings.tsx";
import { usageRoutes } from "./routes/usage.tsx";
import { voiceRoutes } from "./routes/voice.tsx";

/** Where a language change goes back to: one of the app's own pages, the home page otherwise. */
function nextPath(value: string | undefined): string {
	return value !== undefined && APP_PAGE.test(value) ? value : "/";
}

/** The folders whose path carries the asset version: `<folder><version>/<file>`. */
const VERSIONED_FOLDERS = [APP_MODULES, PDFJS_FILES];

/** The app's static files, on `app`: its styles, scripts and icons. */
function serveFiles(app: Hono<Env>): void {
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
}

/** The static files alone, all someone outside the family gets beside the page that tells them so. */
const files = new Hono<Env>();
serveFiles(files);

/** Who each request is from, as SIGN_IN says (`identity.ts`). */
function identityOf(signIn: typeof config.signIn): Identify {
	switch (signIn.mode) {
		case "access":
			return accessIdentity(signIn);
		case "header":
			return headerIdentity(signIn, config.ownerEmail);
		case "local":
			return localIdentity(config.ownerEmail);
	}
}

/**
 * The app, for `agent`. `identify` says who each request is from, given the address the connection comes from (Node's
 * socket, in `c.env`): by default as SIGN_IN says (`identity.ts`).
 */
export function createApp(agent: Agent, options: { identify?: Identify } = {}): Hono<Env> {
	const app = new Hono<Env>();
	const identify = options.identify ?? identityOf(config.signIn);
	// Pages, styles and scripts go out at about a tenth of their size. What stands in front does not do it in time:
	// Tailscale Serve compresses nothing, and Cloudflare only at its edge, once they went up the slow side of a home's
	// line. The streams compress their own (`stream.ts`).
	app.use("*", compress());
	app.use("*", async (c, next) => {
		c.set("agent", agent);
		await next();
	});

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
	const policy =
		"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; " +
		`connect-src 'self'; frame-src 'self'${config.googleMapsEmbedKey === undefined ? "" : " https://www.google.com"}; ` +
		"base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'";
	app.use("*", async (c, next) => {
		await next();
		// A download sets a stricter one of its own.
		if (!c.res.headers.has("Content-Security-Policy")) {
			c.header("Content-Security-Policy", policy);
		}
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
	// nobody is refused before any route, the assets' too: the sign-in lets nobody through unnamed, so such a request
	// came another way in. Someone the sign-in names who is not in the family gets a page that says so when they open
	// one, and the app's static files that page is drawn with, which are no secret, but never a route.
	app.use("*", async (c, next) => {
		if (c.req.path === "/healthz") {
			return next();
		}
		const peer = (c.env as Partial<HttpBindings> | undefined)?.incoming?.socket.remoteAddress;
		const person = await identify(c.req.raw, peer);
		if (person === undefined) {
			return c.text("Forbidden", 403);
		}
		if (typeof person !== "string") {
			const file = isAssetPath(c.req.path) ? await files.fetch(c.req.raw) : undefined;
			if (file !== undefined && file.status !== 404) {
				return file;
			}
			return isNavigation(c) ? pageOf(c, 403, person.outsider) : c.text("Forbidden", 403);
		}
		c.set("person", person);
		await next();
	});
	const limit = bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.text("Message too large", 413) });
	const screenLimit = bodyLimit({ maxSize: SCREEN_CALL_BODY, onError: (c) => c.text("Message too large", 413) });
	const recordingLimit = bodyLimit({
		maxSize: TRANSCRIBE_BODY,
		onError: (c) => c.text(t(languageOf(c), "voiceTooLarge"), 413),
	});
	app.use("*", (c, next) => {
		if (c.req.path === UPLOAD_PATH) {
			return next();
		}
		if (c.req.path === TRANSCRIBE_PATH) {
			return recordingLimit(c, next);
		}
		return SCREEN_CALL_PATH.test(c.req.path) ? screenLimit(c, next) : limit(c, next);
	});

	serveFiles(app);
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
		// This read changes something, so a picture in an answer that points here is refused: it switched the language.
		if (!isLanguage(code) || c.req.header("Sec-Fetch-Dest") === "image") {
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

	conversationRoutes(app);
	messageRoutes(app);
	cardRoutes(app);
	fileRoutes(app);
	noteRoutes(app);
	libraryRoutes(app);
	routineRoutes(app);
	searchRoutes(app);
	projectRoutes(app);
	settingsRoutes(app);
	connectorRoutes(app);
	usageRoutes(app);
	appRoutes(app);
	voiceRoutes(app);

	// Sharing, moving or deleting someone else's conversation: the page offers it only to its owner, so this is a forged
	// or stale request. Anything else is a failure, logged as Hono logs it.
	app.onError((error, c) => {
		if (error instanceof NotYours) {
			return c.text("Not yours", 403);
		}
		// A model a picker or a new chat names that is no entry of MODELS: a stale page or a forged request.
		if (error instanceof UnknownEntry) {
			return c.text("Unknown model", 400);
		}
		// A change the notes, a library, the routines or a fork refuse, with the reason to show, where a route does not
		// say it its own way.
		if (
			error instanceof NoteError ||
			error instanceof LibraryError ||
			error instanceof RoutineError ||
			error instanceof ForkError
		) {
			return c.text(error.message, 409);
		}
		// The catalog's, said in the page's language.
		if (error instanceof CatalogError) {
			return c.text(problemText(languageOf(c), error.problem), 409);
		}
		// A limit's, said in the page's language beside the button pressed (app/messages.js), which tells it from the
		// other conflicts by the limit in Limit-Reached.
		if (error instanceof LimitReached) {
			c.header("Limit-Reached", error.limit);
			return c.text(t(languageOf(c), refusalKey(error.limit, error.owner, error.action)), 409);
		}
		console.error(error);
		return errorPage(c, 500) ?? c.text("Internal Server Error", 500);
	});
	app.notFound((c) => reloadsOlder(c) ?? errorPage(c, 404) ?? c.text("404 Not Found", 404));

	return app;
}

/**
 * Has a page that was open as Mamilou was updated load again: its stream was a GET, which nothing answers any more, and
 * it would say that she cannot be reached. Its sidebar's list is sent an element that asks for the draft page's stream
 * in turn, whose answer has the page load. To remove once no such page can still be open.
 */
function reloadsOlder(c: Context<Env>): Response | undefined {
	if (c.req.method !== "GET" || !c.req.path.endsWith("/stream")) {
		return undefined;
	}
	return c.req.header("HX-Request") === "true"
		? c.body(null, 204, { "HX-Refresh": "true" })
		: c.body('event: sidebar\ndata: <i hx-get="/new/stream" hx-trigger="load"></i>\n\n', 200, {
				"Content-Type": "text/event-stream",
				"Cache-Control": "no-store",
			});
}

/**
 * The app's error page for a person's own navigation to a page that is missing or failed; undefined for htmx's
 * requests, a file or anything else, which keep the plain status text and show it where they were made.
 */
function errorPage(c: Context<Env>, status: 404 | 500): Promise<Response> | undefined {
	return isNavigation(c) ? pageOf(c, status) : undefined;
}

/** Whether a request is a person's own navigation to a page, rather than htmx's, a script's or a file's. */
function isNavigation(c: Context<Env>): boolean {
	return (
		c.req.method === "GET" &&
		c.req.header("HX-Request") === undefined &&
		(c.req.header("Accept") ?? "").includes("text/html")
	);
}

/** The app's error page for `status`; for 403, the one that tells `address` it is not in the family. */
async function pageOf(c: Context<Env>, status: 403 | 404 | 500, address?: string): Promise<Response> {
	const page = (
		<ErrorPage
			status={status}
			address={address}
			language={languageOf(c)}
			theme={themeOf(c)}
			assetVersion={assetVersion()}
		/>
	);
	return c.html(`<!doctype html>${await page.toString()}`, status, { "Cache-Control": "no-store" });
}
