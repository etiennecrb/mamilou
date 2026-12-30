// The panel beside a conversation, a sheet over it on a narrow screen, and its panes: the overview
// (`panel-overview.tsx`); the viewer, where a text file or a PDF opens beside the conversation rather than over it; the
// note pane, where a note opens to be read and corrected; and the screen pane, for a screen of the family's apps. The
// panel is closed until the reader opens it (app/panel.js), or opens a file, a note or a screen.

import type { ConversationId } from "@earendil-works/pi-durable";
import type { Child } from "hono/jsx";
import type { PanelContext } from "../agent/panel.ts";
import type { ToolLabels } from "../agent/tool-labels.ts";
import type { NotesData } from "../extensions/notes/note-model.ts";
import type { PlanStep } from "../extensions/plan/plan.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { ArrowLeftIcon, DownloadIcon, ListIcon, ShareIcon, XIcon } from "./icons.tsx";
import { NoteRegion } from "./note.tsx";
import { PanelBody, PanelCount, type PanelData } from "./panel-overview.tsx";
import { LivePart } from "./parts.tsx";

/**
 * The header's button that opens and closes the panel, left of the conversation's menu: a list, with the plan's
 * count, which the stream sends again.
 */
export function PanelToggle({ plan, language }: { plan?: readonly PlanStep[]; language: Language }) {
	const label = t(language, "details");
	return (
		<button
			class="btn panel-toggle"
			data-variant="ghost"
			data-size="sm"
			type="button"
			aria-controls="panel"
			aria-expanded="false"
			data-tooltip={label}
			data-side="bottom"
			data-align="end"
			data-panel-toggle
		>
			<ListIcon />
			<span class="sr-only">{label}</span>
			<LivePart part="progress" tag="span" id="panel-progress" class="contents">
				<PanelCount plan={plan} language={language} />
			</LivePart>
		</button>
	);
}

/** A button in the panel's header, an icon with its name as its label and tooltip. */
function HeaderButton({ label, children, ...attributes }: { label: string; children: Child; [key: string]: unknown }) {
	return (
		<button
			class="btn"
			data-variant="ghost"
			data-size="icon-sm"
			type="button"
			aria-label={label}
			data-tooltip={label}
			data-side="bottom"
			data-align="end"
			{...attributes}
		>
			{children}
		</button>
	);
}

/** The header of one of the panel's panes: back to the overview (`back`), its title and own buttons, then Close. */
function PaneHeader({ back, language, children }: { back?: boolean; language: Language; children: Child }) {
	return (
		<header class="panel-header">
			{back && (
				<HeaderButton label={t(language, "back")} data-panel-back>
					<ArrowLeftIcon />
				</HeaderButton>
			)}
			{children}
			<HeaderButton label={t(language, "close")} data-panel-close>
				<XIcon />
			</HeaderButton>
		</header>
	);
}

/**
 * The panel: the overview; the viewer, which app/panel.js fills with a text file's preview (rendered by the server) or
 * a PDF's pages (drawn with PDF.js, which it loads only then, from the addresses the panel carries); the note pane; and
 * the screen pane. Which one shows, if any, is `data-panel` on the page's view (app/panel.js; `theme.js` reopens the
 * overview before the first paint when it was open in this tab). In the app pinned to an iPhone's home screen, a
 * download would strand the reader: the file goes to the share sheet instead, as in the image viewer.
 */
export function Panel({
	conversation,
	data,
	notes,
	context,
	busy,
	labels,
	language,
	assetVersion,
}: {
	conversation: ConversationId;
	data: PanelData;
	notes?: NotesData;
	context?: PanelContext;
	busy: boolean;
	labels: ToolLabels;
	language: Language;
	assetVersion: string;
}) {
	return (
		<aside id="panel" class="side-panel" aria-label={t(language, "details")} {...pdfjsAttributes(assetVersion)}>
			<div class="panel-pane" data-panel-overview>
				<PaneHeader language={language}>
					<h2 class="panel-title">{t(language, "details")}</h2>
				</PaneHeader>
				<LivePart part="panel" id="panel-body" class="panel-scroll">
					<PanelBody
						conversation={conversation}
						data={data}
						notes={notes}
						context={context}
						busy={busy}
						labels={labels}
						language={language}
					/>
				</LivePart>
			</div>
			<PanelViewer language={language} back />
			<NotePane language={language} back />
			<ScreenPane language={language} back />
		</aside>
	);
}

/**
 * The screen pane: one of the family's apps' screens, opened from the chip a screen's call left in an answer
 * (app/panel.js), and drawn in a frame of its own by app/screens.js, laid out afresh each time it opens and after each
 * change in the conversation. Beside a conversation it goes back to the overview (`back`).
 */
