// What every page shares, around a view's own content: the head, the sidebar, the header with its title, the dialogs
// and the toasts.

import type { ConversationId } from "@earendil-works/pi-durable";
import type { Child } from "hono/jsx";
import type { ChatSummary } from "../extensions/conversations/chat-list.ts";
import type { NotesData } from "../extensions/notes/note-model.ts";
import { assistantName, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { projectsOf } from "./active-projects.ts";
import { Dialog, DialogCancel } from "./dialog.tsx";
import { LoaderIcon, PanelLeftIcon, StopIcon } from "./icons.tsx";
import { ImageViewer } from "./image-viewer.tsx";
import { APP_PAGE } from "./markdown.ts";
import { etagOf, LivePart, ShellPart } from "./parts.tsx";
import { SearchDialog } from "./search.tsx";
import { SettingsDialog, type Viewer } from "./settings.tsx";
import { type PageOpen, Sidebar } from "./sidebar.tsx";
import type { Theme } from "./theme.ts";
import { ThreadDialogs } from "./thread-dialogs.tsx";

/** Where the page's modules are served (`public/app/`), under the asset version: `/app/<version>/main.js`. */
export const APP_MODULES = "/app/";

/** What a route gives every page (`frameOf`): the sidebar's conversations, who the reader is, and their settings. */
export type Frame = {
	/**
	 * Whether it is asked for by a page that stays and only wants its view (app/navigate.js): it then comes without the
	 * sidebar, which that page has and its stream keeps current.
	 */
	kept?: boolean;
	conversations: readonly ChatSummary[];
	/** Who is signed in: the sidebar's foot and Settings say so. */
	viewer?: Viewer;
	/** Whether there are documents, with a sandbox: the sidebar links their page. */
	documents?: boolean;
	/** Whether a catalog entry is the family's apps service: the sidebar links the Apps page. */
	apps?: boolean;
	language: Language;
	theme: Theme;
	/** The zone whose calendar days group the sidebar's conversations. */
	timeZone: string;
	/** The content hash on the asset and icon URLs, so new HTML never runs a stale script or shows a stale icon. */
	assetVersion: string;
};

/** The browser tab's title for a header title: the conversation's name, then the app's. */
export function documentTitle(title: string): string {
	const app = assistantName();
	return title === app ? app : `${title} · ${app}`;
}

/**
 * What a button with `hx-confirm` asks before its request goes, in place of the browser's own prompt: app/dialogs.js
 * fills in the question, the button's `data-confirm-detail` when it has one, and its `data-confirm-label`, and sends
 * the request once it is confirmed.
 */
function ConfirmDialog({ language }: { language: Language }) {
	return (
		<Dialog
			id="confirm-dialog"
			labelledBy="confirm-dialog-question"
			describedBy="confirm-dialog-detail"
			alert
			header={
				<>
					{/* biome-ignore lint/a11y/useHeadingContent: app/dialogs.js writes the question in before the dialog opens. */}
					<h2 id="confirm-dialog-question" data-confirm-question />
					<p id="confirm-dialog-detail" data-confirm-detail hidden />
				</>
			}
		>
			<footer>
				<DialogCancel language={language} />
				{/* Each asking button names its own answer (`data-confirm-label`); this one is for one that does not. */}
				<button
					class="btn"
					data-variant="destructive"
					type="button"
					data-confirm-yes
					data-default-label={t(language, "confirm")}
				/>
			</footer>
		</Dialog>
	);
}

/** The button every view's header starts with, which opens and closes the sidebar. */
function SidebarToggle({ language }: { language: Language }) {
	return (
		<button
			class="btn main-sidebar-toggle"
			data-variant="ghost"
			data-size="icon-sm"
			type="button"
			aria-label={t(language, "showSidebar")}
			aria-controls="sidebar"
			aria-expanded="true"
			data-tooltip={t(language, "showSidebar")}
			data-side="bottom"
			data-align="start"
			data-sidebar-toggle
		>
			<PanelLeftIcon />
		</button>
	);
}

/**
 * Stops the answer being read aloud, which goes on from one page to the next: every view has it, over its footer, and
 * app/speech.js shows it meanwhile. A phone's menu that started it closes on the click.
 */
function StopReading({ language }: { language: Language }) {
	return (
		<div class="relative h-0">
			<button
				id="stop-reading"
				class="btn stop-reading"
				data-variant="outline"
				data-size="sm"
				type="button"
				data-started-label={t(language, "readingAloud")}
				data-stopped-label={t(language, "readingStopped")}
				data-failed-label={t(language, "readingFailed")}
			>
				<StopIcon />
				{t(language, "stopReading")}
			</button>
		</div>
	);
}

/**
 * The view that shows while the one asked for is on its way (app/navigate.js, which writes its title in): where the
 * reader goes is there at once, its words a moment later.
 */
function ViewComing({ language }: { language: Language }) {
	return (
		<template id="view-coming">
			<div id="view" class="view" data-coming>
				<div class="page-column">
					<header class="app-header">
						<SidebarToggle language={language} />
						<span class="thread-heading min-w-0 flex-1">
							<span class="thread-heading-title" data-coming-title />
						</span>
					</header>
					<main aria-busy="true">
						<span class="motion-safe:animate-spin">
							<LoaderIcon />
						</span>
					</main>
					<StopReading language={language} />
				</div>
			</div>
		</template>
	);
}

/**
 * What every page shares, the shell: the head, the sidebar, the dialogs every page has and the toasts, around the
 * page's view. The view is one element, `#view`, with all that is a page's own: its column, the header's title over the
 * content, the panel beside it, its dialogs, and in its attributes its stream and its state. Going to another page, the
 * shell stays and the view gives way to the other's (app/navigate.js).
 */
export function Shell({
	kept,
	title,
	conversations,
	active,
	notes,
	pageOpen,
	documents,
	apps,
	projectOpen,
	projectIn,
	language,
	theme,
	timeZone,
	assetVersion,
	stream,
	busy,
	empty,
	header,
	titled,
	actions,
	menu,
	panel,
	panelOpen,
	dialogs,
	viewer,
	back,
	cloudVoice,
	children,
	footer,
}: Frame & {
	/** The header's title, which names the browser tab too. */
	title: string;
	/** The open conversation, which the sidebar marks. */
	active?: ConversationId;
	/** The notes, whose projects the sidebar lists. */
	notes?: NotesData;
	/** Which of the sidebar's pages, under its search, the view is, which its row marks. */
	pageOpen?: PageOpen;
	/** The project the view shows, which the sidebar's projects mark. */
	projectOpen?: number;
	/** The project the draft page starts a conversation in, which the sidebar's projects mark too. */
	projectIn?: number;
	stream?: string;
	busy?: boolean;
	empty?: boolean;
	/** The header's title region, which the stream sends again. */
	header: Child;
	/** Whether the content shows the title, large: the header's gives way, so that the page is named once. */
	titled?: boolean;
	/** What the header shows after its title: the panel's button. */
	actions?: Child;
	/** The view's actions menu at the header's right, which the stream sends again; none on a view without one. */
	menu?: Child;
	/** The panel beside the view: a conversation's, or the viewer and the note pane on a page without one. */
	panel?: Child;
	/** The panel's pane the page opens on: the note pane, on the Notes page's address for a note. */
	panelOpen?: "note";
	/** Dialogs of the view's own, beside the page's. */
	dialogs?: Child;
	/**
	 * The page a swipe to the right goes back to on a touch screen (app/sidebar.js), for a page that has one: an app's
	 * goes to the Apps page, and has a bar of its own on a phone, in the header's place. Without one, the swipe opens the
	 * sidebar.
	 */
	back?: string;
	/** Whether read aloud has a cloud voice (SPEECH): its item shows with no voice on the device (app/speech.js). */
	cloudVoice?: boolean;
	children: Child;
	/** What stays under the content as it scrolls: the composer. */
	footer?: Child;
}) {
	return (
		<html lang={language} data-theme={theme} class={theme === "dark" ? "dark" : undefined}>
			<head>
				<meta charset="utf-8" />
				<meta
					name="viewport"
					content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"
				/>
				<title>{documentTitle(title)}</title>
				<meta name="theme-color" content="#151514" media="(prefers-color-scheme: dark)" />
				<meta name="theme-color" content="#fafaf9" media="(prefers-color-scheme: light)" />
				<meta name="mobile-web-app-capable" content="yes" />
				<meta name="apple-mobile-web-app-capable" content="yes" />
				<meta name="apple-mobile-web-app-status-bar-style" content="default" />
				{/* The home screen's name on iOS, which would otherwise offer the open conversation's title. */}
				<meta name="apple-mobile-web-app-title" content={assistantName()} />
				{/* htmx must not add inline styles or evaluate code: the CSP allows neither. */}
				<meta name="htmx-config" content='{"includeIndicatorStyles":false,"allowEval":false}' />
				{/* With its cookies: behind Cloudflare Access, a manifest request without them gets the sign-in page. */}
				<link rel="manifest" href={`/manifest.webmanifest?v=${assetVersion}`} crossorigin="use-credentials" />
				<link rel="icon" href={`/icon.svg?v=${assetVersion}`} type="image/svg+xml" />
				<link rel="apple-touch-icon" href={`/icon-apple-180.png?v=${assetVersion}`} />
				<link rel="stylesheet" href={`/app.css?v=${assetVersion}`} />
				{/* Applies the light/dark preference before first paint, so the page never flashes white. */}
				<script src={`/theme.js?v=${assetVersion}`} />
				<script defer src={`/vendor/htmx.min.js?v=${assetVersion}`} />
				<script defer src={`/vendor/idiomorph-ext.min.js?v=${assetVersion}`} />
				<script defer src={`/vendor/basecoat.min.js?v=${assetVersion}`} />
				<script defer src={`/vendor/basecoat-sidebar.min.js?v=${assetVersion}`} />
				<script defer src={`/vendor/basecoat-dropdown-menu.min.js?v=${assetVersion}`} />
				<script defer src={`/vendor/basecoat-combobox.min.js?v=${assetVersion}`} />
				<script defer src={`/vendor/basecoat-toast.min.js?v=${assetVersion}`} />
				{/* A module, after the deferred scripts as they are in order: its folder carries the version, so the
				    modules it imports carry it too. */}
				<script type="module" src={`${APP_MODULES}${assetVersion}/main.js`} />
			</head>
			{/* What a dialog posts leaves from the body (`htmx.ajax` with no source), since the menu item that opened it may
			    be gone: each in its turn, where htmx would drop all but the first and the last. Only from there. */}
			<body
				class="flex bg-background text-foreground antialiased"
				hx-sync="this:queue all"
				hx-disinherit="hx-sync"
				hx-ext="morph"
				data-pages={APP_PAGE.source}
				// What the shell is drawn from, but for the parts of it that are drawn again, and the build that drew it: where
				// one differs from a page's, that page is loaded whole.
				data-shell={etagOf(JSON.stringify([language, viewer?.email, viewer?.name, viewer?.picture, documents, apps]))}
				data-build={assetVersion}
				data-service-worker={`/sw.js?v=${assetVersion}`}
			>
				{kept !== true && (
					<aside id="sidebar" class="sidebar" data-side="left" aria-hidden="false">
						<Sidebar
							conversations={conversations}
							active={active}
							notes={notes}
							pageOpen={pageOpen}
							documents={documents}
							apps={apps}
							projectOpen={projectOpen}
							projectIn={projectIn}
							viewer={viewer}
							language={language}
							timeZone={timeZone}
							assetVersion={assetVersion}
						/>
					</aside>
				)}

				{/* Holds the view alone, so that one taking another's place has the browser style nothing else again. */}
				<div class="stage">
					<div
						id="view"
						class="view"
						data-stream={stream}
						data-busy={busy === undefined ? undefined : String(busy)}
						data-empty={empty === undefined ? undefined : String(empty)}
						data-panel={panelOpen}
						data-back={back}
						data-cloud-voice={cloudVoice === true ? "" : undefined}
					>
						<div class="page-column">
							<header class="app-header">
								<SidebarToggle language={language} />
								<LivePart
									part="title"
									id="thread-title"
									class={`min-w-0 flex-1 outline-none${titled ? " invisible" : ""}`}
								>
									{header}
								</LivePart>
								{actions}
								{menu !== undefined && (
									<LivePart part="thread-actions" id="thread-actions" class="flex">
										{menu}
									</LivePart>
								)}
							</header>

							{children}
							<StopReading language={language} />
							{footer}
						</div>

						{panel}
						{dialogs}
					</div>
				</div>
				<ViewComing language={language} />

				<ShellPart part="settings" class="contents">
					<SettingsDialog language={language} theme={theme} viewer={viewer} />
				</ShellPart>
				<SearchDialog language={language} />
				<ThreadDialogs projects={projectsOf(notes, conversations)} language={language} />
				<ConfirmDialog language={language} />
				<ImageViewer language={language} />
				{/* Where app/connection.js says that Mamilou cannot be reached, that the page no longer updates itself or is
				    gone, that the sign-in ended or that a request failed or was refused: Basecoat's toaster, with the words it
				    uses. Each `reason` says the same in a sentence, for the place a request was made from (`whyFailed`). Its
				    box goes in an open dialog, whose look is for what is right inside it (app/dialogs.js). */}
				<div class="contents" data-notices>
					<div
						id="toaster"
						class="toaster"
						data-offline-title={t(language, "toastOfflineTitle")}
						data-offline-detail={t(language, "toastOfflineDetail")}
						data-unreachable-title={t(language, "toastUnreachableTitle")}
						data-unreachable-detail={t(language, "toastUnreachableDetail")}
						data-stale-title={t(language, "toastStaleTitle")}
						data-stale-detail={t(language, "toastStaleDetail")}
						data-gone-title={t(language, "toastGoneTitle")}
						data-gone-detail={t(language, "toastGoneDetail")}
						data-signed-out-title={t(language, "toastSignedOutTitle")}
						data-signed-out-detail={t(language, "toastSignedOutDetail")}
						data-signed-out-action={t(language, "toastSignIn")}
						data-failed-title={t(language, "toastFailedTitle")}
						data-failed-detail={t(language, "toastFailedDetail")}
						data-lost-title={t(language, "toastFailedTitle")}
						data-lost-detail={t(language, "toastLostDetail")}
						data-refused-title={t(language, "toastFailedTitle")}
						data-refused-detail={t(language, "toastRefusedDetail")}
						data-copy-title={t(language, "toastCopyTitle")}
						data-share-title={t(language, "toastShareTitle")}
						data-offline-reason={t(language, "whyOffline")}
						data-unreachable-reason={t(language, "whyUnreachable")}
						data-signed-out-reason={t(language, "whySignedOut")}
						data-failed-reason={t(language, "toastFailedDetail")}
						data-refused-reason={t(language, "whyRefused")}
					/>
				</div>
				{/* The one live region: app/transcript.js says here, once, that an answer finished, rather than on every
				    snapshot. */}
				<div id="announcer" class="sr-only" role="status" aria-live="polite" aria-atomic="true" />
			</body>
		</html>
	);
}
