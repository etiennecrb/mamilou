// A page of its own, outside the shell: what stands in for a page that is missing, refused or failed, and the offline
// page.

import type { Child } from "hono/jsx";
import { assistantName } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import type { Theme } from "./theme.ts";

/** What a route gives a page outside the shell. */
export type BareFrame = { language: Language; theme: Theme; assetVersion: string };

/** The app's look, its icon over a few centred words. `metas` and `scripts` are what a page adds to its head. */
export function BarePage({
	language,
	theme,
	assetVersion,
	metas,
	scripts,
	children,
}: BareFrame & { metas?: Child; scripts?: Child; children: Child }) {
	return (
		<html lang={language} data-theme={theme} class={theme === "dark" ? "dark" : undefined}>
			<head>
				<meta charset="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
				<title>{assistantName()}</title>
				{metas}
				<link rel="icon" href={`/icon.svg?v=${assetVersion}`} type="image/svg+xml" />
				<link rel="stylesheet" href={`/app.css?v=${assetVersion}`} />
				<script src={`/theme.js?v=${assetVersion}`} />
				{scripts}
			</head>
			<body class="flex items-center justify-center bg-background p-6 text-foreground antialiased">
				<main class="flex max-w-sm flex-col items-center gap-4 text-center">
					<span class="avatar rounded-xl" data-size="lg">
						<img src={`/icon.svg?v=${assetVersion}`} alt="" />
					</span>
					{children}
				</main>
			</body>
		</html>
	);
}
