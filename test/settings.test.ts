// The Settings dialog: its tabs, the language and the theme, this device's notifications, and what a person spent.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SettingsDialog } from "../src/ui/settings.tsx";
import { html } from "./render-fixture.ts";

test("the settings dialog holds the language and theme controls", async () => {
	const out = await html(SettingsDialog({ next: "/c/1", language: "fr", theme: "dark" }));
	assert.match(out, /<dialog id="settings-dialog" class="dialog settings-dialog" aria-labelledby="settings-title">/);
	assert.ok(out.includes("Préférences"));
	assert.ok(out.includes("Apparence"));
	assert.match(out, /href="\/lang\/en\?next=%2Fc%2F1"/);
	assert.match(out, /href="\/lang\/fr\?next=%2Fc%2F1"[^>]*aria-current="true"/);
	assert.doesNotMatch(out, /href="\/lang\/en\?next=%2Fc%2F1" aria-current/);
	// The theme is a segmented control, Light, Dark then System, its choice pressed; the language another, of links.
	assert.deepEqual(
		[...out.matchAll(/data-theme-set="([a-z]+)" aria-pressed="(true|false)"/g)].map((match) => [match[1], match[2]]),
		[
			["light", "false"],
			["dark", "true"],
			["system", "false"],
		],
	);
	assert.match(
		out,
		/<div class="segmented" role="group" aria-label="Thème"><button type="button" data-theme-set="light"/,
	);
	assert.match(out, /<div class="segmented" role="group" aria-label="Langue"><a href="\/lang\/en/);
	assert.doesNotMatch(out, /data-theme-set="[a-z]+" [^>]*data-variant/);
	assert.ok(out.includes("Sombre"));
	assert.match(out, /data-dialog-close/);
});

test("Settings tells each person what they spent this month, in dollars written their language's way", async () => {
	const viewer = { email: "marie@example.org", name: "Marie" };
	const spendOf = async (spend: number | undefined, language: "en" | "fr") => {
		const out = await html(SettingsDialog({ next: "/", language, theme: "system", viewer: { ...viewer, spend } }));
		return /<span class="settings-row-label">(?:Your usage|Ta consommation)<\/span><div class="settings-row-hint">([^<]*)<\/div>/.exec(
			out,
		)?.[1];
	};
	assert.equal(await spendOf(4.2, "en"), "About $4.20 this month");
	assert.equal(await spendOf(4.2, "fr"), "Environ 4,20 $ ce mois-ci");
	assert.equal(await spendOf(1234.5, "fr"), "Environ 1 234,50 $ ce mois-ci");
	assert.equal(await spendOf(0.004, "en"), "Less than $0.01 this month", "a spend that rounds to no cent still shows");
	assert.equal(await spendOf(0, "fr"), "Rien encore ce mois-ci");
	assert.equal(await spendOf(undefined, "en"), undefined, "nothing said without a spend to say");
});

test("Settings groups its sections under tabs, one shown at a time when wide, each only when it has something", async () => {
	const viewer = {
		email: "marie@example.org",
		name: "Marie",
		pushKey: "BPublicKey",
		connectors: [],
		owner: true,
	};
	const out = await html(SettingsDialog({ next: "/", language: "fr", theme: "system", viewer }));
	const tabs = [
		...out.matchAll(
			/<button type="button" role="tab" id="([a-z-]+)-tab" aria-controls="\1-panel" aria-selected="(true|false)" tabindex="(0|-1)"><svg[^>]*>.*?<\/svg>([^<]+)<\/button>/g,
		),
	];
	assert.deepEqual(
		tabs.map((tab) => [tab[1], tab[4], tab[2]]),
		[
			["settings-person", "Toi", "true"],
			["settings-appearance", "Apparence", "false"],
			["settings-notifications", "Notifications", "false"],
			["settings-connectors", "Connecteurs", "false"],
		],
	);
	assert.match(
		out,
		/<section class="tabs settings-tabs" data-settings-tabs="true"><div role="tablist" aria-orientation="vertical"/,
	);
	// Each panel keeps its heading, which a phone shows over it; only the first is shown wider to begin with.
	for (const [id, active] of [
		["settings-person", true],
		["settings-appearance", false],
		["settings-notifications", false],
		["settings-connectors", false],
	] as const) {
		assert.match(
			out,
			new RegExp(
				`<section class="settings-panel" id="${id}-panel" role="tabpanel" aria-labelledby="${id}" tabindex="-1"${active ? ' data-active="true"' : ""}><h3 id="${id}" class="settings-heading">`,
			),
		);
	}
	// Appearance holds the theme and the language, each a row of one card, its label and hint, then its control.
	assert.match(
		out,
		/<div class="settings-card"><div class="settings-row"><div class="settings-row-text"><span class="settings-row-label">Thème<\/span><div class="settings-row-hint">Système suit le réglage de cet appareil.<\/div><\/div><div class="settings-row-control"><div class="segmented"[^>]*>.*?data-theme-set="light"/s,
	);
	assert.match(
		out,
		/<span class="settings-row-label">Langue<\/span>.*?<div class="settings-row-control"><div class="segmented"[^>]*><a href="\/lang\/en\?next=%2F"/s,
	);
	// The owner's way to the connectors' catalog is a row with its chevron.
	assert.match(out, /<a class="settings-row settings-row-link" href="\/connectors">.*?Gérer les connecteurs/s);

	// No one signed in: Appearance alone, with no tabs to choose between.
	const anonymous = await html(SettingsDialog({ next: "/", language: "en", theme: "dark", viewer: undefined }));
	assert.doesNotMatch(anonymous, /role="tablist"/);
	assert.match(anonymous, /<section class="settings-panel" id="settings-appearance-panel"[^>]*data-active="true">/);
});

test("Settings holds the notifications of this device, every line hidden until app/notifications.js knows which applies", async () => {
	const viewer = { email: "marie@example.org", name: "Marie", pushKey: "BPublicKey" };
	const settings = await html(SettingsDialog({ next: "/", language: "fr", theme: "system", viewer }));
	assert.match(settings, /<h3 id="settings-notifications" class="settings-heading">Notifications<\/h3>/);
	assert.match(settings, /<div class="settings-panel-body" data-push="BPublicKey">/);
	// A row for this device, named before app/notifications.js says which state it is in, so its card is never empty.
	assert.match(
		settings,
		/data-push="BPublicKey"><div class="settings-card"><div class="settings-row"><span class="settings-row-lead"><svg[^>]*>.*?<\/svg><\/span><div class="settings-row-text"><span class="settings-row-label">Cet appareil<\/span>/,
	);
	for (const [when, text] of [
		["on", "Activées sur cet appareil."],
		["off", "Désactivées sur cet appareil."],
		["unsupported", "Ce navigateur ne peut pas afficher les notifications de Mamilou."],
		["install", "Sur iPhone ou iPad, ajoute d’abord Mamilou à l’écran d’accueil"],
		["denied", "Les notifications de Mamilou sont bloquées sur cet appareil"],
		["off on", "Reçois une notification sur cet appareil"],
	]) {
		assert.match(settings, new RegExp(`data-push-when="${when}" hidden="">${text}`), when);
	}
	assert.match(settings, /data-push-when="off" data-push-on="true" hidden="">Activer<\/button>/);
	assert.match(
		settings,
		/data-push-when="on" data-push-test="true" hidden="">.*?Envoyer un test<\/span><\/span><\/button>/,
	);
	assert.match(settings, /data-push-when="on" data-push-off="true" hidden="">Désactiver<\/button>/);
	assert.match(settings, /role="status" data-push-result="sent" hidden="">Envoyé/);
	assert.match(settings, /role="alert" data-push-result="failed" hidden="">Ça n’a pas marché/);
	const english = await html(SettingsDialog({ next: "/", language: "en", theme: "system", viewer }));
	assert.match(english, /data-push-on="true" hidden="">Turn on<\/button>/);
	const without = await html(SettingsDialog({ next: "/", language: "en", theme: "system" }));
	assert.doesNotMatch(without, /data-push/);
});
