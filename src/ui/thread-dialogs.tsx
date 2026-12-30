// The dialogs that the conversations' and the projects' menus open, once on each page (app/sidebar.js).

import { NOTE_SUMMARY_MAX, NOTE_TITLE_MAX } from "../extensions/notes/note-model.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import type { ProjectSummary } from "./active-projects.ts";
import { Dialog, DialogCancel } from "./dialog.tsx";
import { ChevronDownIcon, FolderIcon, PlusIcon, UsersIcon } from "./icons.tsx";
import { ShellPart } from "./parts.tsx";

/**
 * The dialogs behind the menus' Rename, Add to project and Delete, one of each for the page: app/sidebar.js points them
 * at the thread or the project whose menu opened them. Delete asks first because it cannot be undone: the thread's data
 * is erased at the next start.
 */
export function ThreadDialogs({ projects, language }: { projects: readonly ProjectSummary[]; language: Language }) {
	return (
		<>
			<Dialog
				id="rename-dialog"
				labelledBy="rename-dialog-title"
				close={t(language, "close")}
				header={<h2 id="rename-dialog-title">{t(language, "renameThread")}</h2>}
			>
				<section>
					<form id="rename-form" class="form">
						<input
							class="input"
							type="text"
							name="title"
							aria-label={t(language, "threadTitle")}
							autocomplete="off"
							required
						/>
					</form>
				</section>
				<footer>
					<DialogCancel language={language} />
					<button class="btn" type="submit" form="rename-form">
						{t(language, "save")}
					</button>
				</footer>
			</Dialog>

			{/* Add to a project, from a thread's menu: pick one in the combobox, or make one (New project, which the
			    Projects page opens directly). app/sidebar.js shows one mode or the other and posts the pick. */}
			<Dialog
				id="project-dialog"
				labelledBy="project-dialog-title"
				close={t(language, "close")}
				header={
					<h2 id="project-dialog-title">
						<span data-project-mode="pick">{t(language, "pickProject")}</span>
						<span data-project-mode="create">{t(language, "newProject")}</span>
					</h2>
				}
			>
				<section class="project-dialog-body">
					<form
						id="project-pick-form"
						class="form grid gap-4"
						data-project-mode="pick"
						data-refusal="project-pick-refusal"
					>
						<input type="hidden" name="conversation" />
						<div class="grid gap-2">
							<label class="label" for="project-pick-input">
								{t(language, "projectToPick")}
							</label>
							<div id="project-pick" class="combobox w-full">
								<input
									class="input"
									id="project-pick-input"
									type="text"
									role="combobox"
									placeholder={t(language, "searchProjects")}
									autocomplete="off"
									autocorrect="off"
									spellcheck={false}
									aria-autocomplete="list"
									aria-expanded="false"
									aria-controls="project-pick-listbox"
								/>
								<span class="combobox-trigger-icon">
									<ChevronDownIcon />
								</span>
								<div id="project-pick-popover" data-popover aria-hidden="true">
									<ShellPart
										part="projects"
										role="listbox"
										id="project-pick-listbox"
										aria-orientation="vertical"
										data-empty={t(language, "noProjectMatch")}
									>
										{projects.map((project) => (
											// biome-ignore lint/a11y/useFocusableInteractive: Basecoat's combobox keeps the focus in its input and marks the option it highlights with aria-activedescendant.
											<div role="option" data-value={String(project.id)}>
												{project.family ? <UsersIcon /> : <FolderIcon />}
												<span class="truncate">{project.title}</span>
											</div>
										))}
									</ShellPart>
								</div>
								<input type="hidden" name="project" value="" />
							</div>
						</div>
						<p class="text-sm text-muted-foreground">{t(language, "familyProjectHint")}</p>
						<p
							id="project-pick-refusal"
							class="text-sm text-destructive"
							role="alert"
							data-project-error
							data-none={t(language, "pickProjectFirst")}
							hidden
						/>
						<button
							class="btn justify-self-start"
							data-variant="ghost"
							data-size="sm"
							type="button"
							data-project-create
						>
							<PlusIcon />
							{t(language, "newProject")}
						</button>
					</form>
					{/* The conversation whose menu opened it goes into the new project (app/sidebar.js); from the Projects page,
					    none does. */}
					<form
						id="project-form"
						class="form grid gap-4"
						hx-post="/projects"
						hx-swap="none"
						data-project-mode="create"
						data-refusal="project-refusal"
					>
						<input type="hidden" name="conversation" />
						<div class="grid gap-2">
							<label class="label" for="project-title-field">
								{t(language, "projectName")}
							</label>
							<input
								class="input"
								id="project-title-field"
								type="text"
								name="title"
								maxlength={NOTE_TITLE_MAX}
								autocomplete="off"
								required
							/>
						</div>
						<div class="grid gap-2">
							<label class="label" for="project-summary-field">
								{t(language, "projectSummary")}
							</label>
							<input
								class="input"
								id="project-summary-field"
								type="text"
								name="summary"
								maxlength={NOTE_SUMMARY_MAX}
								autocomplete="off"
							/>
							<p class="text-sm text-muted-foreground">{t(language, "projectSummaryHint")}</p>
						</div>
						<p id="project-refusal" class="text-sm text-destructive" role="alert" data-project-error hidden />
					</form>
				</section>
				<footer>
					<DialogCancel language={language} />
					<button class="btn" type="submit" form="project-pick-form" data-project-mode="pick">
						{t(language, "addToProjectDone")}
					</button>
					<button class="btn" type="submit" form="project-form" data-project-mode="create">
						{t(language, "createProject")}
					</button>
				</footer>
			</Dialog>

			<Dialog
				id="delete-dialog"
				labelledBy="delete-dialog-title"
				describedBy="delete-dialog-detail"
				alert
				header={
					<>
						<h2 id="delete-dialog-title">{t(language, "deleteThread")}</h2>
						<p id="delete-dialog-detail">{t(language, "deleteThreadDetail")}</p>
					</>
				}
			>
				<section>
					<p class="truncate font-medium" data-delete-name />
					<p class="mt-2 text-sm text-muted-foreground" data-delete-keeps hidden />
				</section>
				<footer>
					<DialogCancel language={language} />
					<button class="btn" data-variant="destructive" type="button" data-delete-confirm>
						{t(language, "delete")}
					</button>
				</footer>
			</Dialog>

			<ProjectDeleteDialog language={language} />
		</>
	);
}

