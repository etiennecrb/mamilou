// The panel's overview: the assistant's plan and how far it has got, the conversation's files, the notes it read or
// changed and the web pages its tools brought back, all read from the transcript, with the conversation's project and
// the tools allowed in it. It is sent again as a snapshot when an entry is added (`panel`), with the plan's count on
// the header's button (`progress`).

import type { ConversationId, EntryRecord } from "@earendil-works/pi-durable";
import type { Child } from "hono/jsx";
import type { PanelContext } from "../agent/panel.ts";
import type { ToolLabels } from "../agent/tool-labels.ts";
import { artifactOf, assetsOf, removedKey, type StoredFile } from "../extensions/conversations/files.ts";
import { MESSAGE, type MessageData } from "../extensions/conversations/message-model.ts";
import { failedCalls, firstMessage } from "../extensions/conversations/steps.ts";
import type { LibraryContext } from "../extensions/library/librarian.ts";
import {
	NOTE_EDIT_TOOL,
	NOTE_OPEN_TOOL,
	type NoteDetails,
	type NotesData,
	notePath,
} from "../extensions/notes/note-model.ts";
import { type PlanStep, planOf } from "../extensions/plan/plan.ts";
import { ARTIFACT_TOOL } from "../extensions/sandbox/workspace.ts";
import { t } from "../i18n.ts";
import { isInlineImage } from "../shared/file-type.ts";
import type { Language } from "../shared/language.ts";
import { WEB_TOOLS, type WebSource, webSourcesOf } from "../shared/web.ts";
import { extensionOf, FileTypeIcon, fileLink, fileUrl, formatBytes } from "./file-link.tsx";
import {
	CheckIcon,
	CircleCheckIcon,
	CircleDotIcon,
	CircleIcon,
	DownloadIcon,
	FilePlusIcon,
	FolderIcon,
	NotebookIcon,
	RotateCcwIcon,
	Spinner,
	TrashIcon,
} from "./icons.tsx";
import { pageKey } from "./markdown.ts";
import { ActionsMenu } from "./menu.tsx";
import { noteTitle } from "./note.tsx";
import { SourceRow } from "./sources.tsx";
import { toolLabel } from "./tool-name.ts";

/** How many web pages the panel lists before the rest fold under "N more". */
const SOURCES_SHOWN = 8;

type PanelNote = { id: number; title: string; edited: boolean };

/** What the overview shows, newest first in each list; the pictures or pages of one call, in the call's order. */
export type PanelData = {
	plan?: PlanStep[];
	uploads: StoredFile[];
	/** Files the assistant handed over or brought in. */
	outputs: StoredFile[];
	notes: PanelNote[];
	sources: WebSource[];
};

/** Puts `item` first in `list`, taking out an earlier copy of it (`same`), so the newest comes first, once. */
function putFirst<T>(list: T[], item: T, same: (a: T, b: T) => boolean) {
	const index = list.findIndex((other) => same(other, item));
	if (index !== -1) {
		list.splice(index, 1);
	}
	list.unshift(item);
}

const sameFile = (a: StoredFile, b: StoredFile) => a.sha === b.sha && a.name === b.name;

/**
 * What the overview shows of a transcript: its plan, the files the person attached and those the assistant handed over
 * or brought in, the notes its tools read or changed, and the pages its web tools listed. A failed call adds nothing.
 */
export function panelOf(entries: readonly EntryRecord[]): PanelData {
	const data: PanelData = { uploads: [], outputs: [], notes: [], sources: [] };
	const failed = failedCalls(entries);
	data.plan = planOf(entries, failed);
	const notes = new Map<number, PanelNote>();
	const sources = new Map<string, WebSource>();
	for (const entry of entries) {
		if (entry.kind === MESSAGE) {
			for (const file of (entry.data as MessageData).files) {
				putFirst(data.uploads, file, sameFile);
			}
			continue;
		}
		const result = firstMessage(entry, "toolResult");
		if (result === undefined || result.isError) {
			continue;
		}
		const artifact = result.toolName === ARTIFACT_TOOL ? artifactOf(result.details) : undefined;
		const outputs = artifact === undefined ? assetsOf(result.details).map((kept) => kept.asset) : [artifact];
		// Backwards, here and for the pages below, so what one call brought keeps its order at the top of the list.
		for (const output of outputs.toReversed()) {
			putFirst(data.outputs, output, sameFile);
		}
		if (result.toolName === NOTE_OPEN_TOOL || result.toolName === NOTE_EDIT_TOOL) {
			const note = (result.details as Partial<NoteDetails> | undefined)?.note;
			if (typeof note?.id === "number" && typeof note.title === "string") {
				const edited = result.toolName === NOTE_EDIT_TOOL || notes.get(note.id)?.edited === true;
				notes.delete(note.id);
				notes.set(note.id, { id: note.id, title: note.title, edited });
			}
		}
		if (result.toolName.startsWith(WEB_TOOLS)) {
			const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
			for (const source of webSourcesOf(text).toReversed()) {
				const key = pageKey(source.url);
				sources.delete(key);
				sources.set(key, source);
			}
		}
	}
	data.notes = [...notes.values()].reverse();
	data.sources = [...sources.values()].reverse();
	return data;
}

