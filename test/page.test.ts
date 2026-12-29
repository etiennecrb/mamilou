// The page around a conversation or a list: its header, its language and theme, a new chat's draft, what it says
// offline, and what an installed app needs.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { ChatSummary } from "../src/extensions/conversations/chat-list.ts";
import { preferredLanguage } from "../src/shared/language.ts";
import { ConversationPage, ThreadActions, ThreadHeader } from "../src/ui/conversation-page.tsx";
import { OfflinePage } from "../src/ui/offline.tsx";
import { AppPage, ConnectorsPage } from "../src/ui/page.tsx";
import { Sidebar } from "../src/ui/sidebar.tsx";
import { assistant, chat, html, MINE, user, view } from "./render-fixture.ts";

/** What every page is framed with. */
const frame = {
	conversations: [],
	language: "en",
	theme: "system",
	timeZone: "UTC",
	assetVersion: "test-build",
} as const;

test("a page with a parent names it for a swipe back, and the pages a swipe opens the sidebar on name none", async () => {
	const notes = { notes: [] } as never;
	const app = await html(AppPage({ ...frame, notes, path: "/apps/me/shopping", title: "Shopping", main: "" }));
	assert.match(app, /<div id="view" class="view"[^>]* data-back="\/apps"><div class="page-column">/);
	// A connector's review stores nothing until confirmed: a stray swipe must not drop it.
	const review = await html(
		ConnectorsPage({ ...frame, notes, path: "/connectors/reviews/3", title: "Review", main: "" }),
	);
	const home = await html(ConversationPage({ ...frame, labels: {} }));
	for (const page of [review, home]) {
		assert.ok(!page.includes("data-back"));
	}
});