/**
 * A project's Delete, asked first, from its page's menu or its row's: the conversations stay, out of any project, and
 * the library's files go but in the conversations they were given to. The person keeps the note, the default, or
 * moves it to the trash too. app/sidebar.js names the project and posts the choice.
 */
function ProjectDeleteDialog({ language }: { language: Language }) {
	return (
		<Dialog
			id="project-delete-dialog"
			labelledBy="project-delete-title"
			describedBy="project-delete-detail"
			alert
			close={t(language, "close")}
			header={
				<>
					<h2 id="project-delete-title">{t(language, "deleteProjectQuestion")}</h2>
					<p id="project-delete-detail">{t(language, "deleteProjectDetail")}</p>
				</>
			}
		>
			<section>
				<p class="mb-3 truncate font-medium" data-project-delete-name />
				<form id="project-delete-form" class="form grid gap-3">
					<fieldset class="grid gap-3">
						<legend class="sr-only">{t(language, "projectNote")}</legend>
						<label class="label gap-3 font-normal">
							<input class="input" type="radio" name="note" value="keep" checked />
							{t(language, "keepProjectNote")}
						</label>
						<label class="label gap-3 font-normal">
							<input class="input" type="radio" name="note" value="trash" />
							{t(language, "trashProjectNote")}
						</label>
					</fieldset>
				</form>
			</section>
			<footer>
				<DialogCancel language={language} />
				<button class="btn" data-variant="destructive" type="submit" form="project-delete-form">
					{t(language, "deleteProject")}
				</button>
			</footer>
		</Dialog>
	);
}
