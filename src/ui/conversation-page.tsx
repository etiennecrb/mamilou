// A conversation's page (`/c/:id`), and the draft's, a chat that has no message yet (`/`): its header, its transcript
// and the composer, with its panel beside them.

import type { ConversationId, ConversationView } from "@earendil-works/pi-durable";
import { isBusy } from "../agent/open-cards.ts";
import type { ToolLabels } from "../agent/tool-labels.ts";
import type { ConnectorSwitch } from "../extensions/connectors/connector-model.ts";
import type { ChatSummary } from "../extensions/conversations/chat-list.ts";
import type { ModelPicker } from "../extensions/conversations/model-choice.ts";
import type { RequestIds } from "../extensions/conversations/transcript.ts";
import type { PanelContext } from "../extensions/library/librarian.ts";
import type { NotesData, NoteVersions } from "../extensions/notes/note-model.ts";
import type { ConversationCost } from "../extensions/usage/usage.ts";
import { assistantName, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { AnswerMenu } from "./answer-toolbar.tsx";
import { Entries } from "./chat.tsx";
import { Composer, type Menus, SpendWarning } from "./composer.tsx";
import { ArrowDownIcon, FolderIcon, GitBranchIcon, UsersIcon } from "./icons.tsx";
import { Live } from "./live.tsx";
import { type Authors, MessageEditorTemplate, MessageMenu } from "./message.tsx";
import { Panel, PanelToggle } from "./panel.tsx";
import { panelOf } from "./panel-overview.tsx";
import { LivePart } from "./parts.tsx";
import { PersonMark } from "./person.tsx";
import { documentTitle, type Frame, Shell } from "./shell.tsx";
import { ThreadMenu } from "./thread-menu.tsx";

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

/** The open conversation, and what is drawn of it and beside it. */
export type OpenConversation = {
	id: ConversationId;
	/** Its committed state. */
	view: ConversationView;
	/** What its panel shows beside it: its project, and with a sandbox its libraries. */
	panel?: PanelContext;
	/** Who wrote its messages, for the reader. */
	authors?: Authors;
	/** The versions of the notes its answers changed, for their chips' undo. */
	versions?: NoteVersions;
	/** The request IDs its messages were sent with (`requestIdsOf`). */
	requests?: RequestIds;
	/** What it cost so far, with its warning's amount: past it, a line above the composer says so. */
	spend?: ConversationCost;
};

/** How a page's cards and answers are drawn, beyond what the conversation holds. */
type Drawing = {
	/** The interface's names for tools it has no copy for, so every card does not need its own request. */
	labels: ToolLabels;
	/** The browser key the assistant's maps are drawn with, when it can show any. */
	mapsKey?: string;
	/** The notes, whose projects the sidebar lists too. */
	notes?: NotesData;
};

/** What a chat may read and use, as its composer's menus offer it: an open conversation, or a new one. */
export type Offers = {
	/** Whether it reads the library, with a sandbox. */
	library?: boolean;
	/** The connectors that are set up, and whether it has each (`connectors.ts`). */
	connectors?: readonly ConnectorSwitch[];
	/** The entries of MODELS, and the one it answers with: a new routine's card offers them too. */
	model?: ModelPicker;
};

/**
 * The open conversation's messages, then what goes on now. Their snapshots are morphed into the page rather than
 * replacing it: the nodes that did not change stay, with what the reader opened or selected, and the browser's scroll
 * anchoring keeps holding on to them.
 */
function Transcript({
	open,
	labels,
	mapsKey,
	notes,
	model,
	language,
	timeZone,
}: Drawing & Pick<Offers, "model"> & { open: OpenConversation; language: Language; timeZone: string }) {
	const { view, panel, authors, versions, requests } = open;
	const library = panel?.library?.family.data;
	return (
		<>
			{/* Its blocks have an ETag each, rather than the whole of it one. */}
			<div id="entries" data-live="entries">
				<Entries
					view={view}
					language={language}
					labels={labels}
					timeZone={timeZone}
					mapsKey={mapsKey}
					library={library}
					removed={panel?.removed}
					authors={authors}
					notes={notes}
					versions={versions}
					requests={requests}
					model={model}
				/>
			</div>
			<LivePart part="live" id="live" class="mt-5">
				<Live view={view} language={language} labels={labels} requests={requests} authors={authors} library={library} />
			</LivePart>
		</>
	);
}

/** Shown by app/transcript.js while the reader is scrolled up, away from the newest turn. */
function JumpToLatest({ language }: { language: Language }) {
	return (
		<button id="jump-latest" class="btn jump-latest" data-variant="outline" data-size="sm" type="button" hidden>
			<ArrowDownIcon />
			<span class="jump-latest-label">{t(language, "jumpToLatest")}</span>
		</button>
	);
}

/** Where conversation `id` takes `what`; none for a new chat, whose choices go with its first message instead. */
const at = (id: ConversationId | undefined, what: string) => (id === undefined ? undefined : `/c/${id}/${what}`);

/** The composer's menus, of what conversation `id`, or a new chat, offers. */
export function menusOf(
	id: ConversationId | undefined,
	{ library, connectors, model }: Offers,
	language: Language,
): Menus {
	return {
		library: library === undefined ? undefined : { on: library, post: at(id, "library/access") },
		connectors: connectors === undefined ? undefined : { switches: connectors, post: at(id, "connectors") },
		model: model === undefined ? undefined : { picker: model, post: at(id, "model") },
		language,
	};
}

/** A conversation's page, or without one `open`, the draft's: a chat that has no message yet. */
export function ConversationPage({
	open,
	project,
	offers = {},
	notes,
	labels,
	mapsKey,
	dictation,
	cloudVoice,
	...frame
}: Frame &
	Drawing & {
		open?: OpenConversation;
		/** The project a new chat starts in. */
		project?: { id: number; title: string };
		offers?: Offers;
		/** Whether TRANSCRIPTION is set: the composer has a mic. */
		dictation?: boolean;
		/** Whether read aloud has a cloud voice (SPEECH). */
		cloudVoice?: boolean;
	}) {
	const { conversations, language, timeZone, assetVersion } = frame;
	const listed = conversations.find((conversation) => conversation.id === open?.id);
	const isEmpty = open === undefined || open.view.entries.length === 0;
	const busy = open !== undefined && isBusy(open.view);
	const composer = (
		<Composer
			post={at(open?.id, "messages") ?? "/new/messages"}
			abort={at(open?.id, "abort")}
			project={project}
			{...menusOf(open?.id, offers, language)}
			// A page that stays puts the caret where the reader goes on itself (app/main.js).
			autofocus={frame.kept !== true}
			dictation={dictation}
		/>
	);
	const panel = open === undefined ? undefined : panelOf(open.view.entries);
	return (
		<Shell
			{...frame}
			title={listed?.title ?? assistantName()}
			notes={notes}
			active={open?.id}
			projectIn={project?.id}
			// The draft page's keeps its sidebar current, which has the conversations going on.
			stream={at(open?.id, "stream") ?? "/new/stream"}
			busy={busy}
			empty={isEmpty}
			cloudVoice={cloudVoice}
			header={<ThreadHeader conversation={listed} language={language} />}
			menu={<ThreadActions conversation={listed} language={language} />}
			actions={panel !== undefined && <PanelToggle plan={panel.plan} language={language} />}
			dialogs={
				open !== undefined && (
					<>
						<MessageMenu language={language} />
						<MessageEditorTemplate language={language} />
						<AnswerMenu language={language} />
					</>
				)
			}
			// The draft has nothing to show beside it yet.
			panel={
				open !== undefined &&
				panel !== undefined && (
					<Panel
						conversation={open.id}
						data={panel}
						notes={notes}
						context={open.panel}
						busy={busy}
						labels={labels}
						language={language}
						assetVersion={assetVersion}
					/>
				)
			}
			footer={
				<footer id="composer-footer" class="composer-bar">
					<JumpToLatest language={language} />
					<div id="footer-composer" class="mx-auto w-full max-w-3xl px-4">
						{/* Sent again by the stream as runs start and end (`spend`), outside the composer, which moves. */}
						{open !== undefined && (
							<LivePart part="spend" id="spend-warning">
								<SpendWarning cost={open.spend} language={language} />
							</LivePart>
						)}
						{!isEmpty && composer}
					</div>
				</footer>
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
								{isEmpty && composer}
							</section>
						</div>
					</div>
					{open !== undefined && (
						<Transcript
							open={open}
							labels={labels}
							mapsKey={mapsKey}
							notes={notes}
							model={offers.model}
							language={language}
							timeZone={timeZone}
						/>
					)}
					{/* The reader's messages on their way (`PendingMessageTemplate`), after the transcript and outside what its
					    snapshots morph, so each stays put until one brings it; on the draft page, alone. */}
					<div id="pending-messages" class="mt-5 space-y-5 empty:hidden" />
				</div>
			</main>
		</Shell>
	);
}
