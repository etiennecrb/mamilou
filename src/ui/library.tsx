// The libraries in the interface, which it calls documents: a library's files on the Documents page and a project's,
// where the person adds, describes, restores and removes them, and the card where they allow a conversation to read
// some. The panel's file menu adds one of a conversation's files to the family's (`ui/panel.tsx`).

import type { ToolCall } from "@earendil-works/pi-ai";
import type { Child } from "hono/jsx";
import type { GrantData } from "../agent/ask.ts";
import { isInlineImage } from "../agent/files.ts";
import {
	DESCRIPTION_MAX,
	type LibraryData,
	type LibraryFile,
	type LibraryVersion,
	requestedPaths,
} from "../agent/library.ts";
import { type Language, t } from "../i18n.ts";
import { YourTurn } from "./ask.tsx";
import { dayOf, momentOf } from "./dates.ts";
import { EmptyState } from "./empty.tsx";
import { extensionOf, FileTypeIcon, formatBytes } from "./files.tsx";
import {
	CheckIcon,
	ChevronDownIcon,
	DownloadIcon,
	FileTextIcon,
	HistoryIcon,
	PencilIcon,
	PlusIcon,
	RotateCcwIcon,
	Spinner,
	TrashIcon,
} from "./icons.tsx";
import { ActionsMenu } from "./menu.tsx";
import { isPdf, isPreviewable } from "./preview.tsx";

/** Where a version of a library's file downloads, under the file's name. */
function libraryFileUrl(note: number, file: Pick<LibraryFile, "id" | "name">, sha: string): string {
	return `/notes/${note}/files/${file.id}/${sha}/${encodeURIComponent(file.name)}`;
}

/**
 * What a link to a version of a library's file carries, as a conversation's files do (`ui/files.tsx`): an image opens
 * in the image viewer, a text file or a PDF in the panel's viewer with its contents, and any other file downloads, in
 * the image viewer by its name when the app is pinned to an iPhone's home screen, where a download would strand it.
 */
function viewLink(note: number, file: LibraryFile, version: LibraryVersion) {
	const href = libraryFileUrl(note, file, version.sha);
	if (isInlineImage(version.type)) {
		return { href, "data-view-image": file.name };
	}
	let contents = {};
	if (isPdf(version.type)) {
		contents = { "data-pdf": "" };
	} else if (isPreviewable(version.type)) {
		contents = { "data-preview": `/notes/${note}/files/${file.id}/previews/${version.sha}` };
	}
	return { href, download: file.name, "data-view-file": file.name, ...contents };
}

/**
 * The pencil at the end of a line of text (a note's title or summary, a file's description), which fetches its form
 * (`get`) in place of `target`.
 */
export function InlineEdit({ get, target, label }: { get: string; target: string; label: string }) {
	return (
		<button
			class="btn inline-edit"
			data-variant="ghost"
			type="button"
			hx-get={get}
			hx-target={target}
			hx-swap="outerHTML"
			aria-label={label}
			data-tooltip={label}
			data-side="bottom"
			data-align="center"
		>
			<PencilIcon />
		</button>
	);
}

/** A document's description, a line under its name; while Mamilou writes it, a spinner says so. */
function Description({ file, language }: { file: LibraryFile; language: Language }) {
	if (file.describing !== undefined) {
		return (
			<span class="library-file-description">
				<Spinner />
				{file.description === "" ? t(language, "describing") : file.description}
			</span>
		);
	}
	return <span class="library-file-description">{file.description || t(language, "noDescription")}</span>;
}

/** A document's description being edited, in place of its row. */
export function DescriptionForm({
	note,
	file,
	cancel,
	language,
}: {
	note: number;
	file: LibraryFile;
	/** Where Cancel gets the page's content again: the page's own, since the form is in it. */
	cancel: string;
	language: Language;
}) {
	return (
		<li class="library-file library-file-editing" id={`library-file-${note}-${file.id}`}>
			<form class="grid gap-2" data-note-form hx-post={`/notes/${note}/files/${file.id}/description`}>
				<label class="label" for={`library-description-field-${note}-${file.id}`}>
					{t(language, "fileDescription")} · {file.name}
				</label>
				<input
					class="input"
					id={`library-description-field-${note}-${file.id}`}
					name="description"
					value={file.description}
					maxlength={DESCRIPTION_MAX}
					autocomplete="off"
					autofocus
				/>
				<p class="text-muted-foreground text-sm">{t(language, "fileDescriptionHint")}</p>
				<footer class="flex gap-2">
					<button class="btn" data-size="sm" type="submit">
						{t(language, "save")}
					</button>
					<button class="btn" data-variant="ghost" data-size="sm" type="button" hx-get={cancel}>
						{t(language, "cancel")}
					</button>
				</footer>
			</form>
		</li>
	);
}