/** Steps of the plan completed, and how many there are. */
function progressOf(plan: readonly PlanStep[]): { done: number; count: number } {
	return { done: plan.filter((step) => step.status === "completed").length, count: plan.length };
}

/**
 * The plan's count on the header's button, "2/5", while it has steps left; nothing otherwise. A screen reader hears it
 * in words.
 */
export function PanelCount({ plan, language }: { plan?: readonly PlanStep[]; language: Language }) {
	if (plan === undefined) {
		return null;
	}
	const { done, count } = progressOf(plan);
	if (done === count) {
		return null;
	}
	return (
		<>
			<span class="panel-count" aria-hidden="true">{`${done}/${count}`}</span>
			<span class="sr-only">{t(language, "planProgress", { done, count })}</span>
		</>
	);
}

/** A part of the overview: its heading, its rows, and what comes after them. */
function PanelSection({ title, after, children }: { title: string; after?: Child; children: Child }) {
	return (
		<section class="panel-section">
			<h3 class="panel-heading">{title}</h3>
			<ul class="panel-list">{children}</ul>
			{after}
		</section>
	);
}

function StepIcon({ step, busy }: { step: PlanStep; busy: boolean }) {
	if (step.status === "completed") {
		return <CircleCheckIcon />;
	}
	if (step.status === "in_progress") {
		return busy ? <Spinner /> : <CircleDotIcon />;
	}
	return <CircleIcon />;
}

const STATUS_KEYS = { pending: "stepPending", in_progress: "stepInProgress", completed: "stepCompleted" } as const;

function Plan({ plan, busy, language }: { plan: readonly PlanStep[]; busy: boolean; language: Language }) {
	const { done, count } = progressOf(plan);
	return (
		<section class="panel-section" aria-labelledby="panel-plan">
			<h3 id="panel-plan" class="panel-heading">
				{t(language, "progress")}
				<span class="panel-heading-meta">{`${done}/${count}`}</span>
			</h3>
			<ol class="panel-plan">
				{plan.map((step) => (
					<li data-status={step.status}>
						<span class="panel-step-icon">
							<StepIcon step={step} busy={busy} />
						</span>
						<span>{step.step}</span>
						<span class="sr-only">{` (${t(language, STATUS_KEYS[step.status])})`}</span>
					</li>
				))}
			</ol>
		</section>
	);
}

/**
 * A file's actions, a Basecoat dropdown at the end of its row, like a sidebar row's: add it to the documents (as a new
 * version of the one of that name, or a document of its own; "In the documents" once they have its bytes), download it
 * (in the app pinned to a phone, the viewer's share), and delete it, which asks first. A library's file the
 * conversation was granted has only its download: it is the documents'.
 */