test("the home page is a new chat draft: no conversation, a stream for its sidebar, and a composer that creates one", async () => {
	const conversations = [{ id: 1, title: "Groceries", ...MINE }] as ChatSummary[];
	const page = await html(
		ConversationPage({
			conversations,
			language: "en",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	// Its sidebar has the conversations that go on meanwhile: its stream keeps it current.
	assert.match(page, /<div id="view" class="view" data-stream="\/new\/stream" data-busy="false" data-empty="true">/);
	assert.match(page, /<div id="threads" data-live="sidebar" data-etag="[^"]+">/);
	assert.ok(!page.includes('data-live="entries"'));
	// Every page has the toaster that says when Mamilou cannot be reached, in its own words, and loads its script.
	assert.match(page, /<script defer="" src="\/vendor\/basecoat-toast\.min\.js\?v=test-build">/);
	assert.match(
		page,
		/<div id="toaster" class="toaster" data-offline-title="You&#39;re offline" [^>]*data-unreachable-title="Mamilou can&#39;t be reached" [^>]*data-failed-title="That didn&#39;t work"/,
	);
	// The first message is what creates the conversation.
	assert.match(page, /hx-post="\/new\/messages"/);
	assert.ok(!page.includes('hx-post="/c/1/messages"'));
	// The empty draft puts the caret in the composer.
	assert.match(page, /<textarea[^>]*autofocus/);
	// A draft cannot be stopped.
	assert.ok(!page.includes("/c/1/abort"));
	// No row is marked as open in the sidebar, and the header keeps the app name.
	assert.ok(!page.includes('aria-current="page"'));
	assert.ok(page.includes("<title>Mamilou</title>"));
});

test("every page says that the sign-in ended in the reader's language, with a button that signs in again", async () => {
	for (const [language, title, detail, action] of [
		["en", "Your sign-in has ended", "Sign in again to go on. Your draft is kept.", "Sign in"],
		["fr", "Ta session a expiré", "Reconnecte-toi pour continuer. Ton brouillon est gardé.", "Me reconnecter"],
	] as const) {
		const page = await html(ConversationPage({ ...frame, language, labels: {} }));
		assert.ok(
			page.includes(
				`data-signed-out-title="${title}" data-signed-out-detail="${detail}" data-signed-out-action="${action}"`,
			),
			language,
		);
	}
});

test("the header title is its own snapshot, so a stored title lands without a reload", async () => {
	const conversations = [{ id: 1, title: "Groceries", ...MINE, pinned: false, archived: false }] as ChatSummary[];
	const page = await html(
		ConversationPage({
			conversations,
			open: { id: 1 as ChatSummary["id"], view: view([]) },
			language: "en",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.match(page, /<div id="thread-title" class="min-w-0 flex-1 outline-none" data-live="title" data-etag="[^"]+">/);
	assert.ok(page.includes(">Groceries</span>"));
	// The tab title and the header carry the same name; app/sidebar.js copies the header's into the tab when it changes.
	assert.ok(page.includes("<title>Groceries · Mamilou</title>"));
	assert.match(page, /data-document-title="Groceries · Mamilou"/);
	// What the stream sends is the same region, escaped like any other model-influenced text.
	const groceries = { ...conversations[0], title: "<b>Groceries</b>" } as ChatSummary;
	const snapshot = await html(ThreadHeader({ conversation: groceries, language: "en" }));
	assert.ok(snapshot.includes('data-document-title="&lt;b&gt;Groceries&lt;/b&gt; · Mamilou">'));
	assert.ok(snapshot.includes('<span class="thread-heading-title">&lt;b&gt;Groceries&lt;/b&gt;</span>'));
	assert.ok(!snapshot.includes("<b>"));
	assert.doesNotMatch(snapshot, /thread-heading-project/);
	// A conversation in a project has its project before its title, a link to the project's page.
	const inProject = await html(
		ThreadHeader({
			conversation: { ...groceries, project: { id: 7, title: "Kitchen" } } as ChatSummary,
			language: "en",
		}),
	);
	assert.match(
		inProject,
		/<a class="thread-heading-project" href="\/projects\/7"><svg[\s\S]*?<span class="truncate">Kitchen<\/span><\/a>/,
	);
	assert.ok(inProject.indexOf("thread-heading-project") < inProject.indexOf("thread-heading-title"));
	// The thread's actions are a region of their own at the header's right, after the panel's button.
	assert.match(page, /<div id="thread-actions" class="flex" data-live="thread-actions" data-etag="[^"]+">/);
	assert.ok(page.indexOf("data-panel-toggle") < page.indexOf('id="thread-actions"'));
	const actions = await html(ThreadActions({ conversation: groceries, language: "en" }) ?? "");
	assert.match(actions, /id="header-thread-trigger"[^>]*aria-label="Actions"/);
	// The same dots as a row's menu: one overflow icon everywhere.
	assert.match(
		actions,
		/id="header-thread-trigger"[^>]*><svg[^>]*><circle cx="12" cy="12" r="1"><\/circle><circle cx="19" cy="12"/,
	);
	assert.match(actions, /hx-post="\/c\/1\/pin"/);
	// A conversation the list does not have (a deleted thread) keeps the app name and offers nothing to do.
	// A shared conversation says so after its title: the family's mark on the reader's own, its owner's face on
	// another's.
	assert.doesNotMatch(snapshot, /thread-heading-shared/, "a private one says nothing");
	const mineShared = await html(
		ThreadHeader({ conversation: { ...groceries, shared: true, mine: true }, language: "fr" }),
	);
	assert.match(mineShared, /data-tooltip="Partagée avec la famille"/);
	assert.match(mineShared, /<span class="thread-heading-shared-label">Partagée<\/span>/);
	const theirs = await html(
		ThreadHeader({
			conversation: { ...groceries, shared: true, mine: false, owner: { email: "m@x", name: "Marie" } },
			language: "en",
		}),
	);
	assert.match(theirs, /data-tooltip="Shared by Marie"[\s\S]*class="thread-heading-face" aria-hidden="true">M</);
	assert.ok(theirs.indexOf("thread-heading-title") < theirs.indexOf("thread-heading-shared"));
	const gone = await html(ThreadHeader({ language: "en" }));
	assert.ok(gone.includes('data-document-title="Mamilou"><span class="thread-heading-title">Mamilou</span>'));
	assert.equal(ThreadActions({ language: "en" }), null);
});

test("a conversation's page names the parts its stream keeps current, by what each holds", async () => {
	const page = await html(
		ConversationPage({
			conversations: [],
			open: { id: 1 as ChatSummary["id"], view: view([]) },
			language: "en",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.match(page, /<div id="view" class="view" data-stream="\/c\/1\/stream" data-busy="false" data-empty="true">/);
	assert.match(page, /<script defer="" src="\/vendor\/idiomorph-ext\.min\.js\?v=test-build"><\/script>/);
	assert.match(page, /<div id="entries" data-live="entries"><div class="transcript" data-empty="true"><\/div><\/div>/);
	const parts = [...page.matchAll(/ data-live="([\w-]+)" data-etag="[\w-]{8}">/g)].map((match) => match[1]);
	assert.deepEqual(parts, ["sidebar", "title", "progress", "thread-actions", "composer", "live", "spend", "panel"]);
});

test("a long conversation's page opens on its last messages and answers, with the places of those before", async () => {
	const entries = Array.from({ length: 15 }, (_, index) => [user(`question ${index}`), assistant(`answer ${index}`)]);
	const open = { id: 1 as ChatSummary["id"], view: view(entries.flat()) };
	const page = await html(ConversationPage({ ...frame, labels: {}, open }));
	const [transcript = ""] = /<div class="transcript".*?<div id="live"/s.exec(page) ?? [];
	const places = [...transcript.matchAll(/<div id="(message|turn)-\d+" class="(own-message|turn)"><\/div>/g)];
	assert.deepEqual(
		places.map(([, kind, name]) => `${kind} ${name}`),
		Array.from({ length: 5 }, () => ["message own-message", "turn turn"]).flat(),
	);
	assert.equal(transcript.match(/ data-etag="/g)?.length, 20, "the stream knows the others are lacking: none is named");
	assert.doesNotMatch(transcript, /question 4|answer 4/);
	assert.match(transcript, /question 5.*answer 5.*question 14.*answer 14/s);
});

test("a page says what is around its view, the same on each page until the reader or the language changes, and its build", async () => {
	const around = {
		...frame,
		notes: { notes: [] } as never,
		conversations: [{ id: 1, title: "Groceries", ...MINE }] as ChatSummary[],
		viewer: { email: "me@localhost", name: "Me", pushKey: "key", connectors: [], modes: {}, owner: true, spend: 0 },
		documents: true,
		apps: true,
	} as const;
	const shellOf = (page: string) => /<body[^>]* data-shell="([\w-]{8})"/.exec(page)?.[1];
	const conversation = (changed: object) => ConversationPage({ ...around, labels: {}, ...changed });
	const home = await html(conversation({}));
	const shell = shellOf(home);
	assert.ok(shell !== undefined);
	const app = await html(AppPage({ ...around, path: "/apps/me/shopping", title: "Shopping", main: "" }));
	const open = await html(conversation({ open: { id: 1, view: view([user("Hi")]) }, theme: "dark" }));
	for (const page of [app, open]) {
		assert.equal(shellOf(page), shell);
	}
	const viewer = { ...around.viewer, name: "Alex" };
	for (const changed of [{ language: "fr" }, { viewer }, { apps: false }]) {
		assert.notEqual(shellOf(await html(conversation(changed))), shell, JSON.stringify(changed));
	}
	const updated = await html(conversation({ assetVersion: "next-build" }));
	assert.equal(shellOf(updated), shell);
	assert.match(home, /<body[^>]* data-build="test-build"/);
	assert.match(updated, /<body[^>]* data-build="next-build"/);
	// Every page the sidebar opens is one that takes the view's place.
	const pages = new RegExp(/ data-pages="([^"]+)"/.exec(home)?.[1] ?? "");
	const links = [...home.slice(home.indexOf("<aside"), home.indexOf("</aside>")).matchAll(/ href="(\/[^"]*)"/g)];
	assert.ok(links.length > 5);
	for (const [, path = ""] of links) {
		assert.ok(path === "/" || pages.test(path), path);
	}
});

test("a conversation with entries also focuses the composer", async () => {
	const page = await html(
		ConversationPage({
			conversations: [{ id: 1, title: "Hi", ...MINE }] as ChatSummary[],
			open: { id: 1 as ChatSummary["id"], view: view([user("hi"), assistant("Hello!")]) },
			language: "en",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.ok(page.includes('hx-post="/c/1/messages"'));
	assert.match(page, /<textarea[^>]*autofocus/);
});

test("the favicon and the sidebar mark share one icon, on the light theme's primary green", async () => {
	// One tile in both schemes: the green reads on light and dark chrome alike, as the PNGs rendered from it do.
	const svg = await readFile(new URL("../public/icon.svg", import.meta.url), "utf8");
	const theme = await readFile(new URL("../styles/theme.css", import.meta.url), "utf8");
	const primary = /--primary: (#[0-9a-f]{6});/.exec(theme)?.[1];
	assert.ok(primary);
	assert.doesNotMatch(svg, /prefers-color-scheme/);
	assert.match(svg, /<title>Mamilou<\/title>/);
	assert.ok(svg.includes(`<rect fill="${primary}" width="512" height="512" rx="128"/>`));
	const conversations = [{ id: 1, title: "Hi", ...MINE }] as ChatSummary[];
	const out = await html(
		Sidebar({
			conversations,
			active: 1 as ChatSummary["id"],
			language: "en",
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.match(out, /<img src="\/icon\.svg\?v=test-build" alt=""/);
});

test("the browser language selects French", () => {
	assert.equal(preferredLanguage("fr-FR,fr;q=0.9,en;q=0.8"), "fr");
	assert.equal(preferredLanguage("en;q=0.5,fr;q=0.9"), "fr");
	assert.equal(preferredLanguage("de-DE,en;q=0.5"), "en");
	assert.equal(preferredLanguage("fr;q=0"), "en");
});

test("the page renders the selected language and theme", async () => {
	const out = await html(
		ConversationPage({
			conversations: [{ id: 1, title: "Bonjour", ...MINE }] as ChatSummary[],
			open: { id: 1 as ChatSummary["id"], view: view([]) },
			language: "fr",
			theme: "dark",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.match(out, /<html lang="fr" data-theme="dark" class="dark">/);
	assert.match(out, /class="btn main-sidebar-toggle"[^>]*aria-label="Afficher la barre latérale"/);
	assert.match(out, /class="btn main-sidebar-toggle"[^>]*data-align="start"/);
	assert.match(out, /data-tooltip="Masquer la barre latérale"/);
	assert.ok(out.includes("Comment puis-je t’aider aujourd’hui ?"));
	assert.match(out, /<dialog id="settings-dialog"/);
	assert.match(out, /data-dialog-open="settings-dialog"/);
	assert.match(out, /href="\/app\.css\?v=test-build"/);
	assert.match(out, /rel="manifest" href="\/manifest\.webmanifest\?v=test-build" crossorigin="use-credentials"/);
	// The page's modules load from the versioned folder, after the deferred scripts they use, as module scripts do.
	assert.match(out, /<script type="module" src="\/app\/test-build\/main\.js"><\/script>/);
	assert.ok(out.indexOf("basecoat-toast.min.js") < out.indexOf("/app/test-build/main.js"));
	// The thread menus are Basecoat dropdowns, whose script is vendored like the others.
	assert.match(out, /<script defer="" src="\/vendor\/basecoat-dropdown-menu\.min\.js\?v=test-build"><\/script>/);
	assert.match(out, /rel="icon" href="\/icon\.svg\?v=test-build" type="image\/svg\+xml"/);
	assert.match(out, /rel="apple-touch-icon" href="\/icon-apple-180\.png\?v=test-build"/);
	// The browser chrome follows the palette too.
	assert.match(out, /name="theme-color" content="#151514" media="\(prefers-color-scheme: dark\)"/);
	assert.match(out, /name="theme-color" content="#fafaf9" media="\(prefers-color-scheme: light\)"/);
});

test("a cloud voice marks the page, which shows Read aloud with no voice on the device, and none leaves the page as it was", async () => {
	const conversations = [{ id: 1, title: "Time", ...MINE }] as ChatSummary[];
	const entries = [user("time?"), assistant("Noon.")];
	const page = (cloudVoice?: boolean) =>
		html(
			ConversationPage({
				conversations,
				open: { id: 1 as ChatSummary["id"], view: view(entries) },
				language: "en",
				theme: "system",
				labels: {},
				timeZone: "UTC",
				assetVersion: "test-build",
				cloudVoice,
			}),
		);
	const cloud = await page(true);
	assert.match(cloud, /<div id="view" class="view"[^>]* data-cloud-voice="">/);
	// Its Stop reading says why the voice stopped when nothing can take over, in the page's words.
	assert.match(
		cloud,
		/<button id="stop-reading"[^>]*data-failed-label="The voice didn&#39;t load\. Try again in a moment\."><svg/,
	);
	// The button is the same either way: the stylesheet shows it from the mark.
	const button = (out: string) => /<button class="btn"[^>]* id="answer-\d+-read".*?<\/button>/s.exec(out)?.[0];
	assert.ok(button(cloud));
	for (const out of [await page(false), await page(undefined)]) {
		assert.match(out, /<html lang="en" data-theme="system">/);
		assert.ok(!out.includes("data-cloud-voice"));
		assert.equal(button(out), button(cloud));
	}
});

test("a branch's header says so after its title, and links to its source while the reader reads it", async () => {
	const base = { id: 1, title: "Trip", ...MINE } as ChatSummary;
	const from = (title: string) => ({ id: 3 as ChatSummary["id"], title });
	const linked = await html(
		ThreadHeader({ conversation: { ...base, branch: { from: from("<i>Plan</i>") } }, language: "en" }),
	);
	assert.match(
		linked,
		/<a class="thread-heading-branch" href="\/c\/3" aria-label="Branched from &lt;i&gt;Plan&lt;\/i&gt;" data-tooltip="Branched from &lt;i&gt;Plan&lt;\/i&gt;"[^>]*><svg[\s\S]*?<span class="thread-heading-branch-label">Branch<\/span><\/a>/,
	);
	assert.ok(linked.indexOf("thread-heading-title") < linked.indexOf("thread-heading-branch"));
	const french = await html(
		ThreadHeader({ conversation: { ...base, branch: { from: from("Plan") } }, language: "fr" }),
	);
	assert.match(french, /aria-label="Branche de « Plan »"[\s\S]*>Branche<\/span>/);
	// Its source deleted, or not the reader's to read: the chip says only that it is a branch.
	const alone = await html(ThreadHeader({ conversation: { ...base, branch: {} }, language: "en" }));
	assert.match(alone, /<span class="thread-heading-branch"><svg[\s\S]*?>Branch<\/span><\/span>/);
	assert.ok(!alone.includes('href="/c/'));
	assert.ok(!(await html(ThreadHeader({ conversation: base, language: "en" }))).includes("thread-heading-branch"));
});

test("every dialog that asks before it does something has a Cancel that closes it", async () => {
	const page = await html(
		ConversationPage({
			conversations: [chat(1, "Hi")],
			open: { id: 1 as ChatSummary["id"], view: view([user("hi"), assistant("Hello!")]) },
			language: "en",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	const asking = [...page.matchAll(/<dialog id="([\w-]+)"[\s\S]*?<\/dialog>/g)].filter(([dialog]) =>
		dialog.includes("<footer>"),
	);
	assert.deepEqual(asking.map(([, id]) => id).sort(), [
		"confirm-dialog",
		"delete-dialog",
		"project-delete-dialog",
		"project-dialog",
		"rename-dialog",
	]);
	for (const [dialog, id] of asking) {
		assert.match(dialog, /<footer>.*<button class="btn"[^>]* type="button" data-dialog-close="[^"]*">Cancel</, id);
	}
});

test("the page has one polite live region and a jump-to-latest pill, hidden until the reader scrolls up", async () => {
	const page = await html(
		ConversationPage({
			conversations: [chat(1, "Hi")],
			open: { id: 1 as ChatSummary["id"], view: view([user("hi"), assistant("Hello!")]) },
			language: "fr",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.equal(page.match(/aria-live=/g)?.length, 1);
	assert.match(page, /<div id="announcer" class="sr-only" role="status" aria-live="polite" aria-atomic="true">/);
	assert.match(
		page,
		/<button id="jump-latest"[^>]*hidden="">.*?<span class="jump-latest-label">Aller au dernier message<\/span><\/button>/,
	);
	assert.match(page, /<dialog id="rename-dialog"/);
	assert.match(page, /<dialog id="delete-dialog"/);
	// The header's actions are the thread's menu.
	assert.match(page, /id="header-thread-trigger"[^>]*aria-label="Actions"/);
});

test("an installed app has the app's name on the home screen and a service worker for the offline page", async () => {
	const out = await html(
		ConversationPage({
			conversations: [{ id: 1, title: "Groceries", ...MINE }] as ChatSummary[],
			open: { id: 1 as ChatSummary["id"], view: view([user("hi")]) },
			language: "en",
			theme: "system",
			labels: {},
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	// The conversation's title is the tab's, never the home screen's.
	assert.ok(out.includes("<title>Groceries · Mamilou</title>"));
	assert.match(out, /name="apple-mobile-web-app-title" content="Mamilou"/);
	assert.match(out, /name="mobile-web-app-capable" content="yes"/);
	assert.match(out, /<body[^>]*data-service-worker="\/sw\.js\?v=test-build"/);
});

test("the offline page follows the preferences and loads only versioned files of the app, which the worker caches", async () => {
	const out = await html(OfflinePage({ language: "fr", theme: "dark", assetVersion: "test-build" }));
	assert.match(out, /^<html lang="fr" data-theme="dark" class="dark">/);
	assert.ok(out.includes("Impossible de joindre Mamilou"));
	assert.ok(out.includes(">Réessayer</button>"));
	const files = [...out.matchAll(/(?:href|src)="([^"]+)"/g)].map((match) => match[1]);
	assert.deepEqual(files, [
		"/icon.svg?v=test-build",
		"/app.css?v=test-build",
		"/theme.js?v=test-build",
		"/offline.js?v=test-build",
		"/icon.svg?v=test-build",
	]);
});