/** Where a document's history is drawn for the panel's viewer. */
const historyUrl = (note: number, file: Pick<LibraryFile, "id">) => `/notes/${note}/files/${file.id}/history`;

/**
 * A document's actions, a Basecoat dropdown at the end of its row, like a conversation's file in the panel: download
 * it (in the app pinned to a phone, the viewer's share), edit its description in place of its row, see its history in
 * the panel's viewer when it has earlier versions, and delete it, which asks first.
 */
function DocumentMenu({ note, file, language }: { note: number; file: LibraryFile; language: Language }) {
	const id = `library-file-${note}-${file.id}-menu`;
	const label = t(language, "fileActions", { name: file.name });
	return (
		<ActionsMenu id={id} menu={`${id}-items`} label={label}>
			<a
				role="menuitem"
				href={libraryFileUrl(note, file, file.current.sha)}
				download={file.name}
				data-view-file={file.name}
			>
				<DownloadIcon />
				{t(language, "download")}
			</a>
			<button
				type="button"
				role="menuitem"
				hx-get={`/notes/${note}/files/${file.id}/edit`}
				hx-target={`#library-file-${note}-${file.id}`}
				hx-swap="outerHTML"
			>
				<PencilIcon />
				{t(language, "editDescription")}
			</button>
			{file.versions.length > 0 && (
				<a
					role="menuitem"
					href={historyUrl(note, file)}
					data-view-file={t(language, "fileHistoryOf", { name: file.name })}
					data-preview={historyUrl(note, file)}
					data-history
				>
					<HistoryIcon />
					{t(language, "fileHistory", { count: file.versions.length })}
				</a>
			)}
			{/* biome-ignore lint/a11y/noRedundantRoles: Basecoat styles the menu's separator by its role. */}
			<hr role="separator" />
			<button
				type="button"
				role="menuitem"
				data-variant="destructive"
				hx-post={`/notes/${note}/files/${file.id}/remove`}
				hx-confirm={t(language, "removeFromLibraryConfirm", { name: file.name })}
				data-confirm-label={t(language, "removeFromLibrary")}
			>
				<TrashIcon />
				{t(language, "removeFromLibrary")}
			</button>
		</ActionsMenu>
	);
}

/**
 * One document, a row like a note's on the Notes page: its icon by what it is in a small tile, then its name over its
 * description and a line of its type, size and date. The row opens it, in the panel's viewer or the image viewer; its
 * menu does the rest. A compact row, on a project's page, has no description: while Mamilou writes one, its line says
 * so in place of the type, size and date.
 */
function LibraryRow({
	note,
	file,
	compact,
	extra,
	language,
	timeZone,
}: {
	note: number;
	file: LibraryFile;
	compact?: boolean;
	/** Past the rows a short list shows, until its Show all opens (`ShowAll`). */
	extra?: boolean;
	language: Language;
	timeZone: string;
}) {
	const meta = [
		extensionOf(file.name),
		formatBytes(file.current.size, language),
		dayOf(file.current.at, language, timeZone),
	].filter((part) => part !== undefined);
	return (
		<li
			class="library-file"
			id={`library-file-${note}-${file.id}`}
			data-search={`${file.name} ${file.description}`}
			data-extra={extra ? "true" : undefined}
		>
			<a class="library-file-link" {...viewLink(note, file, file.current)}>
				<span class="library-file-icon">
					<FileTypeIcon file={{ name: file.name, type: file.current.type }} />
				</span>
				<span class="library-file-text">
					<span class="library-file-name">{file.name}</span>
					{compact !== true && <Description file={file} language={language} />}
					<span class="library-file-meta">
						{compact === true && file.describing !== undefined ? (
							<>
								<Spinner />
								{t(language, "describing")}
							</>
						) : (
							meta.join(" · ")
						)}
					</span>
				</span>
			</a>
			<DocumentMenu note={note} file={file} language={language} />
		</li>
	);
}

/**
 * A document's history, as the panel's viewer shows it: the version in use, then the earlier ones, newest first, each
 * opening in the viewer, and each but the one in use with the button that puts it back, which answers with the page's
 * content (app/panel.js draws the history again after it).
 */
