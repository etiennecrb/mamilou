// The composer: its files, its microphone, its model, what it says offline, and the copy of a message on its way.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatSummary } from "../src/extensions/conversations/chat-list.ts";
import { t } from "../src/i18n.ts";
import { Composer } from "../src/ui/composer.tsx";
import { ConversationPage } from "../src/ui/conversation-page.tsx";
import { RefusedChip, UploadChip } from "../src/ui/uploads.tsx";
import { assistant, html, MINE, photo, user, view } from "./render-fixture.ts";

test("the composer picks files through its own button and template, shows their upload and the send under way, and a refused upload says why", async () => {
	const composer = await html(Composer({ post: "/new/messages", language: "fr" }));
	assert.match(composer, /<input id="composer-file-input" type="file" multiple="" hidden=""/);
	assert.ok(composer.includes('aria-label="Ajouter des fichiers et réglages"'), "the + opens a menu");
	assert.match(
		composer,
		/role="menuitem" data-attach="true">.*?Joindre des fichiers/s,
		"whose first item attaches files",
	);
	assert.ok(composer.includes('<template id="upload-chip">'));
	assert.ok(composer.includes('aria-label="Retirer {name}"'), "app/composer.js fills in the name of a file it uploads");
	assert.ok(!composer.includes("required"), "a message of files alone has no text");
	// The text, then the buttons' row: Attach at its start and Send at its end, so one is never tapped for the other.
	const attach = composer.indexOf("data-attach");
	const text = composer.indexOf("<textarea");
	const send = composer.indexOf("data-send");
	assert.ok(text !== -1 && text < attach && attach < send, "the text, then attach, then send");
	assert.match(
		composer,
		/<textarea[^>]*><\/textarea><div class="composer-controls"><div id="composer-lead" class="composer-lead"[^>]*>.*?data-attach/s,
	);

	// While a file uploads, its chip spins and app/composer.js fills in how much has gone up; Send spins while the
	// message posts.
	assert.match(
		composer,
		/<li class="file-chip" data-uploading="true"><svg.*?<\/svg><span class="upload-spinner"><svg/s,
	);
	assert.ok(composer.includes('data-progress-label="Envoi… {percent}"'));
	assert.match(
		composer,
		/data-failed-label="Échec de l’envoi" data-unread-label="Lecture impossible\. Si c’est un dossier/,
	);
	assert.match(
		composer,
		/data-send="true" disabled=""><svg.*?<\/svg><span class="send-spinner"><svg.*?<\/svg><\/span><\/button>/s,
		"an arrow, then a spinner",
	);
	const english = await html(Composer({ post: "/new/messages", language: "en" }));
	assert.ok(english.includes('data-progress-label="Uploading… {percent}"'));

	const chip = await html(UploadChip({ file: { ...photo, name: 'a "b".png' }, language: "en" }));
	assert.ok(chip.includes(`name="file" value="${photo.sha}/a &quot;b&quot;.png"`));
	const refused = await html(RefusedChip({ name: "film.mov", reason: "too_large", language: "fr" }));
	assert.match(refused, /Plus de 25\sMo/);
	assert.ok(!refused.includes('name="file"'), "a refused file is not sent");
});

