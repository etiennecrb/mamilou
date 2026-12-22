// A conversation's page (`/c/:id`), and the draft's, a chat that has no message yet (`/`): its header, its transcript and
// the composer, with its panel beside them.

import type { ConversationId, ConversationView } from "@earendil-works/pi-durable";
import type { ChatSummary } from "../agent/chat-list.ts";
import type { ConnectorSwitch } from "../agent/connectors.ts";
import type { PanelContext } from "../agent/librarian.ts";
import type { ModelPicker } from "../agent/model-choice.ts";
import type { NotesData, NoteVersions } from "../agent/note-model.ts";
import type { ToolLabels } from "../agent/tool-labels.ts";
import type { RequestIds } from "../agent/transcript.ts";
import type { ConversationCost } from "../agent/usage.ts";
import { assistantName, type Language, t } from "../i18n.ts";
import { Entries, isBusy } from "./chat.tsx";
import { Composer, SpendWarning } from "./composer.tsx";
import { ArrowDownIcon, FolderIcon, GitBranchIcon, StopIcon, UsersIcon } from "./icons.tsx";
import { Live } from "./live.tsx";
import { type Authors, MessageMenu } from "./message.tsx";
import { Panel, PanelToggle, panelOf } from "./panel.tsx";
import { PersonMark } from "./person.tsx";
import type { Viewer } from "./settings.tsx";
import { documentTitle, Shell } from "./shell.tsx";
import { ThreadMenu } from "./sidebar.tsx";
import type { Theme } from "./theme.ts";

/**
 * The header's title, sent again when a conversation's title changes: its name, or the app's for a conversation the
 * list has no record of (the draft, a deleted thread), after its project's chip when it is in one, which links to the
 * project's page, and before a pill that says the family reads it, with the face of whose it is when it is someone
 * else's. It carries the tab title too, so app/sidebar.js copies it into `document.title` without knowing how it is
 * made.
 */
export function ThreadHeader({ conversation, language }: { conversation?: ChatSummary; language: Language }) {
	const title = conversation?.title ?? assistantName();
	const project = conversation?.project;
	return (
		<span class="thread-heading" data-document-title={documentTitle(title)}>
			{project !== undefined && (
				<a class="thread-heading-project" href={`/projects/${project.id}`}>
					<FolderIcon />
					<span class="truncate">{project.title}</span>
				</a>
			)}
			<span class="thread-heading-title">{title}</span>
			{conversation?.shared === true && (
				<span
					class="thread-heading-shared"
					data-tooltip={
						conversation.mine
							? t(language, "sharedWithFamily")
							: t(language, "sharedBy", { name: conversation.owner.name })
					}
					data-side="bottom"
					data-align="center"
				>
					{conversation.mine ? (
						<UsersIcon />
					) : (
						<PersonMark
							name={conversation.owner.name}
							picture={conversation.owner.picture}
							class="thread-heading-face"
						/>
					)}
					<span class="thread-heading-shared-label">{t(language, "sharedShort")}</span>
				</span>
			)}
			{conversation?.branch !== undefined && <BranchChip from={conversation.branch.from} language={language} />}
		</span>
	);
}

/** A branch's chip after its title: a link to the conversation it was made from, while the reader reads that one. */
function BranchChip({ from, language }: { from?: { id: number; title: string }; language: Language }) {
	const label = <span class="thread-heading-branch-label">{t(language, "branchedShort")}</span>;
	if (from === undefined) {
		return (
			<span class="thread-heading-branch">
				<GitBranchIcon />
				{label}
			</span>
		);
	}
	return (
		<a
			class="thread-heading-branch"
			href={`/c/${from.id}`}
			aria-label={t(language, "branchedFrom", { title: from.title })}
			data-tooltip={t(language, "branchedFrom", { title: from.title })}
			data-side="bottom"
			data-align="center"
		>
			<GitBranchIcon />
			{label}
		</a>
	);
}

/**
 * The conversation's actions menu at the header's right, sent again when its state changes (starred, archived); none
 * for a conversation the list has no record of.
 */
export function ThreadActions({ conversation, language }: { conversation?: ChatSummary; language: Language }) {
	return conversation === undefined ? null : (
		<ThreadMenu conversation={conversation} language={language} id="header-thread" header />
	);
}

