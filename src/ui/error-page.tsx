import { assistantName, type Language, t } from "../i18n.ts";
import type { Theme } from "./theme.ts";

/**
 * What a full-page navigation gets when the page is missing (404) or failed (500): the app's look and a way back
 * home, instead of the bare status text. htmx's requests keep the plain answer, shown where they were made.
 */
export function ErrorPage({
	status,
	language,
	theme,
	assetVersion,
}: {
	status: 404 | 500;
	language: Language;
	theme: Theme;
	assetVersion: string;
}) {
	const missing = status === 404;
	return (
		<html lang={language} data-theme={theme} class={theme === "dark" ? "dark" : undefined}>
			<head>
				<meta charset="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
				<title>{assistantName()}</title>
				<link rel="icon" href={`/icon.svg?v=${assetVersion}`} type="image/svg+xml" />
				<link rel="stylesheet" href={`/app.css?v=${assetVersion}`} />
				<script src={`/theme.js?v=${assetVersion}`} />
			</head>
			<body class="flex items-center justify-center bg-background p-6 text-foreground antialiased">
				<main class="flex max-w-sm flex-col items-center gap-4 text-center">
					<span class="avatar rounded-xl" data-size="lg">
						<img src={`/icon.svg?v=${assetVersion}`} alt="" />
					</span>
					<p class="text-sm font-medium text-muted-foreground tabular-nums">{status}</p>
					<h1 class="font-display text-2xl font-semibold tracking-tight">
						{t(language, missing ? "notFoundTitle" : "serverErrorTitle")}
					</h1>
					<p class="text-muted-foreground">{t(language, missing ? "notFoundDetail" : "serverErrorDetail")}</p>
					<a class="btn" href="/">
						{t(language, "backHome")}
					</a>
				</main>
			</body>
		</html>
	);
}
