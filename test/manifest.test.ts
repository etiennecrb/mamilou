// The web app manifest: every image URL carries the asset version, so an installed app does not keep an old icon, and
// every image it lists exists at the size it declares.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PUBLIC_DIR } from "../src/server/assets.ts";
import { manifestBody } from "../src/server/manifest.ts";

test("every manifest icon carries the asset version, and each has one purpose", () => {
	const manifest = manifestBody("test-build", "en");
	assert.equal(manifest.id, "/");
	assert.equal(manifest.name, "Mamilou");
	assert.equal(manifest.start_url, "/");
	assert.deepEqual(
		manifest.icons.map((icon) => `${icon.src} ${icon.purpose}`),
		[
			"/icon.svg?v=test-build any",
			"/icon-192.png?v=test-build any",
			"/icon-512.png?v=test-build any",
			"/icon-maskable-192.png?v=test-build maskable",
			"/icon-maskable-512.png?v=test-build maskable",
		],
	);
	assert.deepEqual(manifest.launch_handler, { client_mode: "focus-existing" });
});

test("the manifest follows the interface language, screenshots included", () => {
	const en = manifestBody("test-build", "en");
	const fr = manifestBody("test-build", "fr");
	assert.equal(en.lang, "en");
	assert.equal(en.description, "Your family's AI assistant");
	assert.equal(fr.lang, "fr");
	assert.equal(fr.description, "L’assistant IA de ta famille");
	assert.deepEqual(
		fr.screenshots.map((shot) => `${shot.form_factor} ${shot.src} ${shot.label}`),
		[
			"wide /screenshot-wide-fr.png?v=test-build Une conversation sur un ordinateur",
			"narrow /screenshot-narrow-fr.png?v=test-build Une conversation sur un téléphone",
		],
	);
});

test("every PNG the manifest or the page lists exists at the size it declares", () => {
	const manifest = manifestBody("test-build", "fr");
	const images = [
		...[...manifest.icons, ...manifest.screenshots, ...manifestBody("test-build", "en").screenshots].filter(
			(image) => image.type === "image/png",
		),
		{ src: "/icon-apple-180.png?v=test-build", sizes: "180x180" },
	];
	for (const image of images) {
		const file = readFileSync(join(PUBLIC_DIR, new URL(image.src, "http://localhost").pathname));
		// A PNG's IHDR chunk holds its width and height right after the signature and the chunk header.
		assert.equal(`${file.readUInt32BE(16)}x${file.readUInt32BE(20)}`, image.sizes, image.src);
	}
});