export function Page({
	conversations,
	notes,
	active,
	view,
	panel,
	draft,
	language,
	theme,
	labels,
	timeZone,
	mapsKey,
	documents,
	apps,
	assetVersion,
	viewer,
	authors,
	versions,
	requests,
	connectors,
	model,
	spend,
	dictation,
	cloudVoice,
}: {
	conversations: readonly ChatSummary[];
	/** The notes, whose projects the sidebar lists. */
	notes?: NotesData;
	/** The open conversation; absent on the draft page of a chat that has no message yet. */
	active?: ConversationId;
	/** The open conversation's committed state; absent on the draft page. */
	view?: ConversationView;
	/** What the open conversation's panel shows beside it: its project, and with a sandbox its libraries. */
	panel?: PanelContext;
	/**
	 * What the draft page's chat starts in: a project, and, with a sandbox, the switch that starts it without the
	 * library.
	 */
	draft?: { project?: { id: number; title: string }; library: boolean };
	language: Language;
	theme: Theme;
	/** The interface's names for tools it has no copy for, so every card does not need its own request. */
	labels: ToolLabels;
	/** The zone whose calendar days group the sidebar's threads. */
	timeZone: string;
	/** The browser key the assistant's maps are drawn with, when it can show any. */
	mapsKey?: string;
	/** Whether there are documents, with a sandbox: the sidebar links their page. */
	documents?: boolean;
	/** Whether a catalog entry is the family's apps service: the sidebar links the Apps page. */
	apps?: boolean;
	/** The content hash on the asset and icon URLs, so new HTML never runs a stale script or shows a stale icon. */
	assetVersion: string;
	/** Who is signed in. */
	viewer?: Viewer;
	/** Who wrote the open conversation's messages, for the reader. */
	authors?: Authors;
	/** The versions of the notes its answers changed, for their chips' undo. */
	versions?: NoteVersions;
	/** The request IDs its messages were sent with (`requestIdsOf`). */
	requests?: RequestIds;
	/** The set-up connectors and whether the open conversation, or the draft, has each (`connectors.ts`). */
	connectors?: readonly ConnectorSwitch[];
	/**
	 * The entries of MODELS, and the one the open conversation, or the draft, answers with: the composer offers them, and
	 * so does a new schedule's card.
	 */
	model?: ModelPicker;
	/** What the open conversation cost so far, with its warning's amount: past it, a line above the composer says so. */
	spend?: ConversationCost;
	/** Whether TRANSCRIPTION is set: the composer has a mic. */
	dictation?: boolean;
	/** Whether read aloud has a cloud voice (SPEECH). */
	cloudVoice?: boolean;
}) {
	const open = conversations.find((conversation) => conversation.id === active);
	const isEmpty = view === undefined || view.entries.length === 0;
	// The composer's library switch, with a sandbox: a draft's goes with its first message, a conversation's posts at once.
	let librarySwitch: { on: boolean; post?: string } | undefined;
	if (active === undefined) {
		librarySwitch = draft?.library === true ? { on: true } : undefined;
	} else if (panel?.library !== undefined) {
		librarySwitch = { on: panel.library.access, post: `/c/${active}/library/access` };
	}
	// Its connectors' switches: a draft's go with its first message, a conversation's post at once.
	const connectorSwitches =
		connectors === undefined
			? undefined
			: { switches: connectors, post: active === undefined ? undefined : `/c/${active}/connectors` };
	// Its model picker: a draft's pick goes with its first message, a conversation's posts at once.
	const modelPicker =
		model === undefined ? undefined : { picker: model, post: active === undefined ? undefined : `/c/${active}/model` };
	const busy = view !== undefined && isBusy(view);
	// The draft has nothing to show beside it yet.
	const conversation =
		active !== undefined && view !== undefined ? { id: active, panel: panelOf(view.entries) } : undefined;
	return (
		<Shell
			title={open?.title ?? assistantName()}
			conversations={conversations}
			notes={notes}
			documents={documents}
			apps={apps}
			active={active}
			projectIn={active === undefined ? draft?.project?.id : undefined}
			language={language}
			theme={theme}
			timeZone={timeZone}
			assetVersion={assetVersion}
			// The draft page has nothing to stream and no conversation to stream it from.
			stream={active === undefined ? undefined : `/c/${active}/stream`}
			busy={busy}
			empty={isEmpty}
			next={active === undefined ? "/" : `/c/${active}`}
			viewer={viewer}
			cloudVoice={cloudVoice}
			header={<ThreadHeader conversation={open} language={language} />}
			menu={<ThreadActions conversation={open} language={language} />}
			actions={conversation !== undefined && <PanelToggle plan={conversation.panel.plan} language={language} />}
			dialogs={view !== undefined && <MessageMenu language={language} />}
			panel={
				conversation !== undefined && (
					<Panel
						conversation={conversation.id}
						data={conversation.panel}
						notes={notes}
						context={panel}
						busy={busy}
						language={language}
						assetVersion={assetVersion}
					/>
				)
			}
		>
			<main id="scroller" class="flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
				<div class="mx-auto flex min-h-full w-full max-w-3xl flex-col px-4 py-6">
					<div id="welcome" class={isEmpty ? "flex flex-1 flex-col" : "hidden"}>
						<div class="empty border-0">
							<header class="max-w-none">
								<h1 class="font-display text-3xl font-semibold tracking-tight">{t(language, "welcome")}</h1>
							</header>
							<section id="welcome-composer" class="w-full max-w-3xl">
								{isEmpty && (
									<Composer
										post={active === undefined ? "/new/messages" : `/c/${active}/messages`}
										abort={active === undefined ? undefined : `/c/${active}/abort`}
										project={active === undefined ? draft?.project : undefined}
										library={librarySwitch}
										connectors={connectorSwitches}
										model={modelPicker}
										language={language}
										autofocus
										dictation={dictation}
									/>
								)}
							</section>
						</div>
					</div>

					{/* The transcript's snapshots are morphed into the page rather than replacing it: the nodes that did
					    not change stay, with what the reader opened or selected, and the browser's scroll anchoring
					    keeps holding on to them. */}
					{view !== undefined && (
						<>
							<div id="entries" sse-swap="entries" hx-swap="morph:innerHTML">
								<Entries
									view={view}
									language={language}
									labels={labels}
									timeZone={timeZone}
									mapsKey={mapsKey}
									library={panel?.library?.family.data}
									removed={panel?.removed}
									authors={authors}
									notes={notes}
									versions={versions}
									requests={requests}
									model={model}
								/>
							</div>
							<div id="live" class="mt-5" sse-swap="live" hx-swap="morph:innerHTML">
								<Live
									view={view}
									language={language}
									labels={labels}
									requests={requests}
									authors={authors}
									library={panel?.library?.family.data}
								/>
							</div>
						</>
					)}
					{/* The reader's messages on their way (`PendingMessageTemplate`), after the transcript and outside what its
					    snapshots morph, so each stays put until one brings it; on the draft page, alone. */}
					<div id="pending-messages" class="mt-5 space-y-5 empty:hidden" />
				</div>
			</main>

			<footer id="composer-footer" class="composer-bar">
				{/* Shown by app/transcript.js while the reader is scrolled up, away from the newest turn. */}
				<button id="jump-latest" class="btn jump-latest" data-variant="outline" data-size="sm" type="button" hidden>
					<ArrowDownIcon />
					<span class="jump-latest-label">{t(language, "jumpToLatest")}</span>
				</button>
				{/* Shown by app/speech.js while an answer is read aloud: a phone's menu that started it closes on the click. */}
				<button
					id="stop-reading"
					class="btn stop-reading"
					data-variant="outline"
					data-size="sm"
					type="button"
					data-started-label={t(language, "readingAloud")}
					data-stopped-label={t(language, "readingStopped")}
					data-failed-label={t(language, "voiceSpeakFailed")}
				>
					<StopIcon />
					{t(language, "stopReading")}
				</button>
				<div id="footer-composer" class="mx-auto w-full max-w-3xl px-4">
					{/* Sent again by the stream as runs start and end (`spend`), outside the composer, which moves. */}
					{active !== undefined && (
						<div id="spend-warning" sse-swap="spend">
							<SpendWarning cost={spend} language={language} />
						</div>
					)}
					{!isEmpty && active !== undefined && (
						<Composer
							post={`/c/${active}/messages`}
							abort={`/c/${active}/abort`}
							library={librarySwitch}
							connectors={connectorSwitches}
							model={modelPicker}
							language={language}
							autofocus
							dictation={dictation}
						/>
					)}
				</div>
			</footer>
		</Shell>
	);
}
