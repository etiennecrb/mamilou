import { t } from "../i18n.ts";
import { type BareFrame, BarePage } from "./bare-page.tsx";

/**
 * The page the service worker (public/sw.js) shows when a page cannot be loaded: the device is offline, or the app
 * does not answer. It is cached with every file it loads, which the worker finds in its `href` and `src` attributes,
 * so it renders with no network at all. public/offline.js reloads the page asked for once the app answers again.
 */
export function OfflinePage(frame: BareFrame) {
	const { language, assetVersion } = frame;
	return (
		<BarePage
			{...frame}
			metas={
				<>
					<meta name="theme-color" content="#151514" media="(prefers-color-scheme: dark)" />
					<meta name="theme-color" content="#fafaf9" media="(prefers-color-scheme: light)" />
				</>
			}
			scripts={<script defer src={`/offline.js?v=${assetVersion}`} />}
		>
			<h1 class="font-display text-2xl font-semibold tracking-tight">{t(language, "offlineTitle")}</h1>
			<p class="text-muted-foreground">{t(language, "offlineDetail")}</p>
			<button class="btn" data-variant="outline" type="button" data-retry>
				{t(language, "tryAgain")}
			</button>
		</BarePage>
	);
}
