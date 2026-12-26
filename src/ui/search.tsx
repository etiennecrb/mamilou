// The global search: its dialog, which every page has, and the results its input fetches (`/search`) as the person
// types, which app/search.js moves through with the arrows and opens.
import type { SearchGroup, SearchIconName, SearchResult, SearchResults } from "../agent/search.ts";
import { type MessageKey, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { dayOf } from "./dates.ts";
import { Dialog } from "./dialog.tsx";
import {
	ClockIcon,
	FileTextIcon,
	FolderIcon,
	LayoutGridIcon,
	MessageSquareIcon,
	MoonIcon,
	NotebookIcon,
	PlusIcon,
	SearchIcon,
	SettingsIcon,
	SunIcon,
} from "./icons.tsx";

/**
 * The search's dialog: an input that asks the server for results as it changes, and the list they go in, empty until
 * the dialog opens. The input stays focused: the arrows mark a result (`aria-activedescendant`), Enter opens it.
 */
export function SearchDialog({ language }: { language: Language }) {
	return (
		<Dialog
			id="search-dialog"
			class="search-dialog"
			labelledBy="search-title"
			close={t(language, "close")}
			header={
				<h2 id="search-title" class="sr-only">
					{t(language, "searchTitle")}
				</h2>
			}
		>
			<div class="search-box">
				<SearchIcon />
				<input
					id="search-input"
					class="search-field"
					type="text"
					name="q"
					role="combobox"
					aria-expanded="true"
					aria-controls="search-results"
					aria-autocomplete="list"
					aria-label={t(language, "searchTitle")}
					placeholder={t(language, "searchPlaceholder")}
					autocomplete="off"
					autocorrect="off"
					autocapitalize="off"
					spellcheck={false}
					enterkeyhint="go"
					hx-get="/search"
					hx-trigger="input delay:150ms, search-open"
					hx-target="#search-results"
					hx-swap="innerHTML"
					hx-sync="this:replace"
				/>
			</div>
			<div id="search-results" class="search-results" role="listbox" aria-label={t(language, "searchTitle")} />
		</Dialog>
	);
}

/** Each group's heading; the latest conversations, for an empty query, have their own. */
const HEADINGS: Record<SearchGroup, MessageKey> = {
	conversations: "searchConversations",
	notes: "notes",
	documents: "library",
	routines: "routines",
	apps: "apps",
	actions: "searchActions",
};

function ResultIcon({ name }: { name: SearchIconName }) {
	switch (name) {
		case "conversation":
			return <MessageSquareIcon />;
		case "note":
			return <NotebookIcon />;
		case "project":
			return <FolderIcon />;
		case "document":
			return <FileTextIcon />;
		case "routine":
			return <ClockIcon />;
		case "app":
			return <LayoutGridIcon />;
		case "new":
			return <PlusIcon />;
		case "settings":
			return <SettingsIcon />;
		case "light":
			return <SunIcon />;
		case "dark":
			return <MoonIcon />;
	}
}

/** A result's line of context: archived, then what matched or what it is, its project, its date. */
function contextOf(result: SearchResult, language: Language, timeZone: string): string {
	return [
		result.archived ? t(language, result.icon === "project" ? "projectArchivedBadge" : "searchArchived") : undefined,
		result.snippet ?? result.detail,
		result.project,
		result.at === undefined ? undefined : dayOf(result.at, language, timeZone),
	]
		.filter((part) => part !== undefined && part !== "")
		.join(" · ");
}

function Result({ result, language, timeZone }: { result: SearchResult; language: Language; timeZone: string }) {
	const context = contextOf(result, language, timeZone);
	const body = (
		<>
			<span class="search-result-icon">
				<ResultIcon name={result.icon} />
			</span>
			<span class="search-result-text">
				<span class="search-result-title">{result.title}</span>
				{context !== "" && <span class="search-result-context">{context}</span>}
			</span>
		</>
	);
	const id = `search-result-${result.key.replace(/[^A-Za-z0-9_-]/g, "-")}`;
	return result.href === undefined ? (
		<button
			type="button"
			id={id}
			class="search-result"
			role="option"
			aria-selected="false"
			tabindex={-1}
			data-search-action={result.action}
		>
			{body}
		</button>
	) : (
		<a id={id} class="search-result" role="option" aria-selected="false" tabindex={-1} href={result.href}>
			{body}
		</a>
	);
}

/** What `/search` answers: the results by group, or a line saying nothing matched, for the query it searched. */
export function SearchResultsList({
	results,
	language,
	timeZone,
}: {
	results: SearchResults;
	language: Language;
	timeZone: string;
}) {
	const groups = results.groups.filter((group) => group.results.length > 0);
	return (
		<div class="search-groups" data-query={results.query}>
			{groups.length === 0 && (
				<p class="search-empty" role="status">
					{t(language, "searchNothing")}
				</p>
			)}
			{groups.map(({ group, results: found }) => (
				// biome-ignore lint/a11y/useSemanticElements: a group of a listbox's options, which a fieldset is not.
				<div class="search-group" role="group" aria-labelledby={`search-group-${group}`}>
					<h3 id={`search-group-${group}`} class="search-heading" role="presentation">
						{results.recent && group === "conversations" ? t(language, "searchRecent") : t(language, HEADINGS[group])}
					</h3>
					{found.map((result) => (
						<Result result={result} language={language} timeZone={timeZone} />
					))}
				</div>
			))}
		</div>
	);
}
