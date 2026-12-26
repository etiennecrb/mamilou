import { assistantName, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";

/**
 * The web app manifest, in the interface language. The image URLs carry the asset version, so an installed app fetches
 * a new icon after the file changes instead of keeping the old one from its own cache.
 *
 * Each icon has one purpose. The `any` PNGs are the rounded chip with transparent corners, shown as they are by
 * desktop browsers; the `maskable` ones fill the square, with the mark inside the safe zone, for Android to cut to
 * its own shape. The page links the square 180px one for iOS, which rounds it itself.
 */
export function manifestBody(version: string, language: Language) {
	return {
		id: "/",
		name: assistantName(),
		short_name: assistantName(),
		description: t(language, "appDescription"),
		lang: language,
		dir: "ltr",
		start_url: "/",
		scope: "/",
		display: "standalone",
		background_color: "#fafaf9",
		theme_color: "#fafaf9",
		// Opening the installed app again brings back its window, on the conversation it shows, rather than a second
		// window with a second stream.
		launch_handler: { client_mode: "focus-existing" },
		icons: [
			{ src: `/icon.svg?v=${version}`, sizes: "any", type: "image/svg+xml", purpose: "any" },
			{ src: `/icon-192.png?v=${version}`, sizes: "192x192", type: "image/png", purpose: "any" },
			{ src: `/icon-512.png?v=${version}`, sizes: "512x512", type: "image/png", purpose: "any" },
			{ src: `/icon-maskable-192.png?v=${version}`, sizes: "192x192", type: "image/png", purpose: "maskable" },
			{ src: `/icon-maskable-512.png?v=${version}`, sizes: "512x512", type: "image/png", purpose: "maskable" },
		],
		// Shown by the install dialog on Android and desktop Chrome.
		screenshots: [
			{
				src: `/screenshot-wide-${language}.png?v=${version}`,
				sizes: "1280x800",
				type: "image/png",
				form_factor: "wide",
				label: t(language, "screenshotWide"),
			},
			{
				src: `/screenshot-narrow-${language}.png?v=${version}`,
				sizes: "780x1688",
				type: "image/png",
				form_factor: "narrow",
				label: t(language, "screenshotNarrow"),
			},
		],
	};
}
