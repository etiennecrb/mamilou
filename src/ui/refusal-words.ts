// What a page says of a change that could not be made: to a note, a library, a routine or a conversation's versions.

import type { ForkError } from "../extensions/conversations/fork-model.ts";
import type { LibraryError } from "../extensions/library/library.ts";
import type { NoteError } from "../extensions/notes/note-names.ts";
import type { RoutineError } from "../extensions/routines/routine-rules.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";

/** Why `refusal` was made, as the page says it: never its message, which is the model's. */
export function refusalText(language: Language, refusal: NoteError | LibraryError | RoutineError | ForkError): string {
	const { problem = "refusedAsIs", values = {} } = refusal;
	const figures = new Intl.NumberFormat(language);
	const said = Object.entries(values).map(([name, value]) => [
		name,
		typeof value === "number" ? figures.format(value) : value,
	]);
	return t(language, problem, Object.fromEntries(said));
}
