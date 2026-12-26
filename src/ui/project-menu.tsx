// A project's menu, as its row in the sidebar, its tile on the Projects page and its own page's header have it.

import type { Note } from "../extensions/notes/note-model.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { ArchiveIcon, ArchiveRestoreIcon, PlusIcon, TrashIcon, UsersIcon } from "./icons.tsx";
import { ActionsMenu } from "./menu.tsx";

/**
 * What a project's menus offer: give it to the family, its owner only and once, archive it or bring it back, and delete
 * it, which asks first (`ProjectDeleteDialog`, app/sidebar.js). The first two get what `swap` names again; without it,
 * what the menu is in.
 */
export function ProjectItems({
	note,
	swap = {},
	language,
}: {
	note: Note;
	swap?: { "hx-target"?: string; "hx-swap"?: string };
	language: Language;
}) {
	const archived = note.state === "archived";
	return (
		<>
			{note.owner !== undefined && (
				<button
					type="button"
					role="menuitem"
					hx-post={`/notes/${note.id}/share`}
					{...swap}
					hx-confirm={t(language, "shareProjectQuestion", { title: note.title })}
					data-confirm-label={t(language, "shareProjectConfirm")}
					data-confirm-variant="primary"
				>
					<UsersIcon />
					{t(language, "shareProject")}
				</button>
			)}
			<button
				type="button"
				role="menuitem"
				hx-post={`/projects/${note.id}/${archived ? "unarchive" : "archive"}`}
				{...swap}
			>
				{archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
				{t(language, archived ? "unarchiveProject" : "archiveProject")}
			</button>
			{/* biome-ignore lint/a11y/noRedundantRoles: Basecoat styles the menu's separator by its role. */}
			<hr role="separator" />
			<button
				type="button"
				role="menuitem"
				data-variant="destructive"
				data-project-delete={String(note.id)}
				data-title={note.title}
			>
				<TrashIcon />
				{t(language, "deleteProject")}
			</button>
		</>
	);
}

/**
 * A project's actions, a Basecoat dropdown: at the end of its sidebar row, like a thread's, or in the corner of its
 * tile on the Projects page (`tile`): a new chat in it, then `ProjectItems`. A row's answer is the sidebar's list; a
 * tile's, the page's content, which its buttons inherit from `#notes-main`. A touch screen opens a row's with a long
 * press.
 */
export function ProjectRowMenu({ note, tile, language }: { note: Note; tile?: boolean; language: Language }) {
	const id = tile ? `project-tile-${note.id}` : `project-${note.id}`;
	return (
		<ActionsMenu
			id={id}
			menu={`${id}-menu`}
			label={t(language, "threadActionsFor", { title: note.title })}
			class={tile ? "app-tile-menu" : "thread-menu"}
			keepSidebar={tile ? undefined : true}
		>
			{note.state !== "archived" && (
				<a role="menuitem" href={`/projects/${note.id}/new`}>
					<PlusIcon />
					{t(language, "newConversation")}
				</a>
			)}
			<ProjectItems note={note} swap={tile ? undefined : { "hx-target": "#threads" }} language={language} />
		</ActionsMenu>
	);
}