export function LibraryHistory({
	note,
	file,
	language,
	timeZone,
}: {
	note: number;
	file: LibraryFile;
	language: Language;
	timeZone: string;
}) {
	const line = (version: LibraryVersion, label: string) => (
		<a class="panel-item" {...viewLink(note, file, version)}>
			<span class="panel-item-icon">
				<FileTypeIcon file={{ name: file.name, type: version.type }} />
			</span>
			<span class="panel-item-name">{label}</span>
			<span class="panel-item-meta">{formatBytes(version.size, language)}</span>
		</a>
	);
	return (
		<ul class="panel-list library-history">
			<li>
				{line(file.current, t(language, "fileVersionCurrent", { date: momentOf(file.current.at, language, timeZone) }))}
			</li>
			{[...file.versions].reverse().map((version) => (
				<li>
					{line(version, t(language, "fileVersionFrom", { date: momentOf(version.at, language, timeZone) }))}
					<button
						class="btn panel-item-action"
						data-variant="outline"
						data-size="sm"
						type="button"
						hx-post={`/notes/${note}/files/${file.id}/versions/${version.at}/restore`}
						hx-target="#notes-main"
						hx-swap="morph:innerHTML"
						data-history-restore
					>
						<RotateCcwIcon />
						{t(language, "restore")}
					</button>
				</li>
			))}
		</ul>
	);
}

/** How many rows a project's page lists of its conversations, and of its documents, before Show all. */
export const SHORT_LIST = 5;

/**
 * The last row of a list of `count` rows, a project's conversations or documents, when it has more than `SHORT_LIST`:
 * Show all, which shows the rest in place, and Show fewer once they show. The rows past the first are all on the page,
 * marked `data-extra`, and hidden while it is closed (app.css). It is a <details> with an id, as a fold is (`Fold`), so
 * it stays open as the stream draws the page again, and through the tab's session (app/transcript.js).
 */
export function ShowAll({
	id,
	count,
	label,
	language,
}: {
	id: string;
	count: number;
	label: string;
	language: Language;
}) {
	if (count <= SHORT_LIST) {
		return null;
	}
	return (
		<li class="show-all">
			<details id={id}>
				<summary>
					<span class="show-all-closed">{label}</span>
					<span class="show-all-open">{t(language, "showFewer")}</span>
					<ChevronDownIcon />
				</summary>
			</details>
		</li>
	);
}

/**
 * A library's files, which the interface calls documents: the family's and each project's on the Documents page, and a
 * project's on its page too. Files are added by picking or dropping them (app/composer.js uploads each, then adds it here); the
 * stream sends the page again as Mamilou describes them. Its heading is Documents, a word like its page's other
 * headings, unless the page names whose they are (`title`). On a project's page (`compact`), its heading counts them,
 * its rows are compact, and it lists the latest `SHORT_LIST` before Show all.
 */
export function LibrarySection({
	note,
	data,
	project,
	compact,
	title,
	language,
	timeZone,
}: {
	note: number;
	data: LibraryData;
	/** A project's library, which its conversations fill; the family's otherwise. */
	project?: boolean;
	compact?: boolean;
	/** The heading, where a page lists several: whose documents they are. */
	title?: Child;
	language: Language;
	timeZone: string;
}) {
	const files = [...data.files].sort((a, b) => b.current.at - a.current.at);
	const heading = `library-title-${note}`;
	return (
		<section class="note-section library" aria-labelledby={heading}>
			<header class="library-header">
				<h2 id={heading} class="library-title">
					{title ?? t(language, "library")}
					{compact === true && files.length > 0 && (
						<span class="badge" data-variant="secondary">
							{files.length}
						</span>
					)}
				</h2>
				{/* A button, which the keyboard reaches, opens the hidden picker (app/composer.js), as the composer's does. */}
				<button type="button" class="btn" data-variant="outline" data-size="sm" data-library-pick>
					<PlusIcon />
					{t(language, "libraryUpload")}
				</button>
				<input
					type="file"
					multiple
					hidden
					data-library-upload={`/notes/${note}/files`}
					data-uploading={t(language, "libraryUploading", { name: "{name}" })}
					data-failed={t(language, "libraryUploadFailed", { name: "{name}" })}
				/>
			</header>
			<p class="text-sm text-muted-foreground">{t(language, project ? "projectLibraryHint" : "libraryHint")}</p>
			<p class="text-sm" role="status" data-library-status hidden />
			{files.length === 0 ? (
				<EmptyState icon={<FileTextIcon />} text={t(language, "libraryEmpty")} />
			) : (
				<ul class={compact === true ? "library-files library-files-compact" : "library-files"}>
					{files.map((file, index) => (
						<LibraryRow
							note={note}
							file={file}
							compact={compact}
							extra={compact === true && index >= SHORT_LIST}
							language={language}
							timeZone={timeZone}
						/>
					))}
					{compact === true && (
						<ShowAll
							id={`library-${note}-all`}
							count={files.length}
							label={t(language, "showAllDocuments", { count: files.length })}
							language={language}
						/>
					)}
				</ul>
			)}
		</section>
	);
}