function ScreenPane({ language, back }: { language: Language; back?: boolean }) {
	return (
		<div class="panel-pane" data-panel-screen>
			<PaneHeader back={back} language={language}>
				<p class="panel-title" data-screen-pane-title>
					{t(language, "screen")}
				</p>
			</PaneHeader>
			<div
				class="panel-scroll overflow-x-hidden"
				data-screen-pane
				data-loading={t(language, "screenLoading")}
				data-failed={t(language, "screenFailed")}
			/>
		</div>
	);
}

/**
 * The viewer: a file's name and its download (or, pinned to an iPhone's home screen, its share button) over what
 * app/panel.js shows of it. Beside a conversation it goes back to the overview (`back`); on a page without one, it only
 * closes.
 */
function PanelViewer({ language, back }: { language: Language; back?: boolean }) {
	return (
		<div class="panel-pane" data-panel-viewer>
			<PaneHeader back={back} language={language}>
				<p class="panel-title" data-viewer-title />
				{/* biome-ignore lint/a11y/useValidAnchor: app/panel.js gives it the file's address before the viewer opens. */}
				<a
					class="btn"
					data-variant="ghost"
					data-size="icon-sm"
					download=""
					data-tooltip={t(language, "download")}
					data-side="bottom"
					data-align="end"
					data-viewer-download
					data-label={t(language, "downloadFile", { name: "{name}" })}
				>
					<DownloadIcon />
				</a>
				<HeaderButton label={t(language, "shareFile")} data-viewer-share hidden>
					<ShareIcon />
				</HeaderButton>
			</PaneHeader>
			<div
				class="panel-scroll panel-viewer"
				data-viewer-text
				data-failed={t(language, "previewFailed")}
				data-locked={t(language, "previewLocked")}
				data-page={t(language, "pdfPage", { page: "{page}", count: "{count}" })}
				data-page-failed={t(language, "pdfPageFailed", { page: "{page}" })}
			/>
		</div>
	);
}

/**
 * The folder PDF.js fetches its image decoders, fonts and colour profiles from, by name: the asset version goes in
 * its path, after this, since a `?v=` cannot follow the names it adds.
 */
export const PDFJS_FILES = "/vendor/pdfjs/";

/** Where PDF.js is loaded from, the first time a PDF opens: the panel carries it for app/pdf.js. */
function pdfjsAttributes(assetVersion: string) {
	return {
		"data-pdfjs": `/vendor/pdf.min.mjs?v=${assetVersion}`,
		"data-pdfjs-worker": `/vendor/pdf.worker.min.mjs?v=${assetVersion}`,
		"data-pdfjs-files": `${PDFJS_FILES}${assetVersion}/`,
	};
}

/**
 * The note pane: a note opened from a link to it (app/panel.js), to read and correct, beside the page. app/panel.js
 * swaps in the note's region (`NoteRegion`), which follows the note over its own stream; the page can come with one
 * already open (`note`). Beside a conversation it goes back to the overview (`back`).
 */
function NotePane({ language, back, note }: { language: Language; back?: boolean; note?: Child }) {
	// Nothing scrolls it sideways, like the Notes page: a pencil at the end of the summary keeps its tooltip, invisible
	// until hovered, laid out past the pane's edge on a phone. Tables and code scroll inside themselves; the viewer
	// scrolls sideways, for a wide CSV table.
	return (
		<div class="panel-pane" data-panel-note>
			<PaneHeader back={back} language={language}>
				<h2 class="panel-title">{t(language, "note")}</h2>
			</PaneHeader>
			<div
				class="panel-scroll overflow-x-hidden"
				data-note-scroll
				data-refusal=""
				data-failed={t(language, "noteFailed")}
			>
				{note ?? <NoteRegion>{null}</NoteRegion>}
			</div>
		</div>
	);
}

/**
 * The panel without an overview, on a page without a conversation (the Notes page, a project's): the viewer, where a
 * library's file opens as it does beside a conversation, and the note pane, with the note the page opened on, if any.
 * A sheet over the page on a narrow screen.
 */
export function ViewerPanel({
	language,
	assetVersion,
	note,
}: {
	language: Language;
	assetVersion: string;
	note?: Child;
}) {
	return (
		<aside id="panel" class="side-panel" aria-label={t(language, "details")} {...pdfjsAttributes(assetVersion)}>
			<PanelViewer language={language} />
			<NotePane language={language} note={note} />
		</aside>
	);
}
