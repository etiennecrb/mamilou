// The active projects, in the order the sidebar, the Projects page and the project dialog show them.

import type { ChatSummary } from "../extensions/conversations/chat-list.ts";
import type { Note, NotesData } from "../extensions/notes/note-model.ts";

/** A project the project dialog offers: its note's id and title, and whether it is the family's. */
export type ProjectSummary = { id: number; title: string; family: boolean };

function projectSummary(note: Note): ProjectSummary {
	return { id: note.id, title: note.title, family: note.owner === undefined };
}

/**
 * When a project was last written in: its conversations' last message, or its note's last change when that is later.
 */
export function lastActive(note: Note, conversations: readonly ChatSummary[]): number {
	return Math.max(
		note.changed.at,
		...conversations.filter((chat) => chat.project?.id === note.id).map((chat) => chat.lastMessageAt),
	);
}

/** The active projects' notes, the one written in most recently first. Archived ones are on the Projects page only. */
export function activeProjects(notes: NotesData | undefined, conversations: readonly ChatSummary[]): Note[] {
	return (notes?.notes ?? [])
		.filter((note) => note.project === true && note.state === "active")
		.sort((a, b) => lastActive(b, conversations) - lastActive(a, conversations));
}

/** The active projects, as the sidebar lists them and the project dialog offers them. */
export function projectsOf(notes: NotesData | undefined, conversations: readonly ChatSummary[]): ProjectSummary[] {
	return activeProjects(notes, conversations).map(projectSummary);
}
