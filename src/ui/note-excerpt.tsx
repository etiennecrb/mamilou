// A note in an answer, as `show_note` shows it (`excerpt.ts`).

import type { Child } from "hono/jsx";
import { type ExcerptDetails, excerptOf, excerptText, withoutTitle } from "../extensions/notes/excerpt.ts";
import { type NotesData, notePath } from "../extensions/notes/note-model.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { NotebookIcon } from "./icons.tsx";
import { markdown } from "./markdown.ts";
import { noteTitle } from "./note.tsx";

/**
 * A note, or a part of it, that the assistant showed in its answer (`show_note`): drawn from `notes`, those the reader
 * sees, as the note is now, its boxes ticked in place, never from what the call returned. Its title opens the note in
 * the panel. A note the reader does not see shows as one, without its title or text: a private note shown before its
 * conversation was shared stays its owner's. Its body scrolls within the answer; its id, the call's, keeps the node and
 * its scroll when the transcript is drawn again.
 */
export function NoteExcerpt({
	id,
	shown,
	notes,
	language,
}: {
	id: string;
	shown: ExcerptDetails;
	notes?: NotesData;
	language: Language;
}) {
	const note = notes?.notes.find((candidate) => candidate.id === shown.note.id);
	if (note === undefined) {
		return (
			<section id={id} class="note-excerpt">
				<p class="note-excerpt-empty">{t(language, "excerptNotYours")}</p>
			</section>
		);
	}
	const found = note.state === "trashed" ? undefined : excerptOf(note.body, shown);
	const range = found === undefined ? undefined : withoutTitle(note.body, found, note.title);
	const text = range === undefined ? "" : excerptText(note.body, range);
	let body: Child;
	if (note.state === "trashed") {
		body = <p class="note-excerpt-empty">{t(language, "excerptTrashed")}</p>;
	} else if (range === undefined) {
		body = <p class="note-excerpt-empty">{t(language, "excerptGone")}</p>;
	} else if (text === "") {
		body = <p class="note-excerpt-empty">{t(language, "excerptEmpty")}</p>;
	} else {
		const html = markdown(text, language, { note: note.id, offset: range.start });
		body = <div class="note-excerpt-body md" dangerouslySetInnerHTML={{ __html: html }} />;
	}
	return (
		<section id={id} class="note-excerpt" aria-label={noteTitle(note, language)}>
			<header class="note-excerpt-header">
				<NotebookIcon />
				<a href={notePath(note.id)}>{noteTitle(note, language)}</a>
				{shown.section !== undefined && <span class="note-excerpt-section">› {shown.section}</span>}
			</header>
			{body}
		</section>
	);
}