function FileMenu({
	id,
	conversation,
	file,
	library,
	language,
}: {
	id: string;
	conversation: ConversationId;
	file: StoredFile;
	/** The family's library, where Add to documents puts the file; none without a sandbox. */
	library?: LibraryContext;
	language: Language;
}) {
	const own = file.origin !== "library";
	const documents = own ? library?.family.data : undefined;
	const values = (mode: string) => JSON.stringify({ sha: file.sha, name: file.name, mode });
	const add = (mode: string, label: string) => (
		<button type="button" role="menuitem" hx-post={`/c/${conversation}/library`} hx-vals={values(mode)} hx-swap="none">
			<FilePlusIcon />
			{label}
		</button>
	);
	const named = documents?.files.find((listed) => listed.name === file.name);
	let adding: Child = null;
	if (documents?.files.some((listed) => listed.current.sha === file.sha)) {
		adding = (
			<button type="button" role="menuitem" disabled aria-disabled="true">
				<CheckIcon />
				{t(language, "inLibrary")}
			</button>
		);
	} else if (named !== undefined) {
		adding = (
			// biome-ignore lint/a11y/useSemanticElements: Basecoat's menu styles a group of items, and its label, by their roles.
			<div role="group" aria-labelledby={`${id}-add`}>
				{/* biome-ignore lint/a11y/useSemanticElements: see the group above. */}
				<div role="heading" aria-level={4} id={`${id}-add`}>
					{t(language, "addToLibrary")}
				</div>
				{add("version", t(language, "addAsNewVersion", { name: named.name }))}
				{add("separate", t(language, "addAsSeparate"))}
			</div>
		);
	} else if (documents !== undefined) {
		adding = add("separate", t(language, "addToLibrary"));
	}
	const label = t(language, "fileActions", { name: file.name });
	return (
		<ActionsMenu id={id} menu={`${id}-menu`} label={label} class="panel-item-action">
			{adding}
			<a role="menuitem" href={fileUrl(conversation, file)} download={file.name} data-view-file={file.name}>
				<DownloadIcon />
				{t(language, "download")}
			</a>
			{own && (
				<>
					{/* biome-ignore lint/a11y/noRedundantRoles: Basecoat styles the menu's separator by its role. */}
					<hr role="separator" />
					<button
						type="button"
						role="menuitem"
						data-variant="destructive"
						hx-post={`/c/${conversation}/files/delete`}
						hx-vals={JSON.stringify({ sha: file.sha, name: file.name })}
						hx-swap="none"
						hx-confirm={t(language, "deleteFileConfirm", { name: file.name })}
						data-confirm-detail={t(language, "deleteFileDetail")}
						data-confirm-label={t(language, "delete")}
					>
						<TrashIcon />
						{t(language, "delete")}
					</button>
				</>
			)}
		</ActionsMenu>
	);
}

/**
 * A file's part in its row's ids: by the file, not its place, so the morphed panel keeps each row with its file when
 * one is added above it. The same bytes can be listed under two names, so the name counts too.
 */
function fileKey(file: { sha: string; name: string }): string {
	let hash = 7;
	for (const char of file.name) {
		hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
	}
	return `${file.sha.slice(0, 16)}-${hash.toString(36)}`;
}

/**
 * A file as the panel lists it, as the transcript's links work: an image opens in the image viewer, a text file or a
 * PDF in the panel's viewer, any other file downloads; its menu is at its end.
 */
function PanelFile({
	id,
	conversation,
	file,
	library,
	language,
}: {
	/** Unique on the page, for its menu. */
	id: string;
	conversation: ConversationId;
	file: StoredFile;
	/** The family's library, where its menu adds the file; none without a sandbox. */
	library?: LibraryContext;
	language: Language;
}) {
	const meta = [extensionOf(file.name), formatBytes(file.size, language)].filter((part) => part !== undefined);
	return (
		<li>
			<a class="panel-item" {...fileLink(conversation, file, language)}>
				<span class="panel-item-icon">
					{isInlineImage(file.type) ? (
						<img class="panel-thumb" src={fileUrl(conversation, file)} alt="" loading="lazy" />
					) : (
						<FileTypeIcon file={file} />
					)}
				</span>
				<span class="panel-item-name">{file.name}</span>
				<span class="panel-item-meta">{meta.join(" · ")}</span>
			</a>
			<FileMenu id={id} conversation={conversation} file={file} library={library} language={language} />
		</li>
	);
}

function Files({
	list,
	title,
	files,
	conversation,
	library,
	language,
}: {
	/** Which of the panel's lists it is, which names its rows' menus. */
	list: string;
	title: string;
	files: readonly StoredFile[];
	conversation: ConversationId;
	library?: LibraryContext;
	language: Language;
}) {
	return (
		<PanelSection title={title}>
			{files.map((file) => (
				<PanelFile
					id={`panel-${list}-${fileKey(file)}`}
					conversation={conversation}
					file={file}
					library={library}
					language={language}
				/>
			))}
		</PanelSection>
	);
}

/** The project a conversation belongs to: a row to its page, where its note, conversations and files are. */
function ProjectRow({ project, language }: { project: NonNullable<PanelContext["project"]>; language: Language }) {
	return (
		<PanelSection title={t(language, "panelProject")}>
			<li>
				<a class="panel-item" href={`/projects/${project.note}`}>
					<span class="panel-item-icon">
						<FolderIcon />
					</span>
					<span class="panel-item-name">{project.title}</span>
				</a>
			</li>
		</PanelSection>
	);
}

/**
 * The tools allowed for the rest of the conversation on a held call's card (`modes.ts`), each with a button that takes
 * it back: its next call asks again. The stream sends the panel again once it is gone.
 */