test("the composer has a mic with animated sound bars left of Send only with dictation, with a bin and a check of its own, in a new chat's composer and a conversation's, none of which sends the form", async () => {
	const frame = { language: "fr", theme: "system", labels: {}, timeZone: "UTC", assetVersion: "test-build" } as const;
	const draft = (dictation?: boolean) => html(ConversationPage({ ...frame, conversations: [], dictation }));
	const conversation = (dictation?: boolean) =>
		html(
			ConversationPage({
				...frame,
				conversations: [{ id: 1, title: "Salut", ...MINE }] as ChatSummary[],
				open: { id: 1 as ChatSummary["id"], view: view([user("salut"), assistant("Bonjour !")]) },
				dictation,
			}),
		);
	for (const page of [await draft(true), await conversation(true)]) {
		const actions = /<div class="composer-actions">(.*?)<\/div>/s.exec(page)?.[1] ?? "";
		const mic = /<button class="btn composer-dictate"[^>]*>.*?<\/button>/s.exec(actions)?.[0] ?? "";
		const cancel = /<button class="btn composer-dictate-cancel"[^>]*>/.exec(actions)?.[0] ?? "";
		const done = /<button class="btn composer-dictate-done"[^>]*>/.exec(actions)?.[0] ?? "";
		assert.match(mic, /type="button"/, "a mic in the composer's row");
		assert.match(mic, /aria-label="Dicter"/);
		assert.match(mic, /data-stop-label="Terminer et transcrire"/);
		assert.match(mic, /data-listening-label="J’écoute…"/, "what the empty text says while it records");
		assert.match(
			mic,
			/<span class="dictate-wave" aria-hidden="true">(?:<span><\/span>){4}<\/span>/,
			"four sound bars in the wave, and no elapsed-time readout",
		);
		assert.doesNotMatch(mic, /dictate-dot|dictate-time/);
		assert.match(cancel, /type="button" aria-label="Supprimer l’enregistrement"/);
		assert.match(done, /type="button" aria-label="Terminer et transcrire"/, "the check never sends the form");
		assert.ok(
			actions.indexOf("composer-dictate-cancel") < actions.indexOf('composer-dictate"') &&
				actions.indexOf('composer-dictate"') < actions.indexOf("composer-dictate-done") &&
				actions.indexOf("composer-dictate-done") < actions.indexOf("data-send"),
			"the bin, the mic, the check, then Send, which the check stands in for while it records",
		);
		// What app/dictation.js says, in the page's language, on a line that is not a live region of its own.
		assert.match(page, /<p class="dictate-status[^"]*" hidden="" data-denied="Le micro est bloqué\.[^"]*"/);
		assert.doesNotMatch(/<p class="dictate-status[^>]*>/.exec(page)?.[0] ?? "", /role=/);
	}
	for (const page of [await draft(false), await draft(), await conversation()]) {
		assert.ok(page.includes('class="composer-actions"'));
		assert.doesNotMatch(page, /composer-dictate|dictate-status/, "no mic without TRANSCRIPTION");
	}
});

test("the composer's model picker names the entry right of the +, ticks it among every entry, and says when one left MODELS", async () => {
	const options = [
		{ name: "Quick", model: "faux-1", thinking: "off" as const, default: true as const },
		{ name: "Deep <b>", model: "faux-2", thinking: "high" as const },
	];
	const draft = await html(
		Composer({ post: "/new/messages", language: "en", model: { picker: { options, current: "Quick" } } }),
	);
	assert.match(
		draft,
		/<div id="composer-lead" class="composer-lead"[^>]*>.*?<div class="dropdown-menu composer-menu">.*?<\/div><\/div><\/div><div class="dropdown-menu composer-model"[^>]*><button[^>]*id="composer-model-trigger"[^>]*aria-label="Model: Quick"[^>]*><span class="truncate" data-model-name="true">Quick<\/span>/s,
		"right after the +, a button that names the entry",
	);
	assert.match(draft, /<input type="hidden" name="model" value="Quick" disabled=""\/>/, "sent once picked");
	assert.match(draft, /data-label="Model: \{entry\}"/, "app/composer-menus.js names the entry picked");
	assert.match(draft, /role="menu" id="composer-model-menu" aria-label="Choose the model">/);
	const items = [
		...draft.matchAll(/role="menuitemradio" aria-checked="(\w+)" data-model-option="([^"]*)">(.*?)<\/button>/gs),
	];
	assert.deepEqual(
		items.map(([, checked, name]) => [name, checked]),
		[
			["Quick", "true"],
			["Deep &lt;b&gt;", "false"],
		],
		"every entry in order, the current one ticked",
	);
	assert.match(
		items[1]?.[3] ?? "",
		/<span class="truncate">Deep &lt;b&gt;<\/span><span class="truncate text-xs text-muted-foreground">faux-2<\/span>/,
	);
	assert.doesNotMatch(draft, /<b>/, "an entry's name is text, never markup");
	assert.doesNotMatch(draft, /composer-model-missing/);

	const open = await html(
		Composer({
			post: "/c/4/messages",
			language: "fr",
			model: { picker: { options, current: "Quick", missing: "Old <i>one</i>" }, post: "/c/4/model" },
		}),
	);
	assert.doesNotMatch(open, /name="model"/, "a conversation's pick posts at once instead");
	assert.match(
		open,
		/<div class="dropdown-menu composer-model" data-post="\/c\/4\/model" data-label="Modèle : \{entry\}">/,
	);
	assert.match(open, /aria-label="Modèle : Quick"/);
	assert.match(
		open,
		/<p id="composer-model-missing" class="composer-model-missing">Old &lt;i&gt;one&lt;\/i&gt; n’est plus proposé<\/p><div role="menu" id="composer-model-menu" aria-label="Choisir le modèle" aria-describedby="composer-model-missing">/,
		"the entry picked is no longer offered: the menu says so, and the default stands in for it",
	);
	assert.match(open, /aria-checked="true" data-model-option="Quick"/);

	const lone = await html(
		Composer({
			post: "/new/messages",
			language: "en",
			model: { picker: { options: options.slice(0, 1), current: "Quick" } },
		}),
	);
	assert.doesNotMatch(lone, /composer-model|name="model"/, "one entry, nothing to pick");
});

test("the composer says when the device is offline, in the interface language", async () => {
	for (const [language, notice] of [
		["en", "You&#39;re offline. Your message stays here until the connection is back."],
		["fr", "Tu es hors ligne. Ton message reste ici jusqu’au retour de la connexion."],
	] as const) {
		const out = await html(
			ConversationPage({
				conversations: [],
				language,
				theme: "system",
				labels: {},
				timeZone: "UTC",
				assetVersion: "test-build",
			}),
		);
		assert.ok(
			out.includes(`<p class="offline-notice mt-2 px-4 text-sm text-muted-foreground" role="status">${notice}</p>`),
		);
	}
});

test("the composer brings an empty, faded copy of a message for the page to show while it is on its way", async () => {
	const composer = await html(Composer({ post: "/c/1/messages", language: "fr" }));
	const template = composer.match(/<template id="pending-message">(.*?)<\/template>/s)?.[1];
	assert.ok(template, "the composer has the template");
	assert.match(
		template,
		/^<div class="own-message flex flex-col items-end gap-2 opacity-60">/,
		"faded as a queued one",
	);
	assert.match(template, /<ul class="message-files" data-pending-files="true"><\/ul>/, "room for its files' chips");
	assert.match(
		template,
		/<div class="bubble-own"><div class="whitespace-pre-wrap break-words" data-pending-text="true"><\/div><\/div><\/div>$/,
		"and for its text, with nothing else in the bubble",
	);
	assert.ok(!template.includes(t("fr", "queued")), "it says nothing of being queued");
	assert.ok(!template.includes("data-request-id"), "app/composer.js gives it the request ID it is sent with");
});
