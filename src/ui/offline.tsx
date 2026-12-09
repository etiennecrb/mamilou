import { assistantName, type Language, t } from "../i18n.ts";
import type { Theme } from "./theme.ts";

/**
 * The page the service worker (public/sw.js) shows when a page cannot be loaded: the device is offline, or the app
 * does not answer. It is cached with every file it loads, which the worker finds in its `href` and `src` attributes,
 * so it renders with no network at all. public/offline.js reloads the page asked for once the app answers again.
 */
export function OfflinePage({
	language,
	theme,
	assetVersion,
}: {
	language: Language;
	theme: Theme;
	assetVersion: string;
}) {
	return (
		<html lang={language} data-theme={theme} class={theme === "dark" ? "dark" : undefined}>
			<head>
				<meta charset="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
				<title>{assistantName()}</title>
				<meta name="theme-color" content="#151514" media="(prefers-color-scheme: dark)" />
				<meta name="theme-color" content="#fafaf9" media="(prefers-color-scheme: light)" />
				<link rel="icon" href={`/icon.svg?v=${assetVersion}`} type="image/svg+xml" />
				<link rel="stylesheet" href={`/app.css?v=${assetVersion}`} />
				<script src={`/theme.js?v=${assetVersion}`} />
				<script defer src={`/offline.js?v=${assetVersion}`} />
			</head>
			<body class="flex items-center justify-center bg-background p-6 text-foreground antialiased">
				<main class="flex max-w-sm flex-col items-center gap-4 text-center">
					<span class="avatar rounded-xl" data-size="lg">
						<img src={`/icon.svg?v=${assetVersion}`} alt="" />
					</span>
					<h1 class="font-display text-2xl font-semibold tracking-tight">{t(language, "offlineTitle")}</h1>
					<p class="text-muted-foreground">{t(language, "offlineDetail")}</p>
					<button class="btn" data-variant="outline" type="button" data-retry>
						{t(language, "tryAgain")}
					</button>
				</main>
			</body>
		</html>
	);
}
