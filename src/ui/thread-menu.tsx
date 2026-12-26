// A conversation's menu, as its row in the sidebar and its own page's header have it.

import type { ChatSummary } from "../extensions/conversations/chat-list.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import {
	ArchiveIcon,
	ArchiveRestoreIcon,
	FolderMinusIcon,
	FolderPlusIcon,
	PencilIcon,
	StarIcon,
	StarOffIcon,
	TrashIcon,
	UsersIcon,
} from "./icons.tsx";
import { ActionsMenu } from "./menu.tsx";

/** What deleting a thread says of the `count` branches made from it. */
function branchesLine(count: number | undefined, language: Language): string {
	if (count === undefined) {
		return "";
	}
	return count === 1
		? t(language, "deleteThreadKeepsBranchOne")
		: t(language, "deleteThreadKeepsBranchMany", { count });
}

/**
 * What deleting a thread leaves: the notes it changed, as they are, the files it brought to its project, and the
 * branches made from it. Its dialog names them, when there are any.
 */
function keeps(conversation: ChatSummary, language: Language): string | undefined {
	const notes = conversation.notes ?? [];
	const lines = [
		notes.length === 0 ? "" : t(language, "deleteThreadKeepsNotes", { names: notes.join(", ") }),
		conversation.project === undefined
			? ""
			: t(language, "deleteThreadKeepsFiles", { project: conversation.project.title }),
		branchesLine(conversation.branches, language),
	].filter((line) => line !== "");
	return lines.length === 0 ? undefined : lines.join(" ");
}

/**
 * A thread's actions, a Basecoat dropdown: in each sidebar row and at the right of the header. Star and archive post at
 * once and get the list back; rename and delete open a dialog first (`public/app/sidebar.js`), which posts the same
 * way. Starring is "pinning" in the data: the thread stays at the top. Starring, archiving and renaming are anyone's
 * who reads it; sharing it or making it private, moving it and deleting it are its owner's alone, and ask first what
 * that does.
 */
export function ThreadMenu({
	conversation,
	language,
	id,
	header,
}: {
	conversation: ChatSummary;
	language: Language;
	/** Unique on the page: the header's menu and the row's can name the same thread. */
	id: string;
	/** The header's menu is labelled by the title beside it; a row's names its thread. */
	header?: boolean;
}) {
	const path = `/c/${conversation.id}`;
	const label = header ? t(language, "threadActions") : t(language, "threadActionsFor", { title: conversation.title });
	// A phone's sidebar closes on any button inside it; the menu, and the dialogs it opens, keep it open.
	return (
		<ActionsMenu
			id={id}
			menu={`${id}-menu`}
			label={label}
			tooltip={header ? label : undefined}
			class={header ? undefined : "thread-menu"}
			keepSidebar={!header}
		>
			{!conversation.archived && (
				<button
					type="button"
					role="menuitem"
					hx-post={`${path}/${conversation.pinned ? "unpin" : "pin"}`}
					hx-target="#threads"
				>
					{conversation.pinned ? <StarOffIcon /> : <StarIcon />}
					{t(language, conversation.pinned ? "unstar" : "star")}
				</button>
			)}
			<button type="button" role="menuitem" data-rename={`${path}/rename`} data-title={conversation.title}>
				<PencilIcon />
				{t(language, "rename")}
			</button>
			<button
				type="button"
				role="menuitem"
				hx-post={`${path}/${conversation.archived ? "unarchive" : "archive"}`}
				hx-target="#threads"
			>
				{conversation.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
				{t(language, conversation.archived ? "unarchive" : "archive")}
			</button>
			{conversation.mine && <OwnerItems conversation={conversation} path={path} language={language} />}
		</ActionsMenu>
	);
}

/**
 * What only a thread's owner does, in its menu: share it with the family or make it private, each asking first what
 * that does; move it into a project or out of one; delete it, for everyone.
 */
function OwnerItems({ conversation, path, language }: { conversation: ChatSummary; path: string; language: Language }) {
	const project = conversation.project;
	let question: string;
	if (conversation.shared) {
		question = t(language, project?.family === true ? "unshareQuestionProject" : "unshareQuestion", {
			title: conversation.title,
		});
	} else {
		question = t(language, project === undefined ? "shareQuestion" : "shareQuestionProject", {
			title: conversation.title,
		});
	}
	return (
		<>
			{/* biome-ignore lint/a11y/noRedundantRoles: Basecoat styles the menu's separator by its role. */}
			<hr role="separator" />
			<button
				type="button"
				role="menuitem"
				hx-post={`${path}/${conversation.shared ? "unshare" : "share"}`}
				hx-target="#threads"
				hx-confirm={question}
				data-confirm-label={t(language, conversation.shared ? "unshareConfirm" : "shareConfirm")}
				data-confirm-variant="primary"
			>
				<UsersIcon />
				{t(language, conversation.shared ? "unshare" : "share")}
			</button>
			{/* The project dialog (app/sidebar.js) picks one, or makes one, for this conversation. */}
			<button
				type="button"
				role="menuitem"
				data-project-pick={String(conversation.id)}
				data-project-current={project === undefined ? undefined : String(project.id)}
			>
				<FolderPlusIcon />
				{t(language, project === undefined ? "addToProject" : "changeProject")}
			</button>
			{project !== undefined && (
				<button
					type="button"
					role="menuitem"
					hx-post={`${path}/project`}
					hx-vals={JSON.stringify({ project: "" })}
					hx-target="#threads"
				>
					<FolderMinusIcon />
					{t(language, "removeFromProject")}
				</button>
			)}
			{/* biome-ignore lint/a11y/noRedundantRoles: Basecoat styles the menu's separator by its role. */}
			<hr role="separator" />
			<button
				type="button"
				role="menuitem"
				data-variant="destructive"
				data-delete={`${path}/delete`}
				data-title={conversation.title}
				data-keeps={keeps(conversation, language)}
			>
				<TrashIcon />
				{t(language, "delete")}
			</button>
		</>
	);
}
