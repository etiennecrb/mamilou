// The sidebar: its threads in groups, their menus and dialogs, its projects, its foot, and the search it opens.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatSummary } from "../src/extensions/conversations/chat-list.ts";
import { initialNotes } from "../src/extensions/notes/note-model.ts";
import { t } from "../src/i18n.ts";
import { SearchDialog, SearchResultsList } from "../src/ui/search.tsx";
import { SettingsDialog } from "../src/ui/settings.tsx";
import { Sidebar, ThreadList } from "../src/ui/sidebar.tsx";
import { ThreadDialogs } from "../src/ui/thread-dialogs.tsx";
import { chat, DAY, html, MINE, NOW } from "./render-fixture.ts";

test("the sidebar lists conversations and marks the active one", async () => {
	const conversations = [
		{ id: 1, title: "Groceries", ...MINE },
		{ id: 2, title: "Trip planning", ...MINE },
	] as ChatSummary[];
	const out = await html(
		Sidebar({
			conversations,
			active: 2 as ChatSummary["id"],
			language: "en",
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.match(out, /href="\/"[^>]*data-tooltip="New chat \(Cmd\/Ctrl\+N\)"/);
	assert.match(out, /data-new-chat/);
	assert.match(out, /class="kbd ms-auto" data-shortcut/);
	assert.match(out, /aria-keyshortcuts="Meta\+N Control\+N"/);
	assert.match(out, /data-tooltip="Hide sidebar"/);
	assert.match(out, /href="\/c\/1"/);
	assert.ok(out.includes("Mamilou"));
	assert.ok(out.includes("Groceries"));
	assert.match(out, /<span>Search<\/span><kbd class="kbd ms-auto" data-search-shortcut="true">/);
	assert.match(out, /href="\/c\/2" aria-current="page"/);
	assert.match(out, /<nav aria-label="Conversations and notes">/);
	assert.ok(!out.includes('role="tablist"'), "no tabs: the notes have a page of their own");
	// The pages are rows under the search, before the list; Settings is at the foot, past a border, and the header has
	// only the button that hides the sidebar.
	assert.match(out, /<\/header><section class="scrollbar gap-0"><ul class="sidebar-pages"><li><a href="\/notes">/);
	assert.match(
		out,
		/Mamilou<\/span><button class="btn ms-auto"[^>]*data-sidebar-toggle="true" data-keep-mobile-sidebar-open="true"/,
		"only the page's toggle closes a phone's sidebar, or it would open again",
	);
	assert.match(
		out,
		/<footer class="[^"]*border-t[^"]*"><button id="person" class="person" type="button" data-dialog-open="settings-dialog"/,
	);
	assert.doesNotMatch(out, /<footer.*data-tooltip/s, "no tooltip, which would widen the sidebar");
	// Preferences live in the dialog, not in the sidebar.
	assert.ok(!out.includes("data-theme-set"));
});

test("the sidebar follows the selected language", async () => {
	const conversations = [{ id: 1, title: "Courses", ...MINE }] as ChatSummary[];
	const out = await html(
		Sidebar({
			conversations,
			active: 1 as ChatSummary["id"],
			language: "fr",
			timeZone: "UTC",
			assetVersion: "test-build",
		}),
	);
	assert.ok(out.includes("Nouveau"));
	assert.match(out, /<span>Rechercher<\/span><kbd/);
	assert.ok(out.includes("Préférences"));
});

test("someone else's shared conversation shows their picture or initial, and its menu has nothing only its owner does", async () => {
	const marie = { mine: false, shared: true, owner: { email: "marie@localhost", name: "Marie" } };
	const sha = "b".repeat(64);
	const paul = { mine: false, shared: true, owner: { email: "paul@localhost", name: "Paul", picture: sha } };
	const conversations = [
		chat(1, "Groceries", { shared: true, lastMessageAt: NOW }),
		chat(2, "Weekend", { ...marie, lastMessageAt: NOW - 1 }),
		chat(3, "Taxes", { lastMessageAt: NOW - 2 }),
		chat(4, "Holidays", { ...paul, lastMessageAt: NOW - 3 }),
		chat(5, "Kitchen tiles", {
			shared: true,
			project: { id: 7, title: "Home", family: true },
			lastMessageAt: NOW - 4,
		}),
	];
	const out = await html(ThreadList({ conversations, language: "en", timeZone: "UTC", now: NOW }));
	assert.match(
		out,
		/<span>Groceries<\/span><span class="thread-whose" role="img" aria-label="Shared with the family">/,
		"the reader's own shared conversation has the family's mark",
	);
	assert.match(
		out,
		/<span>Kitchen tiles<\/span><span class="thread-whose" role="img" aria-label="Shared with the family">/,
		"so has the reader's own in a family project, which the list shows with no project",
	);
	assert.match(
		out,
		/<span>Weekend<\/span><span class="thread-whose" role="img" aria-label="Shared by Marie">M<\/span>/,
	);
	assert.match(
		out,
		new RegExp(
			`<span>Holidays</span><img class="thread-whose object-cover" src="/pictures/${sha}" alt="Shared by Paul"/>`,
		),
	);
	assert.match(out, /<span>Taxes<\/span><\/a>/, "a private one has no mark");
	assert.match(out, /hx-post="\/c\/1\/unshare"[^>]*hx-confirm="Make “Groceries” private\?/);
	assert.match(out, /hx-post="\/c\/3\/share"[^>]*hx-confirm="Share “Taxes” with the family\?/);
	assert.match(out, /data-confirm-variant="primary"/, "sharing is not a destructive red");
	assert.doesNotMatch(out, /\/c\/2\/(share|unshare|delete|project)|data-project-pick="2"/);
	assert.match(out, /hx-post="\/c\/2\/pin"/, "starring is anyone's");
	assert.match(out, /data-rename="\/c\/2\/rename"/, "and so is renaming");
});

test("the sidebar's foot says who is signed in and is one button that opens Settings, where they change their name and picture and sign out", async () => {
	const viewer = { email: "marie@example.org", name: "Marie", signOut: "/cdn-cgi/access/logout" };
	const out = await html(
		Sidebar({ conversations: [], viewer, language: "fr", timeZone: "UTC", assetVersion: "test-build" }),
	);
	// Her picture, name, address and the gear are one button, named Settings and described by who is signed in: a tap
	// anywhere on it opens Settings, and nothing else in the sidebar does.
	assert.match(
		out,
		/<footer[^>]*><button id="person" class="person" type="button" data-dialog-open="settings-dialog" aria-haspopup="dialog" aria-label="Préférences" aria-describedby="person-signed-in" data-keep-mobile-sidebar-open="true"><span class="person-mark" aria-hidden="true">M<\/span><span id="person-signed-in" class="sr-only">Session de Marie, marie@example.org<\/span><span class="person-names" aria-hidden="true"><span class="person-name">Marie<\/span><span class="person-email">marie@example.org<\/span><\/span><span class="person-gear"><svg[^>]*>.*?<\/svg><\/span><\/button><\/footer>/,
	);
	assert.equal(out.match(/data-dialog-open="settings-dialog"/g)?.length, 1);
	assert.doesNotMatch(out, /<footer.*data-tooltip/s);
	const settings = await html(SettingsDialog({ language: "en", theme: "system", viewer }));
	// Her picture's row says her name and address.
	assert.match(
		settings,
		/<p class="truncate text-sm font-medium">Marie<\/p><p class="truncate text-xs text-muted-foreground" data-signed-in-email="true">marie@example.org<\/p>/,
	);
	assert.match(settings, /hx-post="\/settings\/name" hx-target="#settings-picture" hx-swap="outerHTML"/);
	// No picture yet: her initial, a button to add one, and nothing to remove.
	assert.match(
		settings,
		/<div id="settings-picture" class="settings-row"><span class="person-mark size-12 text-lg" aria-hidden="true">M<\/span>/,
	);
	assert.match(
		settings,
		/hx-post="\/settings\/picture" hx-encoding="multipart\/form-data" hx-target="#settings-picture"/,
	);
	assert.match(settings, /<input type="file" name="picture" accept="image\/\*" hidden="" data-picture-input="true"\/>/);
	assert.match(settings, /data-picture-pick="true">Add a picture<\/button>/);
	assert.doesNotMatch(settings, /\/settings\/picture\/remove/);
	assert.match(
		settings,
		/<p id="settings-picture-refusal"[^>]* role="alert" data-unreadable="This picture can(&#39;|')t be read[^"]*" hidden=""><\/p>/,
	);
	// Her name is a field of its own row, labelled, outside the picture's, which a change replaces.
	assert.match(
		settings,
		/<label class="settings-row-label" for="settings-name">Your name<\/label><p class="settings-row-hint" id="settings-name-hint">What the family sees/,
	);
	assert.match(
		settings,
		/<input id="settings-name" class="input min-w-0 flex-1" type="text" name="name" value="Marie" maxlength="\d+" aria-describedby="settings-name-hint" autocomplete="name"\/>/,
	);
	assert.match(settings, /<\/div><form class="settings-row" hx-post="\/settings\/name"/);
	// Signing out is a row of its own card, a link with its chevron.
	assert.match(
		settings,
		/<a class="settings-row settings-row-link" href="\/cdn-cgi\/access\/logout">.*?<span class="settings-row-label">Sign out<\/span><span class="settings-row-hint">On a shared device/,
	);
	const local = await html(
		SettingsDialog({ language: "en", theme: "system", viewer: { ...viewer, signOut: undefined } }),
	);
	assert.doesNotMatch(local, /Sign out/, "without Access there is nothing to sign out of");

	// With a picture, it is in place of her initial, at the foot and in Settings, which offers to change or remove it.
	const sha = "a".repeat(64);
	const pictured = { ...viewer, picture: sha };
	const foot = await html(
		Sidebar({ conversations: [], viewer: pictured, language: "en", timeZone: "UTC", assetVersion: "test-build" }),
	);
	assert.match(
		foot,
		new RegExp(
			`<button id="person" class="person"[^>]*><img class="person-mark object-cover" src="/pictures/${sha}" alt=""/>`,
		),
	);
	const withPicture = await html(SettingsDialog({ language: "en", theme: "system", viewer: pictured }));
	assert.match(
		withPicture,
		new RegExp(`<img class="person-mark size-12 text-lg object-cover" src="/pictures/${sha}" alt=""/>`),
	);
	assert.match(withPicture, /data-picture-pick="true">Change picture<\/button>/);
	assert.match(
		withPicture,
		/hx-post="\/settings\/picture\/remove" hx-target="#settings-picture" hx-swap="outerHTML" data-refusal="settings-picture-refusal">Remove<\/button>/,
	);
});

test("the sidebar groups threads: starred, then by day for two weeks, then older; archived ones wait for a search", async () => {
	const conversations = [
		chat(9, "Starred one", { pinned: true, lastMessageAt: NOW - 40 * DAY }),
		chat(8, "This morning", { lastMessageAt: NOW - 6 * 60 * 60 * 1000 }),
		chat(6, "Last night", { lastMessageAt: NOW - 20 * 60 * 60 * 1000 }),
		chat(5, "Monday", { lastMessageAt: NOW - 4 * DAY }),
		chat(4, "Two weeks ago", { lastMessageAt: NOW - 14 * DAY }),
		chat(3, "Fifteen days ago", { lastMessageAt: NOW - 15 * DAY }),
		chat(2, "Long ago", { lastMessageAt: NOW - 90 * DAY }),
		chat(1, "Put away", { archived: true, lastMessageAt: NOW - 2 * DAY }),
	];
	const out = await html(
		ThreadList({ conversations, active: 8 as ChatSummary["id"], language: "en", timeZone: "UTC", now: NOW }),
	);
	const headings = [...out.matchAll(/<h3[^>]*>([^<]+)<\/h3>/g)].map((match) => match[1]);
	assert.deepEqual(headings, [
		"Starred",
		"Today",
		"Yesterday",
		"Wednesday 21 October",
		"Monday 19 October",
		"Friday 9 October",
		"Older",
	]);
	const rows = [...out.matchAll(/<span>([^<]+)<\/span><\/a>/g)].map((match) => match[1]);
	assert.deepEqual(rows, [
		"Projects",
		"Starred one",
		"This morning",
		"Last night",
		"Put away",
		"Monday",
		"Two weeks ago",
		"Fifteen days ago",
		"Long ago",
	]);
	assert.match(out, /href="\/c\/8" aria-current="page"/);
	// An archived thread sits in its day's group, hidden like the group it is alone in, with nothing saying it is
	// archived: app/sidebar.js shows both while a search matches it.
	assert.match(
		out,
		/<div class="thread-group" hidden=""><h3[^>]*>Wednesday 21 October<\/h3><ul><li data-thread="true" data-archived="true" hidden="">/,
	);
	assert.ok(!out.includes("Archived"));
	// With no project yet, the Projects page's row is a link, with nothing to unfold. A project is made from that page,
	// not from the sidebar, where a + beside the row was too easily tapped.
	assert.match(
		out,
		/<div class="thread-list px-2 pb-2"><ul><li><a href="\/projects"><svg[^>]*>.*?<\/svg><span>Projects<\/span><\/a><\/li><\/ul>/,
	);
	assert.doesNotMatch(out, /data-new-project/);
	assert.doesNotMatch(out, /projects-fold/);
	// The archived row, its group, and Show more, with fewer than ten threads to show.
	assert.equal(out.match(/hidden=""/g)?.length, 3);
	assert.match(out, /<li data-more-row="true" hidden=""><button class="thread-more" type="button" data-more="threads"/);

	// Each row has its menu, which offers what the thread's state allows, and which holding the row's link opens on a
	// touch screen (app/sidebar.js).
	assert.equal(out.match(/<a href="\/c\/\d+"[^>]*data-hold="true">/g)?.length, conversations.length);
	assert.match(out, /aria-label="Actions for Starred one"/);
	assert.ok(out.includes('hx-post="/c/9/unpin" hx-target="#threads"'));
	assert.match(out, /hx-post="\/c\/8\/pin" hx-target="#threads"><svg[^>]*>.*?<\/svg>Star<\/button>/);
	assert.ok(out.includes('hx-post="/c/8/archive" hx-target="#threads"'));
	assert.ok(out.includes('hx-post="/c/1/unarchive" hx-target="#threads"'));
	assert.ok(!out.includes('hx-post="/c/1/pin"'), "an archived thread is unarchived, not starred");
	assert.ok(out.includes('data-rename="/c/8/rename" data-title="This morning"'));
	assert.ok(out.includes('data-delete="/c/8/delete" data-title="This morning"'));
	assert.ok(out.includes("data-keep-mobile-sidebar-open"));
});

test("the sidebar shows ten threads after the starred ones, the open one always, and Show more for the rest", async () => {
	const notes = initialNotes();
	const you = notes.notes[0];
	assert.ok(you !== undefined);
	notes.notes.push({ ...you, id: 7, special: undefined, title: "Andalousie", project: true });
	const conversations = [
		chat(99, "Starred", { pinned: true, lastMessageAt: NOW - 40 * DAY }),
		...Array.from({ length: 14 }, (_, index) =>
			chat(20 + index, `Thread ${index + 1}`, {
				lastMessageAt: NOW - index * 60 * 60 * 1000,
				project: index < 5 ? { id: 7, title: "Andalousie" } : undefined,
			}),
		),
	];
	// The open one is the fourteenth of the day's threads: it shows, past the ten. A project's conversations are among
	// them, and the project's row does not count.
	const out = await html(
		ThreadList({ conversations, notes, active: 33 as ChatSummary["id"], language: "en", timeZone: "UTC", now: NOW }),
	);
	const shown = [...out.matchAll(/<li data-thread="true"[^>]*>\s*<a href="\/c\/(\d+)"/g)]
		.filter((match) => !match[0].includes('hidden=""'))
		.map((match) => match[1]);
	assert.deepEqual(shown, ["99", "20", "21", "22", "23", "24", "25", "26", "27", "28", "29", "33"]);
	assert.match(
		out,
		/<li data-more-row="true"><button class="thread-more" type="button" data-more="threads" data-shown="10"/,
	);
	assert.equal(out.match(/data-more=/g)?.length, 1, "one Show more, the list's");
});

test("a project's row in the sidebar is a link to its page with its menu, and no conversation under it", async () => {
	const notes = initialNotes();
	const you = notes.notes[0];
	assert.ok(you !== undefined);
	notes.notes.push({ ...you, id: 7, special: undefined, title: "Andalousie", project: true });
	const conversations = [
		chat(20, "In the project", { lastMessageAt: NOW, project: { id: 7, title: "Andalousie" } }),
		chat(21, "Elsewhere", { lastMessageAt: NOW }),
		chat(22, "Put away", { lastMessageAt: NOW, archived: true, project: { id: 7, title: "Andalousie" } }),
	];
	const list = (props: { active?: number; projectOpen?: number; projectIn?: number }) =>
		html(
			ThreadList({
				conversations,
				notes,
				active: props.active as ChatSummary["id"] | undefined,
				projectOpen: props.projectOpen,
				projectIn: props.projectIn,
				language: "en",
				timeZone: "UTC",
				now: NOW,
			}),
		);
	const row = /<details id="projects-fold" class="project-fold"[^>]*>.*?<ul>(.*?)<\/ul><\/details>/s;

	// Elsewhere, the Projects fold starts closed, and the row is the project's name, a link held to open its menu: a
	// new conversation in it, archive, and delete, which asks first. Its conversations are in the list below only.
	const home = await list({});
	assert.match(home, /<details id="projects-fold" class="project-fold">/);
	const project = row.exec(home)?.[1] ?? "";
	assert.match(
		project,
		/^<li><a href="\/projects\/7" title="Andalousie" data-hold="true"><svg[^>]*>.*?<\/svg><span>Andalousie<\/span><\/a><div class="dropdown-menu thread-menu"/,
	);
	assert.match(project, /<a role="menuitem" href="\/projects\/7\/new">.*?New conversation<\/a>/);
	assert.match(project, /hx-post="\/projects\/7\/archive" hx-target="#threads"/);
	assert.match(project, /data-project-delete="7" data-title="Andalousie"/);
	assert.doesNotMatch(project, /href="\/c\/|data-more|data-thread/);
	assert.equal(home.match(/<a href="\/c\/20"/g)?.length, 1);
	// The Projects page's row has no menu to open.
	assert.match(home, /<a class="project-fold-name" href="\/projects">/);

	// On its page, the fold is open and its row lit as the open page's.
	const page = await list({ projectOpen: 7 });
	assert.match(page, /<details id="projects-fold" class="project-fold" open="">/);
	assert.match(page, /<a href="\/projects\/7" aria-current="page" title="Andalousie"/);

	// In one of its conversations, the fold is open, and the row only marked: the conversation's row is the lit one.
	const inside = await list({ active: 20 });
	assert.match(inside, /<details id="projects-fold" class="project-fold" open="">/);
	assert.match(inside, /<a href="\/projects\/7" aria-current="true" title="Andalousie"/);
	assert.match(inside, /<a href="\/c\/20" aria-current="page"/);

	// On its draft page, where a new conversation starts in it, the same: the fold open and the row marked.
	const draft = await list({ projectIn: 7 });
	assert.match(draft, /<details id="projects-fold" class="project-fold" open="">/);
	assert.match(draft, /<a href="\/projects\/7" aria-current="true" title="Andalousie"/);

	// In a conversation in no project, or an archived one, which the list does not show either, it is neither.
	for (const active of [21, 22]) {
		const outside = await list({ active });
		assert.match(outside, /<details id="projects-fold" class="project-fold">/);
		assert.match(outside, /<a href="\/projects\/7" title="Andalousie"/);
	}
});

test("a running thread's row shows a spinner in its menu button's place", async () => {
	const out = await html(
		ThreadList({
			conversations: [
				chat(2, "Occupée", { running: true, lastMessageAt: NOW }),
				chat(1, "Calme", { lastMessageAt: NOW }),
			],
			language: "fr",
			timeZone: "UTC",
			now: NOW,
		}),
	);
	assert.match(
		out,
		/<span>Occupée<\/span><\/a><span class="thread-spinner" role="img" aria-label="En cours"><svg[^>]*>.*?<\/svg><\/span><div class="dropdown-menu thread-menu" id="thread-\d+-dropdown"/s,
	);
	assert.equal(out.match(/thread-spinner/g)?.length, 1, "an idle thread has no spinner");
});

test("a thread whose question waits for an answer leads the list under Waiting for you, with a dot in its menu button's place", async () => {
	const out = await html(
		ThreadList({
			conversations: [
				chat(2, "Une question", { waiting: true, lastMessageAt: NOW }),
				chat(1, "Calme", { lastMessageAt: NOW }),
			],
			language: "fr",
			timeZone: "UTC",
			now: NOW,
		}),
	);
	assert.match(
		out,
		/<span>Une question<\/span><\/a><span class="thread-waiting" role="img" aria-label="Attend ta réponse"><\/span><div class="dropdown-menu thread-menu"/,
	);
	assert.equal(out.match(/thread-waiting/g)?.length, 1, "a thread that waits on nothing has no dot");
	assert.ok(!out.includes("thread-spinner"));
	const waiting = out.indexOf(">Attendent ta réponse</h3>");
	assert.ok(
		waiting !== -1 &&
			waiting < out.indexOf("Une question") &&
			out.indexOf("Une question") < out.indexOf(">Aujourd’hui</h3>"),
	);
	assert.ok(out.indexOf(">Aujourd’hui</h3>") < out.indexOf("Calme"));
});

test("the day groups follow the time zone and the interface language", async () => {
	// 23:30 in Paris is already the next day there, but not in UTC.
	const late = Date.UTC(2026, 9, 21, 22, 30);
	const conversations = [chat(1, "Tard", { lastMessageAt: late })];
	const paris = await html(ThreadList({ conversations, language: "fr", timeZone: "Europe/Paris", now: NOW }));
	assert.ok(paris.includes(">Hier</h3>"));
	const utc = await html(ThreadList({ conversations, language: "fr", timeZone: "UTC", now: NOW }));
	assert.ok(utc.includes(">Mercredi 21 octobre</h3>"));
	const starred = await html(
		ThreadList({
			conversations: [
				chat(2, "Favorite", { pinned: true, lastMessageAt: NOW }),
				chat(3, "Rangée", { archived: true, lastMessageAt: NOW }),
			],
			language: "fr",
			timeZone: "UTC",
			now: NOW,
		}),
	);
	assert.ok(starred.includes(">Favoris</h3>"));
	assert.ok(starred.includes("Retirer des favoris"));
	assert.ok(starred.includes("Désarchiver"));
	assert.ok(starred.includes('aria-label="Actions pour Favorite"'));
});

test("thread titles are escaped in the menu's data, and the sidebar's Search opens the search with its keys", async () => {
	const out = await html(
		Sidebar({ conversations: [chat(1, '"><b>x</b>')], language: "en", timeZone: "UTC", assetVersion: "test-build" }),
	);
	assert.ok(!out.includes("<b>"));
	assert.ok(out.includes('data-title="&quot;&gt;&lt;b&gt;x&lt;/b&gt;"'));
	assert.match(
		out,
		/<button type="button" class="sidebar-search mt-2" data-search-open="true" aria-haspopup="dialog" aria-controls="search-dialog" aria-keyshortcuts="Meta\+K Control\+K \/">.*?<span>Search<\/span><kbd class="kbd ms-auto" data-search-shortcut="true">Ctrl K<\/kbd><\/button>/,
	);
	assert.ok(!out.includes("<input"), "no second search box in the sidebar");
});

test("the search's dialog asks for results as the input changes, and keeps the focus in it", async () => {
	const out = await html(SearchDialog({ language: "fr" }));
	assert.match(out, /<dialog id="search-dialog" class="dialog search-dialog" aria-labelledby="search-title">/);
	assert.match(out, /<h2 id="search-title" class="sr-only">Rechercher dans Mamilou<\/h2>/);
	assert.match(
		out,
		/<input id="search-input" class="search-field" type="text" name="q" role="combobox" aria-expanded="true" aria-controls="search-results"[^>]*placeholder="Rechercher des conversations, des notes et plus"[^>]*hx-get="\/search" hx-trigger="input delay:150ms, search-open" hx-target="#search-results" hx-swap="innerHTML" hx-sync="this:replace"/,
	);
	assert.match(out, /<div id="search-results" class="search-results" role="listbox"/);
	assert.match(out, /aria-label="Fermer"/);
});

test("the search's results are grouped under headings, each with its icon, title and line of context", async () => {
	const results = {
		query: "lis",
		recent: false,
		groups: [
			{
				group: "conversations" as const,
				results: [
					{
						key: "c3",
						icon: "conversation" as const,
						title: "Trip <b>plans</b>",
						href: "/c/3",
						snippet: "…flights to Lisbon…",
						project: "Holidays",
						at: Date.UTC(2026, 10, 13, 12),
						archived: true,
					},
				],
			},
			{ group: "notes" as const, results: [] },
			{
				group: "actions" as const,
				results: [{ key: "dark", icon: "dark" as const, title: "Dark theme", action: "theme-dark" as const }],
			},
		],
	};
	const out = await html(SearchResultsList({ results, language: "en", timeZone: "UTC" }));
	assert.match(out, /^<div class="search-groups" data-query="lis">/);
	assert.ok(!out.includes("<b>"), "a title is text");
	assert.match(
		out,
		/<h3 id="search-group-conversations" class="search-heading" role="presentation">Conversations<\/h3><a id="search-result-c3" class="search-result" role="option" aria-selected="false" tabindex="-1" href="\/c\/3"><span class="search-result-icon"><svg[\s\S]*?<\/svg><\/span><span class="search-result-text"><span class="search-result-title">Trip &lt;b&gt;plans&lt;\/b&gt;<\/span><span class="search-result-context">Archived · …flights to Lisbon… · Holidays · 13 Nov 2026<\/span>/,
	);
	assert.ok(!out.includes("search-group-notes"), "an empty group has no heading");
	assert.match(
		out,
		/<button type="button" id="search-result-dark" class="search-result" role="option"[^>]*data-search-action="theme-dark">/,
	);

	const nothing = await html(
		SearchResultsList({ results: { query: "zz", recent: false, groups: [] }, language: "fr", timeZone: "UTC" }),
	);
	assert.match(nothing, /<p class="search-empty" role="status">Rien ne correspond<\/p>/);
	const recent = await html(
		SearchResultsList({ results: { ...results, query: "", recent: true }, language: "fr", timeZone: "UTC" }),
	);
	assert.match(recent, /Conversations récentes/);
});

test("rename and delete each have one dialog, and delete says it cannot be undone", async () => {
	const out = await html(ThreadDialogs({ projects: [], language: "fr" }));
	assert.match(out, /<dialog id="rename-dialog" class="dialog"/);
	assert.match(out, /<form id="rename-form"[^>]*><input[^>]*name="title"[^>]*required/);
	assert.ok(out.includes("Renommer la conversation"));
	assert.match(out, /<dialog id="delete-dialog" class="dialog" role="alertdialog"/);
	assert.ok(out.includes("Cette action est irréversible."));
	assert.match(out, /data-variant="destructive" type="button" data-delete-confirm="true">Supprimer<\/button>/);
});

test("a branch's row starts with its mark, and deleting a thread names the branches made from it, which stay", async () => {
	const conversations = [
		{ id: 1, title: "Trip", ...MINE, notes: [], branches: 2 },
		{ id: 2, title: "Trip by bike", ...MINE, notes: [], branch: { from: { id: 1, title: "Trip" } } },
		{ id: 3, title: "Dinner", ...MINE, notes: [], branches: 1 },
	] as unknown as ChatSummary[];
	const out = await html(Sidebar({ conversations, language: "fr", timeZone: "UTC", assetVersion: "test-build" }));
	assert.match(
		out,
		/<span class="thread-branch" role="img" aria-label="Branche"><svg[^>]*>.*?<\/svg><\/span><span>Trip by bike<\/span>/,
	);
	assert.equal(out.match(/class="thread-branch"/g)?.length, 1, "only the branch has the mark");
	assert.match(
		out,
		/data-delete="\/c\/1\/delete" data-title="Trip" data-keeps="Les 2 branches créées à partir d’elle restent entières\."/,
	);
	assert.match(
		out,
		/data-delete="\/c\/3\/delete" data-title="Dinner" data-keeps="La branche créée à partir d’elle reste entière\."/,
	);
	assert.ok(!/data-delete="\/c\/2\/delete"[^>]*data-keeps/.test(out), "a branch with none says nothing");
});

test("the sidebar links the Notes page, and deleting a thread names the notes it changed, which stay", async () => {
	const conversations = [
		{ id: 1, title: "Groceries", ...MINE, notes: [] },
		{ id: 2, title: "About me", ...MINE, notes: ["Family", "Films"] },
	] as unknown as ChatSummary[];
	const out = await html(
		Sidebar({ conversations, pageOpen: "notes", language: "en", timeZone: "UTC", assetVersion: "test-build" }),
	);
	// The Notes page is a row under the search, marked while it is open: no tab, and no note listed. Without a sandbox
	// there are no documents, and no row for them.
	assert.match(out, /<a href="\/notes" aria-current="page"><svg[^>]*>.*?<\/svg><span>Notes<\/span><\/a>/);
	assert.ok(!out.includes('href="/library"'));
	assert.match(
		out,
		/<button id="person" class="person" [^>]*data-dialog-open="settings-dialog"[^>]*aria-label="Settings"/,
	);
	const documents = await html(
		Sidebar({
			conversations,
			documents: true,
			pageOpen: "documents",
			language: "fr",
			timeZone: "UTC",
			assetVersion: "x",
		}),
	);
	assert.match(documents, /href="\/library" aria-current="page"><svg[^>]*>.*?<\/svg><span>Documents<\/span><\/a>/);
	assert.ok(!out.includes("data-sidebar-tab"));
	assert.ok(!out.includes('href="/notes/'));
	// One New, the conversations': Mamilou starts the notes. One way into the search, which finds the notes too.
	assert.ok(!out.includes("new-note-dialog"));
	assert.equal(out.match(/<\/svg>New<kbd class="kbd ms-auto" data-shortcut="true">⌘N<\/kbd>/g)?.length, 1);
	assert.equal(out.match(/data-search-open/g)?.length, 1);
	assert.match(
		out,
		/data-delete="\/c\/2\/delete" data-title="About me" data-keeps="The notes it changed stay as they are: Family, Films\."/,
	);
	assert.ok(!/data-delete="\/c\/1\/delete"[^>]*data-keeps/.test(out), "a thread that changed no note says nothing");
	const dialogs = await html(ThreadDialogs({ projects: [], language: "fr" }));
	assert.match(dialogs, /<p class="mt-2 text-sm text-muted-foreground" data-delete-keeps="true" hidden=""><\/p>/);
	assert.equal(
		t("fr", "deleteThreadKeepsNotes", { names: "Famille" }),
		"Les notes qu’elle a modifiées restent telles quelles : Famille.",
	);
});