function AllowedTools({
	conversation,
	tools,
	labels,
	language,
}: {
	conversation: ConversationId;
	tools: readonly string[];
	labels?: ToolLabels;
	language: Language;
}) {
	return (
		<PanelSection title={t(language, "panelAllowed")}>
			{tools.map((tool) => {
				const name = toolLabel(language, tool, labels);
				const id = `panel-allowed-${tool}`;
				return (
					<li id={id}>
						<span class="panel-item">
							<span class="panel-item-name">{name}</span>
						</span>
						<ActionsMenu
							id={`${id}-actions`}
							menu={`${id}-menu`}
							label={t(language, "fileActions", { name })}
							class="panel-item-action"
						>
							<button
								type="button"
								role="menuitem"
								hx-post={`/c/${conversation}/approvals/revoke`}
								hx-vals={JSON.stringify({ tool })}
								hx-swap="none"
							>
								<RotateCcwIcon />
								{t(language, "panelAllowedRevoke")}
							</button>
						</ActionsMenu>
					</li>
				);
			})}
		</PanelSection>
	);
}

/**
 * A note the conversation read or changed, a link to it, which app/panel.js opens in the panel's note pane, as any link
 * to a note. Its name is the current one when the note is still there, in the page's language for Family.
 */
function PanelNoteRow({ note, notes, language }: { note: PanelNote; notes?: NotesData; language: Language }) {
	const current = notes?.notes.find((candidate) => candidate.id === note.id);
	const title = current === undefined ? note.title : noteTitle(current, language);
	return (
		<li>
			<a class="panel-item" href={notePath(note.id)}>
				<span class="panel-item-icon">
					<NotebookIcon />
				</span>
				<span class="panel-item-name">{title}</span>
				<span class="panel-item-meta">{t(language, note.edited ? "noteEdited" : "noteRead")}</span>
			</a>
		</li>
	);
}

function Sources({ sources, language }: { sources: readonly WebSource[]; language: Language }) {
	const shown = sources.slice(0, SOURCES_SHOWN);
	const more = sources.slice(SOURCES_SHOWN);
	return (
		<PanelSection
			title={t(language, "sources")}
			after={
				more.length > 0 && (
					<details id="panel-more-sources" class="panel-more">
						<summary>{t(language, "moreSources", { count: more.length })}</summary>
						<ul class="panel-list">
							{more.map((source) => (
								<SourceRow source={source} />
							))}
						</ul>
					</details>
				)
			}
		>
			{shown.map((source) => (
				<SourceRow source={source} />
			))}
		</PanelSection>
	);
}

/** The overview: the plan, the files, the notes and the sources, each only when it has something. */
export function PanelBody({
	conversation,
	data,
	notes,
	context,
	busy,
	labels,
	language,
}: {
	conversation: ConversationId;
	data: PanelData;
	/** The notes as they are now, which name the ones listed. */
	notes?: NotesData;
	/** The conversation's project, and with a sandbox its library files and the family's library. */
	context?: PanelContext;
	busy: boolean;
	/** What the connectors' tools are called: the allowed ones are named as their cards asked. */
	labels?: ToolLabels;
	language: Language;
}) {
	const library = context?.library;
	const project = context?.project;
	// The library's files the conversation was granted: those the person allowed, and its project's it opened.
	const granted = library?.granted ?? [];
	const allowed = context?.allowed ?? [];
	// A file the person deleted is gone from the panel; the transcript says so where it had it.
	const removed = new Set(context?.removed);
	const uploads = data.uploads.filter((file) => !removed.has(removedKey(file)));
	const outputs = data.outputs.filter((file) => !removed.has(removedKey(file)));
	const shared = { conversation, language };
	const sections = [
		project !== undefined && <ProjectRow project={project} language={language} />,
		data.plan !== undefined && <Plan plan={data.plan} busy={busy} language={language} />,
		outputs.length > 0 && (
			<Files list="outputs" title={t(language, "outputs")} files={outputs} library={library} {...shared} />
		),
		uploads.length > 0 && (
			<Files list="uploads" title={t(language, "attachments")} files={uploads} library={library} {...shared} />
		),
		data.notes.length > 0 && (
			<PanelSection title={t(language, "notes")}>
				{data.notes.map((note) => (
					<PanelNoteRow note={note} notes={notes} language={language} />
				))}
			</PanelSection>
		),
		data.sources.length > 0 && <Sources sources={data.sources} language={language} />,
		granted.length > 0 && <Files list="granted" title={t(language, "panelLibrary")} files={granted} {...shared} />,
		allowed.length > 0 && <AllowedTools tools={allowed} labels={labels} {...shared} />,
	].filter((section) => section !== false);
	return sections.length === 0 ? (
		<p class="panel-empty">{t(language, "panelEmpty")}</p>
	) : (
		<div class="panel-sections">{sections}</div>
	);
}
