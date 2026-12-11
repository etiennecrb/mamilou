import { assistantName, type Language, t } from "../i18n.ts";
import type { Theme } from "./theme.ts";

/** Each status's title and detail. */
const COPY = {
	403: ["notInFamilyTitle", "notInFamilyDetail"],
	404: ["notFoundTitle", "notFoundDetail"],
	500: ["serverErrorTitle", "serverErrorDetail"],
} as const;

/**
 * What a full-page navigation gets when the page is missing (404) or failed (500): the app's look and a way back
 * home, instead of the bare status text. htmx's requests keep the plain answer, shown where they were made. And what
 * someone the sign-in names gets when they are not in the family (403), by their `address`, with no way home, since
 * home is refused too.
 */
export function ErrorPage({
	status,
	address = "",
	language,
	theme,
	assetVersion,
}: {
	status: 403 | 404 | 500;
	address?: string;
	language: Language;
	theme: Theme;
	assetVersion: string;
}) {
	const [title, detail] = COPY[status];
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
					<h1 class="font-display text-2xl font-semibold tracking-tight">{t(language, title)}</h1>
					<p class="text-muted-foreground">{t(language, detail, { address })}</p>
					{status === 403 ? null : (
						<a class="btn" href="/">
							{t(language, "backHome")}
						</a>
					)}
				</main>
			</body>
		</html>
	);
}
