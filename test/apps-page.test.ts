// The Apps page: the viewer's own apps, then the family's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AppDeleteDialog, AppsView } from "../src/ui/apps.tsx";
import { html } from "./render-fixture.ts";

test("the Apps page shows the viewer's own apps, each shared or theirs alone, then the family's with who made each", async () => {
	const shopping = {
		app: "family/shopping",
		owner: "family",
		description: "The shopping list: what to buy, ticked once bought.",
		roles: ["owner"],
		page: "https://apps.example/family/shopping",
		own: true as const,
	};
	const recipes = { app: "family/recipes", owner: "family", description: "", roles: ["owner"], own: true as const };
	const chores = { app: "zoe-4k2/chores", owner: "zoe-4k2", description: "Who does what.", roles: [] };
	const diary = { app: "me-7p1/diary", owner: "me-7p1", description: "My days.", roles: [], own: true as const };
	const budget = {
		app: "me-7p1/budget",
		owner: "me-7p1",
		description: "",
		roles: ["owner", "member"],
		own: true as const,
	};
	const garden = {
		app: "me-7p1/garden",
		owner: "me-7p1",
		description: "",
		roles: [],
		own: true as const,
		shared: true as const,
	};
	const films = { app: "marie/films", owner: "marie", description: "Films to see.", roles: ["reader"] };
	const out = await html(
		AppsView({
			page: {
				view: {
					own: [diary, budget, garden],
					family: [shopping, recipes, chores, films],
					hidden: ["family/recipes"],
				},
				read: true,
				deletable: new Set(["family/shopping", "family/recipes", diary.app, budget.app, garden.app]),
				makers: { "zoe-4k2": "Zoé" },
				roles: { [budget.app]: "member" },
				builds: true,
			},
			language: "en",
		}),
	);
	const sections = [...out.matchAll(/<h2 id="(apps-[a-z]+)" class="text-sm font-medium">([^<]+)<\/h2>/g)];
	assert.deepEqual(
		sections.map((one) => [one[1], one[2]]),
		[
			["apps-mine", "Mine"],
			["apps-family", "The family’s"],
		],
		"nothing here shares an app with one person, nor makes a share wait",
	);
	assert.match(
		out,
		/<ul class="app-tiles" aria-labelledby="apps-family"><li class="app-tile" id="app-family--shopping"><span class="app-tile-icon"><svg[^>]*>.*?<\/svg><\/span><a class="app-tile-link" href="\/apps\/family\/shopping">Shopping<\/a><p class="app-tile-description">The shopping list: what to buy, ticked once bought\.<\/p><span class="text-xs text-muted-foreground">By the family<\/span><code class="app-tile-address">family\/shopping<\/code><div class="dropdown-menu app-tile-menu"[^>]*>/,
	);
	assert.match(out, /id="app-zoe-4k2--chores">.*?By Zoé<\/span>/s, "another person's, by their name");
	assert.match(out, /id="app-marie--films">.*?By marie<\/span>/s, "someone outside the family, by their login");
	assert.match(
		out,
		/id="app-me-7p1--diary">.*?<span class="badge self-start" data-variant="outline">Only you<\/span>/s,
	);
	assert.match(out, /id="app-me-7p1--garden">.*?<\/svg>Shared with the family<\/span>/s);

	// One's own app is shared once the dialog said what the family will see, and with which role when it has several.
	const share = (app: string) =>
		new RegExp(
			`hx-post="/apps/share" hx-vals="\\{&quot;app&quot;:&quot;${app.replace("/", "\\/")}&quot;\\}" hx-confirm="([^"]*)" data-confirm-detail="([^"]*)" data-confirm-label="Share" data-confirm-variant="primary"`,
		);
	const diaryShare = out.match(share(diary.app));
	assert.equal(diaryShare?.[1], "Share Diary with the family?");
	assert.match(
		diaryShare?.[2] ?? "",
		/^Everyone in the family will see it on their Apps page and in their conversations with Mamilou, and can use it and its data\. You can stop sharing it at any time\.$/,
	);
	assert.match(out.match(share(budget.app))?.[2] ?? "", /can use it and its data as “member”, one of its roles\./);
	assert.match(
		out,
		/hx-post="\/apps\/unshare" hx-vals="\{&quot;app&quot;:&quot;me-7p1\/garden&quot;\}" hx-confirm="Stop sharing Garden with the family\?" data-confirm-detail="The family will no longer see it or use it\. It stays yours, with its data\." data-confirm-label="Stop sharing">/,
	);
	assert.doesNotMatch(
		out,
		/\/apps\/share" hx-vals="\{&quot;app&quot;:&quot;(family|zoe|marie)/,
		"only one's own is shared here",
	);
	// Deleting asks for its name again (app/apps.js), and only for what the viewer may delete.
	assert.match(
		out,
		/data-dialog-open="app-delete-dialog" data-app-delete="family\/shopping" data-app-title="Shopping" data-app-name="shopping"/,
	);
	// Its dialog names the app as its tile does, and shows the name to type as code, both filled in by app/apps.js.
	const dialog = await html(AppDeleteDialog({ language: "en" }));
	assert.match(dialog, /<h2 id="app-delete-title">Delete <span data-app-delete-title="true"><\/span>\?<\/h2>/);
	assert.match(
		dialog,
		/<p id="app-delete-detail">Its data is deleted for everyone who uses it\. Type its name, <code class="app-delete-name" data-app-delete-name="true"><\/code>, to confirm\.<\/p>/,
	);
	assert.match(dialog, /placeholder="The app’s name"/);
	const dialogFr = await html(AppDeleteDialog({ language: "fr" }));
	assert.match(dialogFr, /<h2 id="app-delete-title">Supprimer <span data-app-delete-title="true"><\/span> \?<\/h2>/);
	assert.match(
		dialogFr,
		/Tape son nom, <code class="app-delete-name" data-app-delete-name="true"><\/code>, pour confirmer\./,
	);
	assert.match(dialogFr, /placeholder="Le nom de l’app"/);
	assert.doesNotMatch(out, /data-app-delete="(zoe-4k2\/chores|marie\/films)"/, "another's they can only hide");
	assert.doesNotMatch(out, /\/apps\/shares|>Accept</);
	// A hidden app keeps its tile in its fold, with Show in its menu.
	assert.match(
		out,
		/<details id="apps-hidden" class="notes-fold">.*?<ul class="app-tiles"><li class="app-tile" id="app-family--recipes">.*?<\/svg>Show to Mamilou<\/button>/s,
	);
	assert.doesNotMatch(out, /id="app-family--recipes">.*?app-tile-description/s, "no empty description line");
	assert.doesNotMatch(out, /turned off making apps/, "nothing said of making apps to one who may");

	// A person the owner barred from making apps: the page says so, and offers no Delete, since Cliquet refuses it them.
	const page = { view: { own: [diary, garden], family: [shopping], hidden: [] }, makers: {}, roles: {} };
	const barred = (language: "en" | "fr") =>
		html(AppsView({ page: { ...page, read: true, deletable: new Set(), builds: false }, language }));
	const en = await barred("en");
	assert.match(
		en,
		/<p class="text-sm text-muted-foreground">The administrator turned off making apps for you\. Mamilou still uses your apps and the family’s\.<\/p>/,
	);
	assert.doesNotMatch(en, /data-app-delete/, "no Delete, on their own apps or the family's");
	assert.match(en, /hx-post="\/apps\/share" hx-vals="\{&quot;app&quot;:&quot;me-7p1\/diary/, "sharing stays");
	assert.match(
		en,
		/hx-post="\/apps\/unshare" hx-vals="\{&quot;app&quot;:&quot;me-7p1\/garden/,
		"and so does unsharing",
	);
	assert.match(
		await barred("fr"),
		/L’administrateur a désactivé la création d’apps pour toi\. Mamilou utilise toujours tes apps et celles de la famille\./,
	);
});

test("two apps whose owner and name read the same once joined keep element ids of their own on the page", async () => {
	const row = (owner: string, name: string) => ({ app: `${owner}/${name}`, owner, description: "", roles: [] });
	const family = [row("ana", "hau-budget"), row("ana-hau", "budget")];
	const page = {
		view: { own: [], family, hidden: [] },
		read: true,
		deletable: new Set<string>(),
		makers: {},
		roles: {},
		builds: true,
	};
	const out = await html(AppsView({ page, language: "en" }));
	const ids = [...out.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
	assert.deepEqual(
		ids.filter((id, index) => ids.indexOf(id) !== index),
		[],
		"no id is there twice",
	);
});
