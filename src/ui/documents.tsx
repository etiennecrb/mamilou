// The Documents page (`/library`): every library the reader reads, whose files the interface calls documents. The
// family's come first, where everyone adds theirs, then each of their projects' and the family's projects' that has
// any, the archived projects' last. Each file opens in the panel's viewer, and changes as on a project's page; a search
// (app/notes.js) filters them by name and description.

import type { LibraryData } from "../extensions/library/library.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { ErrorAlert } from "./form.tsx";
import { FolderIcon, UsersIcon } from "./icons.tsx";
import { LibrarySection } from "./library.tsx";

/**
 * A project's documents, as the page lists them: its note's id, its name, whether it is archived and whether it is the
 * family's, and its library.
 */
type ProjectDocuments = { id: number; title: string; archived: boolean; family?: boolean; data: LibraryData };

/** When a library last changed: its newest file's latest version. */
const latest = (data: LibraryData) => Math.max(0, ...data.files.map((file) => file.current.at));

/**
 * The page's content, which its stream sends again as the libraries change: the family's documents, then each
 * project's that has any, the one changed last first, the archived projects' after them. A project's heading links
 * its page.
 */
export function DocumentsView({
	family,
	projects,
	language,
	timeZone,
	error,
}: {
	/** The family's library, by its note: Family. */
	family?: { note: number; data: LibraryData };
	projects: readonly ProjectDocuments[];
	language: Language;
	timeZone: string;
	/** Why the last change could not be made. */
	error?: string;
}) {
	const shown = projects
		.filter((project) => project.data.files.length > 0)
		.sort((a, b) => Number(a.archived) - Number(b.archived) || latest(b.data) - latest(a.data));
	return (
		<div class="notes">
			<ErrorAlert error={error} />
			{family !== undefined && (
				<LibrarySection
					note={family.note}
					data={family.data}
					title={
						<>
							<UsersIcon />
							{t(language, "noteFamily")}
						</>
					}
					language={language}
					timeZone={timeZone}
				/>
			)}
			{shown.map((project) => (
				<LibrarySection
					note={project.id}
					data={project.data}
					project
					title={
						<>
							{project.family === true ? <UsersIcon /> : <FolderIcon />}
							<a href={`/projects/${project.id}`}>{project.title}</a>
							{project.archived && (
								<span class="badge" data-variant="secondary">
									{t(language, "projectArchivedBadge")}
								</span>
							)}
						</>
					}
					language={language}
					timeZone={timeZone}
				/>
			))}
		</div>
	);
}