/** What a request card needs of the library: the files it may offer, by their path, to show what each is. */
export type GrantDraw = {
	/** Where an answer goes, while the card takes one. */
	post?: string;
	answer?: GrantData;
	/** The family library's files, by their path in the workspace (`library/<name>`). */
	files: ReadonlyMap<string, LibraryFile>;
	/** Whether the conversation used web tools before the request: what it read there may be what asks. */
	web: boolean;
};

/**
 * A request to read the family library's files, as a card in its turn. While it is open, the person unticks what
 * the conversation should not read and allows the rest, or none; once answered, or followed by another message, it
 * stays as a record, the files allowed marked.
 */
export function GrantCard({
	call,
	paths,
	draw,
	language,
}: {
	call: ToolCall;
	/** The paths the call asked for that the library had, from its result; the call's own until it has one. */
	paths?: readonly string[];
	draw: GrantDraw;
	language: Language;
}) {
	const asked = paths ?? requestedPaths(call.arguments);
	if (asked.length === 0) {
		return null;
	}
	const id = `grant-${call.id}`;
	const nameOf = (path: string) => draw.files.get(path)?.name ?? path;
	if (draw.post === undefined) {
		const allowed = new Set(draw.answer?.allowed ?? []);
		return (
			<div class="ask grant" id={id} data-state="closed">
				<div class="ask-question">
					<p class="ask-title">{t(language, "grantTitle")}</p>
					<ul class="ask-asked">
						{asked.map((path) => {
							const chosen = allowed.has(path);
							return (
								<li data-picked={chosen ? "true" : undefined}>
									<span class="ask-mark">{chosen && <CheckIcon />}</span>
									<span>
										{nameOf(path)}
										{chosen && <span class="sr-only">{` (${t(language, "askPicked")})`}</span>}
									</span>
								</li>
							);
						})}
					</ul>
				</div>
			</div>
		);
	}
	return (
		<div class="ask grant" id={id}>
			<YourTurn language={language} />
			<form class="ask-form" data-ask hx-post={draw.post} hx-swap="none">
				<input type="hidden" name="call" value={call.id} />
				<fieldset class="ask-question">
					<legend class="ask-title">{t(language, "grantTitle")}</legend>
					<p class="ask-hint">{t(language, asked.length > 1 ? "grantHint" : "grantHintOne")}</p>
					{draw.web && <p class="ask-hint grant-web">{t(language, "grantWeb")}</p>}
					<div class="ask-choices">
						{asked.map((path) => {
							const file = draw.files.get(path);
							return (
								<label class="ask-option">
									<input class="input" type="checkbox" name="path" value={path} checked />
									<span class="ask-option-text">
										<span class="ask-label">{nameOf(path)}</span>
										{file !== undefined && file.description !== "" && (
											<span class="ask-description">{file.description}</span>
										)}
									</span>
								</label>
							);
						})}
					</div>
				</fieldset>
				<footer class="ask-footer">
					<button class="btn" data-variant="outline" data-size="sm" type="submit" name="decision" value="deny">
						{t(language, "grantDeny")}
					</button>
					<button class="btn" data-size="sm" type="submit" name="decision" value="allow">
						{t(language, "grantAllow")}
					</button>
				</footer>
			</form>
		</div>
	);
}

/** The person's answer to a request card, in their bubble: what they allowed and what they did not. */
export function grantLine(data: GrantData, files: ReadonlyMap<string, LibraryFile>, language: Language): string {
	const names = (paths: readonly string[]) => paths.map((path) => files.get(path)?.name ?? path).join(", ");
	return [
		data.allowed.length > 0 ? t(language, "grantAllowed", { names: names(data.allowed) }) : "",
		data.refused.length > 0 ? t(language, "grantRefused", { names: names(data.refused) }) : "",
	]
		.filter((line) => line !== "")
		.join("\n");
}

/**
 * The family library's files by their path in a workspace, for the cards that name them. Only files still in the
 * library: a card for one removed since shows its path.
 */
export function libraryPaths(data: LibraryData | undefined): Map<string, LibraryFile> {
	return new Map((data?.files ?? []).map((file) => [`library/${file.name}`, file]));
}
